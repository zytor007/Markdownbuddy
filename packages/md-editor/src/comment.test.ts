/**
 * `comment.ts` 的用例：**注释到哪儿为止**。
 *
 * 三节，各钉一件事：
 *
 * 1. **闭合串的扫描**（纯字符串，写死偏移）—— 含"未闭合就整个停下"那条；
 * 2. **真语法树里的节点**（`CommentBlock` 吃到行尾这件事本身要能被看见）——
 *    这一节是"为什么需要 `commentRanges`"的证据，上游改了它就该红；
 * 3. **与 `md-render` 的 `commentSpans` 同规则**（跨包那条判据在
 *    `apps/desktop/src/editor/comment-agreement.test.ts`，这里只钉本包的形状）。
 *
 * ## 为什么偏移写死，而不是从节点区间推
 *
 * 与 `prefix.test.ts` 同一条口径：需要钉住的是**契约**（`-->` 之后就不是注释），
 * 而"节点区间是多少"是**实现**（Lezer 的版本脾气）。写死偏移 + 一条注释说明
 * 那个数字是怎么来的，上游一变就在最该红的地方红。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COMMENT_NODES, commentRanges, commentSpansIn } from './comment.ts';
import { findAllNodes, parseMarkdown } from './test-syntax.ts';

describe('commentSpansIn：闭合串扫到哪儿', () => {
  it('一条注释：`-->` 之后就不是注释了', () => {
    // `'<!-- a -->$x$'` 里 `<!-- a -->` 是 [0,10)，`$x$` 在 [10,13)。
    const source = '<!-- a -->$x$';
    assert.deepEqual(commentSpansIn(source, 0, source.length), [{ from: 0, to: 10 }]);
  });

  it('同一段里的两条：**都**交回（不是一个节点只算一条）', () => {
    // `'<!-- a --> <!-- b -->'`：第一条 [0,10)，空一格，第二条 [11,21)。
    const source = '<!-- a --> <!-- b -->';
    assert.deepEqual(commentSpansIn(source, 0, source.length), [
      { from: 0, to: 10 },
      { from: 11, to: 21 },
    ]);
  });

  it('紧挨着的两条：各自成段（合并是计划器第 ④ 步的事，不是这里的）', () => {
    const source = '<!-- a --><!-- b -->';
    assert.deepEqual(commentSpansIn(source, 0, source.length), [
      { from: 0, to: 10 },
      { from: 10, to: 20 },
    ]);
  });

  it('**不嵌套**：第一个 `-->` 就是结尾', () => {
    // `'<!-- a <!-- b -->'`：里面那个 `<!--` 不开新的一层（HTML 注释本来就不能嵌套）。
    // `-->` 落在 [14,17)，所以整条是 [0,17)，之后没有第二条。
    const source = '<!-- a <!-- b -->';
    assert.deepEqual(commentSpansIn(source, 0, source.length), [{ from: 0, to: 17 }]);
  });

  it('未闭合的 `<!--`：**一条都不交**（它和它后面的一切都不是注释）', () => {
    // `markdown-it` 的 `html_inline` 要求有闭合；没闭合就是字面文字。
    assert.deepEqual(commentSpansIn('<!-- 未闭合 $x$', 0, 12), []);
  });

  it('先闭合一条、再开一条未闭合：只交第一条', () => {
    // `'<!-- a --> <!-- b'` —— 第二条没有 `-->`，从它起**停下**（不是"跳过它继续找"）。
    const source = '<!-- a --> <!-- b';
    assert.deepEqual(commentSpansIn(source, 0, source.length), [{ from: 0, to: 10 }]);
  });

  it('窗口 `[from, to)` 之外的不算，闭合落在窗口外的也不算', () => {
    // 窗口只盖到 `'<!-- a -->'` 里的 `<!--`（to = 4）：闭合在窗口之外 ⇒ 一条都不交。
    assert.deepEqual(commentSpansIn('<!-- a -->', 0, 4), []);
    // 窗口从第二条注释起：第一条整个在窗口左边，不交。
    assert.deepEqual(commentSpansIn('<!-- a --> <!-- b -->', 11, 21), [{ from: 11, to: 21 }]);
  });

  it('整段没有 `<!--`：空数组（不是"整段都是注释"）', () => {
    assert.deepEqual(commentSpansIn('普通正文 $x$', 0, 9), []);
  });
});

describe('commentRanges：真语法树里的注释节点', () => {
  it('`CommentBlock` 吃到行尾，但注释只到 `-->`', () => {
    // 这一条同时是**本模块存在的理由**：Lezer 给的区间是 [0,13)（含 `$x$` 与换行），
    // 而真正属于注释的是 [0,10)。
    const source = '<!-- a -->$x$\n';
    const { root } = parseMarkdown(source);
    const [node] = findAllNodes(root, 'CommentBlock');
    assert.ok(node !== undefined, '夹具里没有 `CommentBlock`');
    assert.deepEqual({ from: node.from, to: node.to }, { from: 0, to: 13 });
    assert.deepEqual(commentRanges(source, node), [{ from: 0, to: 10 }]);
  });

  it('夹在正文里的 `Comment`：节点区间**恰好**是注释，收窄是幂等的', () => {
    // `'正文<!-- a -->后续'`：节点 [2,12)，`-->` 正好在 [9,12) ⇒ 交回同一段。
    const source = '正文<!-- a -->后续\n';
    const { root } = parseMarkdown(source);
    const [node] = findAllNodes(root, 'Comment');
    assert.ok(node !== undefined, '夹具里没有 `Comment`');
    assert.deepEqual(commentRanges(source, node), [{ from: node.from, to: node.to }]);
  });

  it('未闭合的 `CommentBlock`：交回空数组（阅读态不把它当注释）', () => {
    const source = '<!-- 未闭合 $x$\n';
    const { root } = parseMarkdown(source);
    const [node] = findAllNodes(root, 'CommentBlock');
    assert.ok(node !== undefined, '夹具里没有 `CommentBlock`');
    assert.deepEqual(commentRanges(source, node), []);
  });

  it('节点名清单只有两个，且**都在真语法树里出现过**', () => {
    // 清单少一个的症状是"那一种形态永远不染色"（不报错）。
    assert.deepEqual([...COMMENT_NODES].sort(), ['Comment', 'CommentBlock']);
    const { root } = parseMarkdown('正文<!-- a -->后续\n\n<!-- b -->\n');
    for (const name of COMMENT_NODES) {
      assert.ok(findAllNodes(root, name).length > 0, `夹具里没有 ${name}`);
    }
  });
});
