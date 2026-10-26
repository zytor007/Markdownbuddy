/**
 * 跨包对账：**注释的右边界** —— 阅读态与编辑态必须同一处。
 *
 * ## 为什么这条判据必须存在
 *
 * "注释到哪儿为止"由两套实现回答，而且**答案本来就不一样**：
 *
 * | 侧 | 谁回答 | 答案 |
 * |---|---|---|
 * | 阅读 | `md-render` 的 `comment.ts`（token 流状态机） | 第一个 `-->` 之后 |
 * | 编辑 | `@lezer/markdown` 的 `CommentBlock` 区间 | **行尾** |
 *
 * 分叉的症状有两种，都很安静：
 *
 * * **少认一颗公式**：`<!-- a -->$x$` 在阅读态是排版好的公式，在编辑态是源码；
 * * **染错地方**：`comment` 是 `mark` 形态（只染色不替换），区间越界就等于把
 *   **正文**染成批注色 —— 用户会以为那几个字是批注的一部分。
 *
 * ## 判据为什么是"切下来单独渲染"
 *
 * 与 `block-math-agreement.test.ts` 同一条：装饰区间最终会被 CM6 换成 widget /
 * 染色，用户看到的是**那一段源码**。所以编辑侧把区间切下来过一遍
 * `renderDocument` 再比 TeX，而不是比偏移 —— 偏移对了但切出来是别的东西会红。
 *
 * ## 语料里为什么有"期望空数组"的条目
 *
 * 那些是**不该**被认成公式的写法（注释里的 `$x$`、跨空行的注释、围栏里的 `$$`）。
 * 只留"该认"的语料的话，一个"永远返回空"的实现会让整条用例全绿。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { planDecorations, type DecorationSpec } from '@markdownbuddy/md-editor';
import {
  MATH_ATTR,
  MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR,
  findAll,
  renderDocument,
} from '@markdownbuddy/md-render';

import { PLAN_INJECTIONS } from './plan-injections.ts';
import { fullViewport, treeOf } from './test-doc.ts';

/** 一条语料：源码 + 期望画出来的行内公式源码（按文档顺序）。 */
interface Case {
  readonly name: string;
  readonly source: string;
  /** 期望值**写死**在这里：两边都拿它比，于是"两边一起错"也会红。 */
  readonly latex: readonly string[];
}

const CASES: readonly Case[] = [
  // ── 对照组：没有注释时行内公式本来就好好的 ──
  { name: '纯公式', source: '正文 $x$ 后续\n', latex: ['x'] },

  // ── 注释在前、公式在后（本批修的那一格）──
  { name: '整行注释之后', source: '<!-- a -->$x$\n', latex: ['x'] },
  { name: '整行注释之后（有空格）', source: '<!-- a --> $x$\n', latex: ['x'] },
  { name: '紧凑注释之后', source: '<!--a-->$x$\n', latex: ['x'] },
  { name: '正文里的注释之后', source: '正文 <!-- a -->$x$ 后\n', latex: ['x'] },
  { name: '两条注释之后', source: '<!-- a --> <!-- b -->$x$\n', latex: ['x'] },
  { name: '两条紧挨的注释之后', source: '<!-- a --><!-- b -->$x$\n', latex: ['x'] },
  { name: '注释里带强调', source: '<!-- *强调* -->$x$\n', latex: ['x'] },
  { name: '注释里带链接', source: '<!-- [链接](x.md) -->$x$\n', latex: ['x'] },
  { name: '跨行注释之后', source: '<!-- a\nb -->$x$\n', latex: ['x'] },
  { name: '列表项里的注释之后', source: '- <!-- a -->$x$\n', latex: ['x'] },
  { name: '引用里的注释之后', source: '> <!-- a -->$x$\n', latex: ['x'] },

  // ── 注释在后、公式在前 ──
  { name: '公式之后有注释', source: '$y$<!-- a -->$x$\n', latex: ['y', 'x'] },
  { name: '公式夹在两条注释之间', source: '<!-- a -->$x$<!-- b -->\n', latex: ['x'] },

  // ── 不该认的：`$` 在注释**里面** ──
  { name: '注释里的公式', source: '<!-- $x$ -->\n', latex: [] },
  { name: '跨行注释里的公式', source: '<!--\n$x$\n-->\n', latex: [] },
  { name: '正文里注释里的公式', source: '正文 <!-- $x$ --> 后续\n', latex: [] },
  { name: '引用里注释里的公式', source: '> <!-- $x$ -->\n', latex: [] },
  { name: '只有注释没有公式', source: '<!-- a -->\n', latex: [] },

  // ── 未闭合的 `<!--`：阅读态是**字面文字**，公式照画 ──
  { name: '未闭合（单行）', source: '<!-- 未闭合 $x$\n', latex: ['x'] },
  { name: '未闭合（跨行）', source: '<!--\n$x$\n', latex: ['x'] },

  // ── 对照：围栏里的 `<!--` 不是注释 ──
  { name: '围栏里的注释与公式', source: '```\n<!-- a -->$x$\n```\n', latex: [] },
];

/** 阅读态画出来的行内公式源码。 */
function readingLatex(source: string): string[] {
  return inlineMath(renderDocument(source).nodes);
}

/** 编辑态产出的 `math-inline` / `comment` 装饰。 */
function editDecorations(source: string): readonly DecorationSpec[] {
  const plan = planDecorations({
    source,
    root: treeOf(source),
    visibleRanges: fullViewport(source),
    selection: null,
    ...PLAN_INJECTIONS,
  });
  return plan.decorations;
}

/** 编辑态"会被换成 widget 的那些片段"单独渲染之后画出来的行内公式源码。 */
function editLatex(source: string): string[] {
  return editDecorations(source)
    .filter((spec) => spec.kind === 'math-inline')
    .flatMap((spec) => inlineMath(renderDocument(source.slice(spec.from, spec.to)).nodes));
}

/** 渲染树里所有**行内**公式的源码。 */
function inlineMath(nodes: Parameters<typeof findAll>[0]): string[] {
  return findAll(nodes, (node) => node.attrs[MATH_ATTR] === MATH_INLINE_VALUE).map(
    (node) => node.attrs[MATH_SOURCE_ATTR] ?? '',
  );
}

describe('注释边界：行内公式在两侧逐条对账', () => {
  for (const item of CASES) {
    it(`${item.name}：${JSON.stringify(item.source)}`, () => {
      // 前置自检：阅读态与**写死的期望**一致。少了这一条，语料里那些"期望空数组"
      // 的条目会在实现变坏时悄悄变成"两边都空"。
      assert.deepEqual(
        readingLatex(item.source),
        item.latex,
        `${item.name}：阅读态口径变了 —— 这条语料要重新确认`,
      );
      assert.equal(
        editDecorations(item.source).filter((spec) => spec.kind === 'math-inline').length,
        item.latex.length,
        `${item.name}：编辑态的公式条数与阅读态不一致`,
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
    assert.ok(hit >= 12, `该认的只有 ${String(hit)} 条`);
    assert.ok(miss >= 5, `不该认的只有 ${String(miss)} 条`);
  });
});

describe('注释边界：染色区间必须**整段**是一条注释', () => {
  /**
   * 这条判据是**属性式**的，不抄每条语料的期望偏移：
   * 每一个 `comment` 装饰切下来的源码，都必须以 `<!--` 开头、以 `-->` 结尾。
   *
   * 它挡的正是本批修的那种错法 —— 区间**越过** `-->` 之后那几个字符
   * （`<!-- a -->$x$` 里把 `$x$` 也染上），而那种错法在偏移上是"看起来更全"。
   */
  for (const item of CASES) {
    it(`${item.name}`, () => {
      for (const spec of editDecorations(item.source)) {
        if (spec.kind !== 'comment') {
          continue;
        }
        const slice = item.source.slice(spec.from, spec.to);
        assert.ok(
          slice.startsWith('<!--'),
          `${item.name}：染色区间不是从 \`<!--\` 起：${JSON.stringify(slice)}`,
        );
        // 反向：这一段必须**完全由注释组成**。把每条完整的注释抠掉之后什么都不该剩 ——
        // `<!-- a -->$x$` 会剩 `$x$`（那是正文，不该染色）。
        // ⚠️ 这条口径顺带承认了"相邻的两条注释被 ④ 合并成一条"（`<!-- a --><!-- b -->`），
        // 那是计划器既有的合并规则，视觉上与两条分开染一样。
        assert.equal(
          slice.replace(/<!--[\s\S]*?-->/g, ''),
          '',
          `${item.name}：染色区间里混进了注释之外的字符：${JSON.stringify(slice)}`,
        );
      }
    });
  }

  it('对照：真的**有**染色（否则上面每一条都是空转）', () => {
    const tinted = CASES.filter((item) =>
      editDecorations(item.source).some((spec) => spec.kind === 'comment'),
    );
    assert.ok(tinted.length >= 10, `有染色的语料只有 ${String(tinted.length)} 条`);
  });
});
