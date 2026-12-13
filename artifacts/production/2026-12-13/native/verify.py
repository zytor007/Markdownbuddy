"""Recheck the native session's originals and actual saved and exported bytes."""
import base64
import gzip
import hashlib
import html
import json
import re
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent
files = root / "fixture"
def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()

def text(name):
    return (files / name).read_text(encoding="utf-8")

hashes = {}
for row in (root / "inputs.sha256").read_text().splitlines():
    expected, name = row.split("  ")
    if name == "fixture/long-10mb.md" and not (root / name).exists():
        hashes[name] = hashlib.sha256(gzip.decompress((files / "long-10mb.md.gz").read_bytes())).hexdigest()
    else:
        hashes[name] = digest(root / name)
    assert hashes[name] == expected, name
ime = (root / "ime-saved.md").read_text()
assert ime == "# Field notes\n\nread 你好"
assert text("qa-writing.md") == ime + "\nExternal change\n"
assert text("qa-writing-utf8.md") == ime + "\nQA draft"
assert text("readonly-utf8.md") == text("readonly.md") + "Safe retry"
assert text("legacy-gbk-utf8.md") == (files / "legacy-gbk.md").read_bytes().decode("gbk") + "GBK-test"
web = text("journal.html").split("<body>", 1)[1]
inline = re.search(r'<img src="data:image/svg\+xml;base64,([^"]+)"', web)
assert inline and base64.b64decode(inline.group(1), validate=True) == (files / "media/relative-image.svg").read_bytes()
assert 'data-math-state="rendered"' in web and 'data-language="echarts"' in web
typ = text("journal.typ")
assert 'image("media/relative-image.svg")' in typ and "frac(4 + 7, 2) = 5.5" in typ
pdf = subprocess.check_output(["pdftotext", str(files / "journal.pdf"), "-"]).decode()
assert "relative image OK" in pdf and "4+7" in pdf and "= 5.5" in pdf
for marker in ["真实文稿验收", "Field journal", "回归观察点", "07:00", "河边", "07:10", "林间", "xAxis", "This paragraph stays in the original file until Save is confirmed."]:
    assert all(marker in content for content in (html.unescape(web), typ, pdf)), marker
products = {name: digest(files / name) for name in ("journal.html", "journal.pdf", "journal.typ", "qa-writing.md", "qa-writing-utf8.md", "legacy-gbk-utf8.md", "readonly-utf8.md")}
print(json.dumps({"originals":hashes, "ime":digest(root / "ime-saved.md"), "verified":products}, indent=2))
