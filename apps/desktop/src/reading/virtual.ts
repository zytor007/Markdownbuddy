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
  type BlockHandle,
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

/** 上下占位块上的标记属性。样式挂在 `[data-spacer]` 上，不要按标签选。 */
export const SPACER_ATTR = 'data-spacer';
/** 上占位。 */
export const SPACER_TOP = 'top';
/** 下占位。 */
export const SPACER_BOTTOM = 'bottom';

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
   * 丢掉全部实测高度、回落到估算值，再把锚点摆回去。
   *
   * 用于"估算公式不变、但实测值整体作废"的场合（今天就是**容器宽度变了**：
   * 段落按新宽度重排，旧实测值全错）。哪天估算公式吃上了真实行宽，这里应该
   * 换成 `reflow` 并传新估算 —— 见 `DEFAULT_BLOCK_METRICS` 的注。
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
): VirtualDocument {
  const blocks = splitBlocks(nodes);
  const model = createHeightModel(blocks.map((block) => BLOCKS.estimateHeight(block)));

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

  /** 拆掉一批块：先 destroy 再摘节点。 */
  const detachBlocks = (indexes: readonly number[]): void => {
    for (const index of indexes) {
      handles.get(index)?.destroy();
      handles.delete(index);
      elements.get(index)?.remove();
      elements.delete(index);
    }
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
    for (const index of [...indexes].reverse()) {
      const block = blocks[index];
      if (block === undefined) {
        continue;
      }
      const element = asChildNode(createNode(block.node, doc, MOUNT_OPTIONS));
      host.insertBefore(element, elements.get(index + 1) ?? bottomSpacer);
      elements.set(index, element);

      // 判据与 `blocks.ts` 的 `mountBlocks` **逐字一致**：这个插件**有没有** mounter，
      // 而不是它"重不重"（`chart` 也是 `isHeavy` 却没有生产者，拿 `isHeavy` 筛会抛
      // "还没有 mounter" 这种看起来像 bug 的配置错误，而且出现在合法文档上）。
      if (BLOCKS.resolve(block).mount !== undefined) {
        handles.set(
          index,
          BLOCKS.mount(block, element as HTMLElement, {
            // 这一块**自己**改了高度（用户展开了折叠的代码块）：把它的实测值作废，
            // 再请调用方驱动一帧 —— 那一帧里 `measureWindow` 会重量它、并按老规矩
            // 补偿滚动位置（`applyMeasurement` 只补"整体位于锚点上方的块"，而
            // 用户刚点过的那一块必然横跨锚点，所以补偿量是 0、视口不该动）。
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
          }),
        );
      }
    }
  };

  /** 拆 / 挂，并把 `live` 推进到新窗口。 */
  const applyWindow = (window: ViewportWindow): { added: number[]; removed: number[] } => {
    const plan = planMount(live, window, model.count);
    detachBlocks(plan.remove);
    attachBlocks(plan.add);
    live = { start: window.start, end: window.end };
    return { added: [...plan.add], removed: [...plan.remove] };
  };

  /**
   * 量窗口内**还没量过**的块，回填并算补偿。返回更新后的滚动位置。
   *
   * 只量未实测的块（而不是每帧把窗口量一遍）：量高度要读布局，是这一层最贵的
   * 动作，而窗口内绝大多数块早就量过了。`isMeasured` 也顺手解决了"上一帧量到 0
   * （元素还没布局）没回填"的块 —— 它下一帧会被重量。
   */
  const measureWindow = (window: ViewportWindow, scrollTop: number): number => {
    const wanted = new Set<number>();
    for (let index = window.start; index < window.end; index += 1) {
      if (model.isMeasured(index) || !elements.has(index)) {
        continue;
      }
      wanted.add(index);
      // 算 top 差要用下一块，所以它也得读一次矩形。
      if (index + 1 < window.end && elements.has(index + 1)) {
        wanted.add(index + 1);
      }
    }
    if (wanted.size === 0) {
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
    for (const index of [...wanted].sort((a, b) => a - b)) {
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

    const first = computeViewport(model, scrollTop, viewportHeight, options);
    const actions = applyWindow(first);

    const position = measureWindow(first, scrollTop);

    // 回填改变了布局：`total()` 变了（滚动条长度），视口落在哪几块也可能变了。
    // 不重算的症状是"滚动条长度按估算走、内容按实测摆"，两者对不上且不报错。
    const settled = computeViewport(model, position, viewportHeight, options);
    if (settled.start !== first.start || settled.end !== first.end) {
      const extra = applyWindow(settled);
      actions.added.push(...extra.added);
      actions.removed.push(...extra.removed);
      // 这一轮补挂的块**不在这里量**：下一帧 `measureWindow` 会认领它们
      // （`isMeasured` 拦着已量过的，所以不会重复量）。
    }

    writeSpacers(settled);

    return {
      window: settled,
      added: actions.added,
      removed: actions.removed,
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
    for (const element of elements.values()) {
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
      detachAll();
      return restart(viewportHeight, anchor);
    },
    count: model.count,
    anchorTop(id) {
      const index = anchorBlocks.get(id);
      // `offsetOf` 自带范围守卫（越界会抛），所以这里必须先把"没有这个锚点"
      // 挡掉 —— 一个 `undefined` 传进去抛出来的 RangeError 看起来像渲染器崩了。
      return index === undefined ? null : model.offsetOf(index);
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
    },
  };
}
