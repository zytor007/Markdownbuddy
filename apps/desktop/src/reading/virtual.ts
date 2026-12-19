/**
 * 视口虚拟化的**应用层接线** —— 把 T6a 的四个纯数据模块接到真实 DOM 上。
 *
 * ## 这一层只做三件事：量、写、挂
 *
 * 所有判据都在 `@markdownbuddy/md-render` 的 `virtual/` 里：
 *
 * | 问题 | 谁回答 |
 * |---|---|
 * | 该挂哪几块、上下留多高 | `computeViewport` / `spacerHeights` |
 * | 上一帧到这一帧该拆谁、该挂谁 | `planMount` |
 * | 回填之后滚动位置要不要补、补多少 | `applyMeasurement` |
 * | 整篇重排之后锚点摆回哪里 | `readAnchor` / `anchorScrollTop` |
 *
 * 这里**不许**再算上面任何一条。写第二份的代价不是"多几行"，而是"生产里跑着
 * 一份没人测过的实现"—— 而它所有的错法都是静默的：少一块内容、滚动位置偏掉、
 * 滚动条长度不对，全都不会报错。
 *
 * ## 一帧四步，顺序是载荷性的
 *
 * ```text
 * 1. 算窗口 → 2. 拆 / 挂 → 3. 量高度 + 补偿 → 4. 用**新**模型重算窗口与占位
 * ```
 *
 * 第 4 步不能省：回填会改 `total()`，也可能改"视口落在哪几块"。少了它，滚动条
 * 长度按**估算**走、屏幕上的内容按**实测**摆 —— 两者对不上，且不报错。
 *
 * ⚠️ 第 3 步必须等第 2 步**全部插完之后**才开始：量高度会强制浏览器同步重排，
 * 边插边量等于每块重排一次（窗口 320 块 = 320 次）。先插满再一次性读，布局只算一遍。
 *
 * ## 为什么量的是"相邻两块 top 之差"，而不是元素自己的高
 *
 * `getBoundingClientRect().height` 是 **border-box**，不含外边距；而这一块在内容
 * 坐标里占的高度**包含**它与下一块之间那段空隙（段落 21px 段距、标题的上下留白
 * 全在外边距里）。
 *
 * 拿 `height` 当块高的后果是每一块都少一截：500 块的文档能少几千像素，滚动条
 * 长度直接失真 —— 而正文看起来完全正常，没人会怀疑到这里。
 *
 * 相邻 `top` 之差把（已折叠的）外边距如实算进来，才是"这一块占多少内容高度"的
 * 正确定义。窗口最后一块没有下一块可比，退回它自己的 `height`：误差是**一块的
 * 外边距**，不累积。
 *
 * ## "在 DOM 里"与"该不该现在叫引擎"是**两个**问题
 *
 * 这一层只管前者。窗口比视口大（上下各留一段 buffer），所以总有一批块在 DOM 里
 * 但看不见 —— 而引擎（mermaid / KaTeX / 图片解码）启动一次很贵，用户却可能只是
 * 飞快地滚过去。
 *
 * 后者交给注入的 `ProximityWatcher`（`proximity.ts`）：重块（`registry.isHeavy`）
 * 进窗口时**只建节点**（那就是骨架，打上 `SKELETON_ATTR`），等它离视口不到 200px
 * 再把 mounter 叫起来。两层的边界就一句话：**这一层决定"存不存在"，观察器决定
 * "什么时候初始化"**。混在一起写的话，两边都会以为自己管了另一件事。
 *
 * ⚠️ "重不重"（`isHeavy`）与"有没有 mounter"是**两个判据，都要**：
 * 拿 `isHeavy` 单独筛，遇到"契约先落、生产者后到"的块（T8c 时的 `chart` 就是这种，
 * T8d 已把它摘掉）会在合法文档上抛"还没有 mounter"这种看起来像 bug 的配置错误；
 * 而只筛 `mount` 则等于没做视口优先（每个有 mounter 的块都立刻挂）。
 *
 * ## 骨架必须**占住估算高度**
 *
 * 推迟挂载的那一块在 DOM 里是一份"半成品"（mermaid 块的源码、没画出来的公式），
 * 它自然的高度远小于渲染之后。而 `measureWindow` 会把它当普通块**实测回填**进
 * 高度模型 —— 于是模型按 86px 记、真产物挂上来是 360px。
 *
 * 回填发生在前、挂载发生在后，中间那一段里 `total()`（滚动条长度）与
 * 后面所有块的坐标都是错的：**滚过去就是跳**，而没有任何报错。
 *
 * 所以推迟时按 `estimateHeight` 写一个 `minHeight`，挂上时摘掉。这与
 * `docs/01` §4.4 的"用预估高度占位，不显示跳动的高度"是同一件事。
 * 注意这里**不需要**新的估算分支：`estimateHeight` 本来就由插件提供，
 * 新块型忘了写估算的症状（滚动时跳）与这一段是同一个 —— 见 `docs/05` 的提醒。
 *
 * ## `sync` 不碰滚动容器
 *
 * 它**读不进** `scrollTop`、也**写不出** `scrollTop` —— 两个都是参数与返回值。
 * 理由是判据要能在裸 Node 里断言（"补偿量算对了"不该只有浏览器里能验），
 * 而"把返回的 `scrollTop` 写回容器"那句话留在组件里，是**一行**、可人审。
 */

import {
  anchorScrollTop,
  applyMeasurement,
  computeViewport,
  createHeightModel,
  createNode,
  planMount,
  readAnchor,
  spacerHeights,
  splitBlocks,
  type Block,
  type BlockHandle,
  type BlockRange,
  type HeightModel,
  type LiveRange,
  type RenderNode,
  type ScrollAnchor,
  type ViewportOptions,
  type ViewportWindow,
} from '@markdownbuddy/md-render';

import { BLOCKS } from './blocks.ts';
import { closeLightbox } from './lightbox.ts';
import { MOUNT_OPTIONS } from './math.ts';
import { type ProximityWatcher } from './proximity.ts';

/** 上下占位块上的标记属性。样式挂在 `[data-spacer]` 上，不要按标签选。 */
export const SPACER_ATTR = 'data-spacer';
/** 上占位。 */
export const SPACER_TOP = 'top';
/** 下占位。 */
export const SPACER_BOTTOM = 'bottom';

/**
 * "这一块还是骨架"的标记属性 —— 只有**被推迟挂载的重块**会带上它。
 *
 * 挂上之后**必须摘掉**：留着的话 CSS 会一直把已经渲染好的块按骨架画（比如调暗），
 * 而"图渲染出来了但还是灰的"看起来像渲染失败。
 *
 * 值恒为 `'true'`：判据是"有没有这个属性"，不是它的取值。写成 `"false"` 再靠 CSS
 * 挑取值，就多了一条"值写错了但属性还在"的静默路径。
 */
export const SKELETON_ATTR = 'data-mb-skeleton';

/**
 * 视口优先调度需要的注入（§4.2）。
 *
 * 与 `ViewportOptions` 分开是**必须**的：那个类型是 `md-render` 的纯数据判据
 * （直接喂给 `computeViewport`），往里塞 DOM 侧的东西会让"判据零 DOM 依赖"
 * 这条不变量当场破掉。
 */
export interface VirtualDocumentOptions {
  /**
   * 重块的"接近视口"观察器。省略 = 重块进窗口就立刻挂（T8 之前的行为）。
   *
   * 省略不是"功能关掉了"，而是**降级路径**：裸 Node 里没有 `IntersectionObserver`
   * （`pnpm test` 就在那里跑），老 WebView 也可能没有 —— 那时候立刻挂是唯一
   * 能用的行为，而不是错误。
   */
  readonly proximity?: ProximityWatcher;
  /**
   * 顶层块源码区间（与 `nodes` 等长）。省略 = 块不带区间（`range: null`）。
   *
   * T10d 的"生成图表"要靠它拿表格的插入点；不传则那颗按钮不建（拿不到插入点）。
   */
  readonly blockRanges?: readonly (BlockRange | null)[];
  /** 表格"生成图表"的落盘通路（T10d）。省略 = 不建那颗按钮。 */
  readonly onInsertChart?: (fence: string, range: BlockRange) => void;
}


/** 一次 `sync` 做了什么 —— 全部是纯数据，测试直接断言它。 */
export interface SyncResult {
  /** 这一帧的窗口（**回填之后**重算的那一份，不是挂载前那张快照）。 */
  readonly window: ViewportWindow;
  /** 这一次新建了哪些块（升序）。 */
  readonly added: readonly number[];
  /** 这一次拆掉了哪些块（升序）。 */
  readonly removed: readonly number[];
  /**
   * 要写回容器的滚动位置；`null` = **不用写**（没有任何补偿）。
   *
   * 刻意用 `null` 而不是"把原值返回一遍"：调用方拿到 `null` 就什么都不做，
   * 而拿到一个相等的数字却去写 `scrollTop` 会在某些浏览器里打断惯性滚动。
   */
  readonly scrolledTo: number | null;
}

/** 视口挂载的控制器。 */
export interface VirtualDocument {
  /**
   * 用当前滚动位置重算窗口，并按需拆 / 挂 / 量。
   *
   * @param scrollTop      容器的 `scrollTop`。
   * @param viewportHeight 容器的 `clientHeight`。
   */
  sync(scrollTop: number, viewportHeight: number): SyncResult;
  /**
   * 整篇重排：换估算值（换文档），或换一组排版尺寸再估（宽度 / 字号变化）。
   *
   * 锚点在重排**之前**读、在重排**之后**摆回去 —— 这就是"整篇重排后不跳"。
   */
  reflow(
    scrollTop: number,
    viewportHeight: number,
    estimates: readonly number[],
  ): SyncResult;
  /**
   * 让已挂载的块按当前尺寸重新测量，再把锚点摆回去。
   *
   * 用于"估算公式不变、但实测值整体作废"的场合（今天就是**容器宽度变了**：
   * 段落按新宽度重排，旧实测值全错）。保留现有 DOM 与块句柄能让表格筛选、
   * 排序和焦点继续工作。视口之外的块仍按估算值计算。
   */
  refit(scrollTop: number, viewportHeight: number): SyncResult;
  /** 块数（诊断 / 测试）。 */
  readonly count: number;
  /**
   * 某个标题锚点在**内容坐标**里的顶边（模型坐标系；未挂载的块按估算值算）。
   *
   * 找不到这个锚点返回 `null`。拿到的值要换算成滚动位置，还得加上正文内容原点
   * 的偏移（上内边距）—— 那一段只有 DOM 侧量得出来。
   *
   * ## 为什么锚点也要从这里问
   *
   * 虚拟化之后外层有两条老路同时失效，而且**都静默**：
   *
   * * `getElementById(id)` 只找得到已经挂在 DOM 里的标题 —— 窗口外的标题不在，
   *   于是"点目录跳到第三章"没反应；
   * * 用 `getBoundingClientRect` 量标题位置，量到的只会是当前窗口里那几个，
   *   随滚动越量越少，"当前章节"于是跳错。
   *
   * 两条路要的都是同一件事："这个锚点在第几块、那一块在内容坐标里的顶边是多少"，
   * 而块号只能从渲染树上认出来（锚点 id 是写进 `attrs.id` 的，见 `slug.ts`）。
   * 所以在这一层认一次，外面只问结果。
   */
  anchorTop(id: string): number | null;
  /**
   * 某个**块**在内容坐标里的顶边（与 `anchorTop` 同一个坐标系）。
   *
   * 越界（含非整数）交回 `null`。给"跳到第几块"那条路用 —— T9d 第二批的
   * 文档内查找命中的就是**块号**，而不是锚点 id。
   *
   * ## 为什么不能只留 `anchorTop`
   *
   * 那一条的入口是**锚点 id**，而锚点 id 只挂在 `h1`–`h6` 且带 `id` 的元素块上
   * （`## 标题` 的锚点块是那个 Heading 块，`id` 在它里面的 `h2` 子节点上，
   * 见 `slug.ts`）—— 也就是说它只认标题。而查找命中的可以是任何一块：
   * 段落、代码块、表格、列表。
   *
   * ## 两者是同一个量，所以只有一份算术
   *
   * 两条入口要的都是 `model.offsetOf(index)`，实现里 `anchorTop` 直接复用
   * `blockTop`。用例（`virtual.test.ts`）钉着"同一个标题块两条路给同一个数"——
   * 而那件事**结构上**成立，因为 `anchorBlocks` 里登记的就是块号。
   */
  blockTop(index: number): number | null;
  /**
   * 某个**块**当前挂在 DOM 里的那个节点。
   *
   * 越界（含非整数）、或那一块**这一帧没挂**（窗口外、或还没挂过）交回 `null`。
   *
   * ## 给谁用
   *
   * 逐字高亮：命中落在哪一块，就要**拿那一块的节点**去挂 `Range` —— 高亮画在
   * 真实 DOM 上，而块号是虚拟化的内部坐标。不给这条通道，外面就只能拿
   * `blockTop` 自己猜节点，那是猜不对的。
   *
   * ## 为什么必须可能交回 `null`
   *
   * 虚拟化只挂窗口附近那几块 —— 命中块完全可能**此刻不在 DOM 里**（用户在
   * 查找框里回车时，正文停在别处）。那不是异常，是常态：调用方该做的是
   * "这一帧先不画，滚过去再说"，而不是自己造一个节点。
   *
   * ## 为什么是 `ChildNode` 而不是 `HTMLElement`
   *
   * 与 `elements` 表同源：顶层渲染节点未必是元素（`render.ts` 的 inline 兜底
   * 会产出裸文本块）。需要量矩形的地方自己过 `measurable`。
   */
  blockElement(index: number): ChildNode | null;
  /** Resolve a mounted node using its document-wide block index. */
  sourceRangeOf(element: Element): BlockRange | null;
  /** 高度模型（诊断 / 测试）。**不要拿它自己算窗口** —— 那是 `sync` 的事。 */
  readonly model: HeightModel;
  /**
   * 订阅"请再驱动一帧"（返回退订函数）。
   *
   * ## 为什么需要这条通道
   *
   * 有一条"内容变了、模型得跟着变"的路，`DocumentBody` 的两条触发源**都收不到**：
   * 块**自己**改了高度（今天只有一处：用户展开了折叠的代码块）。它不产生滚动事件，
   * 也不改变容器宽度。收不到的后果不是"少一次重排"，而是高度模型里那一块**下面
   * 所有块的坐标全是旧的** —— 滚过去会露出一片空白，而且没有任何报错。
   *
   * ## 为什么是"请调用方驱动"而不是控制器自己驱动
   *
   * 控制器拿不到 `scrollTop` / `clientHeight`（它只有 `host`，没有滚动容器），
   * 更不该替调用方写 `scrollTop` —— 写回去是调用方的职责（见 `SyncResult` 那段）。
   * 所以这里只说"该驱动了"，参数与写入都留在 `DocumentBody`。
   */
  onNeedsDrive(listener: () => void): () => void;
  /** 拆掉全部块与占位，并逐个 destroy。 */
  destroy(): void;
}

/** 能不能量矩形。顶层裸文本块（`render.ts` 的 inline 兜底）不参与测量。 */
function measurable(element: Node): HTMLElement | null {
  // 判据用"有没有 `getBoundingClientRect`"，不用 `instanceof`：测试替身里的节点是
  // 普通对象，`instanceof HTMLElement` 在替身上**永远为假**，那样这条判据会在
  // 真机与测试里给出不同答案（而两者都"看起来正常"）。方法与属性存在性按规范来。
  const candidate = element as Partial<HTMLElement>;
  return typeof candidate.getBoundingClientRect === 'function' ? (element as HTMLElement) : null;
}

/**
 * `createNode` 声明返回 `Node`，但它只会给出元素或文本 —— 两者都是 `ChildNode`。
 *
 * 收窄一次而不是在每个调用点 cast：`ChildNode` 才有 `remove()`，而"卸块"正是
 * 虚拟化最频繁的动作。写成形式转换（不是运行时判断），因为这里问的是一个
 * **已知会成立**的事实，不是需要防御的输入。
 */
function asChildNode(node: Node): ChildNode {
  return node as ChildNode;
}

/**
 * 把一篇渲染树**按视口**挂进容器。返回控制器。
 *
 * 与 `mountDocument` 的关系：那个是"整篇一次挂上"（窗口覆盖全文时的特例），
 * 这个是"只挂视口附近那几块"。两条路径的建树与挂块用的是同一套
 * （`createNode` + `BLOCKS.mount`），所以块内的行为（行内公式、图注、灯箱）完全一致。
 */
export function mountVirtualDocument(
  host: Element,
  nodes: readonly RenderNode[],
  doc: Document = document,
  options: ViewportOptions = {},
  virtual: VirtualDocumentOptions = {},
): VirtualDocument {
  const blocks = splitBlocks(nodes, virtual.blockRanges);
  const model = createHeightModel(blocks.map((block) => BLOCKS.estimateHeight(block)));
  const proximity = virtual.proximity ?? null;

  /**
   * 标题锚点 → 块号。
   *
   * 认的是 `h1`–`h6` 且**带 `id`** 的元素块：锚点 id 由 `slug.ts` 生成并写进
   * `attrs.id`。没有 `id` 的标题（手工构造的树里可能出现）不进这张表 —— 少了它
   * 只是"跳不过去"，多认一个不存在的锚点才会跳错地方。
   *
   * 只建一份：`anchorTop` 每次问都重扫一遍渲染树的话，滚动帧里就是 O(标题数) 的
   * 白活，而且那是**每帧**。
   */
  const anchorBlocks = new Map<string, number>();
  for (let index = 0; index < blocks.length; index += 1) {
    const node = blocks[index]?.node;
    if (node === undefined || node.kind !== 'element' || !/^h[1-6]$/.test(node.tag)) {
      continue;
    }
    const id = node.attrs['id'];
    if (id !== undefined) {
      anchorBlocks.set(id, index);
    }
  }

  // 换文档时先收掉上一份开着的灯箱：换文档不会卸载 `DocumentBody`（`nodes` 变了而已），
  // 而遮罩挂在 `document.body` 上 —— 不收就会留在屏幕上挡着新文档。幂等。
  closeLightbox(doc);

  const topSpacer = doc.createElement('div');
  const bottomSpacer = doc.createElement('div');
  topSpacer.setAttribute(SPACER_ATTR, SPACER_TOP);
  bottomSpacer.setAttribute(SPACER_ATTR, SPACER_BOTTOM);
  topSpacer.style.height = '0px';
  topSpacer.setAttribute('data-start', '');
  bottomSpacer.style.height = '0px';
  host.replaceChildren(topSpacer, bottomSpacer);

  /**
   * 已挂进 DOM 的块（下标 → 节点）。
   *
   * 存 `ChildNode` 而不是 `HTMLElement`：顶层渲染节点未必是元素 —— `render.ts` 的
   * inline 兜底分支会产出**裸文本块**，`createNode` 对它返回 `Text`。那类块要能挂、
   * 能卸（`ChildNode.remove()` 两者都有），只是**不能量矩形**（`measurable` 会挡掉）。
   */
  const elements = new Map<number, ChildNode>();
  /** 有 mounter 的块的句柄。没有 mounter 的块（段落 / 列表…）不进这里。 */
  const handles = new Map<number, BlockHandle>();
  /**
   * **推迟挂载**的重块：下标 → 它当前那个元素。
   *
   * 它同时是"这一块还是骨架"的唯一判据（值相等才算数，见 `attachBlocks` 里那段）。
   * 只存下标不存元素是不行的：同一个下标在换文档 / 换窗口之后会指向另一个节点，
   * 而观察器的回调可能在那一刻才到。
   */
  const deferred = new Map<number, ChildNode>();
  /** 上一帧挂着的区间。`null` = 还没挂过。 */
  let live: LiveRange | null = null;
  /** 等着被驱动的调用方（见 `VirtualDocument.onNeedsDrive`）。 */
  const driveListeners = new Set<() => void>();

  /**
   * 按当前模型把两个占位块的高度写对。
   *
   * **只在值真的变了才写**：外层（`DocumentBody`）用 `ResizeObserver` 感知宽度变化，
   * 而它观察的正是正文。无条件重写 `style.height` 会让"内容尺寸动过"这件事每帧
   * 都成立，回调里再同步一次 `sync` —— 自造一个观察者循环。
   */
  const writeSpacers = (window: ViewportWindow): void => {
    const spacers = spacerHeights(model, window.start, window.end);
    const top = `${spacers.top}px`;
    const bottom = `${spacers.bottom}px`;
    if (topSpacer.style.height !== top) {
      topSpacer.style.height = top;
      if (window.start === 0) topSpacer.setAttribute('data-start', '');
      else topSpacer.removeAttribute('data-start');
    }
    if (bottomSpacer.style.height !== bottom) {
      bottomSpacer.style.height = bottom;
    }
  };

  /**
   * 从宿主里按位置**回读**"哪个块是哪个元素"。
   *
   * ## 为什么必须回读（这里踩过一个静默故障）
   *
   * `registry.mount()` **可以换掉元素**：图片块的 mounter 把 `<p>` 换成 `<figure>`
   * （`image/figure.ts`），而 `elements` 里存的是换之前那个 `<p>`。
   *
   * 于是所有"拿 `elements` 里的引用去操作 DOM"的地方都会操作到一个**已经游离**的
   * 节点：把旧 `<p>` 插回 DOM（内容重复一份）、或者摘掉旧 `<p>` 而把 `<figure>`
   * 永远留在屏幕上（泄漏）。两种都不报错。
   *
   * 宿主的结构是 `[上占位, 窗口内各块…, 下占位]` —— 块在中间**连续**排列，所以
   * 用上一帧的窗口 `live` 就能把映射重新对上。每帧开头做一次，代价是窗口内一次
   * O(n) 的位置读，换来的是一条**单点**真相：`elements` 里的引用永远指向此刻
   * 真正挂在 DOM 里的那个节点。
   */
  const refreshElements = (): void => {
    // Static blocks cannot replace their own root. Keep the map populated
    // by attachBlocks instead of traversing a live HTMLCollection per frame.
    if (live && !handles.size && !deferred.size && elements.size === live.end - live.start &&
        elements.get(live.start) === host.children[1] &&
        elements.get(live.end - 1) === host.children[elements.size]) return;
    elements.clear();
    if (live === null) {
      return;
    }
    for (let offset = 0; offset < live.end - live.start; offset += 1) {
      const element = host.children[1 + offset];
      if (element === undefined) {
        // 结构被外力破坏（有人往正文里塞了节点）。剩下的下标不再可信，宁可少认几个，
        // 也不要按错误的位置把引用对上 —— 错配的引用会去操作别人的元素。
        break;
      }
      elements.set(live.start + offset, element as ChildNode);
    }
  };

  /**
   * 拆掉一批块：先 destroy 再摘节点，顺手退订"接近视口"。
   *
   * 退订不能省：`IntersectionObserver` 会**强引用**它观察的元素，而拆掉的块已经
   * 游离了 —— 不退订就是一个只增不减的泄漏；而且回调真的来了的话，那一块会被
   * 挂到一个**已经不在文档里**的节点上（渲染完也回不到屏幕上，`handles` 还被记错）。
   */
  const detachBlocks = (indexes: readonly number[]): void => {
    for (const index of indexes) {
      handles.get(index)?.destroy();
      handles.delete(index);

      const element = elements.get(index);
      elements.delete(index);
      if (element === undefined) {
        continue;
      }
      // `deferred.delete` 的返回值就是"它当时还是骨架"—— 只有那时才需要退订。
      if (deferred.delete(index)) {
        proximity?.unwatch(element as unknown as Element);
      }
      element.remove();
    }
  };

  /**
   * 真正把 mounter 叫起来。**推迟与不推迟两条路唯一的挂载入口。**
   *
   * 抽出来是因为"挂"这件事有三个必须一起做的动作：摘骨架标记、登记句柄、把
   * `onHeightChange` 接上。写两遍的话漏掉任何一个都是静默故障 —— 漏了摘标记，
   * 已经渲染好的块会被 CSS 一直当骨架画。
   *
   * 摘标记只看 `deferred` 里有没有它（不是无条件 `removeAttribute`）：没被推迟过的
   * 块本来就没有那个属性，无条件摘会给每一次重块挂载都记一条无意义的 DOM 动作。
   */
  const mountBlock = (index: number, block: Block, element: ChildNode): void => {
    const node = element as unknown as Element;
    if (deferred.delete(index)) {
      node.removeAttribute(SKELETON_ATTR);
      // 摘掉骨架占位高（见 `attachBlocks` 里那段）：真产物自己多高就是多高。
      // 留着的话，一张比估算矮的图会在下面留一段空白 —— 而"图下面多了一块白"
      // 看起来像渲染器的问题。
      (node as unknown as HTMLElement).style.minHeight = '';
    }

    handles.set(
      index,
      BLOCKS.mount(block, node as HTMLElement, {
        // 这一块**自己**改了高度（用户展开了折叠的代码块、骨架换成了真产物）：
        // 把它的实测值作废，再请调用方驱动一帧 —— 那一帧里 `measureWindow` 会
        // 重量它、并按老规矩补偿滚动位置（`applyMeasurement` 只补"整体位于锚点
        // 上方的块"，而刚变过的那一块必然横跨锚点，所以补偿量是 0、视口不该动）。
        //
        // ⚠️ **不在这里立刻重量**：此刻浏览器还没按新尺寸重排，读布局会强制一次
        // 同步重排，而且读到的可能是半路状态。作废 + 让常规那一帧去量，
        // 是复用同一条回填路径 —— 权重算法只有一份。
        onHeightChange: () => {
          model.forget(index);
          for (const listener of [...driveListeners]) {
            listener();
          }
        },
        // 块自己换了内容（今天只有一处：代码块的异步语法高亮落地）。
        //
        // ⚠️ **刻意不 `model.forget`** —— 这是它与上面那条唯一的、也是载荷性的
        // 区别。内容换了不等于高度变了：高亮只是把同一段字符切成带作用域的片段，
        // 字符数 / 行数 / 字体一个都没变（见 `blocks.ts` 里"高度这件事要分三段看"）。
        // 顺手 `forget` 的话，每画完一块代码就作废一次实测高度、再走一遍补偿，
        // 而补偿会去写 `scrollTop` —— 症状是"高亮画完的瞬间视口自己挪了一下"。
        //
        // 这一条存在的理由是**没有别的触发源**：换内容不产生滚动事件、不改容器
        // 宽度、不改字号，`DocumentBody` 那三条观察器一条都收不到。不报的话，
        // 叠在块上的高亮（`Range` 指着具体文本节点）就永远画不回来了。
        onContentChange: () => {
          for (const listener of [...driveListeners]) {
            listener();
          }
        },
        ...(virtual.onInsertChart === undefined ? {} : { onInsertChart: virtual.onInsertChart }),
      }),
    );
  };

  /**
   * 挂上一批块：**从右往左**插入，位置因此天然正确。
   *
   * 右邻的引用取 `elements.get(index + 1)`：它要么是上一帧就挂着的（已回读过，
   * 是 DOM 里真实那个节点），要么是这一轮刚插进去的；两者都没有时说明它是窗口
   * 最后一块，插到下占位之前。
   *
   * 倒序是关键：正序插入时"右邻"还没进 DOM，只能插到末尾，之后再对齐一遍 ——
   * 而"事后对齐"要拿 `elements` 里的引用去比对，那正是上一个版本踩坑的地方。
   */
  const attachBlocks = (indexes: readonly number[]): void => {
    // A jump or first paint usually replaces the entire visible range.
    // Insert contiguous static nodes together. Interactive blocks must be
    // connected before their mount hook runs, so keep the mixed path below.
    if (indexes.length > 2 && doc.defaultView && typeof doc.createDocumentFragment === 'function' &&
        indexes.every((index, i) => index === indexes[0]! + i &&
          blocks[index] && BLOCKS.resolve(blocks[index]!).mount === undefined)) {
      const fragment = doc.createDocumentFragment();
      for (const index of indexes) {
        const element = asChildNode(createNode(blocks[index]!.node, doc, MOUNT_OPTIONS));
        fragment.appendChild(element);
        elements.set(index, element);
      }
      host.insertBefore(fragment, elements.get(indexes[indexes.length - 1]! + 1) ?? bottomSpacer);
      return;
    }
    for (let cursor = indexes.length - 1; cursor >= 0; cursor -= 1) {
      const index = indexes[cursor];
      if (index === undefined) continue;
      const block = blocks[index];
      if (block === undefined) {
        continue;
      }
      const element = asChildNode(createNode(block.node, doc, MOUNT_OPTIONS));
      host.insertBefore(element, elements.get(index + 1) ?? bottomSpacer);
      elements.set(index, element);

      // 判据与 `blocks.ts` 的 `mountBlocks` **逐字一致**：这个插件**有没有** mounter，
      // 而不是它"重不重"（T8c 的 `chart` 是 `isHeavy` 却没有生产者，拿 `isHeavy` 筛
      // 会抛"还没有 mounter"这种看起来像 bug 的配置错误，而且出现在合法文档上 ——
      // T8d 摘掉了 `chart`，但这条判据顺序照旧：将来谁再加回那种插件，先 `continue`
      // 掉没有 mounter 的这一步必须在 `isHeavy` 之前）。
      if (BLOCKS.resolve(block).mount === undefined) {
        continue;
      }

      // 视口优先（§4.2）：重块进窗口**只建节点**（那就是骨架），等它离视口不到
      // 200px 再叫引擎。没注入观察器时退回"立刻挂" —— 那正是 T8 之前的行为，
      // 也是裸 Node 里唯一走得通的那条路。
      if (proximity !== null && BLOCKS.isHeavy(block)) {
        const target = element as unknown as HTMLElement;
        deferred.set(index, element);
        target.setAttribute(SKELETON_ATTR, 'true');
        // 骨架要**占住估算高度**（`docs/01` §4.4 的"用预估高度占位，不显示跳动的
        // 高度"）。不占的话，`measureWindow` 会把骨架按"源码那几行字"的身高回填进
        // 模型 —— 模型按 86px 记、真产物挂上来是 360px，而回填发生在前、挂载发生在后：
        // 那一段里滚动条长度是错的，滚过去就是跳。
        //
        // 写 `minHeight` 而不是 `height`：源码比估算还长时（一个几十行的 mermaid 块）
        // 不该把内容裁掉。
        target.style.minHeight = `${BLOCKS.estimateHeight(block)}px`;
        proximity.watch(target, () => {
          // 到这一刻之前可能已经变过：块被拆掉了、或者窗口挪走又挪回来了
          // （`elements` 里那个下标已经指着另一个节点）。只有"这个下标仍然指着
          // 这个元素"才挂 —— 否则会给一个游离的节点起渲染。
          if (deferred.get(index) !== element) {
            return;
          }
          mountBlock(index, block, element);
        });
        continue;
      }

      mountBlock(index, block, element);
    }
  };

  /** 拆 / 挂，并把 `live` 推进到新窗口。 */
  const applyWindow = (window: ViewportWindow) => {
    const plan = planMount(live, window, model.count);
    // A disjoint static window can be replaced in one DOM mutation.
    // Keep the real spacers, and never recycle an interactive block.
    if (live && plan.remove.length > 2 && plan.remove.length === elements.size &&
        !handles.size && !deferred.size && doc.defaultView && typeof host.replaceChildren === 'function' &&
        plan.add.length > 0 && plan.add.every(i => blocks[i] && BLOCKS.resolve(blocks[i]!).mount === undefined)) {
      const nodes = plan.add.map(index => asChildNode(createNode(blocks[index]!.node, doc, MOUNT_OPTIONS)));
      host.replaceChildren(topSpacer, ...nodes, bottomSpacer);
      elements.clear();
      plan.add.forEach((index, i) => elements.set(index, nodes[i]!));
    } else {
      detachBlocks(plan.remove);
      attachBlocks(plan.add);
    }
    live = window;
    return plan;
  };

  /**
   * 量窗口内**还没量过**的块，回填并算补偿。返回更新后的滚动位置。
   *
   * 只量未实测的块（而不是每帧把窗口量一遍）：量高度要读布局，是这一层最贵的
   * 动作，而窗口内绝大多数块早就量过了。`isMeasured` 也顺手解决了"上一帧量到 0
   * （元素还没布局）没回填"的块 —— 它下一帧会被重量。
   */
  const measureWindow = (window: ViewportWindow, scrollTop: number): number => {
    let wanted: Set<number> | undefined;
    for (let index = window.start; index < window.end; index += 1) {
      if (model.isMeasured(index) || !elements.has(index)) {
        continue;
      }
      wanted ??= new Set<number>();
      wanted.add(index);
      // 算 top 差要用下一块，所以它也得读一次矩形。
      if (index + 1 < window.end && elements.has(index + 1)) {
        wanted.add(index + 1);
      }
    }
    if (!wanted) {
      return scrollTop;
    }

    // 一次性读完再改模型：中间不碰 DOM，浏览器只重排一次。
    const rects = new Map<number, { top: number; height: number }>();
    for (const index of wanted) {
      const element = elements.get(index);
      const target = element === undefined ? null : measurable(element);
      if (target === null) {
        continue;
      }
      const rect = target.getBoundingClientRect();
      rects.set(index, { top: rect.top, height: rect.height });
    }

    // 从前往后：补偿是链式的，`applyMeasurement` 返回的位置要喂给下一块。
    let position = scrollTop;
    // Insertion order is ascending: we only add i and possibly i + 1.
    for (const index of wanted) {
      if (model.isMeasured(index)) {
        continue;
      }
      const current = rects.get(index);
      if (current === undefined) {
        continue;
      }

      const next = rects.get(index + 1);
      const height = next === undefined ? current.height : next.top - current.top;

      // 量不到就别回填。元素还没布局（`display: none`、刚插入还没算样式）时矩形
      // 是全 0 —— 把 0 回填进去，模型会认为这一块不占地方，补偿量随之变成一个
      // 巨大的负数，内容直接跳走。留着估算值（虽然不准）是安全的那一侧。
      if (!Number.isFinite(height) || height <= 0) {
        continue;
      }

      position = applyMeasurement(model, index, height, position).scrollTop;
    }
    return position;
  };

  /** 一帧：算窗口 → 拆挂 → 量 + 补偿 → 用**新**模型重算窗口与占位。 */
  const sync = (scrollTop: number, viewportHeight: number): SyncResult => {
    // 先把映射从 DOM 里对回来（mounter 可能换过元素，见 `refreshElements`）。
    refreshElements();

    // A disjoint jump discards the entire old buffer. Keep the visible
    // range plus two neighbours and restore overscan on the next local move.
    const jumping = live && options.buffer === 'viewport' &&
      (scrollTop > model.offsetOf(live.end) + viewportHeight ||
       scrollTop + 2 * viewportHeight < model.offsetOf(live.start));
    const windowOptions = jumping ? { ...options, buffer: 2 } : options;
    const first = computeViewport(model, scrollTop, viewportHeight, windowOptions);
    let { add, remove } = applyWindow(first);

    const position = measureWindow(first, scrollTop);

    // 回填改变了布局：`total()` 变了（滚动条长度），视口落在哪几块也可能变了。
    // 不重算的症状是"滚动条长度按估算走、内容按实测摆"，两者对不上且不报错。
    const settled = computeViewport(model, position, viewportHeight, windowOptions);
    if (settled.start !== first.start || settled.end !== first.end) {
      const extra = applyWindow(settled);
      add = add.concat(extra.add);
      remove = remove.concat(extra.remove);
      // 这一轮补挂的块**不在这里量**：下一帧 `measureWindow` 会认领它们
      // （`isMeasured` 拦着已量过的，所以不会重复量）。
    }

    writeSpacers(settled);

    return {
      window: settled,
      added: add,
      removed: remove,
      // 只有真的变了才让调用方去写 —— 写一个相同的值会打断滚动惯性。
      scrolledTo: position === scrollTop ? null : position,
    };
  };

  /** 拆光已挂的块（重排前用）。 */
  const detachAll = (): void => {
    // 同样先回读：摘掉的必须是 DOM 里**真实**那个节点，否则换过标签的块
    // （图片块）会留下一个游离的旧节点在屏幕上。
    refreshElements();
    for (const handle of handles.values()) {
      handle.destroy();
    }
    handles.clear();
    for (const [index, element] of elements) {
      if (deferred.delete(index)) {
        proximity?.unwatch(element as unknown as Element);
      }
      element.remove();
    }
    elements.clear();
    live = null;
  };

  /**
   * 重排之后：把锚点摆回去，再按当前模型重挂。
   *
   * 顺序不能反 —— 锚点必须用**旧**模型读（`readAnchor` 在 `reset` / `forgetAll`
   * **之前**调用），摆回去必须用**新**模型（`anchorScrollTop` 在之后调用）。
   * 反了不会报错：锚点会算成"第 0 块偏移 0"，也就是整篇跳回顶部。
   *
   * ⚠️ 摆回去的位置**必须放进返回值**。它不能靠"`sync` 内部会写回"：
   * `sync` 收到的是一个滚动位置参数，它只会把**补偿量**报出来；而重排后要写的是
   * **锚点的绝对位置**，两者是不同的东西。少了这一句，调用方会照 `null` 什么都不做
   * —— 屏幕上保留的还是重排前的旧像素值，而内容已经按新尺度排好了，于是整篇跳到
   * 一个谁也没打算去的锚点。
   */
  const restart = (viewportHeight: number, anchor: ScrollAnchor): SyncResult => {
    const target = anchorScrollTop(model, anchor);
    const result = sync(target, viewportHeight);
    // 若 `sync` 又产生了补偿，那它报的才是最终位置；否则就是锚点本身。
    return { ...result, scrolledTo: result.scrolledTo ?? target };
  };

  /**
   * 块号 → 它在内容坐标里的顶边；越界交回 `null`。
   *
   * ⚠️ 这道守卫**必须有**，而且理由与 `anchorTop` 那条逐字相同：`model.offsetOf`
   * 对越界下标是**抛**（范围守卫在纯数据层，`heights.ts`），而抛出来的
   * `RangeError` 在用户眼里就是"渲染器崩了"。这里的下标来自**外面**
   *（查找结果里的块号，它可能属于上一份文档），所以"越界"是一条真实的路径，
   * 不是防御性代码。
   */
  const blockTop = (index: number): number | null => {
    if (!Number.isInteger(index) || index < 0 || index >= model.count) {
      return null;
    }
    return model.offsetOf(index);
  };

  /**
   * 块号 → 它此刻挂在 DOM 里的那个节点；越界或**没挂**交回 `null`。
   *
   * ## 为什么这里**没有**守卫（而 `blockTop` 必须有）
   *
   * `blockTop` 那道守卫挡的是 `model.offsetOf` 的**抛** —— 没有它就漏一个
   * `RangeError` 给用户。这里没有可抛的东西：`elements` 是一张 `Map`，`get` 对
   * 任何不存在的键（含 `-1`、`1.5`、`NaN`）都返回 `undefined`，`?? null` 之后
   * 与"先判范围再取"**逐字节相同**。加一道守卫等于加一段**等价突变** —— 拿掉它
   * 全部用例照样绿，于是它既挡不住将来真出问题的那次改动，又让突变报告多一条噪声。
   *
   * 越界与"窗口外"对外是**同一个答案**（`null`），这正是这条通道要的形状：
   * 两者对调用方都只是"这一帧画不了"，没有可区分之处。
   *
   * ## 为什么直接读 `elements` 而不另建索引
   *
   * 那张表的注释写着它的引用"永远指向此刻真正挂在 DOM 里的那个节点"
   * （`refreshElements` 每次都重建），所以它**已经**是这条查询要的真相 ——
   * 多存一份只会多一处不同步的地方。骨架也在表里（`attachBlocks` 先 `set` 再
   * 判要不要推迟），所以重块问得出节点，只是内容还没填。
   */
  const blockElement = (index: number): ChildNode | null => elements.get(index) ?? null;

  return {
    sync,
    reflow(scrollTop, viewportHeight, estimates) {
      const anchor = readAnchor(model, scrollTop);
      model.reset(estimates);
      detachAll();
      return restart(viewportHeight, anchor);
    },
    refit(scrollTop, viewportHeight) {
      const anchor = readAnchor(model, scrollTop);
      model.forgetAll();
      // The document has not changed. Re-measure the live nodes in place so
      // resizing keeps focus, text selection, table filters and sort order.
      // sync() still removes blocks that leave the new viewport.
      return restart(viewportHeight, anchor);
    },
    count: model.count,
    anchorTop(id) {
      const index = anchorBlocks.get(id);
      // 先把"没有这个锚点"挡掉，再把块号交给同一条守卫 —— 一个 `undefined`
      // 传进去抛出来的 RangeError 看起来像渲染器崩了。
      return index === undefined ? null : blockTop(index);
    },
    blockTop,
    blockElement,
    sourceRangeOf(element) {
      for (const [index, mounted] of elements) {
        if (mounted === element) return blocks[index]?.range ?? null;
      }
      return null;
    },
    get model() {
      return model;
    },
    onNeedsDrive(listener) {
      driveListeners.add(listener);
      return () => {
        driveListeners.delete(listener);
      };
    },
    destroy() {
      detachAll();
      host.replaceChildren();
      // 拆干净之后不该再有人叫我们驱动：留着监听的话，一个迟到的通知会让
      // `sync` 往**已经被清空的宿主**里重新挂回内容（宿主已不属于我们）。
      // 调用方那边也会退订（同一个集合两个出口都能收），这里是兜底。
      driveListeners.clear();
      // 观察器是**注入**的，但它的生命周期归这里：调用方（`DocumentBody`）为
      // 每个文档建一个，而这个控制器就是那个文档。不 disconnect 的话，
      // 一只观察器会一直活着，且强引用着所有被观察过的元素。
      proximity?.disconnect();
      deferred.clear();
    },
  };
}
