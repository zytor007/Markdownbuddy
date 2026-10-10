/**
 * 装饰种类 → **渲染形态**与 **DOM 属性**。纯数据，**零 CodeMirror 类型**。
 *
 * ## 为什么这张表要独立于 `livePreview.ts`
 *
 * 因为"某个种类渲染成什么"是个**决策**，而决策可以裸 Node 断言；
 * `Decoration.line(...)` / `Decoration.mark(...)` 那些调用是**机制**，要真 DOM。
 * 把决策抽出来，T9a 就有一条"19 个种类每个都有归宿"的机器判据 ——
 * 漏一个的症状是"那一种构造在编辑态**什么都不发生**"（照旧显示源码），不报错。
 *
 * ## 四种形态
 *
 * | 形态 | CM 装饰 | 用在哪 |
 * |---|---|---|
 * | `line` | `Decoration.line({ class, attributes })` | **版式类块级**：一个字符都不替换，只给每行挂类 |
 * | `mark` | `Decoration.mark({ class })` | 行内：加类，文字还是源码里的文字 |
 * | `hide` | `Decoration.replace({})` | `hide-mark`：把 `**` / `#` / `|` 这些标记藏掉 |
 * | `widget` | `Decoration.replace({ widget })` | 换成 DOM：复选框、代码块（块级时带 `block: true`） |
 *
 * ## 为什么"行内文字"一律 `mark`，而 `image` / `math-inline` 是 `widget`
 *
 * `**粗体**` 加个类就够了（`hide-mark` 负责把 `**` 藏掉），而且**能嵌套** ——
 * `**a *b* c**` 的两层标记都活着。换成 `replace` + widget 的话，外层那个
 * `replace` 会把内层装饰**吞掉**（内层落在被替换区间里），于是 `*b*` 显示成字面量。
 * 所以"给一段文字加样式"这件事一律走 `mark`。
 *
 * ⚠️ **`image` 是另一回事**：它不是"给一段文字加样式"，而是"整段换成别的东西"
 * （一个 `<img>`）。它内部没有任何**要保留**的装饰 —— `![alt](src)` 的那几个
 * 标记本来就该消失 —— 所以"外层 `replace` 吞掉内层"对它正中下怀。
 * （实测：`![alt](a.png)` 的计划里有三条落在图片区间**里面**的 `hide-mark`
 * —— 见 `plan` 那一侧的探针。它们被吞掉是结果，不是问题。）
 *
 * ⚠️ **`math-inline` 同理**：`$x$` 要换成 KaTeX 画出来的那一段 DOM，而不是
 * "给 `$x$` 三个字加个类"。它的源码一个字符都不该留下 —— 所以也是 `replace`。
 * 与 `image` 的区别在**渲染怎么发生**：行内公式在建树时**同步**画
 * （`md-render` 的 `mount.ts` 里 `isInlineMath` → `paintMath`），不挂子节点，
 * 于是端口那边拿到的就是一个**已经画好的**节点 —— 见 `port.ts` 的 `mathWidget`。
 *
 * 行内 `replace` 是合法的 CM 装饰：`block: true` 只在**作用域**是
 * `block-replace` 时才加（`livePreview.ts` 的 `decorationsFor`），行内没有那一项。
 * 于是编辑态有了**行内 widget**：`image` 是第一颗，`math-inline` 是第二颗。
 *
 * ⚠️ **`math-block`（`$$…$$`）虽然也换成 DOM，但它不是"第三颗行内 widget"** ——
 * 它的作用域是 `block-replace`（`md-editor` 的 `kinds.ts`），所以走的是**围栏那条路**：
 * `Decoration.replace({ block: true, widget })`，而 widget 的内容由
 * **块注册表**`registry.mount()` 在挂载时画（与阅读态**同一个** `math` 插件）。
 * 与 `math-inline` 的差别有一个直接后果：行内公式在建树时就已经画好，块级公式
 * 建树时**只有兜底源码**，画出来是 `mount()` 之后的事。
 *
 * 所以这张形态表里 `math-block` 与 `code-fence` / `graph-fence` 是**同一格**
 * （`widget` + `block-replace`）—— 它们共用端口那一段、共用同一张禁区表的形状。
 *
 * ## ⚠️ 一处**如实降级**（不假装支持）
 *
 * * `html-block` —— 要注入白名单后的 HTML，那要动 DOM 边界（见 `md-editor`
 *   `kinds.ts` 里 `html-block` 那段）。所以它是 `line`：源码 + 样式。
 *
 * 它记在 `docs/04` §2.3 里，没当成完成。
 * （`image` **原来也在这张名单上**。2026-10-08 那一批把 `resolveImage` 从应用层
 * 注入进端口之后它成了 widget —— 见 `port.ts` 的 `widgetPlan`，以及
 * `IMAGE_WIDGET_CLASS` 上面那段"端口拿不到解析器时怎么办"。）
 */

import {
  lineEndAt,
  lineStartAt,
  walkSyntax,
  type DecorationKind,
  type SyntaxNode,
} from '@markdownbuddy/md-editor';

/** 四种渲染形态。**取值同时是"用哪个 CM 装饰"的键。** */
export type RenderMode = 'line' | 'mark' | 'hide' | 'widget';

/**
 * 穷尽表：19 个种类一个不漏。漏一个 `tsc` 就红。
 */
export const RENDER_MODES: Readonly<Record<DecorationKind, RenderMode>> = {
  // ── 行内：加类，文字保持源码原样 ──
  strong: 'mark',
  emphasis: 'mark',
  strikethrough: 'mark',
  'inline-code': 'mark',
  link: 'mark',
  // 批注（`<!-- 批注 -->`）也是 `mark`：源码里的 `<!-- … -->` 一个字符都不替换，
  // 只是染上底色 —— 因为**那串源码就是这条批注本身**，用户在编辑态要能直接
  // 点进去改它（这正是"就地打字"那个形态的前提）。
  //
  // ⚠️ 刻意**不是** `hide`（把 `<!--` / `-->` 藏掉、只留内容）：藏掉之后
  // "这一段到底是批注还是正文"在编辑态就看不出来了，而删掉注释是"取消批注"
  // 的**唯一**手法 —— 看不见的定界符等于没法取消。这与 `hide-mark` 那一类
  // （`**` / `#`）不同：那些标记有**别的东西接替**它，注释没有。
  comment: 'mark',
  // ── 行内：藏掉标记（无 widget） ──
  'hide-mark': 'hide',
  // ── 行内：换成 DOM（一个类表达不了） ──
  task: 'widget',
  // `image` 也是行内 widget（见文件头注）。它在**这一组**而不在 `mark` 那一组，
  // 是本批（2026-10-08）唯一的形态变化 —— 改它的后果是"图片在编辑态真的画出来了"，
  // 而"光标进入回源码"由 `md-editor` 的 `plan.ts` 那条跳过规则免费给出
  // （`image` 的作用域是 `inline`，压住就跳过）。
  image: 'widget',
  // `math-inline` 与 `image` 同一条理由（`$x$` 三个字一个都不该留下），
  // 但**渲染时机**不同：行内公式在建渲染树时同步画完（`MountOptions.math`），
  // 端口的 `create` 直接挂那棵子树。⚠️ 所以它**必须**带 `MOUNT_OPTIONS` 建树，
  // 漏了的话画出来的是一段**纯文本 LaTeX** —— 不报错，只是"公式没渲染"。
  'math-inline': 'widget',
  // ── 版式类块级：每行挂一个类 ──
  heading: 'line',
  blockquote: 'line',
  list: 'line',
  table: 'line',
  'thematic-break': 'line',
  'html-block': 'line', // 如实降级，见文件头注
  // ── 整块替换类块级：整块换成 DOM ──
  'code-fence': 'widget',
  'graph-fence': 'widget',
  // `math-block`（`$$…$$`）与上面两个围栏同一条路 —— 见文件头注那段
  // "不是第三颗行内 widget"。它走 `registry.mount()`，用的是阅读态**同一个**
  // `math` 块插件，所以"公式画得出来"这件事在两种模式里只有一份实现。
  'math-block': 'widget',
};

/**
 * 穷尽表：每个种类的 CSS 类。`null` 表示"这个形态不用类"（`hide` 与 `widget`）。
 *
 * ⚠️ `widget` 形态的类**不在这一张表里** —— 它的 DOM 是 `port.ts` 造的，
 * 样式属于那个端口（`app.css` 那一节的头注记着这条分工）。例外的只有
 * `IMAGE_WIDGET_CLASS`（见下）。
 *
 * ⚠️ 与 `RENDER_MODES` **同一张表的两半**，所以有一条不变量守它们一致
 * （`livePreview.test.ts` 的 `渲染形态与 CSS 类必须一一对上`）——
 * 两张表各写一份的话，"某一种忘了加类"会让那一行悄悄失去样式，而**不报错**。
 */
export const CLASSES: Readonly<Record<DecorationKind, string | null>> = {
  strong: 'cm-md-strong',
  emphasis: 'cm-md-emphasis',
  strikethrough: 'cm-md-strikethrough',
  'inline-code': 'cm-md-inline-code',
  link: 'cm-md-link',
  // 批注的类**必须有**（`mark` 形态唯一的作用就是挂这个类）。
  // 它是不是有视觉规则由 `CLASSES_WITHOUT_STYLE` 那张名单说清 —— 今天不在里面，
  // 也就是说 `app.css` 里必须有 `.cm-md-comment` 那条规则（`styles/app.test.ts` 盯着）。
  comment: 'cm-md-comment',
  image: null,
  'hide-mark': null,
  task: null,
  'math-inline': null,
  heading: 'cm-md-heading',
  blockquote: 'cm-md-blockquote',
  list: 'cm-md-list',
  table: 'cm-md-table',
  'thematic-break': 'cm-md-thematic-break',
  'html-block': 'cm-md-html-block',
  'code-fence': null,
  'graph-fence': null,
  'math-block': null,
};

/** 取渲染形态。表是穷尽的，所以这里不可能返回 `undefined`。 */
export function renderModeOf(kind: DecorationKind): RenderMode {
  return RENDER_MODES[kind];
}

/** 取 CSS 类。`null` 表示这个形态不用类。 */
export function classOf(kind: DecorationKind): string | null {
  return CLASSES[kind];
}

/**
 * **有类、但本批没有任何视觉规则**的种类。
 *
 * ## 为什么要有这份名单
 *
 * `app.css` 里没有某条 `cm-md-*` 规则，有两种完全不同的原因：
 *
 * * **漏了** —— 那一处的样式永远不生效，而症状是"某一行看起来没样式"，
 *   与"样式本来就该长这样"分不开；
 * * **有意** —— 本批它确实不该有视觉差异，缺口记在别处（比如 `docs/04` §2.3）。
 *
 * 不写出来的话，两种情况在代码里长得一模一样。所以这里显式列一份，
 * 并由 `styles/app.test.ts` 机器检查：**每个有类的种类，要么在 `app.css` 里
 * 有规则，要么在这份名单里**。加进来必须是一次有意的编辑。
 *
 * ## 今天只有一项
 *
 * `list` —— 列表标记（`-` / `1.`）**刻意不藏**（见 `md-editor` 的 `kinds.ts`），
 * 所以缩进与标记都已由源码给出；而"列表的样子"（圆点 / 编号）要靠一个 widget
 * 才算渲染，那是 T9b 的活。到那时 `list` 会从这个名单里移出去。
 */
export const CLASSES_WITHOUT_STYLE: readonly DecorationKind[] = ['list'];

/**
 * 行内图片 widget 的类名。
 *
 * ## 为什么它是**一个独立的常量**，而不是 `CLASSES.image` 里那个值
 *
 * `#` 那个类挂在**装饰计划**产出的元素上（`Decoration.mark` / `Decoration.line`），
 * 由 `livePreview.ts` 的 `decorationsFor` 从 `CLASSES` 里取；而 widget 的元素是
 * **端口自己造的**，`decorationsFor` 根本碰不到它。两件事的来源不同，
 * 塞进同一张表只会让人以为 `decorationsFor` 会给 widget 也挂类。
 *
 * ## 为什么它住在 `mapping.ts` 而不是 `port.ts`
 *
 * 它是**跨文件契约**：`port.ts` 把它挂到 `<img>` 上，`app.css` 按它选样式，
 * 而 `styles/app.test.ts` 要**同时**读到这两侧才能对拍。`port.ts` 一被 import
 * 就会顺着 `../reading/blocks.ts` 把图块 / 公式 / 高亮那一串重库拉进来 ——
 * 那是"测试里装 DOM 桩必须排在重库 import 之后"那条坑的正中央。
 * 放在这个零依赖的模块里，两侧都只多一个 import。
 *
 * ⚠️ 它挂在渲染树节点的 `class` 属性上（`widgetPlan` 里就写好），**不是**建完
 * 元素再 `classList.add` —— 替身 DOM（`md-render/fake-dom`）**没有 `classList`**，
 * 而那种写法在替身上会以 `not a function` 炸掉。写进 `attrs` 还有个好处：
 * 它是**纯数据**，`port.test.ts` 不用 DOM 就能断言它。
 */
export const IMAGE_WIDGET_CLASS = 'cm-md-image-widget';

/**
 * 行内公式 widget 的类名。
 *
 * ## 为什么需要一个**新的**类，而不是复用 `data-math="inline"`
 *
 * `data-math` 是**渲染核心**的属性（`md-render` 的 `math/syntax.ts` 定的），
 * 阅读态与编辑态都会打上它 —— 而两边的**作用域选择器**不同（`.app-prose` vs
 * `.cm-editor`）。公式那一段 CSS（压回正文尺度 / 降级态的警示样式）今天只挂在
 * `.app-prose` 下，于是编辑态**一条都吃不到**：
 *
 * * 行内公式会比正文明显大一号（KaTeX 默认 `font-size: 1.21em` 是给"独立显示"定的）；
 * * **渲染失败时不会有任何视觉痕迹** —— 元素里是一段等宽源码，与"文档本来就长这样"
 *   分不开。那是本仓最忌讳的一类失败（点得出来的失败不许静默）。
 *
 * 所以编辑态要有一份自己的选择器，而它需要一个**只属于编辑态**的钩子 ——
 * `data-math` 不够（它两侧都在，加一 `.cm-editor` 前缀其实也够用，但那样
 * "编辑态的公式长什么样"就散在两个属性拼出来的选择器里）。用一个显式的类名，
 * 两侧一致由 `styles/app.test.ts` 盯着，与 `IMAGE_WIDGET_CLASS` 同理。
 *
 * ⚠️ 与图片那个类一样，它挂在**渲染树节点的 `attrs`** 上（`port.ts` 里写好），
 * 不是建完元素再 `classList.add` —— 替身 DOM 没有 `classList`。
 */
export const MATH_WIDGET_CLASS = 'cm-md-math-widget';

/**
 * 标题档位表。`ATXHeading1`…`ATXHeading6` 与 `SetextHeading1` / `2` 都在。
 */
const HEADING_LEVELS: Readonly<Record<string, number>> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
};

/**
 * 问语法树："`pos` 所在**那一行**上是第几档标题？" 不是标题返回 `null`。
 *
 * ## 为什么标题档位要"回头问语法树"，而不是往装饰计划里加一个字段
 *
 * 装饰计划是 `{from, to, kind}` —— **刻意不带载荷**（`md-editor` 的 `plan.ts` 头注：
 * 没有地方放文本，装饰就永远改不了文档）。而"标题是第几档"不是**区间**，
 * 是那个区间上**节点类型的细节**。硬塞进去等于给计划开一个"任意载荷"的口子，
 * 而那个口子一旦开了，下一个人就会往里塞文本。
 *
 * `md-editor` 的 `kinds.ts` 对这件事的写法是："真需要区分档位时，**用区间去问语法树**
 * （或另开一个种类）"。这里就是那个"问"。
 *
 * ## ⚠️ 为什么判据是"同一行"，不是"节点包含 pos"
 *
 * 因为块级装饰已经**归一化到整行**（`plan.ts` 第 ② 步）—— 于是传进来的 `pos`
 * 是**行首**，而标题节点的 `from` 不一定在行首：
 *
 * | 源码 | 标题节点 | 行首 | "节点包含 pos" 会怎样 |
 * |---|---|---|---|
 * | `# hi` | `ATXHeading1[0,4)` | `0` | 命中 |
 * | `> # hi` | `ATXHeading1[2,6)` | `0` | **`node.from > pos` ⇒ 整棵被剪掉 ⇒ 拿不到档位** |
 *
 * 也就是说"包含"口径下，**引用里的标题、列表项里的标题**全都静默降级成统一字号。
 * 症状只是"这几行的标题看起来小了一号"，不报错 —— 所以这里改用行口径：
 * **节点起点落在 `pos` 那一行上就算**（`node.from ∈ [行首, 行尾]`）。
 *
 * 行口径同时天然排除了相邻行：`# a\n# b` 里第一行的查找会剪掉第二个标题
 * （`from = 4 > 行尾 = 3`），第二行会剪掉第一个（`to = 3 <= 行首 = 4`）。
 */
export function headingLevelAt(
  root: SyntaxNode,
  source: string,
  pos: number,
): number | null {
  const lineStart = lineStartAt(source, pos);
  const lineEnd = lineEndAt(source, lineStart);
  let level: number | null = null;
  walkSyntax(root, (node) => {
    if (node.to <= lineStart || node.from > lineEnd) {
      return false; // 整棵不在这一行上
    }
    const found = HEADING_LEVELS[node.name];
    if (found !== undefined) {
      level = found;
      return false;
    }
    return undefined;
  });
  return level;
}

/**
 * 一条 `line` 形态的装饰要挂的 DOM 属性。
 *
 * `class` 一定在；`data-md-level` 只有标题有（CSS 靠它区分六档 ——
 * 只给一个 `cm-md-heading` 的话六档标题会长得一模一样）。
 */
export interface LineAttributes {
  readonly class: string;
  /** 额外属性。**值必须是字符串** —— CM 的属性表只收 `string`。 */
  readonly attributes: Readonly<Record<string, string>>;
}

export function lineAttributesFor(
  kind: DecorationKind,
  root: SyntaxNode,
  source: string,
  pos: number,
): LineAttributes {
  const className = classOf(kind);
  if (className === null) {
    // 走到这里说明 `RENDER_MODES` 与 `CLASSES` 分叉了 —— 那是**编程错误**，
    // 不是运行时状况。宁可在这里炸，也别悄悄挂一个空类。
    throw new Error(`${kind} 是 line 形态却没有类 —— 两张表分叉了`);
  }
  if (kind !== 'heading') {
    return { class: className, attributes: {} };
  }
  const level = headingLevelAt(root, source, pos);
  if (level === null) {
    // 语法树里找不到对应标题：**照常挂类，只是不带档位**（降级成统一字号），
    // 而不是抛。理由是它可能真的发生（增量解析中途的树），而抛会让编辑器崩。
    return { class: className, attributes: {} };
  }
  return { class: className, attributes: { 'data-md-level': String(level) } };
}
