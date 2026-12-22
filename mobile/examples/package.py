"""Create single-file and ZIP versions of the same offline remote-control demo."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

source = Path(__file__).with_name("local-show.html")
out = source.resolve().parents[2] / "dist" / "mobile-local"
out.mkdir(parents=True, exist_ok=True)
html = source.read_text(encoding="utf-8")
(out / source.name).write_text(html, encoding="utf-8")
with ZipFile(out / "local-show.zip", "w", compression=ZIP_DEFLATED) as archive:
    for tag, name, element in [
        ("style", "样式.css", '<link rel="stylesheet" href="样式.css">'),
        ("script", "控制.js", '<script src="控制.js"></script>'),
    ]:
        before, rest = html.split(f"<{tag}>", 1)
        body, after = rest.split(f"</{tag}>", 1)
        archive.writestr(f"展示/{name}", body)
        html = before + element + after
    archive.writestr("展示/index.html", html)
