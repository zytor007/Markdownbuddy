/**
 * 跨包对账：**阅读态画成块级公式** ⟺ **编辑态装饰成 `math-block`**。
 *
 * ## 为什么这条判据必须存在
 *
 * "这一行的 `$$` 算不算块级公式"由**两套完全不同的实现**回答：
 *
 * | 侧 | 谁回答 | 依据 |
 * |---|---|---|
 * | 阅读 | markdown-it 的 `math_block` 规则 | **块解析器**已经把 `>` / `- ` / `1. ` 剥掉了 |
 * | 编辑 | `findBlockMath` + `md-editor` 的 `prefix.ts` | 语法树（块起点 / 引用层数）+ 源码（`>` 个数） |
 *
 * 两套各自都有单元用例，而且都会绿 —— **只要它们各错各的**。分叉的症状极安静：
 * 同一段源码在阅读态是排版好的公式、在编辑态是源码（少认），或者反过来
 * （多认，编辑态把 `$$` 藏进一颗公式里、阅读态却是字面文字）。
 * 所以这里拿真语料跑两边，逐条比**画出来的 TeX**。
 *
 * ## 判据为什么比"画了几个"更强
 *
 * 编辑态的 `math-block` 装饰会被 `normalizeToLines` **撑到整行**，而那颗 widget
 * 是拿**这一段源码**单独过一遍 `renderDocument` 的（`port.ts` 的 `widgetPlan`）。
 * 所以这里比的是"把装饰区间切下来单独渲染得到的 TeX"，而不是"装饰区间的偏移"——
 * 前者正是用户看到的东西。**偏移对了但切片渲染成别的东西**（比如缩进代码块）
 * 会在这一条上红。
 *
 * ## 语料里为什么有"期望是空数组"的条目
 *
 * 那些是**不该**被认成公式的写法（懒惰续行、围栏里的 `$$`、缩进代码）。
 * 只留"该认"的语料的话，一个"永远返回空"的实现会让整条用例全绿。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { planDecorations, type DecorationSpec } from '@markdownbuddy/md-editor';
import {
  MATH_ATTR,
  MATH_DISPLAY_VALUE,
  MATH_SOURCE_ATTR,
  findAll,
  renderDocument,
} from '@markdownbuddy/md-render';

import { PLAN_INJECTIONS } from './plan-injections.ts';
import { fullViewport, treeOf } from './test-doc.ts';

/** 一条语料：源码 + 期望画出来的显示公式源码（按文档顺序）。 */
interface Case {
  readonly name: string;
  readonly source: string;
  /** 期望值**写死**在这里：两边都拿它比，于是"两边一起错"也会红。 */
  readonly latex: readonly string[];
}

const CASES: readonly Case[] = [
  // ── 顶层：本批之前就认的（对照组，少了它下面全是空转）──
  { name: '顶层单行', source: '$$x$$\n', latex: ['x'] },
  { name: '顶层多行', source: '$$\nx\n$$\n', latex: ['x'] },
  { name: '两段公式', source: '$$a$$\n\n$$b$$\n', latex: ['a', 'b'] },

  // ── 引用：`>` 在块解析时被剥掉 ──
  { name: '引用单行', source: '> $$x$$\n', latex: ['x'] },
  { name: '无空格引用', source: '>$$x$$\n', latex: ['x'] },
  { name: '嵌套引用', source: '> > $$x$$\n', latex: ['x'] },
  { name: '引用内多行', source: '> $$x\n> y$$\n', latex: ['x\ny'] },
  { name: '引用内三行', source: '> $$\n> x\n> $$\n', latex: ['x'] },
  { name: '引用内空内容行', source: '> \n> $$x$$\n', latex: ['x'] },
  { name: '引用后制表符', source: '>\t$$x$$\n', latex: ['x'] },
  // ⚠️ `>` 之后的空白：**4 个空格仍是公式、5 个才是缩进代码块**（实测）。
  // 这一格原本是本批预期的"保守代价"（以为会少认），实际**不需要**代价 ——
  // 因为块起点那一支走的是语法树，而块解析器算的正是 `sCount - blkIndent`。
  // 三条一起钉住，免得哪天有人"顺手按行首绝对列数判缩进"把它改回少认。
  { name: '引用后 3 个空格', source: '>   $$x$$\n', latex: ['x'] },
  { name: '引用后 4 个空格', source: '>    $$x$$\n', latex: ['x'] },
  { name: '引用后 5 个空格（缩进代码）', source: '>     $$x$$\n', latex: [] },
  { name: '引用里标题之后', source: '> # h\n> $$x$$\n', latex: ['x'] },
  { name: '公式后面还有引用', source: '> $$x$$\n> 后文\n', latex: ['x'] },
  { name: '两个引用块', source: '> $$a$$\n\n> $$b$$\n', latex: ['a', 'b'] },

  // ── 列表：`- ` / `* ` / `+ ` / `1. ` / `1) ` 在块解析时被剥掉 ──
  { name: '无序列表', source: '- $$x$$\n', latex: ['x'] },
  { name: '星号列表', source: '* $$x$$\n', latex: ['x'] },
  { name: '加号列表', source: '+ $$x$$\n', latex: ['x'] },
  { name: '有序列表', source: '1. $$x$$\n', latex: ['x'] },
  { name: '两位数有序', source: '10. $$x$$\n', latex: ['x'] },
  { name: '右括号有序', source: '1) $$x$$\n', latex: ['x'] },
  { name: '列表内多行', source: '- $$\n  x\n  $$\n', latex: ['x'] },
  { name: '嵌套列表', source: '- a\n  - $$x$$\n', latex: ['x'] },

  // ── 混排：两种前缀都要剥，顺序无关 ──
  { name: '引用里的列表', source: '> - $$x$$\n', latex: ['x'] },
  { name: '列表里的引用', source: '- > $$x$$\n', latex: ['x'] },
  { name: '引用里两个标记', source: '> - > $$x$$\n', latex: ['x'] },

  // ── 续行：前缀在**上一行** ──
  { name: '引用内换行', source: '> a\n> $$x$$\n', latex: ['x'] },
  { name: '列表续行', source: '- a\n  $$x$$\n', latex: ['x'] },
  { name: '列表续行（空行之后）', source: '- a\n\n  $$x$$\n', latex: ['x'] },
  { name: '有序列表续行', source: '1. a\n   $$x$$\n', latex: ['x'] },
  { name: '列表里引用续行', source: '- a\n  > $$x$$\n', latex: ['x'] },

  // ── 不该认的（每一条都对着一种"会多画一颗公式"的写法）──
  { name: '懒惰续行（引用）', source: '> a\n$$x$$\n', latex: [] },
  { name: '内层懒惰续行', source: '> > a\n> $$x$$\n', latex: [] },
  { name: '引用里的列表续行', source: '> - a\n  $$x$$\n', latex: [] },
  { name: '引用内空行打断', source: '> $$x\n>\n> y$$\n', latex: [] },
  // ⚠️ 制表符这一族按**展开后的列数**算，不按"字符数"算：`>` 之后
  // `\t` / `\t␣` / `\t␣␣` 三格恰好跨在 4 列这条线上（`\t` 展开到第 4 列，
  // 再各加 0/1/2 个空格 ⇒ 相对缩进 2/3/4）。两边都按这个口径走，
  // 所以 `\t` 与 `\t␣␣` 一致地"认 / 不认"；只有 `\t␣` 那一格分叉，见下面的已知缺口。
  { name: '引用后制表符 + 两个空格（缩进代码）', source: '>\t  $$x$$\n', latex: [] },
  { name: '引用里的围栏', source: '> ```\n> $$x$$\n> ```\n', latex: [] },
  { name: '围栏代码块', source: '```\n$$x$$\n```\n', latex: [] },
  { name: '缩进代码块', source: '    $$x$$\n', latex: [] },
  { name: '制表符缩进', source: '\t$$x$$\n', latex: [] },
  { name: '行内公式不是块级', source: '> 文字 $y$\n', latex: [] },
];

/** 阅读态画出来的显示公式源码。 */
function readingLatex(source: string): string[] {
  return displayMath(renderDocument(source).nodes);
}

/** 编辑态产出的 `math-block` 装饰（区间 + 种类）。 */
function editBlocks(source: string): readonly DecorationSpec[] {
  const plan = planDecorations({
    source,
    root: treeOf(source),
    visibleRanges: fullViewport(source),
    selection: null,
    ...PLAN_INJECTIONS,
  });
  return plan.decorations.filter((spec) => spec.kind === 'math-block');
}

/**
 * 编辑态"会被换成 widget 的那些片段"单独渲染之后画出来的显示公式源码。
 *
 * 走的是 `widgetPlan` 的同一条判据：**把装饰区间切下来**再 `renderDocument`。
 */
function editLatex(source: string): string[] {
  return editBlocks(source).flatMap((spec) =>
    displayMath(renderDocument(source.slice(spec.from, spec.to)).nodes),
  );
}

/** 渲染树里所有**显示**公式的源码。 */
function displayMath(nodes: Parameters<typeof findAll>[0]): string[] {
  return findAll(nodes, (node) => node.attrs[MATH_ATTR] === MATH_DISPLAY_VALUE).map(
    (node) => node.attrs[MATH_SOURCE_ATTR] ?? '',
  );
}

describe('块级公式：阅读态与编辑态逐条对账', () => {
  for (const item of CASES) {
    it(`${item.name}：${JSON.stringify(item.source)}`, () => {
      // 前置自检：阅读态与**写死的期望**一致。少了这一条，语料里那些"期望空数组"
      // 的条目会在实现变坏时悄悄变成"两边都空"。
      assert.deepEqual(
        readingLatex(item.source),
        item.latex,
        `${item.name}：阅读态口径变了 —— 这条语料要重新确认`,
      );
      // ⚠️ **条数也要对**。只比"画出来的 TeX"会漏掉一种坏法：装饰区间算错了
      // （比如多吞了一行），切下来单独渲染**一个公式都画不出来** ⇒ 两侧都是空数组
      // ⇒ 用例绿，而编辑态实际是把那一整段换成了别的 DOM。这一条把它抓住。
      assert.equal(
        editBlocks(item.source).length,
        item.latex.length,
        `${item.name}：装饰条数与阅读态的公式条数不一致`,
      );
      assert.deepEqual(
        editLatex(item.source),
        item.latex,
        `${item.name}：编辑态与阅读态分叉了（编辑态多画或少画了一颗公式）`,
      );
    });
  }

  it('前置自检：语料里"该认"与"不该认"两类都够多（否则上面全是空转）', () => {
    const hit = CASES.filter((item) => item.latex.length > 0).length;
    const miss = CASES.filter((item) => item.latex.length === 0).length;
    assert.ok(hit >= 20, `该认的只有 ${String(hit)} 条`);
    assert.ok(miss >= 8, `不该认的只有 ${String(miss)} 条`);
  });
});

describe('⚠️ 已知缺口（写在 docs/07 §5，修好了这条会红）', () => {
  it('列表项里缩进 ≥ 4 的续行：阅读态是公式、编辑态照旧显示源码', () => {
    // 为什么**不**修：装饰区间会被撑到整行，而那颗 widget 拿 `    $$x$$`
    // 单独渲染 —— 4 个空格在顶层是**缩进代码块**。也就是说"认出来"的后果是
    // 编辑态画一颗代码块出来，比显示源码更坏。要真修，得让 widget 知道
    // "这段源码在哪个容器里"，那是接线层的活（`port.ts` 的 `widgetPlan`）。
    const source = '- a\n    $$x$$\n';
    assert.deepEqual(readingLatex(source), ['x'], '前置：阅读态确实画了公式');
    assert.deepEqual(editLatex(source), [], '这条缺口被修好了 —— 请同步 docs/07 §5');
  });

  it('同一个缩进在**顶层**是缩进代码块（两条判据不冲突）', () => {
    assert.deepEqual(readingLatex('    $$x$$\n'), []);
    assert.deepEqual(editLatex('    $$x$$\n'), []);
  });

  it('引用后"制表符 + 一个空格"：阅读态是公式、编辑态不装饰', () => {
    // 这一格差在**制表符展开**上：`>` 之后 `\t` 展开到第 4 列（相当于 3 个空格），
    // 再加 1 个空格 ⇒ 相对缩进 3 < 4 ⇒ 阅读态仍是公式；而编辑态拿到的
    // "块起点"是语法树给的（`Paragraph.from`，已经跳过标记与空白），
    // 于是它看到的是 `$$x$$` 这一段的**绝对列**，判成缩进代码 ⇒ 不装饰。
    //
    // 为什么**不**修：要修就得在计划器里自己实现 markdown-it 的制表符展开 +
    // `sCount - blkIndent`，那是重写块解析器的一部分（本批刻意不做）。
    // 代价只有这一格，且方向是"编辑态少认"（显示源码，不丢内容）。
    const source = '>\t $$x$$\n';
    assert.deepEqual(readingLatex(source), ['x'], '前置：阅读态确实画了公式');
    assert.deepEqual(editLatex(source), [], '这条缺口被修好了 —— 请同步 docs/07 §5');
  });
});
