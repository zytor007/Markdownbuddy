/**
 * 图形 Viewer —— 点一下把图放大到铺满窗口，可缩放、可平移。
 *
 * ## 这是全包**第九处**碰 DOM 的地方
 *
 * 前八处的口径在这里全部沿用：**只碰传进来的元素**（要建节点就 `el.ownerDocument`），
 * 判定与算术不在这里（它们在 `graph/zoom.ts`，纯数据、裸 Node 可跑）。
 *
 * ## 它是**文档级**的，不是块级的
 *
 * 与 `image/lightbox.ts` 逐字同源：一个文档里同时只能有一个 Viewer。两块图各带一个
 * 自己的遮罩，用户就会看到两层叠着的半透明黑，按一次 Esc 只关掉上面那层 ——
 * 而"还剩一层"这件事没有任何报错。
 *
 * 所以这个模块交出来的是一个**控制器**，由调用方按文档记住它
 * （`apps/desktop` 的 `graphViewer.ts` 用 `WeakMap` 办这件事）。
 *
 * ## 遮罩结构（CSS 与测试都按它找）
 *
 * ```html
 * <div data-graph-viewer="open" role="dialog" aria-modal="true" tabindex="-1">
 *   <div data-graph-viewer-bar>
 *     <button data-graph-action="zoom-out">…</button>
 *     <button data-graph-action="zoom-in">…</button>
 *     <button data-graph-action="fit">…</button>
 *     <button data-graph-action="actual">…</button>
 *     <button data-graph-action="close">…</button>
 *   </div>
 *   <div data-graph-viewer-stage><svg …></svg></div>
 * </div>
 * ```
 *
 * ## `transform` 写在**产物**上，不写在舞台上
 *
 * 这一条是**载荷性**的，不是洁癖。舞台是"容器"（量它得到可见区尺寸、量它得到
 * 手势锚点的原点），而 `transform` 是"内容"的位移与缩放。把两者放在同一个元素上，
 * 症状是一串**看起来像别的问题**的故障：
 *
 * * `getBoundingClientRect()` 返回的是**变换之后**的矩形。舞台被 `scale(2)` 之后
 *   它自己的矩形也变成 2 倍 —— 于是"容器"看起来和图一起长大。`fitGraphView`
 *   拿放大后的容器再算比例 ⇒ **正反馈**：每点一次"适应窗口"就再放大一档，
 *   直到顶到 8× 上限（而控制条上显示的倍率每一步都是"对的"）。
 * * `anchorAt` 用的是舞台矩形的 `left` / `top`，而那里面含了 `translate(x, y)`
 *   —— 平移过之后"围绕光标缩放"会偏掉，偏多少取决于当前位移。
 *
 * 所以这里有一条不变量：**被变换的元素（产物）不是被测量的元素（舞台）**。
 * 舞台的 CSS 只负责"给它一个确定的可见区"（`overflow: hidden` + `position: relative`），
 * 产物 `position: absolute; top: 0; left: 0` 钉在它的左上角 —— 于是
 * `graph/zoom.ts` 的坐标约定（"内容盒左上角相对容器左上角的位移"）在**结构上**成立，
 * 不靠算术去还原。CSS 侧那条 `transform-origin: 0 0` 由 `apps/desktop` 的
 * 样式门禁钉住（见 `graph/zoom.ts` 的 `graphTransform`）。
 *
 * ## 为什么**不**用 `querySelectorAll` / `getAttribute`
 *
 * 事件处理是**逐个按钮**注册的（建的时候就把动作闭进回调里），焦点环也直接持有
 * 那几个按钮的引用。两处都避开了"从 DOM 里读回我是谁"这条路，于是：
 *
 * * 不必依赖 `querySelectorAll` / `getAttribute` 这类**读** DOM 的 API
 *   —— 测试替身刻意只实现了生产代码真正用到的那几个（它不解析 HTML、也不做选择器）；
 * * 焦点环是 O(1) 的数组查找，而不是每按一次 Tab 扫一遍子树。
 *
 * ## 为什么**不**把"点背景关闭"也做上
 *
 * 灯箱有这一条（`image/lightbox.ts`），这里**刻意没有**：遮罩上的指针按下是
 * **拖拽平移**的开始。把两者混在一起，症状是"拖了一下又松开，Viewer 就没了" ——
 * 而用户以为自己只是挪了一下图。关闭只有两条路：`Esc` 与关闭按钮。
 *
 * ## 滚轮监听必须 `passive: false`
 *
 * Viewer 打开时页面**不该**跟着滚（用户是在缩放图，不是在翻文档）。所以滚轮处理器
 * 里要 `preventDefault()`，而它只有在**非** passive 的监听上才生效 ——
 * 忘了写的话浏览器会忽略它（整个页面跟着一起滚），控制台只留一句警告，
 * 功能上"看起来"还是对的。`fake-dom` 会把注册时的 `passive` 记进 log，
 * 所以这一条在断言里是看得见的。
 *
 * ## 视图状态在 `close()` 时**清掉**
 *
 * 不清的话，症状是"打开第二张图时它莫名其妙是放大的" —— 而第一张图完全正常，
 * 于是没人会怀疑到"上一次的视图被带过来了"。
 */

import { type GraphSvgParser } from './paint.ts';
import {
  clampGraphView,
  fitGraphView,
  graphTransform,
  IDENTITY_GRAPH_VIEW,
  normalizeGraphSize,
  panGraphView,
  resetGraphView,
  zoomGraphView,
  type GraphSize,
  type GraphView,
} from './zoom.ts';

/** 遮罩元素的标记属性。CSS 与测试都按它找遮罩。 */
export const GRAPH_VIEWER_ATTR = 'data-graph-viewer';

/**
 * `GRAPH_VIEWER_ATTR` 的值。固定是 `open` —— **没有 `closed` 这个值**：
 * 关闭后遮罩整个从文档里摘掉（与灯箱同一条约定）。
 */
export const GRAPH_VIEWER_OPEN = 'open';

/**
 * 缩放舞台（**容器**）。`transform` **不**写在这里 —— 写在产物上（见文件头
 * "被变换的元素不是被测量的元素"）。
 */
export const GRAPH_VIEWER_STAGE_ATTR = 'data-graph-viewer-stage';

/** 控制条容器。 */
export const GRAPH_VIEWER_BAR_ATTR = 'data-graph-viewer-bar';

/**
 * 按钮上的动作标记。
 *
 * ⚠️ 事件处理**不靠**读这个属性（理由见文件头），它的消费者是 **CSS 与测试** ——
 * 而测试正是靠它把"哪个按钮是哪个动作"认出来的。
 */
export const GRAPH_VIEWER_ACTION_ATTR = 'data-graph-action';

/**
 * 打开时若用户要求"减少动态效果"，遮罩上会多这个属性，CSS 据此关掉过渡。
 *
 * 只在 `open()` 那一刻判定一次：这是"打开一个遮罩"的时长，中途改系统设置的概率
 * 远小于为它常驻一只 `matchMedia` 监听的代价。真需要跟着变时再加。
 */
export const GRAPH_VIEWER_REDUCED_MOTION_ATTR = 'data-graph-reduced-motion';

/** 关闭。 */
export const GRAPH_ACTION_CLOSE = 'close';
/** 适应窗口（撑满）。 */
export const GRAPH_ACTION_FIT = 'fit';
/** 100%（`scale = 1`，居中）。 */
export const GRAPH_ACTION_ACTUAL = 'actual';
/** 放大一档。 */
export const GRAPH_ACTION_ZOOM_IN = 'zoom-in';
/** 缩小一档。 */
export const GRAPH_ACTION_ZOOM_OUT = 'zoom-out';

/** 点一次按钮的缩放倍率。 */
export const GRAPH_ZOOM_STEP = 1.25;

/** 滚轮一格的缩放倍率（与 `docs/02` §4.5 的口径一致）。 */
export const GRAPH_WHEEL_STEP = 1.1;

/**
 * 界面文案。
 *
 * **必填**，与 `graph/paint.ts` 的 `translate` 同一个立场：`md-render` 不产出
 * 用户可见的文字，T12 加语言表时**不必再改这一层**。
 */
export interface GraphViewerLabels {
  /** 关闭按钮。 */
  readonly close: string;
  /** 适应窗口按钮。 */
  readonly fit: string;
  /** 100% 按钮。 */
  readonly actual: string;
  /** 放大按钮。 */
  readonly zoomIn: string;
  /** 缩小按钮。 */
  readonly zoomOut: string;
}

/** 要显示什么。刻意只带三样 —— Viewer 不认识渲染树，也不认识块。 */
export interface GraphViewerPayload {
  /**
   * 产物的**原始 SVG 字符串**，不是节点。
   *
   * ⚠️ 传字符串而不是元素是本模块的一条硬约定：DOM 的 `append` 是**移动**语义，
   * 把正文里那个 `<svg>` 节点挂进遮罩，它会**从正文消失** —— 用户关掉 Viewer
   * 之后那块图再也回不来，而整个过程不报错。传字符串、在这里重新解析一份，
   * 就没有这个可能（代价是多解析一次，相对于渲染一张图可以忽略）。
   */
  readonly svg: string;
  /** 内容的固有尺寸（`readViewBox` 的产物）。`{0,0}` = 读不出来，退回 100% 居中。 */
  readonly content: GraphSize;
  /** 无障碍名称（这块图是什么）。 */
  readonly label: string;
}

/** 造 Viewer 需要的东西。 */
export interface GraphViewerOptions {
  /**
   * SVG 字符串 → 节点。**复用第八条边界的注入**（`graph/paint.ts` 的 `parseSvg`）：
   * 真机是 `DOMParser` + `importNode`，测试给受控替身。
   *
   * 与正文那条路用**同一个**实现是有意的：两处解析出不同的东西（一处成功一处失败）
   * 只会让人怀疑"到底哪份产物是对的"。
   */
  readonly parseSvg: GraphSvgParser;
  /** 界面文案。 */
  readonly labels: GraphViewerLabels;
  /**
   * 用户是否要求"减少动态效果"。省略 = 不要求。
   *
   * 注入而不是读 `matchMedia`：`md-render` 的其余部分一条全局都不读
   * （`registry.test.ts` 的 DOM 哨兵守着这条），而且注入之后两个分支都能被断言。
   */
  readonly prefersReducedMotion?: () => boolean;
}

/** 一个文档一个的 Viewer 控制器。 */
export interface GraphViewer {
  /** 打开（或换一张图）。已经开着时**只换图**，不重造遮罩。 */
  open(payload: GraphViewerPayload): void;
  /** 关闭。**幂等**：没开着的时候什么都不做。 */
  close(): void;
  isOpen(): boolean;
  /**
   * 当前视图状态。关着的时候是中性视图。
   *
   * 给断言用的出口：`transform` 字符串是"写进 DOM 的东西"，
   * 而这个是"它应该等于什么" —— 两者由 `graphTransform` 联系着，
   * 于是"DOM 里的 `transform` 与视图状态一致"这条性质可以被断言。
   */
  view(): GraphView;
}

/**
 * 造一个 Viewer，遮罩挂在 `root` 里。
 *
 * 传的是**父元素**而不是 `document`（与灯箱同款）：`md-render` 的其余部分
 * 一条全局 `document` 都不读，这里也不破例。`root.ownerDocument` 已经把文档给了。
 */
export function createGraphViewer(root: Element, options: GraphViewerOptions): GraphViewer {
  const doc = root.ownerDocument;
  const { parseSvg, labels } = options;
  const reducedMotion = options.prefersReducedMotion ?? ((): boolean => false);

  let overlay: HTMLElement | null = null;
  let stage: HTMLElement | null = null;
  /**
   * 产物那个 `<svg>` —— **`transform` 的唯一去处**。
   *
   * 与 `stage` 分开持有是这一层最重要的一个区分：舞台是"容器"（量它得到可见区
   * 与手势原点），产物是"内容"（变换它）。合成一个的话，量容器就会量到变换之后
   * 的矩形 —— 后果见文件头那一节。
   */
  let artwork: Element | null = null;
  /** 控制条上那几个按钮，按 Tab 顺序。焦点环直接用它，不扫 DOM（见文件头）。 */
  let stops: readonly HTMLElement[] = [];
  /** 打开之前焦点在谁身上 —— 关闭时还给它。 */
  let previouslyFocused: HTMLElement | null = null;
  /** 视图状态。`null` = 没开着。 */
  let view: GraphView | null = null;
  /** 内容的固有尺寸。关着的时候是 0×0。 */
  let content: GraphSize = { width: 0, height: 0 };
  /**
   * 拖拽中的起点。存的是**按下那一刻的视图**，不是"上一帧的视图" ——
   * 平移量按"总位移"算而不是逐帧累加：累加会把每一帧的取整误差攒起来，
   * 拖得越久图与指针越对不上，而松手之后也回不去。
   */
  let drag: { readonly x: number; readonly y: number; readonly view: GraphView } | null = null;

  /**
   * 舞台的当前尺寸（**可见区**，不是内容尺寸）。**每次现读**：遮罩可能被窗口缩放
   * 改过大小。
   *
   * 读舞台而不是读产物：产物是那个被 `scale` 的元素，量它得到的是"图现在有多大"
   * —— 而 `clampGraphView` / `fitGraphView` 要的恰恰是"窗口有多大"。
   */
  function containerSize(): GraphSize {
    const box = stage;
    if (box === null) {
      return { width: 0, height: 0 };
    }
    const rect = box.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  /** 视口坐标 → 舞台内的坐标（缩放锚点要的是后者）。 */
  function anchorAt(x: number, y: number): { readonly x: number; readonly y: number } {
    const box = stage;
    if (box === null) {
      return { x, y };
    }
    // 舞台**没有** `transform`，所以它的矩形就是它自己的矩形：`left` / `top` 直接
    // 就是容器原点。这正是"变换写在产物上"换来的东西 —— 写在舞台上的话，
    // 这里还得把当前位移减回去，而那个还原式在 `transform-origin` 改动时会静默失效。
    const rect = box.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  }

  /** 把视图状态写成 `transform`。**全模块唯一的写入口**（写在产物上）。 */
  function write(): void {
    const target = artwork;
    const state = view;
    if (target === null || state === null) {
      return;
    }
    (target as unknown as HTMLElement).style.transform = graphTransform(state);
  }

  /** 夹取之后落下并写出去。所有改动都走这里，于是"DOM 里的值 = 视图状态"。 */
  function apply(next: GraphView): void {
    view = clampGraphView(next, containerSize(), content);
    write();
  }

  function fit(): void {
    apply(fitGraphView(containerSize(), content));
  }

  function actual(): void {
    apply(resetGraphView(containerSize(), content));
  }

  function zoomBy(factor: number, anchor?: { readonly x: number; readonly y: number }): void {
    apply(zoomGraphView(view ?? IDENTITY_GRAPH_VIEW, factor, containerSize(), content, anchor));
  }

  function buildButton(action: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = doc.createElement('button');
    // `type="button"` 是必须的：默认是 `submit`，而遮罩万一将来落进一个 `<form>` 里，
    // 点一下就会提交表单并刷新页面 —— 那看起来像"应用崩了"。
    button.setAttribute('type', 'button');
    button.setAttribute(GRAPH_VIEWER_ACTION_ATTR, action);
    button.setAttribute('aria-label', label);
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function buildBar(): HTMLElement {
    const bar = doc.createElement('div');
    bar.setAttribute(GRAPH_VIEWER_BAR_ATTR, 'true');

    const built = [
      buildButton(GRAPH_ACTION_ZOOM_OUT, labels.zoomOut, () => {
        zoomBy(1 / GRAPH_ZOOM_STEP);
      }),
      buildButton(GRAPH_ACTION_ZOOM_IN, labels.zoomIn, () => {
        zoomBy(GRAPH_ZOOM_STEP);
      }),
      buildButton(GRAPH_ACTION_FIT, labels.fit, fit),
      buildButton(GRAPH_ACTION_ACTUAL, labels.actual, actual),
      buildButton(GRAPH_ACTION_CLOSE, labels.close, close),
    ];

    stops = built;
    for (const button of built) {
      bar.append(button);
    }
    return bar;
  }

  /**
   * 解析出这一份产物，并打上无障碍标记。
   *
   * `parseSvg` 交回 `null` 时**抛**：调用方只在**正文那块已经渲染成功**之后才会
   * 打开 Viewer —— 同一份字符串刚刚解析成功过一次。再解析失败说明注入的解析器
   * 与上一处不一致（或者文档环境换了），属于程序错误。当场炸，而不是挂一块空舞台：
   * 空舞台在界面上只是"图没显示出来"，与"引擎没渲染出来"分不开。
   */
  function parseStageSvg(payload: GraphViewerPayload): Element {
    const svg = parseSvg(payload.svg, doc);
    if (svg === null) {
      throw new Error(
        'Viewer 拿到的 SVG 解析不出元素 —— 注入的 parseSvg 必须与正文那条路' +
          '（graph/paint.ts 的同一项注入）给出同样的结果。',
      );
    }
    // `role="img"` + `aria-label`：屏幕阅读器把整张图当一个对象读，
    // 而不是去念里面几十个 `<path>`。
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', payload.label);

    // 把产物的**显示尺寸**钉成它的固有尺寸（`readViewBox` 读出来的那个）。
    //
    // 不钉的话两边会分叉，而且分叉得很难看出来：`zoom.ts` 里的"内容盒尺寸"就是
    // `content`，而引擎的产物自带 `width="100%"` —— 浏览器会让它铺满舞台宽度。
    // 于是 `fitGraphView` 按 viewBox 算出一个比例、又叠在"已经铺满"的渲染尺寸上，
    // "适应窗口"与"原始大小"都会偏；而**倍率读数仍然是对的**（那是状态机给的）。
    //
    // 钉成 viewBox 尺寸之后，"100%" 才真的是"1 个 viewBox 单位 = 1px"。
    // 尺寸读不出来（没 viewBox）时**什么都不设**：设成 0 会让图整个消失，
    // 而那种情况下 `fitGraphView` 本来就退回"100% 居中"（明确的降级形态）。
    const size = normalizeGraphSize(payload.content);
    if (size.width > 0 && size.height > 0) {
      svg.setAttribute('width', String(size.width));
      svg.setAttribute('height', String(size.height));
    }
    return svg;
  }

  /** 造舞台：一个**容器**盒子，产物钉在它的左上角。 */
  function buildStage(svg: Element): HTMLElement {
    const box = doc.createElement('div');
    box.setAttribute(GRAPH_VIEWER_STAGE_ATTR, 'true');
    box.append(svg);
    artwork = svg;
    return box;
  }

  /**
   * 换图（遮罩已经开着时走这条）。
   *
   * 走 `replaceChildren` 而不是"改一下 `src`"那类原地更新：产物是整棵 SVG 子树，
   * 换掉它是唯一的正确做法。顺带保证了"换图之后舞台上**只有**一张图"——
   * 追加的话旧图还留在下面，叠着两层，看起来像渲染重影。
   */
  function replaceContent(payload: GraphViewerPayload): void {
    const box = stage;
    if (box === null) {
      return;
    }
    const svg = parseStageSvg(payload);
    box.replaceChildren(svg);
    // 换图 = 换产物，`transform` 的去处跟着换。漏了这一句的话，换图之后
    // 缩放会写在**已经游离**的那个旧 `<svg>` 上：屏幕上那张图一动不动，
    // 而 `style.transform` 里读出来的值每一次都是对的。
    artwork = svg;
    content = normalizeGraphSize(payload.content);
    // 换图之后**重新适应窗口**：上一张图的缩放倍率对新图没有意义。
    fit();
  }

  function buildOverlay(payload: GraphViewerPayload): HTMLElement {
    const backdrop = doc.createElement('div');
    backdrop.setAttribute(GRAPH_VIEWER_ATTR, GRAPH_VIEWER_OPEN);
    // `role` / `aria-modal` 让屏幕阅读器把遮罩当成模态对话框：外面的内容不再被读。
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    // 遮罩自己必须可聚焦，否则打开时焦点仍留在正文里 —— 于是 Tab 会把用户
    // 带到遮罩**后面**的链接上（视觉上被盖住，焦点却在那儿）。
    backdrop.setAttribute('tabindex', '-1');
    if (reducedMotion()) {
      backdrop.setAttribute(GRAPH_VIEWER_REDUCED_MOTION_ATTR, 'true');
    }

    const box = buildStage(parseStageSvg(payload));
    stage = box;
    backdrop.append(buildBar(), box);
    return backdrop;
  }

  /** 摘掉拖拽期的文档级监听。**幂等**。 */
  function endDrag(): void {
    drag = null;
    doc.removeEventListener('pointermove', onPointerMove);
    doc.removeEventListener('pointerup', onPointerUp);
  }

  function close(): void {
    const box = overlay;
    if (box === null) {
      return;
    }
    // 先清状态再看别的：`box.remove()` 会触发 DOM 变更，中间万一有人回头调
    // `isOpen()`，它必须是"已经关了"。
    overlay = null;
    stage = null;
    artwork = null;
    stops = [];
    // 视图状态一并清掉：下一次打开是另一张图（见文件头"视图状态在 close 时清掉"）。
    view = null;
    content = { width: 0, height: 0 };
    endDrag();

    box.removeEventListener('wheel', onWheel);
    box.removeEventListener('pointerdown', onPointerDown);
    doc.removeEventListener('keydown', onKeydown);
    box.remove();

    // 焦点还给打开它的那个元素。游离节点上 `focus()` 是**空操作**（规范如此），
    // 所以不必先判断"它还在不在文档里" —— 那个判断反而会漏掉"元素还在但不可聚焦"。
    const back = previouslyFocused;
    previouslyFocused = null;
    back?.focus();
  }

  function open(payload: GraphViewerPayload): void {
    const existing = overlay;
    if (existing !== null) {
      replaceContent(payload);
      return;
    }

    // 与灯箱同款：`document.activeElement` 的静态类型是 `Element | null`，
    // 而"还焦点"要的 `focus()` 是 `HTMLElement` 的成员 —— 收窄一次。
    // 用 cast 而不是 `instanceof HTMLElement`：替身 DOM 里没有这个构造器。
    previouslyFocused = doc.activeElement as HTMLElement | null;
    content = normalizeGraphSize(payload.content);

    const created = buildOverlay(payload);
    overlay = created;

    // ⚠️ 滚轮那一条必须 `{ passive: false }` —— 理由见文件头。
    created.addEventListener('wheel', onWheel, { passive: false });
    created.addEventListener('pointerdown', onPointerDown);
    root.append(created);
    // 顺序不能反：`focus()` 对**还没进文档**的节点无效。
    created.focus();
    doc.addEventListener('keydown', onKeydown);

    // 打开即"适应窗口"：用户点的是"把这张图放大看"，先让他看到完整的图。
    // 必须排在 `root.append` **之后** —— 舞台要有布局才有尺寸可量。
    fit();
  }

  /**
   * 滚轮缩放。
   *
   * `preventDefault()` 在这里是**功能**，不是防抖：Viewer 打开时页面不该跟着滚。
   * `deltaY === 0`（横向滚轮 / 触控板的两指横滑）直接返回 —— 不判的话
   * `deltaY < 0` 为假，会走成"缩小"，于是横向滑一下图就缩一档。
   */
  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    if (event.deltaY === 0) {
      return;
    }
    const factor = event.deltaY < 0 ? GRAPH_WHEEL_STEP : 1 / GRAPH_WHEEL_STEP;
    zoomBy(factor, anchorAt(event.clientX, event.clientY));
  }

  function onPointerDown(event: PointerEvent): void {
    const state = view;
    if (state === null) {
      return;
    }
    // 阻止原生拖拽（图里选中的文字、`<image>` 的默认拖动）—— 不阻止的话
    // 拖到一半会变成浏览器自己的拖放，`pointermove` 收不到，图卡在半路。
    event.preventDefault();
    drag = { x: event.clientX, y: event.clientY, view: state };
    // 监听挂在**文档**上：指针拖出舞台之后还要继续收得到（真机上很常见）。
    doc.addEventListener('pointermove', onPointerMove);
    doc.addEventListener('pointerup', onPointerUp);
  }

  function onPointerMove(event: PointerEvent): void {
    const started = drag;
    if (started === null) {
      return;
    }
    event.preventDefault();
    apply(
      panGraphView(
        started.view,
        event.clientX - started.x,
        event.clientY - started.y,
        containerSize(),
        content,
      ),
    );
  }

  function onPointerUp(): void {
    endDrag();
  }

  /**
   * 键盘：`Escape` 关闭；`Tab` 在遮罩内循环。
   *
   * 监听挂在**文档**上而不是遮罩上（与灯箱同款）：键盘事件的目标是当前聚焦的元素，
   * 而焦点虽然默认在遮罩上，用户完全可能点到别处去。挂在遮罩上等于赌"焦点一定在我这儿"。
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }

    const ring = stops;
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }

    const active = doc.activeElement as HTMLElement | null;
    const index = active === null ? -1 : ring.indexOf(active);
    const forward = event.shiftKey !== true;

    let next: HTMLElement;
    if (index < 0) {
      // 焦点不在遮罩里（或落在遮罩本身那个 `tabindex="-1"` 上）→ 拉回环里。
      next = forward ? first : last;
    } else if (forward && index === ring.length - 1) {
      next = first;
    } else if (!forward && index === 0) {
      next = last;
    } else {
      // 中间位置：让浏览器自己走，别抢它的活。
      return;
    }

    event.preventDefault();
    next.focus();
  }

  return {
    open,
    close,
    isOpen: () => overlay !== null,
    view: () => view ?? IDENTITY_GRAPH_VIEW,
  };
}
