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
 * | `getAttribute` | 真 DOM 的 `Element.getAttribute`，**没有的属性交回 `null`**（不是 `undefined`）。T9c 第六批加的：在那之前替身只**写**过属性 —— 生产代码也确实没读过 |
 * | `removeAttribute` | 真 DOM 的 `Element.removeAttribute`。虚拟化用它摘掉"这一块还是骨架"的标记 —— 重块等接近视口才挂（§4.2 的视口优先），挂上之后那个标记必须**消失**：留着的话 CSS 会一直把已经渲染好的块按骨架画（`table/paint.ts` 那边选择不删属性是它自己的取舍，理由见那个文件） |
 * | `append` / `replaceChildren` | 展开 `DocumentFragment` —— 漏展开等于内容不显示；并**按规范把节点从原父节点摘下来**（见下） |
 * | `replaceChild(newChild, oldChild)` | 换标签用（图片块把 `p` 换成 `figure`）。摘旧的、挂新的、按原位置插入 |
 * | `parentNode` / `ownerDocument` | 真 DOM 的 `Node` 成员。前者是"摘下来"的前提，后者是 mounter 建新元素的来源 |
 * | `firstChild` | 真 DOM 的 `Node.firstChild`，**含文本节点**。表格把表头内容搬进按钮时用它 —— 用 `children` 会在真机上丢掉表头文字。⚠️ 替身的 `children` **也含文本节点**（它建模的是 `childNodes`），与真 DOM 的 `children` 不同 —— 详见 `FakeElement.children` 那条注 |
 * | `importNode(node, deep)` | 真 DOM 的 `Document.importNode`。应用侧的 `svg.ts`（第八条 DOM 边界的**真实现**）用它把 `DOMParser` 解析出的节点搬进本文档 —— 替身里只有一个文档身份，"搬"就是原样交回。`deep` 记进 log：浅拷贝的产物 SVG 子树是空的，图上一个元素都没有 |
 * | `addEventListener` / `dispatchEvent` | 按**目标 → 逐级祖先 → 文档**派发；事件对象是 `FakeEvent`（只实现用到的那几个成员：`key` / `deltaY` / `clientX` / `clientY` / `pointerId`）。注册时给的 `passive` 会记进 log —— 替身没有浏览器的事件派发机制，"是不是 passive"在行为上无从体现，而它恰恰是载荷性的（见 `FakeElement.addEventListener`） |
 * | `focus()` / `document.activeElement` | 真 DOM 的焦点。灯箱要验"打开时焦点进遮罩、关闭时还给原来那个元素" |
 * | `remove()` | 把自己从父节点上摘下来。灯箱关闭时**整个摘掉遮罩**，靠的就是它 |
 * | `document.body` | 惰性造一个（真文档也有）。灯箱的遮罩挂在它下面 |
 * | `innerHTML = s` | **清空子节点**，并记下 `s`；**不解析**（见下） |
 * | `textContent = s` | **清空子节点**，放一个文本节点 `s`（真 DOM 的语义） |
 * | `insertBefore(new, ref)` | 插到 `ref` **之前**（`ref` 为 `null` 则追加到末尾）。`ref` 不是子节点时**抛** NotFoundError —— 与 `replaceChild` 同一个立场 |
 * | `style.height` / `style.minHeight` / `style.transform` | 常驻的样式对象，**只有这三个实现**（`height` 撑占位高、`minHeight` 撑骨架的估算高、`transform` 写缩放舞台），写入记 log；对象被 `Object.freeze` —— 写第四个样式属性当场抛，而不是安静地多出一个属性 |
 * | `getBoundingClientRect()` | 返回 `fake.setRect()` 注入的矩形，**默认全 0**（真 DOM 对未渲染元素也是这样，是规范行为不是宽容）。每次读记 log |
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
  /**
   * 滚轮事件的纵向滚动量（`wheel`）。
   *
   * 不适用的事件类型上是 `0` —— 真 DOM 里 `WheelEvent` 之外的事件根本没有这个成员，
   * 而替身的事件是**一个**对象（见文件头"它不是 mock"）：把用不到的字段定成 0，
   * 比在每个处理器里判 `undefined` 更接近"真机上也读不到"这件事的**后果**
   * （真机上读到的是 `undefined`，写进算术里就是 `NaN`）。
   */
  readonly deltaY: number;
  /** 指针 / 滚轮的视口坐标。不适用的事件类型上是 `0`。 */
  readonly clientX: number;
  readonly clientY: number;
  /** 指针事件的 id。不适用的事件类型上是 `0`。 */
  readonly pointerId: number;
  readonly defaultPrevented: boolean;
  /** 冒泡是否已被 `stopPropagation()` 掐断。 */
  readonly stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/** 事件处理函数。 */
export type FakeListener = (event: FakeEvent) => void;

/**
 * 注册监听时的选项。只记 `passive` —— 它是本项目唯一**载荷性**的一项
 * （理由见 `addEventListener` 的注）。
 */
export interface FakeListenerOptions {
  readonly passive?: boolean;
}

/** 替身文本节点。 */
export interface FakeText {
  readonly kind: 'text';
  /**
   * 真 DOM 的 `Node.nodeType`。文本节点是 `3`。
   *
   * 替身里判"这是不是文本"本来可以看 `kind`，但**生产代码不能看 `kind`** ——
   * 它在真机上不存在。而真 DOM 判文本的正规办法就是 `nodeType`（`Node.TEXT_NODE`），
   * 所以替身必须给出这一项：不给的话，"遍历正文收集文本节点"这类代码
   * **在替身上根本写不出来**，于是只能靠真机看 —— 而那正是本仓要躲的。
   *
   * ⚠️ 别写 `instanceof Text`：替身节点是普通对象，那个判据在替身上永远为假
   * （与 `measurable` 里那条注释同一个坑）。
   */
  readonly nodeType: 3;
  /**
   * 真 DOM 的 `Text.data` —— **就是 `text` 本身**（同一个串）。
   *
   * 替身内部一直叫它 `text`，但生产代码在真机上只能写 `.data`（`Node.nodeValue`
   * 也行，但那是给"任意节点"用的；文本节点自带的是 `data`）。给这个别名是为了
   * 让"收集正文里的文本节点"这类代码在替身上也跑得起来 —— 否则那段代码只能
   * 靠真机看，而那正是本仓要躲的。两个名字指向同一个串，不会分叉。
   */
  readonly data: string;
  readonly text: string;
  /** 真 DOM 的 `Node.parentNode`。**生产代码只读**；写它的只有替身自己。 */
  parentNode: FakeElement | FakeFragment | null;
  /** 把自己从父节点上摘下来（真 DOM 的 `ChildNode.remove`，文本节点也有）。 */
  remove(): void;
}

/** 替身文档碎片。它**不允许**出现在最终的树里（见 `toRenderTree`）。 */
export interface FakeFragment {
  readonly kind: 'fragment';
  /** 真 DOM 的 `Node.nodeType`。文档碎片是 `11`。 */
  readonly nodeType: 11;
  readonly children: FakeNode[];
  /**
   * 真 DOM 的 `Node.childNodes`。**就是 `children` 本身**（替身的 `children`
   * 建模的正是 `childNodes`，见 `FakeElement.children` 那条注）——
   * 给这个名字是为了让生产代码有一个在真机与替身上**都正确**的遍历入口。
   */
  readonly childNodes: readonly FakeNode[];
  /**
   * 碎片自己**从不入树**（`append` 会把它展开成子节点），所以它永远是 `null`。
   *
   * 但它的**子节点**在被 `append` 进碎片的那一刻就有了父节点 —— 这与真 DOM 一致，
   * 也是"碎片展开时要把子节点搬走"这句话能成立的前提。
   */
  readonly parentNode: null;
  append(...nodes: FakeNode[]): void;
}

/**
 * 替身元素的行内样式。
 *
 * 真 DOM 的 `el.style` 是**一个常驻对象**（`CSSStyleDeclaration`），读两次拿到的是
 * 同一个引用。所以替身也返回同一个对象 —— 读一次存下来再拿去改，必须仍然生效。
 *
 * ## 实现哪些属性 = 生产代码**该写**哪些属性
 *
 * 今天三个，三个都是"某一层的唯一输出"：
 *
 * | 属性 | 谁写 | 不写会怎样 |
 * |---|---|---|
 * | `height` | `apps/desktop/src/reading/virtual.ts` 的占位块 | 占位高算错 = 滚动条长度失真 |
 * | `minHeight` | 同上，**骨架**那一支 | 骨架以"源码块的身高"被回填进模型，真产物挂上来再长回去 = 滚动时跳 |
 * | `transform` | `packages/md-render/src/graph/viewer.ts` 的**产物** | 图缩放 / 平移不动 |
 *
 * 三个都记进 log（`style.height ← <div> 320px`），于是"占位高算错了"与
 * "`transform` 里混进了 `NaN`"这两件事在断言里都是可读的。
 *
 * ⚠️ 骨架写的是 `minHeight` 而**不是** `height`：源码比估算还长时不该裁它。
 * 两者是同一个立场的两个出口（"给这一块一个确定的高度"），所以放在一起。
 *
 * ## 其余属性一律**写不进去**（`Object.freeze`）
 *
 * 这段注释以前写着"真 DOM 上设 `el.style.color` 不会报错，替身上会（`undefined`
 * 不是对象）"—— 那句话是**假的**：`style` 就是一个普通对象，`style.color = 'red'`
 * 会**安静地**加上一个属性，然后谁也不会发现。
 *
 * 现在它成真了：`Object.freeze` 之后，写一个没实现的样式属性在严格模式（ESM）
 * 下当场抛 `TypeError`。这是有意的 —— 本项目该写哪些样式属性是可枚举的，
 * 顺手多写一个应当被**看见**，而不是被一个宽容的替身吞掉。
 * （`freeze` 不影响取值器 / 设值器：`style.height = …` 照旧调用那个 setter。）
 */
export interface FakeStyle {
  height: string;
  /**
   * 骨架块的**估算**占位高（`virtual.ts` 的推迟分支）。
   *
   * 与 `height` 是同一个立场的两个出口：占位块撑"窗口之外那一段有多高"，
   * 骨架撑"这一块还没渲染出来时有多高"。写 `minHeight` 而不是 `height`：
   * 源码比估算长时（一个 60 行的 mermaid 块）不该把内容裁掉。
   */
  minHeight: string;
  transform: string;
}

/**
 * 替身元素的 `getBoundingClientRect()` 返回值（真 DOM 的 `DOMRect` 子集）。
 *
 * `top` 是**可注入**的，因为虚拟化算"这一块占多少内容高度"用的是相邻两块 `top` 之差
 * （见 `FakeDom.setRect`）：`height` 只是 border-box，不含外边距，拿它当块高会把
 * 段距整个丢掉。
 */
export interface FakeRect {
  readonly x: number;
  readonly y: number;
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** 替身元素。 */
export interface FakeElement {
  readonly kind: 'element';
  /**
   * 真 DOM 的 `Node.nodeType`。元素是 `1`。
   *
   * 与 `FakeText.nodeType` 同一条理由：生产代码要判"这个子节点是不是文本"
   * 只能用 `nodeType`（真 DOM 的正规办法），替身就得给出来。
   */
  readonly nodeType: 1;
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
  /**
   * 表单控件的**状态**：`<input>` / `<select>` 的 `value` / `checked` / `disabled`。
   *
   * ⚠️ 这三个名字建模的是真 DOM 的 **property**，不是 attribute —— 两者在真机上
   * 本来就分家：用户在输入框里打字只改 property（`value` 属性还停在初始值上），
   * 勾选框被点一下也只改 property。所以**读"用户现在输的是什么"一律读这三个**，
   * 用 `getAttribute('value')` 去读会拿到**旧值**，而屏幕上什么都看不出来。
   *
   * 替身里它们是普通的可写字段，初值 `''` / `false` / `false`。
   *
   * ⚠️ 一处**刻意的简化**，且它让替身比真机**更严**：真 DOM 里 `<input checked>`
   * 这个 **attribute** 会决定初始的 checkedness（没被用户碰过时），替身**不**建
   * 这条联动 —— 于是"写 attribute、指望 property 跟着变"的实现在这里就红。
   * 那正是想要的（生产代码只用 property），但它是分歧，不是缺陷，写下来免得
   * 将来有人按真机规则去"修"它。
   */
  value: string;
  checked: boolean;
  disabled: boolean;
  /**
   * 替身把 `childNodes` 建模成了 `children`（**含文本节点**）。
   *
   * ⚠️ 真 DOM 的 `Element.children` **只有元素**，文本节点不在里面 —— 这是本替身
   * 与真 DOM 唯一一处**语义分叉**，也是"测试绿、真机错"的经典来源。所以生产代码
   * 要遍历子树时一律用 `childNodes`（下面那个别名），**不要**用 `children`。
   */
  readonly children: FakeNode[];
  /**
   * 真 DOM 的 `Node.childNodes` —— **就是 `children` 本身**。
   *
   * 这个别名存在的唯一理由是让生产代码有一个在真机与替身上**都正确**的入口：
   * 写 `el.childNodes` 时两边拿到的是同一件事（含文本节点），写 `el.children`
   * 时两边**不是**同一件事。T9d 第三批的逐字高亮要按文档顺序收集文本节点，
   * 所以把它补上 —— 否则那段代码在替身上根本跑不起来，只能靠真机看。
   */
  readonly childNodes: readonly FakeNode[];
  /**
   * 真 DOM 的 `Node.firstChild` —— **含文本节点**，这正是它必须存在的原因。
   *
   * 表格的表头按钮要把表头原有的内容搬进按钮里（`table/paint.ts`），而
   * `children` 在真 DOM 上**只有元素**：拿它逐个搬，`| 数量 |` 这种"整格就是
   * 一个文字节点"的表头会把文字**丢掉**。而替身的 `children` 里恰好含文本节点，
   * 于是那种写法在替身上反而是对的 —— 又一条"测试绿、真机错"。
   * 生产代码用 `firstChild`，替身就按规范把它给出来。
   */
  readonly firstChild: FakeNode | null;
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
  /** 真 DOM 的 `Element.removeAttribute`。摘"这一块还是骨架"的标记用它（见文件头）。 */
  removeAttribute(name: string): void;
  /**
   * 真 DOM 的 `Element.getAttribute`。**没有的属性交回 `null`**，不是 `undefined`
   * —— 规范如此，而调用方常写成 `!== null` 当存在性判据，两者混用会静默走反。
   *
   * T9c 第六批加的：阅读态把点击翻译成"哪一格的源码坐标"时，读的正是
   * `data-row` / `data-column`（第五批写上去的）。在这之前替身只写过属性、
   * 从没读过 —— 生产代码也确实没读过。
   */
  getAttribute(name: string): string | null;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  /** 把 `newChild` 放在 `oldChild` 原来的位置上，并交回 `oldChild`。 */
  replaceChild(newChild: FakeNode, oldChild: FakeNode): FakeNode;
  /**
   * 注册监听。同一个函数注册两次只算一次（`Set` 的语义，与 DOM 一致）。
   *
   * `options` 只用于**记录**（`passive` 会进 log）：替身没有浏览器的事件派发机制，
   * 所以"这条监听是不是 passive"在行为上无从体现。但它是**载荷性的** ——
   * 滚轮监听忘了写 `{ passive: false }`，`preventDefault()` 在浏览器里会被忽略
   * （整个页面跟着一起滚），而控制台只留一句警告、功能上"看起来"还是对的。
   * 所以它必须**看得见**。
   */
  addEventListener(type: string, handler: FakeListener, options?: FakeListenerOptions): void;
  removeEventListener(type: string, handler: FakeListener): void;
  /** 触发一次事件：先在 `this` 上，再沿父链向上（真 DOM 的冒泡）。 */
  dispatchEvent(event: FakeEvent): boolean;
  /** 聚焦。会把文档的 `activeElement` 指过来。 */
  focus(): void;
  /** 把自己从父节点上摘下来。没有父节点时什么都不做（真 DOM 的 `ChildNode.remove`）。 */
  remove(): void;
  /**
   * 在 `referenceNode` **之前**插入；`referenceNode` 是 `null` 时追加到末尾。
   *
   * 虚拟化要靠它把窗口内的块**按序**摆好 —— 位置错了不会报错，只会让内容错位
   * （与 `replaceChild` 的道理相同）。`referenceNode` 不是自己的子节点时**抛**，
   * 与真 DOM 的 `NotFoundError` 对齐。
   */
  insertBefore(newNode: FakeNode, referenceNode: FakeNode | null): FakeNode;
  /**
   * 行内样式。虚拟化把 spacer 的高度写在这里。
   *
   * **是取值器，不是方法**：生产代码写的是 `el.style.height = …`，
   * 实现成 `style()` 的话那句在替身上会静默变成一个新增的属性。
   */
  readonly style: FakeStyle;
  /**
   * 量这个元素的盒子。
   *
   * 替身没有布局引擎，所以默认返回**全 0**（真 DOM 对未渲染元素也是这样，
   * 这是规范行为而不是宽容）。测试用 `fake.setRect(el, { height: 42 })` 注入
   * 想要的高度 —— 虚拟化的"实测回填"就靠它复现。
   *
   * 每次调用记进 log：`getBoundingClientRect <div>`。于是"只量了新挂上的那几块"
   * 这条断言写得出来，而"量了 320 次"这种退化也会被看见。
   */
  getBoundingClientRect(): FakeRect;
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
  /**
   * 在输入框上"打一段字"：**先把值写进控件、再派发 `input`**。
   *
   * 两件事必须一次做完，因为它们合起来才是真机上那个事件：`input` 事件的语义
   * 是"值**已经**变成这样了"，只派发不写值的话，处理函数读到的是老值，
   * 而那条断言会以"看起来对"的方式绿掉（处理函数什么都没读到，于是什么都没发生）。
   *
   * ⚠️ 这里写的是控件的 **property**（`target.value`），与真机上用户敲键盘的
   * 效果一致 —— 不是 `setAttribute('value')`（那只改初始值）。
   */
  input(target: FakeElement, value: string): FakeEvent;
  /**
   * 勾选框"被点了一下"：先设 `checked`、再派发 `change`。
   *
   * 复选框的语义事件是 `change`（不是 `input`，也不是 `click`）—— 真机上这三条
   * 都会来，而"哪一条该触发业务"是与实现无关的约定；本项目定的是 `change`。
   */
  toggle(target: FakeElement, checked: boolean): FakeEvent;
  /** 下拉框"选了另一项"：先设 `value`、再派发 `change`（与 `toggle` 同一个理由）。 */
  choose(target: FakeElement, value: string): FakeEvent;
  /** 触发一次 `keydown`：目标取当前聚焦元素，没有就是文档本身。 */
  keydown(key: string): FakeEvent;
  /**
   * 触发一次 `wheel`（滚轮）。
   *
   * @param at 光标位置（视口坐标）。省略则是 `{ x: 0, y: 0 }` ——
   *   缩放锚点就是它，所以"围绕光标缩放"这条判据要靠它才验得出来。
   */
  wheel(
    target: FakeElement,
    deltaY: number,
    at?: { readonly x: number; readonly y: number },
  ): FakeEvent;
  /**
   * 触发一次指针事件（`pointerdown` / `pointermove` / `pointerup`）。
   *
   * 拖拽平移要三条一起用：按下在舞台上、移动与抬起**在文档上** ——
   * 后者是真实行为（指针拖出元素之后 `pointermove` 仍然要收得到）。
   */
  pointer(
    type: 'pointerdown' | 'pointermove' | 'pointerup',
    target: FakeElement,
    at: { readonly x: number; readonly y: number },
  ): FakeEvent;
  /** 当前聚焦的替身元素 —— 真 DOM 的 `document.activeElement`。 */
  activeElement(): FakeElement | null;
  /**
   * 给某个元素"布局"出矩形 —— 之后 `getBoundingClientRect()` 就返回它。
   *
   * 只覆盖传进来的那几项（未给的一律按 0）。没有这一步，虚拟化的实测回填
   * 在替身上永远只能量到 0，而"量到 0 就别回填"恰好是它自己的一条判据 ——
   * 于是所有回填相关的用例都会**因为错误的原因**通过。
   *
   * `left` / `top` 是**视口坐标**（真 DOM 的语义）。默认全 0 = "这个盒子在视口
   * 原点上"，而真机上正文容器在标题栏下面、Viewer 的舞台在控制条下面 ——
   * 都不在原点。要验"锚点按容器自己的原点算"那类判据，就必须给得出偏移
   * （`viewer.test.ts` 有一条），否则减不减 `left` / `top` 在替身上没有区别。
   *
   * ⚠️ **矩形之间的自洽由调用方负责**。虚拟化算"这一块占多少内容高度"用的是
   * **相邻两块 `top` 之差**（`height` 是 border-box，不含外边距，用它会把段距丢了），
   * 所以测试得按真实布局给 `top`：第 `i+1` 块的 `top` 应当等于第 `i` 块的
   * `top + 它占的高度`。给不自洽的矩形不会报错，只会让断言验一个不存在的布局。
   */
  setRect(
    element: FakeElement,
    rect: {
      readonly left?: number;
      readonly top?: number;
      readonly width?: number;
      readonly height?: number;
    },
  ): void;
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
  /**
   * 每个元素被"布局"出来的尺寸。
   *
   * `WeakMap` 而不是元素上的一个字段：尺寸是**文档替身**的属性，不是元素的 ——
   * 把它挂在元素上会让 `toRenderTree` 的对账多出一个不该参与比较的字段。
   */
  const rects = new WeakMap<FakeElement, { left: number; top: number; width: number; height: number }>();

  /** 造一个事件对象。两个内部标记用闭包变量，接口上只暴露只读视图。 */
  const makeEvent = (
    type: string,
    target: FakeNode | null,
    init: {
      readonly key?: string;
      readonly deltaY?: number;
      readonly clientX?: number;
      readonly clientY?: number;
      readonly pointerId?: number;
    } = {},
  ): FakeEvent => {
    const event = {
      type,
      target,
      key: init.key,
      // 用不到的字段缺省成 0（见 `FakeEvent` 的注）：真机上读不到时拿到的是
      // `undefined`，而 `undefined` 进算术就是 `NaN` —— 给 0 至少让"没给位置"
      // 表现得像"位置在原点"，断言里能读出一个具体的数。
      deltaY: init.deltaY ?? 0,
      clientX: init.clientX ?? 0,
      clientY: init.clientY ?? 0,
      pointerId: init.pointerId ?? 0,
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
     * 真 DOM 的 `Document.importNode`。
     *
     * 应用侧的 `svg.ts` 用它把 `DOMParser` 解析出来的节点搬进本文档 —— 真 DOM 上
     * 这一步是**必须**的（`append` 别的文档的节点会抛 `WrongDocumentError`）。
     * 替身里只有一个文档身份，所以"搬"就是**原样交回**，不做深拷贝：
     * 拷贝一份反而会让断言拿到一个与 `DOMParser` 桩无关的新节点，
     * "舞台里挂着那张图"这条判据就变成了"挂着某个恰好也像图的东西"。
     *
     * `deep` 照样记进 log —— 它是**载荷性**的（浅拷贝的产物 SVG 子树是空的，
     * 图上一个元素都没有），而"少传了那个 `true`"在替身上没有任何后果，
     * 只能靠断言看得见。
     */
    importNode(node: FakeNode, deep?: boolean): FakeNode {
      log.push(`importNode <${describe(node)}> deep=${String(deep === true)}`);
      return node;
    },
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
    addEventListener(type: string, handler: FakeListener, options?: FakeListenerOptions): void {
      log.push(`addEventListener <document> ${type}${describeListenerOptions(options)}`);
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

  /**
   * 造一个替身文本节点。**不记 log**（调用方自己决定记什么）。
   *
   * `createTextNode` 与 `textContent` 赋值两处共用：文本节点的形状（含 `remove`）
   * 只能有一份定义，否则改了一处、另一处的节点会在别处以 `not a function` 炸掉。
   */
  const makeText = (text: string, parent: FakeElement | FakeFragment | null): FakeText => {
    const node: FakeText = {
      kind: 'text',
      nodeType: 3,
      text,
      // 同一个串的两个名字：内部与已有用例用 `text`，生产代码只能写 `.data`。
      data: text,
      parentNode: parent,
      // 真 DOM 里 `remove()` 来自 `ChildNode`，文本节点也有（`CharacterData` →
      // `Node` → `ChildNode`）。虚拟化卸载块时是**统一**调 `remove()` 的，
      // 分不出也不必分"这是元素还是裸文本" —— 所以替身必须给文本节点这一项，
      // 否则"顶层裸文本块"这条路径在替身上会以 `not a function` 炸掉。
      remove(): void {
        log.push('remove <text>');
        detach(node);
      },
    };
    return node;
  };

  function createTextNode(text: string): FakeText {
    log.push(`createTextNode ${JSON.stringify(text)}`);
    return makeText(text, null);
  }

  function makeElement(tag: string): FakeElement {
    // 两个写入型属性都存在闭包里，因为要把**每一次写入**都记进 log ——
    // 而对象字面量里的 getter / setter 正好能同时做到"留痕"和"存值"。
    let innerHTML: string | null = null;
    let textContent: string | null = null;

    // 行内样式：真 DOM 的 `el.style` 是**常驻**的同一个对象（读两次拿到同一引用），
    // 所以这里建一次、每次读都返回它。实现哪几个属性、为什么只有这几个，见 `FakeStyle`。
    let styleHeight = '';
    let styleMinHeight = '';
    let styleTransform = '';
    const style: FakeStyle = {
      get height(): string {
        return styleHeight;
      },
      set height(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.style.height 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`style.height ← <${tag}> ${JSON.stringify(value)}`);
        styleHeight = value;
      },

      get minHeight(): string {
        return styleMinHeight;
      },
      set minHeight(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.style.minHeight 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`style.minHeight ← <${tag}> ${JSON.stringify(value)}`);
        styleMinHeight = value;
      },

      get transform(): string {
        return styleTransform;
      },
      set transform(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.style.transform 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`style.transform ← <${tag}> ${JSON.stringify(value)}`);
        styleTransform = value;
      },
    };
    // 冻上：写一个**没实现**的样式属性（`style.color = …`）当场抛，而不是安静地
    // 多出一个属性、谁也不会发现。`freeze` 不影响上面的取值器 / 设值器，
    // 所以 `style.height = …` 照旧生效。理由见 `FakeStyle`。
    Object.freeze(style);

    const element = {
      kind: 'element' as const,
      nodeType: 1 as const,
      tag,
      // 真 DOM 的 `Element.tagName` 对 HTML 元素是大写的（`createElement('div')` → `'DIV'`）。
      tagName: tag.toUpperCase(),
      attrs: {} as Record<string, string>,
      // 表单控件的状态（见 `FakeElement` 那三个字段的注）。**不记 log** ——
      // 它们是状态而不是"调用"，而现有的 log 断言是按行比对的。
      value: '',
      checked: false,
      disabled: false,
      children: [] as FakeNode[],
      parentNode: null as FakeElement | FakeFragment | null,
      listeners: new Map<string, Set<FakeListener>>(),

      get ownerDocument(): Document {
        return doc;
      },

      // `childNodes` 就是 `children` —— 见接口上那条注：替身只建模 `childNodes`，
      // 给这个名字是为了让生产代码有一个在真机与替身上都正确的遍历入口。
      get childNodes(): readonly FakeNode[] {
        return element.children;
      },

      get firstChild(): FakeNode | null {
        // 取值器而不是方法：生产代码读的就是 `el.firstChild`（见接口上的注）。
        return element.children[0] ?? null;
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
          element.children.push(makeText(value, element));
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

      removeAttribute(name: string) {
        log.push(`removeAttribute <${tag}> ${name}`);
        delete element.attrs[name];
      },

      getAttribute(name: string): string | null {
        // ⚠️ 不进 log：读属性是**纯查询**，一次点击里会读很多次（每一格都读两个），
        // 而 log 是给"谁改了 DOM"这条流水用的。往里塞查询会把那条流水淹掉。
        return element.attrs[name] ?? null;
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

      addEventListener(type: string, handler: FakeListener, options?: FakeListenerOptions): void {
        log.push(`addEventListener <${tag}> ${type}${describeListenerOptions(options)}`);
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

      insertBefore(newNode: FakeNode, referenceNode: FakeNode | null): FakeNode {
        if (referenceNode === null) {
          log.push(`insertBefore <${tag}> → 末尾`);
          attach(element, [newNode]);
          return newNode;
        }

        const index = element.children.indexOf(referenceNode);
        if (index < 0) {
          // 与 `replaceChild` 同一个立场：真 DOM 抛 NotFoundError。
          // 静默追加到末尾会让"插到那一块之前"这条路径看起来成功了。
          throw new Error(
            `<${tag}>.insertBefore 的 referenceNode 不是它的子节点 —— 真 DOM 会抛 NotFoundError。`,
          );
        }

        log.push(`insertBefore <${tag}> <${describe(newNode)}> → <${describe(referenceNode)}> 之前`);
        const moved = newNode.kind === 'fragment' ? newNode.children.slice() : [newNode];
        if (newNode.kind === 'fragment') {
          newNode.children.length = 0;
        }
        for (const child of moved) {
          detach(child);
          reparent(child, element);
        }
        element.children.splice(index, 0, ...moved);
        return newNode;
      },

      style,

      getBoundingClientRect(): FakeRect {
        log.push(`getBoundingClientRect <${tag}>`);
        const size = rects.get(element) ?? { left: 0, top: 0, width: 0, height: 0 };
        // 一个盒子。虚拟化读 `top` 与 `height`，Viewer 读 `left` / `top`（手势锚点
        // 要的是"容器自己的原点"，而容器未必在视口原点上 —— 遮罩虽然 `inset: 0`，
        // 舞台却在控制条**下面**）。其余字段给出自洽的值，免得将来有人读了别的
        // 字段却拿到 `undefined` —— 那会变成 `NaN` 一路传下去。
        return {
          x: size.left,
          y: size.top,
          top: size.top,
          left: size.left,
          right: size.left + size.width,
          bottom: size.top + size.height,
          width: size.width,
          height: size.height,
        };
      },
    };

    return element;
  }

  function createDocumentFragment(): FakeFragment {
    log.push('createDocumentFragment');
    const children: FakeNode[] = [];
    const fragment: FakeFragment = {
      kind: 'fragment',
      nodeType: 11,
      children,
      childNodes: children,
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

  setRect(
    element: FakeElement,
    rect: {
      readonly left?: number;
      readonly top?: number;
      readonly width?: number;
      readonly height?: number;
    },
  ): void {
    const left = typeof rect.left === 'number' && Number.isFinite(rect.left) ? rect.left : 0;
    const top = typeof rect.top === 'number' && Number.isFinite(rect.top) ? rect.top : 0;
    const width = typeof rect.width === 'number' && Number.isFinite(rect.width) ? rect.width : 0;
    const height =
      typeof rect.height === 'number' && Number.isFinite(rect.height) ? rect.height : 0;
    log.push(`setRect <${element.tag}> left=${left} top=${top} ${width}×${height}`);
    rects.set(element, { left, top, width, height });
  },

    click(target: FakeElement): FakeEvent {
      log.push(`click → <${target.tag}>`);
      const event = makeEvent('click', target);
      fire(target, event);
      return event;
    },

    input(target: FakeElement, value: string): FakeEvent {
      log.push(`input → <${target.tag}> ${JSON.stringify(value)}`);
      target.value = value;
      const event = makeEvent('input', target);
      fire(target, event);
      return event;
    },

    toggle(target: FakeElement, checked: boolean): FakeEvent {
      log.push(`toggle → <${target.tag}> checked=${String(checked)}`);
      target.checked = checked;
      const event = makeEvent('change', target);
      fire(target, event);
      return event;
    },

    choose(target: FakeElement, value: string): FakeEvent {
      log.push(`choose → <${target.tag}> ${JSON.stringify(value)}`);
      target.value = value;
      const event = makeEvent('change', target);
      fire(target, event);
      return event;
    },

    keydown(key: string): FakeEvent {
      log.push(`keydown ${JSON.stringify(key)}`);
      // 真 DOM 里键盘事件的目标是**当前聚焦的元素**（没有就是 body）。
      const event = makeEvent('keydown', focusedNode, { key });
      fire(focusedNode, event);
      return event;
    },

    wheel(target, deltaY, at = { x: 0, y: 0 }): FakeEvent {
      log.push(`wheel → <${target.tag}> deltaY=${String(deltaY)} at ${String(at.x)},${String(at.y)}`);
      const event = makeEvent('wheel', target, { deltaY, clientX: at.x, clientY: at.y });
      fire(target, event);
      return event;
    },

    pointer(type, target, at): FakeEvent {
      log.push(`pointer ${type} → <${target.tag}> at ${String(at.x)},${String(at.y)}`);
      const event = makeEvent(type, target, {
        clientX: at.x,
        clientY: at.y,
        // 固定 1：真机上同一个手势的所有事件共用一个 id，而"认不认得出是自己的手势"
        // 是拖拽路径要判的东西 —— 给它一个具体的数，断言里才看得见。
        pointerId: 1,
      });
      fire(target, event);
      return event;
    },

    activeElement(): FakeElement | null {
      return focusedNode;
    },
  };
}

/**
 * 把监听选项写进 log。
 *
 * **没给选项时一个字符都不加** —— 现有的断言里有按整行比对的
 * （`fake.log.includes('addEventListener <document> keydown')`），
 * 给所有行都补一个空后缀会无端弄红它们。而 `passive` 才是载荷性的那一项
 * （见 `FakeElement.addEventListener` 的注），所以只记它。
 */
function describeListenerOptions(options: FakeListenerOptions | undefined): string {
  if (options === undefined || options.passive === undefined) {
    return '';
  }
  return ` passive=${String(options.passive)}`;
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
