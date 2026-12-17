"""数据库备份：center.db 每天自动备份一份，留最近 14 份。

- 由 housekeeping 每 6 小时检查一次：离上次备份满 23 小时才真的备份（服务启动一分钟后的第一次检查，
  也就顺带补上停机期间漏掉的那份）。留 1 小时余量，免得每次都差几分钟、拖成隔天才备份。
- 用 SQLite 自带的在线备份接口，服务照常读写；WAL 里已提交的内容会一起带上，不用另外拷 -wal / -shm。
- 备份写成 .part 临时文件，检查完好后再改名，半截的文件不会被当成备份。
- 位置默认 data/backups，可以用环境变量 DB_BACKUP_DIR 放到别的盘（和数据库不在同一块盘更保险）；
  份数用 DB_BACKUP_KEEP 调。备份目录在软隔离的禁止名单里，Claude 读不到。
- 恢复要先停服务，步骤见 README“数据库备份”一节，网页上不提供恢复按钮。
"""
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException

import store
from store import require_admin

router = APIRouter()

BACKUP_DIR = Path(os.environ["DB_BACKUP_DIR"]).resolve() if os.environ.get("DB_BACKUP_DIR") else store.DATA / "backups"
KEEP = max(1, int(os.environ.get("DB_BACKUP_KEEP") or 14))
MIN_INTERVAL = 23 * 3600
_NAME = re.compile(r"^center-\d{8}-\d{6}(-\d+)?\.db$")
_lock = threading.Lock()


def list_backups() -> list[dict]:
    """新的在前。"""
    if not BACKUP_DIR.is_dir():
        return []
    out = []
    for p in BACKUP_DIR.iterdir():
        if not _NAME.match(p.name):
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        out.append({"name": p.name, "bytes": st.st_size, "time": st.st_mtime})
    out.sort(key=lambda b: (b["time"], b["name"]), reverse=True)
    return out


def _prune() -> int:
    removed = 0
    for b in list_backups()[KEEP:]:
        try:
            (BACKUP_DIR / b["name"]).unlink()
            removed += 1
        except OSError:
            continue   # 被占用（比如有人正拷走它）：下次再删
    return removed


def _quick_check(path: Path) -> str:
    conn = sqlite3.connect(path)
    try:
        return conn.execute("PRAGMA quick_check").fetchone()[0]
    finally:
        conn.close()


def backup_now() -> dict:
    """立即备份一份，返回这份的信息。出错直接抛异常（调用方记日志或报给管理员）。"""
    with _lock:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        path, n = BACKUP_DIR / f"center-{stamp}.db", 1
        while path.exists():   # 同一秒手动点了两次
            path, n = BACKUP_DIR / f"center-{stamp}-{n}.db", n + 1
        part = path.with_name(path.name + ".part")
        src = sqlite3.connect(store.DB_PATH, timeout=30)
        try:
            dst = sqlite3.connect(part)
            try:
                src.backup(dst)
            finally:
                dst.close()
        finally:
            src.close()
        ok = _quick_check(part)
        if ok != "ok":
            part.unlink(missing_ok=True)
            raise RuntimeError(f"备份文件检查没通过：{ok}")
        os.replace(part, path)
        for stale in BACKUP_DIR.glob("*.part"):   # 以前中途断电留下的半截文件
            stale.unlink(missing_ok=True)
        _prune()
        st = path.stat()
        return {"name": path.name, "bytes": st.st_size, "time": st.st_mtime}


def run_if_due(now: float | None = None) -> dict | str:
    """housekeeping 调：离上次备份满 MIN_INTERVAL 才备份。"""
    now = now if now is not None else time.time()
    latest = list_backups()[:1]
    if latest and now - latest[0]["time"] < MIN_INTERVAL:
        return "未到时间"
    return backup_now()


@router.get("/api/admin/backups")
def admin_backups(_: dict = Depends(require_admin)):
    items = list_backups()
    return {"dir": str(BACKUP_DIR), "keep": KEEP, "last": items[0]["time"] if items else None, "items": items}


@router.post("/api/admin/backups")
def admin_backup_now(_: dict = Depends(require_admin)):
    try:
        return backup_now()
    except Exception as e:
        import usage
        usage.log_failure("-", "backup")
        raise HTTPException(500, f"备份失败：{e}") from e
