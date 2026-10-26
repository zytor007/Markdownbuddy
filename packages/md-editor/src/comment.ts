/**
 * 注释到哪儿为止：**第一个 `-->` 之后**，不是"行尾"。
 *
 * ## 为什么需要这一条
 *
 * 同一段源码里"注释的右边界在哪"，两个解析器给的答案不一样：
 *
 * | 谁 | 答案 | 实测 |
 * |---|---|---|
 * | `@lezer/markdown`（编辑态） | `CommentBlock` 一直吃到**行尾** | `'<!-- a -->$x$'` ⇒ `CommentBlock [0,13)` |
 * | `markdown-it`（阅读态） | 到**第一个 `-->`** 就结束 | `'<!-- a -->$x$'` ⇒ 公式 `x` |
 *
 * 于是 `<!-- a -->$x$` 在阅读态是一颗行内公式、在编辑态是**源码**（公式被算进禁区），
 * 而且 `comment` 那条装饰（`mark` 形态，只染色不替换）会把 `$x$` 也染上批注色 ——
 * 用户看到的是"整行都是批注"。这就是本模块收掉的那一格。
 *
 * ## 为什么按 `-->` 算，而不是按行尾
 *
 * 注释的语义边界就是 `-->`：它后面那些字符是**正文**，`markdown-it` 会把它们当正文
 * 解析（`'<!-- a -->$x$'` 的 token 流里 `$x$` 真的是一颗公式）。按行尾算等于把
 * "注释之后的正文"当成注释 —— 少认一颗公式，还多染一段底色。
 *
 * ## ⚠️ 没有闭合串的时候：**它根本不是注释**
 *
 * `'<!-- 未闭合 $x$'` 在阅读态**画公式**（实测 `["x"]`）—— `markdown-it` 的
 * `html_inline` 要求有闭合，没闭合就退化成字面文字。所以这一支交回**空数组**：
 * 两个消费者都要**什么都不做**（不染色、不挡公式）。若把它当成"注释吃到行尾"，
 * 编辑态又会比阅读态少认一颗公式。
 *
 * ## 与 `md-render` 的 `commentSpans` 是**同一套规则**，而且是刻意的第二份
 *
 * 依赖方向是 `apps → md-render` 与 `apps → md-editor`，两个包互不依赖
 * （与 `MathRange` / `LineContentResolver` 同一处境），所以这里**不能 import**。
 * 两份实现靠一条**跨包对账**钉住：`apps/desktop/src/editor/comment-agreement.test.ts`
 * 拿真 `renderDocument` 与真 `planDecorations` 跑同一批语料，逐条比"画出来的公式"。
 *
 * ## 一个节点里可能有**多条**注释
 *
 * `'<!-- a --> <!-- b -->'` 整行在 Lezer 里是**一个** `CommentBlock`，里面两条注释。
 * 所以本模块交回的是**数组**，调用方按条产装饰 / 按条进禁区 —— 只取第一条的话
 * 第二条会掉色（染色回归），而它原来是有色的。
 *
 * ⚠️ 反过来，**被 markdown 语法切开的注释不需要特殊处理**：实测
 * `'<!-- *强调* -->'` / `'<!-- [链接](x.md) -->'` / `` '<!-- `代码` -->' `` 里
 * 强调、链接、行内代码**都没有**变成独立的子节点，整条注释待在一个 `Comment` /
 * `CommentBlock` 里。`md-render` 的 `comment.ts` 需要跨节点状态机，是因为它走的是
 * **token 流**；这里走的是语法树，一个节点就是一段连续源码。
 */

import type { SourceRange, SyntaxNode } from './syntax.ts';

/** 注释的开合串。与 `md-render` 的 `comment.ts` 同一对字面值（两处都是契约，不是巧合）。 */
export const COMMENT_OPEN = '<!--';
export const COMMENT_CLOSE = '-->';

/**
 * 语法树里"是注释"的那两个节点名。
 *
 * `@lezer/markdown` 按位置分两种形态：整行只有一条注释是 `CommentBlock`，
 * 夹在正文里是 `Comment`。**它们的右边界口径不一样**（`Comment` 恰好止于 `-->`，
 * `CommentBlock` 吃到行尾），所以两个都要过一遍本模块的判据 —— 对 `Comment`
 * 是幂等的，留着是为了不依赖"上游碰巧对我有利"。
 */
export const COMMENT_NODES: ReadonlySet<string> = new Set(['Comment', 'CommentBlock']);

/**
 * 扫出 `[from, to)` 里所有**闭合**的注释区间（半开，`to` 指向 `-->` 之后）。
 *
 * 循环与 `md-render` 的 `commentSpans` 逐句同形，包括那条容易漏的：
 * **遇到未闭合的 `<!--` 就整个停下**（不是"跳过它继续找下一个"）——
 * HTML 的注释也是这么算的，`<!--` 之后的一切都不是注释。
 *
 * @param to 通常是节点的右边界。跨过它的 `-->` **不算**（那是别的节点的事）。
 */
export function commentSpansIn(source: string, from: number, to: number): SourceRange[] {
  const spans: SourceRange[] = [];
  let cursor = from;
  for (;;) {
    const open = source.indexOf(COMMENT_OPEN, cursor);
    if (open < 0 || open >= to) {
      break;
    }
    const close = source.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
    if (close < 0 || close + COMMENT_CLOSE.length > to) {
      break; // 未闭合（或闭合落在节点之外）⇒ 它和它后面的一切都不是注释
    }
    spans.push({ from: open, to: close + COMMENT_CLOSE.length });
    cursor = close + COMMENT_CLOSE.length;
  }
  return spans;
}

/** 一个注释节点里**真正**的注释区间（可能 0 条、也可能多条）。 */
export function commentRanges(source: string, node: SyntaxNode): SourceRange[] {
  return commentSpansIn(source, node.from, node.to);
}
