/**
 * 与 Rust 外壳通信的唯一入口。
 *
 * 界面里**不允许**直接 `invoke(...)`。全部经过这里有两个理由：
 *
 * 1. 命令名与参数形状只写一遍。Rust 那边改个参数名，只会有这一处报错
 * 2. 错误被统一成带 `code` 的类型化异常。IPC 的错误是"结构化对象"而不是
 *    字符串，天真的实现会 `String(error)` 得到 `[object Object]`
 */

import { Channel, Resource, convertFileSrc, invoke, isTauri as isNative } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { relaunch } from '@tauri-apps/plugin-process';
import { openPath, openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';

import { nativePathToFileUrl } from '../export/paths.ts';
import type { LanguageChoice } from '../locales/languages.ts';
import type {
  ChangeEvent,
  DocumentSnapshot,
  ExportFormat,
  ExportWriteReport,
  FontReport,
  IpcError,
  PdfExportStatus,
  PdfStartReport,
  StartPdfRequest,
  SaveReport,
  SaveRequest,
  SessionData,
  ViewUpdate,
  WatchPlan,
} from './types.ts';

export type * from './types.ts';

/**
 * Markdown 相关扩展名。与 `tauri.conf.json` 的 fileAssociations 保持一致 ——
 * 那条一致性由 `index.test.ts` 断言，不靠人记得同步。
 */
export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd'];

/** 带稳定错误码的异常。 */
export class MarkdownBuddyError extends Error {
  /** 稳定的机器可读错误码。界面按它查文案。 */
  readonly code: string;
  /** 相关文件路径。 */
  readonly path: string | null;
  /** 探测到的编码名，仅 `non_utf8` 会带上。 */
  readonly detected: string | null;

  constructor(error: IpcError) {
    super(error.message);
    this.name = 'MarkdownBuddyError';
    this.code = error.code;
    this.path = error.path;
    this.detected = error.detected;
  }
}

/** 当前是不是跑在 Tauri 壳里（而不是裸浏览器里 `pnpm dev`）。 */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * 把 IPC 抛出来的东西统一成 [`MarkdownBuddyError`]。
 *
 * Rust 命令返回 `Err(IpcError)` 时，`invoke` 会以那个对象为 reason 拒绝。
 * 但参数校验失败等情况下也可能是一个普通字符串或 Error，所以三种都要接。
 */
export function toError(reason: unknown): MarkdownBuddyError {
  if (reason instanceof MarkdownBuddyError) {
    return reason;
  }

  // 判据刻意放宽到"只要有 message 就行"。早先要求 `code` 与 `message` 同时存在，
  // 于是一个只有 message 的对象会落到下面的 `String(reason)` 分支 —— 而那正好
  // 产出这个函数存在的理由要避免的那句话。
  if (typeof reason === 'object' && reason !== null) {
    const candidate = reason as Partial<IpcError>;

    if (typeof candidate.message === 'string') {
      // 缺失字段一律落成 `null` 而不是 `undefined`：`path` / `detected` 的声明
      // 类型是 `string | null`，构造出 undefined 会让调用方 `error.path === null`
      // 这类判断静默失手。
      return new MarkdownBuddyError({
        code: typeof candidate.code === 'string' ? candidate.code : 'ipc_failed',
        message: candidate.message,
        path: typeof candidate.path === 'string' ? candidate.path : null,
        detected: typeof candidate.detected === 'string' ? candidate.detected : null,
      });
    }
  }

  const message = reason instanceof Error ? reason.message : String(reason);
  return new MarkdownBuddyError({ code: 'ipc_failed', message, path: null, detected: null });
}

/** 不在 Tauri 里时给出的明确报错，好过让界面卡在加载态。 */
function requireTauri(command: string): void {
  if (!isTauri()) {
    throw new MarkdownBuddyError({
      code: 'not_running_in_tauri',
      message: `命令 ${command} 需要在桌面应用里运行（pnpm tauri dev），浏览器预览无法访问文件系统。`,
      path: null,
      detected: null,
    });
  }
}

// ── 文档 ────────────────────────────────────────────────────────────────

/**
 * 取启动时命令行传入的文件路径。
 *
 * Windows / Linux 上双击 .md 走命令行参数，会落在这里；macOS 走
 * `document:open-request` 事件（见 `main.tsx`）。
 */
export async function initialDocumentPath(): Promise<string | null> {
  requireTauri('initial_document_path');
  return invoke<string | null>('initial_document_path');
}

/** Create a blank Markdown file without replacing an existing file. */
export async function createMarkdownFile(path: string, text?: string): Promise<void> {
  requireTauri('create_markdown_file');
  await invoke('create_markdown_file', { path, text });
}

/** 打开文档。路径来自对话框、拖拽、最近文件列表或命令行。 */
export async function openDocument(path: string): Promise<DocumentSnapshot> {
  requireTauri('open_document');
  return invoke<DocumentSnapshot>('open_document', { path });
}

/** 确保内置样例存在，并返回它的绝对路径。 */
export async function ensureSample(language: LanguageChoice): Promise<string> {
  requireTauri('ensure_sample');
  return invoke<string>('ensure_sample', { language });
}

/**
 * 重新读一遍磁盘，看看这个文件现在是什么（T9e）。
 *
 * ⚠️ 与 [`openDocument`] 的差别全在**副作用**上，而这一点是载荷性的：
 * 这一条**不**记最近文件、**不**放行 asset 目录。
 *
 * 它服务的是"文件被外部改动了，我要看看现在是什么"，不是"用户打开了一个文件"。
 * 混用会让 AI 每改一次文件、最近文件列表就被刷一次；而 asset 目录在第一次
 * 打开时已经放行过了，再放一次没有意义。
 */
export async function readDocument(path: string): Promise<DocumentSnapshot> {
  requireTauri('read_document');
  return invoke<DocumentSnapshot>('read_document', { path });
}

/** 保存文档。 */
export async function saveDocument(path: string, request: SaveRequest): Promise<SaveReport> {
  requireTauri('save_document');
  return invoke<SaveReport>('save_document', { path, request });
}

/**
 * 另存为 UTF-8 —— 非 UTF-8 文件的**逃生通道**。
 *
 * 文件是 GBK 且无法无损还原时，普通保存会一直被拒绝（这是对的：强行写回会把
 * 非法字节变成 U+FFFD）。用户此时的选择是"另存一份干净的 UTF-8"，而不是
 * "强行覆盖原文件"。
 */
export async function saveAsUtf8(path: string, target: string, text?: string): Promise<SaveReport> {
  requireTauri('save_as_utf8');
  return invoke<SaveReport>('save_as_utf8', { path, target, text });
}

/** Keep graph pixels in a binary IPC body. Rust opens the native save dialog. */
export async function saveGraphExport(blob: Blob, filename: string): Promise<void> {
  requireTauri('save_graph_export');
  await invoke('save_graph_export', await blob.arrayBuffer(), {
    headers: { 'x-graph-filename': filename },
  });
}

export async function exportRevision(targetPath: string): Promise<string> {
  requireTauri('export_revision');
  return invoke<string>('export_revision', { targetPath });
}

/** 原子写入生成的 HTML 或 Typst 源码。Rust 侧会拒绝覆盖源 Markdown。 */
export async function writeExport(
  targetPath: string,
  sourcePath: string,
  format: ExportFormat,
  contents: string,
  revision: string,
): Promise<ExportWriteReport> {
  requireTauri('write_export');
  return invoke<ExportWriteReport>('write_export', { targetPath, sourcePath, format, contents, revision });
}

/** 读取文档目录内的导出资源；避免 WebKit 对 `fetch(asset:)` 的限制。 */
export async function readExportAsset(targetPath: string, sourcePath: string): Promise<Uint8Array> {
  requireTauri('read_export_asset');
  const bytes = await invoke<readonly number[]>('read_export_asset', { targetPath, sourcePath });
  return bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
}

/** GTK returns after the print operation completes or the user cancels its dialog. */
export async function printWithPageSetup(margins: { top: number; bottom: number; side: number }): Promise<boolean> {
  requireTauri('print_with_page_setup');
  return invoke<boolean>('print_with_page_setup', { margins });
}

/** 启动受校验 Typst 引擎的异步 PDF 编译。 */
export async function importTypstArchive(): Promise<boolean> {
  requireTauri('import_typst_archive');
  return invoke<boolean>('import_typst_archive');
}

export async function startPdfExport(request: StartPdfRequest): Promise<PdfStartReport> {
  requireTauri('start_pdf_export');
  // Rust 的 command 签名接收一个名为 `request` 的结构体参数；不能把字段
  // 平铺到命令参数根上，否则 Tauri 会在真实 WebView 中报 missing required key。
  return invoke<PdfStartReport>('start_pdf_export', { request });
}

/** 读取 PDF 编译进度。 */
export async function pdfExportStatus(jobId: string): Promise<PdfExportStatus> {
  requireTauri('pdf_export_status');
  return invoke<PdfExportStatus>('pdf_export_status', { jobId });
}

/** 请求终止 PDF 编译进程。 */
export async function cancelPdfExport(jobId: string): Promise<void> {
  requireTauri('cancel_pdf_export');
  await invoke('cancel_pdf_export', { jobId });
}

/** 释放已经结束的 PDF job 状态。 */
export async function forgetPdfExport(jobId: string): Promise<void> {
  requireTauri('forget_pdf_export');
  await invoke('forget_pdf_export', { jobId });
}

// ── 文件监听 ────────────────────────────────────────────────────────────

/**
 * 变化事件名。**必须与 Rust 侧的 `watch::CHANGE_EVENT` 逐字一致。**
 *
 * 两边都是裸字符串，写错一个字不会有任何编译错误 —— 症状是"事件永远收不到"，
 * 也就是"外部变更检测整个功能静默失效"。所以 `index.test.ts` 读 Rust 源码
 * 把这两个常量对起来。
 */
export const CHANGE_EVENT = 'document:changed';

/**
 * 让 Rust 侧的监听集合与"当前打开着的文件"完全一致。
 *
 * **全量**语义（与 [`sessionSetTabs`] 同一条规矩）：传什么就是什么。
 * 差集与去抖都在 Rust 侧算（`src-tauri/src/watch.rs`，那里有测试），
 * 前端不必自己维护一份"已经监听过的路径" —— 那种镜像状态迟早与真相对不上。
 *
 * 传空数组表示"现在没有打开的文件"，是合法调用。
 */
export async function watchSet(
  paths: readonly string[],
  syncDirs: readonly string[],
): Promise<WatchPlan> {
  requireTauri('watch_set');
  return invoke<WatchPlan>('watch_set', { paths, syncDirs });
}

/**
 * 探一次"这台机器上有没有可用的中文字体"（T12e）。
 *
 * 不抛错：探测**失败**本身就是一种结论（`verdict: 'unknown'` + 原因码），
 * 它不是"命令出错"。把它当异常处理会让前端把"说不清"渲染成一条红色错误横幅
 * —— 而"说不清"既不是错误，也不该吓用户。
 *
 * 做成命令而不是启动时算一次，是为了让用户装完字体**不必重启**。
 */
export async function probeFonts(): Promise<FontReport> {
  requireTauri('probe_fonts');
  return invoke<FontReport>('probe_fonts');
}

/**
 * 订阅"别人改了我们打开着的文件"。
 *
 * 返回退订函数。Rust 侧只报**路径**，收到之后自己 `readDocument` 读一遍。
 *
 * ⚠️ 在裸浏览器里（`pnpm dev` 的预览）直接返回一个空操作：事件系统不存在，
 * 而"监听不上"在这里**不是错误** —— 预览环境本来就没有文件系统。
 * 抛错的话，那个错误会挂在界面上，让一个正常的预览看起来像坏了。
 */
export function onDocumentChanged(handler: (paths: readonly string[]) => void): () => void {
  if (!isTauri()) {
    return () => undefined;
  }

  let dispose: (() => void) | undefined;
  let cancelled = false;

  void listen<ChangeEvent>(CHANGE_EVENT, (event) => {
    handler(event.payload.paths);
  }).then((unlisten) => {
    // 与 `App.tsx` 那条 `document:open-request` 同一个坑：订阅是**异步**建立的，
    // 而调用方完全可能在它建立之前就退订了（StrictMode 下必然发生）。
    // 不退的话会留下一个引用着旧 store 的监听器。
    if (cancelled) {
      unlisten();
    } else {
      dispose = unlisten;
    }
  });

  return () => {
    cancelled = true;
    dispose?.();
  };
}

// ── 会话 ────────────────────────────────────────────────────────────────

/** 读会话。首次启动返回空白会话，不是错误。 */
export async function sessionLoad(): Promise<SessionData> {
  requireTauri('session_load');
  return invoke<SessionData>('session_load');
}

/** 记住刚打开的文件并置顶。 */
export async function sessionRemember(path: string): Promise<SessionData> {
  requireTauri('session_remember');
  return invoke<SessionData>('session_remember', { path });
}

/** 从最近文件里移除一项。 */
export async function sessionForget(path: string): Promise<SessionData> {
  requireTauri('session_forget');
  return invoke<SessionData>('session_forget', { path });
}

/**
 * 用一份新列表替换标签（T9d 第三批）。
 *
 * `active` 是**关掉这个标签之后该显示哪一个**；传 `null` 表示"这次不动活动标签"
 * （用户关掉的是一个后台标签，`shell/tabs.ts` 的 `closeTab` 会照原样交回它）。
 *
 * ⚠️ 这个命令是**全量**的，不是增量：传什么就是什么。传空数组 = 把标签全关掉，
 * 而那会连同 `last_path` 一起清掉（Rust 侧的 `apply_set_tabs`）——
 * 所以**别在启动恢复时无脑调它**，那条路上会话里已经是想要的状态了。
 */
export async function sessionSetTabs(
  tabs: readonly string[],
  active: string | null,
): Promise<SessionData> {
  requireTauri('session_set_tabs');
  return invoke<SessionData>('session_set_tabs', { tabs, active });
}

/** 保存视图设置。`path` 传空串表示当前没有打开的文档。 */
export async function sessionSaveView(path: string, update: ViewUpdate): Promise<SessionData> {
  requireTauri('session_save_view');
  // 键名必须与 Rust 侧的参数名逐字一致（那边是 `update`）——
  // 这里多一个字母少一个字母，Tauri 只会报"缺少参数"，不会告诉你错在哪。
  return invoke<SessionData>('session_save_view', { path, update });
}

// ── 本地资源 ────────────────────────────────────────────────────────────

/** 已经带协议或是指向页内锚点的写法，一律不改写。 */
const ABSOLUTE_SRC = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

/**
 * 把 URL 路径里的百分号转义还原成真实字符。
 *
 * **只解码合法的转义序列，整串解码是不行的。** 文件名里出现字面量 `%` 完全合法
 * （`完成度100%.png`），而 `%` 后面不是两位十六进制时 `decodeURIComponent` 会抛
 * URIError。原来它一抛就被 `assetUrl` 的 catch 连**已经解析好的路径**一起丢掉、
 * 退回原始相对地址 —— WebView 去加载一个相对于页面而非文件的地址，图片静默消失。
 *
 * 所以这里按"连续的合法转义"分段解码：
 *
 * - 一段合法转义先成组再解码。**分组是必须的** —— 一个汉字是 3 个字节，
 *   逐个 `%XX` 解码会得到不合法的 UTF-8。
 * - 解不出来（字节序列不是合法 UTF-8）就原样留下那一段。
 *
 * 顺带一个好处：不含转义的纯 ASCII 路径（绝大多数图片）这次 replace 什么都不做，
 * 比整串 `decodeURIComponent` 还便宜。
 */
function decodePathname(pathname: string): string {
  return pathname.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** 从 `file://` URL 取回本机路径。 */
function toFilePath(url: URL): string {
  const pathname = decodePathname(url.pathname);
  // Windows 上 pathname 形如 `/C:/dir/file.png`，开头那个斜杠必须去掉，
  // 否则 asset 协议会去找一个叫 `C:` 的目录。
  return /^\/[A-Za-z]:/.test(pathname) ? pathname.slice(1) : pathname;
}

/**
 * 把 Markdown 里写的图片路径换成 WebView 真的能加载的地址。
 *
 * 本地文件在 WebView 里默认加载不了，必须走 Tauri 的 asset 协议；而 asset
 * 协议只对**被显式放行过的目录**开放（放行动作在打开文档时按文档所在目录完成，
 * 见 `ipc/document.rs` 的 `grant_asset_access`）。
 *
 * 于是有一条刻意的边界：文档里引用 `../` 之外的图片会被拒绝加载。这不是 bug，
 * 是"打开一个文件不等于把整个磁盘交给这个页面"的代价。
 */
export function assetUrl(src: string, directory: string): string {
  if (ABSOLUTE_SRC.test(src)) {
    return src;
  }

  // Encode the native directory first. Only the Markdown reference can
  // contain URL escapes, a query or a fragment.
  try {
    const base = nativePathToFileUrl(directory);
    if (!base) return src;
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    return convertFileSrc(toFilePath(new URL(src, base)));
  } catch {
    // 路径本身有问题时原样返回，让它按普通的坏图片处理，而不是让整篇文档渲染失败。
    return src;
  }
}

// ── 原生对话框 ──────────────────────────────────────────────────────────

/** 弹原生"打开文件"。用户取消时返回 `null`。 */
export async function pickDocument(): Promise<string | null> {
  requireTauri('dialog.open');
  const picked = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: 'Markdown', extensions: MARKDOWN_EXTENSIONS }],
  });

  // `multiple: false` 时理论上就是 string | null，但插件的类型是联合类型，
  // 这里挡一下，免得把 string[] 当成路径传下去。
  return typeof picked === 'string' ? picked : null;
}

/** 弹原生"另存为"。用户取消时返回 `null`。 */
export async function pickSaveTarget(defaultPath: string): Promise<string | null> {
  requireTauri('dialog.save');
  const picked = await saveDialog({
    defaultPath,
    filters: [{ name: 'Markdown', extensions: MARKDOWN_EXTENSIONS }],
  });

  return picked ?? null;
}

/** 弹原生导出保存框，只列出已支持的文件格式。 */
export async function pickExportTarget(
  defaultPath: string,
  format: ExportFormat,
): Promise<string | null> {
  requireTauri('dialog.save');
  const extension = format === 'html' ? 'html' : format === 'pdf' ? 'pdf' : 'typ';
  const picked = await saveDialog({
    defaultPath,
    filters: [{ name: format === 'html' ? 'HTML' : format === 'pdf' ? 'PDF' : 'Typst', extensions: [extension] }],
  });
  return picked ?? null;
}

/** 用系统默认应用打开刚生成的文件。 */
export async function openExportFile(path: string): Promise<void> {
  requireTauri('opener.open_path');
  await openPath(path);
}

/** 在文件管理器中定位刚生成的文件。 */
export async function revealExportFile(path: string): Promise<void> {
  requireTauri('opener.reveal_item_in_dir');
  await revealItemInDir(path);
}

/** Short handoffs have their own native storage. No user file is writable here. */
export async function recoveryHandoff(request:
  | { action: 'stage'; json: string }
  | { action: 'read'; path: string }
  | { action: 'retire'; path: string; owner: string; sequence: number },
): Promise<string[]> {
  if (!isNative()) return [];
  requireTauri('recovery_handoff');
  return invoke<string[]>('recovery_handoff', { request });
}

// Native commands receive only resource IDs and a local progress channel.
export interface Offer {
  rid: number;
  version: string;
  date: string | null;
  exitsOnInstall: boolean;
}
export interface Progress {
  bytes: number;
  total: number | null;
}

export const updateApi = {
  async check() {
    requireTauri('check_update');
    return invoke<Offer | null>('check_update');
  },
  download(rid: number, onProgress: (value: Progress) => void) {
    requireTauri('download_update');
    const progress = new Channel<Progress>(onProgress);
    return invoke<number>('download_update', { rid, progress });
  },
  async install(rid: number) {
    requireTauri('install_update');
    return invoke<void>('install_update', { rid });
  },
  close: (rid: number) => new Resource(rid).close(),
  notes: (version: string) =>
    openUrl('https://github.com/zytor007/Markdownbuddy/releases/tag/v' + encodeURIComponent(version)),
  restart: relaunch,
};
