/**
 * `prefix.ts` 的用例：**这一行的内容从哪开始**。
 *
 * 这个模块只有两个消费者 —— `plan.ts`（把它传给注入的块级扫描器）与
 * 跨包对账（`apps/desktop/src/editor/block-math-agreement.test.ts`）——
 * 所以这里只钉**它自己的三个事实**，不重复对账那一层的活：
 *
 * 1. 前缀被剥掉之后的内容起点（引用 / 列表 / 嵌套 / 制表符）；
 * 2. **懒惰续行**交回 `null`（这是"编辑态多画一颗公式"的唯一防线）；
 * 3. 剪枝之后仍然答得对（视口外的行 / `visit` 说停就停）。
 *
 * ## 为什么期望值是**写死的数字**，而不是"拿语法树里的 `Paragraph.from` 比"
 *
 * 因为"内容起点 = `Paragraph.from`"是**实现**，不是**契约**。写成
 * `assert.equal(resolve(...), paragraph.from)` 的话，实现换成"剥标记"而契约不变时
 * 用例会假红；反过来实现错了、`Paragraph` 恰好也在那个位置时它会假绿。
 * 写死数字，同时用一条注释说明那个数字是从哪来的。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { collectBlockLayout } from './prefix.ts';
import { parseMarkdown } from './test-syntax.ts';
import type { SourceRange } from './syntax.ts';

/** 全文视口。 */
function whole(source: string): SourceRange[] {
  return [{ from: 0, to: source.length }];
}

/** 造一个解析器（全文视口）。 */
function resolverFor(source: string, visibleRanges?: readonly SourceRange[]) {
  const { root } = parseMarkdown(source);
  return collectBlockLayout(root, source, visibleRanges ?? whole(source));
}

/** `source` 里第 `line`（0 起）行的区间。 */
function lineAt(source: string, line: number): SourceRange {
  const lines = source.split('\n');
  let from = 0;
  for (let index = 0; index < line; index += 1) {
    from += (lines[index] ?? '').length + 1;
  }
  return { from, to: from + (lines[line] ?? '').length };
}

/** 对某一行的答案，顺便把"那一行是什么"写进失败信息里。 */
function resolveLine(source: string, line: number): number | null {
  const bounds = lineAt(source, line);
  return resolverFor(source)(bounds.from, bounds.to);
}

describe('① 前缀被剥掉之后的内容起点', () => {
  it('顶层普通行：行首（一个字都不跳）', () => {
    const source = '$$x$$\n';
    assert.equal(resolveLine(source, 0), 0);
  });

  it('引用：`> ` 之后（`Paragraph.from` 是 2）', () => {
    const source = '> $$x$$\n';
    assert.equal(resolveLine(source, 0), 2);
  });

  it('嵌套引用：两层标记之后是 4', () => {
    const source = '> > $$x$$\n';
    assert.equal(resolveLine(source, 0), 4);
  });

  it('列表：`- ` / `1. ` / `* ` / `+ ` 都剥掉', () => {
    assert.equal(resolveLine('- $$x$$\n', 0), 2);
    assert.equal(resolveLine('* $$x$$\n', 0), 2);
    assert.equal(resolveLine('+ $$x$$\n', 0), 2);
    assert.equal(resolveLine('1. $$x$$\n', 0), 3, '`1.` 是两个字符');
    assert.equal(resolveLine('10. $$x$$\n', 0), 4, '两位数');
    assert.equal(resolveLine('1) $$x$$\n', 0), 3, '右括号也是列表标记');
  });

  it('引用 + 列表混排：两种前缀都剥（顺序无关）', () => {
    assert.equal(resolveLine('> - $$x$$\n', 0), 4);
    assert.equal(resolveLine('- > $$x$$\n', 0), 4);
    assert.equal(resolveLine('> - > $$x$$\n', 0), 6);
  });

  it('⚠️ 制表符：由语法树答，不在这里算列数', () => {
    // `>\t$$x$$` 的 `Paragraph.from` 实测是 2（制表符从第 1 列展开到第 4 列，
    // 但段落起点是制表符**之后**那一位）。自己按列算的话这里会算成 4 或 8。
    assert.equal(resolveLine('>\t$$x$$\n', 0), 2);
  });

  it('续行没有块起点时：剥掉这一行自带的 `>` 与空白', () => {
    // `> a\n> $$x$$`：第二行没有**新的**块（段落在第一行就起了），
    // 于是退回"剥前缀"这条路 —— 剥完 `>` 与空格是 6。
    assert.equal(resolveLine('> a\n> $$x$$\n', 1), 6);
    assert.equal(resolveLine('> a\n>\t$$x$$\n', 1), 6, '制表符也跳掉（它占 1 个字符）');
  });

  it('只有 `>` 的那一行：交回行尾（内容为空 ⇒ 上层判成空行）', () => {
    // `> $$x\n>\n> y$$` 的第二行是 [6,7)，只有一个 `>` ⇒ 交回 7 = 空内容。
    const source = '> $$x\n>\n> y$$\n';
    assert.equal(resolveLine(source, 1), 7, '行区间是 [6,7)，交回 7 = 空内容');
  });

  it('⚠️ 列表项里缩进 ≥ 4 的续行：交回**行首**，让缩进判据保守地拒掉', () => {
    // `- a\n    $$x$$`：相对列表项是 2 列（阅读态认成公式），但装饰区间会被
    // 撑到**整行**，而那个 widget 是拿 `    $$x$$` 单独渲染的 —— 那是缩进代码块。
    // 所以这一族刻意不装饰（`docs/07` §5），交回行首让 `md-render` 按绝对列数拒。
    assert.equal(resolveLine('- a\n    $$x$$\n', 1), 4);
  });
});

describe('② 懒惰续行 ⇒ `null`（编辑态多画一颗公式的唯一防线）', () => {
  it('引用里的懒惰续行：没有 `>` 的续行不能起块', () => {
    assert.equal(resolveLine('> a\n$$x$$\n', 1), null);
  });

  it('⚠️ 内层懒惰：有 `>` 但层数不够，同样不能起块', () => {
    // `> > a\n> $$x$$`：第二行在**两层**引用里，却只有一个 `>`。
    // markdown-it 把这一行当成内层那个段落的懒惰续行（实测：字面文字）。
    // 只看"有没有 `>`"会误判成公式 —— 所以要**数**。
    assert.equal(resolveLine('> > a\n> $$x$$\n', 1), null);
  });

  it('引用里的列表项续行：`> - a` 之后没有 `>` 的行也不能起块', () => {
    assert.equal(resolveLine('> - a\n  $$x$$\n', 1), null);
  });

  it('对照：标记层数够了就是 `null` 之外的答案（否则上面三条恒真）', () => {
    assert.equal(resolveLine('> > a\n> > $$x$$\n', 1), 10);
    assert.equal(resolveLine('> a\n> $$x$$\n', 1), 6);
  });

  it('列表项**不是**引用：没有标记也不算懒惰续行', () => {
    // `- a\n  $$x$$` 的第二行没有标记，但它在列表项里 —— 列表项的续行是正常内容，
    // markdown-it 会在那一行跑块规则（实测：公式）。判据只对**引用**数标记。
    //
    // 交回的是**行首**（4）而不是 `$` 那一位（6）：没有 `>` 标记时空白留给
    // `md-render` 的缩进判据去跳（它要按绝对列数判"是不是缩进代码块"）。
    assert.equal(resolveLine('- a\n  $$x$$\n', 1), 4);
  });
});

describe('③ 剪枝之后仍然答得对', () => {
  it('⚠️ 视口落在公式中间：上面那几行（含开头的 `>`）照样答得出', () => {
    // 这条钉的是"标记靠源码数、不靠树收"那个决定。用树收 `QuoteMark` 的话，
    // 视口之上那些行会被剪掉 ⇒ 第一行被判成"懒惰续行" ⇒ **滚动时公式消失**。
    const source = '> $$x\n> y\n> z\n';
    const lastLine = lineAt(source, 2);
    const resolve = resolverFor(source, [{ from: lastLine.from, to: lastLine.to }]);
    const first = lineAt(source, 0);
    assert.equal(resolve(first.from, first.to), 2, '第一行在视口之外，但答案不变');
  });

  it('`visit` 说停就停：返回 `false` 的子树不再往下走', () => {
    const source = '- $$x$$\n';
    const { root } = parseMarkdown(source);
    const seen: string[] = [];
    const resolve = collectBlockLayout(root, source, whole(source), (node) => {
      seen.push(node.name);
      // 在 `ListItem` 上说停 ⇒ 里面的 `Paragraph` 一个都收不到 ⇒
      // 这一行没有块起点 ⇒ 退回"剥前缀"，而 `- ` 不是 `>` ⇒ 交回行首。
      if (node.name === 'ListItem') {
        return false;
      }
      return undefined;
    });
    assert.equal(resolve(0, 8), 0, '`visit` 的 `false` 没生效');
    assert.ok(
      !seen.includes('Paragraph'),
      `ListItem 的子树还是走下去了：${seen.join(',')}`,
    );
  });
});
