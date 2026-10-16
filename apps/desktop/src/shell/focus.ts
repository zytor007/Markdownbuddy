/**
 * 浮层的**焦点状态机** —— 回答"浮层关掉之后，焦点回到哪"（P1-02）。
 *
 * ## 为什么要有这个文件
 *
 * 在它之前，同一段「开时记下 `document.activeElement`、关时还给它」在**三个**浮层里
 * 各写了一份（`Settings` / `ExportDialog` / `DiffView` 里的那个 `openerRef`，三份逐字相同），
 * `md-render` 的灯箱**又写了一份**（那一份因为包边界搬不过来），而
 * **`CommandPalette` 与 `FindBar` 两处一份都没有** —— 关掉它们之后焦点落在 `<body>`：
 * 看不见、不报错，用户 Tab 一下会从窗口开头重新走一遍。
 *
 * 五处里三份重复、两份缺失，这个分布本身就是判据：它不是"每个组件自己的小事"。
 *
 * ## 两条规则
 *
 * ### ① `capture` 对**同一层**幂等
 *
 * 第二次 `capture('find', …)` **不覆盖**已经记下的 opener。
 *
 * ⚠️ 这一条不是洁癖，是本文件最要紧的一条。`FindBar` 的效果依赖里有
 * `store.findFocusRequest`（"再按一次 `Mod+F` 也要把焦点交给输入框"那个序号），
 * 所以**每按一次 `Mod+F` 那次效果就重跑一次**。朴素写法在重跑时读到
 * `document.activeElement` = 栏自己的输入框 ⇒ 关栏时"还焦点"还给一个
 * **刚刚被卸载的输入框** ⇒ 焦点丢到 `<body>`，而且屏幕上一切正常。
 * 同样的形状在 `CommandPalette` 上也成立（它也每开一次就跑一次那段效果）。
 *
 * 顺带一个好处：`main.tsx` 开着 `StrictMode`，开发模式下 effect 会双跑
 * （跑 → 清理 → 再跑）。幂等让第二遍**什么都不会改**，于是开发与生产同形。
 *
 * ### ② 只有**关掉栈顶**才还焦点
 *
 * 浮层可以叠：`DiffView` 开着时按 `Mod+K` 能再开命令面板；设置 modal 开着时
 * 也能再开命令面板。此时关掉**下面**那一层不该把焦点从上面那层手里抢走 ——
 * 用户还在上面那层里。
 *
 * 反过来，关掉栈顶时，下面那层记下的 opener 正好是"用户回来该待的地方"。
 *
 * ## 刻意**不做**的三件事（每件都有具体的坏法，不是省事）
 *
 * ### 1. 不判 opener 还在不在文档里（`isConnected` / `doc.contains`）
 *
 * 真机上 `focus()` 对**游离节点**是空操作，所以"关掉浮层后焦点其实没还上、
 * 悄悄留在 `<body>`"这一支确实会静默发生。不加它的理由也是硬的：本仓的替身 DOM
 * （`md-render/fake-dom.ts`）**不建模连通性**，加了也验不出来 —— 那正是
 * "造不出区分输入的守卫"（工作约定 23）。要补，先给替身加上连通性建模。
 *
 * ### 2. 不给兜底目标
 *
 * "还不上焦点时该退回哪儿"（编辑器 / 正文容器 / 工具栏）是**应用结构**的决定，
 * 而且要看真实 WebView 里的观感 —— 见 `docs/06` §P1-02 的「未验证边界」。
 *
 * ### 3. FindBar 不做「组件卸载就弹掉那一层」（`abandon`）
 *
 * 这条例外只适用于 `FindBar`：它只在**阅读态**挂载（`App.tsx` 里那句
 * `mode === 'read' ? <FindBar /> : null`），而切档**不会**关掉 `findOpen` ——
 * 于是"栏开着时切到编辑态"会让组件卸载而那一层留在栈上。留下的那一层是**陈旧的**
 * （opener 是切档之前的那个元素），它只在该层被重新打开又关闭时才会被读到。
 *
 * **接受它。** 要在 FindBar 的卸载 cleanup 里弹掉它，就得写 `() => stack.abandon(layer)`；
 * 而 `StrictMode` 下 effect 双跑的顺序是「capture → abandon → capture」——
 * 第二遍的 `capture` 读到的 `activeElement` 正是**层自己的输入框**，
 * 也就是规则①要消灭的那个形状。它会**在开发模式下稳定复现、在生产里不出现**，
 * 那是最坏的一种分叉。相比之下"陈旧但只用一次"要轻得多。
 *
 * 顺带说明规则①在这里也是解药：不写 abandon 时，双跑的第二遍因为幂等而**什么都没改**。
 */

/**
 * 五个浮层各自的名字。
 *
 * ## 为什么是**闭集**而不是 `string`
 *
 * 打错一个字母（`'pallete'`）在 `string` 下不会报错，只会**静默多出一层** ——
 * 于是 `capture` 与 `dismiss` 认的是两个不同的层，关不掉、还不上焦点，
 * 而每一句代码单看都对。这里让它成为 `tsc` 能拦下来的事。
 *
 * ## 为什么是一张**表**（而不是只写类型 `'a' | 'b' | …`）
 *
 * 类型与表从同一份东西派生，`focus.test.ts` 才能遍历着核对"五处浮层各自接上了
 * 自己那一层、没有多余也没有遗漏"（工作约定 19：共几处要由脚本复算）。
 */
export const FOCUS_LAYERS = ['diff', 'export', 'find', 'palette', 'settings'] as const;

/** 见 `FOCUS_LAYERS`。 */
export type FocusLayer = (typeof FOCUS_LAYERS)[number];

/** 栈里的一条。`layer` 是层的名字，`opener` 是"该还给谁"。 */
interface FocusEntry<T> {
  readonly layer: FocusLayer;
  readonly opener: T;
}

/**
 * 焦点归还栈。
 *
 * `T` 是 opener 的类型 —— 生产里是 `HTMLElement`，判据里用字符串驱动，
 * 于是规则①② 能在**裸 Node** 里断言，不必造 DOM（本仓的纪律：能留在纯数据
 * 一侧的判据绝不留到 DOM 一侧）。
 */
export interface FocusStack<T> {
  /**
   * 记下"这一层是被谁打开的"。**同一层第二次调用不覆盖**（规则①）。
   *
   * ⚠️ 调用点的顺序要紧：**先 `capture` 再聚焦浮层内部**。反过来的话记下的就是
   * 浮层自己的控件 —— 见规则①。
   */
  capture(layer: FocusLayer, opener: T): void;

  /**
   * 这一层**被关掉了**，交回该还的 opener。
   *
   * 交回 `null` 有**三种**情形，而它们的动作**相同**（什么都不做）：
   *
   * * 这一层不在栈上（从没开过、或重复关）—— 幂等，不抛错；
   * * 这一层在栈上但**不是栈顶** —— 它被弹掉，但焦点留给上面那层（规则②）；
   * * 这一层记下的 opener 本来就是 `null`（开它的时候没有任何元素持有焦点）。
   *
   * 合成一个 `null` 是刻意的：三种情形要做的事一样，分开表达会造出第二个
   * 必须同时改对的返回位（而它一旦漏改，症状是"关浮层时焦点乱跳"）。
   */
  dismiss(layer: FocusLayer): T | null;
}

/** 造一个空的焦点栈。**纯数据**：不读任何全局、不碰 DOM。 */
export function createFocusStack<T>(): FocusStack<T> {
  /** 栈底在前。 */
  const entries: FocusEntry<T>[] = [];

  return {
    capture(layer, opener) {
      // 规则①：已经在栈里就**一个字段都不动**。
      if (entries.some((entry) => entry.layer === layer)) {
        return;
      }
      entries.push({ layer, opener });
    },

    dismiss(layer) {
      const index = entries.findIndex((entry) => entry.layer === layer);
      if (index === -1) {
        return null;
      }
      // 规则②：判据是"这一层是不是**原来最上面**那一层"，所以必须在 `splice`
      // **之前**取。`splice` 之后再比长度也能算出同一件事，但那样读的人得先
      // 在脑子里做一次"长度已经减一"，而这条规则是整份文件里最要紧的一行。
      const top = entries[entries.length - 1];
      entries.splice(index, 1);
      return top !== undefined && top.layer === layer ? top.opener : null;
    },
  };
}

/**
 * 全应用共用的那一份。
 *
 * ⚠️ **必须是模块级单例**：规则②讲的是**层与层之间**的次序，每个组件各持一份的话，
 * "谁是栈顶"这个问题就没有答案了 —— 而它不会报错，只会让嵌套的两层各自认为
 * 自己是栈顶（于是两层都去抢焦点）。
 *
 * ⚠️ `T` 里含 `null`：`activeElementOf` 的类型就是 `HTMLElement | null`
 * （`document.activeElement` 规范上可以是 `null`）。
 *
 * **没有 opener 的那一层照样占栈位**，这一点不能省。省掉的话：上一层（恰好没有
 * opener 的那层）不在栈里，于是**下面**那层成了"栈顶"；可屏幕上明明还是上层盖着。
 * 此时去关下面那层，规则②会判定它是栈顶、把它的 opener 要回去 —— 焦点从上层手里
 * 被抢走，而画面上没有任何东西提示这件事发生过。
 */
export const focusStack: FocusStack<HTMLElement | null> = createFocusStack<HTMLElement | null>();

/**
 * 当前聚焦的那个元素 —— **cast，不是 `instanceof HTMLElement`**。
 *
 * `document.activeElement` 的静态类型是 `Element | null`（规范上它可以是 SVG 等
 * 非 HTML 元素），而 `focus()` 是 `HTMLElement` 的成员，所以这里要收窄一次。
 *
 * ## ⚠️ 为什么不能写 `instanceof HTMLElement`
 *
 * 本仓的测试跑在**裸 Node** 里，那里**没有 `HTMLElement` 这个全局构造器**，
 * `instanceof` 会当场抛 `ReferenceError`。`md-render/image/lightbox.ts` 早就撞过
 * 这件事，它的头注写着同一个理由。
 *
 * 在它之前，`Settings` / `ExportDialog` / `DiffView` 三处写的都是
 * `activeElement instanceof HTMLElement ? activeElement : null` —— 那是**只在真机
 * 上跑得动**的写法。它们没有测试，所以从没抛过。现在五处统一到这一份上，
 * 而 `focus.test.ts` 里那条用例的前置自检会断言"本测试环境里没有 `HTMLElement`"
 * —— 于是"改回 `instanceof`"必然变红，而不是安静地继续只靠真机兜着。
 */
export function activeElementOf(doc: Document): HTMLElement | null {
  return doc.activeElement as HTMLElement | null;
}

/**
 * 把焦点还给 `opener`。`null` 表示"没有该还的"（见 `dismiss`），此时什么都不做。
 *
 * ## 这个函数这么薄，为什么还要有
 *
 * 因为它把**一条口径**写在了唯一一个地方：**归还**焦点时的 `preventScroll: true`。
 * 少了它，关掉一个 modal 会把页面滚到那个按钮上去 —— 用户刚读完的一段正文
 * 被滚走，而屏幕上没有报错。五处各写一份的话，迟早有一处漏掉，而漏掉的那一处
 * 只有按键盘走到时才看得出来。
 *
 * ⚠️ 它**不是**"全仓 `preventScroll` 的唯一一处"：三个 `<dialog>` 浮层给
 * **浮层内部首控件**的那次初始聚焦也带这个选项（`initialFocusRef.current?.focus(…)`）。
 * 那是另一件事 —— 它聚焦的是浮层自己的控件、没有"opener 可能是 `null`"这一说，
 * 所以留在原地。
 *
 * 收 `null` 也是刻意的：调用点是 `restoreFocus(stack.dismiss(layer))` ——
 * 一行、没有 `if`，于是"要不要还"这件事只由 `dismiss` 一个地方回答。
 */
export function restoreFocus(opener: HTMLElement | null): void {
  opener?.focus({ preventScroll: true });
}
