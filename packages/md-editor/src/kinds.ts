/**
 * 语法节点名 → 装饰种类。**两张具名表 + 一张作用域表**，纯数据。
 *
 * ## 为什么节点名是"字符串表"而不是联合类型
 *
 * 表里的键来自 `@lezer/markdown` 的语法定义（如 `ATXHeading1` / `Emphasis`）。
 * 它们是**上游的值**，不是本项目的类型 —— 写成联合类型等于把上游的命名
 * 复制一份到类型层，而那份副本**没法被实测校验**（`tsc` 只会说"这个名字不在
 * 联合里"，不会说"这个名字上游根本没有"）。
 *
 * 所以键是 `string`，而"这些名字上游真的存在"这件事由**一条用真语法树的用例**
 * 守（`kinds.test.ts` 的 `NodeKindTableTest`）—— 它拿 `@lezer/markdown` 真解析
 * 一份覆盖各构造的夹具，逐个断言表里的键**都出现过**。名字写错 ⇒ 当场红。
 * 这与项目里"从上游源码读出来的规则要用参考实现实测校验"是同一条纪律。
 *
 * ## 为什么作用域表是**必填的穷尽表**
 *
 * `DECORATION_SCOPES` 的类型是 `Record<DecorationKind, DecorationScope>`：
 * 新增一个 `DecorationKind` 而忘了给它定作用域，`tsc` 当场报错。
 *
 * 这条不能省 —— 作用域决定了**光标重叠时跳不跳过**（见 `plan.ts`），
 * 而"块级装饰被误判成行内"的症状是：光标点进标题里，标题整行**塌回普通段落**，
 * 也就是 §4.3 要消灭的那个"点格式化行时跳动"。它不报错，只是手感坏，
 * 而手感坏了没人会想到是这里。
 */

import { type SourceRange, type SyntaxNode, walkSyntax } from './syntax.ts';

/**
 * 装饰种类。**取值同时是"渲染成什么"的键**（应用层按它挑 widget）。
 *
 * 分两组：行内（只影响一行之内的字形）与块级（决定整行/整块的版式）。
 * 两组的差别是**结构性的**，不只是分类：见 `DECORATION_SCOPES`。
 *
 * ⚠️ **`task` 是行内**，尽管它在语义上属于"块"。这是**实测**定下来的，
 * 不是分类偏好：`@lezer/markdown` 里 `Task` 节点的区间是 `[92,105)`，
 * 而那一行的行首在 `90`（`- [ ] todo item` 的 `-`）—— 它的 `from` **在行中**。
 * 块级装饰要求区间覆盖整行（见 `DECORATION_SCOPES`），拿它当块级会当场违约。
 * 真正要渲染的也不是那个 `Task` 外壳，而是它里面的 `TaskMarker`（`[ ]` / `[x]`）——
 * 那是个三字符的行内替换，语义上本来就该是行内的。
 */
export type DecorationKind =
  // ── 行内 ──
  | 'strong'
  | 'emphasis'
  | 'strikethrough'
  | 'inline-code'
  | 'link'
  | 'image'
  | 'task'
  | 'math-inline'
  | 'hide-mark'
  /**
   * HTML 注释（`<!-- 批注 -->`）—— 也就是**行内批注**在源码里的形态。
   *
   * ## 为什么它是**行内**，尽管 `CommentBlock` 看起来像块
   *
   * `@lezer/markdown` 给两种形态：整行只有一条注释时是 `CommentBlock`
   * （实测 `'<!-- a -->'` ⇒ `CommentBlock [0,10)`），夹在正文里时是 `Comment`
   * （实测 `'正文 <!-- a --> 正文'` ⇒ `Comment [3,13)`）。两者都映到这一个种类。
   *
   * 作用域只能有一个，取 `inline`：**装饰形态是 `mark`（只挂一个类、一个字符都不替换）**，
   * 而块级那两档（`block-layout` / `block-replace`）都要求区间覆盖**整行** ——
   * `plan.ts` 会把块级的区间归一化到整行，于是"夹在正文里的那条注释"会让
   * **整行**染上批注色。那正是这条装饰想避免的。
   *
   * 代价是整行注释在光标压住时会跟着跳过（露回没有底色的源码）——
   * 与其它行内种类同一条规则，且**只影响这一行的字形**（`mark` 不改变版式），
   * 所以不构成 §4.3 要消灭的那种"版式跳"。
   *
   * ⚠️ **它不区分"批注"与"普通 HTML 注释"**，因为源码里两者本来就是一回事
   * （批注的持久化形态**就是**一条 HTML 注释，见 `docs/04` §3 T11e 的决策 3）。
   * 想区分就得给注释加自定义语法，那是一次破坏性的格式变更。
   */
  | 'comment'
  // ── 块级 ──
  | 'heading'
  | 'blockquote'
  | 'list'
  | 'code-fence'
  | 'graph-fence'
  | 'math-block'
  | 'table'
  | 'thematic-break'
  | 'html-block';

/**
 * 作用域。**三个值的差别不是"大小"，是"光标压住时跳不跳过"**。
 *
 * * `inline` —— 光标/选区与它重叠时**跳过**（§4.3 第 4 步：光标落在装饰范围内
 *   就跳过该处，保证能编辑源码）。跳过是安全的：`**` 露出来只影响这一行的字形，
 *   **行的版式不变**。
 * * `block-layout` —— **永不跳过**。它对应 `Decoration.line({ class })`：只给这一行
 *   挂一个 CSS 类，**一个字符都不替换**。跳掉它 = 光标点进去的瞬间整行塌回普通段落
 *   = **版式跳动**（CLS ≠ 0）。光标在块里时要露出来的是**标记**（`hide-mark` 是行内），
 *   不是块角色。
 * * `block-replace` —— 光标/选区与它重叠时**跳过**，与 `inline` 同口径。
 *   它对应 `Decoration.replace({ block: true, widget })`：**整块换成 widget**
 *   （渲染好的代码块 / 图）。光标进到里面时必须露回源码，
 *   否则**根本改不了**那一块的内容 —— 这是"整块替换"这个形态的固有代价，
 *   不是可选项。
 *
 * ## ⚠️ `html-block` 为什么是 `block-layout` 而不是 `block-replace`
 *
 * HTML 块**确实**属于"整块换成别的东西"那一类，但编辑态要把它渲染出来，
 * 就得把**白名单之后的 HTML 注入 DOM** —— 而全仓只有一条 `innerHTML` 边界
 * （`math/paint.ts`，由 `tools/check-dom-boundaries.mjs` 守着），HTML 块的注入
 * 要走渲染核心的挂载路径或另开一条 DOM 边界。两件事都**不属于"编辑内核地基"**。
 *
 * 所以本批如实降级：HTML 块显示**源码 + 样式**（版式类，永不跳过）。
 * 要补时它只是把 `DECORATION_SCOPES` 里这一项改回 `block-replace`
 * 再加一个 widget —— 改的时候记得**先读一遍上面那段**，别顺手开第二条边界。
 *
 * ## ⚠️ 为什么"块级永不跳过"要拆成两类
 *
 * 这两条规则的**方向是相反的**，而且各自都有一个具体的坏法：
 *
 * | 写法 | 症状 |
 * |---|---|
 * | 把 `block-layout` 当可跳过 | 光标点进标题 ⇒ 整行塌回普通段落 ⇒ **版式跳**（§4.3 约束②要消灭的正是它） |
 * | 把 `block-replace` 当不可跳过 | 光标进到代码围栏里 ⇒ 整块还是渲染态 ⇒ **改不了源码**，而且**不报错** |
 *
 * 一条规则盖不住两边，所以作用域必须有三个值。这也解释了为什么"块级"这个词在本项目里
 * 要说得更具体：**版式类**与**整块替换类**在光标面前的行为是相反的。
 *
 * ## 关于 `block-replace` 与"编辑态 CLS = 0"
 *
 * ⚠️ 诚实的边界：光标**进出** `block-replace` 时，那一段的高度**会**变（渲染好的
 * 代码块/图和它的源码不等高）。这是**用户自己点进去**造成的，不是意外位移，
 * 与 §4.3 要消灭的"点格式化行时的跳动"不是一回事 —— 后者是光标在任何位置都会抖。
 * 所以 `lineRoleProfile` 只认 `block-layout`（见 `invariants.ts`），
 * 而"进出围栏时**别的**行角色不变"另有一条判据。
 *
 * ## 块级的**结构**要求
 *
 * 两类块级都要求区间**覆盖整行**（`from` 在行首、`to` 在行尾或文件尾）：
 *
 * * `block-replace` —— 它替掉整行（含行内的换行），若从行中间开始，那半行会被切掉，
 *   于是行数变了，版式就跳了；
 * * `block-layout` —— 挂类的位置就是 `spec.from`，它必须在行首，否则会挂到别的行上。
 *
 * 语法树给的区间**不保证**满足它（实测：缩进代码块 `CodeBlock` 的 `from`
 * 在四个空格**之后**），所以 `plan.ts` 会先**归一化到整行**再交出去。
 */
export type DecorationScope = 'inline' | 'block-layout' | 'block-replace';

/**
 * 作用域表。**穷尽表**（`Record<DecorationKind, …>`）—— 漏一个 `tsc` 就红。
 */
export const DECORATION_SCOPES: Readonly<Record<DecorationKind, DecorationScope>> = {
  // 行内：光标压住就跳过
  strong: 'inline',
  emphasis: 'inline',
  strikethrough: 'inline',
  'inline-code': 'inline',
  link: 'inline',
  image: 'inline',
  task: 'inline',
  'math-inline': 'inline',
  'hide-mark': 'inline',
  // 批注（HTML 注释）。行内而不是块级 —— 理由见 `DecorationKind` 里那一段。
  comment: 'inline',
  // 版式类块级：永不跳过（一个字符都不替换）
  heading: 'block-layout',
  blockquote: 'block-layout',
  list: 'block-layout',
  table: 'block-layout',
  'thematic-break': 'block-layout',
  'html-block': 'block-layout',
  // 整块替换类块级：光标压住就跳过（否则改不了那一块的内容）
  'code-fence': 'block-replace',
  'graph-fence': 'block-replace',
  'math-block': 'block-replace',
};

/**
 * 是不是块级（两种都算）。用于"要不要归一化到整行"。
 */
export function isBlockScope(scope: DecorationScope): boolean {
  return scope !== 'inline';
}

/**
 * 节点名 → 装饰种类。**只列"要装饰的"**，不在表里的节点一律不管。
 *
 * ## 为什么是"白名单"而不是"黑名单"
 *
 * 语法树里有几十种节点（`Document` / `Paragraph` / `Escape` / `Entity` /
 * `LinkTitle` / `CodeInfo` …）。黑名单（"除了这些都要装饰"）会在上游加一个新
 * 节点类型时**静默多出一个装饰** —— 而那个装饰长什么样、会不会把内容藏起来，
 * 没人知道。白名单的失败方向是相反的：新构造不装饰（它照旧显示成源码），
 * 那是**诚实的降级**。
 *
 * ## 映射的口径
 *
 * * **多个节点名映到同一个种类**是刻意的：`ATXHeading1` … `ATXHeading6` 与
 *   `SetextHeading1` / `SetextHeading2` 都是"标题"，应用层不需要为六档 + 两档
 *   写八个 widget。真需要区分档位时，**用区间去问语法树**（或另开一个种类），
 *   不要在这里加八行 —— 那会让"标题"这个概念有两个来源。
 * * `BulletList` / `OrderedList` / `ListItem` 都映到 `list`：它们**区间重叠**
 *   （实测三者都是 `[90,105)`），于是合并规则（见 `plan.ts`）会把它们收成
 *   **一条**覆盖整个列表的装饰，而不是三层嵌套的重复装饰。
 * * `Task` 外壳**不在表里** —— 它不产生装饰。要渲染的是它里面的 `TaskMarker`
 *   （`[ ]` / `[x]`），那个映射到 `task` 并且是**行内**的（理由见 `DecorationKind`）。
 * * `TableDelimiter` 在实测里出现两种形态：表头/数据行里的单个 `|`，
 *   以及**整条分隔行** `| --- | --- |`（一个节点，实测 `[65,78)`）。
 *   ⚠️ 它**不在表里** —— 见下面"刻意不藏"那一节。
 * * 六个 `*Mark` 节点都映到 `hide-mark`：它们是"语法标记"，渲染时被 widget 替掉。
 *   合并规则不会把它们粘起来（它们之间隔着正文）。
 *
 * ## ⚠️ 两类标记**刻意不藏** —— 这是真实缺口，不是遗漏
 *
 * 上面那六个标记藏掉之后都有**别的东西接替**它：`#` 由标题样式接替、`>` 由引用的
 * 左边框接替、`**` 由加粗接替、围栏的 ``` 由代码块 widget 接替、`[` `]` `(` `)`
 * 由链接的样式接替。⚠️ 最后这一条**只对"目的地就在源码里"的链接成立** ——
 * `[TODO]` / `[^1]` / `[!NOTE]` 那种外壳的方括号**没有**任何东西接替它
 * （它们不是链接），所以 `plan.ts` 把整棵剪掉、照原样显示，见 `hasLinkDestination`。
 * 下面这两类**没有**：
 *
 * | 不藏的标记 | 藏掉会怎样 |
 * |---|---|
 * | `ListMark`（`-` / `1.`） | 无序列表的圆点消失 ⇒ 那行看起来就是普通文字；有序列表的 `1.` 是**内容**（编号本身就是信息、起始值也由它定）⇒ **内容丢失** |
 * | `TableDelimiter`（`\|`） | `\| a \| b \|` 变成 ` a  b `（列没有分隔）；而整条分隔行 `\| --- \| --- \|` 是**一个节点** ⇒ 那一行**整行变空** ⇒ 表格读不出来 |
 *
 * 接替它们需要一个 widget（渲染成 `•` / 编号 / 表格边框），而那分别是 T9b、T9c 的活。
 * 在那之前这两类标记照旧显示成源码 —— 这是诚实的降级，比"圆点不见了""编号丢了"
 * "表格塌了"都好。要补时给 `list` / `table` 加 widget 形态，**而不是在这里加回一行**。
 *
 * ## 刻意**不在**表里的（写清楚，免得下次有人以为是漏了）
 *
 * * `Paragraph` / `Document` —— 它们就是"什么都没有"，不需要装饰。
 * * **`ListMark`** / **`TableDelimiter`** —— 见上一节（它们是"有意留着"，不是"漏了"）。
 * * `Escape`（`\*`）/ `Entity`（`&amp;`）—— 渲染它们不是"藏起来"而是"换一种写法"
 *   （`\*` → `*`）。本批的装饰计划只有 `{from,to,kind}`，表达不了"替换成什么"，
 *   硬塞一个 `hide-mark` 会把字符**弄丢**。留给后续批（要加一个带载荷的种类）。
 * * `CodeInfo` / `CodeText` / `URL` / `LinkTitle` / `TableHeader` / `TableRow` /
 *   `TableCell` —— 它们的内容由**外层**装饰负责呈现，单独再装饰一次是重复。
 * * **`graph-fence`** —— 这个种类**故意没有**节点名映射。它只可能由
 *   `PlanInput.classifyFence` 注入产出：围栏是不是图，取决于**信息串的内容**
 *   （` ```mermaid `），而信息串是 `CodeInfo` 节点的**文本**，不是节点类型。
 *   让表里多一个键去映射 `FencedCode` 会造出"两个来源说同一件事"。
 * * **`math-inline` / `math-block`** —— 同样**故意没有**节点名映射，理由更硬：
 *   Lezer 的树里**根本没有数学节点**（见上一节）。它们的来源是
 *   `PlanInput.mathRanges` / `mathBlocks` 注入的扫描结果，与节点名无关。
 *   往这张表里加一行只会让人以为"某个节点就是公式"。
 *
 * ## 公式（`$…$` / `$$…$$`）：**两种形态都走注入扫描**，一个节点名映射都没有
 *
 * `@lezer/markdown` 的语法里**没有**数学节点：公式不是 GFM 的一部分，
 * 也没有内置扩展。所以公式在编辑态**拿不到语法树的支持**，只能另找来源 ——
 * 原文写的是"自定义 Lezer 扩展，或对源码做一次扫描"，**两次都走的是后者**：
 * `PlanInput.mathRanges` / `mathBlocks` 由应用层注入（`md-render` 抽出来的
 * **两份**扫描器：`findInlineMath` / `findBlockMath`），计划器再拿**语法树**
 * 把代码 / 链接目的地 / 批注 / alt 挡掉。
 *
 * 分工的理由：`$` 的边界规则必须在**能看到反斜杠的那一层**判（`\$` 与 `$$`），
 * 而"这一段是行内代码吗"这件事**只有树说得准**。两边各管各的那一半，
 * 谁都不重写对方的规则 —— 在源码上再写一遍解析器一定会漏。
 *
 * ⚠️ **两种形态的禁区表不是同一张**（`plan.ts` 里那两张表的注写了理由）：
 * 行内公式挡 8 类节点，块级公式只挡**围栏 / 缩进代码块**两类，而且判据是
 * "代码节点**包含**公式区间"而不是"相交" —— 因为 `$$` 里面**可以**有围栏
 * （实测：`$$\n```\ncode\n```\n$$` 在阅读态是一条公式，TeX 源码里就是那三行）。
 *
 * ⚠️ 两块装饰落的**位置**也不同：行内是 `inline` 作用域（光标压住就跳过，
 * 只影响一行的字形），块级是 `block-replace`（整块换成画好的公式，
 * 光标进去必须回源码）。后者是"整块替换"这个形态的固有代价，不是可选项。
 */
export const DECORATION_KINDS: Readonly<Record<string, DecorationKind>> = {
  // 块级
  ATXHeading1: 'heading',
  ATXHeading2: 'heading',
  ATXHeading3: 'heading',
  ATXHeading4: 'heading',
  ATXHeading5: 'heading',
  ATXHeading6: 'heading',
  SetextHeading1: 'heading',
  SetextHeading2: 'heading',
  Blockquote: 'blockquote',
  BulletList: 'list',
  OrderedList: 'list',
  ListItem: 'list',
  FencedCode: 'code-fence',
  CodeBlock: 'code-fence',
  Table: 'table',
  HorizontalRule: 'thematic-break',
  HTMLBlock: 'html-block',
  // 行内
  StrongEmphasis: 'strong',
  Emphasis: 'emphasis',
  Strikethrough: 'strikethrough',
  InlineCode: 'inline-code',
  Link: 'link',
  // `<http://a.b>` / `<a@b.c>`。**这一条是 2026-10-25 补的**，之前不在表里 ——
  // 后果是编辑态把尖括号藏掉了（`LinkMark` 照样映到 `hide-mark`）、却没有链接样式：
  // 屏幕上剩一个**既不像链接也不像源码**的裸 URL，而阅读态那里是一个真 `<a>`。
  // 加进来之后 `<>` 由链接样式接替，与 `**` 由加粗接替是同一条道理。
  //
  // ⚠️ `Autolink` 的 `URL` 子节点**一定在**（尖括号里写的就是目的地），
  // 所以它不受下面 `hasLinkDestination` 那条"没有目的地就不装饰"的影响。
  Autolink: 'link',
  Image: 'image',
  TaskMarker: 'task',
  // 批注（HTML 注释）的两种形态。⚠️ 这一条是**本表里唯一一个"节点名与语义无关"的映射**：
  // 上游只认得"这是 HTML 注释"，而"这是不是一条批注"取决于它是不是用户按
  // `Mod+Shift+R` 插进去的 —— 那件事源码里看不出来（形态完全一样）。
  // 所以这里**照单全收**：所有 HTML 注释都按批注的样子画。
  Comment: 'comment',
  CommentBlock: 'comment',
  // 语法标记（要被 widget 替掉的那些字符）
  HeaderMark: 'hide-mark',
  QuoteMark: 'hide-mark',
  EmphasisMark: 'hide-mark',
  StrikethroughMark: 'hide-mark',
  CodeMark: 'hide-mark',
  LinkMark: 'hide-mark',
  // 引用式链接的**第二段标签**（`[文字][ref]` 里的 `[ref]`）。**2026-10-25 补的**，
  // 与 `hasLinkDestination` / 定义表那一批同批 —— 那一批让"有定义的引用式链接"
  // 重新被装饰成链接，而这个标签是**阅读态根本不出现**的一段源码：
  // 阅读态显示 `文字`，编辑态若留着 `[ref]` 就变成 `文字[ref]`，比不装饰还糟。
  //
  // ⚠️ 敢做**无条件**映射，是因为它只可能在两种地方出现：
  // * 解析得出来的 `Link` 里 —— 那种情况下整个 `Link` 一定已经被装饰（要么有
  //   源码里的目的地、要么定义表查得到），藏掉标签正是要的效果；
  // * 链接定义行（`[ref]: url`）里 —— 而 `plan.ts` 把 `LinkReference` **整棵剪掉**，
  //   走不到这里（否则定义行的方括号会被吞，那正是上一批修的东西）。
  LinkLabel: 'hide-mark',
  // ⚠️ 这里**没有** `ListMark` 与 `TableDelimiter` —— 见上面"刻意不藏"那一节。
};

/**
 * 查表。**查不到返回 `null`**（不是"兜底成 text"）。
 *
 * 返回 `null` 的语义很具体：这个节点不产生装饰，它的**源码照旧显示**。
 * 兜底成某个种类会让"上游加了个新节点"变成"多出一块不知道是什么的装饰"。
 */
export function decorationKindFor(nodeName: string): DecorationKind | null {
  return DECORATION_KINDS[nodeName] ?? null;
}

/**
 * 取作用域。表是穷尽的，所以这里**不可能**返回 `undefined` —— 但入参是
 * `DecorationKind`，也就是说调用方必须已经查过表。这样"给一个不在表里的
 * 种类"这件事在类型层就不可能发生。
 */
export function decorationScopeOf(kind: DecorationKind): DecorationScope {
  return DECORATION_SCOPES[kind];
}

/**
 * `FencedCode` 的**信息串**（` ```mermaid ` 里的 `mermaid`）。
 *
 * 做法是找它的 `CodeInfo` 子节点再切源码 —— 而不是自己扫源码找 ``` 之后的词。
 * 理由是**围栏的边界只有语法树说了算**：缩进三格以内的围栏、`~~~` 写的围栏、
 * 出现在列表项里的围栏，自己扫都要重写一遍这些规则（而且一定会漏）。
 *
 * ⚠️ 缩进代码块（`CodeBlock`）**没有**信息串，返回 `null`。
 */
export function fenceInfoOf(source: string, node: SyntaxNode): string | null {
  const info = node.children.find((child) => child.name === 'CodeInfo');
  if (info === undefined) {
    return null;
  }
  return source.slice(info.from, info.to);
}

/**
 * 链接外壳（`Link` / `Autolink`）的**子树里有没有 `URL` 节点** ——
 * 也就是"目的地是不是就写在这段源码里"。
 *
 * ## 它回答的不是"是不是链接"，而是"**目的地在这段源码里吗**"
 *
 * `@lezer/markdown` 把三种形态都收成 `Link`，**节点类型上分不出来**，
 * 差别只在子节点（每一条都实测过）：
 *
 * | 源码 | 子节点 | 目的地在哪 | 阅读态（markdown-it） |
 * |---|---|---|---|
 * | `[文字](http://a.b)` | `LinkMark` + **`URL`** | **就在这段源码里** | 一定是链接 |
 * | `[文字][ref]` / `[文字]` | `LinkMark` + `LinkLabel`（或无） | 在**别处**的定义里，要查表 | 查得到才是链接，查不到是字面文字 |
 * | `正文[^1]` | `LinkMark` | 没有（脚注引用被收成 `Link`） | 有定义才是上标，否则是字面文字 |
 * | `[!NOTE]` | `LinkMark` | 没有（提示框标记同样被收成 `Link`） | 认成提示框，或字面文字 |
 *
 * 后三档"到底算不算链接"取决于**同一份文档里别处有没有那条定义** —— 那件事
 * 不在这一段源码里。所以这个函数只交出它能交出的那一半事实（"目的地就在这段里吗"），
 * 剩下的一半由调用方各自处理：
 *
 * * `plan.ts` —— 先问这一条；为假时**再查定义表**（`references.ts` 的
 *   `definitionLabels`，同一棵语法树里的 `LinkReference`）。两条都不成立才
 *   **不装饰**（连方括号也不藏）。宁可显示源码，也不要把 `[TODO]` 画成蓝色的
 *   `TODO`、把字面方括号**吞掉**。
 * * `annotation-placement.ts` —— 没有目的地的外壳**整段不许插注释**：
 *   引用式链接是拿**标签原文**去查定义的，标签里多一串注释就查不到了。
 *   ⚠️ 它**不查**定义表，方向与 `plan.ts` 相反，而这是对的：`plan.ts` 判的是
 *   "要不要装饰"（猜错的代价是多画一层），这里判的是"能不能往里插字符"
 *   （猜错的代价是把一条本来能解析的链接弄坏）。
 *
 * ⚠️ 判据是"**子树里**有没有 `URL`"，不是"标签文字是不是纯文字"。
 * 写成后者的话 `[**粗**][ref]` 这种带格式的标签会漏掉（另一侧实测踩过）。
 */
export function hasLinkDestination(node: SyntaxNode): boolean {
  let found = false;
  walkSyntax(node, (child) => {
    if (child.name === 'URL') {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

/**
 * 区间是否落在任何一个可见范围内。
 *
 * ⚠️ 判据是**相交**，不是**被包含** —— 这条容易写反，而写反的症状很具体：
 * 视口顶部那半行（节点从视口上方开始、到视口里结束）**不装饰**，
 * 于是滚动时顶部的行会"半截是渲染过的、半截是源码"。它不报错。
 *
 * 另一头也不该是"被包含"的反面：一个**包含**整个视口的大节点（一篇文档里
 * 那个跨了几屏的代码围栏）必须装饰 —— 相交判据同样覆盖它。
 */
export function isVisible(range: SourceRange, visibleRanges: readonly SourceRange[]): boolean {
  return visibleRanges.some(
    (visible) => range.from < visible.to && range.to > visible.from,
  );
}
