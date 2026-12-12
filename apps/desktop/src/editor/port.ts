/**
 * 编辑态的**渲染端口** —— `WidgetPort` 的真生产者。
 *
 * `livePreview.ts` 把 widget 的 DOM 造法留成了一个口子（`WidgetPort.create`），
 * 这里就是那个口子的唯一实现。它回答一个问题：
 *
 * > 一段 Markdown 源码，怎么变成 DOM？
 *
 * ## 答案：和阅读态**一模一样**的那条路
 *
 * `renderDocument` → `splitBlocks` → `createNode` → `BLOCKS.mount`。
 * 与 `reading/virtual.ts` 的 `attachBlocks` 是同一套，而且用的是**同一个**
 * `BLOCKS` 常量（`reading/blocks.ts` 里那份"应用唯一的块注册表"）与同一个
 * `MOUNT_OPTIONS`（`reading/math.ts`）。
 *
 * 不共用的话，编辑态的代码块与阅读态的代码块会**各自演化**：复制按钮的文案、
 * 折叠阈值、高亮的降级形态、图块的主题重绘 —— 每一处都要改两遍，而漏掉一遍
 * 的症状是"切到编辑态看起来是另一个应用"。
 *
 * ## 为什么决策与组装分开
 *
 * 本仓没有 `.test.tsx`、也没有 jsdom（`session.ts` 头注里那张表数过这件事）。
 * 所以凡是写在 `create` 里的判断，都只能靠真机上看。而"该造什么"是**决策**，
 * 可以在裸 Node 里断言；"怎么造"才是机制。于是：
 *
 * | 导出 | 是什么 | 判据在哪 |
 * |---|---|---|
 * | `widgetPlan(input)` | 该造什么：显源码 / 复选框 / 一个渲染块 / 一张行内图 / 一段行内公式 | `port.test.ts`，**零 DOM** |
 * | `taskChecked(marker)` | `[x]` → `true` | 同上 |
 * | `createEditorPort(doc, registry, resolveImage)` | 怎么造（薄） | `port.test.ts`，走 `md-render` 的替身 DOM |
 *
 * 这与 `mapping.ts` 把"某个种类渲染成什么"从 `livePreview.ts` 里抽出来是同一个动作。
 *
 * ## ⚠️ 四个容易写错、且**不报错**的地方
 *
 * 1. **`task` 的文本只有三个字符。** lezer 的 `TaskMarker` 节点覆盖的正好是
 *    `[x]`（实测 `- [x] foo` → `[2, 5)`），而 `md-render` 的 `matchTaskMarker`
 *    是为"列表项段落开头"写的 —— 它的匹配式末尾带一个**后视空白**
 *    （`(?=[ \t\v\f])`，因为 `- [x]` 单独一行按 GFM **不是**任务项）。
 *    直接把 `[x]` 喂进去恒得 `null`，而症状是"任务列表在编辑态不显示复选框"。
 *    见 `taskChecked` 里那三行。
 * 2. **块挂载的手柄要接到 `__cancel` 上。** `MarkdownWidget.destroy()` 的全部职责
 *    就是调端口挂在 DOM 上的那个 `__cancel`；不接的话，图块实例、代码块的
 *    监听、定时器都不会被清理 —— 那是内存泄漏，**不报错**（工作约定 21）。
 * 3. **造不出东西时要**如实降级**成源码，不能返回一个空元素。**
 *    空元素的症状是"那一块在编辑态是**一片空白**"，看起来像渲染器坏了。
 * 4. **行内公式那一档建节点时**必须**带 `MOUNT_OPTIONS`。** 公式是"建树时同步画"
 *    （见 `MountOptions.math`），漏了那个参数的后果**不是**报错，而是屏幕上多出
 *    一段**纯文本 LaTeX**（`span` 里那段兜底文本被原样挂上）——
 *    "公式没渲染"与"这个公式本来就长这样"分不开。
 *
 * ## ⚠️ 已知缺口（记在 `docs/04` §2.3）
 *
 * * **挂载那一刻元素还没进文档。** CM 是先调 `toDOM()`、再把结果插进去的，
 *   所以 `BLOCKS.mount` 里任何 `getBoundingClientRect()` 读到的都是 0×0。
 *   今天只有图块吃这个（`graphViewport` 会退回 `GRAPH_FALLBACK_VIEWPORT`），
 *   症状是"编辑态里的图按兜底尺寸画"。修法要用上 `__cancel` 那条推迟挂载的路
 *   （`livePreview.ts` 的注里已经预告过它），但**这一路的症状还没在真机上确认过**
 *   （本机起不了真实 WebView）⇒ 现在改等于照猜写代码。
 * * **编辑态的图没有灯箱 / 放大按钮**（2026-10-08 那批的行内图片 widget）。
 *   阅读态是**块注册表**在给 image 块挂 `lightbox`；行内 widget 不走块注册表
 *   （它必须就地插进一行里，见 `create` 里 image 那一段），所以那两样跟着没了。
 *   差的是一个入口，不是一张图 —— 补之前先要想清楚"编辑态点开遮罩"与光标的关系。
 * * **编辑态的行内公式进出时整行会重排。** 这是 `replace` 这一形态的固有代价
 *   （与 `md-editor` `kinds.ts` 里 `block-replace` 那段同一类）：画出来的公式
 *   比 `$x$` 三个字符宽或窄，光标点进去、源码露出来的那一刻，**同一行后面的字
 *   会左右挪一下**。它发生在"用户自己点进去"的那一瞬，不是意外位移 ——
 *   与 §4.3 要消灭的"光标在任何位置都抖"不是一回事。真要消掉得让 widget 与源码
 *   等宽，那就等于不渲染。
 * * **`reading/` 这个目录名已经不准确**：`blocks.ts` 与 `math.ts` 现在是
 *   两种模式共用的。改名会动十几个文件，是独立一批。
 */

import {
  checkbox,
  createNode,
  findAll,
  isInlineMath,
  matchTaskMarker,
  renderDocument,
  splitBlocks,
  type Block,
  type BlockHandle,
  type BlockRegistry,
  type ElementNode,
} from '@markdownbuddy/md-render';
import { decorationScopeOf, type DecorationKind } from '@markdownbuddy/md-editor';

import { BLOCKS } from '../reading/blocks.ts';
import { MOUNT_OPTIONS } from '../reading/math.ts';
import { IMAGE_WIDGET_CLASS, MATH_WIDGET_CLASS } from './mapping.ts';
import { type WidgetPort } from './livePreview.ts';

// ---------------------------------------------------------------------------
// 决策（零 DOM）
// ---------------------------------------------------------------------------

/**
 * 这个 widget 该造什么。
 *
 * 五档互斥，没有"兼有"的情况 —— 所以用可辨识联合而不是"几个可选字段"：
 * 后者允许"一个 widget 既是复选框又是渲染块"这种说不通的状态存在。
 */
export type WidgetPlan =
  /** 显源码（`showsSource`，或降级）。 */
  | { readonly kind: 'source' }
  /** 一个复选框（`task`）。 */
  | { readonly kind: 'checkbox'; readonly checked: boolean }
  /**
   * 一个渲染块（围栏 / 块级公式）。**恰好一个** —— 见 `widgetPlan` 里那段。
   *
   * ⚠️ `math-block` 与 `code-fence` / `graph-fence` 共用**这一档**，不是一个新档：
   * 三者在端口这一层要做的事逐字相同（`splitBlocks` → `createNode` →
   * `registry.mount`），差别只在渲染树节点长什么样 —— 而那已经是**数据**了。
   */
  | { readonly kind: 'block'; readonly block: Block }
  /**
   * 一个行内 `<img>`（`image`）。
   *
   * 载荷是**渲染树节点**而不是"造好的元素"：决策层零 DOM（本文件头一张表里
   * 那条界线），元素的构造仍然在 `createEditorPort` 那半边。于是
   * "解析器把 `src` 换成了什么"这件事在 `port.test.ts` 里**不用 DOM** 就能断言。
   */
  | { readonly kind: 'image'; readonly node: ElementNode }
  /**
   * 一段行内公式（`math-inline`）。载荷同样是**渲染树节点**（理由同上）。
   *
   * ⚠️ 与 `image` 有一处**关键差别**：这个节点**必须**用 `MOUNT_OPTIONS` 建
   * （公式是建树时同步画的）—— 见 `create` 里那一段，以及本文件头注第 4 条。
   */
  | { readonly kind: 'math'; readonly node: ElementNode };

export interface WidgetPlanInput {
  readonly kind: DecorationKind;
  readonly text: string;
  readonly showsSource: boolean;
  /**
   * 把 Markdown 里写的图片路径换成当前环境真的能加载的 URL。**应用层注入**。
   *
   * 与 `md-render` 的 `RenderOptions.resolveImage` 是**同一个函数**（桌面端传的是
   * `assetUrl(src, 文档所在目录)`）—— 这里不另写一份解析，理由与 `widgetPlan`
   * 里那段"不写第二份正则"完全一样：两份口径会一起错。
   *
   * ⚠️ **不给它时 `image` 一律降级成源码**，见 `widgetPlan` 里那一段。
   */
  readonly resolveImage?: (src: string) => string;
}

/**
 * `TaskMarker` 节点的文本（`[x]`）→ 勾没勾。认不出来交回 `null`。
 *
 * ## 为什么末尾要补一个空格
 *
 * 因为两边的**位置**不同：
 *
 * | | 覆盖范围 | 语义 |
 * |---|---|---|
 * | lezer 的 `TaskMarker` 节点 | 正好 `[x]` 三个字符 | "这里有个任务标记" |
 * | `matchTaskMarker` 的入参 | 列表项段落开头**往后一整段** | "这一项是不是任务项" |
 *
 * 后者的匹配式（`tasklist.ts` 的 `MARKER_PATTERN`）末尾是 `(?=[ \t\v\f])` ——
 * 那个后视是**有意义**的：GFM 规定 `- [x]` 单独一行（后面什么都没有）
 * **不算**任务项。所以直接把 `[x]` 喂进去恒得 `null`。
 *
 * 补一个空格就是在还原那个位置。判定规则本身仍然只有 `tasklist.ts` 那一份
 * —— 这里不写第二份正则（两份口径会一起错，工作约定 7）。
 *
 * ## ⚠️ 为什么"lezer 认了、md-render 未必认"这件事不需要额外处理
 *
 * 实测九种写法（`- [x] foo` / `- [x]` / `- [x]foo` / `-[x] foo` / `- [x]  foo` /
 * `1. [x] a` / `- [y] a` / `- [xx] a` / `- [ ] foo`）：lezer 有没有 `TaskMarker`
 * 节点，与 md-render 有没有渲染出 `<input>`，**逐条一致、零分叉**。
 * 所以"两套解析器在任务列表边界上是否同口径"这一条是**验过的**，不是假设。
 * （这条对照属于 T9b §36 的清单。）
 */
export function taskChecked(marker: string): boolean | null {
  return matchTaskMarker(`${marker} `)?.checked ?? null;
}

/**
 * 这个 widget 该造什么。**这是本模块唯一的决策点。**
 *
 * 五档的判据各自对应一种坏法：
 *
 * * `showsSource` → 显源码。今天**没有生产者**（`livePreview.ts` 恒传 `false`），
 *   T9c 的表格 widget 是第一个。届时它的含义要重新确认一次：对表格来说，
 *   "显源码"大概不是"显示 `| a | b |`"，而是"显示可编辑表单"。
 * * `task` → 复选框。`taskChecked` 认不出来就降级成源码，**不是**当成未勾选
 *   —— 后者会凭空造出一个用户没写过的状态。
 * * 围栏 → 渲染块。**只接受恰好一块**：围栏按定义就是一个块，多于一块说明
 *   `text` 不是一段围栏（比如装饰区间算错了）。那时降级成源码，因为"把三块
 *   塞进一个 widget"是不可能的（一个 widget 一个 DOM 根）。
 * * `math-block`（`$$…$$`）→ **同一个渲染块档**。判据与围栏逐字相同（恰好一块），
 *   理由是它本来就是"一段源码换成一棵 DOM"，与围栏同形。⚠️ 它与围栏的差别在
 *   **谁把它画出来**：围栏由各自的插件挂载，块级公式由 `math` 插件挂载时
 *   才去问公式渲染器 —— 所以这一档**必须**走 `registry.mount()`，漏了的话
 *   屏幕上是一段纯文本 LaTeX（见 `create` 里 `block` 那一段）。
 * * `image` → 行内 `<img>`。**只接受恰好一个 `img`**，理由同上，只是这一档
 *   连"一个都没有"也是常见的（见下）。
 * * `math-inline` → 行内公式。**只接受"整段源码就是一段公式"** —— 判据比
 *   `image` 那一档紧，理由见下。
 * * 其余 12 个种类 → 源码。它们在 `mapping.ts` 的 `RENDER_MODES` 里本来就不是
 *   `widget` 形态，走不到这里；真走到了说明那张表与调用方分叉了，而"显源码"
 *   是唯一不会更坏的落点（不会静默丢内容）。
 *
 * ## ⚠️ `image` 为什么**必须**在拿不到解析器时降级成源码
 *
 * `![封面](assets/a.png)` 里的 `src` 是**相对路径**。编辑态的文档不是从
 * 那个目录加载的，所以 `<img src="assets/a.png">` 一定加载不出来 ——
 * 屏幕上是一颗**破图**。而"破图"与"这张图真的坏了"在用户眼里分不开。
 *
 * 所以判据不是"解析器在不在"，而是**"我们知不知道这张图在哪"**：不知道就
 * 如实显示 `![封面](assets/a.png)` 这段源码（它至少是可读、可编辑的）。
 * 这与围栏那条"造不出东西时降级成源码"是同一个立场。
 *
 * ## ⚠️ `image` 除了那一条，**一律不再多判**（这是刻意的）
 *
 * 有人会想再加两条，两条都不该加：
 *
 * * **"`src` 是空串就别画"** —— 实测 `renderDocument('![]()')` 交回的是一个
 *   `src` 为空的 `img`，而**阅读态画的就是它**。编辑态在这里多判一次，
 *   换来的不是少一张破图，而是"同一段源码在两种模式下产出不同的树"。
 *   那种分叉比一张破图难查得多（`port.test.ts` 有一条用例把这个决定钉住）。
 * * **"解析器没改动 `src`（`resolveImage(src) === src`）就别画"** —— 那会判到
 *   一个**合法**的情形上：`assetUrl` 在拿不到 Tauri 转换函数时就是原样交回
 *   （`ipc/index.test.ts` 有一条钉着它）。同样，阅读态那时也是原样。
 *
 * 一句话：**这一档只判"能不能造"，不判"造出来好不好看"** —— 后者两种模式必须同口径。
 *
 * ## ⚠️ `math-inline` 的判据为什么是"**整棵树的形状**"而不是"数出几个公式节点"
 *
 * `image` 那一档的判据是"`findAll` 数出恰好一个 `img`"——那对它是对的，因为
 * `![a](b)` 这一小段源码里**除了那张图不可能有别的东西**在渲染树上。
 * 公式不是这样：`$a$$b$` 这一段源码在渲染树里是 `p > [span("a"), text("$b$")]`，
 * `findAll` 也**恰好**数出一个行内公式节点 —— 而只把那个 `span` 挂上去，
 * `$b$` 那三个字符就**没了**。丢内容，且不报错。
 *
 * （真实现今天不会给出这种区间：`findInlineMath` 在 `$a$$b$` 上给的是
 * **两条**相邻的区间 `$a$` 与 `$b$`。但那是**另一个模块**的性质，
 * 端口这边再省掉一次检查就等于把"不丢内容"押在它身上。）
 *
 * 所以这一档问的是整个形状：**顶层只有一个元素，而它只含一个子节点、且那个
 * 子节点是行内公式**。三个条件一个不少 —— 多一个兄弟节点就意味着会被吃掉。
 */
export function widgetPlan(input: WidgetPlanInput): WidgetPlan {
  if (input.showsSource) {
    return { kind: 'source' };
  }

  if (input.kind === 'task') {
    const checked = taskChecked(input.text);
    return checked === null ? { kind: 'source' } : { kind: 'checkbox', checked };
  }

  if (input.kind === 'image') {
    if (input.resolveImage === undefined) {
      return { kind: 'source' };
    }
    const images = findAll(
      renderDocument(input.text, { resolveImage: input.resolveImage }).nodes,
      (node) => node.tag === 'img',
    );
    const only = images[0];
    if (images.length !== 1 || only === undefined) {
      return { kind: 'source' };
    }
    // ⚠️ 类名写进 `attrs`（渲染树节点上），**不是**建完元素再 `classList.add` ——
    // 替身 DOM 没有 `classList`，而写进 `attrs` 之后它是**纯数据**：
    // `port.test.ts` 不用 DOM 就能断言它。理由见 `IMAGE_WIDGET_CLASS` 的注。
    return {
      kind: 'image',
      node: { ...only, attrs: { ...only.attrs, class: IMAGE_WIDGET_CLASS } },
    };
  }

  if (input.kind === 'math-inline') {
    // 建树**不带** `MOUNT_OPTIONS`：这里只要那棵**渲染树**，不要 DOM。
    // 公式的渲染发生在 `create` 那半边（它才拿得到 `doc`），而且必须在
    // `createNode` 时同步画 —— 见本文件头注第 4 条。
    const blocks = renderDocument(input.text).nodes;
    const wrapper = blocks[0];
    if (blocks.length !== 1 || wrapper === undefined || wrapper.kind !== 'element') {
      return { kind: 'source' };
    }
    const only = wrapper.children[0];
    // ⚠️ 收窄拆成**两步**不是风格问题：`isInlineMath` 的签名是
    // `(node: RenderNode) => boolean`，**不是类型谓词** —— 写成
    // `only === undefined || !isInlineMath(only)` 一条链，TS 到下一行仍把 `only`
    // 当 `RenderNode`（联合），于是 `only.attrs` 在 `TextNode` 那一支上不成立
    // （`TS2339`）。先 `only.kind !== 'element'` 早返回，联合就塌成
    // `ElementNode` 了。
    if (wrapper.children.length !== 1 || only === undefined) {
      return { kind: 'source' };
    }
    if (only.kind !== 'element' || !isInlineMath(only)) {
      return { kind: 'source' };
    }
    return {
      kind: 'math',
      node: { ...only, attrs: { ...only.attrs, class: MATH_WIDGET_CLASS } },
    };
  }

  // ⚠️ 这三个**恰好**是 `DECORATION_SCOPES` 里作用域为 `block-replace` 的全部种类
  // （`md-editor` 的 `kinds.test.ts` 有一条判据钉住那个集合）。
  //
  // 写成列举而**不**写成 `decorationScopeOf(input.kind) === 'block-replace'`：
  // 端口要回答的是"**这几种**源码怎么变成 DOM"，而将来真出现第四种 block-replace
  // 时，它多半不该悄悄落进这一支 —— 它得先想清楚自己要不要 `registry.mount()`。
  // 列举的代价是这条清单要跟着 `DECORATION_SCOPES` 手动走，而那是**有判据兜着的**：
  // `port.test.ts` 有一条穷尽性用例把"形态表说 widget 的种类"与端口的档位对账。
  if (input.kind === 'code-fence' || input.kind === 'graph-fence' || input.kind === 'math-block') {
    // 区间一并带上：这里切出来的块会被当成"这一块的渲染结果"交回去，
    // 而调用方（装饰计划）迟早要问"这块在源码的哪儿"。
    const doc = renderDocument(input.text);
    const blocks = splitBlocks(doc.nodes, doc.blockRanges);
    const only = blocks[0];
    return blocks.length === 1 && only !== undefined
      ? { kind: 'block', block: only }
      : { kind: 'source' };
  }

  return { kind: 'source' };
}

// ---------------------------------------------------------------------------
// 组装（要 DOM）
// ---------------------------------------------------------------------------

/**
 * 造一个端口。
 *
 * @param doc 建节点用的文档。默认取全局 `document`；测试传替身
 *   （`@markdownbuddy/md-render/fake-dom`）—— 与 `md-render` 的
 *   `createNode(node, doc, options)` 同一个口径。
 * @param registry 块注册表。默认就是应用唯一那一份 `BLOCKS` —— 编辑态与阅读态
 *   共用它是**设计**（见文件头注），测试注入替身是为了不把代码高亮 / 图块引擎
 *   整条链拉进来。
 * @param resolveImage 把源码里的图片路径换成能加载的 URL。**不传就是"不知道图在哪"**
 *   —— `image` 那一档会如实降级成源码，见 `widgetPlan` 里那一段。
 *
 * ## ⚠️ `resolveImage` 为什么是**第三**个参数
 *
 * 顺序不是随意的：前两个在测试里几乎总要换（替身文档 / 间谍注册表），
 * 而第三个在应用里才给。把它写成必填会让每个只关心块挂载的用例都得写一句
 * `undefined`，那反过来鼓励有人"顺手给个恒等函数"—— 而恒等函数在编辑态
 * 意味着**每一张相对路径的图都变成破图**（正是 `widgetPlan` 那段要防的）。
 */
export function createEditorPort(
  doc: Document = document,
  registry: BlockRegistry = BLOCKS,
  resolveImage?: (src: string) => string,
): WidgetPort {
  return {
    create(input): HTMLElement {
      const plan = widgetPlan({
        kind: input.kind,
        text: input.text,
        showsSource: input.showsSource,
        ...(resolveImage === undefined ? {} : { resolveImage }),
      });

      if (plan.kind === 'checkbox') {
        // 与阅读态**同一个** `checkbox()` —— 属性表（含 `checked` / `disabled` /
        // `type` 的顺序）只有一份，那个顺序是逐字节比对 GFM 规范用的。
        return createNode(checkbox(plan.checked), doc) as unknown as HTMLElement;
      }

      if (plan.kind === 'image') {
        // 与阅读态**同一棵**渲染树节点（`renderDocument` + `resolveImage`），
        // 只是没走块注册表 —— 行内元素可以就地插进一行里，不需要 mounter。
        // ⚠️ 代价：编辑态的图**没有灯箱 / 放大按钮**（那两样是块注册表在
        // 阅读态给 image 块的）。差一个入口，不是差一张图；要补的话得先想清楚
        // "编辑态点开遮罩"与"光标"的关系。记在 `docs/04` §2.3。
        return createNode(plan.node, doc) as unknown as HTMLElement;
      }

      if (plan.kind === 'math') {
        // ⚠️ **必须**带 `MOUNT_OPTIONS`：公式是**建树时同步画**的
        // （`MountOptions.math` → `createNode` 里的 `isInlineMath` → `paintMath`）。
        // 漏掉那个参数的后果**不是**报错，而是 `createNode` 会把那个 `span` 的
        // **兜底文本**挂上去 —— 屏幕上是一段纯文本 LaTeX，而"公式没渲染"与
        // "这个公式本来就长这样"分不开（本文件头注第 4 条）。
        //
        // 与阅读态共用**同一棵**渲染树节点形状 + **同一个**挂载选项常量：
        // 公式在两种模式里走的必须是同一条渲染链，否则"同一个公式阅读态画得出、
        // 编辑态画不出"这种分叉要靠人肉对比才发现。
        return createNode(plan.node, doc, MOUNT_OPTIONS) as unknown as HTMLElement;
      }

      if (plan.kind === 'block') {
        // 与 `virtual.ts` 的 `attachBlocks` 逐字一致的两步：建树、有 mounter 才挂。
        // ⚠️ 判据是"有没有 mounter"，**不是**"重不重"（`isHeavy`）——
        // 拿 `isHeavy` 筛会抛"还没有 mounter"这种看起来像 bug 的配置错误。
        //
        // ⚠️ **块级公式这一支必须真的走到 `registry.mount()`。** `createNode` 只会
        // 把渲染树里那个 `div[data-block="math"]` 的**兜底文本**挂上去，公式是在
        // `math` 插件的 `mount()` 里才画的（它那时才去问 `MOUNT_OPTIONS.math`）。
        // 少挂一次的症状**不是**报错，而是屏幕上多出一段纯文本 LaTeX ——
        // 与"这个公式本来就长这样"分不开（`md-render` 的 `blocks.test.ts` 有一条
        // "没注入渲染器时挂载公式块**点名报错**"钉着另一头）。
        const element = createNode(plan.block.node, doc, MOUNT_OPTIONS) as unknown as HTMLElement;
        const plugin = registry.resolve(plan.block);
        if (plugin.name === 'graph' && plugin.mount) {
          // The graph renderer replaces its <pre> with a <figure>. CodeMirror
          // needs a stable widget root, and attaches it after toDOM returns.
          const host = doc.createElement('div');
          host.append(element);
          let handle: BlockHandle | undefined;
          let cancelled = false;
          queueMicrotask(() => {
            if (!cancelled) handle = registry.mount(plan.block, element);
          });
          return Object.assign(host, {
            __cancel() {
              cancelled = true;
              handle?.destroy();
            },
          });
        }
        if (plugin.mount !== undefined) {
          const handle: BlockHandle = registry.mount(plan.block, element);
          // 见文件头注第 2 条：不接这一句，`MarkdownWidget.destroy()` 就是空实现。
          (element as { __cancel?: () => void }).__cancel = (): void => {
            handle.destroy();
          };
        }
        return element;
      }

      // 降级 / `showsSource`：把源码原样显示出来。
      // 块级用 `<pre>`（换行有意义）、行内用 `<span>`（块元素塞进一行会撑坏版式）。
      // 判据复用 `md-editor` 的 `decorationScopeOf`，不在这里另写一张表。
      //
      // ⚠️ 判据是"**行内**"，而 `image` 的作用域就是 `inline` —— 所以图片降级时
      // 走的是 `<span>`。写成"`=== 'block-replace'` 才是块级"那种反向判据很容易
      // 漏掉这一支，而症状是**一张源码 `![…](…)` 把整行撑断**（`<pre>` 是块元素，
      // 插在行中间会让后面的字掉到下一行去）。
      const element = doc.createElement(decorationScopeOf(input.kind) === 'inline' ? 'span' : 'pre');
      element.textContent = input.text;
      return element;
    },
  };
}
