"""成果文件的版本存档：每一轮结束后，把这一轮里 Claude 新建或改过的成果文件（Word、Excel、PPT、PDF 等）
另存一份到会话工作区的“历史版本”文件夹，文件名带版本号和时间，比如：

    历史版本/九月采购汇总_v1_20261129-1530.xlsx
    历史版本/九月采购汇总_v2_20261129-1612.xlsx

这样哪怕 Claude 下一轮把同名文件覆盖了，之前的版本也还在。主要的做法仍是提示词里要求 Claude 每次另存新版本
（runner.WEB_HINT），这里是兜底：脚本直接覆盖文件（python 生成 Excel 之类）时也不会丢。

只扫会话工作区（D 盘上的公共文件夹不扫，免得慢、也免得在公共位置堆文件）；内容和上一个存档一样就不重复存。
"""
import hashlib
import os
import re
import shutil
import time
from pathlib import Path

ARCHIVE_DIR = "历史版本"
SKIP_DIRS = {ARCHIVE_DIR, "技能草稿", "__pycache__", "node_modules"}
EXTS = {".docx", ".doc", ".xlsx", ".xlsm", ".xls", ".csv", ".pptx", ".ppt", ".pdf", ".md", ".txt", ".html", ".htm",
        ".wps", ".et", ".dps", ".png", ".jpg", ".jpeg", ".svg"}
MAX_FILE = 200 * 1024 * 1024     # 单个文件超过 200 MB 不存档
MAX_SCAN = 20_000                # 最多看这么多个文件
MAX_PER_TURN = 50                # 一轮最多存档这么多个
_VER_RE = re.compile(r"_v(\d+)_\d{8}-\d{4,6}$")


def _sha1(p: Path) -> str:
    h = hashlib.sha1()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _changed_since(root: Path, since: float) -> list[Path]:
    out, seen = [], 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for name in filenames:
            seen += 1
            if seen > MAX_SCAN:
                return out
            if name.startswith((".", "~$")) or name.endswith((".uploading", ".projector-tmp")):
                continue
            p = Path(dirpath) / name
            if p.suffix.lower() not in EXTS:
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            if st.st_mtime >= since and 0 < st.st_size <= MAX_FILE:
                out.append(p)
    return out


def _archives_of(folder: Path, stem: str, ext: str) -> list[tuple[int, Path]]:
    """某个文件已有的存档：[(版本号, 路径)]，按版本号排好"""
    if not folder.is_dir():
        return []
    out = []
    prefix = stem + "_v"
    for p in folder.iterdir():
        if p.suffix.lower() == ext.lower() and p.name.startswith(prefix):
            m = _VER_RE.search(p.stem)
            if m and p.stem[: m.start()] == stem:
                out.append((int(m.group(1)), p))
    return sorted(out)


def archive_outputs(ws: Path | None, since: float, now: float | None = None) -> list[dict]:
    """把 ws 里 since 之后改过的成果文件存一份到对应的“历史版本”文件夹。返回 [{source, archive, version}]。
    存档放在原文件所在文件夹下的“历史版本”里（保持就近，用户在文件旁边就能找到）。"""
    if not ws or not ws.is_dir():
        return []
    stamp = time.strftime("%Y%m%d-%H%M", time.localtime(now or time.time()))
    done = []
    for src in sorted(_changed_since(ws, since))[:MAX_PER_TURN]:
        folder = src.parent / ARCHIVE_DIR
        stem, ext = src.stem, src.suffix
        try:
            old = _archives_of(folder, stem, ext)
            digest = _sha1(src)
            if old and _sha1(old[-1][1]) == digest:
                continue   # 和上一个存档一样，不重复存
            version = (old[-1][0] if old else 0) + 1
            folder.mkdir(exist_ok=True)
            dest = folder / f"{stem}_v{version}_{stamp}{ext}"
            n = 2
            while dest.exists():
                dest = folder / f"{stem}_v{version}_{stamp}-{n}{ext}"
                n += 1
            shutil.copy2(src, dest)
            done.append({"source": str(src), "archive": str(dest), "version": version})
        except OSError:
            continue   # 文件正被占用之类：跳过，不影响这一轮的结果
    return done
