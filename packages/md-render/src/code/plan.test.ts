/**
 * `codePlan()` 的测试 —— 从**真围栏**一路走到界面需要的四样东西。
 *
 * 这一层是"渲染树形状"与"React 组件"之间唯一的接缝，所以测试也从两端夹：
 * 上游用 `renderDocument()` 产出真的围栏代码块，下游用真 Prism 高亮。
 * 中间任何一处假设错了（属性名、标签形态、行数口径），这里都会红。
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { FOLD_THRESHOLD } from './fold.ts';
import { PLAIN_TEXT } from './language.ts';
import { codeChrome, codePlan, readCodeBlock } from './plan.ts';
import { createPrismHighlightRegistry, resolveComponentLoadOrder, type PrismLike } from './prism.ts';

const require = createRequire(import.meta.url);

function loadRealPrism(): PrismLike {
  const prism = require('prismjs') as PrismLike;
  for (const component of resolveComponentLoadOrder()) {
    require(`prismjs/components/prism-${component}.js`);
  }
  return prism;
}

const registry = createPrismHighlightRegistry(loadRealPrism());

/** 把一段 Markdown 的所有块都整理成 CodePlan（非代码块得到 null）。 */
function plansFor(markdown: string, options: { expanded?: boolean } = {}) {
  return splitBlocks(renderDocument(markdown).nodes).map((block) => codePlan(block, registry, options));
}

/** 只取代码块的那几个 plan。 */
function codePlansFor(markdown: string, options: { expanded?: boolean } = {}) {
  return plansFor(markdown, options).filter((plan) => plan !== null);
}

// ---------------------------------------------------------------------------
// 读取
// ---------------------------------------------------------------------------

test('从真的围栏代码块里读出源码与语言', () => {
  const [plan] = codePlansFor('```rust\nconst A: u32 = 1;\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.source, 'const A: u32 = 1;\n', 'render.ts 会补齐结尾换行');
  assert.equal(plan.rawLanguage, 'rust');
  assert.equal(plan.language, 'rust');
});

test('非代码块返回 null（段落 / 表格 / 标题 / 列表 / 引用）', () => {
  const markdown = ['# 标题', '', '段落。', '', '- 甲', '', '> 引用', '', '| a | b |', '| --- | --- |', '| 1 | 2 |'].join('\n');

  for (const plan of plansFor(markdown)) {
    assert.equal(plan, null, '非代码块不该被整理出 CodePlan');
  }
  for (const block of splitBlocks(renderDocument(markdown).nodes)) {
    assert.equal(readCodeBlock(block), null);
  }
});

test('裸 pre（没有 data-block="code"）不算代码块', () => {
  // 手造块而不是用真围栏：今天 `render.ts` 产出的每一个 `pre` 都带
  // `data-block="code"`，所以"这条判据有没有用"从真实输出里**看不出来** ——
  // 去掉它测试照样全绿（T1 的裸 `pre` 那条同款坑）。
  // 而它是未来退化点：M2 的 Mermaid 宿主、T4 的公式块都可能用 `pre`。
  const bare = { id: 'b0', index: 0, node: element('pre', {}, [element('code', { 'data-language': 'rust' }, [text('x')])]), range: null };
  const proper = { id: 'b0', index: 0, node: element('pre', { 'data-block': 'code' }, [element('code', {}, [text('x')])]), range: null };

  assert.equal(readCodeBlock(bare), null, '裸 pre 不许被当成代码块');
  assert.notEqual(readCodeBlock(proper), null);

  // 也确认另一个方向：`data-block` 的值必须是 `code`。
  const wrongValue = { id: 'b0', index: 0, node: element('pre', { 'data-block': 'chart' }, [text('x')]), range: null };
  assert.equal(readCodeBlock(wrongValue), null);
});

// ---------------------------------------------------------------------------
// 标签 vs 归一化：两个字段，别混
// ---------------------------------------------------------------------------

test('标签是用户写的原文，归一化结果是另一个字段', () => {
  // 这条是那条红线的可执行版本：界面必须显示用户写的 `c++`，
  // 而查 tokenizer 要用 `cpp`。混成一个字段，界面就会显示 `cpp`。
  const [plan] = codePlansFor('```c++\nint x = 0;\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, 'c++', '标签必须是原文');
  assert.equal(plan.language, 'cpp', '归一化结果只用来查 tokenizer');
  assert.equal(plan.highlight.language, 'cpp');
  assert.equal(plan.highlight.degraded, false);
});

test('别名围栏：标签是别名原文，高亮用的是规范名', () => {
  const [plan] = codePlansFor('```rs\nlet x = 1;\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, 'rs');
  assert.equal(plan.language, 'rust');
  assert.equal(plan.highlight.degraded, false, 'rs 必须真的高亮上（靠别名表桥接）');
});

test('Pandoc 写法 {.rust} 也能认出来，标签仍是原文', () => {
  const [plan] = codePlansFor('```{.rust}\nlet x = 1;\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, '{.rust}', '用户写了什么就显示什么');
  assert.equal(plan.language, 'rust');
  assert.equal(plan.highlight.degraded, false);
});

test('info 里的额外词不影响语言判定，但标签是第一个词', () => {
  const [plan] = codePlansFor('```js {1,3-5}\nconst a = 1;\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, 'js');
  assert.equal(plan.language, 'javascript');
  assert.equal(plan.highlight.degraded, false);
});

// ---------------------------------------------------------------------------
// 无语言 / 未知语言
// ---------------------------------------------------------------------------

test('没写语言的围栏：标签是空串，降级理由是 plain-text', () => {
  const [plan] = codePlansFor('```\n没有任何语言标注\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, '', '没写就是空串，界面据此不画标签');
  assert.equal(plan.language, PLAIN_TEXT);
  assert.equal(plan.highlight.degraded, true);
  assert.equal(plan.highlight.degradedReason, 'plain-text');
  assert.equal(plan.highlight.tokens.map((token) => token.text).join(''), plan.source);
});

test('未知语言：标签保留原文，降级为纯文本但不丢一个字', () => {
  const [plan] = codePlansFor('```brainfuck\n++++[>++++<-]>\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, 'brainfuck', '标签不许被改写成 plaintext');
  assert.equal(plan.language, 'brainfuck');
  assert.equal(plan.highlight.degraded, true);
  assert.equal(plan.highlight.degradedReason, 'no-tokenizer');
  assert.equal(plan.highlight.tokens.map((token) => token.text).join(''), plan.source);
});

test('认得但今天没语法的语言（typst）也走同一条路：标签在、内容在', () => {
  const [plan] = codePlansFor('```typst\n#set text(size: 10pt)\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.label, 'typst');
  assert.equal(plan.highlight.degraded, true);
  assert.equal(plan.highlight.tokens.map((token) => token.text).join(''), plan.source);
});

// ---------------------------------------------------------------------------
// 折叠
// ---------------------------------------------------------------------------

test('恰好 30 行的代码块不折；31 行才折', () => {
  const fence = (lines: number): string =>
    ['```rust', ...Array.from({ length: lines }, (_, index) => `let v${String(index)} = ${String(index)};`), '```', ''].join('\n');

  const [at30] = codePlansFor(fence(FOLD_THRESHOLD));
  const [at31] = codePlansFor(fence(FOLD_THRESHOLD + 1));

  assert.ok(at30 !== undefined && at31 !== undefined);
  assert.equal(at30.fold.totalLines, FOLD_THRESHOLD);
  assert.equal(at30.fold.foldable, false);
  assert.equal(at31.fold.totalLines, FOLD_THRESHOLD + 1);
  assert.equal(at31.fold.foldable, true);
  assert.equal(at31.fold.hiddenLines, 1);
});

test('expanded 透传到折叠账本', () => {
  const fence = ['```rust', ...Array.from({ length: 50 }, (_, index) => `let v${String(index)} = 1;`), '```', ''].join('\n');

  const [collapsed] = codePlansFor(fence);
  const [expanded] = codePlansFor(fence, { expanded: true });

  assert.ok(collapsed !== undefined && expanded !== undefined);
  assert.equal(collapsed.fold.collapsed, true);
  assert.equal(expanded.fold.collapsed, false);
  assert.equal(collapsed.fold.foldable, true);
  assert.equal(expanded.fold.foldable, true);
});

test('复制永远是全文 —— 折叠状态下也一样', () => {
  const fence = ['```rust', ...Array.from({ length: 50 }, (_, index) => `let v${String(index)} = 1;`), '```', ''].join('\n');
  const [plan] = codePlansFor(fence);

  assert.ok(plan !== undefined);
  assert.equal(plan.fold.collapsed, true, '前提：它确实处于折叠状态');
  assert.equal(plan.copyText, plan.source);
  assert.equal(plan.copyText.split('\n').length, 51, '50 行 + 结尾换行');
  assert.ok(plan.fold.hiddenLines > 0);
});

// ---------------------------------------------------------------------------
// 高亮覆盖
// ---------------------------------------------------------------------------

test('真围栏走真 Prism：每个片段的拼接逐字符等于源码', () => {
  const markdown = [
    '```rust',
    'const A: u32 = 1; // 注释',
    'let s = "中🎉";',
    '```',
    '',
    '```python',
    'def f(x: int) -> str:',
    '    return f"{x}"',
    '```',
    '',
    '```json',
    '{"a": [1, true, null]}',
    '```',
    '',
  ].join('\n');

  const plans = codePlansFor(markdown);
  assert.equal(plans.length, 3);

  for (const plan of plans) {
    assert.equal(plan.highlight.degraded, false, `${plan.label} 不该降级`);
    assert.equal(plan.highlight.tokens.map((token) => token.text).join(''), plan.source);
    assert.equal(plan.copyText, plan.source);
  }
});

test('一篇文档里的多个代码块顺序与文档一致，且各自语言独立', () => {
  const markdown = ['```rust', 'let a = 1;', '```', '', '```python', 'b = 1', '```', ''].join('\n');

  const plans = codePlansFor(markdown);

  assert.deepEqual(plans.map((plan) => plan.label), ['rust', 'python']);
  assert.deepEqual(plans.map((plan) => plan.language), ['rust', 'python']);
  assert.deepEqual(plans.map((plan) => plan.highlight.language), ['rust', 'python']);
});

test('同一份源码重复整理得到同样的结果（纯函数）', () => {
  const markdown = '```rust\nlet a = 1;\n```\n';

  assert.deepEqual(codePlansFor(markdown)[0], codePlansFor(markdown)[0]);
});

// ---------------------------------------------------------------------------
// 边角
// ---------------------------------------------------------------------------

test('空代码块也能整理出 plan，且源码是空串（不是补出来的换行）', () => {
  // 这条断言原本写的是 `'\n'`（"render.ts 会给所有代码块补结尾换行"），
  // 实测是 `''`。**代码是对的、我错了**：`codeLiteral()` 对空内容刻意不补 ——
  // cmark 对 ```\n```\n 的期望输出是 `<pre><code></code></pre>`，补了就多一个换行。
  // 留着这条注释是因为"所有代码块都以换行结尾"这个印象很容易被当成公理。
  const [plan] = codePlansFor('```rust\n```\n');

  assert.ok(plan !== undefined);
  assert.equal(plan.source, '');
  assert.equal(plan.label, 'rust');
  // 但"块本身占一行"这件事不受影响：行数走 lineCount('') === 1。
  assert.equal(plan.fold.totalLines, 1, '空代码块仍占一行，spacer 才不会塌');
  assert.equal(plan.fold.foldable, false);
  assert.equal(plan.copyText, plan.source);
  assert.equal(plan.highlight.degraded, false, '空内容也算成功高亮（零个片段）');
});

test('没有结尾换行的围栏，源码仍被补齐（render.ts 的契约）', () => {
  const [plan] = codePlansFor('```rust\nlet x = 1;');

  assert.ok(plan !== undefined);
  assert.equal(plan.source, 'let x = 1;\n');
});

test('plan 里没有任何字段是 undefined（界面直接取值也不会炸）', () => {
  const plans = [
    ...codePlansFor('```rust\nlet a = 1;\n```\n'),
    ...codePlansFor('```\n裸文本\n```\n'),
    ...codePlansFor('```unknownlang\nx\n```\n'),
  ];

  assert.equal(plans.length, 3);
  for (const plan of plans) {
    for (const [key, value] of Object.entries(plan)) {
      assert.notEqual(value, undefined, `${key} 是 undefined`);
    }
    assert.ok(typeof plan.label === 'string');
    assert.ok(Number.isFinite(plan.fold.totalLines));
  }
});

// ---------------------------------------------------------------------------
// 同步的那一半（`codeChrome`）
// ---------------------------------------------------------------------------

test('`codeChrome` 只给同步素材：没有高亮、也不需要 highlighter', () => {
  const blocks = splitBlocks(renderDocument('```c++\nint x = 0;\n```\n').nodes);
  const chrome = codeChrome(blocks[0]!);

  assert.ok(chrome !== null);
  assert.deepEqual(Object.keys(chrome).sort(), ['copyText', 'fold', 'label', 'rawLanguage', 'source']);
  // `label` 仍是**用户写的那个词** —— 归一化只在 `codePlan` 里做（那是给 tokenizer 用的）。
  assert.equal(chrome.label, 'c++');
  assert.equal(chrome.copyText, chrome.source);
  assert.equal(chrome.fold.foldable, false, '2 行不折');
});

test('`codeChrome` 与 `codePlan` 在共有的那几项上**逐字段相等**', () => {
  // 两处各算一遍就会分叉（症状是"折叠按一种行数算、估算按另一种"）。
  // 这条把"同步那半只有一份实现"钉住。
  const markdown = `\`\`\`c++\n${'int x = 0;\n'.repeat(50)}\`\`\`\n`;
  const block = splitBlocks(renderDocument(markdown).nodes)[0]!;

  const chrome = codeChrome(block, { expanded: true });
  const plan = codePlan(block, registry, { expanded: true });
  assert.ok(chrome !== null && plan !== null);

  for (const key of ['source', 'rawLanguage', 'label', 'fold', 'copyText'] as const) {
    assert.deepEqual(plan[key], chrome[key], `${key} 在两处必须一致`);
  }
  // 反向：`codePlan` 确实**多**了那两样（否则上面那条只是因为两者本来就是同一个对象）。
  assert.equal('highlight' in chrome, false);
  assert.equal(plan.language, 'cpp');
});

test('`codeChrome` 对非代码块返回 null（与 `codePlan` 同一个判据）', () => {
  const blocks = splitBlocks(renderDocument('普通段落。\n').nodes);

  assert.equal(codeChrome(blocks[0]!), null);
  assert.equal(codePlan(blocks[0]!, registry), null);
});
