/**
 * 录制式 DOM 替身 —— 渲染树落地层（`mount.ts` / `math/paint.ts`）的测试共用夹具。
 *
 * ## 为什么要抽成一个模块
 *
 * 两个测试文件用的是同一套替身：`mount.test.ts`（建树 + 行内公式）与
 * `math/paint.test.ts`（公式画上去）。各写一份的话，两边会慢慢分叉 ——
 * 而替身一旦分叉，"两处验的是同一个 DOM 契约"这件事就没人保证了。
 * 这是项目里"测试替身只能有一份真源"的一贯做法。
 *
 * ## 它不是 mock
 *
 * 它实现的是 `mount.ts` / `math/paint.ts` 真正用到的那几个 DOM API，语义按
 * DOM 规范来，`mount.ts` 一行都不用改，也拿不到"这是测试"的信号。
 *
 * | API | 替身怎么做 |
 * |---|---|
 * | `createElement` / `createTextNode` | 建节点（文本节点逐字符记原文） |
 * | `setAttribute` | **断言值必须是 `string`**（见下） |
 * | `append` / `replaceChildren` | 展开 `DocumentFragment` —— 漏展开等于内容不显示；并**按规范把节点从原父节点摘下来**（见下） |
 * | `replaceChild(newChild, oldChild)` | 换标签用（图片块把 `p` 换成 `figure`）。摘旧的、挂新的、按原位置插入 |
 * | `parentNode` / `ownerDocument` | 真 DOM 的 `Node` 成员。前者是"摘下来"的前提，后者是 mounter 建新元素的来源 |
 * | `addEventListener` / `dispatchEvent` | 按**目标 → 逐级祖先 → 文档**派发；事件对象是 `FakeEvent`（只实现用到的那几个成员） |
 * | `focus()` / `document.activeElement` | 真 DOM 的焦点。灯箱要验"打开时焦点进遮罩、关闭时还给原来那个元素" |
 * | `remove()` | 把自己从父节点上摘下来。灯箱关闭时**整个摘掉遮罩**，靠的就是它 |
 * | `document.body` | 惰性造一个（真文档也有）。灯箱的遮罩挂在它下面 |
 * | `innerHTML = s` | **清空子节点**，并记下 `s`；**不解析**（见下） |
 * | `textContent = s` | **清空子节点**，放一个文本节点 `s`（真 DOM 的语义） |
 *
 * ## 为什么要实现 `parentNode` 与"摘下来"的语义
 *
 * `append` 在真 DOM 里**会把节点从它原来的父节点移走**。替身早先只是 `push`，
 * 于是同一个节点可以同时出现在两处 —— 而"同一棵树被建了两遍"这种缺陷
 * 在真机上表现为内容消失，在替身上却会安静通过。加了父节点指针之后，
 * `append` / `replaceChildren` / `replaceChild` 三个都按规范搬节点。
 *
 * 这不是为了某一条用例，而是**替身的正确性本来就该按规范**：
 * 「它不是 mock」那段话的另一面 —— 替身一旦在语义上偷懒，用它写的断言
 * 就只能证明"我们调了哪个 API"，证明不了"结果是对的"。
 *
 * 两条硬断言（不是记录，是直接抛）：
 *
 * * `setAttribute` 的值必须是 `string`。`render.ts` 的 `attr()` 刻意做了强制
 *   转换（markdown-it 会给有序列表塞数字型的 `start`），这条让它在**整份语料**
 *   上被验证，而不是只测一个样例。
 * * `DocumentFragment` 漏进树里要炸 —— 浏览器不会渲染碎片的内容。
 *
 * ## `innerHTML` 为什么**不解析**
 *
 * 解析 HTML 等于在这里再写一个 HTML 解析器，那份实现的正确性没人守得住。
 * 替身要验的是"**我们调了哪个 API、参数是什么、什么顺序**"，不是"浏览器怎么
 * 解析"—— 后者是 DOM 规范保证的，不属于我们该测的东西。
 *
 * 代价是：设过 `innerHTML` 的元素已经不是渲染树的形状，没法走
 * "两条落地路径产出同一棵树"的对账。所以 `toRenderTree` 对它**报错**，
 * 而不是静默给出一个空子树 —— 见那里的注释。
 */

import { createNode, type MountOptions } from './mount.ts';
import { type RenderNode } from './node.ts';

/**
 * 替身事件对象。只实现我们要用的那几个成员。
 *
 * `target` 在**整条冒泡路径上都不变** —— 它是"谁触发的"，不是"谁正在处理"。
 * 灯箱靠 `target === 遮罩根` 判"点到的是背景"，判据是否成立全看这一条，
 * 所以它必须按规范来。
 */
export interface FakeEvent {
  readonly type: string;
  /** 触发它的节点。文档级事件在没有任何元素聚焦时是 `null`。 */
  readonly target: FakeNode | null;
  /** 键盘事件的键名（`'Escape'`）；非键盘事件是 `undefined`。 */
  readonly key: string | undefined;
  readonly defaultPrevented: boolean;
  /** 冒泡是否已被 `stopPropagation()` 掐断。 */
  readonly stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/** 事件处理函数。 */
export type FakeListener = (event: FakeEvent) => void;

/** 替身文本节点。 */
export interface FakeText {
  readonly kind: 'text';
  readonly text: string;
  /** 真 DOM 的 `Node.parentNode`。**生产代码只读**；写它的只有替身自己。 */
  parentNode: FakeElement | FakeFragment | null;
}

/** 替身文档碎片。它**不允许**出现在最终的树里（见 `toRenderTree`）。 */
export interface FakeFragment {
  readonly kind: 'fragment';
  readonly children: FakeNode[];
  /**
   * 碎片自己**从不入树**（`append` 会把它展开成子节点），所以它永远是 `null`。
   *
   * 但它的**子节点**在被 `append` 进碎片的那一刻就有了父节点 —— 这与真 DOM 一致，
   * 也是"碎片展开时要把子节点搬走"这句话能成立的前提。
   */
  readonly parentNode: null;
  append(...nodes: FakeNode[]): void;
}

/** 替身元素。 */
export interface FakeElement {
  readonly kind: 'element';
  readonly tag: string;
  /**
   * 真 DOM 的 `Element.tagName`：HTML 元素是**大写**的（`createElement('div').tagName === 'DIV'`）。
   *
   * 替身里的节点是普通对象，`instanceof HTMLImageElement` 这类判据在替身上永远为假 ——
   * 所以生产代码要问"这个元素是什么标签"时只能读 `tagName`。大小写按规范来：
   * 生产代码里那句 `.toLowerCase() !== 'img'` 在真机与替身上都得成立。
   */
  readonly tagName: string;
  readonly attrs: Record<string, string>;
  readonly children: FakeNode[];
  /** 真 DOM 的 `Node.parentNode`。**生产代码只读**；写它的只有替身自己。 */
  parentNode: FakeElement | FakeFragment | null;
  /**
   * 真 DOM 的 `Node.ownerDocument`。
   *
   * mounter 拿到的是**元素**（`mount(el, ctx)`），要建新元素就只能问它要文档 ——
   * 所以替身必须给出这一项，否则"换标签"那条路径在替身上跑不起来
   * （真 DOM 一直有，缺了它只会让测试与真机行为分叉）。
   */
  readonly ownerDocument: Document;
  /** 最后一次 `innerHTML = …` 写进来的值；从没设过是 `null`。 */
  innerHTML: string | null;
  /** 最后一次 `textContent = …` 写进来的值；从没设过是 `null`。 */
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  /** 把 `newChild` 放在 `oldChild` 原来的位置上，并交回 `oldChild`。 */
  replaceChild(newChild: FakeNode, oldChild: FakeNode): FakeNode;
  /** 注册监听。同一个函数注册两次只算一次（`Set` 的语义，与 DOM 一致）。 */
  addEventListener(type: string, handler: FakeListener): void;
  removeEventListener(type: string, handler: FakeListener): void;
  /** 触发一次事件：先在 `this` 上，再沿父链向上（真 DOM 的冒泡）。 */
  dispatchEvent(event: FakeEvent): boolean;
  /** 聚焦。会把文档的 `activeElement` 指过来。 */
  focus(): void;
  /** 把自己从父节点上摘下来。没有父节点时什么都不做（真 DOM 的 `ChildNode.remove`）。 */
  remove(): void;
  /** 监听表。**替身内部用**，测试不该直接读它（用 `fake.log` 看注册流水）。 */
  readonly listeners: Map<string, Set<FakeListener>>;
}

/** 替身节点。 */
export type FakeNode = FakeFragment | FakeElement | FakeText;

/** 一次替身 DOM 会话：掏出一个 `Document` 替身和一份调用日志。 */
export interface FakeDom {
  readonly document: Document;
  readonly log: string[];
  /** 在某元素上触发一次 `click`（沿父链冒泡，最后到文档）。 */
  click(target: FakeElement): FakeEvent;
  /** 触发一次 `keydown`：目标取当前聚焦元素，没有就是文档本身。 */
  keydown(key: string): FakeEvent;
  /** 当前聚焦的替身元素 —— 真 DOM 的 `document.activeElement`。 */
  activeElement(): FakeElement | null;
}

/**
 * 造一次替身会话。
 *
 * `log` 是**调用流水**（不是状态快照）：顺序敏感的断言（"容器只被碰一次"、
 * "画完公式就不再挂子节点"）都靠它。
 */
export function createFakeDom(): FakeDom {
  const log: string[] = [];

  /** 文档级监听（灯箱的 `Escape` 挂在文档上）。 */
  const docListeners = new Map<string, Set<FakeListener>>();
  /** 当前聚焦元素 —— 真 DOM 的 `document.activeElement`。 */
  let focusedNode: FakeElement | null = null;
  /** 惰性造的 `<body>`。真文档一定有，替身按需给（没人问就不造）。 */
  let bodyElement: FakeElement | null = null;

  /** 造一个事件对象。两个内部标记用闭包变量，接口上只暴露只读视图。 */
  const makeEvent = (type: string, target: FakeNode | null, key?: string): FakeEvent => {
    const event = {
      type,
      target,
      key,
      defaultPrevented: false,
      stopped: false,
      preventDefault(): void {
        event.defaultPrevented = true;
      },
      stopPropagation(): void {
        event.stopped = true;
      },
    };
    return event;
  };

  /** 从 `start` 到根的祖先链（不含文档）。 */
  const ancestorChain = (start: FakeElement | null): FakeElement[] => {
    const chain: FakeElement[] = [];
    let node = start;
    while (node !== null) {
      chain.push(node);
      const parent = node.parentNode;
      node = parent !== null && parent.kind === 'element' ? parent : null;
    }
    return chain;
  };

  const invoke = (
    listeners: Map<string, Set<FakeListener>>,
    event: FakeEvent & { stopped: boolean },
  ): void => {
    const set = listeners.get(event.type);
    if (set === undefined) {
      return;
    }
    for (const handler of [...set]) {
      handler(event);
      if (event.stopped) {
        return;
      }
    }
  };

  /**
   * 触发一次事件：**目标 → 逐级祖先 → 文档**。
   *
   * 文档要参与进来，是因为灯箱把 `Escape` 挂在文档上（键盘事件在真机上
   * 总是会冒到文档）。替身里没有"文档是元素的最终祖先"这层结构，所以显式补一步 ——
   * 少了它，"按 Esc 关灯箱"这条路径在替身上根本跑不起来。
   */
  const fire = (target: FakeElement | null, event: FakeEvent): void => {
    const mutable = event as FakeEvent & { stopped: boolean };
    for (const element of ancestorChain(target)) {
      invoke(element.listeners, mutable);
      if (mutable.stopped) {
        return;
      }
    }
    invoke(docListeners, mutable);
  };

  // 先声明文档、后声明三个 `createXxx`：它们是**函数声明**，会被提升，
  // 所以这样写没有先后问题。反过来写就得让 `ownerDocument` 去补一个后填的引用，
  // 那才是真的绕。
  const doc = {
    createTextNode,
    createElement: makeElement,
    createDocumentFragment,
    /**
     * 真 DOM 的 `document.activeElement`。
     *
     * 用取值器而不是方法，是因为生产代码读的就是这个属性名 ——
     * 写成 `activeElement()` 的话，`lightbox.ts` 里那句 `doc.activeElement`
     * 在替身上拿到的是函数本身，于是"记住打开前的焦点"会静默记成一个函数。
     */
    get activeElement(): FakeElement | null {
      return focusedNode;
    },
    /** 惰性造的 `<body>`。灯箱的遮罩挂在它下面。 */
    get body(): FakeElement {
      bodyElement ??= makeElement('body');
      return bodyElement;
    },
    addEventListener(type: string, handler: FakeListener): void {
      log.push(`addEventListener <document> ${type}`);
      const set = docListeners.get(type) ?? new Set<FakeListener>();
      set.add(handler);
      docListeners.set(type, set);
    },
    removeEventListener(type: string, handler: FakeListener): void {
      log.push(`removeEventListener <document> ${type}`);
      docListeners.get(type)?.delete(handler);
    },
    dispatchEvent(event: FakeEvent): boolean {
      fire(focusedNode, event);
      return !event.defaultPrevented;
    },
  } as unknown as Document;

  /**
   * 认父。
   *
   * 碎片那一支直接跳过 —— `FakeFragment.parentNode` 的类型就是 `null`（碎片从不入树，
   * 它只当 `append` 的搬运工）。把这条不变量写成类型、而不是写成注释，代价就是
   * 每次认父都要显式跳过一次；换来的是"碎片被挂进树里"这件事**编译期**就不可表达。
   */
  const reparent = (node: FakeNode, parent: FakeElement | FakeFragment | null): void => {
    if (node.kind === 'fragment') {
      return;
    }
    node.parentNode = parent;
  };

  /** 把节点从它当前的父节点上摘下来 —— 真 DOM 的 `append` 就是这个语义。 */
  const detach = (node: FakeNode): void => {
    const parent = node.parentNode;
    if (parent === null) {
      return;
    }
    const index = parent.children.indexOf(node);
    if (index >= 0) {
      parent.children.splice(index, 1);
    }
    reparent(node, null);
  };

  /**
   * 挂进 `owner`，并把 `DocumentFragment` 展开。
   *
   * 展开时**清空碎片自己的子节点列表** —— 真 DOM 把碎片的子节点**搬走**，
   * 碎片随即变空。留着引用的话，同一个碎片再挂一次会把内容复制一份。
   */
  const attach = (owner: FakeElement | FakeFragment, nodes: readonly FakeNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'fragment') {
        const moved = node.children.slice();
        node.children.length = 0;
        attach(owner, moved);
        continue;
      }
      detach(node);
      reparent(node, owner);
      owner.children.push(node);
    }
  };

  /** 清空子节点（`innerHTML` / `textContent` 赋值的第一步）。子节点要认父为空。 */
  const clearChildren = (owner: FakeElement): void => {
    for (const child of owner.children) {
      reparent(child, null);
    }
    owner.children.length = 0;
  };

  function createTextNode(text: string): FakeText {
    log.push(`createTextNode ${JSON.stringify(text)}`);
    return { kind: 'text', text, parentNode: null };
  }

  function makeElement(tag: string): FakeElement {
    // 两个写入型属性都存在闭包里，因为要把**每一次写入**都记进 log ——
    // 而对象字面量里的 getter / setter 正好能同时做到"留痕"和"存值"。
    let innerHTML: string | null = null;
    let textContent: string | null = null;

    const element = {
      kind: 'element' as const,
      tag,
      // 真 DOM 的 `Element.tagName` 对 HTML 元素是大写的（`createElement('div')` → `'DIV'`）。
      tagName: tag.toUpperCase(),
      attrs: {} as Record<string, string>,
      children: [] as FakeNode[],
      parentNode: null as FakeElement | FakeFragment | null,
      listeners: new Map<string, Set<FakeListener>>(),

      get ownerDocument(): Document {
        return doc;
      },

      get innerHTML(): string | null {
        return innerHTML;
      },

      set innerHTML(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.innerHTML 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`innerHTML ← <${tag}> ${value.length} 字符`);
        innerHTML = value;
        // 真 DOM：设 innerHTML 会**替换**全部子节点。替身不解析字符串，
        // 但必须如实清空 —— 否则"渲染成功"之后旧的兜底文本还挂在树上。
        clearChildren(element);
      },

      get textContent(): string | null {
        return textContent;
      },

      set textContent(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.textContent 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`textContent ← <${tag}> ${JSON.stringify(value)}`);
        textContent = value;
        // 顺带把 `innerHTML` 那条记录清掉。它记的是"子树被字符串换过、不可信"，
        // 而 `textContent` 之后子树是一颗干净的文本节点 —— 可以做对账了。
        // 不清的话，"先渲染成功（设过 innerHTML）、再降级成源码（设 textContent）"
        // 这条路径会被 `toRenderTree` 以"曾经设过 innerHTML"为由否掉，
        // 而它其实完全合法。
        innerHTML = null;
        clearChildren(element);
        if (value !== '') {
          element.children.push({ kind: 'text', text: value, parentNode: element });
        }
      },

      setAttribute(name: string, value: string) {
        // 见文件头：这不是记录，是断言。
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}> 的 ${name} 属性不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`setAttribute <${tag}> ${name}=${JSON.stringify(value)}`);
        element.attrs[name] = value;
      },

      append(...nodes: FakeNode[]) {
        log.push(`append → <${tag}>`);
        attach(element, nodes);
      },

      replaceChildren(...nodes: FakeNode[]) {
        log.push(`replaceChildren → <${tag}>`);
        clearChildren(element);
        attach(element, nodes);
      },

      replaceChild(newChild: FakeNode, oldChild: FakeNode): FakeNode {
        const index = element.children.indexOf(oldChild);
        if (index < 0) {
          // 真 DOM 抛 NotFoundError。替身直接抛，理由与文件头那两条硬断言相同：
          // 静默什么都不做会让"换标签"这条路径看起来成功了。
          throw new Error(
            `<${tag}>.replaceChild 的 oldChild 不是它的子节点 —— 真 DOM 会抛 NotFoundError。`,
          );
        }
        log.push(
          `replaceChild <${tag}> <${describe(oldChild)}> → <${describe(newChild)}>`,
        );
        element.children.splice(index, 1);
        reparent(oldChild, null);

        // 插到 oldChild **原来的位置**，而不是末尾 —— 位置错了在多块文档里
        // 会表现为"这一块跑到别处去了"，而块的数量与顺序恰好都对。
        const moved = newChild.kind === 'fragment' ? newChild.children.slice() : [newChild];
        if (newChild.kind === 'fragment') {
          newChild.children.length = 0;
        }
        for (const child of moved) {
          detach(child);
          reparent(child, element);
        }
        element.children.splice(index, 0, ...moved);

        return oldChild;
      },

      addEventListener(type: string, handler: FakeListener): void {
        log.push(`addEventListener <${tag}> ${type}`);
        const set = element.listeners.get(type) ?? new Set<FakeListener>();
        set.add(handler);
        element.listeners.set(type, set);
      },

      removeEventListener(type: string, handler: FakeListener): void {
        log.push(`removeEventListener <${tag}> ${type}`);
        element.listeners.get(type)?.delete(handler);
      },

      dispatchEvent(event: FakeEvent): boolean {
        fire(element, event);
        return !event.defaultPrevented;
      },

      focus(): void {
        log.push(`focus → <${tag}>`);
        focusedNode = element;
      },

      remove(): void {
        log.push(`remove <${tag}>`);
        // `detach` 自己会处理"没有父节点"（真 DOM 的 `remove()` 也不会抛）。
        detach(element);
      },
    };

    return element;
  }

  function createDocumentFragment(): FakeFragment {
    log.push('createDocumentFragment');
    const children: FakeNode[] = [];
    const fragment: FakeFragment = {
      kind: 'fragment',
      children,
      parentNode: null,
      append(...nodes: FakeNode[]) {
        log.push('append → <fragment>');
        attach(fragment, nodes);
      },
    };
    return fragment;
  }

  // 这个 cast 是**类型形式**，不是"绕过检查"：替身实现的就是落地层用到的那几个
  // 方法，其余 Document 成员从不触碰（真碰了就是这里报 undefined，而不是静默通过）。
  return {
    document: doc,
    log,

    click(target: FakeElement): FakeEvent {
      log.push(`click → <${target.tag}>`);
      const event = makeEvent('click', target);
      fire(target, event);
      return event;
    },

    keydown(key: string): FakeEvent {
      log.push(`keydown ${JSON.stringify(key)}`);
      // 真 DOM 里键盘事件的目标是**当前聚焦的元素**（没有就是 body）。
      const event = makeEvent('keydown', focusedNode, key);
      fire(focusedNode, event);
      return event;
    },

    activeElement(): FakeElement | null {
      return focusedNode;
    },
  };
}

/** log 里怎么称呼一个节点。 */
function describe(node: FakeNode): string {
  if (node.kind === 'text') {
    return 'text';
  }
  if (node.kind === 'fragment') {
    return 'fragment';
  }
  return node.tag;
}

/**
 * 直接造一个替身元素，走的是 `createElement`。
 *
 * ⚠️ 替身的 `createElement` **不记 log**（记 log 的是 `createTextNode` /
 * `createDocumentFragment` / `append` / `setAttribute` 这些）。所以
 * `assert.deepEqual(fake.log, [])` 那种断言表达的是"**没碰那个元素**"，
 * 不是"什么都没造出来"—— 这条区分是有用的，别再把它写反。
 *
 * 这个注释本身修过一次错：原来写着"绕过 `createElement`、不记 log"，
 * 我又把它改成了"走 `createElement`、**会**记 log"。两版各对一半 ——
 * 实现从头到尾是 `document.createElement`，而它恰恰不记 log。
 * 一次把话说全（`blocks.test.ts` 有一条断言依赖后半句）。
 */
export function fakeElement(fake: FakeDom, tag: string): FakeElement {
  return (fake.document.createElement as (tag: string) => FakeElement)(tag);
}

/**
 * 替身攒出的树 → 渲染树。碎片出现即为缺陷。
 *
 * 设过 `innerHTML` 的元素**报错**：它的子树已经不是渲染树的形状了，
 * 继续走等于拿一棵空树去对账，会得出"一致"这种假结论。
 */
export function toRenderTree(nodes: readonly FakeNode[]): RenderNode[] {
  return nodes.map((node): RenderNode => {
    if (node.kind === 'text') {
      return { kind: 'text', text: node.text };
    }
    if (node.kind === 'fragment') {
      throw new Error('DocumentFragment 漏进了树里 —— 它的内容不会被渲染出来');
    }
    if (node.innerHTML !== null) {
      throw new Error(
        `替身 <${node.tag}> 的子树被 innerHTML 换掉了（${node.innerHTML.length} 字符）—— ` +
          '它不再是渲染树的形状，无法参与"两条落地路径产出同一棵树"的对账。' +
          '（对账路径上不该注入公式渲染器：行内公式会被画成 KaTeX 的 HTML。）',
      );
    }
    return {
      kind: 'element',
      tag: node.tag,
      attrs: { ...node.attrs },
      children: toRenderTree(node.children),
    };
  });
}

/**
 * 把一批渲染节点挂进替身文档，并收窄回替身类型。
 *
 * `createNode` 的签名返回 DOM 标准的 `Node`，而我们明知替身给的是 `FakeNode`。
 * 这个 cast 是唯一的形式谎言，并且有运行时兜底：真拿到不是替身的对象，
 * `toRenderTree` 立刻会炸，而不是静默放过。
 */
export function mountAll(
  nodes: readonly RenderNode[],
  doc: Document,
  options: MountOptions = {},
): FakeNode[] {
  return nodes.map((node) => createNode(node, doc, options) as unknown as FakeNode);
}
