/**
 * 提示框（GitHub alert / Obsidian callout）：`> [!NOTE]` + 正文 → 给引用块打类型。
 *
 * ## 语法来源与判据来源（两个不同的东西，别混）
 *
 * **语法**（写什么）来自产品方案 §4.5：`> [!NOTE]` / `[!TIP]` / `[!WARNING]` /
 * `[!IMPORTANT]` / `[!CAUTION]` 五种 —— 这是 GitHub 文档化的 alert 语法。
 *
 * **行为**（怎么判、怎么改）**没有规范可依**：GFM 0.29 规范里根本没有 alert，
 * 两份语料里唯一含 `[!` 的两条是 `[![moon](moon.jpg)](/uri)`（链接套图片），
 * 一条都触发不到这里。所以判据只能来自**参考实现实测** ——
 * GitHub 官方 `POST /markdown`（`mode: gfm`，无需鉴权）。下面每条规则后面
 * 都挂着探针编号，`callout.test.ts` 里逐条钉住。
 *
 * ## 实测得出的规则（30 个探针，全部能被下面这套解释）
 *
 * 1. **标记必须独占一行**，且那一行是引用块的**第一行**。这条有四个方向：
 *
 *    a. `> [!NOTE] 正文就在同一行`（D）不是 —— 标记那一行还有别的字；
 *    b. `> [!NOTE]` 出现在第二行（AG）也不是 —— 判定只看第一个段落；
 *    c. **同一行的行内构造也一样**（U1–U3）：`> [!NOTE]**加粗**`、
 *       `> [!NOTE]\`代码\``、`> [!NOTE][x](y)` 都不是提示框。
 *       ⚠️ 这一格**最阴**：上面三种源文本在树里长得都是
 *       `[text("[!NOTE]"), <行内元素>, ...]` —— 标记是一个**独立**的文本节点，
 *       而 D 那种"同一行还有字"的形态里，标记与后面的字**在同一个**文本节点里
 *       （`"[!NOTE] body"`）。所以"拿第一个文本节点去匹配整行"这个写法能过 D
 *       却会栽在 U1–U3：它既把这一行误判成提示框，又会**把用户字面的
 *       `[!NOTE]` 从视图里删掉**（实测 GitHub 是原样保留的）。判据因此必须是
 *       **行级**的：从标记到行尾之间不许有看得见的东西，而不是"某个文本节点
 *       的内容等于标记"。
 *
 * 2. **大小写不敏感**（A/B/C）：`[!note]` / `[!Tip]` 都认，类型名归一化成小写。
 * 3. **括号里的名字必须在五种之内**：`[!FOO]`（H）与 `[! NOTE]`（U）、
 *    `[!NOTE!]`（V）都不是。
 * 4. **标记行之后必须有内容**（E / O / AE 都不是；N / P / Q / AB / AC / AA 都是）。
 *    换句话说 `> [!NOTE]` 一个人待在引用块里**不是**提示框 —— 这条最反直觉，
 *    但实测三次都是这个结果（无正文、无后续块、后面只有空行）。
 * 5. **只认顶层引用块**：嵌套引用 `> > [!NOTE]`（I）与列表里的 `- > [!NOTE]`（J）
 *    都**不**认。这是 GitHub 的实现口径（多半是它那层块级后处理只跑在顶层）。
 *    ⚠️ Obsidian 支持嵌套 callout，所以这是**一处有意的产品间差异**：跟 GitHub，
 *    不跟 Obsidian —— 因为方案里把语法来源定在 GitHub 那套。写在这里，免得将来
 *    有人拿 Obsidian 对照之后"顺手修一下"。
 * 6. 只在**第一个段落**上判定：`> 前言\n> [!NOTE]\n> 正文`（AF/AG）不是提示框。
 * 7. `> [!NOTE]\n> ---`（AD）不是 —— `---` 会把第一行变成 setext 标题，
 *    第一行压根不再是段落。这一条不用专门写代码，判定自然不命中（且要有测试证明
 *    "自然不命中"真的成立）。
 *
 * ## 改写：删掉标记行，其余一个字节不动
 *
 * 命中后做三件事：删掉标记文本节点、删掉紧跟其后的**行尾节点**（软换行是 `text('\n')`、
 * 硬换行是 `<br />` —— AA 探针证明硬换行也被吃掉）、给引用块加 `data-callout="类型"`。
 * 段落若因此变空就**整段移除**（N/P/Q 的形态：标记行是独立段落），
 * 否则会留下一个空的 `<p></p>`。
 *
 * 标记行上的**行尾空白**是 markdown-it 先吃掉的，所以 `> [!NOTE]   `（F，实测是提示框）
 * 与 `> [!NOTE]`（E，实测不是）在我们的树里**长得完全一样** —— 这一处无法区分，
 * 跟任务列表那个 `- [ ] ` 的偏离同源，只能按"没有内容就不是提示框"这条走。
 *
 * ## 两处偏离（We 跟 GitHub 的**语义**，不跟它的**形态**）
 *
 * 1. GitHub 输出 `<div class="markdown-alert markdown-alert-note">` + 一个标题段落
 *    （带 octicon 图标）。我们**保留 `<blockquote>`**、只加 `data-callout="note"`：
 *    源里本来就是引用块，换成 `div` 会让"引用块"这个构造在树里消失（封 HTML 时
 *    也少一层可用的语义）；标题文字与图标是**视觉层**的事，由 CSS 按属性选择器去画
 *    （方案 §4.5 要的是"彩色左边线 + 极淡底色 + 图标"，不是 GitHub 那套标题行）。
 * 2. 我们**不加** `class`：`data-callout` 是纯数据属性，序列化后两种落地路径
 *    （`html.ts` 字符串 / `mount.ts` DOM）都能按同一个选择器命中。
 */

import { type ElementNode, isElement, type RenderNode } from './node.ts';

/** 五种提示框类型。名字与 GitHub 的 `markdown-alert-<类型>` 一致。 */
export type CalloutType = 'note' | 'tip' | 'important' | 'warning' | 'caution';

/**
 * 全部类型，**顺序即文档顺序**（`caution` 最重）。
 *
 * 导出它是为了让视觉层与测试都有**唯一一份**名单可引 —— 名单写两遍的后果是
 * 加第六种时只改了一半，而"另一半没改"不会有任何报错。
 */
export const CALLOUT_TYPES: readonly CalloutType[] = ['note', 'tip', 'important', 'warning', 'caution'];

/** 给引用块打的属性名。视觉层按 `blockquote[data-callout="..."]` 选择。 */
export const CALLOUT_ATTR = 'data-callout';

const CALLOUT_TYPE_SET: ReadonlySet<string> = new Set(CALLOUT_TYPES);

/**
 * 标记行的匹配式。
 *
 * 用 `[A-Za-z]+` 而不是写死五种名字的二选一：两者都能过测试，但写死名字的话
 * **大小写不敏感**这条性质就绑在正则的 `i` 标记上了 —— 有人去掉 `i` 会变成
 * 只认大写。这里让正则只负责"形状"，名字是否合法交给集合判定，
 * 两条规则各自独立、各自有测试。
 *
 * `^...$` 两端都锚定：这一行**只有**标记，多一个字符都不算（D 的判据）。
 */
const LINE_PATTERN = /^\[!([A-Za-z]+)\]$/;

/**
 * 一个文本节点的内容是不是**整行**的提示框标记。
 *
 * @returns 归一化成小写的类型名；不是标记时 `null`。
 */
export function matchCalloutLine(value: string): CalloutType | null {
  const matched = LINE_PATTERN.exec(value);
  if (matched === null) {
    return null;
  }

  const name = (matched[1] ?? '').toLowerCase();
  return CALLOUT_TYPE_SET.has(name) ? (name as CalloutType) : null;
}

/**
 * 是不是"行尾节点" —— 删标记行时要连带删掉的那个节点。
 *
 * 软换行在树里是 `text('\n')`，硬换行是 `<br />`；两者都算（AA 探针）。
 */
function isLineEnd(node: RenderNode): boolean {
  return node.kind === 'text' ? node.text === '\n' : node.tag === 'br';
}

/**
 * 从 `from` 起第一个**看得见**的节点的下标，跳过空文本节点。
 *
 * markdown-it 的行内序列里会夹着内容为 `''` 的文本节点（实测
 * `[!NOTE]**bold**` 的兄弟节点里就有一个），它们不占位置。判"标记到行尾之间
 * 有没有别的东西"时把它们算成内容，会把某些正常写法误杀。
 */
function firstVisibleIndex(children: readonly RenderNode[], from: number): number {
  let index = from;

  while (index < children.length) {
    const node = children[index];
    if (node === undefined || node.kind !== 'text' || node.text !== '') {
      break;
    }
    index += 1;
  }

  return index;
}

/**
 * 把一个顶层引用块改成提示框。不是提示框就**原样返回同一个对象**。
 *
 * 原样返回同一对象是有意的（与 `tasklist.ts` 同一套约定）：调用方用它判断
 * "这棵树要不要重建"，于是不含提示框的文档一个节点都不会被重建。
 */
function markBlockquote(node: ElementNode): ElementNode {
  const first = node.children[0];
  // 第一个子块必须是段落：`> [!NOTE]\n> ---`（AD）会变成 `<h2>`，这里就不命中。
  if (first === undefined || !isElement(first) || first.tag !== 'p') {
    return node;
  }

  const inner = first.children;
  // 标记必须是**段落里的第一个**节点（AF/AG：前面有 `前言` 就不算）。
  const head = inner[0];
  if (head === undefined || head.kind !== 'text') {
    return node;
  }

  const type = matchCalloutLine(head.text);
  if (type === null) {
    return node;
  }

  // 标记到**行尾**之间不许有看得见的东西（D / U1–U3）。这一条不能省成
  // "第一个文本节点等于标记" —— `> [!NOTE]**bold**` 的树里标记是独立文本节点，
  // 省了就既误判、又删掉用户字面的 `[!NOTE]`。详见文件头规则 1c。
  const after = firstVisibleIndex(inner, 1);
  const terminator = inner[after];
  if (terminator !== undefined && !isLineEnd(terminator)) {
    return node;
  }

  // `+ 1` 跳过行尾节点自己；`terminator === undefined` 时 `after` 已越界，
  // 切片同样是空数组（标记就是这一段的最后内容）。
  const body = inner.slice(after + 1);
  const rest = node.children.slice(1);

  // 标记行之后没有任何内容 → 不是提示框（E / O / AE）。
  if (body.length === 0 && rest.length === 0) {
    return node;
  }

  // 标记行自成一个段落（N / P / Q / AB / AC）→ 整段去掉，别留空 `<p></p>`。
  const children: readonly RenderNode[] =
    body.length === 0 ? rest : [{ ...first, children: body }, ...rest];

  return {
    kind: 'element',
    tag: node.tag,
    attrs: { ...node.attrs, [CALLOUT_ATTR]: type },
    children,
  };
}

/**
 * 把文档顶层的引用块转成提示框。
 *
 * **只看传入数组的直接子节点，不递归** —— 这是实测的规则 5（嵌套引用不认）。
 * 所以调用方必须把**文档顶层**的节点数组传进来（`renderDocument` 就是这么用的）；
 * 传一个子树的数组，那个子树的顶层引用块会被当成文档顶层。
 *
 * 纯函数：不改输入；没有提示框时返回的树与原数组**共享全部节点**。
 */
export function applyCallouts(nodes: readonly RenderNode[]): readonly RenderNode[] {
  let changed = false;
  const out: RenderNode[] = [];

  for (const node of nodes) {
    const next = isElement(node) && node.tag === 'blockquote' ? markBlockquote(node) : node;
    if (next !== node) {
      changed = true;
    }
    out.push(next);
  }

  return changed ? out : nodes;
}
