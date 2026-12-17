"""台式机的网络地址和系统状态。

- /api/lan：台式机在局域网里的地址（手机扫码、登记二维码用），以及管理员设的“对外地址”。
- 对外地址（设置项 public_url）：贴出去的二维码、发给同事的网址统一用它。台式机换了 IP 以后，
  它对不上当前地址时，系统状态页、二维码页和服务启动时都会提醒。
- /api/admin/status：管理后台“状态”页，一页看清版本、地址、磁盘、数据库、备份、最近出错的轮次。
"""
import ipaddress
import os
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

import backup
import store
from store import DATA, FILE_ROOT, PORT, VERSION, current_user, db, find_claude, get_setting, require_admin, set_setting

router = APIRouter()
STARTED = time.time()
PUBLIC_KEY = "public_url"


# ---------- 局域网地址 ----------

def lan_ips() -> list[str]:
    """台式机的 IPv4 地址，常见的局域网网段排前面，代理软件的虚拟网卡（198.18.x）排最后。"""
    ips = []
    try:  # 找默认出口网卡的地址（不会真的发数据）
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith(("127.", "169.254.")) and ip not in ips:
                ips.append(ip)
    except OSError:
        pass

    def rank(ip):
        if ip.startswith(("192.168.", "10.")) or (ip.startswith("172.") and 16 <= int(ip.split(".")[1]) <= 31):
            return 0
        return 2 if ip.startswith(("198.18.", "198.19.")) else 1
    return sorted(ips, key=rank)


def lan_urls() -> list[str]:
    """台式机在局域网里的地址，给手机扫码用。"""
    return [f"http://{ip}:{PORT}" for ip in lan_ips()]


def host_url() -> str:
    return f"http://{socket.gethostname()}:{PORT}"


# ---------- 对外地址 ----------

def public_url() -> str:
    return get_setting(PUBLIC_KEY, "") or ""


def normalize_url(raw: str) -> str:
    """http://主机[:端口]，去掉末尾的斜杠；不带 http:// 的自动补上。格式不对抛 ValueError。"""
    raw = (raw or "").strip()
    if not raw:
        return ""
    if "://" not in raw:
        raw = "http://" + raw
    u = urlsplit(raw)
    if u.scheme not in ("http", "https") or not u.hostname or u.path not in ("", "/") or u.query or u.fragment or u.username:
        raise ValueError("地址要像 http://192.168.112.254:8080 这样，只写到端口，后面不带路径")
    try:
        u.port   # 端口不是数字时这里才报错
    except ValueError:
        raise ValueError("端口要是数字") from None
    return f"{u.scheme}://{u.netloc.lower()}"


def _resolve(host: str, timeout: float = 2.0) -> list[str] | None:
    """主机名查 IPv4；查不到或超时返回 None。getaddrinfo 本身没有超时，放线程里等。"""
    out: list = []

    def run():
        try:
            out.extend({i[4][0] for i in socket.getaddrinfo(host, None, socket.AF_INET)})
        except OSError:
            pass
    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(timeout)
    return sorted(out) or None


def check_public(pub: str, ips: list[str] | None = None, hostname: str | None = None, resolve=_resolve) -> dict:
    """对外地址是不是指向这台台式机。返回 {ok: True/False/None, note}；None 表示没设或判断不了。"""
    if not pub:
        return {"ok": None, "note": "还没设对外地址：二维码会默认用自动检测到的第一个地址"}
    ips = lan_ips() if ips is None else ips
    hostname = (hostname or socket.gethostname()).lower()
    u = urlsplit(pub)
    host, port = (u.hostname or "").lower(), u.port or (443 if u.scheme == "https" else 80)
    if port != PORT:
        return {"ok": False, "note": f"端口是 {port}，但服务开在 {PORT}"}
    try:
        ipaddress.ip_address(host)
        is_ip = True
    except ValueError:
        is_ip = False
    if is_ip:
        if host in ips:
            return {"ok": True, "note": "和台式机当前的地址一致"}
        now = "、".join(ips) or "没检测到"
        return {"ok": False, "note": f"台式机现在的地址是 {now}，不是 {host}：按对外地址打印的二维码扫不开"}
    if host in ("localhost",) or host.startswith("127."):
        return {"ok": False, "note": "localhost 只在台式机自己身上能打开，别的电脑和手机打不开"}
    if host == hostname or host.split(".")[0] == hostname:
        return {"ok": True, "note": "用的是电脑名：电脑之间一般能打开，手机不一定认电脑名，扫码前先试一下"}
    found = resolve(host)
    if not found:
        return {"ok": None, "note": f"台式机自己查不到 {host} 对应的地址，确认路由器里这个名字设对了"}
    if set(found) & set(ips):
        return {"ok": True, "note": f"{host} 指向台式机（{'、'.join(found)}）"}
    return {"ok": False, "note": f"{host} 指向 {'、'.join(found)}，不是台式机现在的地址 {'、'.join(ips) or '（没检测到）'}"}


class PublicBody(BaseModel):
    url: str = ""


@router.get("/api/lan")
def lan(user: dict = Depends(current_user)):
    return {"urls": lan_urls(), "host": host_url(), "public_url": public_url()}


@router.put("/api/admin/public-url")
def admin_set_public_url(body: PublicBody, _: dict = Depends(require_admin)):
    try:
        url = normalize_url(body.url)
    except ValueError as e:
        raise HTTPException(400, str(e)) from None
    set_setting(PUBLIC_KEY, url)
    return {"public_url": url, **check_public(url)}


# ---------- 系统状态 ----------

_claude_cache: dict = {}


def claude_version(path: str | None) -> str:
    """claude --version 的输出；同一个可执行文件没变就不重复跑（每次要一两秒）。"""
    if not path:
        return ""
    try:
        key = (path, Path(path).stat().st_mtime)
    except OSError:
        key = (path, 0)
    if key in _claude_cache:
        return _claude_cache[key]
    try:
        r = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=15,
                           encoding="utf-8", errors="replace", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = (r.stdout or r.stderr or "").strip().splitlines()
        ver = out[0][:80] if out else ""
    except (OSError, subprocess.SubprocessError):
        ver = ""
    _claude_cache.clear()
    _claude_cache[key] = ver
    return ver


def _disks() -> list[dict]:
    """文件库和数据目录所在的盘（同一块盘只列一次）。"""
    out, seen = [], set()
    for label, p in (("文件库", FILE_ROOT), ("程序数据", DATA), ("数据库备份", backup.BACKUP_DIR)):
        try:
            p = Path(p)
            while not p.exists() and p != p.parent:
                p = p.parent
            dev = os.stat(p).st_dev
            if dev in seen:
                continue
            seen.add(dev)
            u = shutil.disk_usage(p)
            out.append({"label": label, "path": str(p), "free": u.free, "total": u.total})
        except OSError:
            continue
    return out


def _size(*paths: Path) -> int:
    n = 0
    for p in paths:
        try:
            n += p.stat().st_size
        except OSError:
            pass
    return n


@router.get("/api/admin/status")
def admin_status(_: dict = Depends(require_admin)):
    import files_api
    import kb
    import runner
    import sdk_runner
    claude_bin = find_claude()
    pub = public_url()
    backups = backup.list_backups()
    now = time.time()
    mode = runner.runner_mode()
    errors = db("SELECT COUNT(*) n FROM messages WHERE role='error' AND created > ?", (now - 86400,), one=True)["n"]
    cache = db("SELECT COALESCE(SUM(bytes),0) b FROM doc_cache", one=True)["b"]
    return {
        "version": VERSION, "started": STARTED, "now": now,
        "runner_mode": mode, "sdk_error": (sdk_runner.availability() or "") if mode == "sdk" else "",
        "claude": {"path": claude_bin or "", "version": claude_version(claude_bin)},
        "office": files_api.SOFFICE or "",
        "network": {"urls": lan_urls(), "host": host_url(), "public_url": pub, **check_public(pub)},
        "disks": _disks(),
        "db_bytes": _size(store.DB_PATH, DATA / "center.db-wal"),
        "doc_cache_bytes": cache, "doc_cache_dir": str(kb.DOC_CACHE_DIR),
        "backup": {"dir": str(backup.BACKUP_DIR), "keep": backup.KEEP, "count": len(backups),
                   "last": backups[0]["time"] if backups else None},
        "errors_24h": errors,
    }


def startup_lines() -> list[str]:
    """服务启动时打印：对外地址对不上要显眼地提醒。"""
    pub = public_url()
    if not pub:
        return []
    c = check_public(pub)
    if c["ok"] is False:
        return [f"  ！对外地址 {pub} 对不上：{c['note']}", "    到“管理后台 → 状态”改对外地址，并重新打印登记二维码"]
    return [f"  对外地址：{pub}"]
