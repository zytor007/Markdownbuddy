/**
 * 剪贴板的应用层接线 —— 把宿主的 `navigator.clipboard` 包成 `md-render` 认识的
 * `ClipboardWriter`。
 *
 * ```text
 * createClipboardWriter(globalThis.navigator)   ← 这里（唯一的判断处）
 *   └── BuiltinPluginOptions.clipboard           ← 注入（`blocks.ts`）
 *        └── CodeChromeHooks.clipboard           ← 透传（`code/chrome.ts`）
 *             └── 有就建复制按钮；没有就**一个按钮都不建**
 * ```
 *
 * ## 为什么"有没有剪贴板"只在这一层判断一次
 *
 * `md-render` 是零宿主能力的包（要能在裸 Node 里跑）。它的立场是明确的
 * （`blocks.ts` 的 `clipboard` 那条注）：**没有剪贴板就不出复制按钮** ——
 * 因为缺了剪贴板，代码块本身仍然是一个完整正确的形态（看得到、选得中、用户自己
 * 按快捷键也能复制），所以它的缺席不该让挂载失败。这与 `highlight` / `math` 相反
 * （那两样缺了，块就**不是它该有的样子**，所以要点名报错）。
 *
 * ## 三件只有"接到真宿主上"才会遇到的事
 *
 * 1. **`writeText` 必须绑在 `clipboard` 上调。** 它是 `Clipboard` 接口上的方法，
 *    取出函数单独调用在真机上抛 `TypeError: Illegal invocation` —— 而替身里
 *    一切正常（替身根本不在乎 `this`）。所以下面是 `clipboard.writeText(text)`，
 *    不是先存一份 `const write = clipboard.writeText` 再调。
 * 2. **同步抛要变成 reject。** `ClipboardWriter` 的契约是"失败必须 reject"
 *    （`code/chrome.ts` 头注）。而宿主在**非安全上下文 / 权限被拒 / 文档没聚焦**时
 *    可能在调用处**同步**抛。同步抛会从按钮的点击监听里飞出去：按钮永远停在
 *    "复制"两个字上，用户只会以为是自己没点中。
 * 3. **`navigator.clipboard` 在桌面外壳里可能根本不存在。** Tauri 的 WebView
 *    （macOS / Linux 的 WKWebView、WebKitGTK）不保证暴露它。这时这里返回
 *    `undefined` → **不出复制按钮**。那是**合法**的降级形态，不是缺陷 ——
 *    要真正拿到跨平台剪贴板得接 `tauri-plugin-clipboard-manager`（新增一个 Rust +
 *    JS 依赖），那是另一批的事，这一批**没有**假装做了。
 */

import { type ClipboardWriter } from '@markdownbuddy/md-render';

/**
 * 宿主里能提供剪贴板的**最小**形状。
 *
 * 用结构类型而不是 `interface extends Navigator`：这样测试能喂一个两行的替身，
 * 而生产代码传进去的是真的 `navigator`（它多出来的成员不影响赋值）。
 */
export interface ClipboardSource {
  readonly clipboard?: {
    readonly writeText?: (text: string) => Promise<void>;
  };
}

/**
 * 造一个写剪贴板的实现。**宿主没有这个能力时返回 `undefined`**。
 *
 * 返回 `undefined` 而不是"一个总是 reject 的写手"：后者的症状是每块代码上都挂着
 * 一个点了必然失败的按钮 —— 把"这台机器上没这个能力"伪造成"复制坏了"。
 * （与 `registry.mount()` 那条"没有 mounter 就点名报错，而不是安静地挂出一块空白"
 * 是同一条纪律，只是这里的正确答案是"不建那个控件"。）
 */
export function createClipboardWriter(
  source: ClipboardSource | undefined,
): ClipboardWriter | undefined {
  const clipboard = source?.clipboard;
  if (clipboard === undefined) {
    return undefined;
  }

  // `noUncheckedIndexedAccess` 管不到这里，但 `verbatimModuleSyntax` 与
  // `exactOptionalPropertyTypes` 之下"属性缺失"与"属性是 undefined"是两种状态，
  // 所以判据写成"是不是函数"，而不是 `!== undefined`。
  const write = clipboard.writeText;
  if (typeof write !== 'function') {
    return undefined;
  }

  // `bind` 是**承重**的，不是风格：见文件头第 1 条 —— 这个方法取出后单独调用
  // 在 WebKit 上抛 `Illegal invocation`。顺手也解掉了一个类型问题：`clipboard`
  // 是对象、它的属性可能在闭包里被改，所以上面的收窄在下面那个箭头函数里**不保留**
  // （绑好之后的局部常量才是稳定的）。
  const bound = write.bind(clipboard);

  return {
    writeText: (text: string) =>
      // `Promise.resolve().then(...)` 是**刻意**的：它把"调用处同步抛"也变成一次
      // reject（见文件头第 2 条）。代价是推迟一个微任务 —— 而用户手势的
      // transient activation 覆盖整个任务（含微任务），所以剪贴板仍拿得到授权。
      Promise.resolve().then(() => bound(text)),
  };
}

/**
 * 应用唯一的剪贴板写手。与 `HIGHLIGHT` / `MATH` 同一个理由挂在模块级：
 * 注入发生在建插件表的时候（`blocks.ts`），那里每次调用都新建一份等于白建。
 *
 * ⚠️ 这一读取发生在 **import 时**：模块顶层读 `globalThis.navigator` 的属性是
 * 安全的（不碰 DOM、不碰文档），而"这台机器上有没有剪贴板"在进程生命周期内也不会
 * 变化。裸 Node 里 `navigator` 存在但**没有** `clipboard`，于是这里是 `undefined`
 * —— 那正是"测试环境里不出复制按钮"的原因。
 */
export const CLIPBOARD: ClipboardWriter | undefined = createClipboardWriter(globalThis.navigator);
