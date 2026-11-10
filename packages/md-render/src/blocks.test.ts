/**
 * 内置块插件表的测试。
 *
 * 跑法：`node --test src/*.test.ts`。
 *
 * 这一层的失败形态是"登记表和真实渲染输出对不上"：`render.ts` 产出某个标签，
 * 而表里没人认它 —— 于是那块掉进兜底的 24px 里，spacer 全错、滚动条乱跳，
 * 而**没有任何报错**。所以下面最重要的一条不是"每个插件单独能用"，
 * 而是"**真实渲染出来的每一块都被正确地认领了**"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import katex from 'katex';

import { type Block, type BlockRange, splitBlocks } from './block.ts';
import {
  BUILTIN_PLUGINS,
  DEFAULT_BLOCK_METRICS,
  makeBuiltinPlugins,
  type BlockMetrics,
  type BuiltinPluginOptions,
} from './blocks.ts';
import { type CodeToken, type HighlightResult } from './code/highlight.ts';
import {
  findCodeChild,
  HIGHLIGHT_STATE_ATTR,
  HIGHLIGHT_STATE_DEGRADED,
  HIGHLIGHT_STATE_RENDERED,
  type HighlightSource,
} from './code/paint.ts';
import { createFakeDom, fakeElement, type FakeElement, type FakeNode } from './fake-dom.ts';
import { TEST_TRANSLATE } from './test-translate.ts';
import { flush, manualClipboard } from './test-clipboard.ts';
import { createKatexRenderer, KATEX_RENDERER_NAME } from './math/katex.ts';
import { MATH_STATE_ATTR, MATH_STATE_DEGRADED, MATH_STATE_RENDERED } from './math/paint.ts';
import { mathElement } from './math/syntax.ts';
import { createMathRegistry, type MathRegistry } from './math/tex.ts';
import { createNode } from './mount.ts';
import { element, text, type RenderNode } from './node.ts';
import { createRegistry, FALLBACK_BLOCK_NAME } from './registry.ts';
import { renderDocument } from './render.ts';
import { ALIGN_ATTR } from './table/model.ts';
import {
  ARIA_SORT_ATTR,
  SORT_ASCENDING,
  SORT_DESCENDING,
  SORT_NONE,
  TABLE_CHART_ATTR,
  TABLE_COPY_ATTR,
  TABLE_COPY_FORMAT_ATTR,
  TABLE_FILTER_ATTR,
  TABLE_LABEL_ATTR,
  TABLE_MENU_COLUMN_ATTR,
  TABLE_SORT_ATTR,
  TABLE_VALUE_ATTR,
  TABLE_VISIBLE_ATTR,
} from './table/paint.ts';

import {
  CODE_COPY_ATTR,
  CODE_FOLD_ATTR,
  CODE_HEAD_ATTR,
  CODE_LABEL_ATTR,
  CODE_TOGGLE_ATTR,
  FOLD_COLLAPSED,
  FOLD_EXPANDED,
} from './code/chrome.ts';
import { COPY_IDLE } from './copy.ts';

/** 一组手挑的尺寸，让下面的断言可以写成精确数字。 */
const METRICS: BlockMetrics = {
  lineHeight: 20,
  charsPerLine: 10,
  paragraphGap: 5,
  codeLineHeight: 12,
  codePadding: 8,
  codeHeadHeight: 7,
  codeFoldBarHeight: 9,
  tableMenuHeight: 11,
  headingLineHeight: 30,
  rowExtra: 4,
  chartHeight: 300,
  mathLineHeight: 33,
  imageHeight: 250,
};

const registry = createRegistry(pluginsWith(METRICS));

function blockOf(
  tag: string,
  attrs: Record<string, string> = {},
  children: readonly RenderNode[] = [],
): Block {
  return { id: 'b0', index: 0, node: element(tag, attrs, children), range: null };
}

/** 把一段 Markdown 渲染出来，按块解析，返回每块的插件名。 */
function kindsFor(markdown: string): string[] {
  return splitBlocks(renderDocument(markdown).nodes).map((block) => registry.resolve(block).name);
}

// ---------------------------------------------------------------------------
// 登记表本身
// ---------------------------------------------------------------------------

test('登记表恰好含一条兜底，其余名字互不重复', () => {
  const names = BUILTIN_PLUGINS.map((plugin) => plugin.name);

  assert.equal(names.filter((name) => name === FALLBACK_BLOCK_NAME).length, 1);
  assert.equal(new Set(names).size, names.length, '插件名有重复');
  // `createRegistry` 会自己校验，这里再显式走一遍：万一校验被删了，这条会红。
  assert.doesNotThrow(() => createRegistry(BUILTIN_PLUGINS));
});

test('登记表覆盖了 render.ts 今天会产出的全部块级标签', () => {
  // 这条是"迁进注册表"这句话的可执行版本：把 render.ts 的块级产出逐个列出来，
  // 任何一个没被认领就会落到兜底 —— 断言直接点名是谁漏了。
  //
  // ⚠️ 注意 `raw-html` **不在**这张表里，原因见下一条用例。
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['# 标题', 'heading'],
    ['##### 五级标题', 'heading'],
    ['普通段落。', 'paragraph'],
    ['- 甲\n- 乙', 'list'],
    ['1. 甲\n2. 乙', 'list'],
    ['> 引用', 'blockquote'],
    ['| 名 | 值 |\n| --- | --- |\n| 甲 | 1 |', 'table'],
    ['```rust\nfn main() {}\n```', 'code'],
    ['```\n无语言标注\n```', 'code'],
    ['$$x^2$$', 'math'],
    ['```math\nx^2\n```', 'math'],
    ['---', 'hr'],
    ['![图](a.png)', 'image'],
    ['![图](a.png "图注")', 'image'],
    ['[![图](a.png)](https://example.com)', 'image'],
    // 反向：段落里**还有文字**时不许被 image 抢走 —— 判据是"恰好一张图"，
    // 放宽成"段里有图"会让大量带图正文被套上 figure。
    ['看这张 ![图](a.png) 吧', 'paragraph'],
  ];

  for (const [markdown, expected] of cases) {
    assert.deepEqual(kindsFor(markdown), [expected], `「${markdown.split('\n')[0]}」没被 ${expected} 认领`);
  }
});

test('raw-html 与 chart 今天都没有生产者，但契约先落（各配一条断言）', () => {
  // 写这条用例时抓到一个事实，值得留在这里：
  // `render.ts` 以 **`html: false`** 构造引擎（M0 的安全选择，无 HTML 解析器、
  // 无 XSS 面），于是 markdown-it 根本不会产出 `html_block` token ——
  // render.ts 里那个 `div[data-raw-html]` 分支**今天不可达**，
  // 写进 Markdown 的 `<div>` 会作为**可见文本**出现在段落里。
  //
  // 实测：`<div>裸 HTML 块</div>` 解析出来是 `paragraph`。
  assert.deepEqual(kindsFor('<div>裸 HTML 块</div>'), ['paragraph']);

  // 一个"没有生产者"的插件因此只能用手造的块来验。它不是死代码：
  // 它是 render.ts 已有的分支（等 HTML 开关打开）。
  assert.equal(registry.resolve(blockOf('div', { 'data-raw-html': 'true' })).name, 'raw-html');

  // ⚠️ T8d 摘掉了 `chart` 插件（原本认 `div[data-block="chart"]`）。这条断言是它的
  // **反向断言**：那个形状现在**不该**被任何插件认领 —— 它要落到 `fallback` 上。
  // 留着它，是为了让"哪天有人把 `chart` 加回来"这件事在测试里显形，
  // 而不是变成一个悄悄多出来的匹配分支。
  assert.equal(
    registry.resolve(blockOf('div', { 'data-block': 'chart' })).name,
    'fallback',
    '`div[data-block="chart"]` 又被某个插件认领了 —— T8d 摘掉它是因为没有生产者（见 blocks.ts 的优先级表）',
  );
});

test('一篇混合文档里每一块都被正确认领，且顺序与文档一致', () => {
  const markdown = [
    '# 大标题',
    '',
    '第一段正文。',
    '',
    '- 列表甲',
    '- 列表乙',
    '',
    '> 一段引用',
    '',
    '| 名 | 值 |',
    '| --- | --- |',
    '| 甲 | 1 |',
    '',
    '```rust',
    'fn main() {}',
    '```',
    '',
    '---',
    '',
    '最后一段。',
  ].join('\n');

  assert.deepEqual(kindsFor(markdown), [
    'heading',
    'paragraph',
    'list',
    'blockquote',
    'table',
    'code',
    'hr',
    'paragraph',
  ]);
});

test('未知标签落到兜底 —— 这条路径是可达的，不是摆设', () => {
  // 兜底若不可达，它就没被测过；而它恰恰是"新增块类型忘了登记"时的安全网。
  assert.equal(registry.resolve(blockOf('article')).name, FALLBACK_BLOCK_NAME);
  assert.equal(registry.resolve(blockOf('div', {})).name, FALLBACK_BLOCK_NAME);
});

test('裸文本块落到兜底（内容不会消失）', () => {
  const [block] = splitBlocks([text('裸文本')]);

  assert.equal(registry.resolve(block!).name, FALLBACK_BLOCK_NAME);
});

// ---------------------------------------------------------------------------
// estimateHeight：验收点名的三种
// ---------------------------------------------------------------------------

test('段落按字数估算，且全宽/半宽折算正确', () => {
  // charsPerLine = 10。10 个全宽字恰好一行 → 1 × 20 + 5 = 25。
  assert.equal(registry.estimateHeight(blockOf('p', {}, [text('中文中文中文中文中文')])), 25);
  // 20 个 ASCII 字符 = 10 个全宽宽度 → 同样一行。折算错了这里会差一倍。
  assert.equal(registry.estimateHeight(blockOf('p', {}, [text('a'.repeat(20))])), 25);
  // 三行：3 × 20 + 5 = 65。
  assert.equal(registry.estimateHeight(blockOf('p', {}, [text('中'.repeat(30))])), 65);
});

test('空段落也占一行（不是 0）', () => {
  assert.equal(registry.estimateHeight(blockOf('p', {}, [])), 25);
});

test('代码块按行数估算（含头部条；够长时按**折叠态**算）', () => {
  const code = (body: string): Block =>
    blockOf('pre', { 'data-block': 'code' }, [element('code', {}, [text(body)])]);
  const head = METRICS.codeHeadHeight;
  const bar = METRICS.codeFoldBarHeight;
  /** `n` 行代码（每行一个字符）。尾换行不算一行，所以这是精确的 n 行。 */
  const lines = (n: number): string => 'a\n'.repeat(n);

  // 前置自检：这两个尺寸在下面的数字里真被用到了，且不相等（写反了能看出来）。
  assert.equal(head, 7);
  assert.equal(bar, 9);

  // 3 行 → 3 × 12 + 8 + 7 = 51。短块**没有**折叠条。
  assert.equal(registry.estimateHeight(code('a\nb\nc\n')), 51);
  // 尾换行不算一行 —— 围栏代码块的正文总是以换行结尾，多算一行会让每个
  // 代码块都偏高 12px，一堆代码块下来 spacer 就偏出一屏。
  assert.equal(registry.estimateHeight(code('a\n')), 27);
  // 空代码块仍占一行。
  assert.equal(registry.estimateHeight(code('')), 27);

  // 阈值两侧：恰好 30 行**不折**，于是没有折叠条；31 行折，多一条折叠条
  // 且只按可见的 30 行算。`>30` 写成 `>=30` 的话第一条会多 9px。
  assert.equal(registry.estimateHeight(code(lines(30))), 30 * 12 + 8 + head);
  assert.equal(registry.estimateHeight(code(lines(31))), 30 * 12 + 8 + head + bar);

  // 长块按**可见行数**算，不是总行数：100 行 → 30 × 12 + 8 + 7 + 9 = 384。
  // 改回"按总行数"（100 × 12 + … = 1224）这条会红 —— 而那正是长代码块
  // spacer 多撑出一屏的原因。
  assert.equal(registry.estimateHeight(code(lines(100))), 384);
});

test('估算里的两条装具尺寸都会真的用上（删任一项都要红）', () => {
  const code = (body: string): Block =>
    blockOf('pre', { 'data-block': 'code' }, [element('code', {}, [text(body)])]);
  // 只改 `codeHeadHeight`，短块的高度必须跟着变 —— 否则那一项是死的。
  const bigger = createRegistry(
    pluginsWith({ ...METRICS, codeHeadHeight: METRICS.codeHeadHeight + 100 }),
  );
  assert.equal(
    bigger.estimateHeight(code('a\n')) - registry.estimateHeight(code('a\n')),
    100,
    'codeHeadHeight 必须进估算',
  );
  // 折叠条只在可折叠的块上：改它，短块**不动**、长块 +100。
  const tallerBar = createRegistry(
    pluginsWith({ ...METRICS, codeFoldBarHeight: METRICS.codeFoldBarHeight + 100 }),
  );
  assert.equal(
    tallerBar.estimateHeight(code('a\n')) - registry.estimateHeight(code('a\n')),
    0,
    '短块没有折叠条',
  );
  assert.equal(
    tallerBar.estimateHeight(code('a\n'.repeat(100))) -
      registry.estimateHeight(code('a\n'.repeat(100))),
    100,
  );

  // 默认尺寸里这两项也是正的有限数（`assertMetrics` 只管注入的那一份）。
  assert.ok(DEFAULT_BLOCK_METRICS.codeHeadHeight > 0);
  assert.ok(DEFAULT_BLOCK_METRICS.codeFoldBarHeight > 0);
});

test('T8d 摘掉 `chart` 插件之后，`div[data-block="chart"]` 不再有任何专属待遇', () => {
  // T1 时它是"契约先落、生产者后到"的占位（§4.2 点名"对图表给一个固定占位高度"）。
  // T8c 把图块定成 `pre[data-block="code"]` + 引擎名语言，T8d 又定下本批只做 ECharts
  // （Chart.js 只能出 canvas、与整条 SVG 中心的管线冲突），于是那个生产者不会来。
  //
  // §4.2 的固定占位由 `graph` 插件承担 —— 它的 `estimateHeight` 同样是
  // `metrics.chartHeight`、`isHeavy` 同样是 `true`，见本文件末尾那条用例。
  const block = blockOf('div', { 'data-block': 'chart' });
  assert.equal(registry.resolve(block).name, 'fallback', '这个形状又被某个插件认领了');
  assert.notEqual(
    registry.estimateHeight(block),
    METRICS.chartHeight,
    '还有插件在给这个形状固定占位 —— 那是被摘掉的 `chart` 插件又回来了',
  );
  assert.equal(registry.isHeavy(block), false, '还有插件把这个形状标成重组件');
});

test('普通块都不是重组件（全标成重组件等于"视口优先"失去意义）', () => {
  // 这条原本挂在被摘掉的 `chart` 用例里。摘插件不该把判据一起摘掉：
  // `isHeavy` 是"要不要走视口优先调度"的开关，全标成 `true` 会让
  // `virtual.ts` 把每一块都推迟 —— 而"推迟"的收益来自"大部分块不进视口"。
  for (const markdown of ['# 标题', '段落', '- 甲', '> 引用', '```\ncode\n```']) {
    const blocks = splitBlocks(renderDocument(markdown).nodes);
    for (const block of blocks) {
      assert.equal(registry.isHeavy(block), false, `「${markdown}」不该是重组件`);
    }
  }
});

test('公式块按**源码行数**估算，不是固定高度（长公式用常数会差出一屏）', () => {
  const display = (body: string): Block => blockOf('div', { 'data-block': 'math' }, [text(body)]);

  // `METRICS.mathLineHeight` = 33，`paragraphGap` = 5。
  // 单行 → 1 × 33 + 5 = 38。
  assert.equal(registry.estimateHeight(display('x^2')), 38);
  // 三行 → 3 × 33 + 5 = 104。改回固定高度的话这条会红。
  assert.equal(registry.estimateHeight(display('a\nb\nc')), 104);
  // 空源码仍占一行（```` ```math ```` 空围栏会走到这里）—— 不是 0。
  // ⚠️ 这一行**不是**靠 `Math.max(1, …)` 兜出来的：`lineCount('')` 本身就是 1
  // （`block.ts` 的既定口径，`code/plan.test.ts` 里也钉过）。把那个 `Math.max`
  // 删掉这条不会红 —— 它钉的是"空公式的高度不是 0"这个**行为**，
  // 而不是某一行实现（突变验证里记为 equivalent，不是盲区）。
  assert.equal(registry.estimateHeight(display('')), 38);
});

test('公式块被标成重组件（KaTeX 属于"视口优先 + 延迟挂载"那一类）', () => {
  assert.equal(registry.isHeavy(blockOf('div', { 'data-block': 'math' })), true);

  // ⚠️ 行内公式是 `span[data-math="inline"]`，**没有** `data-block` ——
  // 它待在 `<p>` 里，由 paragraph 兜着，不该被 math 插件认领。
  // 认领了的话，一段带行内公式的普通段落会被当成"重组件"延迟挂载。
  assert.equal(registry.resolve(blockOf('span', { 'data-math': 'inline' })).name, FALLBACK_BLOCK_NAME);
  assert.equal(registry.isHeavy(blockOf('span', { 'data-math': 'inline' })), false);
});

test('图片块按"固定图高 + 图注行数"估算（图本身的尺寸树里没有）', () => {
  // `METRICS.imageHeight` = 250、`lineHeight` = 20、`paragraphGap` = 5、
  // `charsPerLine` = 10。
  const image = (attrs: Record<string, string>): Block => blockOf('p', {}, [element('img', attrs, [])]);

  // 没有图注：250 + 0 + 5 = 255。
  assert.equal(registry.estimateHeight(image({ src: 'a.png' })), 255);
  // 图注恰好一行全宽字：250 + 20 + 5 = 275。
  assert.equal(registry.estimateHeight(image({ src: 'a.png', title: '中文中文中文中文中文' })), 275);
  // 图注三行：250 + 3 × 20 + 5 = 315。写成固定高度的话这条会红。
  assert.equal(registry.estimateHeight(image({ src: 'a.png', title: '中'.repeat(25) })), 315);
  // 空白 title 等于没写（与 `captionOf` 同一口径，两处不一致会算出多一行的 spacer）。
  assert.equal(registry.estimateHeight(image({ src: 'a.png', title: '   ' })), 255);
});

test('图片块被标成重组件（§4.2 把图片列进"视口优先 + 懒加载"）', () => {
  const blocks = splitBlocks(renderDocument('![图](a.png)\n').nodes);
  assert.equal(blocks.length, 1, '前置自检：样例应当只有一个块');
  assert.equal(registry.isHeavy(blocks[0]!), true);
});

test('段落里**带文字**的图不是图片块 —— 那只是一段有图的正文', () => {
  // 与"认领表覆盖"那条里的反向用例配成一对：这里从 `imageFigure` 的判据侧再看一遍。
  // 放宽成"段里有图"的话，`看这张 ![图](a.png) 吧` 会被套上 figure，
  // 而那段文字会被卷进图注区域。
  const withText = splitBlocks(renderDocument('看这张 ![图](a.png) 吧\n').nodes)[0];
  assert.ok(withText !== undefined);
  assert.equal(registry.resolve(withText).name, 'paragraph');
  assert.equal(registry.isHeavy(withText), false);
});

test('每一块都能给出有限的正高度（虚拟化的底线）', () => {
  const markdown = [
    '# 标题',
    '',
    '段落。',
    '',
    '- 甲',
    '',
    '> 引用',
    '',
    '| 名 | 值 |',
    '| --- | --- |',
    '| 甲 | 1 |',
    '',
    '```rust',
    'fn main() {}',
    '```',
    '',
    '$$E = mc^2$$',
    '',
    '```math',
    '\\frac{1}{2}',
    '```',
    '',
    '---',
    '',
    '<div>裸 HTML</div>',
    '',
    '![图](a.png "图注")',
  ].join('\n');

  for (const block of splitBlocks(renderDocument(markdown).nodes)) {
    const height = registry.estimateHeight(block);
    assert.ok(
      Number.isFinite(height) && height > 0,
      `块 ${block.index}（${registry.resolve(block).name}）的高度估算坏了：${String(height)}`,
    );
  }
});

test('标题 / 引用 / 列表 / 表格的估算都跟着公式走', () => {
  // 标题：1 行 × 30 + 5 = 35。
  assert.equal(registry.estimateHeight(blockOf('h2', {}, [text('短标题')])), 35);
  // 引用：按段落公式。
  assert.equal(registry.estimateHeight(blockOf('blockquote', {}, [text('中'.repeat(10))])), 25);
  // 列表：2 项 → 2 × (20 + 4) + 5 = 53。
  const list = blockOf('ul', {}, [element('li', {}, [text('甲')]), element('li', {}, [text('乙')])]);
  assert.equal(registry.estimateHeight(list), 53);
  // 表格：2 行（表头 + 一行） → 2 × (20 + 4) + 5 + **11** = 64。
  // ⚠️ 那个 11 是**交互条**（`tableMenuHeight`，T10b 加的）—— 它是**固定一项**，
  // 不随行数放大（下一条用例专门钉这件事）。
  const table = blockOf('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', {}, [text('名')])])]),
    element('tbody', {}, [element('tr', {}, [element('td', {}, [text('甲')])])]),
  ]);
  assert.equal(registry.estimateHeight(table), 64);
  // 分割线：一行行高。
  assert.equal(registry.estimateHeight(blockOf('hr')), METRICS.lineHeight);
});

// ---------------------------------------------------------------------------
// 尺寸注入
// ---------------------------------------------------------------------------

test('尺寸可注入，且换一组尺寸会改变估算', () => {
  // 基于 METRICS 改，不是基于 DEFAULT —— 基于 DEFAULT 的话段距会跟着默认值走，
  // 断言算出来的数是 61 而不是 45（这个错我当场踩了一次，留着提醒）。
  const doubled = createRegistry(
    pluginsWith({ ...METRICS, lineHeight: METRICS.lineHeight * 2 }),
  );
  const paragraph = blockOf('p', {}, [text('中'.repeat(10))]);

  assert.equal(doubled.estimateHeight(paragraph), 45); // 1 × 40 + 5
});

test('尺寸里有坏值时抛错，而不是拿它去算', () => {
  // 0 / 负数 / NaN 会让估算变成 Infinity 或 NaN —— 而注册表出口会把它们
  // 悄悄换成默认高度，于是"尺寸表配错了"这件事就再也没人发现。
  // 所以在**入口**抛。
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => pluginsWith({ ...DEFAULT_BLOCK_METRICS, charsPerLine: bad }),
      RangeError,
      `charsPerLine=${String(bad)} 应当抛错`,
    );
  }
});

test('默认尺寸全部是正的有限数', () => {
  for (const [key, value] of Object.entries(DEFAULT_BLOCK_METRICS)) {
    assert.ok(Number.isFinite(value) && value > 0, `默认尺寸 ${key} 不合法：${String(value)}`);
  }
});

// ---------------------------------------------------------------------------
// 突变验证补的三个洞
//
// 这一节不是"再补点覆盖率"，是突变验证（对实现做"故意改坏"，看测试红不红）
// 当场抓出来的三条**没牙的断言**：源码改了行为、测试全绿。原文与实测见
// `docs/04-后续计划.md` T1 的突变验证记录。
// ---------------------------------------------------------------------------

test('空表格也占一行（0 行会让 spacer 与滚动手感脱节）', () => {
  // 洞：原来只测了 2 行的表。把 `Math.max(1, rows)` 里的 Math.max 删掉后，
  // 空表估成 `0 × 24 + 5 = 5`（比一行还矮），测试全绿 —— 因为没人测过 0 行。
  //
  // 今天 render.ts 产不出 0 行的表（GFM 表头必占一行），所以这个 Math.max
  // 是**防御性**的。但防御性代码如果没有断言，重构时就会被当成"多余的"删掉，
  // 而删掉的那一刻恰好是有人真的产出一张空表的那一刻。
  const empty = blockOf('table', {}, [element('thead', {}, []), element('tbody', {}, [])]);

  // 1 行 → 1 × (20 + 4) + 5 + 11（交互条）= 40。
  assert.equal(registry.estimateHeight(empty), 40);
  assert.ok(registry.estimateHeight(empty) > METRICS.lineHeight, '空表至少要比一行高');
});

test('⚠️ 表格的交互条高度是**固定一项**，不随行数放大', () => {
  // 单看一个行数分不出"固定项"与"按行加"是不是同一个数 —— 所以要两个行数：
  // 若实现写成 `rows * (lineHeight + rowExtra + tableMenuHeight)`（把交互条折进
  // 每一行），1 行给 `1 × 35 + 5 = 40`（**碰巧**等于正确值），3 行却给
  // `3 × 35 + 5 = 110`（正确是 88）。只测一行的那种写法会整整齐齐地绿。
  const oneRow = blockOf('table', {}, [element('thead', {}, [element('tr', {}, [])])]);
  const threeRows = blockOf('table', {}, [
    element('thead', {}, [element('tr', {}, [])]),
    element('tbody', {}, [element('tr', {}, []), element('tr', {}, [])]),
  ]);

  assert.equal(registry.estimateHeight(oneRow), 1 * (20 + 4) + 5 + 11);
  assert.equal(registry.estimateHeight(threeRows), 3 * (20 + 4) + 5 + 11);
  // 两个行数之间的差必须**正好**是两行的行高 + 行距：交互条那一项在两次里各算
  // 一次、被减掉，所以它不参与差值。
  assert.equal(registry.estimateHeight(threeRows) - registry.estimateHeight(oneRow), 2 * (20 + 4));
});

test('没有 data-block="code" 的 pre 不被代码插件认领', () => {
  // 洞：原来把 `blockTag === 'pre'` 整条放宽（去掉 data-block 判定）也全绿 ——
  // 因为今天 render.ts 里每一个 `pre` 都带 `data-block="code"`，两条判定在
  // 真实输出上恰好等价。这正是"契约先落"要防的未来退化：M2 的 Mermaid /
  // 图表宿主也是 `pre` 或 `div`，那时放宽的判定会把它们抢走。
  const bare = blockOf('pre', {}, [element('code', {}, [text('裸 pre')])]);
  const proper = blockOf('pre', { 'data-block': 'code' }, [element('code', {}, [text('真代码')])]);

  assert.equal(registry.resolve(bare).name, FALLBACK_BLOCK_NAME, '裸 pre 不许被 code 抢走');
  assert.equal(registry.resolve(proper).name, 'code');
});

test('内置插件的优先级分组被钉住（解析顺序不是随便排的）', () => {
  // 洞：原来只测了**自造**插件的排序，内置表的 priority 数值改掉（比如把
  // `code` 从 60 降到 30）没有任何断言会红 —— 而优先级只在"两个插件都能接
  // 同一块"时才生效，恰恰是最难从真实输出里观察到的一类退化。
  const ordered = registry.plugins();
  const nameOf = (name: string): number => ordered.findIndex((plugin) => plugin.name === name);
  const priorityOf = (name: string): number => {
    const found = ordered.find((plugin) => plugin.name === name);
    assert.ok(found !== undefined, `内置表里没有 ${name}`);
    return found.priority;
  };

  // 1) 公开列表本身必须是非递增的。
  for (let i = 1; i < ordered.length; i += 1) {
    assert.ok(
      (ordered[i - 1]?.priority ?? 0) >= (ordered[i]?.priority ?? 0),
      `解析顺序在 ${ordered[i]?.name} 处不是非递增的`,
    );
  }
  // 2) 段落是"最通用"的那一个，必须排在所有具体块之后。
  //    ⚠️ 这份名单是**逐个写死**的（不是从 `registry.plugins()` 推出来的）：
  //    从表里推的话，"某个具体块被摘掉了"这件事会静默通过。
  for (const specific of ['heading', 'list', 'blockquote', 'hr', 'code', 'table', 'math', 'image']) {
    assert.ok(
      priorityOf('paragraph') < priorityOf(specific),
      `段落应当排在 ${specific} 之后（更通用的判定优先级更低）`,
    );
  }
  // 3) "带专属属性的结构块"共用最高档，且判定的属性比标签名更具体。
  //    ⚠️ 名单**逐个写死**：T8d 之前这里还有第四个 `chart`（认
  //    `div[data-block="chart"]`）—— 它没有生产者，已被摘掉（见 blocks.ts 的优先级表）。
  //    写成"集合相等"而不是"计数相等"：计数相等会让"摘掉一个又加进来一个"静默通过。
  assert.equal(priorityOf('code'), priorityOf('table'));
  assert.deepEqual(
    ordered
      .filter((plugin) => plugin.priority === priorityOf('code'))
      .map((plugin) => plugin.name)
      .sort(),
    ['code', 'math', 'table'],
    '60 档的插件集合变了 —— 多出来的那个多半是没有生产者的（`chart` 被摘掉就是这个原因）',
  );
  // 3b) 图片块单独一档：它的标签就是 `p`，判据是**内容**（子节点结构），
  //     所以必须比"判标签"那一档低、比通用段落高。并进 50 的话，
  //     "判据强弱"这件事在数字上就看不见了。
  assert.ok(priorityOf('image') < priorityOf('blockquote'), 'image 应当低于判标签的那一档');
  assert.ok(priorityOf('image') > priorityOf('paragraph'));
  // 4) 兜底不在公开列表里，但它的优先级必须低于所有人。
  assert.equal(nameOf(FALLBACK_BLOCK_NAME), -1, '兜底不该出现在 plugins() 里');
  const raw = pluginsWith(METRICS);
  const fallbackPriority = raw.find((plugin) => plugin.name === FALLBACK_BLOCK_NAME)?.priority ?? 0;
  for (const plugin of ordered) {
    assert.ok(fallbackPriority < plugin.priority, `兜底优先级必须低于 ${plugin.name}`);
  }
});

// ---------------------------------------------------------------------------
// 公式的 mounter（`BuiltinPluginOptions.math`）
// ---------------------------------------------------------------------------

/** 真 KaTeX 的注册表。挂载要验的是"真的画出来了"，不是"调了渲染器"。 */
function kaTeXRegistry(): MathRegistry {
  return createMathRegistry([[KATEX_RENDERER_NAME, createKatexRenderer(katex)]]);
}

/** 替身元素 → `BlockPlugin.mount` 要的 `HTMLElement`（形式 cast，见 `fake-dom.ts`）。 */
function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

/** 拿一篇样例的第一个块，并前置断言它确实是公式块。 */
function firstBlock(markdown: string): Block {
  const block = splitBlocks(renderDocument(markdown).nodes)[0];
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');
  assert.equal(registry.resolve(block).name, 'math', `前置自检：「${markdown}」应当是公式块`);
  return block;
}

test('没注入渲染器时挂载公式块**点名报错** —— 不许把"链路没接"伪装成"这块本来就空"', () => {
  // 这是 `registry.ts` 从 T1 就定下的约定：没有 mounter 是合法的，
  // 但 `mount()` 必须抛一条点名的错误，而不是安静地挂出一块空白。
  const fake = createFakeDom();
  const el = fakeElement(fake, 'div');

  assert.throws(
    () => registry.mount(firstBlock('$$x^2$$'), asElement(el)),
    /"math" 还没有 mounter/,
  );
  // ⚠️ 这条断言依赖一个替身的细节：`createElement` **不记 log**（记 log 的是
  // `setAttribute` / `append` / `textContent` 这些）。所以"log 是空的"读作
  // **"没碰那个传进来的元素"**，而不是"什么都没造出来"。
  // 谁哪天给 `createElement` 加上记 log，这条会红 —— 那是对的，改注释别改断言。
  assert.deepEqual(fake.log, [], '报错之前不该碰元素 —— 失败要停在配置层，别留下半个 DOM');
});

test('注入渲染器后挂载公式块：源码换成 KaTeX 产物，状态是 rendered', () => {
  const fake = createFakeDom();
  const block = firstBlock('$$\nf(x) = x^2\n$$');
  // 用**真实建树路径**造元素 —— `registry.mount()` 的入参本来就是它，
  // `data-latex` 这些属性是 `createNode` 按渲染树逐条设上去的，不是油漆刷的。
  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  const mounter = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const handle = mounter.mount(block, asElement(el));

  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);
  assert.match(el.innerHTML ?? '', /class="katex"/);
  assert.equal(
    el.attrs['data-latex'],
    'f(x) = x^2',
    'data-latex 必须留着 —— 增量更新（handle.update）靠它重读源码',
  );
  assert.equal(el.attrs['data-block'], 'math');
  assert.equal(typeof handle.destroy, 'function', '挂载必须交回一个可 destroy 的 handle');
});

test('注入空的渲染器链 → 挂载后是降级状态，源码文本原样保留', () => {
  const fake = createFakeDom();
  const el = fakeElement(fake, 'div');
  const mounter = createRegistry(pluginsWith(METRICS, { math: createMathRegistry() }));

  mounter.mount(firstBlock('$$x^2$$'), asElement(el));

  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_DEGRADED);
  assert.equal(el.textContent, 'x^2', '§3 T4：降级为可读源码而不是空白');
  assert.equal(el.innerHTML, null);
});

test('注入渲染器只**增加** mounter，不动判定 / 估算 / 重组件标记', () => {
  // 少了这条，注入要是顺手改了别的（比如把 math 的优先级调了），没人会发现。
  const bare = createRegistry(pluginsWith(METRICS));
  const withMath = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const samples = ['$$x^2$$', '```math\n\\frac{1}{2}\n```', '当 $a$ 时。\n', '# 标题\n'];
  let checked = 0;
  for (const markdown of samples) {
    for (const block of splitBlocks(renderDocument(markdown).nodes)) {
      assert.equal(withMath.resolve(block).name, bare.resolve(block).name, markdown);
      assert.equal(withMath.estimateHeight(block), bare.estimateHeight(block), markdown);
      assert.equal(withMath.isHeavy(block), bare.isHeavy(block), markdown);
      checked += 1;
    }
  }
  assert.ok(checked >= samples.length, '前置自检：样例应当覆盖到每一个块');

  // 反向断言：两边的**挂载能力**确实不同 —— 否则上面那三条只是"两处都没接"。
  const fake = createFakeDom();
  assert.throws(() => bare.mount(firstBlock('$$x^2$$'), asElement(fakeElement(fake, 'div'))), /mounter/);
  assert.doesNotThrow(() =>
    withMath.mount(firstBlock('$$x^2$$'), asElement(fakeElement(fake, 'div'))),
  );
});

test('handle.update 用新源码重画，且**两个方向**都跟着变', () => {
  const fake = createFakeDom();
  const el = fakeElement(fake, 'div');
  const mounter = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const handle = mounter.mount(firstBlock('$$x^2$$'), asElement(el));
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);

  const update = handle.update;
  assert.ok(update !== undefined, 'update 必须实现 —— 增量更新靠它，否则整块要重建');
  if (update === undefined) {
    throw new Error('不可达');
  }

  // 换成一个**渲染必然失败**的宏，走的是"新源码 → 新结果"的真实路径。
  update(mathElement('\\notacommand{y}', true));
  assert.equal(
    el.attrs[MATH_STATE_ATTR],
    MATH_STATE_DEGRADED,
    '新源码渲染失败时必须换成源码 —— 留着上一次的 KaTeX 产物就是"显示着错内容却不报错"',
  );
  assert.equal(el.textContent, '\\notacommand{y}');

  // 再换回一个好公式：确认是双向的，而不是"一旦降级就回不去"。
  update(mathElement('y^2', true));
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);
  assert.match(el.innerHTML ?? '', /class="katex"/);

  // KaTeX 的产物是静态 DOM，没有实例 / 监听 / 定时器要清 ——
  // 所以 destroy 是空实现。这里钉的是"它存在且可调用"（契约要它）。
  assert.equal(typeof handle.destroy, 'function');
  assert.doesNotThrow(() => handle.destroy());
});

test('match 认下的块一定画得出来 —— 两处判据分叉的症状是"用户看到一块空白"', () => {
  // `match` 判 `data-block="math"`，`paintMath` 判 `data-math` + 源码。
  // 两处判据要是分叉了，`mount` 会抛（`blocks.ts` 里的显式检查），
  // 而用户看到的是这一块**什么都没有**。这条把语料里每一种公式形态都走一遍。
  const fake = createFakeDom();
  const mounter = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const samples = ['$$x^2$$', '```math\n\\frac{1}{2}\n```', '$$\na\nb\n$$', '$$\\begin{cases}1&2\\end{cases}$$'];
  let mounted = 0;
  for (const markdown of samples) {
    for (const block of splitBlocks(renderDocument(markdown).nodes)) {
      assert.doesNotThrow(() => mounter.mount(block, asElement(fakeElement(fake, 'div'))), markdown);
      mounted += 1;
    }
  }
  assert.equal(mounted, samples.length, '前置自检：每个样例应当恰好一个公式块');
});

test('行内公式**不**被 math 插件认领，也就没有块级挂载可谈', () => {
  // 与 `mount.ts` 的"行内同步渲染"配成一对：行内公式待在 `<p>` 里，
  // 由 paragraph 兜着（它的渲染发生在建树时，不经过块注册表）。
  const fake = createFakeDom();
  const mounter = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const blocks = splitBlocks(renderDocument('当 $x^2$ 时。\n').nodes);
  assert.equal(blocks.length, 1, '前置自检：整篇只有一个段落块');
  const block = blocks[0];
  assert.ok(block !== undefined);
  assert.equal(mounter.resolve(block).name, 'paragraph');

  // paragraph 没有 mounter（今天没有），所以**这条**会点名报错 —— 而不是走公式那条路。
  assert.throws(() => mounter.mount(block, asElement(fakeElement(fake, 'p'))), /"paragraph" 还没有 mounter/);
});

test('匹配上了却读不出公式的节点会当场抛错 —— 判据分叉不许变成"一块空白"', () => {
  // `match` 判的是 `data-block="math"`，`paintMath` 还要求 `data-math` 是
  // inline / display 之一。两处判据分叉时（比如有人给公式块换了属性名），
  // 症状是「一块空白，且没有任何报错」—— 这条把那个形状造出来。
  const fake = createFakeDom();
  const mounter = createRegistry(pluginsWith(METRICS, { math: kaTeXRegistry() }));

  const broken: Block = blockOf('div', { 'data-block': 'math' }, [text('x^2')]);
  assert.equal(mounter.resolve(broken).name, 'math', '前置自检：它确实被 math 插件认下了');

  assert.throws(() => mounter.mount(broken, asElement(fakeElement(fake, 'div'))), /读不出公式/);
});

// ---------------------------------------------------------------------------
// 代码块的 mounter（`BuiltinPluginOptions.highlight`）
// ---------------------------------------------------------------------------

/** 一个可以手动放行的 `HighlightSource` —— 用来把"结果什么时候回来"握在手里。 */
interface ManualSource extends HighlightSource {
  readonly calls: Array<{ readonly language: string; readonly source: string }>;
  resolve(tokens: readonly CodeToken[], degraded?: boolean): void;
  reject(error: unknown): void;
}

function manualSource(): ManualSource {
  const calls: Array<{ readonly language: string; readonly source: string }> = [];
  let settle: ((value: HighlightResult) => void) | null = null;
  let fail: ((error: unknown) => void) | null = null;

  return {
    calls,
    highlight(language, source) {
      calls.push({ language, source });
      return new Promise<HighlightResult>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
    },
    resolve(tokens, degraded = false) {
      assert.ok(settle !== null, '前置自检：得先有人来要高亮');
      (settle as (value: HighlightResult) => void)({
        language: 'js',
        degraded,
        degradedReason: degraded ? 'no-tokenizer' : null,
        tokens,
      });
    },
    reject(error) {
      assert.ok(fail !== null, '前置自检：得先有人来要高亮');
      (fail as (error: unknown) => void)(error);
    },
  };
}

/** 拿一篇样例的第一个块，并前置断言它确实是代码块。 */
function codeBlock(markdown: string): Block {
  const block = splitBlocks(renderDocument(markdown).nodes)[0];
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');
  assert.equal(registry.resolve(block).name, 'code', `前置自检：「${markdown}」应当是代码块`);
  return block;
}

const CODE_MARKDOWN = '```js\nconst a = 1;\n```\n';
const CODE_SOURCE = 'const a = 1;\n';

test('没注入高亮来源时挂载代码块**点名报错** —— 不许把"链路没接"伪装成"这块是纯文本"', () => {
  const fake = createFakeDom();

  assert.throws(
    () => registry.mount(codeBlock(CODE_MARKDOWN), asElement(fakeElement(fake, 'pre'))),
    /"code" 还没有 mounter/,
  );
  // 与 math 那条同一个形态：报错要停在配置层，别在元素上留下半个 DOM。
  assert.deepEqual(fake.log, []);
});

test('注入之后挂载代码块：异步画上 span，状态是 rendered，data-language 还在', async () => {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  // 走**真实建树路径**：`registry.mount()` 的入参就是它，`pre > code` 是
  // `createNode` 建出来的，不是油漆刷的。
  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  const source = manualSource();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: source }));

  const handle = mounter.mount(block, asElement(el));

  // 同步段：请求已经发出去了（带上**原始**语言，归一化是 highlight 自己的事）。
  assert.deepEqual(source.calls, [{ language: 'js', source: CODE_SOURCE }]);
  const code = findCodeChild(el as unknown as Element) as unknown as FakeElement;
  assert.ok(code !== null, '前置自检：建树必须产出 pre > code');
  assert.equal(
    code.attrs[HIGHLIGHT_STATE_ATTR],
    undefined,
    '还没画完时**没有**状态属性 —— 属性缺席就是"还没画"',
  );

  source.resolve([
    { text: 'const', scope: 'keyword' },
    { text: ' a = 1;\n', scope: null },
  ]);
  await flush();

  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_RENDERED);
  assert.equal(code.children.length, 2, '两个片段 → 两个子节点');
  // `data-language` 是"这块是什么语言"的唯一载体（语言标签 / 复制 / 下次高亮都读它）。
  assert.equal(code.attrs['data-language'], 'js');
  assert.equal(typeof handle.destroy, 'function');
});

test('destroy 之后回来的结果**不许**画 —— 虚拟化会复用下标，画错块不报错', async () => {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  const source = manualSource();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: source }));
  const code = findCodeChild(el as unknown as Element) as unknown as FakeElement;
  assert.ok(code !== null);

  const handle = mounter.mount(block, asElement(el));
  // 正常路径上 destroy 与"结果回来"的先后是随机的：滚出窗口就拆，而 Worker 往返
  // 还在飞。这条把那个顺序**固定**成"先拆后回"，因为它是会出错的那一半。
  handle.destroy();
  source.resolve([{ text: CODE_SOURCE, scope: 'keyword' }]);
  await flush();

  assert.equal(
    code.attrs[HIGHLIGHT_STATE_ATTR],
    undefined,
    '拆掉之后回来的结果不许碰元素 —— 那个 code 元素可能已经属于别的块了',
  );
  assert.equal(fake.log.filter((line) => line.startsWith('replaceChildren')).length, 0);
});

test('注入的来源没守约（reject）→ 画成降级态，内容仍然逐字符完整', async () => {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  const source = manualSource();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: source }));
  const code = findCodeChild(el as unknown as Element) as unknown as FakeElement;
  assert.ok(code !== null);

  mounter.mount(block, asElement(el));
  source.reject(new Error('来源炸了'));
  await flush();

  // `HighlightSource` 承诺永不 reject，所以这条属于"注入进来的东西没守约"。
  // 处理方式是**降级而不是静默**：内容照旧完整，状态属性让"链路坏了"看得见。
  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_DEGRADED);
  assert.equal(code.children.length, 1, '降级结果是一条纯文本 token');
});

// ---------------------------------------------------------------------------
// 异步高亮落地 → 报一次 `onContentChange`（T9d 第三批）
// ---------------------------------------------------------------------------

/**
 * 挂一个代码块，把两条通知各收一半。
 *
 * ⚠️ 这一组守的是"叠在块上的东西还能被画回来"：逐字高亮（
 * `apps/desktop/src/reading/find-paint.ts`）拿的是指向**具体文本节点**的 `Range`，
 * 而 `paintHighlight` 会 `code.replaceChildren(...)` 把那些节点整批换掉。
 * 不报的话高亮**静默消失**，而且没有第二个触发源会救它 —— 它不产生滚动事件、
 * 不改容器宽度、不改字号，`DocumentBody` 那三条观察器一条都收不到。
 */
function mountWatchingNotifications(): {
  readonly source: ManualSource;
  readonly changes: number[];
  readonly heights: number[];
  readonly code: FakeElement;
  readonly handle: { destroy(): void };
} {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  const source = manualSource();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: source }));
  const code = findCodeChild(el as unknown as Element) as unknown as FakeElement;
  assert.ok(code !== null, '前置自检：建树必须产出 pre > code');

  const changes: number[] = [];
  const heights: number[] = [];
  const handle = mounter.mount(block, asElement(el), {
    onContentChange: () => changes.push(1),
    onHeightChange: () => heights.push(1),
  });

  return { source, changes, heights, code, handle };
}

test('⚠️ 异步高亮画完之后报一次 `onContentChange`，而且**不许**报成高度变化', async () => {
  const { source, changes, heights, code } = mountWatchingNotifications();

  // 前置自检：画之前一次都不该报 —— 报早了重画的人会画在**马上就要被换掉**的
  // 那批节点上，那比不报还糟（画了、但立刻失效）。
  assert.deepEqual(changes, [], '还没画完就不该报');
  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], undefined);

  source.resolve([
    { text: 'const', scope: 'keyword' },
    { text: ' a = 1;\n', scope: null },
  ]);
  await flush();

  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_RENDERED, '前置自检：画上了');
  assert.equal(changes.length, 1, '换掉 code 的子树之后必须报一次');

  // ⚠️ 这一条是**载荷性的**：并进 `onHeightChange` 的话，虚拟化会
  // `model.forget(index)` 再走一遍补偿，而补偿会去写 `scrollTop` ——
  // 症状是"某块代码高亮画完的瞬间，视口自己挪了一下"。
  // 而高亮**不改高度**（同一段字符切成带作用域的片段）。
  assert.deepEqual(heights, [], '高亮不改高度，所以一个字都不该往 onHeightChange 报');
});

test('⚠️ 降级那一支（来源 reject）同样换了内容，所以同样要报', async () => {
  const { source, changes, code } = mountWatchingNotifications();

  source.reject(new Error('来源炸了'));
  await flush();

  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_DEGRADED, '前置自检：降级态');
  assert.equal(changes.length, 1, '降级也把 code 的子树换掉了');
});

test('⚠️ destroy 之后回来的结果不报 —— 那一块可能已经属于别的块了', async () => {
  const { source, changes, handle } = mountWatchingNotifications();

  handle.destroy();
  source.resolve([{ text: CODE_SOURCE, scope: 'keyword' }]);
  await flush();

  // 与上面那条"不许画"是同一个理由的两个出口：通知的接收方会去拿**块号**取节点
  //（`controller.blockElement`），而虚拟化复用下标 —— 报出去的那一下会重画到
  // 另一个块上。
  assert.deepEqual(changes, [], '拆掉之后回来的结果一个字都不许报');
});

test('元素里没有 <code> 子元素时当场抛 —— 判据分叉不许变成"一块不高亮的代码"', () => {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: manualSource() }));

  // 手搓一个 `pre`（绕过 `createNode`）：`match` 认它（`data-block=code` 由块决定，
  // 与元素无关），但里面没有 `code` 可画。
  assert.throws(
    () => mounter.mount(block, asElement(fakeElement(fake, 'pre'))),
    /没有 <code> 子元素/,
  );
});

test('注入高亮来源只**增加** mounter，不动判定 / 估算 / 重组件标记', () => {
  const withHighlight = createRegistry(pluginsWith(METRICS, { highlight: manualSource() }));
  const samples = [CODE_MARKDOWN, '```\n裸围栏\n```\n', '普通段落。\n', '$$x^2$$\n'];
  let checked = 0;

  for (const markdown of samples) {
    for (const block of splitBlocks(renderDocument(markdown).nodes)) {
      assert.equal(withHighlight.resolve(block).name, registry.resolve(block).name, markdown);
      assert.equal(withHighlight.estimateHeight(block), registry.estimateHeight(block), markdown);
      assert.equal(withHighlight.isHeavy(block), registry.isHeavy(block), markdown);
      checked += 1;
    }
  }
  assert.ok(checked >= samples.length, '前置自检：样例应当覆盖到每一个块');

  // 反向断言：两边的**挂载能力**确实不同 —— 否则上面那三条只是"两处都没接"。
  const fake = createFakeDom();
  const el = createNode(codeBlock(CODE_MARKDOWN).node, fake.document) as unknown as FakeElement;
  assert.throws(() => registry.mount(codeBlock(CODE_MARKDOWN), asElement(el)), /还没有 mounter/);
  assert.doesNotThrow(() => withHighlight.mount(codeBlock(CODE_MARKDOWN), asElement(el)));
});

// ---------------------------------------------------------------------------
// 装具（头部条 / 复制 / 折叠）—— 挂载路径上的接线
// ---------------------------------------------------------------------------

/** 40 行的代码块：够长到该折叠（阈值 30）。 */
const LONG_MARKDOWN = `\`\`\`c++\n${Array.from(
  { length: 40 },
  (_, i) => `int v${String(i)} = ${String(i)};`,
).join('\n')}\n\`\`\`\n`;

/** 整棵子树里带这个属性的第一个元素（装具是嵌套的：复制按钮在头部条里）。 */
function findIn(element: FakeElement, attr: string): FakeElement | null {
  for (const child of element.children) {
    if (child.kind !== 'element') {
      continue;
    }
    if (attr in child.attrs) {
      return child;
    }
    const found = findIn(child, attr);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** 必须存在的装具元素（找不到就红，省得后面拿着 `null` 一路错下去）。 */
function requireIn(element: FakeElement, attr: string): FakeElement {
  const found = findIn(element, attr);
  assert.ok(found !== null, `前置自检：<${element.tag}> 子树里应当有 ${attr}`);
  return found;
}

/** 替身子树里的纯文本。 */
function textOf(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map(textOf).join('');
}

/** 子节点的标签名（元素给标签、文本给 `#text`）。 */
function tagsOf(element: FakeElement): string[] {
  return element.children.map((child) => (child.kind === 'element' ? child.tag : `#${child.kind}`));
}

test('挂载代码块会连装具一起建，且 extras 一路传到折叠按钮上', () => {
  const fake = createFakeDom();
  const block = codeBlock(LONG_MARKDOWN);
  const clipboard = manualClipboard();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: manualSource(), clipboard }));
  const el = createNode(block.node, fake.document) as unknown as FakeElement;

  let changes = 0;
  const handle = mounter.mount(block, asElement(el), {
    onHeightChange: () => {
      changes += 1;
    },
  });

  // 头部条：标签是**用户写的那个词**（不是归一化后的 `cpp`），复制按钮在它里面。
  const head = findIn(el, CODE_HEAD_ATTR);
  assert.ok(head !== null, '头部条必须建出来');
  const label = findIn(head, CODE_LABEL_ATTR);
  assert.equal(label === null ? null : textOf(label), 'c++');
  assert.notEqual(findIn(head, CODE_COPY_ATTR), null);

  // 折叠：一上来是折叠态。
  assert.equal(el.attrs[CODE_FOLD_ATTR], FOLD_COLLAPSED);
  const toggle = findIn(el, CODE_TOGGLE_ATTR);
  assert.ok(toggle !== null);
  // 顺序：头部条在**前**、折叠条在**后** —— 头部条是"块头"，折叠条要落在裁剪区
  // **之外**（见 `chrome.ts` 头注：裁 `pre` 会把折叠条一起裁掉，用户就点不到展开了）。
  assert.deepEqual(tagsOf(el), ['div', 'code', 'div']);

  // 点一下折叠按钮：装具自己翻状态，并且把"高度变了"报给**注册表一路传下来**的那个回调。
  fake.click(toggle);
  assert.equal(el.attrs[CODE_FOLD_ATTR], FOLD_EXPANDED);
  assert.equal(changes, 1, 'extras 里的 onHeightChange 必须真的接到按钮上');

  // 复制写的是**全文**（40 行 + 结尾换行 = 41 段），不是可见的 30 行。
  fake.click(requireIn(el, CODE_COPY_ATTR));
  assert.equal(clipboard.written[0]?.split('\n').length, 41);

  assert.doesNotThrow(() => handle.destroy());
});

test('没注入剪贴板时挂载照旧成功，只是没有复制按钮', () => {
  // 与 `highlight` / `math` 那条"没注入就点名报错"形成对照：剪贴板缺了，
  // 代码块本身仍是完整正确的形态（看得到、选得中），所以它不该让挂载失败。
  const fake = createFakeDom();
  const block = codeBlock(LONG_MARKDOWN);
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: manualSource() }));
  const el = createNode(block.node, fake.document) as unknown as FakeElement;

  assert.doesNotThrow(() => {
    mounter.mount(block, asElement(el));
  });
  assert.equal(findIn(el, CODE_COPY_ATTR), null);
  // 反向：装具确实建了（否则"没有复制按钮"只是因为整块都没建）。
  assert.notEqual(findIn(el, CODE_HEAD_ATTR), null);
  assert.notEqual(findIn(el, CODE_TOGGLE_ATTR), null, '折叠与剪贴板无关');
});

test('destroy 连装具一起收：在途的复制反馈不再写，在途的高亮也不再画', async () => {
  const fake = createFakeDom();
  const block = codeBlock(CODE_MARKDOWN);
  const clipboard = manualClipboard();
  const source = manualSource();
  const mounter = createRegistry(pluginsWith(METRICS, { highlight: source, clipboard }));
  const el = createNode(block.node, fake.document) as unknown as FakeElement;

  const handle = mounter.mount(block, asElement(el));
  const copy = requireIn(el, CODE_COPY_ATTR);
  fake.click(copy);
  handle.destroy();

  // 两条异步路径一起收（`destroy` 少收一条的症状是"偶尔看见别人的反馈"）。
  clipboard.settle(true);
  source.resolve([{ text: CODE_SOURCE, scope: null }]);
  await flush();

  assert.equal(copy.attrs[CODE_COPY_ATTR], COPY_IDLE, '复制反馈不许在拆掉之后写');
  const code = findCodeChild(el as unknown as Element) as unknown as FakeElement;
  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], undefined, '高亮结果同样不许画');
});

// ---------------------------------------------------------------------------
// 表格的 mounter（**无条件给**：对齐 / 列标签 / 排序都不依赖任何注入）
// ---------------------------------------------------------------------------

/**
 * 把一段 Markdown 渲染成替身 DOM 里的 `table`，交出块与元素。
 *
 * ⚠️ 元素**必须**由同一棵树建出来（`createNode`）：表格的行序靠
 * `TableRow.index`（原始行号）映射回 DOM，模型与 DOM 若来自两棵树，
 * 症状是"顺序有点怪"而不是报错（`paint.test.ts` 的夹具是同一个形状）。
 */
function tableFixture(markdown: string): {
  readonly fake: ReturnType<typeof createFakeDom>;
  readonly block: Block;
  readonly el: FakeElement;
} {
  const fake = createFakeDom();
  const node = renderDocument(markdown).nodes[0];
  assert.ok(node !== undefined, `前置自检：这段 Markdown 应当渲染出第一块：${markdown}`);
  const block: Block = { id: 'b0', index: 0, node, range: null };
  const el = createNode(node, fake.document) as unknown as FakeElement;
  assert.equal(el.tag, 'table', '前置自检：第一块应当是一张表');
  return { fake, block, el };
}

/** 替身元素的直接子元素里标签一致的那些。 */
function taggedIn(el: FakeElement, tag: string): FakeElement[] {
  return el.children
    .filter((child): child is FakeElement => child.kind === 'element')
    .filter((child) => child.tag === tag);
}

/**
 * 整棵子树里的全部**元素**，按文档顺序（不含 `root` 自己）。
 *
 * 走 `childNodes` 而不是 `children`：后者在真 DOM 上只含元素，在替身上含文本
 * 节点（替身建模的是 `childNodes`）—— 用它遍历，两边拿到的不是同一件事。
 */
function allIn(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeNode): void => {
    if (node.kind !== 'element') {
      return;
    }
    out.push(node);
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  for (const child of root.childNodes) {
    walk(child);
  }
  return out;
}

/** 一行的格子（`th` / `td`），按文档顺序 —— 与 `table/model.ts` 的口径一致。 */
function rowCells(row: FakeElement): FakeElement[] {
  return row.children
    .filter((child): child is FakeElement => child.kind === 'element')
    .filter((child) => child.tag === 'th' || child.tag === 'td');
}

/** 表头那一行的格子。 */
function tableHeaderCells(table: FakeElement): FakeElement[] {
  const thead = taggedIn(table, 'thead')[0];
  const row = thead === undefined ? undefined : taggedIn(thead, 'tr')[0];
  return row === undefined ? [] : rowCells(row);
}

/** 一个节点（含子树）的全部文字。 */
function tableText(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map(tableText).join('');
}

/** 表体每一行的文字（格子之间用 `|` 连），按**此刻的**文档顺序。 */
function tableBodyTexts(table: FakeElement): string[] {
  const [tbody] = taggedIn(table, 'tbody');
  if (tbody === undefined) {
    return [];
  }
  return taggedIn(tbody, 'tr').map((row) => rowCells(row).map(tableText).join('|'));
}

/** 某一列表头的排序按钮。 */
function sortButtonOf(table: FakeElement, column: number): FakeElement {
  const cell = tableHeaderCells(table)[column];
  assert.ok(cell !== undefined, `前置自检：第 ${String(column)} 列的表头`);
  const buttons = taggedIn(cell, 'button');
  assert.equal(buttons.length, 1, `前置自检：第 ${String(column)} 列恰好一个按钮`);
  const button = buttons[0];
  assert.ok(button !== undefined);
  return button;
}

const TABLE_MARKDOWN = ['| 名 | 数 |', '| --- | --- |', '| 甲 | 1 |', '| 乙 | 20 |'].join('\n');

test('表格的 mounter 无条件给：挂载即写整列对齐与列标签，并建出表头按钮', () => {
  // 与代码块 / 公式块那两条"没注入就点名报错"**成对照**：表格什么注入都不需要
  // （列类型判定、排序、对齐都在 md-render 内部算得出来），所以 `registry.mount`
  // 不该报错 —— 报了就是"把一个本来就能用的能力伪装成没接上"。
  const { block, el } = tableFixture(TABLE_MARKDOWN);
  assert.equal(registry.resolve(block).name, 'table', '前置自检：这段 Markdown 解析成表格块');

  assert.doesNotThrow(() => registry.mount(block, asElement(el)));

  const headerCells = tableHeaderCells(el);
  assert.equal(headerCells.length, 2, '前置自检：两列');
  // 文本列左、数字列右。表头那一格**也要**写（漏掉就是"表头左、数据右"的错位）。
  assert.equal(headerCells[0]?.attrs[ALIGN_ATTR], 'left');
  assert.equal(headerCells[1]?.attrs[ALIGN_ATTR], 'right');
  assert.notEqual(headerCells[0]?.attrs[ALIGN_ATTR], headerCells[1]?.attrs[ALIGN_ATTR]);

  const [tbody] = taggedIn(el, 'tbody');
  assert.ok(tbody !== undefined, '前置自检：有表体');
  const rows = taggedIn(tbody, 'tr');
  assert.equal(rows.length, 2, '前置自检：两行数据');
  for (const row of rows) {
    const line = rowCells(row);
    assert.equal(line[0]?.attrs[ALIGN_ATTR], 'left', '文本列的数据格');
    assert.equal(line[1]?.attrs[ALIGN_ATTR], 'right', '数字列的数据格');
    // 列标签是窄屏卡片降级的素材（`app.css` 的 `content: attr(data-table-label)`）。
    assert.equal(line[0]?.attrs[TABLE_LABEL_ATTR], '名');
    assert.equal(line[1]?.attrs[TABLE_LABEL_ATTR], '数');
  }

  // 装具：属性值是**列号**，行为由 `paint.test.ts` 逐个钉过。
  assert.equal(sortButtonOf(el, 0).attrs[TABLE_SORT_ATTR], '0');
  assert.equal(sortButtonOf(el, 1).attrs[TABLE_SORT_ATTR], '1');
});

test('点表头走三态循环：真重排 DOM，并且每一次都报高度', () => {
  const { fake, block, el } = tableFixture(['| n |', '| --- |', '| 3 |', '| 1 |', '| 2 |'].join('\n'));

  let notified = 0;
  const handle = registry.mount(block, asElement(el), {
    onHeightChange: () => {
      notified += 1;
    },
  });

  assert.deepEqual(tableBodyTexts(el), ['3', '1', '2'], '前置自检：初始是文档顺序');
  assert.equal(
    notified,
    0,
    '前置自检：挂载本身不报高度 —— 挂载后的真实高度由虚拟化自己量（§4.2），' +
      '这里报一次等于让每一块都白走一趟重量',
  );

  const button = sortButtonOf(el, 0);
  const header = tableHeaderCells(el)[0];
  assert.ok(header !== undefined);

  fake.click(button);
  assert.deepEqual(tableBodyTexts(el), ['1', '2', '3'], '升序：按**数值**排，不是按字符串');
  assert.equal(header.attrs[ARIA_SORT_ATTR], SORT_ASCENDING);
  assert.equal(notified, 1, '行序变了 → 这一块的高度可能变 → 必须报');

  fake.click(button);
  assert.deepEqual(tableBodyTexts(el), ['3', '2', '1']);
  assert.equal(header.attrs[ARIA_SORT_ATTR], SORT_DESCENDING);
  assert.equal(notified, 2);

  fake.click(button);
  assert.deepEqual(tableBodyTexts(el), ['3', '1', '2'], '第三次回到文档顺序');
  assert.equal(header.attrs[ARIA_SORT_ATTR], SORT_NONE, '解除排序写 none，而不是删属性');
  assert.equal(notified, 3);

  // 拆块之后表头不再有人响应 —— 否则拆掉的块会继续改一份已经作废的 DOM。
  handle.destroy();
  fake.click(button);
  assert.deepEqual(tableBodyTexts(el), ['3', '1', '2']);
  assert.equal(notified, 3);
});

/**
 * 交互条里某一列的控件。
 *
 * 走 `childNodes`（含文本节点）遍历 —— 与 `paint.ts` 同一口径；替身的 `children`
 * 与真 DOM 的 `children` **不是**同一件事（见 `fake-dom.ts` 那条注）。
 */
function menuControlsOf(
  table: FakeElement,
  column: number,
): { readonly box: FakeElement | null; readonly query: FakeElement | null; readonly value: FakeElement | null } {
  const wanted = String(column);

  const group = allIn(table).find((el) => el.attrs[TABLE_MENU_COLUMN_ATTR] === wanted);
  assert.ok(group !== undefined, `前置自检：交互条里第 ${wanted} 列的那一组控件`);

  const inside = allIn(group);

  return {
    box: inside.find((el) => el.attrs[TABLE_VISIBLE_ATTR] !== undefined) ?? null,
    query: inside.find((el) => el.attrs[TABLE_FILTER_ATTR] !== undefined) ?? null,
    value: inside.find((el) => el.attrs[TABLE_VALUE_ATTR] !== undefined) ?? null,
  };
}

test('⚠️ 交互条的两个回调真的接在 `withColumnFilter` / `withToggledColumn` 上', () => {
  // 这一条走的是**生产路径**（`registry.mount` → `makeTableMounter` 的闭包 →
  // `view.ts` 的三个动作函数 → `applyView` → `paintTable`）。`paint.test.ts` 验的是
  // `buildTableChrome` 那一半，两侧合起来才覆盖整条通路。
  const { fake, block, el } = tableFixture(
    ['| 名 | 量 |', '| --- | ---: |', '| 苹果 | 10 |', '| 梨 | 100 |', '| 桃 | 9 |'].join('\n'),
  );

  let notified = 0;
  registry.mount(block, asElement(el), {
    onHeightChange: () => {
      notified += 1;
    },
  });

  assert.deepEqual(tableBodyTexts(el), ['苹果|10', '梨|100', '桃|9'], '前置自检：三行');

  // ── 1. 藏第 0 列 ──
  // ⚠️ 载荷判据：初始视图的 `visibility` 是**空数组**（`EMPTY_VIEW`），而
  // `toggleColumnVisibility` 对越界列号一律原样返回 ⇒ 不先归一化的话，用户点的
  // **第一下**会被静默拒绝（界面上就是"勾选框点不动"），而 `projectTable` 那边
  // 照旧把空数组当"全部可见"，于是渲染完全正常。
  const box = menuControlsOf(el, 0).box;
  assert.ok(box !== null, '前置自检：第 0 列有复选框');
  assert.equal(box.checked, true, '前置自检：初始勾着');

  fake.toggle(box, false);
  assert.deepEqual(tableBodyTexts(el), ['10', '100', '9'], '第一下就要真的藏掉那一列');
  assert.equal(notified, 1, '列少了 ⇒ 高度可能变 ⇒ 必须报');

  // 藏起来的那一列**仍在菜单里**（否则用户没有入口把它放回来）。
  assert.ok(menuControlsOf(el, 0).box !== null, '藏起来的列也必须留在菜单里');
  assert.equal(box.checked, false, '视图说藏了，勾选框就得退掉');

  fake.toggle(box, true);
  assert.deepEqual(tableBodyTexts(el), ['苹果|10', '梨|100', '桃|9'], '放回来之后整列都回来');
  assert.equal(notified, 2);

  // ── 2. 数字列的比较筛选 ──
  const value = menuControlsOf(el, 1).value;
  assert.ok(value !== null, '前置自检：第 1 列（数字列）有数值框');
  assert.equal(menuControlsOf(el, 1).query, null, '数字列不该同时给一个"包含"框');

  fake.input(value, '50');
  assert.deepEqual(tableBodyTexts(el), ['梨|100'], '量 ≥ 50 只剩梨');
  assert.equal(notified, 3, '行少了 ⇒ 高度变了 ⇒ 必须报');

  // 输入框里那半截不合法的文字**不生效**（不是"筛掉全部"）。
  fake.input(value, 'abc');
  assert.deepEqual(tableBodyTexts(el), ['苹果|10', '梨|100', '桃|9'], '解析不出来 ⇒ 这一条不生效');

  // ── 3. 文本列的包含筛选 ──
  const query = menuControlsOf(el, 0).query;
  assert.ok(query !== null, '前置自检：第 0 列（文本列）有关键字框');
  fake.input(query, '桃');
  assert.deepEqual(tableBodyTexts(el), ['桃|9']);

  fake.input(query, '');
  assert.deepEqual(tableBodyTexts(el), ['苹果|10', '梨|100', '桃|9'], '清空 ⇒ 不筛');
});

test('⚠️ 注入的剪贴板**真的**透传到表格的复制按钮上，复制的是文件里那张表', async () => {
  // 这一条走完整条生产路径：`pluginsWith(METRICS, { clipboard })` →
  // `makeTableMounter(clipboard)` → `buildTableChrome` 的 hooks → 三颗按钮。
  // 中间任何一环忘了传（比如 mounter 收了参数却没进 hooks），`paint.test.ts`
  // 都看不见 —— 它直接调 `buildTableChrome`，绕过了那一环。而症状是
  // "应用层明明给了剪贴板，表格里却没有复制按钮"，界面上只是一处缺失。
  const clipboard = manualClipboard();
  const mounter = createRegistry(pluginsWith(METRICS, { clipboard }));
  const { fake, block, el } = tableFixture(
    ['| 名 | 量 |', '| --- | ---: |', '| 苹果 | 10 |', '| 梨 | 100 |', '| 桃 | 9 |'].join('\n'),
  );

  mounter.mount(block, asElement(el));

  // 三颗（TSV / CSV / Markdown），住在面板里。
  const buttons = allIn(el).filter((node) => node.attrs[TABLE_COPY_ATTR] !== undefined);
  assert.deepEqual(
    buttons.map((node) => node.attrs[TABLE_COPY_FORMAT_ATTR]),
    ['tsv', 'csv', 'markdown'],
    '前置自检：三种格式各一颗',
  );

  // 先把视图改花：排序 + 筛 + 藏列 —— 复制出去的内容必须仍然只有原始那三行两列。
  const box = menuControlsOf(el, 0).box;
  assert.ok(box !== null, '前置自检：第 0 列有复选框');
  fake.toggle(box, false);
  const value = menuControlsOf(el, 1).value;
  assert.ok(value !== null, '前置自检：第 1 列有数值框');
  fake.input(value, '50');
  assert.deepEqual(tableBodyTexts(el), ['100'], '前置自检：视图真的筛到只剩一行一列');

  const tsv = buttons[0];
  assert.ok(tsv !== undefined);
  fake.click(tsv);
  await flush();

  assert.deepEqual(
    clipboard.written,
    ['名\t量\n苹果\t10\n梨\t100\n桃\t9\n'],
    '复制的是**文件里**那张表（三行两列），与屏幕上的筛选 / 藏列无关',
  );
});

test('match 认下的每一种表格形态都挂得出来 —— 分叉的症状是"一张没增强的表"', () => {
  const samples = [
    TABLE_MARKDOWN, // 常规：thead + tbody
    ['| 名 |', '| :---: |', '| 甲 |'].join('\n'), // 显式居中
    ['| 名 | 数 |', '| --- | --- |'].join('\n'), // 只有表头、一行数据都没有
    ['| 名 | 数 |', '| --- | --- |', '| **粗** | [链](a.md) |'].join('\n'), // 格子里有内联标记
  ];

  let mounted = 0;
  for (const markdown of samples) {
    const { block, el } = tableFixture(markdown);
    assert.equal(registry.resolve(block).name, 'table', markdown);
    assert.doesNotThrow(() => registry.mount(block, asElement(el)), markdown);
    mounted += 1;
  }
  assert.equal(mounted, samples.length, '前置自检：每个样例各挂一次');
});

test('把表格块挂到不是表格的元素上会当场抛 —— 树与 DOM 两处判据分叉不许静默', () => {
  // ⚠️ 这才是那个"分叉"的**可达**形态。`match` 与 `readTable` 读的是同一个
  // `blockTag`（结构上不可能分歧），所以 `makeTableMounter` 里那句
  // `readTable(...) === null` 的检查今天是收窄类型用的绊线；真正会分叉的是
  // `readTable`（读**渲染树**）与 `readSkeleton`（读 **DOM**）—— 后者是前者的
  // 重写，"第 j 行"的取法差一点，模型里的行号就映射不回 DOM 行。
  // 症状是"排序之后某行不见了"或"顺序有点怪"，**不报错**。
  const { fake, block } = tableFixture(TABLE_MARKDOWN);

  assert.throws(() => registry.mount(block, asElement(fakeElement(fake, 'div'))), /判据分叉/);
});

// ---------------------------------------------------------------------------
// 表格"生成图表"的接线（T10d）
// ---------------------------------------------------------------------------

/** 交互条里的"生成图表"按钮（T10d）；没建出来则 `null`。 */
function chartButtonOf(table: FakeElement): FakeElement | null {
  return allIn(table).find((node) => node.attrs[TABLE_CHART_ATTR] !== undefined) ?? null;
}

test('⚠️ 注入落盘通路 + 块有区间 → 建出图表按钮，点击交回 echarts 围栏与该区间', () => {
  // 走生产路径：`registry.mount` → `makeTableMounter` 的 chartHook → `buildTableChrome`。
  // `paint.test.ts` 直接调 `buildTableChrome`，看不见 mounter 这一环有没有把 `onChart`
  // 接上、有没有把算好的围栏与区间交出去 —— 那几环忘了传，界面上只是"点了没反应"。
  const { fake, block, el } = tableFixture(TABLE_MARKDOWN);
  const range: BlockRange = { from: 7, to: 7 + TABLE_MARKDOWN.length };
  const ranged: Block = { ...block, range };

  const seen: { readonly fence: string; readonly range: BlockRange }[] = [];
  registry.mount(ranged, asElement(el), {
    onInsertChart: (fence, at) => {
      seen.push({ fence, range: at });
    },
  });

  const button = chartButtonOf(el);
  assert.ok(button !== null, '注入了通路又有区间，就该建出那颗按钮');
  assert.equal(seen.length, 0, '前置自检：挂载本身不落盘');

  fake.click(button);
  assert.equal(seen.length, 1, '点一下落一次盘');
  const first = seen[0];
  assert.ok(first !== undefined);
  assert.deepEqual(first.range, range, '区间原样交回 —— 插到哪由应用层按它算');
  assert.ok(first.fence.startsWith('```echarts\n'), '交回的是 echarts 围栏');
  assert.ok(first.fence.endsWith('\n```'), '围栏有终止行');
  // 首列类目、第二列数值系列（决策 1）：option 里就该有这两样。
  assert.ok(first.fence.includes('"xAxis"'), 'option 含类目轴');
  assert.ok(first.fence.includes('甲') && first.fence.includes('乙'), '类目轴喂的是首列正文');
});

test('没注入落盘通路 → 不建图表按钮（裸 Node / 没接 store 的合法降级）', () => {
  const { block, el } = tableFixture(TABLE_MARKDOWN);
  const ranged: Block = { ...block, range: { from: 0, to: TABLE_MARKDOWN.length } };
  registry.mount(ranged, asElement(el));
  assert.equal(chartButtonOf(el), null, '没有通路就不该给一颗按不动的按钮');
});

test('块没有源码区间（range=null）→ 即便注入通路也不建按钮（拿不到插入点）', () => {
  // `tableFixture` 的块 range 就是 null —— 阅读态没穿 ranges 时的真实形态。
  const { block, el } = tableFixture(TABLE_MARKDOWN);
  let called = 0;
  registry.mount(block, asElement(el), {
    onInsertChart: () => {
      called += 1;
    },
  });
  assert.equal(chartButtonOf(el), null, '区间为 null 建了也是颗死按钮');
  assert.equal(called, 0);
});

test('⚠️ 图表喂的是**当前可见列**：藏掉数值列后点击 → 画不出图 → 不落盘', () => {
  // 钉的是 mounter 把 `view.visibility`（而非原始 model）喂给 `tableChartOption`。
  // 喂原始表的话，藏了列也照旧出图 —— 与"可见列即图表列"的决策相悖。
  const { fake, block, el } = tableFixture(TABLE_MARKDOWN);
  const ranged: Block = { ...block, range: { from: 0, to: TABLE_MARKDOWN.length } };
  let called = 0;
  registry.mount(ranged, asElement(el), {
    onInsertChart: () => {
      called += 1;
    },
  });

  const box = menuControlsOf(el, 1).box;
  assert.ok(box !== null, '前置自检：第 1 列（数值列）有复选框');
  fake.toggle(box, false);
  assert.deepEqual(tableBodyTexts(el), ['甲', '乙'], '前置自检：数值列真的藏了');

  const button = chartButtonOf(el);
  assert.ok(button !== null, '按钮仍在（建不建只看通路 + 区间，与此刻能不能画出图无关）');
  fake.click(button);
  assert.equal(called, 0, '只剩类目列、没有数值系列 ⇒ 画不出 ⇒ 不落盘');
});

// ---------------------------------------------------------------------------
// 图块插件（T8c）
// ---------------------------------------------------------------------------

/**
 * 注入了图块渲染链路的注册表。
 *
 * 夹具的引擎**永远失败** —— 这几条断言不关心画得对不对（那是 `graph/paint.test.ts`
 * 的事），只关心"**谁**被选出来"。
 */
const graphRegistry = createRegistry(
  pluginsWith(METRICS, {
    graph: {
      render: () =>
        Promise.resolve({
          ok: false,
          failure: { engine: 'mermaid', reason: 'engine-threw', detail: '夹具' },
        }),
      parseSvg: () => null,
      translate: (note) => note.key,
    },
  }),
);

/** 一个 ```mermaid 围栏产出的块，形状与 `render.ts` 的产物一致。 */
function mermaidBlock(): Block {
  return blockOf('pre', { 'data-block': 'code' }, [
    element('code', { 'data-language': 'mermaid', class: 'language-mermaid' }, [
      text('graph TD\n'),
    ]),
  ]);
}

test('【05-T8 验收】图块插件优先级**严格高于**代码块插件', () => {
  const block = mermaidBlock();

  // ① 两个插件**都认这个块** —— 这是优先级有意义的前提。
  //    ⚠️ 没有这一条，下面那条"严格大于"就是一句空话：两个 `match` 不重叠时，
  //    优先级永远不起作用，把 65 改成 1 也不会有人发现。
  const claiming = graphRegistry
    .plugins()
    .filter((plugin) => plugin.match(block))
    .map((plugin) => plugin.name)
    .sort();
  assert.deepEqual(
    claiming,
    ['code', 'graph'],
    '认领这个块的不是 code + graph 两个插件 —— 优先级没有意义了',
  );

  // ② 选出来的是图块。
  assert.equal(graphRegistry.resolve(block).name, 'graph');

  // ③ 数字上**严格**大于（不是等于）。等于的话，同优先级按名字字典序排 ——
  //    `chart` < `code` 侥幸成立，但那是**名字**在决定胜负，改个名就翻车。
  const priorityOf = (name: string): number => {
    const found = graphRegistry.plugins().find((plugin) => plugin.name === name);
    assert.ok(found !== undefined, `插件表里没有 ${name}`);
    return found.priority;
  };
  assert.ok(
    priorityOf('graph') > priorityOf('code'),
    `图块的优先级 ${priorityOf('graph')} 没有严格高于代码块的 ${priorityOf('code')}`,
  );
});

test('没注入图块渲染链路时，```mermaid 落到代码块插件上（这就是降级路径）', () => {
  // 文件顶部那个 `registry` 是**没注入** graph 的表。它代表"应用层没接图块"，
  // 此时 ```mermaid 必须仍然可用 —— 渲染成一个带高亮的代码块（源码可读），
  // 而不是落进兜底块变成一坨裸文本，也不是 `mount()` 的一句点名报错。
  assert.equal(registry.resolve(mermaidBlock()).name, 'code');
});

test('图块插件不越界：普通代码块仍归代码块插件', () => {
  const js = blockOf('pre', { 'data-block': 'code' }, [
    element('code', { 'data-language': 'js' }, [text('let x = 1\n')]),
  ]);
  assert.equal(graphRegistry.resolve(js).name, 'code');
  assert.equal(registry.resolve(js).name, 'code');
});

test('图块的估算用固定占位、且声明为 isHeavy（视口优先的前提）', () => {
  const block = mermaidBlock();
  // 图多高，渲染树里没有（引擎才知道）⇒ 给固定占位，靠实测回填修正（§4.2）。
  assert.equal(graphRegistry.estimateHeight(block), METRICS.chartHeight);
  // §4.2 / §4.6 把 Mermaid 列进"重组件延迟挂载"那一类。
  assert.equal(graphRegistry.isHeavy(block), true);
  // 没注入时这一块是普通代码块，高度按**代码**算 —— 两条路径的高度来源不同，
  // 这是"注入了没有"在界面上的又一个可见差别。
  assert.notEqual(registry.estimateHeight(block), METRICS.chartHeight);
});

/**
 * 造插件表 + 注入测试查表器（T12d）。
 *
 * 与 `makeBuiltinPlugins` 同一个形状（多一层默认 `translate`），于是这个文件里
 * 二十多处调用点不必各写一遍 —— 而"某处忘了给 `t`"的后果是挂载时**点名报错**
 * （红线 14），不是画出一颗没字的按钮。
 */
function pluginsWith(
  metrics: BlockMetrics = METRICS,
  options: BuiltinPluginOptions = {},
): ReturnType<typeof makeBuiltinPlugins> {
  return makeBuiltinPlugins(metrics, { translate: TEST_TRANSLATE, ...options });
}
