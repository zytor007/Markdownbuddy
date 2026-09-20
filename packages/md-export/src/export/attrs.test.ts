/**
 * 渲染树词汇表（属性名 / 取值 / 标签名）与 `md-render` 的对账。
 *
 * ## 为什么要有这一套
 *
 * `attrs.ts` 里的常量是**值的一份拷贝**（理由：导出包要零运行时依赖，
 * 见那个文件的头注）。拷贝的风险只有一个 —— **漂移**：真源改了名字，这里没改，
 * 症状是导出时"那个块一个都没认出来"，而**不会有任何报错**：
 * `node.attrs['data-math']` 取到 `undefined`，代码走 `default` 分支把子节点摊平，
 * 产物看上去还像那么回事。
 *
 * ## 对账分两半，缺一不可
 *
 * 1. **常量对账**：真源**按名字导出**的那些，逐个断言相等；
 * 2. **行为对账**：真源**没有导出常量**的那几个（`data-language` / `data-block="code"` /
 *    `data-raw-html` / `data-block="chart"`）拿**真的渲染出来的树**断言 ——
 *    取值是那棵树上的事实，不是文档上的一句话。
 *
 * 第 2 条不只是补丁：它顺带钉住了一条**已知偏离**（下面那两个"没有生产者"的词汇），
 * 那是 `md-render` 那边 T8d 与 `html: false` 的直接后果。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CALLOUT_ATTR as RENDER_CALLOUT_ATTR,
  CALLOUT_TYPES,
  FIGURE_CAPTION_ATTR as RENDER_FIGURE_CAPTION_ATTR,
  FOOTNOTE_BACKREF_ATTR as RENDER_FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR as RENDER_FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR as RENDER_FOOTNOTE_SECTION_ATTR,
  MATH_ATTR as RENDER_MATH_ATTR,
  MATH_BLOCK_ATTR as RENDER_MATH_BLOCK_ATTR,
  MATH_BLOCK_VALUE as RENDER_MATH_BLOCK_VALUE,
  MATH_DISPLAY_VALUE as RENDER_MATH_DISPLAY_VALUE,
  MATH_INLINE_VALUE as RENDER_MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR as RENDER_MATH_SOURCE_ATTR,
  ALIGN_ATTR as RENDER_ALIGN_ATTR,
  findAll,
  isElement as renderIsElement,
  renderDocument,
} from '@markdownbuddy/md-render';
import type { ElementNode, RenderNode } from '@markdownbuddy/md-render';

import {
  ALIGN_ATTR,
  BLOCK_ATTR,
  BLOCK_CHART_VALUE,
  BLOCK_CODE_VALUE,
  BLOCK_MATH_VALUE,
  CALLOUT_ATTR,
  CALLOUT_LABELS,
  CODE_LANGUAGE_ATTR,
  flattenText,
  FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR,
  isElement,
  MATH_ATTR,
  MATH_DISPLAY_VALUE,
  MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR,
  RAW_HTML_ATTR,
} from './attrs.ts';
import { FIGURE_CAPTION_ATTR } from './figure.ts';

// ────────────────────────────────────────────────────────────────────────────
// 1. 常量对账：真源按名字导出的那些
// ────────────────────────────────────────────────────────────────────────────

test('属性名与形态取值逐条等于真源导出的常量', () => {
  assert.equal(MATH_SOURCE_ATTR, RENDER_MATH_SOURCE_ATTR);
  assert.equal(MATH_ATTR, RENDER_MATH_ATTR);
  assert.equal(MATH_INLINE_VALUE, RENDER_MATH_INLINE_VALUE);
  assert.equal(MATH_DISPLAY_VALUE, RENDER_MATH_DISPLAY_VALUE);
  assert.equal(ALIGN_ATTR, RENDER_ALIGN_ATTR);
  assert.equal(FOOTNOTE_SECTION_ATTR, RENDER_FOOTNOTE_SECTION_ATTR);
  assert.equal(FOOTNOTE_REF_ATTR, RENDER_FOOTNOTE_REF_ATTR);
  assert.equal(FOOTNOTE_BACKREF_ATTR, RENDER_FOOTNOTE_BACKREF_ATTR);
  assert.equal(CALLOUT_ATTR, RENDER_CALLOUT_ATTR);
  assert.equal(FIGURE_CAPTION_ATTR, RENDER_FIGURE_CAPTION_ATTR);
});

test('`data-block` 与公式块的取值等于真源里那两个常量', () => {
  // 真源里这个属性叫 `MATH_BLOCK_ATTR`（它是"块注册表"的匹配键，公式最先用），
  // 导出侧叫 `BLOCK_ATTR` —— 名字不同、**值必须相同**，否则代码块与公式块
  // 一个都认不出来。
  assert.equal(BLOCK_ATTR, RENDER_MATH_BLOCK_ATTR);
  assert.equal(BLOCK_MATH_VALUE, RENDER_MATH_BLOCK_VALUE);
});

test('提示框的五个类型名与真源一致（标签是导出自己的，键不是）', () => {
  // `CALLOUT_LABELS` 的**值**是导出的文案（中文标签），键必须与真源的五种类型
  // 一一对应 —— 名字写错一个，那一类提示框会静默退化成 `attribution: "typo"`。
  assert.deepEqual(Object.keys(CALLOUT_LABELS).sort(), [...CALLOUT_TYPES].sort());
  for (const label of Object.values(CALLOUT_LABELS)) {
    assert.equal(typeof label, 'string');
    assert.notEqual(label, '');
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 2. 行为对账：真源没有导出常量的那几个，拿真的树断言
// ────────────────────────────────────────────────────────────────────────────

test('行为对账：代码块的属性与取值就是渲染器**真的**写在树上的那些', () => {
  const { nodes } = renderDocument('```js\nlet a = 1;\n```\n');
  const pre = nodes[0];
  assert.equal(isElement(pre), true);
  assert.equal(pre?.kind === 'element' ? pre.tag : '', 'pre');
  // `BLOCK_CODE_VALUE` 与 `CODE_LANGUAGE_ATTR` 在真源里是**字面量**（没有导出常量），
  // 所以这两个只能这样钉：拿渲染器真的产出的树去撞。
  assert.equal(pre?.kind === 'element' ? pre.attrs[BLOCK_ATTR] : '', BLOCK_CODE_VALUE);
  const code = pre?.kind === 'element' ? pre.children[0] : undefined;
  assert.equal(
    code?.kind === 'element' ? code.attrs[CODE_LANGUAGE_ATTR] : '',
    'js',
    '`data-language` 必须就是渲染器写在 <code> 上的那个属性名',
  );
});

test('行为对账：公式的属性与形态取值也是真的树上的事实', () => {
  const inline = renderDocument('行内 $x^2$ 结束\n').nodes[0];
  const inlineMath = findFirstElement(inline, (node) => MATH_ATTR in node.attrs);
  assert.equal(inlineMath?.attrs[MATH_ATTR], MATH_INLINE_VALUE);
  assert.equal(inlineMath?.attrs[MATH_SOURCE_ATTR], 'x^2');

  const display = renderDocument('$$\n\\frac{1}{2}\n$$\n').nodes[0];
  assert.equal(display?.kind === 'element' ? display.attrs[BLOCK_ATTR] : '', BLOCK_MATH_VALUE);
  assert.equal(display?.kind === 'element' ? display.attrs[MATH_ATTR] : '', MATH_DISPLAY_VALUE);
});

test('行为对账：提示框、脚注、对齐也是真的树上的事实', () => {
  const callout = renderDocument('> [!TIP]\n> 提示\n').nodes[0];
  assert.equal(callout?.kind === 'element' ? callout.attrs[CALLOUT_ATTR] : '', 'tip');

  const footnoted = renderDocument('正文[^1]\n\n[^1]: 注\n').nodes;
  const section = findFirstElement(footnoted[0], () => true);
  assert.notEqual(section, undefined);
  const sections = footnoted.filter(
    (node) => node.kind === 'element' && FOOTNOTE_SECTION_ATTR in node.attrs,
  );
  assert.equal(sections.length, 1, '脚注区必须靠 `data-footnotes` 才找得到');

  const ref = findFirstElement(footnoted[0], (node) => FOOTNOTE_REF_ATTR in node.attrs);
  assert.equal(ref?.attrs[FOOTNOTE_REF_ATTR], '');
  const backref = findFirstElement(sections[0], (node) => FOOTNOTE_BACKREF_ATTR in node.attrs);
  assert.notEqual(backref, undefined, '返回链接必须靠 `data-footnote-backref` 才找得到');

  const aligned = renderDocument('| 左 | 右 |\n|:--|--:|\n| 1 | 2 |\n').nodes;
  const cells = findAll(aligned, (node) => node.tag === 'th');
  assert.deepEqual(
    cells.map((cell) => cell.attrs[ALIGN_ATTR]),
    ['left', 'right'],
  );
});

// ────────────────────────────────────────────────────────────────────────────
// 3. 两个**没有生产者**的词汇（已知偏离，必须留痕）
// ────────────────────────────────────────────────────────────────────────────

test('已知偏离：`data-raw-html` 与 `data-block="chart"` 在今天的渲染器里**没有生产者**', () => {
  // `typst.ts` 里有两段分支认这两个词汇。它们今天只对手造的树生效：
  //
  // * `data-raw-html` —— 引擎固定以 `html: false` 构造（`render.ts` 的
  //   `engineFor`），原始 HTML 走的是**纯文本**路径，不是这个属性；
  // * `data-block="chart"` —— T8d 把 `chart` 插件摘掉了（没有生产者），
  //   图表围栏今天渲染成**代码块**。
  //
  // 这条断言是**故意的绊线**：谁给它们加了生产者，这里会红。红了不是坏事 ——
  // 那说明导出侧那两段终于有真实输入了，请**同时**把它们从"手造树用例"升级成
  // "真实渲染用例"，并把这条断言删掉。
  const raw = renderDocument('<div class="x">原始</div>\n\n段落与 <span>行内</span>\n');
  assert.equal(countAttr(raw.nodes, RAW_HTML_ATTR), 0, '`data-raw-html` 有生产者了？见注释');

  const chart = renderDocument('```mermaid\ngraph TD;\n```\n\n```echarts\n{}\n```\n');
  assert.equal(
    countAttr(chart.nodes, BLOCK_ATTR, BLOCK_CHART_VALUE),
    0,
    '`div[data-block="chart"]` 有生产者了？见注释',
  );
  // 反向：图表围栏今天**确实**落成代码块（"没有生产者"不等于"整块消失"）
  assert.notEqual(countAttr(chart.nodes, BLOCK_ATTR, BLOCK_CODE_VALUE), 0);
});

// ────────────────────────────────────────────────────────────────────────────
// 4. 两个搬运函数的语义
// ────────────────────────────────────────────────────────────────────────────

test('`isElement` 收 `undefined`（`find` 的结果）并且不把它当元素', () => {
  assert.equal(isElement(undefined), false);
  // 与真源的行为一致：真源不收 `undefined`（它的入参不含），这里放宽只是为了少写
  // 一次判空。放宽的部分必须有断言 —— 否则"宽到把 null 也认成元素"没人发现。
  const found = [1, 2, 3].find((n) => n > 5);
  assert.equal(isElement(found as never), false);
  assert.equal(renderIsElement({ kind: 'text', text: 'x' }), false);
  assert.equal(isElement({ kind: 'text', text: 'x' }), false);
  assert.equal(isElement({ kind: 'element', tag: 'p', attrs: {}, children: [] }), true);
});

test('`flattenText` 与真源同语义：把子树压成纯文本', () => {
  const nodes = renderDocument('**粗** 与 `code` 与 ![alt](a.png)\n').nodes;
  const mine = flattenText(nodes);
  assert.equal(mine.includes('粗'), true);
  assert.equal(mine.includes('code'), true);
  // 真源没有导出 `flattenText` 之外的对照物，所以这里对的是**语义**：
  // 标签不出现在纯文本里、文本一个字不少。
  assert.equal(/[<>]/.test(mine), false, `压出来的文本里不该有标签：${mine}`);
});

// ────────────────────────────────────────────────────────────────────────────

/** 深度优先找第一个满足条件的元素 —— 只给用例用，实现里没有这东西。 */
function findFirstElement(
  node: RenderNode | undefined,
  predicate: (node: ElementNode) => boolean,
): ElementNode | undefined {
  return node === undefined ? undefined : findAll([node], predicate)[0];
}

/** 数一数整棵树里有多少个带某个属性（可指定取值）的节点。 */
function countAttr(nodes: readonly RenderNode[], name: string, value?: string): number {
  return findAll(
    nodes,
    (node) => name in node.attrs && (value === undefined || node.attrs[name] === value),
  ).length;
}
