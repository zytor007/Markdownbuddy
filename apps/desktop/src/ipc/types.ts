/**
 * 前端侧的 IPC 契约类型。
 *
 * 这些接口是 Rust 结构体的**手写镜像**（`src-tauri/src/ipc/*.rs`）。两边靠
 * `serde(rename_all = "camelCase")` 对齐字段名。
 *
 * 为什么手写而不是从 Rust 生成：契约很小（四个结构体组），而生成器会引入
 * 一条构建链（ts-rs / specta）—— 那条链出错时，错误会以"前端拿到 undefined"
 * 的形式出现，比手写漏字段更难查。字段一旦变动，两边会立刻类型报错。
 *
 * **改 Rust 结构体时，这个文件必须一起改。**
 */

/** 文件编码的展示信息。 */
export interface EncodingInfo {
  /** 编码名，例如 `UTF-8`、`GBK`。 */
  readonly label: string;
  /**
   * 粗分类。
   *
   * `legacy` 要提醒用户"自动保存已关闭"；另外两类不用。
   * 注意 `utf16` **不属于** legacy —— 带 BOM 的 UTF-16 字节序确定、解码无猜测。
   */
  readonly kind: 'utf8' | 'utf16' | 'legacy';
  readonly hasBom: boolean;
}

/** 行尾信息。 */
export interface LineEndingInfo {
  /** 主流的那一种：`LF` / `CRLF` / `CR`。 */
  readonly label: string;
  /** 换行总数。 */
  readonly breaks: number;
  /** 是否混合了多种行尾。提示用户，但永不替他统一。 */
  readonly mixed: boolean;
}

/** 保存被拦下的原因（是需要用户确认的状态，不是崩溃）。 */
export interface SaveBlocked {
  readonly code: string;
  readonly message: string;
  readonly detected: string | null;
}

/** 打开一个文档后，前端需要知道的全部字节层事实。 */
export interface DocumentSnapshot {
  readonly path: string;
  readonly fileName: string;
  readonly directory: string;
  /** 文本内容，换行已统一为 `\n`。 */
  readonly text: string;
  readonly encoding: EncodingInfo;
  readonly lineEndings: LineEndingInfo;
  readonly lossless: boolean;
  readonly autoSaveAllowed: boolean;
  readonly saveBlocked: SaveBlocked | null;
  readonly byteLen: number;
  readonly modifiedMs: number;
}

/**
 * 一次去抖之后报上来的变化（T9e）。
 *
 * Rust 侧 `watch::ChangeEvent` 的镜像。**只有路径，没有内容** ——
 * 收到之后自己 `readDocument` 读一遍，那份快照里带着编码、行尾、字节数；
 * 在这里再拼一份只会是第二份口径。
 */
export interface ChangeEvent {
  /**
   * 这一批里被碰过的路径，已去重。
   *
   * ⚠️ **顺序不保证**：它来自平台后端的通知批次，而那不是有序结构。
   * 当成有序数据用（比如"取第一个"）会在不同平台上表现不一致。
   */
  readonly paths: readonly string[];
}

/** 保存请求。 */
export interface SaveRequest {
  readonly text: string;
  readonly expectedByteLen: number;
  readonly expectedModifiedMs: number;
  readonly allowNonUtf8?: boolean;
  readonly allowLossy?: boolean;
}

/** 一次保存的结果。 */
export interface SaveReport {
  readonly path: string;
  readonly bytesWritten: number;
  readonly encoding: EncodingInfo;
  readonly encodingChanged: boolean;
  readonly modifiedMs: number;
}

/** 面向前端的错误。界面必须按 `code` 查文案，**不要解析 `message`**。 */
export interface IpcError {
  readonly code: string;
  readonly message: string;
  readonly path: string | null;
  readonly detected: string | null;
}

/** 最近文件里的一项。 */
export interface RecentFile {
  readonly path: string;
  readonly fileName: string;
  readonly openedAt: number;
}

/** 下次启动要恢复的视图设置。`null` 一律表示"没有这一项"，主题的 `null` 即"跟随系统"。 */
export interface ViewState {
  readonly theme: string | null;
  readonly fontScale: number | null;
  /**
   * 编辑态三档：`read` / `edit` / `source`。
   *
   * ⚠️ 这里刻意是 `string | null` 而**不是** `ViewMode`。理由与 `theme` 一样：
   * 这是**协议**类型，而会话文件是用户可以手改的、且旧版本写下的会话里没有这一项。
   * 把窄类型写在这里只会得到一个"运行时其实不成立"的保证 ——
   * 收窄是 `preferences.ts` 的 `normalizeViewMode` 的事（认不出来就退回首屏缓存）。
   */
  readonly mode: string | null;
  /**
   * 界面语言：`zh-CN` / `en-US`。
   *
   * ⚠️ 与 `mode` 同一档：这里刻意是 `string | null` 而**不是** `LanguageChoice`。
   * 这是**协议**类型，而会话文件是用户可以手改的（也可能是旧版本
   * 写下的），所以收窄是 `languages.ts` 的 `normalizeLanguage` 的事。
   *
   * ⚠️ `null` 的含义是"**会话里没有这一项**"（T12d2 之前写下的会话），
   * 而不是"用户选了一个叫 null 的语言"。它必须能说出"我没说"
   * —— 否则用户的英文界面会悄悄变回中文（与 T9b 的 `mode` 同一条坑）。
   */
  readonly language: string | null;
  readonly lastPath: string | null;
  readonly scrollRatio: number | null;
  /**
   * 打开着的标签（有序），存**路径**。空 = 没有多标签（旧版本写下的会话、
   * 或者用户把标签全关掉了）。
   *
   * ⚠️ 这里**不是** `readonly string[] | null`：Rust 侧的 `Vec<String>` 配
   * `serde(default)` 意味着"缺字段"与"空列表"是**同一个东西**（都是没有多标签），
   * 所以协议里没有第三种状态。写成可空只会让每个读它的地方多一条
   * "那 `null` 是什么意思"的分支 —— 而答案是没有意思。
   *
   * ⚠️ 顺序**有意义**（它就是标签栏的顺序）。当成集合去重排的话，
   * 用户每次启动看到的标签顺序都不一样。
   */
  readonly tabs: readonly string[];
}

/** 会话文件的完整内容。 */
export interface SessionData {
  readonly recent: readonly RecentFile[];
  readonly view: ViewState;
}

/** 视图设置的增量更新。只带要改的字段。 */
export interface ViewUpdate {
  /** 显式传 `null` 表示"跟随系统"。 */
  readonly theme?: string | null;
  readonly fontScale?: number;
  /**
   * 编辑态三档。
   *
   * ⚠️ 与 `theme` 不同，这里**没有**"传 `null` 表示清空"这一档：三态每一档都是有值的，
   * 所以 `undefined`（不传）就是"这次不动"，Rust 侧也按普通 `Option<String>` 收。
   * 多一层 `Option<Option<...>>` 只会造出一个没人用的状态。
   */
  readonly mode?: string;
  /**
   * 界面语言。
   *
   * ⚠️ 与 `mode` 同一档：**没有**"传 `null` 表示清空"这一档（每一门语言
   * 都是有值的），所以 `undefined`（不传）就是"这次不动"。
   */
  readonly language?: string;
  readonly scrollRatio?: number;
}
