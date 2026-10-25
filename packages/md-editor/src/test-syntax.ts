/**
 * 测试专用：拿**真的** `@lezer/markdown` 解析一份夹具，转成中性形状。
 *
 * ⚠️ 本文件**不是测试**（`pnpm test` 的 glob 是 `src/*.test.ts`），
 * 它是给测试用的夹具工厂。放在 `src/` 里是因为它要跟被测代码同一个
 * `tsconfig` 与 `node_modules` 解析根。
 *
 * ## 为什么夹具必须用真语法树
 *
 * `kinds.ts` 的节点名表（`ATXHeading1` / `TaskMarker` / `TableDelimiter` …）
 * 是**从上游读出来的值**。用假树测它等于自问自答：假树的节点名是我们自己写的，
 * 表里写错时假树也跟着错，于是永远绿。
 *
 * 所以这里真解析。`kinds.test.ts` 里那条"表里的每个键都真的出现过"是本项目
 * 对"从上游读来的规则"的**唯一**校验手段（工作约定 14）。
 *
 * ## 夹具为什么要覆盖这么多构造
 *
 * 因为**表里的键是靠它被证伪的**。少写一种构造，那个键就永远不会被校验到 ——
 * 而上游改名的症状是"那一种构造静默不装饰"（照旧显示源码），不报错。
 * `NODE_NAME_FIXTURE` 因此按"表里的键"逐类铺开，而不是按"顺手写一段 Markdown"。
 */

import { GFM, parser } from '@lezer/markdown';

import { fromLezerTree, type TreeLikeNode } from './adapt.ts';
import { type SyntaxNode } from './syntax.ts';

/**
 * 覆盖 `DECORATION_KINDS` 里**每一个键**的夹具。
 *
 * 六档 ATX 标题、两档 setext 标题、缩进代码块、围栏代码块（带信息串）、
 * 引用、无序/有序/任务列表、表格（含分隔行）、分隔线、HTML 块、
 * 强调/加粗/删除线/行内代码/链接/图片、批注（`Comment` 与 `CommentBlock` 两种形态）
 * —— 逐条对应表里的一个键。
 */
export const NODE_NAME_FIXTURE = [
  '# h1',
  '## h2',
  '### h3',
  '#### h4',
  '##### h5',
  '###### h6',
  'setext one',
  '==========',
  'setext two',
  '----------',
  '',
  '> quoted',
  '',
  '- bullet',
  '- [ ] todo',
  '- [x] done',
  '',
  '1. ordered',
  '',
  '```js',
  'const a = 1;',
  '```',
  '',
  '    indented code',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '***',
  '',
  '<div>block</div>',
  '',
  'plain *em* **strong** ~~strike~~ `code` [link](http://x) ![img](y.png)',
  '',
  '带标题的链接 [titled](http://y "T") 与转义 \\* 与实体 &amp;',
  '',
  // 自动链接：`Autolink` 是 `DECORATION_KINDS` 里**唯一一个"目的地一定在源码里"**的
  // 链接外壳（尖括号里写的就是它）。少这一行，表里那一项就永远不会被校验到。
  '自动链接 <https://example.com> 与邮箱 <a@b.co>',
  '',
  // 引用式链接的三种形态 + 它们要查的那张定义表。**两样都得写**：
  // * 少了引用那几行，`LinkLabel` 这个键永远不会被校验到（它是 2026-10-25 补的）；
  // * 少了定义行，`LinkReference` 与"标签查得到"这条路一次都不会被走到 ——
  //   于是"有定义的引用式链接照旧被装饰"这件事在夹具层面就是假绿。
  '引用式 [文字][ref]、折叠式 [ref][]、快捷式 [ref]',
  '',
  '[ref]: https://example.com/r',
  '',
  // 批注（HTML 注释）的**两种**形态 —— 实测它们在上游是两个不同的节点：
  // 夹在正文里是 `Comment`，整行只有一条注释是 `CommentBlock`。
  // 少写一种，`DECORATION_KINDS` 里对应那一行就永远不会被校验到。
  '正文<!-- 批注 -->后续',
  '',
  '<!-- 整行批注 -->',
  '',
].join('\n');

/** 解析结果：源码 + 中性语法树。 */
export interface ParsedFixture {
  readonly source: string;
  readonly root: SyntaxNode;
}

/** 用真语法树解析一段 Markdown。 */
export function parseMarkdown(source: string): ParsedFixture {
  const tree = parser.configure(GFM).parse(source);
  return { source, root: fromLezerTree(tree.topNode as unknown as TreeLikeNode) };
}

/** 解析默认夹具。 */
export function parseFixture(): ParsedFixture {
  return parseMarkdown(NODE_NAME_FIXTURE);
}

/**
 * 收集树里出现过的**全部**节点名（含重名次数）。
 *
 * 返回 `Map` 而不是 `Set`：调用方有时要看"出现几次"
 * （比如"`CodeMark` 至少出现两次，否则围栏只有一半"）。
 */
export function collectNodeNames(root: SyntaxNode): Map<string, number> {
  const names = new Map<string, number>();
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) {
      continue;
    }
    names.set(node.name, (names.get(node.name) ?? 0) + 1);
    for (const child of node.children) {
      stack.push(child);
    }
  }
  return names;
}

/**
 * 找第一个指定名字的节点。找不到返回 `null`。
 *
 * ⚠️ 刻意**不**返回 `undefined`：`undefined` 在 `noUncheckedIndexedAccess`
 * 之下太容易与"数组越界"混淆，而这里的"没有这个节点"是一个**有意义的断言对象**
 * （用例会写 `assert.notEqual(found, null)`）。
 */
export function findNode(root: SyntaxNode, name: string): SyntaxNode | null {
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift();
    if (node === undefined) {
      continue;
    }
    if (node.name === name) {
      return node;
    }
    stack.push(...node.children);
  }
  return null;
}

/** 找全部指定名字的节点，按出现顺序。 */
export function findAllNodes(root: SyntaxNode, name: string): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift();
    if (node === undefined) {
      continue;
    }
    if (node.name === name) {
      found.push(node);
    }
    stack.push(...node.children);
  }
  return found;
}
