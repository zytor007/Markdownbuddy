/**
 * 图片灯箱 —— 点一下把图放大到铺满窗口。
 *
 * ## 它是**文档级**的，不是块级的
 *
 * 一个文档里同时只能有一个灯箱。这不是"顺手做成单例"，而是产品事实：
 * 两块图片各带一个自己的遮罩，用户就会看到两层叠着的半透明黑，按一次 Esc
 * 只关掉上面那层 —— 而"还剩一层"这件事没有任何报错。
 *
 * 所以这个模块交出来的是一个**控制器**（`Lightbox`），由调用方按文档记住它
 * （`apps/desktop` 的 `image/lightbox.ts` 用 `WeakMap` 办这件事）。
 *
 * ## 打开时装监听、关闭时摘干净
 *
 * 遮罩节点**打开时才造、关闭时整个摘掉**，文档上的 `Escape` 监听也一样。
 * 于是"关着的时候"这个状态在 DOM 里不留任何痕迹：没有隐藏节点、没有常驻监听、
 * 没有"下次打开要记得先清掉上次的"这类隐含前提。
 *
 * 代价是每次打开多一次 `createElement`（两个节点）。相对于"按键/重排的成本"
 * 可以忽略，而换来的是**没有状态可以泄漏**。
 *
 * ## 判据为什么是"点到遮罩本身才算关"
 *
 * 遮罩里还包着那张图。用 `event.target === 遮罩` 判"点的是背景"是 DOM 规范里
 * 唯一可靠的做法 —— `target` 在整条冒泡路径上**不变**，它是"谁触发的"。
 * 换成"看当前在谁身上处理"，点图片也会关灯箱（`currentTarget` 一直是遮罩），
 * 于是"点图放大"这个动作本身就没法再往后做（比如双击缩放、拖拽平移）。
 */

/** 遮罩元素的标记属性。CSS 与测试都按它找遮罩。 */
export const LIGHTBOX_ATTR = 'data-lightbox';

/**
 * `LIGHTBOX_ATTR` 的值。
 *
 * 固定是 `open` —— **没有 `closed` 这个值**：关闭后遮罩整个从文档里摘掉，
 * 而不是留在那儿改个状态。要加 `closed` 就得先回答"为什么关着还要留在 DOM 里"。
 */
export const LIGHTBOX_OPEN = 'open';

/** 要显示的那张图。刻意只带这两个字段 —— 灯箱不认识渲染树，也不认识 `figure`。 */
export interface LightboxImage {
  /** 图片地址。空串表示"没有可显示的图"，调用方应当先把它挡掉。 */
  readonly src: string;
  /** 替代文本。没有就是空串（`alt=""` 是"装饰性图片"的规范写法）。 */
  readonly alt: string;
}

/** 一个文档一个的灯箱控制器。 */
export interface Lightbox {
  /**
   * 打开（或换一张图）。已经开着时**只换图**，不重造遮罩 ——
   * 重造会把焦点和监听都掀一遍，症状是"连点两张图之后 Esc 不管用了"。
   */
  open(image: LightboxImage): void;
  /** 关闭。**幂等**：没开着的时候调用什么都不做（所以调用方不必先问 `isOpen`）。 */
  close(): void;
  isOpen(): boolean;
}

/**
 * 造一个灯箱，遮罩挂在 `root` 里。
 *
 * 传的是**父元素**而不是 `document`：`md-render` 的其余部分一条全局 `document`
 * 都不读（见 `index.ts` 的依赖说明），这里也不破例。`root.ownerDocument`
 * 已经把文档给了，多传一个 `doc` 只会多一条"两个参数不一致"的可能。
 */
export function createLightbox(root: Element): Lightbox {
  const doc = root.ownerDocument;

  let overlay: HTMLElement | null = null;
  /** 打开之前焦点在谁身上 —— 关闭时还给它。 */
  let previouslyFocused: HTMLElement | null = null;

  function close(): void {
    const current = overlay;
    if (current === null) {
      return;
    }
    // 先清状态再看别的：`current.remove()` 会触发 DOM 变更，中间万一有人
    // 回头调 `isOpen()`，它必须是"已经关了"。
    overlay = null;

    current.removeEventListener('click', onOverlayClick);
    doc.removeEventListener('keydown', onKeydown);
    current.remove();

    // 焦点还给打开它的那个元素。游离节点上 `focus()` 是**空操作**（规范如此），
    // 所以不必先判断"它还在不在文档里" —— 那个判断反而会漏掉"元素还在但不可聚焦"
    // 这一类情况。
    const back = previouslyFocused;
    previouslyFocused = null;
    back?.focus();
  }

  function open(image: LightboxImage): void {
    const current = overlay;
    if (current !== null) {
      setImage(current, image);
      return;
    }

    // `document.activeElement` 的静态类型是 `Element | null`（规范上它可以是
    // 非 HTML 元素，比如 SVG），而"还焦点"要的 `focus()` 是 `HTMLElement` 的成员
    // —— 所以在这里收窄一次。
    //
    // 用 cast 而不是 `instanceof HTMLElement`：替身 DOM 里**没有**这个构造器
    // （`instanceof` 会当场抛），而这条路径必须能在替身上跑完。
    previouslyFocused = doc.activeElement as HTMLElement | null;
    const created = buildOverlay(doc, image);
    overlay = created;

    created.addEventListener('click', onOverlayClick);
    root.append(created);
    // 顺序不能反：`focus()` 对**还没进文档**的节点无效（规范要求元素可聚焦
    // 且已在文档里）。先挂再聚焦，键盘用户的焦点才真的进得来。
    created.focus();
    doc.addEventListener('keydown', onKeydown);
  }

  /** 点遮罩的背景才算关；点在图上不关（见文件头）。 */
  function onOverlayClick(event: MouseEvent): void {
    if (event.target !== overlay) {
      return;
    }
    close();
  }

  /**
   * `Escape` 关灯箱。
   *
   * 监听挂在**文档**上而不是遮罩上：键盘事件的目标是当前聚焦的元素，
   * 而焦点虽然默认在遮罩上，用户完全可能点到图注上去（那不会移动焦点，
   * 但换成别的实现就未必），挂在遮罩上等于赌"焦点一定在我这儿"。
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') {
      return;
    }
    close();
  }

  return {
    open,
    close,
    isOpen: () => overlay !== null,
  };
}

/** 造遮罩。它是唯一建 DOM 的地方，所以两个 `setAttribute` 的语义都写在这儿。 */
function buildOverlay(doc: Document, image: LightboxImage): HTMLElement {
  const backdrop = doc.createElement('div');
  backdrop.setAttribute(LIGHTBOX_ATTR, LIGHTBOX_OPEN);
  // `role` / `aria-modal` 让屏幕阅读器把遮罩当成模态对话框：外面的内容不再被读。
  // 没有它们的话，用户听到的是"页面上忽然多了一张图"，而不知道怎么出去。
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  // 遮罩自己必须可聚焦，否则打开时焦点仍留在正文里 —— 于是 Tab 会把用户
  // 带到遮罩**后面**的链接上（视觉上被盖住，焦点却在那儿）。
  backdrop.setAttribute('tabindex', '-1');
  backdrop.append(imageElement(doc, image));
  return backdrop;
}

/** 遮罩里那张图。`setAttribute` 而不是 `img.src = …`：后者会把相对路径解析成绝对 URL。 */
function imageElement(doc: Document, image: LightboxImage): HTMLImageElement {
  const img = doc.createElement('img');
  img.setAttribute('src', image.src);
  img.setAttribute('alt', image.alt);
  return img;
}

/** 换图。遮罩里那张图永远是**第一个**子节点，这条不变量只有这一处依赖。 */
function setImage(overlay: Element, image: LightboxImage): void {
  const img = overlay.children[0];
  if (img === undefined) {
    throw new Error('灯箱遮罩里没有图片 —— 遮罩只该由 buildOverlay 造出来。');
  }
  img.setAttribute('src', image.src);
  img.setAttribute('alt', image.alt);
}
