// Run with the verified Typst CLI in TYPST and an empty OUT directory.
// Requires pdftotext on PATH and Python with PyMuPDF.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { exportNodes, typstSource } from '../src/export/prepare.ts';

const { TYPST, OUT } = process.env;
assert.ok(TYPST && OUT, 'Set TYPST and OUT');
await mkdir(OUT, { recursive: true });
const fonts = fileURLToPath(new URL('../src-tauri/fonts', import.meta.url));
const formulas = ['E=mc^2', 'y=x^2', 'x_i^{n+1}', 'α+β', String.raw`\frac{a^2}{b_1} = c`];
const markdown = [
  '# 数学 Math',
  '中文与 English 混排。',
  '行内 $E=mc^2$，以及 $y=x^2$。',
  'Index $x_i^{n+1}$ and Unicode $α+β$.',
  '$$' + formulas.at(-1) + '$$',
].join('\n\n');
await writeFile(join(OUT, 'source.md'), markdown, { flag: 'wx' });
for (const language of ['zh-CN', 'en-US']) {
  for (const mathAlt of [false, true]) {
    const stem = join(OUT, language + (mathAlt ? '-tagged' : '-control'));
    const { source, degraded } = typstSource(exportNodes(markdown),
      { title: 'Math', tier: 'good', layout: 'paper', language, mathAlt }, new Map());
    assert.deepEqual(degraded, []);
    await writeFile(stem + '.typ', source, { flag: 'wx' });
    execFileSync(TYPST, ['compile', '--font-path', fonts, '--root', OUT, stem + '.typ', stem + '.pdf'],
      { stdio: 'pipe' });
    for (const mode of ['raw', 'layout']) {
      execFileSync('pdftotext', ['-' + mode, stem + '.pdf', stem + '-' + mode + '.txt']);
    }
  }
}

// Read the PDF structure itself. An Alt string in Typst source or a
// successful compile alone does not prove that the tag reached the PDF.
execFileSync('python3', ['-c', `
import fitz, json, hashlib, sys
from pathlib import Path
out = Path(sys.argv[1])
expected = json.loads(sys.argv[2])
for language in ['zh-CN', 'en-US']:
    renders = []
    for variant in ['control', 'tagged']:
        path = out / (language + '-' + variant + '.pdf')
        with fitz.open(path) as doc:
            assert len(doc) == 1
            page = doc[0]
            image = page.get_pixmap()
            renders.append(hashlib.sha256(image.samples).hexdigest())
            alt = [doc.xref_get_key(i, 'Alt')[1] for i in range(1, doc.xref_length())
                   if doc.xref_get_key(i, 'S') == ('name', '/Formula')]
            text = page.get_text()
            assert '中文与 English 混排。' in text, text
            assert len(alt) == len(expected), alt
            if variant == 'tagged':
                assert alt == expected, alt
                image.save(path.with_suffix('.png'))
            path.with_suffix('.json').write_text(json.dumps(dict(alt=alt, text=text, pixels=renders[-1]), ensure_ascii=False, indent=2))
            print(language, variant, alt, text, sep='\\n')
    assert renders[0] == renders[1], renders
`, OUT, JSON.stringify(formulas)], { stdio: 'inherit' });
