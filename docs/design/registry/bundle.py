"""把样稿打成单文件版，放到 standalone/ 下。

样稿平时引用 reg.css、mock.css、tokens.css、data.js，直接用浏览器打开没问题；但发到微信里、
或者在只认单个文件的预览窗口里打开就会丢样式。单文件版把这些都写进 html 里；总览页里的 iframe
也改成内嵌（srcdoc），用 window.__PRESET 指定每个框显示哪一页。

改了样稿以后重新运行：python3 docs/design/registry/bundle.py
"""
import html
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "standalone"


def css(p: Path) -> str:
    t = p.read_text("utf-8")
    return re.sub(r'@import\s+"([^"]+)";', lambda m: css((p.parent / m.group(1)).resolve()), t)


def inline(name: str, preset: str | None = None) -> str:
    src = HERE / name
    h = src.read_text("utf-8")
    h = re.sub(r'<link rel="stylesheet" href="([^"]+)">',
               lambda m: "<style>\n" + css((src.parent / m.group(1)).resolve()) + "\n</style>", h)
    h = re.sub(r'<script src="([^"]+)"></script>',
               lambda m: "<script>\n" + (src.parent / m.group(1)).read_text("utf-8") + "\n</script>", h)
    if preset:
        h = h.replace("<head>", f"<head>\n<script>window.__PRESET = {preset!r};</script>", 1)
    return h


def main() -> None:
    OUT.mkdir(exist_ok=True)
    for name in ("scan.html", "dashboard.html"):
        (OUT / name).write_text(inline(name), "utf-8")
    cache: dict[tuple[str, str], str] = {}

    def frame(m: re.Match) -> str:
        page, preset = m.group(1), m.group(2)
        key = (page, preset)
        if key not in cache:
            cache[key] = html.escape(inline(page, preset), quote=True)
        return f'<iframe srcdoc="{cache[key]}"></iframe>'

    idx = inline("index.html")
    idx = re.sub(r'<iframe src="([a-z]+\.html)#([\w-]+)"></iframe>', frame, idx)
    (OUT / "index.html").write_text(idx, "utf-8")
    for f in sorted(OUT.iterdir()):
        print(f"{f.relative_to(HERE)}  {f.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
