/**
 * 往返语料的读取口径 —— **只给测试用**，与 `test-timers.ts` / `fake-dom.ts`
 * 同一个身份（不在运行时链路上，也不从 `index.ts` 导出）。
 *
 * ## 为什么要单独一个文件
 *
 * 从 T14 起，`block-range.test.ts`（区间）与 `block-isolation.test.ts`
 * （切片是否自包含）**都要逐块扫同一批语料**。各写一份解码表就是等着其中
 * 一份落后于另一份 —— 而落后的症状是"某份语料被少测了一次"，**不报错**。
 *
 * ## 三件容易做错的事（这个文件存在的理由）
 *
 * 1. ⚠️ **不能一律按 UTF-8 硬读。** 20 份里有 5 份不是 UTF-8（Big5 / GBK /
 *    GB18030 / UTF-16LE / UTF-16BE）。硬读会得到替换字符 U+FFFD，**长度就变了**
 *    —— 那测的就不是区间，是解码器。
 * 2. ⚠️ **BOM 是剥掉的。** `TextDecoder` 默认 `ignoreBOM: false`，即把开头的
 *    BOM **吃掉**；这与 `crates/md-fs` 的 `encoding_rs` 口径一致
 *    （`bom_does_not_leak_into_text` 那条 Rust 判据测的就是这件事）。
 *    如果哪天换成 `ignoreBOM: true`，两份带 BOM 的语料会多出一个 U+FEFF，
 *    所有偏移整体 +1 —— 判据会红，但红在"区间不对"，而不是"解码口径变了"。
 * 3. ⚠️ **每份语料要跑两种行尾口径。** `raw` 是文件解出来的原样（`\r\n` / 裸
 *    `\r` 都还在），`lf` 是 `\r\n?` → `\n` 之后。`md-fs` 交给前端的正文是 `lf`
 *    那一份；`raw` 不是"md-fs 的另一种行为"，而是 `renderDocument` 作为**公开
 *    纯函数**的另一种输入 —— 三种行尾在 markdown-it 眼里各算**一个**换行
 *    （core 规则 `normalize`），所以行号 → 偏移那一步必须按同一套口径数。
 *
 * ## 语料清单与 `corpus.json` 的对账
 *
 * 这里**不重复**写清单：`CORPUS_ENCODINGS` 的键就是清单，`block-range.test.ts`
 * 有一条判据把它与 `tests/roundtrip/corpus.json` 逐份对齐 —— 新增语料却忘了
 * 配编码时，测试会**报出来**，而不是悄悄少测一份。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 语料目录。`new URL` 相对于**本文件**解析，与从哪儿跑测试无关。 */
export const CORPUS_DIR = new URL('../../../tests/roundtrip/corpus/', import.meta.url);

/**
 * 每一份语料的解码口径。
 *
 * 这 5 份不是 UTF-8：`big5-lf` / `gbk-crlf` / `gb18030-lf` / `utf16le-bom-crlf` /
 * `utf16be-bom-lf`。其余是 UTF-8（两份带 BOM）。
 */
export const CORPUS_ENCODINGS: Readonly<Record<string, string>> = {
  'annotated-lf.md': 'utf-8',
  'big5-lf.md': 'big5',
  'bom-crlf-utf8.md': 'utf-8',
  'bom-lf-utf8.md': 'utf-8',
  'cr-utf8.md': 'utf-8',
  'crlf-utf8.md': 'utf-8',
  'empty.md': 'utf-8',
  'gb18030-lf.md': 'gb18030',
  'gbk-crlf.md': 'gbk',
  'gfm-table-lf.md': 'utf-8',
  'global-state-lf.md': 'utf-8',
  'lf-utf8.md': 'utf-8',
  'long-lines.md': 'utf-8',
  'mixed-eol-utf8.md': 'utf-8',
  'no-trailing-newline.md': 'utf-8',
  'only-newlines.md': 'utf-8',
  'reference-links.md': 'utf-8',
  'tabs-and-trailing-ws.md': 'utf-8',
  'utf16be-bom-lf.md': 'utf-16be',
  'utf16le-bom-crlf.md': 'utf-16le',
};

/** 一份语料 + 它的两种行尾口径。`label` 只用来写失败信息。 */
export interface CorpusSample {
  /** 文件名（`corpus.json` 里的 `name`）。 */
  readonly name: string;
  /** 行尾口径：文件原样，还是规范化成 `\n` 之后。 */
  readonly eol: 'raw' | 'lf';
  /** 写失败信息用的名字，例如 `crlf-utf8.md（LF）`。 */
  readonly label: string;
  /** 解码之后的正文。 */
  readonly markdown: string;
}

/** 按声明口径解一份语料（**不**规范化行尾）。 */
export function readCorpus(name: string): string {
  const encoding = CORPUS_ENCODINGS[name];
  if (encoding === undefined) {
    // 拼错名字时宁可炸在这里，也不要让 `TextDecoder` 拿着 `undefined`
    // 悄悄退回 UTF-8 —— 那正是这个文件要防的那类事故。
    throw new Error(`语料 ${name} 没有配解码口径（见 CORPUS_ENCODINGS）`);
  }
  return new TextDecoder(encoding).decode(readFileSync(fileURLToPath(new URL(name, CORPUS_DIR))));
}

/** 20 份 × 2 种行尾口径 = 40 份样本。 */
export const CORPUS_SAMPLES: readonly CorpusSample[] = Object.keys(CORPUS_ENCODINGS).flatMap(
  (name) => {
    const text = readCorpus(name);
    return [
      { name, eol: 'raw' as const, label: `${name}（原样）`, markdown: text },
      { name, eol: 'lf' as const, label: `${name}（LF）`, markdown: text.replace(/\r\n?/g, '\n') },
    ];
  },
);
