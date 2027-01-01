/**
 * 正文区域。
 *
 * 这个组件把五件事收在一个地方，因为它们互相依赖、分开写反而更绕：
 *
 * 1. **按视口挂载渲染树**。走 `mountVirtualDocument` 直接操作 DOM，而不是把节点
 *    交给 React 渲染。理由见 `md-render/README.md`：块级虚拟化要由渲染器自己决定
 *    挂载时机，正文一旦进了 React 协调器，那件事就做不成了。React 管外壳，
 *    渲染器管正文 —— 分工在这儿划清。**只有视口附近那几块真的在 DOM 里**，
 *    文档再长，节点数也是有界的。
 *
 * 2. **驱动虚拟化**。滚动时把 `scrollTop` / `clientHeight` 交给控制器，并把
 *    它算出的补偿**写回**滚动容器（那一行赋值是这一层唯一的算术职责，别的都在
 *    `virtual.ts` 与 `md-render` 的纯数据模块里）。
 *
 * 3. **报告阅读位置**。滚动事件的频率是每帧好几次，所以用 rAF 合并、
 *    并且只在数值真的变了才写 store（`setProgress` 里有阈值判断）。
 *
 * 4. **拦截外链**。渲染器只负责把"这是外链"标出来（`data-external`），
 *    怎么处理是外壳的事。不拦的话，点一个 https 链接会让 WebView
 *    直接导航走 —— 应用整个消失，只剩一个网页。
 *
 * 5. **报告"点了表格里的哪一格"**（T9c 第六批）。翻译成源码坐标那一段在
 *    `reading/table/click.ts`（判据在替身 DOM 上跑），这里只挂监听。
 *    它只**报告**，不切档 —— 切档是用户的动作。
 *
 * 6. **跳到查找命中的那一块**（T9d 第二批），并把它**画出来**（第三批）。
 *    查找给的是**块号 + 块内码点区间**；定位走 `controller.blockTop`（与大纲
 *    那条路共用 `revealModelTop`），画高亮走 `controller.blockElement` +
 *    `reading/find-paint.ts`。
 *
 *    ⚠️ 这两件事读的是**两个不同的输入**，而它们的分工是载荷性的：
 *
 *    | prop | 说什么 | 什么时候 |
 *    |---|---|---|
 *    | `findTarget` | "**现在**滚到这一处" | 一次（消费完就清） |
 *    | `findSpot` | "当前这一处**是**它，一直画着" | 持久（关栏 / 查不到就是 `null`） |
 *
 *    逐字高亮画在真实 DOM 上，而虚拟化会反复把块摘掉再挂回来 —— 每挂回来一次
 *    高亮就得重画一次，所以那一件事**不能**挂在一次性的 `findTarget` 上。
 *    反过来，跳转**不能**读 `findSpot`：它常在，于是每次重解析（`nodes` 一变）
 *    都会重跑一次定位 —— 症状是"切回来，视口自己跳了一下"。
 *
 * 7. **跟着块的重挂把高亮补回去**（T9d 第三批）。`drive()` 末尾调一次
 *    `paintFind`，所以滚动帧里那一处高亮永远跟着块走。重画很便宜
 *    （只遍历命中那一块），而**缓存"上次画的还是同一个节点"是错的** ——
 *    见 `reading/find-paint.ts` 里"刻意不做短路"那段。
 *
 * 8. **重解析之后把视口摆回"同一块"**（T14 第十批）。`scrollTop` 是**像素**，
 *    而它是上一份正文的像素 —— 前面插入一段，那个像素没动，用户看到的内容就
 *    整体挪了。锚点是"第几块 + 块内多少像素"，块号跟着 `sources` 换坐标系
 *    （见 `reading/scroll-anchor.ts`）。
 *
 *    ⚠️ 采集点在 **effect 1 的 cleanup**，不是在 `drive()` 里。理由是顺序：
 *    重解析时 effect 1 cleanup → effect 1 body（建**新**控制器）→ effect 2
 *    （`drive()` 按**旧** `scrollTop` 挂一次块）。在 `drive()` 里采集拿到的是
 *    "新文档的像素位置"，那正是要修的东西；cleanup 那一刻 `scrollTop` 与
 *    `controller` 都还是旧的，才是"用户原来在看哪儿"。
 *
 * ## 虚拟化改了这里的哪三个前提
 *
 * 这三条都是"改完不报错、只是行为不对"，所以逐条写在明处：
 *
 * * **`getElementById` 不再找得到每一个标题** —— 窗口外的标题不在 DOM 里。
 *   大纲与页内锚点因此要多一条路（注册定位器，见 effect 1）。
 * * **标题位置不能再靠量 DOM** —— 量到的只会是当前窗口里那几个，"当前章节"
 *   会越滚越少、越滚越错。改成读高度模型：模型坐标才是这套虚拟化的坐标系
 *   （占位块的高度按它写、补偿量按它算），两套坐标之间只差正文内容原点一段。
 * * **`scrollHeight` 在第一次驱动之前不是真值** —— 正文里一个块都没有、占位高
 *   还是 0。所以恢复阅读位置那一步必须排在首次驱动之后（effect 顺序即依赖）。
 */

import { type BlockRange, type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import { type CellSelection } from '../app/table-selection.ts';
import { type FindHit } from '../shell/find.ts';
import { needsWidePage } from './table/layout.ts';
import { attachTableCellClicks } from './table/click.ts';
import { paintFindHighlight } from './find-paint.ts';
import {
  contentOrigin,
  preferredScrollBehavior,
  scrollToHeading,
  setHeadingLocator,
} from './scroll.ts';
import {
  contentTopOfAnchor,
  resolveScrollRestore,
  scrollAnchorAt,
  type ScrollAnchor,
} from './scroll-anchor.ts';
import { watchGraphTheme } from './graph.ts';
import { createProximityWatcher } from './proximity.ts';
import { mountVirtualDocument, type VirtualDocument, type VirtualDocumentOptions } from './virtual.ts';

/** 判定"当前章节"时，从容器顶部往下算的偏移量上限。 */
const ACTIVE_LINE_MAX_PX = 120;
/** 10,000 项大纲快速跳段时，全局位置状态最多每 50ms 更新一次。 */
const LARGE_OUTLINE_REPORT_INTERVAL_MS = 50;

/**
 * 正文里此刻写着的字号倍数。
 *
 * 读的是 `<html>` 的**内联**样式，因为那是 `preferences.ts` 写它的地方
 * （`root.style.setProperty('--app-doc-scale', …)`）；`app.css` 里那份是兜底值。
 * 用内联值比较是因为它便宜 —— 这条判据跑在 `MutationObserver` 里，而
 * `getComputedStyle` 会强制样式解析。
 */
function docScale(element: Element): string {
  return (element as HTMLElement).style.getPropertyValue('--app-doc-scale');
}

/**
 * 把一个**模型坐标**里的顶边滚到视口顶部，并立刻同步驱动一帧。
 *
 * 两个调用点：大纲 / 页内锚点的定位器（窗口外的标题）与查找的跳转（命中的那一块）。
 * 抽出来是因为那三步的**顺序是载荷性的**，而写两遍就一定会有一遍把顺序写反：
 *
 * 1. `模型坐标 + 内容原点 = 滚动坐标`（`scroll.ts` 的 `contentOrigin`）；
 * 2. **同步**驱动一次虚拟化 —— 目标块由此进入窗口、真元素出现。中间一旦让出
 *    线程（哪怕一帧），屏幕上就会闪一次"滚到位置了但那里是空白"；
 * 3. 把补偿量写回去（`scrolledTo` 为 `null` 表示不用写 —— 写一个相等的值会
 *    打断滚动惯性）。
 *
 * ⚠️ 它**不**负责"再精确对齐一次"。标题那条路还要接着调 `scrollIntoView`
 * （让浏览器算上 `scroll-margin-top`：标题不该正好顶在窗口边缘），而查找那条
 * 路到此为止 —— 两个需求不一样，所以那一句留在调用点上。
 */
function revealModelTop(
  root: HTMLElement,
  host: Element,
  controller: VirtualDocument,
  top: number,
): void {
  root.scrollTop = contentOrigin(root, host) + top;

  const result = controller.sync(root.scrollTop, root.clientHeight);
  if (result.scrolledTo !== null) {
    root.scrollTop = result.scrolledTo;
  }
}

function alignEditedBlock(
  root: HTMLElement,
  host: Element,
  controller: VirtualDocument,
  block: number,
  initial: Element,
) {
  // The virtual model is approximate until the real block and its neighbours
  // have been measured. Use the block's scroll margin once mounted. Stop as
  // soon as the user navigates, including keyboard or scrollbar gestures.
  let frame = 0;
  let stopped = false;
  let targetBlock = initial;
  let previousTop: number | undefined;
  const align = () => {
    if (stopped) return;
    // Refitting a long document can evict the original node. Resolve the same
    // source block against the new height model before using its DOM margin.
    if (!root.contains(targetBlock)) {
      const top = controller.blockTop(block);
      if (top === null) return;
      revealModelTop(root, host, controller, top);
      const current = controller.blockElement(block);
      if (!(current instanceof Element)) return;
      size.unobserve(targetBlock);
      targetBlock = current;
      size.observe(targetBlock);
    }
    const margin = Number.parseFloat(getComputedStyle(targetBlock).scrollMarginTop) || 0;
    const delta = targetBlock.getBoundingClientRect().top - root.getBoundingClientRect().top - margin;
    // Intrinsic size changes can arrive after a new scrollIntoView request.
    // A stationary block with a displaced viewport is navigation, not reflow.
    const top = root.scrollTop + delta;
    if (previousTop !== undefined && Math.abs(top - previousTop) < 1 &&
        Math.abs(delta) > 2 && root.scrollTop < root.scrollHeight - root.clientHeight - 1) {
      stop();
      return;
    }
    previousTop = top;
    if (Math.abs(delta) > 0.75) root.scrollTop += delta;
  };
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(align); };
  const size = new ResizeObserver(schedule);
  const events = ['pointerdown', 'wheel', 'keydown', 'touchstart'];
  const stop = (event?: Event) => {
    if (event?.target instanceof Element && event.target.closest(
      '#app-settings-dialog, [aria-controls="app-settings-dialog"], .app-fontsize, .workspace-overflow-zoom',
    )) return;
    stopped = true;
    size.disconnect();
    cancelAnimationFrame(frame);
    for (const type of events) root.ownerDocument.removeEventListener(type, stop, true);
  };
  for (const type of events) root.ownerDocument.addEventListener(type, stop, { capture: true, passive: true });
  size.observe(root);
  size.observe(host);
  size.observe(targetBlock);
  align();
  schedule();
  return stop;
}

import { sourceBlock, type DocumentSession } from '../app/documentSession.ts';

interface DocumentBodyProps {
  readonly memory: DocumentSession;
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /** 顶层块源码区间（T10d 生成图表的插入点）。与 nodes 等长。 */
  readonly blockRanges: readonly (BlockRange | null)[];
  /** 表格"生成图表"落盘通路（T10d）。store 的 insertChart。 */
  readonly onInsertChart: (fence: string, range: BlockRange) => void;
  /**
   * 渲染树算出来的**每块文字**（`RenderedDocument.blockTexts`）。
   *
   * 逐字高亮要拿它当坐标系：查找给出的 `start` / `end` 是**这一串**上的码点下标，
   * 而 `find-range.ts` 要拿它与"DOM 里此刻拼出来的串"比对，才知道该把区间摊到
   * 哪几个文本节点上（见那边的实测表格）。
   */
  readonly blockTexts: readonly string[];
  /** 待恢复的滚动位置（0–1）。消费一次后由父级清空。 */
  readonly restoreTo: number | null;
  readonly onRestoreConsumed: () => void;
  readonly onProgress: (ratio: number) => void;
  readonly onActive: (id: string | null) => void;
  /** 点中了表格里的一格（T9c 第六批）。落点在 store 的 `selectCell`。 */
  readonly onCellSelect: (selection: CellSelection) => void;
  /**
   * 待跳到的查找命中（T9d 第二批）。消费一次后由父级清空。
   *
   * 传的是**整条命中**：跳转只读 `.block`；`start` / `end` 是"画出来"那一半
   * 要用的（见 `findSpot`）。
   */
  readonly findTarget: FindHit | null;
  /**
   * **当前这一处**查找命中（T9d 第三批）—— 要一直画着的那一处。
   *
   * 与 `findTarget` 的分工见文件头注第 6 条。它可能是 `null`（查找栏关着、
   * 查询改了之后一处都没找到、换了文档），那时**擦掉**上一次画的。
   *
   * ⚠️ 块号属于**当前**这一份文档：`App.tsx` 那边传的就是 store 里的字段，
   * 而那个字段换文档必清（见 `store.ts` 里 `findSpot` 的注）。
   */
  readonly findSpot: FindHit | null;
  readonly onFindConsumed: () => void;
  /**
   * 这一轮"新块号 → 旧块号"（`RenderedDocument.reuse.sources`，T14 第十批）。
   *
   * 只有一处用处：重解析之后把**视口锚点**的块号换到新坐标系（见
   * `reading/scroll-anchor.ts`）。所以这里传的是**裸数组**，不是整个
   * `ReuseDecision` —— 组件不该知道复用决策有几种 `kind`。
   *
   * ⚠️ 换文档时这一列全是 `null`（`kind: 'fresh'`），于是 `moveScrollAnchor`
   * 恒交 `null`、锚点自动作废。这条不是巧合：它省掉了"这是不是同一份文档"
   * 那个额外判断，而那种判断在"切回标签（stash 里那份 `rendered` 带着旧的
   * `sources`）"这条路上**一定会漏**。
   */
  readonly sources: readonly (number | null)[];
}

export function DocumentBody({
  memory,
  nodes,
  headings,
  blockRanges,
  onInsertChart,
  blockTexts,
  restoreTo,
  onRestoreConsumed,
  onProgress,
  onActive,
  onCellSelect,
  findTarget,
  findSpot,
  onFindConsumed,
  sources,
}: DocumentBodyProps) {
  const wide = useMemo(() => needsWidePage(nodes, blockTexts), [nodes, blockTexts]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  /** 视口挂载的控制器。effect 1 里建、卸载时销毁。 */
  const controllerRef = useRef<VirtualDocument | null>(null);

  // 回调每次渲染都是新函数（store 的 action 是稳定的，但包装它的箭头函数不是），
  // 用 ref 转一手，免得它们进 effect 依赖数组、把观察器反复拆了重建。
  const progressRef = useRef(onProgress);
  const activeRef = useRef(onActive);
  const consumedRef = useRef(onRestoreConsumed);
  const cellSelectRef = useRef(onCellSelect);
  const findConsumedRef = useRef(onFindConsumed);
  /**
   * `blockTexts` 每次解析都会换新引用，
   * 但**代价不一样**：它进依赖数组会让 effect 2 整段拆了重建 ——
   * 那一条里建着观察器、订着主题、还驱动着虚拟化。换个文档就重建一次正文，
   * 屏幕会闪一下。
   */
  const blockTextsRef = useRef(blockTexts);
  /**
   * 当前要高亮的那一处。与 `blockTexts` 同一个理由过 ref：`paintFind` 要能在
   * **滚动帧**里读到它，而那个回调不该每次渲染都换身份。
   */
  const spotRef = useRef(findSpot);
  /**
   * 上一次画在了哪儿 —— 下一次要先把它**擦掉**（否则换到下一处命中时，
   * 上一个块上的整块标记会一直留着，屏幕上同时亮着两处）。
   *
   * ⚠️ 它记的是"**正文上现在该有什么**"，所以只能在 `paintFindHighlight`
   * **之后**更新，而且**块没挂上（窗口外）时也要更新**：那种情况下什么都没画，
   * 而"该有什么"仍然是这一处 —— 留着旧值只会在它进窗口时去擦一个早就
   * 随节点一起消失的属性。
   */
  const paintedRef = useRef<FindHit | null>(null);
  /**
   * 上一份正文的**视口锚点**（T14 第十批）。由 effect 1 的 cleanup 采集、
   * 由 effect 3.5 消费一次。
   *
   * ⚠️ 它**不进 state**：滚动时每帧都在变，写 store 会让整棵树反复重渲染
   * （`setProgress` 靠 0.002 的阈值才活下来，而锚点没有可用的阈值 ——
   * 一个像素的差别对"用户在看哪一行"是真实的差别）。这里只需要"重解析那一刻
   * 它是什么"，而那个时刻是 cleanup，读 ref 就够了。
   *
   * 消费即清空：留着它，下一次 `nodes` 变化（切语言、切标签）会把用户拽回
   * 上一份正文的位置。
   */
  const anchorRef = useRef<ScrollAnchor | null>(null);
  progressRef.current = onProgress;
  activeRef.current = onActive;
  consumedRef.current = onRestoreConsumed;
  cellSelectRef.current = onCellSelect;
  blockTextsRef.current = blockTexts;
  spotRef.current = findSpot;
  findConsumedRef.current = onFindConsumed;

  /**
   * 把"当前这一处命中"画到正文上。**幂等，每帧调都行**（滚动帧里就每帧调）。
   *
   * 为什么不是"值变了才画"：块会被反复摘掉再挂回来（那是虚拟化的正常工作方式），
   * 每次挂回来的都是**新节点**，而 `Range` 指着具体节点 —— 不重画就等于
   * "滚远一点再滚回来，高亮没了"。判断"要不要画"的成本比画一次高，
   * 而判错的后果是静默的。
   *
   * 只读 ref，所以身份稳定：effect 2 里那句调用不会因为它换身份而反复拆装。
   */
  const paintFind = useCallback((): void => {
    const controller = controllerRef.current;
    if (controller === null) {
      return;
    }

    paintFindHighlight(controller, blockTextsRef.current, paintedRef.current, spotRef.current);
    paintedRef.current = spotRef.current;
  }, []);

  // ── 1. 挂载（只挂视口附近那几块） ────────────────────────────────────
  useEffect(() => {
    const host = articleRef.current;
    const root = scrollRef.current;
    if (!host || !root) {
      return;
    }

    // 建树（行内公式在建树时同步渲染）与挂重块（块级公式走 `registry.mount()`）
    // 都在这里，只是**只挂窗口那几块**：上下用占位块补足总高。
    //
    // 窗口内部的重组件还要不要渲染、什么时候渲染，由 `createProximityWatcher`
    // 决定（"要不要现在渲染"），与窗口边界（"在不在 DOM 里"）不混 ——
    // 观察器以**滚动容器**为根：`rootMargin` 是相对它算的，而正文容器有自己的
    // 内边距与滚动位置，拿浏览器窗口当根会让"提前 200px"变成另一件事。
    // 环境里没有 `IntersectionObserver` 时它交回 `null`，那一路退回"进窗口就挂"。
    const proximity = createProximityWatcher(root);
    const virtual: VirtualDocumentOptions = {
      ...(proximity === null ? {} : { proximity }),
      blockRanges,
      onInsertChart,
    };
    const controller = mountVirtualDocument(host, nodes, host.ownerDocument, { buffer: 'viewport' }, virtual);
    controllerRef.current = controller;

    // 窗口外的标题不在 DOM 里，`getElementById` 找不到它 —— 点大纲会**静默**
    // 没反应。注册一条备用路径（见 `scroll.ts`）。
    setHeadingLocator((id) => {
      const top = controller.anchorTop(id);
      if (top === null) {
        // 文档里没有这个锚点（比如外链指向别的文件的标题）。静默 —— 与原生
        // 路径"目标不存在就什么都不做"同一个口径。
        return;
      }

      // 先滚到模型算出的位置并同步驱动一帧（目标块由此进窗口、真元素出现）。
      revealModelTop(root, host, controller, top);

      // 再交给浏览器做精确对齐：它会一并算上 `scroll-margin-top`（标题不该正好
      // 顶在窗口边缘），而高度模型里没有这条信息。走到这里元素一定已经挂上了；
      // 真没有（比如锚点在别处）就当没这回事。
      const element = host.ownerDocument.getElementById(id);
      element?.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
    });

    // 卸载时把控制权交回去并拆干净：契约要求"虚拟化频繁 destroy 也不漏东西"。
    return () => {
      setHeadingLocator(null);
      controllerRef.current = null;

      // ⚠️ **采集视口锚点必须排在 `destroy()` 之前**，而且这是唯一正确的时机：
      // 此刻 `root.scrollTop` 还是旧正文的位置、`controller` 还是旧模型、
      // `<article>` 的盒子也还在（`contentOrigin` 要读它的矩形，`destroy()`
      // 之后它塌成 0）。放在 `drive()` 里是错的 —— 那一帧跑在**新**控制器上，
      // 读到的是"新正文的像素位置"，正是这一批要修的东西。
      //
      // 读失败（空文档 / 容器没量过尺寸）时 `scrollAnchorAt` 交 `null`，
      // 于是下游什么都不做 —— 与"没有锚点"同一个口径。
      const origin = contentOrigin(root, host);
      anchorRef.current = scrollAnchorAt(controller.model, root.scrollTop - origin);

      // 画在正文上的高亮也要跟着这一份文档一起走。⚠️ `CSS.highlights` 是**全局**
      // 注册表，而 `destroy()` 只拆 DOM —— 不擦的话，切到编辑态之后那个 `Highlight`
      // 还挂着一组指向游离节点的 `Range`（画不出来，但也没人清）。
      // 排在 `destroy()` **之前**：整块高亮那个属性挂在块元素上，节点一摘就没了，
      // 但先擦干净比"靠节点被丢掉"更明确。
      paintFindHighlight(controller, blockTextsRef.current, paintedRef.current, null);
      paintedRef.current = null;

      controller.destroy();
    };
  }, [nodes, blockRanges, onInsertChart]);

  // ── 2. 驱动虚拟化 + 测量 + 滚动上报 ──────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    const article = articleRef.current;
    const controller = controllerRef.current;
    if (!root || !article || !controller) {
      return;
    }

    let frame = 0;
    // Some headings have no top-level anchor. Membership is fixed for this
    // controller. Heights change as blocks mount, so read offsets at lookup.
    const anchors = headings.filter((heading) => controller.anchorTop(heading.id) !== null);
    const activeAt = (top: number, height: number): string | null => {
      const line = top + Math.min(ACTIVE_LINE_MAX_PX, height * 0.2);
      let low = 0;
      let high = anchors.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const heading = anchors[middle];
        const top = heading && controller.anchorTop(heading.id);
        if (typeof top === 'number' && top <= line) low = middle + 1;
        else high = middle;
      }
      return anchors[low - 1]?.id ?? null;
    };

    let lastUiReportAt = 0;
    let uiReportTimer = 0;
    let pendingProgress = 0;
    let pendingActive: string | null = null;
    const flushUiReport = (): void => {
      uiReportTimer = 0;
      lastUiReportAt = performance.now();
      progressRef.current(pendingProgress);
      activeRef.current(pendingActive);
    };
    const scheduleUiReport = (progress: number, active: string | null): void => {
      if (anchors.length < 1000) {
        progressRef.current(progress);
        activeRef.current(active);
        return;
      }
      pendingProgress = progress;
      pendingActive = active;
      if (uiReportTimer !== 0) return;
      const elapsed = performance.now() - lastUiReportAt;
      const delay = Math.max(0, LARGE_OUTLINE_REPORT_INTERVAL_MS - elapsed);
      if (delay === 0) {
        flushUiReport();
      } else {
        uiReportTimer = window.setTimeout(flushUiReport, delay);
      }
    };

    const report = (): void => {
      const height = root.clientHeight;
      const position = root.scrollTop;
      const scrollable = root.scrollHeight - height;
      const progress = scrollable > 0 ? position / scrollable : 1;
      // The final heading may never cross the active line when the last section is short.
      const atEnd = scrollable > 1 && position >= scrollable - 1;
      const top = position - contentOrigin(root, article);
      const anchor = scrollAnchorAt(controller.model, top + Math.min(40, height * 0.12));
      const range = anchor && blockRanges[atEnd ? blockRanges.length - 1 : anchor.block];
      if (anchor && range) {
        memory.reading = {
          source: atEnd ? Math.max(range.from, range.to - 1) : range.from,
          offset: top - controller.model.offsetOf(anchor.block),
          end: atEnd,
        };
      }
      scheduleUiReport(progress, atEnd ? anchors.at(-1)?.id ?? null : activeAt(top, height));
    };

    /** 一帧：先按视口重算窗口（可能报回一个新位置），再重新定位与上报。 */
    const drive = (): void => {
      frame = 0;

      // Measuring the last window can move its bottom past the user's End
      // position. Keep the bottom anchored across that correction.
      const top = root.scrollTop;
      const height = root.clientHeight;
      const atEnd = top > 1 && top >= root.scrollHeight - height - 1;
      const result = controller.sync(top, height);

      // 补偿量由 `applyMeasurement` 算出来，这里只负责写回去 —— **顺序反了就是
      // 静默失效**（补偿按旧位置算、内容按新位置摆，越滚越偏）。`null` = 没有
      // 补偿，那就一个字节都不写：写一个相等的值会打断滚动惯性。
      if (atEnd) {
        const bottom = root.scrollHeight - height;
        if (Math.abs(root.scrollTop - bottom) > 1) root.scrollTop = bottom;
      } else if (result.scrolledTo !== null) {
        root.scrollTop = result.scrolledTo;
      }

      // 拆挂之后那一块可能是**新节点**了（`Range` 指着具体节点），所以高亮要
      // 跟着重画一次。排在 `sync` 之后是**必须**的：`sync` 才是决定"哪几块在
      // DOM 里"的那一步，在它之前画会画到马上就要被摘掉的节点上。
      // ⚠️ 它不改 `result` 里的任何东西，也不写回 `scrollTop`。
      paintFind();

      report();
    };

    const schedule = (): void => {
      // 滚动事件一帧能来好几次；合并成一次。
      if (frame === 0) {
        frame = requestAnimationFrame(drive);
      }
    };

    /**
     * 整篇重排：丢掉全部实测高度、回落到估算，再把锚点摆回去。
     *
     * 两个触发源共用这一份（宽度变化、字号变化）—— 写两遍的话，只改一处就成了
     * 静默的不一致：一处重排、另一处看着旧尺寸的实测值算滚动位置。
     */
    const reflow = (): void => {
      const result = controller.refit(root.scrollTop, root.clientHeight);
      if (result.scrolledTo !== null) {
        root.scrollTop = result.scrolledTo;
      }
      report();
    };

    let mathFrame = 0;
    const onMath = () => {
      if (!mathFrame) mathFrame = requestAnimationFrame(() => { mathFrame = 0; reflow(); });
    };
    article.addEventListener('mb-math-painted', onMath);
    const html = article.ownerDocument.documentElement;

    // ── 主题：把**真值**推给图块运行时 ──────────────────────────────────
    //
    // 图块的颜色是引擎**内联**画在 SVG 里的，换 CSS 对已经画出来的那张图毫无作用
    // （§4.5 点名"这一条极易踩坑"）。所以主题一变就得重画，而"变了"必须有人通知：
    // `watchGraphTheme` 盯两个来源 —— `<html data-mb-theme>` 的属性变化（用户显式
    // 选了亮 / 暗）与系统配色（**跟随系统**时它才是真值，而那是默认档位）。
    // 少了后者，用户把系统切成暗色，界面跟着变了（令牌层是纯 CSS），只有图还是浅色。
    //
    // ⚠️ 这一句必须排在下面 `drive()` **之前**：第一帧就会挂上块，而块在挂载那一刻
    // 就把主题写进了缓存键 —— 顺序反了的话，首屏那几张图是浅色的，切一下主题才恢复。
    // `watchGraphTheme` 顺带把当前真值推一次（运行时的初值是中性的 `light`）。
    const stopTheme = watchGraphTheme(html);

    // 首帧同步做一次：正文里此刻一个块都没有、占位高还是 0，`scrollHeight`
    // 也就不是真值 —— 下面恢复阅读位置那一步要用它。
    drive();
    root.addEventListener('scroll', schedule, { passive: true });

    // ── 块的**自报**：内容自己变了高度 ──────────────────────────────────
    //
    // 今天只有一处会走这条：用户展开 / 收起折叠的代码块。它不产生滚动事件，
    // 也不改变容器宽度 —— 上面那个 `ResizeObserver` 与 `MutationObserver` **一条
    // 都收不到**。不订阅的症状不是"少一次重排"，而是高度模型里那一块**下面所有块
    // 的坐标全是旧的**：滚过去露出一片空白，而且没有任何报错。
    //
    // 控制器只负责说"该驱动了"（它拿不到 `scrollTop` / `clientHeight`，也不该替
    // 我们写回去），所以这里复用的还是下面那一只 `schedule` —— 合并成同一帧、
    // 走同一个 `drive`，量高度与补偿**只有一条路径**。
    const unsubscribeDrive = controller.onNeedsDrive(schedule);

    // 宽度变化 = 整篇重排：段落按新宽度换行，**所有实测高度当场作废**。
    // 只盯**宽度**：占位块的高度就是控制器自己写的，"高度变了"也当成重排会立刻
    // 自造一个死循环（改高度 → 观察器回调 → 重排 → 再改高度）。这也是
    // `virtual.ts` 里那句"值没变就不写 `style.height`"守卫存在的原因。
    let lastWidth = root.clientWidth;
    const resizeObserver = new ResizeObserver(() => {
      if (root.clientWidth === lastWidth) {
        return;
      }
      lastWidth = root.clientWidth;
      reflow();
    });
    resizeObserver.observe(root);

    // 切换字号或信纸版式时，容器宽度可能不变，内容却会重新换行，
    // `ResizeObserver` 收不到任何通知 —— 但实测高度**全部作废**。
    // 倍数写在 `<html>` 的内联样式上，所以盯那个属性；值真的变了才重排，
    // 免得别的主题类改动也触发一次 O(n) 的重排。
    let lastScale = docScale(html);
    const typography = ['data-mb-layout', 'data-mb-reading-font', 'data-mb-reading-spacing'];
    const readingStyle = () => typography.map(attr => html.getAttribute(attr)).join('|');
    let lastStyle = readingStyle();
    const scaleObserver = new MutationObserver(() => {
      const scale = docScale(html);
      const style = readingStyle();
      if (scale === lastScale && style === lastStyle) {
        return;
      }
      lastScale = scale;
      lastStyle = style;
      reflow();
    });
    scaleObserver.observe(html, { attributes: true, attributeFilter: ['style', ...typography] });

    // 这一帧排在所有 effect 之后跑：恢复阅读位置那一步（effect 3）改的是
    // `scrollTop`，而窗口要按新位置重算才知道该挂哪几块。
    schedule();

    return () => {
      article.removeEventListener('mb-math-painted', onMath);
      cancelAnimationFrame(mathFrame);
      root.removeEventListener('scroll', schedule);
      unsubscribeDrive();
      resizeObserver.disconnect();
      scaleObserver.disconnect();
      stopTheme();
      if (uiReportTimer !== 0) {
        window.clearTimeout(uiReportTimer);
      }
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
    };
  }, [headings, nodes, paintFind]);

  // ── 3. 恢复上次的阅读位置 ────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    const saved = memory.restoreReading;
    const host = articleRef.current;
    const controller = controllerRef.current;
    if (saved && root && host && controller) {
      delete memory.restoreReading;
      const block = sourceBlock(blockRanges, saved.source);
      const top = controller.blockTop(block);
      if (top !== null) {
        revealModelTop(root, host, controller, top + saved.offset);
        if (saved.end) root.scrollTop = root.scrollHeight;
        consumedRef.current();
        const element = saved.fromEditor && controller.blockElement(block);
        if (element instanceof Element && !saved.end) {
          return alignEditedBlock(root, host, controller, block, element);
        }
        return;
      }
    }
    if (restoreTo === null || !root) {
      return;
    }

    // 这一步必须排在 effect 2 的首次驱动**之后**：`scrollHeight` 由占位块撑起来，
    // 而占位高要等第一次 `sync` 才写上去。顺序反了的话，比例会乘在一个
    // "只有内边距那么高"的假高度上 —— 恢复出来的位置几乎永远是顶部。
    const scrollable = root.scrollHeight - root.clientHeight;
    if (scrollable > 0) {
      root.scrollTop = scrollable * restoreTo;
    }
    consumedRef.current();
  }, [restoreTo, nodes]);

  // ── 3.5 重解析之后把视口摆回"同一块"（T14 第十批） ──────────────────
  //
  // 排在 effect 2 之后是**必须**的：新控制器由 effect 1 建、窗口由 effect 2 的
  // 首次 `drive()` 撑起来，在那之前 `blockTop` 问不出位置（占位高还是 0）。
  //
  // ⚠️ "该不该恢复、恢复到哪儿"两条判断都在 `resolveScrollRestore` 里 ——
  // 本仓没有 `.test.tsx`，留在组件里的判断就是没有判据的判断。这里只剩三行：
  // 取 ref、清 ref（消费即清空）、调函数。
  //
  // 依赖里带 `restoreTo` 只是为了拿到当轮的真值：它被 effect 3 清空之后这个
  // effect 会再跑一次，而那时 `anchorRef` 已经空了，`resolveScrollRestore`
  // 交 `null`，什么都不做。
  //
  // ⚠️ 认不回来时**什么都不做**（让 `scrollTop` 按像素留着）而不是滚到顶部：
  // 那一块被合并 / 劈开了，块内偏移确实没有意义，但"停在原地"比"送回开头"损失小。
  useEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;

    const root = scrollRef.current;
    const host = articleRef.current;
    const controller = controllerRef.current;
    if (!root || !host || !controller) {
      return;
    }

    // 块号换坐标系，块内偏移原样带过去 —— 依据见 `reading/scroll-anchor.ts`
    // 头注（"认得回来 ⇒ 那一块字节没变 ⇒ 高度与内容都没变"）。
    const moved = resolveScrollRestore(anchor, sources, restoreTo);
    if (moved === null) {
      return;
    }

    const top = contentTopOfAnchor(controller.model, moved);
    if (top === null) {
      return;
    }

    revealModelTop(root, host, controller, top);

    // 与 effect 6（跳到查找命中）同一个理由：`revealModelTop` 里那次 `sync`
    // 已经把块挂上了，而它顺手排的那一帧要等到下一次 rAF —— 中间那一帧屏幕上
    // 就是"滚到位置了、但高亮不在"。这里同步画，视觉上是一次完成。
    paintFind();
  }, [nodes, sources, restoreTo, paintFind]);

  // ── 4. 链接处理 ─────────────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) {
      return;
    }

    const onClick = (event: MouseEvent): void => {
      const anchor = (event.target as Element | null)?.closest('a');
      if (!(anchor instanceof HTMLAnchorElement)) {
        return;
      }

      const href = anchor.getAttribute('href') ?? '';

      // 页内锚点：交给容器自己滚，避免修改 URL 的 hash（WebView 里那会把
      // 历史记录搞乱，而用户只是想跳个标题）。目标在窗口外时由注册的定位器
      // 接管 —— 这条路在这里是**看不出来**的，所以别把 `scrollToHeading`
      // 内联成一句 `getElementById`。
      if (href.startsWith('#')) {
        event.preventDefault();
        scrollToHeading(href.slice(1));
        return;
      }

      if (anchor.dataset['external'] === 'true') {
        event.preventDefault();
        void openUrl(href).catch(() => undefined);
      }
    };

    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, []);

  // ── 5. 点表格里的一格（T9c 第六批） ──────────────────────────────────
  //
  // 委托在**滚动容器**上，不是逐格挂：正文是虚拟化的，格子随滚动反复挂上摘下
  // （见 `reading/table/click.ts` 的注）。挂载这个 effect 的依赖是 `[]` ——
  // 点击时读取当前虚拟窗口中那张表对应的源码区间。
  //
  // ⚠️ 与 effect 4（链接）共用同一个 `click`：两者都靠冒泡走到 `root`，
  // 谁都不 `stopPropagation`。所以"链接优先"那条规则写在 `click.ts` 里
  // （撞见 `<a>` 就整格放弃），而不是靠注册顺序碰运气。
  useEffect(() => {
    const root = scrollRef.current;
    const article = articleRef.current;
    if (!root || !article) {
      return;
    }

    return attachTableCellClicks({
      root,
      article,
      rangeOf: (table) => controllerRef.current?.sourceRangeOf(table) ?? null,
      onSelect: (selection) => cellSelectRef.current(selection),
    });
  }, []);

  // ── 6. 跳到查找命中的那一块（T9d 第二批）并画出来（第三批） ──────────
  //
  // 与 effect 3（恢复阅读位置）是同一类事，但**不同一件**：那个滚到"上次读到
  // 哪儿"（按比例），这个滚到"某一块的顶边"（按模型坐标）。所以两条都留着。
  //
  // ⚠️ 依赖里的 `findTarget` 是**对象身份**，不是"值变了才跑"：`findInBlocks`
  // 每次都新建命中对象，所以"只有一处命中时连按两下下一处"也会重跑 —— 而那
  // 正是用户要的（他从别处滚开了，按一下就是想回去）。见 `store.ts` 那个字段的注。
  //
  // ⚠️ 消费是**一次性的**（成功与失败都消费）。失败那一支是真实的：块号可能
  // 属于上一份文档，`blockTop` 对越界交回 `null`。那时什么都不做，但待办照样
  // 要清 —— 留着它只会让下一次查找莫名其妙地少跳一次。
  //
  // 画高亮那句读的是 `spotRef`（= 这一次渲染的 `findSpot`），**不是** `findTarget`：
  // 两者在"用户按了一下下一处"时说的是同一处，但只有前者在之后每帧都还在
  //（`findTarget` 下一帧就被消费成 `null` 了）。见文件头注第 6 条那张表。
  useEffect(() => {
    const root = scrollRef.current;
    const host = articleRef.current;
    const controller = controllerRef.current;
    if (findTarget === null || !root || !host || !controller) {
      return;
    }

    const top = controller.blockTop(findTarget.block);
    if (top !== null) {
      revealModelTop(root, host, controller, top);
    }

    // 跳完立刻画一次。⚠️ **不能只靠 `drive()` 那一帧**：`revealModelTop` 里那次
    // `sync` 已经把块挂上了，而它顺手排的那一帧要等到下一次 rAF —— 中间那一帧
    // 屏幕上就是"滚到位置了、但那一处没亮"。这里同步画，视觉上是一次完成。
    paintFind();

    findConsumedRef.current();
  }, [findTarget, nodes, paintFind]);

  return (
    <div className="app-doc-scroll" ref={scrollRef} tabIndex={0}>
      <article className="app-prose" data-wide={wide || undefined} ref={articleRef} />
    </div>
  );
}
