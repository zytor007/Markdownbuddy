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
  readonly contentHash: string;
  readonly fileRevision?: string;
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
  readonly expectedContentHash: string;
  readonly expectedFileRevision?: string;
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
  readonly contentHash: string;
  readonly fileRevision?: string;
}

/** 桌面端支持的导出格式。PDF 可通过 Typst 编译或系统打印生成。 */
export type ExportFormat = 'html' | 'typst' | 'pdf';

/** PDF 编译时复制到私有 Typst 工程根的图片。 */
export interface PdfAsset {
  readonly sourcePath: string;
  readonly relativePath: string;
}

/** 启动 PDF 编译 job 的 IPC 请求。 */
export interface StartPdfRequest {
  readonly revision: string;
  readonly sourcePath: string;
  readonly outputPath: string;
  readonly typstSource: string;
  readonly assets: readonly PdfAsset[];
  readonly timeoutMs?: number;
}

/** PDF 编译阶段。 */
export type PdfPhase = 'preparing' | 'staging' | 'compiling' | 'finalizing' | 'complete' | 'cancelled' | 'failed';

/** PDF 编译 job 的轮询状态。 */
export interface PdfExportStatus {
  readonly jobId: string;
  readonly phase: PdfPhase;
  readonly percent: number;
  readonly done: boolean;
  readonly cancelling: boolean;
  readonly outputPath: string | null;
  readonly bytesWritten: number | null;
  readonly engineFromCache: boolean | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

/** PDF job 被接受后的标识。 */
export interface PdfStartReport {
  readonly jobId: string;
}

/** 原子写入导出文件的结果。 */
export interface ExportWriteReport {
  readonly path: string;
  readonly bytesWritten: number;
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
  readonly positions?: Readonly<Record<string, number>>;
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
  /**
   * 用户自己加的网盘同步目录（T12e）。
   *
   * Rust 侧是 `Vec<String>` + `serde(default)`。**必须是数组、不是 `null`** ——
   * 与 `tabs` 同一条理由：少了 `default` 会让老会话文件整份反序列化失败，
   * 用户的主题 / 语言 / 标签会一起消失。
   *
   * 判定规则（哪些目录算同步目录）在 Rust 的 `sync.rs`，这里是**存储**那一份。
   */
  readonly syncDirs: readonly string[];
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
  /**
   * 用户自己加的网盘同步目录（T12e）。
   *
   * 三态与 `theme` / `mode` 同款：`undefined` = "这次不动它"。
   * 传**空数组**是合法值，含义是"清空"—— 两者分不开的话，用户清空之后
   * 一改主题又会把旧清单带回来。
   */
  readonly syncDirs?: readonly string[];
}

/**
 * 一次监听同步之后，每条路径各自走了哪条通道（T12e）。
 *
 * Rust 侧 `sync::WatchPlanWire` 逐字对齐这三个键。
 *
 * ⚠️ 它是**决策**的结果，不是**执行**的结果：`watched` 里的路径也可能
 * 因为刚被删掉而注册不上（那种后果在下次读盘时显形）。前端拿它只做一件事
 * —— 把"这些目录是轮询模式"写进状态栏。
 */
export interface WatchPlan {
  /** 走文件监听的路径。 */
  readonly watched: readonly string[];
  /** 降级为定时轮询的路径。 */
  readonly polled: readonly string[];
  /**
   * 内置识别表当时生效吗。
   *
   * 环境变量 `MARKDOWNBUDDY_SYNC_DIRS=off` 能把它关掉。带上它是为了
   * **状态可见**：否则"为什么 OneDrive 目录没被判成同步目录"只能靠翻环境变量回答。
   */
  readonly builtin: boolean;
}

/**
 * 中文字体检测的三档结论（T12e）。
 *
 * ⚠️ `'unknown'` 既不是"有"也不是"没有" —— 它是"**没测成**"。
 * 界面只在 `'missing'` 时才提示，因为对着一个装了字体的用户喊"你缺字体"
 * 比不提示更糟。
 */
export type FontVerdict = 'available' | 'missing' | 'unknown';

/**
 * 「说不清」的原因码。
 *
 * * `fcListMissing` —— 这台机器上没有 `fc-list`（fontconfig 没装）
 * * `fcListFailed` —— `fc-list` 在，但跑失败了
 * * `notApplicable` —— 这个平台根本不做这项检测（本检测只对 Linux 有意义）
 */
export type FontUnknownReason = 'fcListMissing' | 'fcListFailed' | 'notApplicable';

/** 一条可复制的安装命令（应用不会替你执行）。 */
export interface Remedy {
  /** 发行版 / 包管理器的名字（专有名词，不做 i18n）。 */
  readonly manager: string;
  /** 完整命令行。 */
  readonly command: string;
}

/** 一次中文字体探测的结论（T12e）。 */
export interface FontReport {
  readonly verdict: FontVerdict;
  /** 只在 `verdict === 'unknown'` 时有值。 */
  readonly reason: FontUnknownReason | null;
  /** 真的被读到了的字体目录数。 */
  readonly dirsScanned: number;
  /** `fc-list :lang=zh` 报出来的匹配条数（只在它跑通时有意义）。 */
  readonly matches: number;
  /** 只在 `verdict === 'missing'` 时非空。 */
  readonly remedies: readonly Remedy[];
}
