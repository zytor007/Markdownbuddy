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

import { type Block, splitBlocks } from './block.ts';
import { BUILTIN_PLUGINS, DEFAULT_BLOCK_METRICS, makeBuiltinPlugins, type BlockMetrics } from './blocks.ts';
import { element, text, type RenderNode } from './node.ts';
import { createRegistry, FALLBACK_BLOCK_NAME } from './registry.ts';
import { renderDocument } from './render.ts';

/** 一组手挑的尺寸，让下面的断言可以写成精确数字。 */
const METRICS: BlockMetrics = {
  lineHeight: 20,
  charsPerLine: 10,
  paragraphGap: 5,
  codeLineHeight: 12,
  codePadding: 8,
  headingLineHeight: 30,
  rowExtra: 4,
  chartHeight: 300,
  mathLineHeight: 33,
};

const registry = createRegistry(makeBuiltinPlugins(METRICS));

function blockOf(
  tag: string,
  attrs: Record<string, string> = {},
  children: readonly RenderNode[] = [],
): Block {
  return { id: 'b0', index: 0, node: element(tag, attrs, children) };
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

  // 两个"没有生产者"的插件因此只能用手造的块来验。它们不是死代码：
  // 一个是 render.ts 已有的分支（等 HTML 开关打开），一个是 M2 的图表契约。
  assert.equal(registry.resolve(blockOf('div', { 'data-raw-html': 'true' })).name, 'raw-html');
  assert.equal(registry.resolve(blockOf('div', { 'data-block': 'chart' })).name, 'chart');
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

test('代码块按行数估算', () => {
  const code = (body: string): Block =>
    blockOf('pre', { 'data-block': 'code' }, [element('code', {}, [text(body)])]);

  // 3 行 → 3 × 12 + 8 = 44。
  assert.equal(registry.estimateHeight(code('a\nb\nc\n')), 44);
  // 尾换行不算一行 —— 围栏代码块的正文总是以换行结尾，多算一行会让每个
  // 代码块都偏高 12px，一堆代码块下来 spacer 就偏出一屏。
  assert.equal(registry.estimateHeight(code('a\n')), 20);
  // 空代码块仍占一行。
  assert.equal(registry.estimateHeight(code('')), 20);
});

test('图表给固定占位高度', () => {
  // 产出图表的节点要等 M2，但占位高度的契约现在就定下来（§4.2 明确点名）。
  assert.equal(registry.estimateHeight(blockOf('div', { 'data-block': 'chart' })), METRICS.chartHeight);
});

test('图表被标成重组件（视口优先 + 懒加载）', () => {
  assert.equal(registry.isHeavy(blockOf('div', { 'data-block': 'chart' })), true);
  // 别的块都不是重组件 —— 全标成重组件等于"视口优先"失去意义。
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
  // 表格：2 行（表头 + 一行） → 2 × (20 + 4) + 5 = 53。
  const table = blockOf('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', {}, [text('名')])])]),
    element('tbody', {}, [element('tr', {}, [element('td', {}, [text('甲')])])]),
  ]);
  assert.equal(registry.estimateHeight(table), 53);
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
    makeBuiltinPlugins({ ...METRICS, lineHeight: METRICS.lineHeight * 2 }),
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
      () => makeBuiltinPlugins({ ...DEFAULT_BLOCK_METRICS, charsPerLine: bad }),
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

  // 1 行 → 1 × (20 + 4) + 5 = 29。
  assert.equal(registry.estimateHeight(empty), 29);
  assert.ok(registry.estimateHeight(empty) > METRICS.lineHeight, '空表至少要比一行高');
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
  for (const specific of ['heading', 'list', 'blockquote', 'hr', 'code', 'table', 'chart']) {
    assert.ok(
      priorityOf('paragraph') < priorityOf(specific),
      `段落应当排在 ${specific} 之后（更通用的判定优先级更低）`,
    );
  }
  // 3) 三个"带专属属性的结构块"共用最高档，且判定的属性比标签名更具体。
  assert.equal(priorityOf('code'), priorityOf('table'));
  assert.equal(priorityOf('table'), priorityOf('chart'));
  // 4) 兜底不在公开列表里，但它的优先级必须低于所有人。
  assert.equal(nameOf(FALLBACK_BLOCK_NAME), -1, '兜底不该出现在 plugins() 里');
  const raw = makeBuiltinPlugins(METRICS);
  const fallbackPriority = raw.find((plugin) => plugin.name === FALLBACK_BLOCK_NAME)?.priority ?? 0;
  for (const plugin of ordered) {
    assert.ok(fallbackPriority < plugin.priority, `兜底优先级必须低于 ${plugin.name}`);
  }
});
