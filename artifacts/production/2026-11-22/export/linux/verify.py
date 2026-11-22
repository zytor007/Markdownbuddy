"""Re-read the archived PDFs with Poppler. Run with Python 3 from any directory."""
from pathlib import Path
import hashlib
import re
import subprocess
import unicodedata

root = Path(__file__).resolve().parent
expected = {f'tauri-{layout}-fast.pdf': pages for layout, pages in
            [('technical', 9), ('report', 9), ('paper', 7), ('letter', 8)]}
expected['tauri-paper-fallback.pdf'] = 7

def output(*args):
    return subprocess.check_output(args, text=True)

for name, pages in expected.items():
    pdf = root / name
    info = output('pdfinfo', pdf)
    assert re.search(rf'^Pages:\s+{pages}$', info, re.M), name
    text = unicodedata.normalize('NFKC', output('pdftotext', '-layout', pdf, '-'))
    assert re.findall(r'Section\s+(\d+)', text) == [f'{n:02d}' for n in range(1, 86)], name
    assert '快速打印检查' in text and '苹果' in text and '梨' in text, name
    last_page = text.rstrip().split('\f')[-1]
    assert 'LAST-BLOCK-1122' in last_page and '全文结束' in last_page, name
    fonts = output('pdffonts', pdf)
    assert 'Noto' in fonts and 'KaTeX_Math' in fonts, name
    assert re.search(r'^\s*\d+\s+\d+\s+image\s+1024\s+1024\b',
                     output('pdfimages', '-list', pdf), re.M), name
    print(f'{hashlib.sha256(pdf.read_bytes()).hexdigest()}  {name}  {pages} pages, 85 sections')


for pdf in sorted(root.glob('typst-*.pdf')):
    info = output('pdfinfo', pdf)
    assert re.search(r'^Creator:\s+Typst 0\.15\.1$', info, re.M), pdf
    assert re.search(r'^Pages:\s+5$', info, re.M), pdf
    text = unicodedata.normalize('NFKC', output('pdftotext', '-layout', pdf, '-'))
    assert re.findall(r'Section\s+(\d+)', text) == [f'{n:02d}' for n in range(1, 86)], pdf
    assert 'LAST-BLOCK-1122' in text.rstrip().split('\f')[-1], pdf
    assert re.search(r'^\s*\d+\s+\d+\s+image\s+1024\s+1024\b',
                     output('pdfimages', '-list', pdf), re.M), pdf
    print(f'{hashlib.sha256(pdf.read_bytes()).hexdigest()}  {pdf.name}  Typst, 5 pages, 85 sections')


before = output('pdftotext', '-layout', root / 'before-paper-clipped.pdf', '-')
assert len(re.findall(r'Section\s+\d+', before)) == 73
print('Reproduced the 12 missing sections in the pre-fix paper PDF.')
