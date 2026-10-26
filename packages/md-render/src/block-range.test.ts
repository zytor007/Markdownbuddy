/**
 * 顶层块源码区间（`RenderedDocument.blockRanges` / `renderDocumentParts().ranges`）
 * 的行为测试。T14 第一批，2026-10-26。
 *
 * ## 这一列要解决什么
 *
 * 增量解析（T14）必须知道"用户改了第 3 行，哪些块受影响"。没有区间时唯一的
 * 办法是"两侧各自数这是第几块、按下标对上"—— 那种约定把 markdown-it 与
 * lezer **两套解析器**耦合在一起，谁哪天多认/少认一块，症状是"点这个块、
 * 跳到那个块"，而且**不报错**。这与 `tableStarts` 当初要解决的是同一个问题。
 *
 * ## 为什么判据分这么多条，而不是一条"区间都对"
 *
 * 一条"都对"的断言失败时只会说"不对"，说不清是**顺序错了**、**边界差一位**、
 * 还是**挂到了下一个块上** —— 而这三件事的修法完全不同。所以这里按
 * "能分开报"拆开：等长 / 有序不重叠 / 落在行首 / 自证 / 表格对账 / null 分支。
 *
 * ## 语料怎么读（这一节很重要，别改成"全都 utf8 硬读"）
 *
 * 语料在 `tests/roundtrip/corpus/`，19 份里有 5 份**不是 UTF-8**（Big5 / GBK /
 * GB18030 / UTF-16LE / UTF-16BE）。用 UTF-8 硬读会得到替换字符 U+FFFD，
 * **长度就变了** —— 那测的就不是区间，是解码器。所以按 `ENCODINGS` 声明的
 * 编码解码，并用一条判据钉住"这份声明恰好覆盖 `corpus.json` 的每一份语料"：
 * 新增语料却忘了配编码，测试会**报出来**，而不是悄悄少测一份。
 *
 * 解码走 `TextDecoder`，与 `crates/md-fs` 的 `encoding_rs` 是同一套 WHATWG
 * 编码表，BOM 也同样是**剥掉**的（`bom_does_not_leak_into_text` 那条 Rust
 * 判据测的就是这件事）。
 *
 * ## 每份语料跑**两种行尾口径**
 *
 * * `raw` —— 文件解出来的原样（`\r\n` / 裸 `\r` 都还在）
 * * `lf` —— `\r\n?` → `\n` 之后
 *
 * `md-fs` 交给前端的正文是 `lf` 那一份（`Document.text` 的文档里写明"规范化
 * （行尾全为 `\n`）"）。`raw` 那一份不是"md-fs 的另一种行为"，而是
 * **`renderDocument` 作为公开纯函数的另一种输入** —— 导出链路与测试都可能
 * 直接把原始文本喂进来，而三种行尾在 markdown-it 眼里各算**一个**换行
 * （core 规则 `normalize`），所以行号 → 偏移那一步必须按同一套口径数。
 * 裸 `\r` 那一支就是这么被探针抓出来的（见 `lineOffsets` 的注释）。
 *
 * ## ⚠️ 有一条分支**今天测不到**，别以为它被覆盖了
 *
 * `renderDocumentParts` 里 `step.nodes.length === 1` 这个条件，防的是"一步
 * 产出多个节点时把同一个区间挂给每一个"。但**顶层每一步今天至多产出一个节点**
 * —— 唯一的多节点分支（紧凑列表里 `paragraph_open` 标了 `hidden`，返回
 * `children` 数组）只发生在**容器内部**，而区间只在顶层算。
 *
 * 所以这条条件是**纯防御**：删掉它在今天任何语料上都不改变结果，任何判据
 * 都抓不住。这里如实记一笔，而不是写一条"看起来测了、其实走不到"的用例
 * （`细节-工作约定.md` §十九）。真要让它可达，得先有一个顶层多节点步骤 ——
 * 那时这条注释就该删掉，并补上判据。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { blockTag, splitBlocks } from './block.ts';
import { applyCallouts } from './callout.ts';
import { renderDocument, renderDocumentParts } from './render.ts';
import { applyTaskLists } from './tasklist.ts';

// ---------------------------------------------------------------------------
// 语料：编码声明 + 两种行尾口径
// ---------------------------------------------------------------------------

const CORPUS_DIR = new URL('../../../tests/roundtrip/corpus/', import.meta.url);

/**
 * 每一份语料的解码口径。
 *
 * 这 5 份不是 UTF-8：`big5-lf` / `gbk-crlf` / `gb18030-lf` / `utf16le-bom-crlf` /
 * `utf16be-bom-lf`。其余是 UTF-8（两份带 BOM）。
 */
const ENCODINGS: Readonly<Record<string, string>> = {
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
interface Sample {
  readonly label: string;
  readonly markdown: string;
}

function corpusSamples(): readonly Sample[] {
  const samples: Sample[] = [];
  for (const [name, encoding] of Object.entries(ENCODINGS)) {
    const bytes = readFileSync(fileURLToPath(new URL(name, CORPUS_DIR)));
    const text = new TextDecoder(encoding).decode(bytes);
    samples.push({ label: `${name}（原样）`, markdown: text });
    samples.push({ label: `${name}（LF）`, markdown: text.replace(/\r\n?/g, '\n') });
  }
  return samples;
}

const SAMPLES = corpusSamples();

/** 行首判定：`\n` 之后、裸 `\r` 之后，或者文件开头。 */
function isLineStart(markdown: string, offset: number): boolean {
  if (offset === 0) {
    return true;
  }
  const before = markdown[offset - 1];
  // `\r\n` 的 `\r` 不算行首 —— 真正切行的是它后面那个 `\n`。
  return before === '\n' || (before === '\r' && markdown[offset] !== '\n');
}

// ---------------------------------------------------------------------------
// 判据
// ---------------------------------------------------------------------------

test('语料清单与解码口径对账：`corpus.json` 的每一份都在 `ENCODINGS` 里', () => {
  // 少了这一条，新增一份语料而忘了配编码时，上面那些循环会**少测一份**而且
  // 一声不响 —— "测试跑过了"与"这一份被测过了"是两件事。
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/roundtrip/corpus.json', import.meta.url)), 'utf8'),
  ) as { readonly cases: readonly { readonly name: string }[] };

  const declared = manifest.cases.map((item) => item.name).sort();
  const configured = Object.keys(ENCODINGS).sort();
  assert.deepEqual(configured, declared, '`ENCODINGS` 与 `corpus.json` 必须逐份对齐');
});

test('19 份语料 × 两种行尾：`ranges` 与 `nodes` 永远等长', () => {
  for (const { label, markdown } of SAMPLES) {
    const parts = renderDocumentParts(markdown);
    // 等长是"区间与节点一一对应"的全部基础：短一格就整体错位，
    // 而错位在调用方看起来只是"跳到了别的块"，不报错。
    assert.equal(parts.ranges.length, parts.nodes.length, `${label}：ranges 与 nodes 必须等长`);
  }
});

test('⚠️ 19 份语料 × 两种行尾：**一块 `null` 都没有**', () => {
  // 这一条与下面几条判据的分工：那几条都**跳过 `null`**（"一旦有区间就得可信"），
  // 所以"干脆全给 `null`"能让它们全绿 —— 那是最坏的情况（区间这一列白加了），
  // 却一声不响。这里把"算得出来"本身钉住。
  //
  // 语料里**没有脚注**，所以合法的 `null` 一份都不该出现；脚注那一条另测。
  // 哪天某份语料真的出现了 `null`，测试会红 —— 那说明有个块的 `token.map`
  // 是 `null` 而区间没兜住，需要**逐个决定**它该不该有区间，而不是放宽这条。
  for (const { label, markdown } of SAMPLES) {
    const parts = renderDocumentParts(markdown);
    const missing = parts.ranges
      .map((range, index) => (range === null ? index : -1))
      .filter((index) => index >= 0);
    assert.deepEqual(missing, [], `${label}：这些块给不出区间 ${JSON.stringify(missing)}`);
  }
});

test('19 份语料：区间按文档顺序、不重叠、两端都落在行首', () => {
  for (const { label, markdown } of SAMPLES) {
    const parts = renderDocumentParts(markdown);
    let previousTo = -1;

    for (const [index, range] of parts.ranges.entries()) {
      if (range === null) {
        // 这一条不负责"哪些块该有区间"（脚注区那条另测），只要求
        // **一旦有区间就得是可信的**。
        continue;
      }

      const where = `${label} 第 ${index} 块 ${JSON.stringify(range)}`;

      assert.ok(range.from >= 0 && range.from < range.to, `${where}：必须是半开区间且非空`);
      assert.ok(range.to <= markdown.length, `${where}：to 不能越过正文长度 ${markdown.length}`);

      // 顺序与不重叠：`to` 是"块之后那一行的行首"，所以下一块的 `from`
      // 至少与它相等。重叠的症状是"两块指向同一段源码"，增量解析会算错依赖。
      assert.ok(range.from >= previousTo, `${where}：与上一块重叠（上一块到 ${previousTo}）`);
      previousTo = range.to;

      // 两端落在行首。`from` 这一条能抓住"把行号当字符偏移用"那种错法 ——
      // 那种实现给出的数**偏小**、照样"指向块附近"，而且不报错。
      assert.ok(isLineStart(markdown, range.from), `${where}：from 不在行首`);
      assert.ok(
        range.to === markdown.length || isLineStart(markdown, range.to),
        `${where}：to 既不是文件末尾也不在行首`,
      );
    }
  }
});

test('19 份语料：从 `from` 切下去重渲染，第一块还是原来那一块', () => {
  // 上面那条只能证明"边界长得像边界"，证明不了"这一格对应的是**这一块**"。
  // 自证的做法与 `tableStarts` 那条判据同源：从区间起点切下去重新渲染，
  // 产出的第一块必须与原块**同类型**。
  //
  // 只比块类型、不比文字 —— 链接引用定义可能落在**前面的**块里
  // （`reference-links.md` 就是），切下去之后那个引用会退化成字面文本，
  // 文字必然不同；但块类型不受影响，而"跳错块"一定会先改变块类型。
  for (const { label, markdown } of SAMPLES) {
    const parts = renderDocumentParts(markdown);
    const blocks = splitBlocks(parts.nodes);
    assert.equal(blocks.length, parts.nodes.length, `${label}：前置自检，块数与节点数一致`);

    for (const [index, range] of parts.ranges.entries()) {
      if (range === null) {
        continue;
      }

      const replayed = splitBlocks(renderDocumentParts(markdown.slice(range.from)).nodes);
      const expected = blockTag(blocks[index] as (typeof blocks)[number]);
      const actual = replayed[0] === undefined ? undefined : blockTag(replayed[0]);

      assert.equal(actual, expected, `${label} 第 ${index} 块（从 ${range.from} 切下去）类型不同`);
    }
  }
});

test('首块区间从 0 开始 —— 整体没有漂一格', () => {
  // "把区间挂到下一个块上"这类错位不会破坏等长、也不会破坏有序，
  // 唯一明显的症状就是首块不从 0 开始了。所以这条单独存在。
  for (const { label, markdown } of SAMPLES) {
    const first = renderDocument(markdown).blockRanges[0];
    if (first === undefined || first === null) {
      continue;
    }
    assert.equal(first.from, 0, `${label}：首块应当从 0 开始`);
  }
});

test('⚠️ 文档以"不产出节点的块"开头时，首块区间**不从 0 开始**（这是对的）', () => {
  // 上一条说"首块从 0 开始"，但它的前提是**第一块有节点**。有两种块不产出
  // 任何节点：链接引用定义、整段只有注释的段落。此时"第一个节点"的区间起点
  // 就是它自己的位置 —— 一条只看 `from === 0` 的判据在这里会**误报**。
  const definition = '[a]: http://example.com\n\n正文\n';
  const fromDefinition = renderDocument(definition).blockRanges[0];
  assert.ok(fromDefinition !== undefined && fromDefinition !== null, '前置自检：正文那一块有区间');
  assert.equal(definition.slice(0, fromDefinition.from), '[a]: http://example.com\n\n');
  assert.equal(definition.slice(fromDefinition.from), '正文\n');

  const commented = '<!-- a -->\n\n正文\n';
  const fromComment = renderDocument(commented).blockRanges[0];
  assert.ok(fromComment !== undefined && fromComment !== null, '前置自检：正文那一块有区间');
  assert.equal(commented.slice(0, fromComment.from), '<!-- a -->\n\n');

  // 反过来：中间夹一个纯注释段，前后两块的区间都要正常，且**跳过**那一段。
  const middle = '正文\n\n<!-- a -->\n\n尾部\n';
  const ranges = renderDocument(middle).blockRanges;
  assert.equal(ranges.length, 2, '前置自检：纯注释段不产出节点');
  assert.equal(middle.slice(0, 3), '正文\n');
  assert.equal(middle.slice(16), '尾部\n');
  assert.deepEqual(ranges.map((range) => range?.from), [0, 16]);
});

test('顶层表格：`blockRanges` 里的 `from` 与 `tableStarts` 逐项相等', () => {
  // `tableStarts` 是这张表的特例（T9c 第五批），两者同源同一次计算。
  // 这条判据把"同源"钉成可执行的：哪天有人改了其中一条路径，这里会红。
  const markdown = [
    '| a |',
    '| --- |',
    '| 1 |',
    '',
    '中间一段',
    '',
    '| b |',
    '| --- |',
    '| 2 |',
    '',
    '| c |',
    '| --- |',
    '| 3 |',
    '',
  ].join('\n');

  const { nodes, ranges, tableStarts } = renderDocumentParts(markdown);
  assert.equal(tableStarts.length, 3, '前置自检：三张顶层表');

  const tableFroms = ranges
    .map((range, index) => {
      const node = nodes[index];
      return range !== null && node?.kind === 'element' && node.tag === 'table' ? range.from : -1;
    })
    .filter((value) => value >= 0);

  assert.deepEqual(tableFroms, tableStarts, '表格块区间的 from 必须与 tableStarts 逐项相等');

  // 也顺带钉住"起点指向表格那一行"这个更弱但更直观的事实。
  for (const start of tableStarts) {
    assert.equal(markdown[start], '|', `起点 ${start} 应当指向表格那一行`);
  }
});

test('⚠️ 脚注区那一步给 `null` —— `token.map` 为 `null` 的真实分支', () => {
  // 脚注区（`footnote_block_open`）是 `footnote.ts` **在 token 流末尾拼出来的**
  // 结构，它没有对应的源码行，`token.map` 是 `null`。这是今天唯一真实可达的
  // "给不出区间"的块 —— 它证明 `null` 不是理论状态。
  //
  // 两种脚注形态都测：末块是段落（返回链接落在段落里）与末块是列表
  // （返回链接落在脚注项上）。两条路径产出同一个 `<section>`，区间都该是 `null`。
  for (const markdown of ['正文[^1]\n\n[^1]: 注\n', '正文[^1]\n\n[^1]:\n    - 一\n    - 二\n']) {
    const { nodes, ranges } = renderDocumentParts(markdown);

    assert.equal(nodes.length, 2, '前置自检：正文一块 + 脚注区一块');
    assert.equal(nodes[1]?.kind === 'element' ? nodes[1].tag : undefined, 'section');
    assert.deepEqual(ranges[0], { from: 0, to: 7 }, '正文那一块的区间正常');
    assert.equal(ranges[1], null, '脚注区没有源码行 ⇒ 必须给 null');
  }
});

test('⚠️ 纯 CR 换行：每一块都有区间（三种行尾都要切）', () => {
  // `lineOffsets` 漏掉裸 `\r` 的症状是**静默的**：`lineStarts[行号]` 取到
  // `undefined` ⇒ 区间给 `null`、`tableStarts` 少一项 ⇒ 一份 CR 文档既拿不到
  // 块区间、也点不动表格，而没有任何一处报错。
  //
  // 修复前实测：18 个顶层块里 17 个 `null`，唯一非 null 的那个从 0 覆盖到全文
  // （因为 `to` 也退到了 `length`）。这条判据同时钉住"没有 null"与
  // "表格起点还在"。
  const bytes = readFileSync(fileURLToPath(new URL('cr-utf8.md', CORPUS_DIR)));
  const markdown = new TextDecoder('utf-8').decode(bytes);
  assert.ok(markdown.includes('\r') && !markdown.includes('\r\n'), '前置自检：这份语料是纯 CR 行尾');

  const { nodes, ranges, tableStarts } = renderDocumentParts(markdown);
  assert.ok(nodes.length > 1, '前置自检：这份语料不止一块');
  assert.deepEqual(
    ranges.filter((range) => range === null),
    [],
    'CR 文档不该有任何 null 区间',
  );
  assert.equal(tableStarts.length, 1, 'CR 文档里的表格起点照样要记');
  const start = tableStarts[0];
  assert.ok(start !== undefined, '前置自检：起点取得到');
  assert.equal(markdown.slice(start, start + 1), '|');
});

test('两道工序 1:1：提示框与任务列表都不改节点数', () => {
  // `blockRanges` 与 `nodes` 等长**不是**结构上必然的 —— 它是这两道工序
  // "不改节点数"这条不变量的结论。这里直接对工序函数断言，而不只对
  // `renderDocument` 的结果断言：后者一旦不等就整列退化，症状消失、原因还在。
  const cases = [
    '> [!NOTE]\n> 提示\n',
    '- [ ] 未完成\n- [x] 完成\n',
    '> [!NOTE]\n> - [ ] 嵌套任务\n',
    '> [!WARNING]\n> 提示\n\n- [ ] 任务\n',
    '# 标题\n\n段落\n',
  ];

  for (const markdown of cases) {
    const { nodes } = renderDocumentParts(markdown);
    const withCallouts = applyCallouts(nodes);
    const withTasks = applyTaskLists(withCallouts);

    assert.equal(withCallouts.length, nodes.length, `提示框工序改了节点数：${JSON.stringify(markdown)}`);
    assert.equal(withTasks.length, withCallouts.length, `任务列表工序改了节点数：${JSON.stringify(markdown)}`);
  }
});

test('`renderDocument` 的 `blockRanges` 与 `renderDocumentParts().ranges` 逐项相同', () => {
  // 长度一旦不等就整列退化成 `null`。这条判据证明"退化分支没被走到"——
  // 上面那道 1:1 判据是**原因**，这条是**结果**，两条都要。
  for (const { label, markdown } of SAMPLES) {
    const parts = renderDocumentParts(markdown);
    const { blockRanges } = renderDocument(markdown);

    assert.equal(blockRanges.length, parts.ranges.length, `${label}：长度不该退化`);
    assert.deepEqual(blockRanges, parts.ranges, `${label}：内容必须逐项相同`);
  }
});

test('空文档 / 只有换行：三个数组都是空数组（不是 `undefined`，也不是 `[null]`）', () => {
  for (const markdown of ['', '\n', '\n\n', '\n\r\n\n']) {
    const parts = renderDocumentParts(markdown);
    assert.deepEqual(parts.nodes, [], `nodes：${JSON.stringify(markdown)}`);
    assert.deepEqual(parts.ranges, [], `ranges：${JSON.stringify(markdown)}`);

    const { blockRanges } = renderDocument(markdown);
    assert.deepEqual(blockRanges, [], `blockRanges：${JSON.stringify(markdown)}`);
  }
});
