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
 * 6. **跳到查找命中的那一块**（T9d 第二批）。查找给的是**块号**，定位走
 *    `controller.blockTop`，与大纲那条路共用 `revealModelTop`。
 *    ⚠️ 正文内逐字高亮**不在本批** —— 那需要"块挂载时给它的渲染树加一层装饰"，
 *    见 `docs/04` §2.3。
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

import { type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useRef } from 'react';

import { type CellSelection } from '../app/table-selection.ts';
import { type FindHit } from '../shell/find.ts';
import { attachTableCellClicks } from './table/click.ts';
import {
  contentOrigin,
  preferredScrollBehavior,
  scrollToHeading,
  setHeadingLocator,
} from './scroll.ts';
import { watchGraphTheme } from './graph.ts';
import { createProximityWatcher } from './proximity.ts';
import { mountVirtualDocument, type VirtualDocument, type VirtualDocumentOptions } from './virtual.ts';

/** 判定"当前章节"时，从容器顶部往下算的偏移量上限。 */
const ACTIVE_LINE_MAX_PX = 120;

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

interface DocumentBodyProps {
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /**
   * 顶层表格在源码里的起点（`RenderedDocument.tableStarts`）。
   *
   * 点表格里的一格时要靠它把"DOM 上第几张顶层表"翻成**源码偏移** ——
   * 理由见 `app/table-selection.ts` 头注（跨解析器数表已经被实测证伪）。
   */
  readonly tableStarts: readonly number[];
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
   * 传的是**整条命中**：这一批只用 `.block`，`start` / `end` 是下一批
   *（正文里高亮当前这一处）要用的那一半 —— 见 `store.ts` 里那个字段的注。
   */
  readonly findTarget: FindHit | null;
  readonly onFindConsumed: () => void;
}

export function DocumentBody({
  nodes,
  headings,
  tableStarts,
  restoreTo,
  onRestoreConsumed,
  onProgress,
  onActive,
  onCellSelect,
  findTarget,
  onFindConsumed,
}: DocumentBodyProps) {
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
   * ⚠️ `tableStarts` 也要过一手 ref，而且**理由与上面几条不同**：它是个数组，
   * 每次解析都会换一个新的（新文档、或编辑态改了正文之后的重解析）。进依赖数组
   * 会让点击监听反复拆装；而闭包捕获旧数组的症状是"换了文档之后点击跳到
   * 上一份文档的偏移上" —— 不报错。
   */
  const tableStartsRef = useRef(tableStarts);
  progressRef.current = onProgress;
  activeRef.current = onActive;
  consumedRef.current = onRestoreConsumed;
  cellSelectRef.current = onCellSelect;
  tableStartsRef.current = tableStarts;
  findConsumedRef.current = onFindConsumed;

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
    const virtual: VirtualDocumentOptions = proximity === null ? {} : { proximity };
    const controller = mountVirtualDocument(host, nodes, host.ownerDocument, {}, virtual);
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
      controller.destroy();
    };
  }, [nodes]);

  // ── 2. 驱动虚拟化 + 测量 + 滚动上报 ──────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    const article = articleRef.current;
    const controller = controllerRef.current;
    if (!root || !article || !controller) {
      return;
    }

    /** 每个标题相对滚动容器内容顶部的距离。 */
    let offsets: { id: string; top: number }[] = [];
    let frame = 0;

    /**
     * 重新算各标题的位置。
     *
     * **不再用 DOM 量**：虚拟化之后窗口外的标题根本不在 DOM 里，`querySelector`
     * 找不到它们 —— 旧写法会让 `offsets` 随滚动越变越短，二分出来的"当前章节"
     * 于是静默跳错。改成读高度模型，它才是这套虚拟化的坐标系：占位块的高度按
     * 它写、回填后的补偿按它算，所以"模型坐标 + 内容原点"就是滚动坐标。
     */
    const measure = (): void => {
      const origin = contentOrigin(root, article);
      offsets = [];

      for (const heading of headings) {
        const top = controller.anchorTop(heading.id);
        if (top !== null) {
          offsets.push({ id: heading.id, top: origin + top });
        }
      }
    };

    /** 二分找出"最后一个已经滚过的标题"。 */
    const activeAt = (scrollTop: number): string | null => {
      const line = scrollTop + Math.min(ACTIVE_LINE_MAX_PX, root.clientHeight * 0.2);
      let low = 0;
      let high = offsets.length - 1;
      let found: string | null = null;

      while (low <= high) {
        const middle = (low + high) >> 1;
        const candidate = offsets[middle];
        if (candidate && candidate.top <= line) {
          found = candidate.id;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }

      return found;
    };

    const report = (): void => {
      const scrollable = root.scrollHeight - root.clientHeight;
      progressRef.current(scrollable > 0 ? root.scrollTop / scrollable : 1);
      activeRef.current(activeAt(root.scrollTop));
    };

    /** 一帧：先按视口重算窗口（可能报回一个新位置），再重新定位与上报。 */
    const drive = (): void => {
      frame = 0;

      const result = controller.sync(root.scrollTop, root.clientHeight);

      // 补偿量由 `applyMeasurement` 算出来，这里只负责写回去 —— **顺序反了就是
      // 静默失效**（补偿按旧位置算、内容按新位置摆，越滚越偏）。`null` = 没有
      // 补偿，那就一个字节都不写：写一个相等的值会打断滚动惯性。
      if (result.scrolledTo !== null) {
        root.scrollTop = result.scrolledTo;
      }

      measure();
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
      measure();
      report();
    };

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

    measure();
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

    // 字号变化：容器宽度没变、正文的盒子尺寸也没变（重排的是每一行），
    // `ResizeObserver` 收不到任何通知 —— 但实测高度**全部作废**。
    // 倍数写在 `<html>` 的内联样式上，所以盯那个属性；值真的变了才重排，
    // 免得别的主题类改动也触发一次 O(n) 的重排。
    let lastScale = docScale(html);
    const scaleObserver = new MutationObserver(() => {
      const scale = docScale(html);
      if (scale === lastScale) {
        return;
      }
      lastScale = scale;
      reflow();
    });
    scaleObserver.observe(html, { attributes: true, attributeFilter: ['style'] });

    // 这一帧排在所有 effect 之后跑：恢复阅读位置那一步（effect 3）改的是
    // `scrollTop`，而窗口要按新位置重算才知道该挂哪几块。
    schedule();

    return () => {
      root.removeEventListener('scroll', schedule);
      unsubscribeDrive();
      resizeObserver.disconnect();
      scaleObserver.disconnect();
      stopTheme();
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
    };
  }, [headings, nodes]);

  // ── 3. 恢复上次的阅读位置 ────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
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
  // 它读的两个会变的东西（`article` / `tableStarts`）都过 ref。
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
      tableStarts: () => tableStartsRef.current,
      onSelect: (selection) => cellSelectRef.current(selection),
    });
  }, []);

  // ── 6. 跳到查找命中的那一块（T9d 第二批） ────────────────────────────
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
    findConsumedRef.current();
  }, [findTarget, nodes]);

  return (
    <div className="app-doc-scroll" ref={scrollRef}>
      <article className="app-prose" ref={articleRef} />
    </div>
  );
}
