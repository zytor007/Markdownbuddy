/**
 * 引用式链接的**定义表** —— 编辑内核里唯一一处"跨节点"的判据。
 *
 * ## 为什么编辑内核需要一张"别处的表"
 *
 * `[abc]` / `[abc][ref]` 在语法树里是 `Link`，但它们的目的地**不在自己这段源码里**
 * —— 它在同一篇文档**别处**的一行 `[ref]: https://…` 上。`hasLinkDestination`
 * 只回答得了"目的地是不是就在这段源码里"（子树里有没有 `URL`），回答不了
 * "这篇里有没有那条定义"。
 *
 * 2026-10-25 那一批据此取保守方向：查不到目的地就**不装饰**，照原样显示源码。
 * 代价写在 `docs/07` §5 第 5 条：有定义的快捷引用 `[abc]` 也退回源码，而阅读态
 * 显示的是 `abc`。本文件就是来把那个代价收掉的 —— 定义表在**同一棵语法树**里
 * 就能拿到（`LinkReference` 节点），不必再解析一遍。
 *
 * ## 判据的来源是 markdown-it，不是"看起来像"
 *
 * "`[abc]` 算不算链接"在阅读态由 markdown-it 决定，而它的规则是：
 * **归一化后的标签**在 `env.references` 里查得到才算。所以本文件的三个函数
 * 逐个对齐它的实现，而不是自己发明一套：
 *
 * | 这里 | markdown-it | 对齐的是什么 |
 * |---|---|---|
 * | `normalizeReferenceLabel` | `normalizeReference` | `trim` → 空白折叠成一个空格 → `toLowerCase().toUpperCase()` |
 * | `isFootnoteDefinitionLabel` | `footnote_def` 块规则 | `[^x]:` 由**脚注**规则先认领，于是它不是链接定义 |
 * | `referenceLabelOf` | `link` 行内规则的标签取法 | 显式标签取 `[ref]` 的**内容**；快捷 / 折叠式取方括号之间的原文 |
 *
 * ⚠️ **`toLowerCase().toUpperCase()` 那一对不是笔误**：它是 CommonMark 规范里
 * "Unicode 大小写折叠"的近似写法，而且**两边都过同一个函数**，所以匹配口径天然一致。
 * 只写 `toLowerCase()` 会在土耳其语 `İ` 这类字符上与 markdown-it 分叉 ——
 * 症状是"阅读态是链接、编辑态是源码"，不报错。跨包对账用例
 * （`apps/desktop/src/editor/reference-agreement.test.ts`）专门盯这件事。
 *
 * ## ⚠️ 为什么脚注标签要单独排除
 *
 * `[^1]: 脚注内容` 在 Lezer 里**也是** `LinkReference`（实测 `[0,10)`，`URL` 子节点
 * 是 `脚注内容`）。把它的标签收进定义表，`[^1]` 就会重新被当成链接 ——
 * 方括号被 `hide-mark` 吞掉、屏幕上剩一个蓝色的 `^1`，也就是 2026-10-25 修掉的
 * 那个**内容丢失**原样复发。
 *
 * 排除它不是"打个补丁"，而是**照着 markdown-it 的规则来**：脚注块规则注册在
 * `reference` **之前**（见 `md-render` 的 `footnote.ts`），所以 `[^x]:` 永远轮不到
 * 链接定义那条规则。判据也照抄它的：标签以 `^` 开头、非空、且**不含空格 / 制表符**。
 * `[^a b]: x` 那种带空格的标签脚注规则会**拒收**，于是它落回链接定义 ——
 * 本文件也必须认它，否则又是一处静默分叉。
 *
 * ## 成本：一次全树走 + 每个 `root` 只走一次
 *
 * 定义可能在**视口外**，所以这张表不能按视口剪枝 —— 它必须是全树的。
 * 于是两点约束：
 *
 * 1. **懒**：`plan.ts` 只在真的撞上"没有目的地的 `Link`"时才建表。一篇
 *    没有引用式链接的文档，这一遍走一次都不发生。
 * 2. **按 `root` 缓存**：`WeakMap` 的键是语法树本身。Lezer 的树不可变、
 *    每次解析换一棵新树，所以键天然跟着文档版本走，不需要手动失效，
 *    也不会把旧树钉在内存里。
 *
 * ⚠️ **同一个 `root` 必须配同一份 `source`**：标签文本是从源码里切出来的
 * （`LinkLabel` 的区间不带方括号，得按源码取内容）。计划器本来就是把
 * `parseMarkdown` 的产物原样传进来，这条成立；但别在别处拿旧树配新源码。
 */

import { type SyntaxNode, walkSyntax } from './syntax.ts';

/**
 * 标签归一化。**与 markdown-it 的 `normalizeReference` 逐字同源**（理由见文件头）。
 *
 * 空白用的是 JS 的 `\s`，与上游同一个正则 —— 换一种写法（比如只折叠 ASCII 空格）
 * 会让 `[a\u3000b]` 这种全角空格的标签在两侧分叉。
 */
export function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
}

/** 去掉 `[` `]` 外壳。`[ref]` → `ref`，`[]` → 空串。 */
function stripBrackets(text: string): string {
  return text.length >= 2 && text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
}

/**
 * 这个标签会不会被**脚注**规则认领（`[^x]:`）。
 *
 * 判据抄的是 `md-render` 的 `footnoteDef`：以 `^` 开头、非空、不含空格 / 制表符。
 * ⚠️ 制表符也算 —— 上游只挡空格是它的事，这里跟的是**本仓**那条规则
 * （它连制表符一起挡，理由见 `footnote.ts` 的"有意偏离 3"）。
 */
function isFootnoteDefinitionLabel(label: string): boolean {
  return label.startsWith('^') && label.length > 1 && !label.includes(' ') && !label.includes('\t');
}

/** `root` → 定义表。见文件头"成本"那一节。 */
const definitionCache = new WeakMap<SyntaxNode, ReadonlySet<string>>();

/**
 * 收集**有定义**的引用标签（归一化后）。
 *
 * 只认 `LinkReference` 节点 —— 也就是 `[ref]: url` / `[ref]: <url> "title"` 这种。
 * 围栏 / 缩进代码块里的 `[ref]: url` 不是这个节点（它是代码文本），所以不会被收进来，
 * 与 markdown-it 一致。
 *
 * 重复定义不去重（`Set` 天然去重）、也不区分先后 —— 查表只问"有没有"。
 * markdown-it 那边"第一份赢"影响的是**目的地**，而编辑态不读目的地。
 */
export function definitionLabels(root: SyntaxNode, source: string): ReadonlySet<string> {
  const cached = definitionCache.get(root);
  if (cached !== undefined) {
    return cached;
  }

  const labels = new Set<string>();
  walkSyntax(root, (node) => {
    if (node.name !== 'LinkReference') {
      return undefined;
    }
    const label = node.children.find((child) => child.name === 'LinkLabel');
    if (label !== undefined) {
      const text = stripBrackets(source.slice(label.from, label.to));
      if (text.length > 0 && !isFootnoteDefinitionLabel(text)) {
        labels.add(normalizeReferenceLabel(text));
      }
    }
    // 定义行的子节点里不可能有第二个定义，不必往下走。
    return false;
  });

  definitionCache.set(root, labels);
  return labels;
}

/**
 * 一个 `Link` 外壳**用来查表的标签**。查不出来（形状不认识）返回 `null`。
 *
 * 三种形态，实测过的（`[文字]` 是标签，方括号里是源码）：
 *
 * | 源码 | 子节点 | 查表用的标签 |
 * |---|---|---|
 * | `[abc][ref]` | `LinkMark` ×2 + `LinkLabel` `[ref]` | `ref`（`LinkLabel` 的**内容**） |
 * | `[abc][]` | `LinkMark` ×2 + `LinkLabel` `[]` | `abc`（折叠式：内容为空，退回正文） |
 * | `[abc]` | `LinkMark` ×2 | `abc`（快捷式：两个 `LinkMark` 之间的原文） |
 *
 * ⚠️ `LinkLabel` 的区间**带着方括号**（实测 `[5,10)` 是 `[ref]`），所以取内容
 * 必须剥壳；而快捷式**没有** `LinkLabel` 节点 —— 拿它当唯一来源的话，
 * `[abc]` 会一律查不到，于是本文件等于没写。
 *
 * 只看**直接子节点**：`[a [b](u)]` 这种嵌套里，外层的方括号是字面文字，
 * 把内层的 `LinkMark` 也算进来的话标签会取错。
 */
export function referenceLabelOf(node: SyntaxNode, source: string): string | null {
  let explicit: string | null = null;
  const marks: SyntaxNode[] = [];

  for (const child of node.children) {
    if (child.name === 'LinkLabel' && explicit === null) {
      const text = stripBrackets(source.slice(child.from, child.to));
      if (text.length > 0) {
        explicit = text;
      }
    } else if (child.name === 'LinkMark') {
      marks.push(child);
    }
  }

  if (explicit !== null) {
    return normalizeReferenceLabel(explicit);
  }

  const open = marks[0];
  const close = marks[1];
  if (open === undefined || close === undefined || open.to > close.from) {
    return null;
  }
  const text = source.slice(open.to, close.from);
  return text.length === 0 ? null : normalizeReferenceLabel(text);
}

/**
 * 这个 `Link` 的标签在不在定义表里 —— 也就是"阅读态会不会把它画成链接"。
 *
 * 调用方是 `plan.ts` 的候选收集：`hasLinkDestination` 为假时再看这一条，
 * 两条都不成立才整棵剪掉。
 */
export function isDefinedReference(
  node: SyntaxNode,
  source: string,
  labels: ReadonlySet<string>,
): boolean {
  const label = referenceLabelOf(node, source);
  return label !== null && labels.has(label);
}
