/**
 * 应用状态的测试。
 *
 * ## 为什么要给整个 Tauri 后端做替身
 *
 * `store.ts` 里的规则几乎全是"**在特定组合下**才看得出对错"的那种：
 *
 * * `theme: 'system'` 在写给 Rust 时必须变成 **`null`**（契约：跟随系统 = 没有值）
 * * 会话里**没有** `layout` 字段 —— 所以 bootstrap 绝不能用"会话覆盖一切"的写法
 *   把用户选的版式重置掉
 * * 滚动恢复只在"上次打开的**正是**这一份"时生效，否则会串到别的文档上
 * * 初始偏好要来自首屏缓存镜像，否则工具栏上的主题会和已经贴在 `<html>` 上的
 *   主题对不上
 *
 * 这些都不可能靠读代码看出来，必须真的跑一遍。
 *
 * ## 替身放在最外圈，不是放在 `ipc/`
 *
 * 早先的写法是用 `node:test` 的模块替身把 `../ipc/index.ts` 整个顶掉。那样做
 * 有两个代价：需要 `--experimental-test-module-mocks`（Node 升级可能变），以及
 * **把 `ipc/` 那一层的翻译工作一起绕过去了** —— 命令名、参数名写错也照样绿。
 *
 * 现在改成替换 `window.__TAURI_INTERNALS__`，也就是 Tauri 真正打桩的地方：
 * `@tauri-apps/api` 的 `invoke` / `convertFileSrc` 都只是在**调用时**读这个全局
 * （已核对过 `core.js`，模块顶层什么都没读），所以替身在这里能生效，而
 * `ipc/index.ts` 的每一行都还是真代码。
 *
 * 好处是断言可以写在**线上协议**上：`{"theme":null}` 而不是 `'system'`。
 * "跟随系统"这个语义最终就落在这一个 `null` 上，写错时 Rust 那边只会
 * 理解为"这次不动主题"，而用户看到的是那个选项不管用、且没有任何报错。
 *
 * ## DOM 替身只求"别抛"
 *
 * 这里那份 `document` / `localStorage` 只是为了让 `applyPreferences` /
 * `cachePreferences` 能跑完。**DOM 契约本身归 `preferences.test.ts` 管** ——
 * 那边才是断言 `data-mb-theme` 该不该存在的地方，这里不重复。这里只断言
 * **两者说的是同一件事**（store 的初始值 vs `<html>` 上的属性）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MESSAGE_KEYS,
  createNode,
  blockText,
  findAll,
  flattenText,
  renderDocument,
  splitBlocks,
  TABLE_COPY_FORMAT_ATTR,
  TABLE_FILTER_ATTR,
  TABLE_MENU_COLUMN_ATTR,
  TABLE_SORT_ATTR,
  TABLE_VISIBLE_ATTR,
  type ClipboardWriter,
} from '@markdownbuddy/md-render';
import {
  createFakeDom,
  type FakeDom,
  type FakeElement,
  type FakeNode,
} from '@markdownbuddy/md-render/fake-dom';

import { MarkdownBuddyError } from '../ipc/index.ts';
import type {
  DocumentSnapshot,
  FontReport,
  RecentFile,
  SaveReport,
  SessionData,
  ViewState,
  WatchPlan,
} from '../ipc/types.ts';
import {
  applyPreferences,
  cachePreferences,
  DEFAULT_PREFERENCES,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  type Preferences,
  readCachedPreferences,
} from './preferences.ts';
import { detectLanguage, setLanguage, t, translate } from '../locales/i18n.ts';
import { isDirty } from './save.ts';

// ---------------------------------------------------------------------------
// DOM 替身
// ---------------------------------------------------------------------------

class StubRoot {
  readonly attrs = new Map<string, string>();
  readonly style = { setProperty: (): void => undefined };

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
}

let domRoot = new StubRoot();
let storage = new Map<string, string>();

function installDom(): void {
  domRoot = new StubRoot();
  Reflect.set(globalThis, 'document', { documentElement: domRoot });
  Reflect.set(globalThis, 'window', {
    localStorage: {
      getItem: (key: string): string | null => storage.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        storage.set(key, value);
      },
    },
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> =>
        dispatch(cmd, args),
      // 真 Tauri 由 Rust 侧注入这个内部函数。这里给出和它一致的形状：
      // `asset://localhost<绝对路径>` —— 断言里能一眼看出路径解析对不对。
      convertFileSrc: (filePath: string, protocol = 'asset'): string =>
        `${protocol}://localhost${filePath}`,
    },
  });
}

// ---------------------------------------------------------------------------
// Tauri 后端替身
// ---------------------------------------------------------------------------

/** 一次 IPC 调用，原样记下来 —— 断言直接写在线协议上。 */
interface WireCall {
  readonly cmd: string;
  readonly args: Record<string, unknown>;
}

function snapshotOf(path: string, text = '# 标题\n\n正文\n', modifiedMs = 1): DocumentSnapshot {
  const cut = path.lastIndexOf('/');
  return {
    path,
    fileName: cut === -1 ? path : path.slice(cut + 1),
    directory: cut === -1 ? '/' : path.slice(0, cut),
    text,
    encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
    lineEndings: { label: 'LF', breaks: 2, mixed: false },
    lossless: true,
    autoSaveAllowed: true,
    saveBlocked: null,
    byteLen: text.length,
    modifiedMs,
    contentHash: 'disk:' + text,
  };
}

/**
 * 磁盘上某个路径此刻是什么（T9e）。
 *
 * `open_document` 与 `read_document` **共用这一份** —— 分开成两张表的话，
 * "打开时是 A、随后被外部改成 B"这个最要紧的场景在替身里就造不出来。
 */
interface DiskEntry {
  readonly text: string;
  readonly modifiedMs: number;
}

/**
 * 外部写入的序号。
 *
 * ⚠️ 每次都要与上一次**不同**：保存闸门比的就有修改时间，而一次真实的外部写入
 * 一定是两者一起变的。写死一个常量的话，"`same` 那一档刷新了并发令牌"这条
 * 断言会与"压根没刷新"长得一模一样。
 */
let diskSeq = 1000;

/** 模拟"别的程序（多半是 AI）在磁盘上改了这个文件"。 */
function writeOnDisk(path: string, text: string): void {
  diskSeq += 1;
  wire.disk.set(path, { text, modifiedMs: diskSeq });
}

/** 某个路径此刻的磁盘内容；没写过就退回 `wire.text` / 默认那一份。 */
function diskOf(path: string): DiskEntry {
  return wire.disk.get(path) ?? { text: wire.text ?? '# 标题\n\n正文\n', modifiedMs: 1 };
}

function sessionOf(view: Partial<ViewState> = {}, recent: readonly RecentFile[] = []): SessionData {
  return {
    recent,
    view: {
      theme: null,
      fontScale: null,
      mode: null,
      // ⚠️ `null` = "这份会话里没有这一项"（T12d2 之前写下的会话），
      // 而不是"用户选了一个叫 null 的语言"。默认的序号就是
      // "老会话" —— 那一条走检测的判据全靠它。
      language: null,
      lastPath: null,
      scrollRatio: null,
      // 空列表 = "没有多标签"（旧会话、或用户把标签全关掉了）——
      // 与 Rust 侧 `serde(default)` 的口径一致。
      tabs: [],
      // 同上：T12e 的 `syncDirs` 也是 `serde(default)`，
      // 所以"没有这一格"必须写成空数组而不是 `undefined`。
      syncDirs: [],
      ...view,
    },
  };
}

const SAVE_REPORT: SaveReport = {
  path: '/tmp/a-utf8.md',
  bytesWritten: 5,
  encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
  encodingChanged: true,
  modifiedMs: 2,
  contentHash: 'copy',
};

/**
 * `save_document` 交回的报告。
 *
 * ⚠️ 三个值都**从请求里算出来**，不写死：这样"发出去的那一份"与"写下去的那一份"
 * 必然一致，而用例要断言的是**前端拿这份报告做了什么**（刷新快照），
 * 不是替身自己的算法。
 */
let saveSeq = 100;

function saveReportOf(args: Record<string, unknown>): SaveReport {
  const request = args.request as { text: string };
  saveSeq += 1;

  return {
    path: String(args.path),
    // 用例里的正文都是 ASCII，字符数就是字节数。
    bytesWritten: request.text.length,
    encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
    encodingChanged: false,
    // ⚠️ 必须与打开时那个 `modifiedMs: 1` 不同 —— 否则"保存后刷新了修改时间"
    // 这条断言会与"压根没刷新"长得一模一样。
    modifiedMs: saveSeq,
    contentHash: 'written:' + request.text,
  };
}

interface Backend {
  session: SessionData;
  /** `watch_set` 的桩返回值；`null` = 按传入路径原样回一份"全走 watcher"。 */
  watchPlanReply: WatchPlan | null;
  /** `probe_fonts` 的桩返回值。 */
  fontReply: FontReport | Promise<FontReport>;
  argv: string | null;
  /** `open_document` 返回的正文。`null` 表示用默认的那份。 */
  text: string | null;
  /**
   * 磁盘上每个路径此刻的内容（T9e）。
   *
   * ⚠️ 它是**独立的**一份，不是"打开时那份"的副本 —— 外部变更这件事本身就
   * 是"打开之后磁盘上又变了"，两者共用一份的话这个场景在替身里根本造不出来。
   */
  readonly disk: Map<string, DiskEntry>;
  dialogOpen: string | null;
  dialogSave: string | null;
  /**
   * 按命令名安排"这一条要抛错"。
   *
   * 真实故障（文件被占用、磁盘满、会话文件写不进去）都从这里喂 —— 替身里
   * 不留任何 `if (测试模式)` 的分支，这样测的就是真代码会走的那条路。
   */
  failures: Record<string, unknown>;
  /**
   * 被**挂住**的命令名。挂住之后那条命令会一直等 `release()`。
   *
   * 用途只有一类：制造"请求还在飞的时候用户又做了一件事"。那种交错**不可能**
   * 靠微任务的先后顺序碰出来 —— 试过，`dispatch` 是同步体，挂不挂都在同一轮
   * 微任务里跑完，于是"保存期间换了文档"这条分支永远不会被走到。
   */
  readonly held: Set<string>;
  readonly waiters: Map<string, (() => void)[]>;
  readonly calls: WireCall[];
}

const wire: Backend = {
  session: sessionOf(),
  argv: null,
  // T12e：`watch_set` / `probe_fonts` 这两条命令的桩返回值。
  watchPlanReply: null,
  fontReply: { verdict: 'available', reason: null, dirsScanned: 2, matches: 9, remedies: [] },
  text: null,
  disk: new Map(),
  dialogOpen: null,
  dialogSave: null,
  failures: {},
  held: new Set(),
  waiters: new Map(),
  calls: [],
};

function resetWire(): void {
  wire.session = sessionOf();
  wire.argv = null;
  wire.watchPlanReply = null;
  wire.fontReply = { verdict: 'available', reason: null, dirsScanned: 2, matches: 9, remedies: [] };
  wire.text = null;
  wire.disk.clear();
  wire.dialogOpen = null;
  wire.dialogSave = null;
  wire.failures = {};
  wire.held.clear();
  wire.waiters.clear();
  wire.calls.length = 0;
}

/** 让 `cmd` 之后的每一次调用都挂住。 */
function hold(cmd: string): void {
  wire.held.add(cmd);
}

/** 放行所有挂着的 `cmd`。 */
function release(cmd: string): void {
  wire.held.delete(cmd);
  const waiting = wire.waiters.get(cmd) ?? [];
  wire.waiters.delete(cmd);

  for (const resume of waiting) {
    resume();
  }
}

async function dispatch(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  wire.calls.push({ cmd, args });

  if (wire.held.has(cmd)) {
    await new Promise<void>((resolve) => {
      const waiting = wire.waiters.get(cmd) ?? [];
      waiting.push(resolve);
      wire.waiters.set(cmd, waiting);
    });
  }

  // 等待中的调用先挂起，再按放行时的失败设置决定结果。这样测试能覆盖
  // "请求已发出、用户切换标签、随后保存失败"的真实时序。
  const failure = wire.failures[cmd];
  if (failure !== undefined) {
    throw failure;
  }

  switch (cmd) {
    case 'create_markdown_file':
      writeOnDisk(String(args.path), String(args.text ?? ''));
      return;

    case 'initial_document_path':
      return wire.argv;

    case 'open_document':
    case 'read_document': {
      // ⚠️ 两条命令**共用**磁盘那一份（见 `disk` 的注）。差别在**副作用**上
      //（记不记最近文件、放不放行 asset 目录），而那是 Rust 侧的事 ——
      // 替身这边刻意不模拟副作用，免得用例断言的东西与真代码无关。
      const entry = diskOf(String(args.path));
      return snapshotOf(String(args.path), entry.text, entry.modifiedMs);
    }

    case 'watch_set':
      // T12e：这一条现在**有返回值**（`WatchPlan`），前端拿它把"这个目录是
      // 轮询模式"写进状态栏。桩必须给一个真形状 —— 返回 `undefined` 会让
      // `watchPlan` 变成 `undefined`，而那是"没同步过"（`null`）之外的第三种
      // 状态，状态栏那一项会当场炸。
      //
      // 分类本身是 Rust `sync.rs` 的事，桩**不重实现**它：要哪一份计划由一个
      // 可设置的格子给（见 `Backend.watchPlanReply`）。
      return (
        wire.watchPlanReply ?? {
          watched: (args.paths as string[] | undefined)?.slice() ?? [],
          polled: [],
          builtin: true,
        }
      );

    case 'probe_fonts':
      // T12e：字体探测的桩结论。默认"有字体"—— 一条能测的基线。
      return wire.fontReply;

    case 'save_document':
      return saveReportOf(args);

    case 'save_as_utf8':
      return SAVE_REPORT;

    case 'session_load':
    case 'session_remember':
    case 'session_forget':
    case 'session_set_tabs':
    case 'session_save_view':
      return wire.session;

    case 'plugin:dialog|open':
      return wire.dialogOpen;

    case 'plugin:dialog|save':
      return wire.dialogSave;

    default:
      // 走到这里说明 `ipc/index.ts` 发了一条替身不认识、或拼错了的命令。
      // 替身故意不"宽容地返回 null"：那会让参数名写错这类问题一路溜到运行时。
      throw new Error(`替身没有实现这条命令：${cmd}`);
  }
}

// ── 在线协议上的查询 ────────────────────────────────────────────────────────

function callsOf(cmd: string): WireCall[] {
  return wire.calls.filter((call) => call.cmd === cmd);
}

/** 打开过哪些文件（按 Rust 收到的 `path` 参数）。 */
function openedPaths(): string[] {
  return callsOf('open_document').map((call) => String(call.args.path));
}

function rememberedPaths(): string[] {
  return callsOf('session_remember').map((call) => String(call.args.path));
}

function forgottenPaths(): string[] {
  return callsOf('session_forget').map((call) => String(call.args.path));
}

/** 落盘的视图设置。`update` 就是 Rust 侧 `ViewUpdate` 收到的那个对象。 */
function viewSaves(): { path: string; update: Record<string, unknown> }[] {
  return callsOf('session_save_view').map((call) => ({
    path: String(call.args.path),
    update: call.args.update as Record<string, unknown>,
  }));
}

/**
 * 落盘的标签列表（`session_set_tabs` 收到的参数）。
 *
 * ⚠️ `active` 的 `null` 是**有意义的数据**（"这次不动活动标签"），所以这里
 * 刻意用 `?? null` 把它留住，而不是过滤掉 —— 关掉一个后台标签时，
 * 写下去的就是 `null`。
 */
function tabsSaved(): { tabs: readonly string[]; active: string | null }[] {
  return callsOf('session_set_tabs').map((call) => ({
    tabs: (call.args.tabs as readonly string[] | undefined) ?? [],
    active: (call.args.active as string | null | undefined) ?? null,
  }));
}

/**
 * 同步给文件监听的路径（每次调用一项，按调用顺序）。
 *
 * ⚠️ 语义是**全量**（与 `session_set_tabs` 同一条规矩）：断言一律看最后一次，
 * 因为"传什么就是什么"—— 把多次调用拼起来看会以为它是增量的。
 */
function watchedSets(): string[][] {
  return callsOf('watch_set').map((call) => (call.args.paths as string[] | undefined)?.slice() ?? []);
}

/** 最后一次同步给监听的路径。 */
function watchedPaths(): string[] {
  return watchedSets().at(-1) ?? [];
}

/**
 * 模拟一次外部变更（T9e）：磁盘上换一份内容，然后走那条**与监听事件同一条**
 * 的入口。
 *
 * 真实链路上，`onDocumentChanged` 收到路径之后调的就是它 —— 所以这样造出来的
 * 输入与真机上那条路**逐字相同**，而不是"绕过一层直接写状态"。
 */
async function externalChange(path: string, text: string): Promise<void> {
  writeOnDisk(path, text);
  await useAppStore.getState().refreshExternal(path);
}

/** "另存为"对话框收到的默认文件名。 */
function saveTargetsAsked(): string[] {
  return callsOf('plugin:dialog|save').map((call) =>
    String((call.args.options as { defaultPath?: unknown } | undefined)?.defaultPath),
  );
}

function savedAs(): { path: string; target: string }[] {
  return callsOf('save_as_utf8').map((call) => ({
    path: String(call.args.path),
    target: String(call.args.target),
  }));
}

/** `save_document` 收到的请求，原样摊平 —— 断言直接写在线协议上。 */
interface SaveCall {
  readonly path: string;
  readonly text: string;
  readonly expectedByteLen: number;
  readonly expectedModifiedMs: number;
  readonly expectedContentHash: string;
  readonly keys: readonly string[];
}

function saveCalls(): SaveCall[] {
  return callsOf('save_document').map((call) => {
    const request = call.args.request as Record<string, unknown>;
    return {
      path: String(call.args.path),
      text: String(request.text),
      expectedByteLen: Number(request.expectedByteLen),
      expectedModifiedMs: Number(request.expectedModifiedMs),
      expectedContentHash: String(request.expectedContentHash),
      keys: Object.keys(request).sort(),
    };
  });
}

// ---------------------------------------------------------------------------
// 计时器：只接管 store 那一只去抖定时器
// ---------------------------------------------------------------------------

/**
 * 应用里那两只去抖（视图落盘 600ms、编辑态重解析 250ms）。
 *
 * 真等会让每条用例慢半秒，更麻烦的是**上一条用例遗留的定时器会飘到下一条里**，
 * 让"只写了一次"这类断言随机变红。
 *
 * 所以这里把 `setTimeout` 包一层，但**只跟踪这两个时长的调用**，
 * 其余原样交给真定时器 —— 否则会连 `node:test` 自己的超时机制一起接管。
 */
interface StoreTimer {
  id: number;
  run: () => void;
  cancel: () => void;
}

let storeTimers = new Map<number, StoreTimer>();
let timerSeq = 0;

function installTimerHarness(...debounceMs: readonly number[]): void {
  const realSetTimeout = globalThis.setTimeout.bind(globalThis);
  const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

  Reflect.set(globalThis, 'setTimeout', (handler: () => void, ms?: number) => {
    if (ms === undefined || !debounceMs.includes(ms) || typeof handler !== 'function') {
      return realSetTimeout(handler, ms);
    }

    const id = (timerSeq += 1);
    const real = realSetTimeout(() => {
      storeTimers.delete(id);
      handler();
    }, ms);

    storeTimers.set(id, { id, run: handler, cancel: () => realClearTimeout(real) });
    return id;
  });

  Reflect.set(globalThis, 'clearTimeout', (id: unknown) => {
    const entry = typeof id === 'number' ? storeTimers.get(id) : undefined;
    if (entry) {
      storeTimers.delete(entry.id);
      entry.cancel();
      return;
    }
    realClearTimeout(id as ReturnType<typeof setTimeout>);
  });
}

/** 让所有还没到点的去抖立刻到点，并等落盘那个 async 调用跑完。 */
async function flushDebounced(): Promise<void> {
  const due = [...storeTimers.values()];
  storeTimers.clear();

  for (const timer of due) {
    timer.cancel();
    timer.run();
  }

  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------
// 装好替身与首屏缓存，**然后**才 import store
// ---------------------------------------------------------------------------

/**
 * 首屏缓存里预先放好的偏好。
 *
 * 必须在 `store.ts` 被 import **之前**写进去：store 的初始状态是模块初始化时
 * 同步读它的。顺序反了，这条用例就什么都测不到了。
 *
 * ⚠️ 三态那一档刻意选 `'edit'`（**不是**默认的 `'read'`）：下面"旧会话没有 mode
 * 时退回缓存"那条用例全靠这个差别才验得出来 —— 缓存与默认值一样的话，
 * "退回了缓存"与"被重置成默认值"在断言里长得一模一样。
 */
const CACHED_AT_BOOT: Preferences = {
  readingFont: 'serif',
  readingSpacing: 'compact',
  theme: 'dark',
  fontScale: 1.25,
  layout: 'paper',
  mode: 'edit',
  syncDirs: [],
  // ⚠️ T12d2：语言这一格**必须**与默认值不同，否则"老会话缺字段走检测/缓存"
  // 那条判据会和"被重置成默认值"长得一模一样（与上面 `mode` 选 'edit' 同一条理由）。
  language: 'en-US',
};

// ⚠️ 这两个走**动态** import，而且必须排在 `installDom()` **前面**。
//
// `reading/blocks.ts` 在模块顶层就把 `PRISM` / `MATH` 那几个第三方库拉进来了，
// 而它们的**模块求值里都有浏览器嗅探**：只要全局有 `document`，prism 核心的
// `prism-file-highlight` 就去读 `Element.prototype.matches`（`prism.js:1759`），
// MathJax 的 `BaseConfiguration` 就去调 `document.getElementsByTagName('base')`。
//
// 本文件的 `document` 替身是**最小形状**（`installDom` 那条注写着"只求别抛"），
// 于是它们会在**加载期**把整个文件炸掉 —— 而症状看起来像是"这条用例写错了"。
//
// 先 import 的话 `document` 还不存在，它们各自走"这不是浏览器"那条分支。
// `highlight.test.ts` / `graph.test.ts` / `math.test.ts` 就是这个顺序（静态
// import 被提升到最前，那时还没有任何全局桩）—— 这里只是把它写成显式的。
const { makeBlocks } = await import('../reading/blocks.ts');
const { createClipboardWriter } = await import('../reading/clipboard.ts');

installDom();
cachePreferences(CACHED_AT_BOOT);

// 复刻 `main.tsx` 第 27 行：渲染之前先把缓存贴到 `<html>` 上。
applyPreferences(readCachedPreferences());

const { RENDER_DELAY_MS, VIEW_SAVE_DELAY_MS, copyPath, externalPromptOf, findResultsOf, useAppStore } =
  await import('./store.ts');

installTimerHarness(VIEW_SAVE_DELAY_MS, RENDER_DELAY_MS);

/** 模块初始化那一刻的偏好，用来验证"初始值来自缓存"。 */
const preferencesAtBoot = useAppStore.getState().preferences;

/** 干净的初始状态，用于每条用例开头的重置。 */
const pristine = useAppStore.getState();

function reset(): void {
  // 先掐掉上一条用例遗留的落盘，别让它写进这一条的记录里。
  for (const timer of storeTimers.values()) {
    timer.cancel();
  }
  storeTimers.clear();

  storage = new Map();
  installDom();
  resetWire();

  // 偏好强制回到默认值：`pristine` 里装的是首屏缓存那份，留着会让用例互相污染。
  useAppStore.setState({ ...pristine, preferences: DEFAULT_PREFERENCES }, true);
}

// ---------------------------------------------------------------------------
// 初始状态
// ---------------------------------------------------------------------------

test('初始偏好来自首屏缓存镜像，和已经贴到 DOM 上的主题说的是同一件事', () => {
  // `main.tsx` 在渲染前同步把缓存贴到了 `<html>` 上。如果 store 这边从默认值
  // 起步，工具栏就会显示"跟随系统"、字号显示 100%，而页面已经是深色 125% ——
  // 一直持续到 bootstrap 读完会话（甚至更久：会话读失败时它就一直错着）。
  assert.deepEqual(preferencesAtBoot, CACHED_AT_BOOT);

  // 反过来断言"和 DOM 一致"，比单独断言 CACHED_AT_BOOT 更有牙：
  // 它抓的是"两处来源必须一致"这个真正的不变量，而不是某一份具体取值。
  const themed = preferencesAtBoot.theme === 'system' ? undefined : preferencesAtBoot.theme;
  assert.equal(domRoot.attrs.get('data-mb-theme'), themed);
  assert.equal(domRoot.attrs.get('data-mb-layout'), preferencesAtBoot.layout);
});

// ---------------------------------------------------------------------------
// 落盘：`system` 必须是 null
// ---------------------------------------------------------------------------

test('setTheme("system") 写到线上的是 null，而不是字符串 "system"', async () => {
  reset();

  // 先切到 dark，这样"写成 null"和"压根没带这个字段"才区分得开。
  useAppStore.getState().setTheme('dark');
  await flushDebounced();
  assert.equal(viewSaves().at(-1)?.update.theme, 'dark');

  useAppStore.getState().setTheme('system');
  await flushDebounced();

  const update = viewSaves().at(-1)?.update;
  assert.ok(update, '应当写了一次视图设置');
  assert.ok('theme' in update, 'theme 字段必须在场 —— 不传等于"别动这一项"，语义完全不同');
  assert.equal(update.theme, null, '跟随系统在契约里就是"没有值"');
  assert.notEqual(update.theme, 'system');
});

test('显式主题按原样写下去', async () => {
  reset();

  useAppStore.getState().setTheme('light');
  await flushDebounced();

  assert.equal(viewSaves().at(-1)?.update.theme, 'light');
});

test('落盘时五样字段一律在场 —— 缺一项在 Rust 那边就是"别动这一项"', async () => {
  reset();

  useAppStore.getState().setFontScale(1.3);
  await flushDebounced();

  const update = viewSaves().at(-1)?.update;
  assert.deepEqual(
    Object.keys(update ?? {}).sort(),
    // T12e 起是**六样**：多了 `syncDirs`（用户自定义的网盘同步目录）。
    // 这条用例是刻意逐字枚举的 —— 新加一个持久化字段却忘了带上去，
    // 症状是"重启之后那一项回到默认"，而它在这里会立刻变红。
    ['fontScale', 'language', 'mode', 'scrollRatio', 'syncDirs', 'theme'],
  );
  assert.equal(update?.fontScale, 1.3);
  // T12d2：语言每一档都有值（没有"清空"），所以它必须**原样带着**。
  // 漏带它的症状是"切了英文、重启又变回中文"，而没有任何报错。
  //
  // 值写死而不引 `DEFAULT_PREFERENCES.language`：工作约定 18。这里当然是默认值
  // —— `reset()` 把偏好强制回到了 `DEFAULT_PREFERENCES`（见那个函数），
  // 而本条要钉的是"**字段在不在、带不带**"，不是它等于哪一门。
  // "切到某一门之后带的是那一门"由下面那条 `setLanguage` 的用例钉。
  assert.equal(update?.language, 'zh-CN', '语言必须原样落盘');
  assert.equal(update?.theme, null, '这一份改的是字号，主题仍是"跟随系统"—— 也必须写下去');
});

test('连着改好几次只落盘一次（滚动时进度每秒会变几十次）', async () => {
  reset();

  const store = useAppStore.getState();
  store.setTheme('dark');
  store.adjustFontScale(1);
  store.setFontScale(1.3);
  store.resetFontScale();
  store.setTheme('light');
  await flushDebounced();

  assert.equal(viewSaves().length, 1, '去抖没生效 —— 每改一次就写一次文件');
  assert.equal(viewSaves()[0]?.update.theme, 'light', '写下去的应当是最后那次的状态');
  assert.equal(viewSaves()[0]?.update.fontScale, 1);
});

test('落盘带上当前文档的路径', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setTheme('dark');
  await flushDebounced();

  assert.equal(viewSaves().at(-1)?.path, '/doc/a.md');
});

test('没有打开的文档时 path 写成空串，而不是省略这次调用', async () => {
  reset();

  useAppStore.getState().setTheme('dark');
  await flushDebounced();

  // Rust 侧靠"path 是不是空串"判断该不该顺手更新 `lastPath`。省略这次调用
  // 等于用户在空窗口里调的字号没被记住。
  assert.equal(viewSaves().length, 1);
  assert.equal(viewSaves()[0]?.path, '');
});

test('落盘失败不打扰用户', async () => {
  reset();
  wire.failures.session_save_view = new Error('磁盘满了');

  useAppStore.getState().setTheme('dark');
  await flushDebounced();

  // 视图设置写不进去不值得打断阅读：既不该弹错误横幅，也不该改状态。
  assert.equal(useAppStore.getState().error, null);
  assert.equal(useAppStore.getState().notice, null);
  assert.equal(useAppStore.getState().status, 'idle');
  // 但内存里的偏好要照改 —— 这一次会话内仍然生效，只是下次启动不记得。
  assert.equal(useAppStore.getState().preferences.theme, 'dark');
});

// ---------------------------------------------------------------------------
// 三态：立刻落盘（不走去抖）
// ---------------------------------------------------------------------------
//
// 这一组与上面那组的分界是**落盘时机**。去抖存在是因为滚动每秒触发几十次；
// 而切三态是一次刻意的点击，用户点完可能马上就关窗口 —— 走 600ms 去抖
// 意味着"切到编辑态、立刻退出"会丢掉这一档，而用户只会觉得这个按钮有时候不灵。

test('⚠️ setMode 立刻落盘，不等 600ms 去抖', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setMode('source');

  // ⚠️ **不**调 `flushDebounced()`：这条用例要证明的正是"不用等去抖"。
  // 只把两个 microtask 放掉，让 `sessionSaveView(...).catch(...)` 跑完。
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(viewSaves().length, 1, 'setMode 没立刻落盘 —— 切完就关窗口会丢掉这一档');
  assert.equal(viewSaves()[0]?.update.mode, 'source');
  assert.equal(viewSaves()[0]?.path, '/doc/a.md');
});

test('⚠️ setMode 到**同一档**也落一次盘（会话里可能还没有这一项）', async () => {
  reset();
  // 场景：用户从旧版本升级上来 —— 缓存里是编辑态、会话里什么都没有（旧版本没这个字段）。
  // 他点了一下"编辑"，而当前**已经**在编辑态。这一下必须把 edit 写进会话，
  // 否则下次启动它仍然"会话里没有"，只能一直靠缓存兜着。
  useAppStore.setState({ preferences: { ...DEFAULT_PREFERENCES, mode: 'edit' } });

  useAppStore.getState().setMode('edit');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(viewSaves().length, 1);
  assert.equal(viewSaves()[0]?.update.mode, 'edit');
});

test('⚠️ 重启后三态还在：写出去的那一份就是下次 bootstrap 读回来的那个', async () => {
  reset();
  useAppStore.getState().setMode('source');
  await Promise.resolve();
  await Promise.resolve();

  // 把"线上真正发出去的那一份"原样当成下次启动会读到的会话。这一步是刻意的：
  // 它把"发出去的字段名/取值"与"读回来的收窄逻辑"绑成一条判据 ——
  // 两边各写一份（比如发 `mode` 收 `viewMode`）就会在这里红。
  const sent = viewSaves().at(-1)?.update;
  assert.ok(sent !== undefined, '应当写了一次视图设置');
  wire.calls.length = 0;
  wire.session = sessionOf({ mode: String(sent.mode) });
  // 缓存先归零，否则"读回来的是缓存"这条也能让断言过。
  useAppStore.setState({ preferences: DEFAULT_PREFERENCES });

  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().preferences.mode, 'source');
});

test('没有打开的文档时切三态照样落盘（path 是空串）', async () => {
  reset();

  useAppStore.getState().setMode('edit');
  await Promise.resolve();
  await Promise.resolve();

  // Rust 侧靠"path 是不是空串"判断该不该顺手更新 `lastPath`。三态与文档无关，
  // 所以空窗口里切的那一档必须记住 —— 否则"打开应用、切到编辑态、关掉"白切。
  assert.equal(viewSaves().length, 1);
  assert.equal(viewSaves()[0]?.path, '');
  assert.equal(viewSaves()[0]?.update.mode, 'edit');
});

test('⚠️ setLanguage 立刻落盘，不等 600ms 去抖', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setLanguage('en-US');

  // ⚠️ **不**调 `flushDebounced()`：这条用例要证明的正是"不用等"。
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(viewSaves().length, 1, 'setLanguage 没立刻落盘 —— 选完语言就关窗口会丢');
  assert.equal(viewSaves()[0]?.update.language, 'en-US');
  assert.equal(viewSaves()[0]?.path, '/doc/a.md');
});

test('⚠️ 切语言**真的把查表器换了**（不只是改了偏好里那一格）', async () => {
  // 为什么这条要紧：`preferences.language` 变了**不等于**界面上的字会变。
  // 中间还隔着 `applyPreferences` 里那一句 `setLanguage(...)` ——
  // 它漏了的话，偏好、会话、镜像**三处全部正确**，
  // 而界面上的字永远停在启动那一门语言上。
  reset();
  // ⚠️ 起始语言要**直接钉在运行时上**，不能借 store 的动作。
  //
  // 两个理由，第二个是真的坑：
  // 1. 查表器的当前语言是 `locales/i18n.ts` 里的**模块级**状态，`reset()` 重置不到它；
  // 2. 而 store 的 `setLanguage` 在"偏好里已经是这一门"时**提前返回**
  //    （那是对的：没变就不用落盘）—— 于是它根本走不到 `applyPreferences`，
  //    也就**修不了**那份不一致。用 store 动作钉的话，这条会随用例顺序时红时绿。
  setLanguage('zh-CN');
  const before = t(MESSAGE_KEYS.copyIdle);

  useAppStore.getState().setLanguage('en-US');

  const after = t(MESSAGE_KEYS.copyIdle);
  assert.notEqual(after, before, '切了语言，查表器还在用旧表');
  assert.equal(after, 'Copy', '英文那一条另写死一次（工作约定 18）');
  assert.equal(useAppStore.getState().preferences.language, 'en-US');

  // 反面：切回中文，查表器也要跟着回去。
  useAppStore.getState().setLanguage('zh-CN');
  assert.equal(t(MESSAGE_KEYS.copyIdle), before);
});

test('⚠️ setLanguage 到**同一门**也落一次盘，但**不**重挂正文', async () => {
  reset();
  // 场景：用户从旧版本升级上来 —— 缓存里是中文、会话里还没有 `language` 这一项。
  // 他点了一下"简体中文"，而当前**已经**是简体中文。这一下必须落盘，
  // 否则下次启动它仍然"会话里没有"，只能一直靠检测。
  const before = useAppStore.getState().languageEpoch;

  useAppStore.getState().setLanguage('zh-CN');
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(viewSaves().length, 1);
  assert.equal(viewSaves()[0]?.update.language, 'zh-CN');
  assert.equal(
    useAppStore.getState().languageEpoch,
    before,
    '语言没变却重挂了正文 —— 白丢一次滚动位置与选区',
  );
});

test('⚠️ 切语言会让正文**重挂**（只有重挂才会重跑 mounter，把装具上的字换掉）', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  const before = useAppStore.getState().languageEpoch;
  useAppStore.getState().setLanguage('en-US');

  // 渲染树本身与语言无关（只有 `{ key, params }`），所以"重算一次"是顺手的；
  // 真正让界面换语言的是下面这个代数 —— 它是 `DocumentBody` 的 React `key`。
  // 只切查表器（`setLanguage` 那一句）而不重挂的症状是：
  // **代码块装具 / 表格交互条 / 图块小字停在旧语言上，且没有任何报错**。
  assert.equal(
    useAppStore.getState().languageEpoch,
    before + 1,
    '切语言没有让正文重挂 —— 装具上那些字会停在旧语言',
  );
});

test('⚠️ 重启后语言还在：写出去的那一份就是下次启动读的那一份', async () => {
  reset();
  useAppStore.getState().setLanguage('en-US');
  await Promise.resolve();
  await Promise.resolve();

  const sent = viewSaves().at(-1)?.update;
  assert.ok(sent !== undefined, '应当写了一次视图设置');
  wire.calls.length = 0;
  // 把"线上真正发出去的那一份"原样当成下次启动读到的会话：它把
  // "发出去的字段名/取值"与"读回来的收窄逻辑"对上（两边各写一份就会在这里红）。
  wire.session = sessionOf({ language: String(sent.language), mode: 'read' });
  // 缓存先归零，否则"读回来的是缓存"这条也能让它绿 —— 那就白测了。
  useAppStore.setState({ preferences: DEFAULT_PREFERENCES });

  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().preferences.language, 'en-US');
});

test('⚠️ 老会话缺 `language` 时走**检测**，不是被编一个默认值', async () => {
  reset();
  // 场景：T12d2 之前的会话文件（`view` 里根本没有 `language` 这一项）。
  // `sessionOf()` 的默认值就是 `null`（= 会话没说），与 Rust 侧 `Option::None` 对齐。
  wire.calls.length = 0;
  wire.session = sessionOf({ mode: 'edit' });
  useAppStore.setState({ preferences: DEFAULT_PREFERENCES });

  await useAppStore.getState().bootstrap();

  // 这台机器（Node / 测试环境）的 `navigator.language` 是 `en-US`。
  // ⚠️ 关键不是"等于 en-US"，而是**它没有停在默认的 zh-CN 上** ——
  // 被编一个默认值的症状正是"用户的英文界面悄悄变回中文"（与 T9b 的 `mode` 同一条坑）。
  assert.equal(
    useAppStore.getState().preferences.language,
    detectLanguage(navigator.language),
    '老会话缺字段时应当在检测，而不是退回默认语言',
  );
  // 顺手把"检测到底认哪一门"钉死：`zh*` 一律简体，其余一律英文。
  assert.equal(detectLanguage('zh-TW'), 'zh-CN');
  assert.equal(detectLanguage('fr-FR'), 'en-US');
  assert.equal(detectLanguage(undefined), 'zh-CN');
});

// ---------------------------------------------------------------------------
// 编辑面板的焦点信号
// ---------------------------------------------------------------------------

test('⚠️ focusEditor 只认"用户主动切档"：启动时会话恢复的编辑态不许抢焦点', async () => {
  reset();

  // 前置自检：初始必须是 `false`。它是 `EditorPane` 的 `autoFocus` 的唯一来源，
  // 一上来就是 `true` 的话后面几条断言全都能靠它过。
  assert.equal(useAppStore.getState().focusEditor, false, '前置：还没切过档就不该要焦点');

  // 启动那一路会经过 `commitPreferences`（不是 `setMode`），所以碰不到这个字段。
  // 写错的症状很具体：**一打开应用，键盘焦点就被编辑器吃掉** ——
  // 而用户那一刻可能正想点工具栏。真机上只会觉得"这个应用怪怪的"。
  wire.session = sessionOf({ mode: 'edit' });
  await useAppStore.getState().bootstrap();
  assert.equal(useAppStore.getState().preferences.mode, 'edit', '前置：会话说的是编辑态');
  assert.equal(useAppStore.getState().focusEditor, false, '启动就恢复的编辑态不该抢焦点');

  // 用户主动往前切 ⇒ 要焦点。少了这一句的症状是**静默**的：
  // "点进编辑态、敲字什么都没发生"（焦点还在工具栏那个按钮上）。
  useAppStore.getState().setMode('edit');
  assert.equal(useAppStore.getState().focusEditor, true, '主动切到编辑态要补焦点');

  // 编辑 ⇄ 源码**不重建 view**，但焦点刚被工具栏按钮拿走 ⇒ 两档之间切也要补。
  useAppStore.getState().setMode('source');
  assert.equal(useAppStore.getState().focusEditor, true, '编辑 ⇄ 源码之间切也要补焦点');

  const request = useAppStore.getState().editorFocusRequest;
  useAppStore.getState().setMode('source');
  assert.equal(useAppStore.getState().editorFocusRequest, request + 1);

  // 回阅读态必须放掉。留一个 `true` 不会当场出事 —— 它会在**下一次**因为
  // 别的原因（换文档、窗口重新聚焦）挂载编辑面板时莫名其妙地抢一次焦点。
  useAppStore.getState().setMode('read');
  assert.equal(useAppStore.getState().focusEditor, false, '阅读态没有编辑器，留着 true 会在下次挂载时抢焦点');
});

// ---------------------------------------------------------------------------
// 阅读进度
// ---------------------------------------------------------------------------

test('进度的小抖动不触发写盘（阈值 0.002）', async () => {
  reset();

  useAppStore.getState().setProgress(0.5);
  await flushDebounced();
  assert.equal(viewSaves().length, 1);

  useAppStore.getState().setProgress(0.5 + 0.001);
  await flushDebounced();

  // 滚动事件每秒几十次，无脑 set 会让整棵树反复重渲染、还会拖着去抖定时器不放。
  assert.equal(viewSaves().length, 1, '小于阈值的抖动不该再写一次');
  assert.equal(useAppStore.getState().progress, 0.5);
});

test('进度被夹在 0–1', () => {
  reset();

  useAppStore.getState().setProgress(-3);
  assert.equal(useAppStore.getState().progress, 0);

  useAppStore.getState().setProgress(9);
  assert.equal(useAppStore.getState().progress, 1);
});

test('非有限的进度被忽略，而不是变成 NaN%', () => {
  reset();
  useAppStore.getState().setProgress(0.4);

  // `Math.min(1, Math.max(0, NaN))` 是 NaN —— 无脑夹取会把它放进状态里，
  // 然后状态栏显示 "NaN%"，会话里也留下一个假的位置。
  useAppStore.getState().setProgress(Number.NaN);
  assert.equal(useAppStore.getState().progress, 0.4, 'NaN 不该覆盖已有的进度');

  // 无穷大也一样：夹到 1 会编出一个"读到底了"的假象，不如不收。
  useAppStore.getState().setProgress(Number.POSITIVE_INFINITY);
  assert.equal(useAppStore.getState().progress, 0.4);
});

test('重复设置同一个章节不产生新的状态对象', () => {
  reset();

  useAppStore.getState().setActiveHeading('a');
  const after = useAppStore.getState();
  useAppStore.getState().setActiveHeading('a');

  // 不等就是在每次滚动回调里都触发一遍全树重渲染。
  assert.equal(useAppStore.getState(), after, '同一个值不该产生新的状态对象');
});

// ---------------------------------------------------------------------------
// 主题与字号的循环 / 夹取
// ---------------------------------------------------------------------------

test('cycleTheme 走 system → light → dark → system，且每一档都同步落到 DOM', () => {
  reset();

  const seen: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    useAppStore.getState().cycleTheme();
    const theme = useAppStore.getState().preferences.theme;
    seen.push(theme);

    if (theme === 'system') {
      assert.equal(domRoot.attrs.has('data-mb-theme'), false, '跟随系统 = 属性不存在');
    } else {
      assert.equal(domRoot.attrs.get('data-mb-theme'), theme);
    }
  }

  assert.deepEqual(seen, ['light', 'dark', 'system', 'light']);
});

test('字号夹在上下限内，reset 回 1', () => {
  reset();

  useAppStore.getState().setFontScale(99);
  assert.equal(useAppStore.getState().preferences.fontScale, FONT_SCALE_MAX);

  useAppStore.getState().setFontScale(-99);
  assert.equal(useAppStore.getState().preferences.fontScale, FONT_SCALE_MIN);

  useAppStore.getState().resetFontScale();
  assert.equal(useAppStore.getState().preferences.fontScale, 1);
});

test('步进式调整按 FONT_SCALE_STEP 走，并夹在区间内', () => {
  reset();

  useAppStore.getState().adjustFontScale(1);
  assert.equal(useAppStore.getState().preferences.fontScale, 1.0625);

  useAppStore.getState().adjustFontScale(-1);
  assert.equal(useAppStore.getState().preferences.fontScale, 1);

  useAppStore.getState().adjustFontScale(-100);
  assert.equal(useAppStore.getState().preferences.fontScale, FONT_SCALE_MIN);
});

test('偏好改动会落到 DOM 与首屏缓存两处', () => {
  reset();

  useAppStore.getState().setLayout('paper');

  assert.equal(domRoot.attrs.get('data-mb-layout'), 'paper');
  // 缓存是首屏镜像。不写它，下次启动就会闪一下（主题/版式先按默认画、再跳到缓存值）。
  assert.equal(storage.size, 1);
  assert.equal(JSON.parse([...storage.values()][0] ?? '{}').layout, 'paper');
});

// ---------------------------------------------------------------------------
// bootstrap：会话是权威，但有例外
// ---------------------------------------------------------------------------

test('bootstrap 用会话里的主题与字号覆盖缓存', async () => {
  reset();
  wire.session = sessionOf({ theme: 'light', fontScale: 1.5 });

  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().preferences.theme, 'light');
  assert.equal(useAppStore.getState().preferences.fontScale, 1.5);
  assert.equal(domRoot.attrs.get('data-mb-theme'), 'light');
  assert.equal(useAppStore.getState().session, wire.session, '会话本身也要进状态');
});

test('会话里没有 layout —— bootstrap 不能把用户选的版式重置掉', async () => {
  reset();

  // 用户先把版式改成"信纸"。这份选择只存在缓存里，会话结构里没有 layout 字段。
  useAppStore.getState().setLayout('paper');
  wire.session = sessionOf({ theme: 'light', fontScale: 1 });

  await useAppStore.getState().bootstrap();

  // bootstrap 里那句 `layout: get().preferences.layout` 就是为它写的。
  // 换成默认值就等于"每次启动都把版式重置一次"，而且没有任何报错。
  assert.equal(useAppStore.getState().preferences.layout, 'paper');
  assert.equal(domRoot.attrs.get('data-mb-layout'), 'paper');
});

test('⚠️ 会话里没有 mode（旧版本写下的会话）时退回**缓存**那一档，而不是默认档', async () => {
  reset();

  // 场景：用户从 T9b 之前的版本升级上来。会话文件里**根本没有** `mode` 这一项，
  // 而他上次明明在用编辑态（那一档只在 localStorage 镜像里）。
  useAppStore.getState().setMode('edit');
  wire.session = sessionOf({ theme: 'light', fontScale: 1 });

  await useAppStore.getState().bootstrap();

  // bootstrap 里那句 `normalizeViewMode(...) ?? get().preferences.mode` 就是为它写的。
  // 换成 `?? DEFAULT_PREFERENCES.mode` 等于"升级一次就把三态重置成阅读"——
  // 一次、静默、不可逆。这与上面 `layout` 那条是同一个坑的形状。
  assert.equal(
    useAppStore.getState().preferences.mode,
    'edit',
    '退回默认档会把用户缓存的编辑态重置成阅读态',
  );
});

test('bootstrap 用会话里的三态覆盖缓存（会话是权威）', async () => {
  reset();
  useAppStore.getState().setMode('edit');
  wire.session = sessionOf({ mode: 'source' });

  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().preferences.mode, 'source');
});

test('⚠️ 会话里的三态是认不出来的值时，退回缓存那一档', async () => {
  reset();
  useAppStore.getState().setMode('source');
  // 会话文件是用户可以手改的，也可能是更**新**的版本写下的（将来加了第四档）。
  wire.session = sessionOf({ mode: 'wysiwyg' });

  await useAppStore.getState().bootstrap();

  // 关键：不能变成 'read'（默认档），也不能把垃圾值原样放进状态 ——
  // 后者会让 `data-mode="wysiwyg"` 贴到界面上、三个面板一个都不渲染。
  assert.equal(useAppStore.getState().preferences.mode, 'source');
});

test('会话里 theme 为 null 就是"跟随系统"，要把 DOM 上的属性摘掉', async () => {
  reset();

  // 先贴上一档，这样"摘掉"才看得见。
  useAppStore.getState().setTheme('dark');
  assert.equal(domRoot.attrs.get('data-mb-theme'), 'dark');

  wire.session = sessionOf({ theme: null, fontScale: 1 });
  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().preferences.theme, 'system');
  assert.equal(domRoot.attrs.has('data-mb-theme'), false);
});

test('bootstrap 优先打开命令行带来的文件', async () => {
  reset();
  wire.argv = '/from-argv.md';
  wire.session = sessionOf({ lastPath: '/last-time.md' });

  await useAppStore.getState().bootstrap();

  // Windows / Linux 上双击 .md 走命令行参数，它必须压过"上次打开的那个"。
  assert.deepEqual(openedPaths(), ['/from-argv.md']);
});

test('没有命令行参数时续上上次打开的文件', async () => {
  reset();
  wire.session = sessionOf({ lastPath: '/last-time.md' });

  await useAppStore.getState().bootstrap();

  assert.deepEqual(openedPaths(), ['/last-time.md']);
});

test('两样都没有时停在空态，而不是报错', async () => {
  reset();

  const transitions: string[] = [];
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (state.status !== previous.status) transitions.push(state.status);
  });
  try {
    await useAppStore.getState().bootstrap();
  } finally {
    unsubscribe();
  }

  assert.deepEqual(transitions, ['starting', 'idle'], '空会话不应触发正文模块加载');
  assert.equal(useAppStore.getState().status, 'idle');
  assert.equal(useAppStore.getState().error, null);
  assert.deepEqual(openedPaths(), []);
});

test('bootstrap 失败时进错误态，并保住原来的错误码', async () => {
  reset();
  wire.failures.session_load = new MarkdownBuddyError({
    code: 'read_failed',
    message: '会话文件读不了',
    path: '/s.json',
    detected: null,
  });

  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().status, 'error');
  assert.equal(useAppStore.getState().error?.code, 'read_failed');
  assert.equal(useAppStore.getState().error?.path, '/s.json');
});

test('bootstrap 里命令行文件打不开时，错误照样进状态', async () => {
  reset();
  wire.argv = '/from-argv.md';
  wire.failures.open_document = new MarkdownBuddyError({
    code: 'locked',
    message: '文件被占用',
    path: '/from-argv.md',
    detected: null,
  });

  await useAppStore.getState().bootstrap();

  // openPath 自己会兜住这个错误（不然 bootstrap 会连状态都停在 loading）。
  assert.equal(useAppStore.getState().status, 'error');
  assert.equal(useAppStore.getState().error?.code, 'locked');
});

// ---------------------------------------------------------------------------
// openPath
// ---------------------------------------------------------------------------

test('打开文档：就绪、解析一次、进度归零、定位到第一个标题、更新最近文件', async () => {
  reset();

  await useAppStore.getState().openPath('/doc/a.md');
  const state = useAppStore.getState();

  assert.equal(state.status, 'ready');
  assert.equal(state.document?.path, '/doc/a.md');
  assert.equal(state.document?.text, '# 标题\n\n正文\n');
  assert.equal(state.error, null);
  // 进度必须归零 —— 否则新文档一打开，进度条还停在上一次的 80%。
  assert.equal(state.progress, 0);
  assert.ok(state.rendered, '应当有渲染树');
  assert.equal(state.rendered.headings.length, 1);
  assert.equal(state.rendered.headings[0]?.text, '标题');
  assert.equal(state.activeHeading, state.rendered.headings[0]?.id);
  assert.deepEqual(rememberedPaths(), ['/doc/a.md'], '打开要顺手更新最近文件');
});

test('再次打开新文档时进度同样归零', async () => {
  reset();

  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setProgress(0.8);
  assert.equal(useAppStore.getState().progress, 0.8);

  await useAppStore.getState().openPath('/doc/b.md');

  assert.equal(useAppStore.getState().progress, 0);
});

test('⚠️ 迟到的打开请求不能覆盖用户随后切换到的标签', async () => {
  reset();

  // 先造出两个已经读过的标签：切换它们只读缓存，不会再发 IPC。
  await useAppStore.getState().openPath('/doc/b.md');
  await useAppStore.getState().openPath('/doc/c.md');
  await useAppStore.getState().activateTab('/doc/b.md');
  assert.equal(useAppStore.getState().document?.path, '/doc/b.md', '前置自检：b 是活动标签');

  // A 的读盘已经完成，但 session_remember 仍在飞。用户这时切到缓存里的 C，
  // 旧请求如果没有导航序号，就会在放行后把 A 整份写回 store。
  hold('session_remember');
  const pending = useAppStore.getState().openPath('/doc/a.md');
  await flushMicrotasks();
  assert.equal(callsOf('session_remember').at(-1)?.args.path, '/doc/a.md', '前提：A 已挂在会话读取上');

  await useAppStore.getState().activateTab('/doc/c.md');
  assert.equal(useAppStore.getState().document?.path, '/doc/c.md', '切换后正文应立即是 C');

  release('session_remember');
  await pending;

  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/doc/c.md', '迟到的 A 不得覆盖当前标签');
  assert.deepEqual(
    state.tabs.map((tab) => tab.path),
    ['/doc/b.md', '/doc/c.md'],
    '被放弃的打开请求不得把 A 偷塞进标签列表',
  );
  assert.equal(state.status, 'ready');
  assert.equal(state.error, null);
});

test('⚠️ 关闭最后一个标签后，迟到的打开请求不能把文档复活', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/b.md');

  hold('session_remember');
  const pending = useAppStore.getState().openPath('/doc/a.md');
  await flushMicrotasks();
  assert.equal(callsOf('session_remember').at(-1)?.args.path, '/doc/a.md', '前提：A 已挂在会话读取上');

  // A 尚未提交，所以 B 仍是活动标签；关闭它应当落进真正的空态。
  useAppStore.getState().closeTab('/doc/b.md');
  const empty = useAppStore.getState();
  assert.equal(empty.document, null);
  assert.deepEqual(empty.tabs, []);
  assert.equal(empty.status, 'idle');

  release('session_remember');
  await pending;

  const state = useAppStore.getState();
  assert.equal(state.document, null, '迟到的 A 不得在用户关闭后复活');
  assert.deepEqual(state.tabs, []);
  assert.equal(state.status, 'idle');
});

test('⚠️ 等待会话读取期间编辑当前标签，切回时必须保留这次编辑', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/b.md');

  hold('session_remember');
  const pending = useAppStore.getState().openPath('/doc/a.md');
  await flushMicrotasks();
  assert.equal(useAppStore.getState().document?.path, '/doc/b.md', '前提：A 尚未提交，B 仍在前台');

  useAppStore.getState().setDocumentText('B 在等待期间的编辑\n');
  release('session_remember');
  await pending;
  assert.equal(useAppStore.getState().document?.path, '/doc/a.md');

  await useAppStore.getState().activateTab('/doc/b.md');
  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/doc/b.md');
  assert.equal(state.document?.text, 'B 在等待期间的编辑\n', 'B 的编辑不能被旧缓存覆盖');
  assert.equal(isDirty(state.document, state.savedText), true);
});

test('相对图片路径在渲染时就换成了 asset 地址，且用的是文档所在目录', async () => {
  reset();
  wire.text = '![封面](img/cover.png)\n';

  await useAppStore.getState().openPath('/doc/a.md');

  const rendered = useAppStore.getState().rendered;
  assert.ok(rendered);
  const images = findAll(rendered.nodes, (node) => node.tag === 'img');
  assert.equal(images.length, 1);
  // 目录必须是**文档的**目录。少传它就会解析成 `asset://localhost/img/...`，
  // WebView 去加载一个不存在的路径，图片静默消失。
  assert.equal(images[0]?.attrs.src, 'asset://localhost/doc/img/cover.png');
});

test('首次打开的文档没有任何标题时不会崩，activeHeading 是 null', async () => {
  reset();
  wire.text = '只有正文，没有标题。\n';

  await useAppStore.getState().openPath('/doc/plain.md');

  assert.equal(useAppStore.getState().status, 'ready');
  assert.equal(useAppStore.getState().activeHeading, null);
});

test('滚动位置只在"上次打开的正是这一份"时恢复', async () => {
  reset();
  wire.session = sessionOf({ lastPath: '/doc/a.md', scrollRatio: 0.42 });

  await useAppStore.getState().openPath('/doc/a.md');
  assert.equal(useAppStore.getState().pendingScrollRestore, 0.42);

  // 换一份文档：上次的位置属于别人，绝不能套用。
  await useAppStore.getState().openPath('/doc/b.md');
  assert.equal(useAppStore.getState().pendingScrollRestore, null);
});

test('待恢复的滚动位置被消费一次后清空', async () => {
  reset();
  wire.session = sessionOf({ lastPath: '/doc/a.md', scrollRatio: 0.42 });
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().consumeScrollRestore();
  assert.equal(useAppStore.getState().pendingScrollRestore, null);

  // 再消费一次不该出错（正文重挂载时可能发生）。
  useAppStore.getState().consumeScrollRestore();
  assert.equal(useAppStore.getState().pendingScrollRestore, null);
});

test('没有记录过滚动位置时不去"恢复"到 0', async () => {
  reset();
  wire.session = sessionOf({ lastPath: '/doc/a.md', scrollRatio: null });

  await useAppStore.getState().openPath('/doc/a.md');

  // 0 和 null 是两回事：null 是"没记录过"，得老老实实停在顶部，
  // 但走的是"没有要恢复的东西"这条路径，而不是"恢复到 0"。
  assert.equal(useAppStore.getState().pendingScrollRestore, null);
});

// ---------------------------------------------------------------------------
// 阅读态点出来的那一格（T9c 第六批）
// ---------------------------------------------------------------------------

test('打开表格后为阅读态提供完整源码区间', async () => {
  reset();
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  wire.text = source;
  await useAppStore.getState().openPath('/doc/table.md');
  assert.deepEqual(useAppStore.getState().rendered?.ranges, [{ from: 0, to: source.length }]);
});

test('点一格会写进 `pendingSelection`，了结一次后清空', () => {
  reset();

  useAppStore.getState().selectCell({ table: { from: 40, to: 80 }, ref: { row: 1, column: 2 } });
  assert.deepEqual(useAppStore.getState().pendingSelection, {
    table: { from: 40, to: 80 },
    ref: { row: 1, column: 2 },
  });

  useAppStore.getState().settleSelection(null);
  assert.equal(useAppStore.getState().pendingSelection, null);

  // 再了结一次不该出错（StrictMode 下 effect 会双跑）。
  useAppStore.getState().settleSelection(null);
  assert.equal(useAppStore.getState().pendingSelection, null);
});

test('正文变更后丢弃旧表格选区，去抖期间点击旧表也无法重新排队', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/table.md');
  const selection = { table: { from: 0, to: 25 }, ref: { row: 1, column: 0 } };
  const store = useAppStore.getState();
  store.selectCell(selection);
  assert.deepEqual(useAppStore.getState().pendingSelection, selection);
  store.setDocumentText('changed text');
  assert.equal(useAppStore.getState().pendingSelection, null);
  store.selectCell(selection);
  assert.equal(useAppStore.getState().pendingSelection, null);
});

test('⚠️ 定位失败要把结论记下来（只有 `no-cell` 查得到文案，但结论照记）', () => {
  reset();
  // 初值必须是 `null` —— 否则**一打开文档**状态栏就挂着一条定位失败，
  // 而用户这一次什么都没点。
  assert.equal(useAppStore.getState().revealMiss, null, '前置：初值没有结论');

  useAppStore.getState().selectCell({ table: { from: 40, to: 80 }, ref: { row: 1, column: 2 } });
  useAppStore.getState().settleSelection('no-cell');

  assert.equal(useAppStore.getState().pendingSelection, null, '待办要清掉（一次性消费）');
  assert.equal(useAppStore.getState().revealMiss, 'no-cell', '结论要留下来给状态栏查表');

  // ⚠️ 另外三种**照样记** —— 状态里存的是**事实**，"要不要显示"由
  // `revealMissCopy` 那张表说了算。这里图省事只记 `no-cell` 的话，
  // 将来有人给 `no-table` 补了文案，会以为"它永远不会出现"。
  useAppStore.getState().settleSelection('no-table');
  assert.equal(useAppStore.getState().revealMiss, 'no-table');

  // 成功（`null`）要把它清掉：留着的话上一次的失败会一直挂在状态栏上。
  useAppStore.getState().settleSelection(null);
  assert.equal(useAppStore.getState().revealMiss, null);
});

test('⚠️ 换文档必须丢掉上一份的待定位坐标（它是源码偏移，两份文档的偏移空间不同）', async () => {
  reset();

  // 顺序有讲究：`settleSelection` 会顺手清掉待办，所以它必须在 `selectCell` **之前**
  // （两条前置要同时成立）。
  useAppStore.getState().settleSelection('no-cell');
  useAppStore.getState().selectCell({ table: { from: 40, to: 80 }, ref: { row: 1, column: 2 } });
  assert.notEqual(useAppStore.getState().pendingSelection, null, '前置：先有一笔待办');
  assert.equal(useAppStore.getState().revealMiss, 'no-cell', '前置：先有一条定位结论');

  await useAppStore.getState().openPath('/doc/b.md');

  // 留着的症状是"打开新文件、切到编辑态，光标落在一段莫名其妙的位置上" ——
  // 旧文档的偏移在新文档里仍然是一个**合法下标**，所以它不报错。
  assert.equal(useAppStore.getState().pendingSelection, null);
  // 定位结论同理：它说的是**上一份**文档的行写得窄不窄。不清的话，症状是
  // "新文件里根本没点过格子，状态栏却写着这一格在源码里没有位置"。
  assert.equal(useAppStore.getState().revealMiss, null);
});

test('⚠️ 批注请求排的是**序号**：同一件事再来一次必须看得见', () => {
  reset();
  assert.equal(useAppStore.getState().annotateRequest, 0, '前置：还没请求过');

  useAppStore.getState().requestAnnotation();
  assert.equal(useAppStore.getState().annotateRequest, 1);

  // ⚠️ 这一条是**这一位为什么不是布尔值**的判据。用户按两次 `Mod+Shift+R`
  //（第一次插进去、删掉、再按一次）在状态里必须留下两个**不同**的值 ——
  // 否则 React 那边什么都不会重跑，第二下就是"按了没反应"。
  useAppStore.getState().requestAnnotation();
  assert.equal(useAppStore.getState().annotateRequest, 2, '第二次请求没被看见');
});

test('⚠️ `requestAnnotation` **不**顺手清结论（清了状态栏会闪一下空）', () => {
  reset();
  useAppStore.getState().settleAnnotation('no-safe-spot');
  assert.equal(useAppStore.getState().annotateMiss, 'no-safe-spot', '前置：先有一条结论');

  useAppStore.getState().requestAnnotation();

  // 清掉的话，从"按下去"到"消费者报回新结论"之间会有一帧状态栏是空的 ——
  // 而那一帧足够 React 渲染一轮。不清则新结论一到就覆盖，一帧都不空。
  assert.equal(useAppStore.getState().annotateMiss, 'no-safe-spot');
  assert.equal(useAppStore.getState().annotateRequest, 1, '序号还是要涨');
});

test('批注结论：六种理由**原样**记下来（存事实，不存文案）', () => {
  reset();
  assert.equal(useAppStore.getState().annotateMiss, null, '前置：初值没有结论');

  const reasons = [
    'read-mode',
    'empty-selection',
    'blank-selection',
    'selection-spans-lines',
    'out-of-range',
    'no-safe-spot',
  ] as const;

  for (const reason of reasons) {
    useAppStore.getState().settleAnnotation(reason);
    assert.equal(useAppStore.getState().annotateMiss, reason, `${reason} 没被记下来`);
  }

  // 成功（`null`）要把它清掉：留着的话上一次的失败会一直挂在状态栏上。
  useAppStore.getState().settleAnnotation(null);
  assert.equal(useAppStore.getState().annotateMiss, null);
});

test('⚠️ 切档必须清掉批注结论（每一条理由只在自己那一档里成立）', () => {
  reset();

  // 编辑态选到围栏里的代码 ⇒ "这一行上放不下批注"。
  useAppStore.getState().setMode('edit');
  useAppStore.getState().settleAnnotation('no-safe-spot');
  assert.equal(useAppStore.getState().annotateMiss, 'no-safe-spot', '前置：先有一条结论');

  useAppStore.getState().setMode('read');

  // 不清的症状：切回阅读态接着读，状态栏一直挂着一句说的是上一档的话。
  // 反过来，`read-mode` 那一条也不能活着跟到编辑态来 —— 两向都由这一句挡着。
  assert.equal(useAppStore.getState().annotateMiss, null);
});

test('⚠️ 换文档必须丢掉上一份的批注结论（它说的是上一份里那一段选区）', async () => {
  reset();
  useAppStore.getState().settleAnnotation('empty-selection');
  assert.equal(useAppStore.getState().annotateMiss, 'empty-selection', '前置：先有一条结论');

  await useAppStore.getState().openPath('/doc/b.md');

  // 不清的症状："新文件里根本没按过批注键，状态栏却写着先选中要批注的文字"。
  assert.equal(useAppStore.getState().annotateMiss, null);
});

test('打开第二份文件失败时保留当前正文和未保存修改', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('# 最新草稿');
  wire.failures.open_document = new MarkdownBuddyError({
    code: 'read_failed', message: 'missing', path: '/doc/b.md', detected: null,
  });
  await useAppStore.getState().openPath('/doc/b.md');
  const state = useAppStore.getState();
  assert.equal(state.status, 'ready');
  assert.equal(state.error?.code, 'read_failed');
  assert.equal(state.document?.path, '/doc/a.md');
  assert.equal(state.rendered?.text, '# 最新草稿');
});

test('首屏预览期间不创建不完整的文档，用户改开其他文稿后取消旧解析', async () => {
  reset();
  const state = useAppStore.getState;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const frames: FrameRequestCallback[] = [];
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true,
    value: (callback: FrameRequestCallback) => frames.push(callback),
  });
  try {
    writeOnDisk('/long.md', '# Intro\n\nHello.\n\n' + 'text '.repeat(110000));
    const pending = state().openPath('/long.md');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(state().readingStart?.length);
    assert.equal(state().document, null);
    assert.equal(state().rendered, null);
    assert.deepEqual(state().dirtyDocuments(), []);
    await state().saveDocument();
    assert.equal(saveCalls().length, 0);
    await state().openPath('/other.md');
    while (frames.length) frames.shift()?.(1);
    await pending;
    assert.equal(state().readingStart, null);
    assert.equal(state().document?.path, '/other.md');
    assert.deepEqual(state().tabs.map(tab => tab.path), ['/other.md']);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'requestAnimationFrame', descriptor);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  }
});

test('批量打开去重并保留原草稿，达到上限后不会用后续文件覆盖已打开的标签', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/draft.md');
  state().setDocumentText('unsaved');
  const files = Array.from({ length: 13 }, (_, n) => `/docs/${n}.md`);
  await state().openPaths(['', '/docs/0.md', '/docs/1.md', ...files]);
  assert.deepEqual(state().tabs.map(tab => tab.path), ['/draft.md', ...files.slice(0, 11)]);
  assert.equal(callsOf('open_document').length, 12);
  assert.equal(state().notice, translate({ key: MESSAGE_KEYS.noticeTooManyTabs, params: { count: '12' } }));
  await state().activateTab('/draft.md');
  assert.equal(state().document?.text, 'unsaved');
});

test('批量打开遇到新的导航请求即停止，不抢走用户刚切回的标签', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/draft.md');
  hold('open_document');
  const batch = state().openPaths(['/a.md', '/b.md']);
  await state().activateTab('/draft.md');
  release('open_document');
  await batch;
  assert.deepEqual(state().tabs.map(tab => tab.path), ['/draft.md']);
  assert.equal(callsOf('open_document').length, 2);
});

test('新建文件：取消不写盘，创建后立即编辑，现有草稿保留在原标签', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('existing draft');
  await useAppStore.getState().createDocument();
  assert.equal(callsOf('create_markdown_file').length, 0);
  wire.dialogSave = '/doc/new.md';
  await useAppStore.getState().createDocument();
  assert.equal(useAppStore.getState().document?.text, '');
  assert.equal(useAppStore.getState().document?.path, wire.dialogSave);
  assert.equal(useAppStore.getState().preferences.mode, 'edit');
  assert.equal(useAppStore.getState().focusEditor, true);
  await useAppStore.getState().activateTab('/doc/a.md');
  assert.equal(useAppStore.getState().document?.text, 'existing draft');
});

test('把示例节选另存为新文稿时立即保存 UTF-8 内容', async () => {
  reset();
  wire.dialogSave = '/doc/observation-excerpt.md';
  const excerpt = '# 晨间手记\n\n一段可编辑的示例。\n';

  await useAppStore.getState().createDocument(excerpt);

  assert.equal(useAppStore.getState().document?.path, '/doc/observation-excerpt.md');
  assert.equal(useAppStore.getState().document?.text, excerpt);
  assert.equal(useAppStore.getState().savedText, excerpt);
  assert.equal(callsOf('create_markdown_file').at(-1)?.args.text, excerpt);
});

test('新文稿首次保存失败时仍保留可继续编辑的示例草稿', async () => {
  reset();
  wire.dialogSave = '/doc/observation-excerpt.md';
  wire.failures.create_markdown_file = new Error('disk full');
  const excerpt = '# 晨间手记\n\n仍应留在编辑器里的文字。\n';

  const { useTrials } = await import('./trials.ts');
  useTrials.getState().update('zh-CN', { value: excerpt, dirty: true });
  await useAppStore.getState().saveTrial('zh-CN');
  assert.equal(useTrials.getState().drafts['zh-CN']?.value, excerpt);
  assert.equal(useTrials.getState().drafts['zh-CN']?.dirty, true);
  assert.equal(wire.disk.has(wire.dialogSave), false);
  assert.equal(useAppStore.getState().error?.message, 'disk full');
  useTrials.getState().update('zh-CN');
  assert.equal(callsOf('create_markdown_file').at(-1)?.args.text, excerpt);
});

// ---------------------------------------------------------------------------
// 逃生通道：另存为 UTF-8
// ---------------------------------------------------------------------------

test('新建前和保存面板返回后都检查标签上限，不留下空文件', async () => {
  reset();
  const state = useAppStore.getState;
  for (let n = 0; n < 11; n += 1) await state().openPath(`/tmp/${n}.md`);
  wire.dialogSave = '/tmp/new.md';
  hold('plugin:dialog|save');
  const creating = state().createDocument();
  await state().openPath('/tmp/last.md');
  release('plugin:dialog|save');
  await creating;
  assert.equal(callsOf('create_markdown_file').length, 0);
  await state().createDocument();
  assert.equal(saveTargetsAsked().length, 1);
  assert.equal(callsOf('create_markdown_file').length, 0);
  assert.equal(state().document?.path, '/tmp/last.md');
  assert.equal(state().notice, translate({ key: MESSAGE_KEYS.noticeTooManyTabs, params: { count: '12' } }));
});

test('另存为 UTF-8 时给出带 -utf8 的默认文件名，且不动原文件', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/报告.md');
  wire.dialogSave = '/tmp/报告-utf8.md';

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(saveTargetsAsked(), ['/tmp/报告-utf8.md']);
  // 原文件一个字节都不能动 —— 这条通道是"另存一份"，不是"强行覆盖"。
  assert.deepEqual(savedAs(), [{ path: '/tmp/报告.md', target: '/tmp/报告-utf8.md' }]);
  // T12d2：提示现在走语言表了，所以判据**不能再按中文子串**
  // —— 改成拿**同一条消息 + 同一个参数**去对账（字面文案由 `locales.test.ts` 钉）。
  assert.equal(
    useAppStore.getState().notice,
    translate({
      key: MESSAGE_KEYS.noticeSavedAsUtf8,
      // ⚠️ 路径取自那份**夹具里的** `SaveReport`（mock 就回它），
      // 不是用例请求的那个目标路径 —— 写死一个字面量的话，
      // 改夹具时这条会变成一句没人看得懂的红。
      params: { path: SAVE_REPORT.path },
    }),
  );
  // 当前文档仍然指向原文件（另存为不改"我在读哪一份"）。
  assert.equal(useAppStore.getState().document?.path, '/tmp/报告.md');
});

test('另存 UTF-8 包含用户当前修改的文本', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/legacy.md');
  useAppStore.getState().setDocumentText('edited draft');
  wire.dialogSave = '/tmp/copy.md';
  await useAppStore.getState().convertToUtf8();
  assert.equal(callsOf('save_as_utf8')[0]?.args.text, 'edited draft');
});

test('默认文件名的 -utf8 插在扩展名之前', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/note.markdown');
  wire.dialogSave = null;

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(saveTargetsAsked(), ['/tmp/note-utf8.markdown']);
});

test('没有扩展名时 -utf8 直接接在末尾', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/README');
  wire.dialogSave = null;

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(saveTargetsAsked(), ['/tmp/README-utf8']);
});

test('用户取消另存为时什么都不做', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  wire.dialogSave = null;

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(savedAs(), []);
  assert.equal(useAppStore.getState().notice, null);
  assert.equal(useAppStore.getState().error, null);
});

test('没有打开的文档时另存为直接返回，连对话框都不弹', async () => {
  reset();

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(saveTargetsAsked(), []);
  assert.deepEqual(savedAs(), []);
});

test('另存为失败时进错误态', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  wire.dialogSave = '/tmp/a-utf8.md';
  wire.failures.save_as_utf8 = new MarkdownBuddyError({
    code: 'write_failed',
    message: '写不进去',
    path: '/tmp/a-utf8.md',
    detected: null,
  });

  await useAppStore.getState().convertToUtf8();

  assert.equal(useAppStore.getState().error?.code, 'write_failed');
  assert.equal(useAppStore.getState().notice, null, '失败了就不该说"已另存为"');
});

test('另存 UTF-8 指向源文件时保留错误并且不报成功', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/报告.md');
  wire.dialogSave = '/tmp/报告.md';
  wire.failures.save_as_utf8 = new MarkdownBuddyError({
    code: 'copy_source_overwrite',
    message: 'copy target resolves to source',
    path: '/tmp/报告.md',
    detected: null,
  });

  await useAppStore.getState().convertToUtf8();

  assert.equal(callsOf('save_as_utf8').length, 1);
  assert.equal(useAppStore.getState().error?.code, 'copy_source_overwrite');
  assert.equal(useAppStore.getState().notice, null);
  assert.equal(useAppStore.getState().document?.path, '/tmp/报告.md');
});

// ---------------------------------------------------------------------------
// 对话框、最近文件、横幅
// ---------------------------------------------------------------------------

test('openViaDialog 只在真的选中时打开', async () => {
  reset();

  await useAppStore.getState().openViaDialog();
  assert.deepEqual(openedPaths(), [], '取消时不该打开任何东西');

  wire.dialogOpen = '/picked.md';
  await useAppStore.getState().openViaDialog();
  assert.deepEqual(openedPaths(), ['/picked.md']);
});

test('对话框返回的不是字符串时按"取消"处理', async () => {
  reset();
  // 插件的类型是联合类型，理论上 `multiple: false` 时不会给数组，但挡一下更省心。
  wire.dialogOpen = ['a.md', 'b.md'] as unknown as string;

  await useAppStore.getState().openViaDialog();

  assert.deepEqual(openedPaths(), []);
});

test('对话框自己抛错时进错误态，而不是把异常漏到 React 里', async () => {
  reset();
  wire.failures['plugin:dialog|open'] = new Error('对话框炸了');

  await useAppStore.getState().openViaDialog();

  // `toError` 会把它包成带 code 的类型化异常。
  assert.equal(useAppStore.getState().error?.code, 'ipc_failed');
  assert.match(useAppStore.getState().error?.message ?? '', /对话框炸了/);
});

test('forgetRecent 用返回的会话替换当前会话', async () => {
  reset();
  const after = sessionOf({}, []);
  wire.session = after;

  await useAppStore.getState().forgetRecent('/gone.md');

  assert.deepEqual(forgottenPaths(), ['/gone.md']);
  assert.equal(useAppStore.getState().session, after);
});

test('forgetRecent 失败时进错误态', async () => {
  reset();
  wire.failures.session_forget = new MarkdownBuddyError({
    code: 'write_failed',
    message: '会话写不进去',
    path: null,
    detected: null,
  });

  await useAppStore.getState().forgetRecent('/gone.md');

  assert.equal(useAppStore.getState().error?.code, 'write_failed');
});

test('错误与提示各自可单独清掉', async () => {
  reset();
  wire.failures.open_document = new Error('boom');
  await useAppStore.getState().openPath('/doc/a.md');
  assert.ok(useAppStore.getState().error);

  useAppStore.getState().dismissError();
  assert.equal(useAppStore.getState().error, null);

  useAppStore.getState().dismissNotice();
  assert.equal(useAppStore.getState().notice, null);
});

test('打开新文档会清掉上一次的错误与提示', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  wire.dialogSave = '/tmp/a-utf8.md';
  await useAppStore.getState().convertToUtf8();
  assert.ok(useAppStore.getState().notice, '先造出一条提示');

  wire.failures.open_document = new Error('boom');
  await useAppStore.getState().openPath('/tmp/b.md');
  assert.ok(useAppStore.getState().error);
  assert.equal(useAppStore.getState().notice, null);

  delete wire.failures.open_document;
  await useAppStore.getState().openPath('/tmp/c.md');
  assert.equal(useAppStore.getState().error, null);
});

test('大纲侧栏默认展开，可切换', () => {
  reset();

  assert.equal(useAppStore.getState().outlineOpen, true);
  useAppStore.getState().toggleOutline();
  assert.equal(useAppStore.getState().outlineOpen, false);
  useAppStore.getState().toggleOutline();
  assert.equal(useAppStore.getState().outlineOpen, true);
});

// ---------------------------------------------------------------------------
// 编辑 → 文档 → 磁盘
// ---------------------------------------------------------------------------
//
// 这一组里的每一条都对应一种**不报错**的错法：正文丢了但界面正常、
// 保存键从此失灵、第二次保存永远失败、用户关窗口时丢掉最后几个字。
// 它们全都只在"两个动作交错"的时候才看得见，所以替身里加了挂起闸门。

const OPENED_TEXT = '# 标题\n\n正文\n';

test('⚠️ 打字立刻进 document.text，但渲染树要等去抖到点', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const before = useAppStore.getState().rendered;

  useAppStore.getState().setDocumentText('# 改过的标题\n\n新正文\n');

  // 正文是文档的真源，**立刻**落 —— 它不能等任何定时器（切档、保存都读它）。
  assert.equal(useAppStore.getState().document?.text, '# 改过的标题\n\n新正文\n');
  // 渲染树还没动：每个字符都全量解析一遍，大文档上会明显卡顿。
  assert.equal(useAppStore.getState().rendered, before, '重解析必须等去抖');

  await flushDebounced();

  const after = useAppStore.getState().rendered;
  assert.notEqual(after, before, '去抖到点之后必须真的重解析');
  // 正文与大纲共用这一次解析 —— 大纲跟着正文走。
  assert.equal(after?.headings[0]?.text, '改过的标题');
});

test('连着打字只排一次重解析（否则等于没去抖）', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  const store = useAppStore.getState();
  store.setDocumentText('# 一\n');
  store.setDocumentText('# 一二\n');
  store.setDocumentText('# 一二三\n');

  // 每次 `setDocumentText` 都排一只新定时器、掐掉旧的 —— 不掐就是"每敲一个字
  // 解析一整篇"，而那正是这个去抖存在的理由。这只数只有 `storeTimers` 看得见。
  assert.equal(storeTimers.size, 1, '前两次排的重解析必须被掐掉');

  await flushDebounced();

  assert.equal(useAppStore.getState().document?.text, '# 一二三\n');
  assert.equal(useAppStore.getState().rendered?.headings[0]?.text, '一二三');
});

test('⚠️ 重解析走增量：沿用的块文字与**全量重算**逐项相同（T14 第七批）', async () => {
  // 这一条钉的是"接线真的接上了"，而不是"函数本身对"（那在 `reparse.test.ts`）。
  // 三件事必须一起断言，少一件就会让这条判据空转：
  //   ① 这一轮**真的**走了 `planned`（不是退回全量）；
  //   ② 至少有一块被沿用（`reused` 非空 —— 否则"两边相等"是白给的）；
  //   ③ 最终那一列与全量重算逐项相同。
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  const before = useAppStore.getState().rendered;
  assert.ok(before !== null);
  assert.equal(before.reuse.kind, 'fresh', '第一次渲染没有上一份 ⇒ 全量');

  // 只改最后一块里的一个字：前面的块字节没变 ⇒ 应当沿用。
  useAppStore.getState().setDocumentText('# 标题\n\n正文改了\n');
  await flushDebounced();

  const after = useAppStore.getState().rendered;
  assert.ok(after !== null);
  assert.equal(after.reuse.kind, 'planned', '有上一份、文本变了 ⇒ 必须走增量');
  assert.ok(after.reuse.reused.length > 0, '至少要有一块被沿用，否则这条判据什么都没测');

  const blocks = splitBlocks(after.nodes, after.ranges);
  assert.deepEqual(
    after.blockTexts,
    blocks.map((block) => blockText(block)),
    '沿用的那一格必须与现算的一模一样（沿用错了 = 复用了别人的文字）',
  );
});

test('⚠️ 打字**不动** byteLen / modifiedMs —— 它们是保存闸门的令牌', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const before = useAppStore.getState().document;
  assert.ok(before);

  useAppStore.getState().setDocumentText('短\n');
  const after = useAppStore.getState().document;
  assert.ok(after);

  assert.equal(after.text, '短\n');
  // 正文短了很多，但**磁盘上那一份**没变。这两个值跟着正文变的话，
  // 保存闸门就永远比不过，而用户看到的是一句"文件被别的程序改过了"。
  assert.equal(after.byteLen, before.byteLen);
  assert.equal(after.modifiedMs, before.modifiedMs);
});

test('重复上报同一份正文不产生新的状态对象', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const before = useAppStore.getState().document;

  useAppStore.getState().setDocumentText(OPENED_TEXT);

  // 不等就是在每次 `onChange` 里都触发一遍全树重渲染。
  assert.equal(useAppStore.getState().document, before);
  assert.equal(storeTimers.size, 0, '相同正文不该排一次重解析');
});

test('⚠️ 刚打开是"已保存"，改了就是"未保存"，存完又回"已保存"', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const state = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState();

  assert.equal(state().savedText, OPENED_TEXT);
  assert.equal(isDirty(state().document, state().savedText), false);

  state().setDocumentText('改过\n');
  assert.equal(isDirty(state().document, state().savedText), true);

  await state().saveDocument();
  assert.equal(isDirty(state().document, state().savedText), false);
  assert.equal(state().savedText, '改过\n');
});

test('⚠️ insertChart 把围栏插到区间之后，走 setDocumentText（标 dirty、不自动保存）', async () => {
  // 接线判据：store 这一环把 `insertChartFence` 的结果交给 `setDocumentText`，
  // 而不是自己另写一份正文 / 直接保存。忘了委托 `setDocumentText` 的话，
  // 正文变了却不标 dirty、也不排重解析 —— 界面上"插了图但保存按钮不亮"。
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const before = useAppStore.getState().document;
  assert.ok(before);
  assert.equal(before.text, OPENED_TEXT);

  const fence = '```echarts\n{"xAxis":{"type":"category","data":[]}}\n```';
  useAppStore.getState().insertChart(fence, { from: 0, to: OPENED_TEXT.length });

  const state = useAppStore.getState();
  const after = state.document;
  assert.ok(after);
  // 表格字节一个不动，围栏插在 `to` 之后（`insertChartFence` 的分隔口径）。
  assert.equal(after.text, `${OPENED_TEXT}\n${fence}\n`);
  assert.equal(isDirty(after, state.savedText), true, '插了图就是未保存');
  assert.equal(state.savedText, OPENED_TEXT, '不自动保存 —— savedText 仍是打开时那份');
  // 走的是 setDocumentText：磁盘令牌不动（与打字同一条，见上一条用例）。
  assert.equal(after.byteLen, before.byteLen);
  assert.equal(after.modifiedMs, before.modifiedMs);
});

test('insertChart 没有打开的文档时静默不动（不抛、不造一份空文档）', () => {
  reset();
  assert.equal(useAppStore.getState().document, null, '前置自检：还没开文档');
  assert.doesNotThrow(() => {
    useAppStore.getState().insertChart('```echarts\n{}\n```', { from: 0, to: 0 });
  });
  assert.equal(useAppStore.getState().document, null);
});

test('insertChart 区间不合法时静默不动（宁可不做也不插错地方）', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const before = useAppStore.getState().document;
  assert.ok(before);

  // 越界区间 ⇒ insertChartFence 交回 null ⇒ store 不该改正文。
  useAppStore.getState().insertChart('```echarts\n{}\n```', { from: 0, to: OPENED_TEXT.length + 999 });

  const after = useAppStore.getState().document;
  assert.ok(after);
  assert.equal(after.text, OPENED_TEXT, '正文一字不动');
  assert.equal(isDirty(after, useAppStore.getState().savedText), false, '没改就不脏');
});

test('保存写的是当前正文，并带上打开时的字节数与修改时间', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  const opened = useAppStore.getState().document;
  assert.ok(opened);

  useAppStore.getState().setDocumentText('# 标题\n\n改过的正文\n');
  await useAppStore.getState().saveDocument();

  const call = saveCalls().at(-1);
  assert.ok(call);
  assert.equal(call.path, '/doc/a.md');
  assert.equal(call.text, '# 标题\n\n改过的正文\n');
  // 期望值来自"打开时磁盘上的那一份"，不是正文长度 —— 写反了闸门就形同虚设。
  assert.equal(call.expectedByteLen, opened.byteLen);
  assert.equal(call.expectedModifiedMs, opened.modifiedMs);
  assert.equal(call.expectedContentHash, opened.contentHash);
  // ⚠️ 放行开关**不许出现**。`allowNonUtf8` / `allowLossy` 一旦传出去，
  // 就等于替用户接受了"永久丢掉原始字节"；它们的默认值必须由 Rust 那边给。
  assert.deepEqual(call.keys, ['expectedByteLen', 'expectedContentHash', 'expectedModifiedMs', 'text']);
});

test('⚠️ 保存成功后 byteLen / modifiedMs 跟着刷新 —— 否则第二次保存必被闸门拦下', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setDocumentText('第一次\n');
  await useAppStore.getState().saveDocument();

  const afterFirst = useAppStore.getState().document;
  assert.ok(afterFirst);
  assert.equal(afterFirst.byteLen, '第一次\n'.length, '磁盘上现在是这一份的长度');
  assert.notEqual(afterFirst.modifiedMs, 1, '修改时间要换成刚写下去那一刻');

  useAppStore.getState().setDocumentText('第二次\n');
  await useAppStore.getState().saveDocument();

  assert.equal(useAppStore.getState().error, null, '第二次保存不该被 file_changed_on_disk 拦下');
  assert.equal(saveCalls().length, 2);
  // 第二次带出去的期望值，就是第一次写下去的那一份。
  // 这条断言是"刷新快照"这件事在**线上协议**上的样子。
  assert.equal(saveCalls()[1]?.expectedByteLen, '第一次\n'.length);
  assert.equal(saveCalls()[1]?.expectedModifiedMs, afterFirst.modifiedMs);
  assert.equal(saveCalls()[1]?.expectedContentHash, afterFirst.contentHash);
});

test('⚠️ 没有改动时按保存不写盘', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  await useAppStore.getState().saveDocument();

  // 写盘会走乐观并发闸门。为一次"什么都没改"的保存去撞它，结果是用户收到
  // 一条"文件被别的程序改过了" —— 而他什么都没做。状态栏上的"已保存"
  // 才是他需要的反馈。
  assert.deepEqual(saveCalls(), []);
  assert.equal(useAppStore.getState().error, null);
});

test('⚠️ 保存期间又打了一个字：保存成功后仍然是"未保存"', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('第一版\n');

  const pending = useAppStore.getState().saveDocument();
  assert.equal(saveCalls().length, 1, '前提：请求已经发出去了');

  // 请求还在飞，用户又打了一个字。
  useAppStore.getState().setDocumentText('第二版\n');
  await pending;

  const state = useAppStore.getState();
  // 磁盘上留下的是第一版 —— "上次写进磁盘的那一份"必须是它。
  assert.equal(state.savedText, '第一版\n');
  assert.equal(state.document?.text, '第二版\n');
  // ⚠️ 关键：这里**必须**还是脏的。用一个布尔量维护 dirty 的话，保存成功那一下
  // 会把它清掉 —— 那最后一个字就被当成"已保存"了，而它从来没进过磁盘。
  // 用户关窗口时丢掉它，且没有任何提示。
  assert.equal(isDirty(state.document, state.savedText), true);
});

test('⚠️ 保存还在飞的时候再按一次：不会发出第二个请求', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('改过\n');

  hold('save_document');
  const first = useAppStore.getState().saveDocument();
  // 按住保存键时 keydown 每秒重复几十次，正是这个形状。
  const second = useAppStore.getState().saveDocument();
  await second;

  // 两次并发的保存带的是**同一个**期望字节数：第一次成功之后，第二次必然撞上
  // `file_changed_on_disk`。用户按住一个键，换来一条"文件被别的程序改过了"。
  assert.equal(saveCalls().length, 1);
  assert.equal(useAppStore.getState().saving, true);

  release('save_document');
  await first;

  assert.equal(useAppStore.getState().saving, false);
  assert.equal(useAppStore.getState().error, null);
});

test('⚠️ 保存期间换了一份文档：报告不许套到新文档上', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('A 的改动\n');

  hold('save_document');
  const pending = useAppStore.getState().saveDocument();
  assert.equal(saveCalls().length, 1, '前提：请求已经发出去了');

  // 用户在这期间点了另一份文件。
  await useAppStore.getState().openPath('/doc/b.md');
  const b = useAppStore.getState().document;
  assert.ok(b);

  release('save_document');
  await pending;

  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/doc/b.md');
  // 报告里的 bytesWritten 是 **A** 的正文长度。套到 B 上，B 的第一次保存就会
  // 被闸门拦下 —— 而且拦得毫无道理（B 一个字节都没动过）。
  assert.equal(state.document?.byteLen, b.byteLen);
  assert.equal(state.document?.modifiedMs, b.modifiedMs);
  // savedText 被 A 的正文覆盖的话，B 一打开就显示"未保存"。
  assert.equal(state.savedText, b.text);
  assert.equal(isDirty(state.document, state.savedText), false);
  await state.activateTab('/doc/a.md');
  const restored = useAppStore.getState();
  assert.equal(restored.savedText, 'A 的改动\n');
  assert.equal(isDirty(restored.document, restored.savedText), false);

});

test('保存期间关闭并重开同一路径：旧保存结果不能冒充新文稿会话', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/doc/reopened.md');
  const originalText = state().document?.text;
  const originalSessionId = state().documentSessionId;
  assert.ok(originalText);
  assert.notEqual(originalSessionId, null);

  state().setDocumentText('旧会话正在写入的版本\n');
  hold('save_document');
  const pending = state().saveDocument();
  assert.equal(saveCalls().length, 1);

  // 撤销回磁盘原文后，这份标签已干净，用户可以关闭它；保存请求仍在飞。
  state().setDocumentText(originalText);
  assert.equal(isDirty(state().document, state().savedText), false);
  state().closeActiveTab();
  assert.equal(state().document, null);

  await state().openPath('/doc/reopened.md');
  const reopenedSessionId = state().documentSessionId;
  assert.notEqual(reopenedSessionId, originalSessionId);
  assert.equal(state().document?.text, originalText);

  // 旧请求现在完成并写入磁盘。新会话应收到外部变更提示，旧报告不能刷新它的
  // byteLen、contentHash 或 savedText，否则用户会拿错版本令牌继续覆盖文件。
  writeOnDisk('/doc/reopened.md', '旧会话正在写入的版本\n');
  release('save_document');
  await pending;

  const after = state();
  assert.equal(after.documentSessionId, reopenedSessionId);
  assert.equal(after.document?.text, originalText);
  assert.equal(after.savedText, originalText);
  assert.equal(after.external?.verdict, 'clean');
  assert.equal(after.saving, false);
  assert.equal(isDirty(after.document, after.savedText), false);
});

test('⚠️ 保存失败：错误进状态，而且正文照旧是脏的', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('改过\n');
  wire.failures.save_document = new MarkdownBuddyError({
    code: 'file_changed_on_disk',
    message: 'changed on disk since it was opened',
    path: '/doc/a.md',
    detected: null,
  });

  await useAppStore.getState().saveDocument();

  const state = useAppStore.getState();
  assert.equal(state.error?.code, 'file_changed_on_disk');
  // 守卫必须放掉 —— 否则一次失败之后保存键**从此失灵**，而界面看不出来。
  assert.equal(state.saving, false);
  // 把失败也当成"存过了"是这里最坏的一种写法：用户会关掉窗口。
  assert.equal(isDirty(state.document, state.savedText), true);
  assert.equal(state.savedText, OPENED_TEXT);
});

// ---------------------------------------------------------------------------
// T10c · 表格交互**不落盘**（本批的验收核心）
// ---------------------------------------------------------------------------
//
// 红线 3：排序 / 筛选 / 列显隐**永远不落盘** —— 文件里永远是那张普通 GFM 表格。
// Rust 侧那两条（`crates/md-fs/tests/roundtrip.rs`）守的是"字节进 → 字节出"：
// 「没编辑就一个字节都不改」与「只改一格就只动那一段」。**这一节守的是另一半**：
// 用户在**阅读态那张表上真的点**之后，正文有没有被谁悄悄改掉 ——
// 而在 JS 里唯一能承载"正文"的地方就是 store，所以判据只能落在这条通路上。
//
// 为什么不能写成"我说这份正文没变"：JS 的字符串是**不可变**的，本地常量
// `const source = …` 无论发生什么都变不了 —— 拿它当判据是一条**恒真**的断言，
// 而恒真的断言比没有断言更坏（它看起来像验过了）。

/**
 * 一份**刻意排得不齐**的表格正文。
 *
 * ⚠️ 参差是载荷性的：任何"保存时顺手把表格排齐"（补空格、对齐管道符）的写法，
 * 作用在一张**排齐**的表上会产出**同样的字节** —— 逐字节门禁照样绿。所以这里
 * 每一行都不补齐、分隔行的冒号位置也不统一（`crates/md-fs` 那份语料同一个理由）。
 */
const RAGGED_TABLE_DOC = [
  '# 参差的表',
  '',
  '| 名 | 量 |备注 |',
  '| :--- | ---: | :--- |',
  '| 苹果 | 10 |脆 |',
  '| 梨 | 100 |甜|',
  '| 桃 | 9 | 软 |',
  '',
].join('\n');

/** 让挂起的微任务跑完（剪贴板那一路要过 `createClipboardWriter` 的一层 `then`）。 */
async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => {
    // 0ms **不**在定时器替身接管的两个时长里，所以它会真的跑（见那边的注）。
    setTimeout(resolve, 0);
  });
}

/**
 * 子树里的全部**元素**，按文档顺序。
 *
 * 走 `childNodes`（而不是 `children`）：后者在真 DOM 上只含元素，在替身上含文本
 * 节点 —— 用它遍历，两边看到的不是同一件事（那条盲区 `md-render` 里记着）。
 */
function elementsIn(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  for (const child of root.childNodes) {
    if (child.kind !== 'element') {
      continue;
    }
    out.push(child, ...elementsIn(child));
  }
  return out;
}

/** 子树里第一个带这个属性的元素（`value` 省略 = 只看"属性在不在"）。找不到当场抛。 */
/** 一个替身节点（含子树）的全部文字。走 `childNodes`，理由同 `elementsIn`。 */
function textOf(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.childNodes.map(textOf).join('');
}

/**
 * 表体每一行的文字（格子之间用 `|` 连），按**此刻的**文档顺序。
 *
 * 判据落在「屏幕上那张表」上，而不是「我点了几个按钮」上：点击、`input`、`change`
 * 三个事件派发出去**没有任何返回值** —— 光看调用没抛错，是看不出表格有没有真变的。
 */
function bodyTexts(table: FakeElement): string[] {
  const tbody = elementsIn(table).find((element) => element.tag === 'tbody');
  if (tbody === undefined) {
    return [];
  }
  return elementsIn(tbody)
    .filter((element) => element.tag === 'tr')
    .map((row) =>
      elementsIn(row)
        .filter((element) => element.tag === 'td' || element.tag === 'th')
        .map(textOf)
        .join('|'),
    );
}

/** 替身元素 → `mount` 要的 `HTMLElement`（形式 cast，与 `md-render` 的测试同款）。 */
function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

function findByAttr(root: FakeElement, attr: string, value?: string): FakeElement {
  const found = elementsIn(root).find((element) =>
    value === undefined ? element.getAttribute(attr) !== null : element.getAttribute(attr) === value,
  );
  assert.ok(found !== undefined, `子树里没有 [${attr}${value === undefined ? '' : `="${value}"`}]`);
  return found;
}

/**
 * 把一段 Markdown 里的**表格**渲染进替身 DOM，并走**应用那条** mounter 链
 * （`makeBlocks` —— 与 `BLOCKS` 逐字相同，只是剪贴板是传进来的那一只）。
 *
 * 用替身 DOM 而不是真 DOM：`table/paint.ts` 是"只碰传进来的元素"的第七条 DOM
 * 边界，它要的每个能力替身都真的实现了。真 DOM 在这台机器上起不来
 * （headless Chrome 会创建自己的进程沙箱，被外层拒绝后 SIGKILL）。
 */
function mountTable(
  markdown: string,
  clipboard: ClipboardWriter | undefined,
): { readonly fake: FakeDom; readonly el: FakeElement } {
  const fake = createFakeDom();
  const block = splitBlocks(renderDocument(markdown).nodes).find(
    (candidate) => candidate.node.kind === 'element' && candidate.node.tag === 'table',
  );
  assert.ok(block !== undefined, '前置：这段 Markdown 里应当有一张表');

  const el = createNode(block.node, fake.document) as unknown as FakeElement;
  assert.equal(el.kind === 'element' ? el.tag : '', 'table', '前置：建出来的就是 <table>');

  makeBlocks(clipboard).mount(block, asElement(el));
  return { fake, el };
}

/** 在 `<table>` 的子树里找/点那些控件 —— 属性名与 `md-render` 导出的常量同源。 */
const menuColumnOf = (el: FakeElement, column: number): FakeElement =>
  findByAttr(el, TABLE_MENU_COLUMN_ATTR, String(column));

test('⚠️【T10c】排序 + 筛选 + 藏列 + 复制走完之后，一个字节都不落盘', async () => {
  reset();
  writeOnDisk('/doc/table.md', RAGGED_TABLE_DOC);
  await useAppStore.getState().openPath('/doc/table.md');

  const opened = useAppStore.getState().document;
  assert.ok(opened, '前置：文档打开了');
  assert.equal(opened.text, RAGGED_TABLE_DOC, '前置：正文就是磁盘上那一份');

  // ── 把这张表真的渲染出来，然后在上面真点 ──
  const copied: string[] = [];
  const clipboard = createClipboardWriter({
    clipboard: {
      writeText: (text: string): Promise<void> => {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
  assert.ok(clipboard !== undefined, '前置：替身宿主给了剪贴板');

  const { fake, el } = mountTable(RAGGED_TABLE_DOC, clipboard);

  // 1) 排序：点「量」那一列两次 ⇒ 无 → 升 → 降。
  const sortButton = findByAttr(el, TABLE_SORT_ATTR, '1');
  fake.click(sortButton);
  fake.click(sortButton);

  // 2) 藏列：把「备注」那一列收起来。
  fake.toggle(findByAttr(menuColumnOf(el, 2), TABLE_VISIBLE_ATTR, '2'), false);

  // 3) 筛选：名里含「梨」。
  fake.input(findByAttr(menuColumnOf(el, 0), TABLE_FILTER_ATTR, '0'), '梨');

  // 4) 复制：点 **TSV** 那一颗 —— 找它走的正是 `data-table-copy-format` 这个坐标。
  //    复制出去的内容与视图无关（这一点 `md-render` 那边另有专门用例），这里要的是
  //    "这颗按钮真的接上了剪贴板、而且给的是它自己那个格式"。
  fake.click(findByAttr(el, TABLE_COPY_FORMAT_ATTR, 'tsv'));
  await flushMicrotasks();

  // ── 前置自检：上面那四下**真的**改动了屏幕上那张表 ──
  //
  // ⚠️ 这一组不能省。少了它，"正文没变"那条断言在"交互根本没生效"时也会过 ——
  // 那样一来这条用例就退化成了一句恒真的话。
  assert.deepEqual(bodyTexts(el), ['梨|100'], '前置：排序 + 藏列 + 筛选都生效了');
  assert.equal(copied.length, 1, '前置：复制真的走到底了（剪贴板收到了一次）');
  // 复制出去的必须是**文件里**那张表（三行三列），不是屏幕上那张筛完藏完的。
  assert.ok(copied[0]?.includes('备注'), '前置：复制的文本里还带着被藏起来的那一列');
  assert.ok(copied[0]?.includes('苹果'), '前置：复制的文本里还带着被筛掉的行');
  assert.ok(copied[0]?.includes('\t'), '前置：点的确实是 TSV 那颗（列之间是制表符）');

  // ── 主判据：正文一个字节都没变，于是**一条写盘命令都不该发** ──
  const after = useAppStore.getState();
  assert.deepEqual(
    Buffer.from(after.document?.text ?? '', 'utf8'),
    Buffer.from(RAGGED_TABLE_DOC, 'utf8'),
    '正文不许被视图交互碰到（逐字节比，不是逐字符）',
  );
  assert.equal(isDirty(after.document, after.savedText), false, '不脏');

  await useAppStore.getState().saveDocument();
  // 这是"不落盘"在**线上协议**上的样子：连请求都不发。写盘会走乐观并发闸门，
  // 而"没改过还按保存"去撞它，用户会收到一条"文件被别的程序改过了"。
  assert.deepEqual(saveCalls(), [], '不脏 ⇒ 一条 save_document 都不该发出去');
});

test('⚠️【T10c·反】只改一格之后：字节**必须**变，而且只有那一段变', async () => {
  // 与上一条**正反并排**。只写"不落盘"那一半的话，一个"永远不保存"的实现
  // 也能让它全绿 —— 而那个实现会让用户丢掉全部改动。
  reset();
  writeOnDisk('/doc/table.md', RAGGED_TABLE_DOC);
  await useAppStore.getState().openPath('/doc/table.md');

  // 用户在编辑态把「软」改成了「面」（一个字符的编辑，两个都是 3 字节的汉字）。
  const edited = RAGGED_TABLE_DOC.replace('| 桃 | 9 | 软 |', '| 桃 | 9 | 面 |');
  assert.notEqual(edited, RAGGED_TABLE_DOC, '前置：这次替换真的命中了一处');

  useAppStore.getState().setDocumentText(edited);
  await useAppStore.getState().saveDocument();

  const call = saveCalls().at(-1);
  assert.ok(call !== undefined, '正文变了 ⇒ 必须发出去');

  const before = Buffer.from(RAGGED_TABLE_DOC, 'utf8');
  const after = Buffer.from(call.text, 'utf8');
  assert.notDeepEqual(after, before, '改过就必须变 —— 一个字节都不差的实现会把改动丢掉');

  // 差异跨度：公共前缀 + 公共后缀之外的那一段。
  const span = changedSpan(before, after);
  const head = Buffer.from(RAGGED_TABLE_DOC.slice(0, RAGGED_TABLE_DOC.indexOf('软')), 'utf8');
  assert.equal(span.start, head.length, '差异正好从「软」那个字开始');
  assert.equal(span.removed, 3, '被换掉的只有那一个字（UTF-8 里 3 字节）');
  assert.equal(span.added, 3, '换上去的也只有那一个字');
  // 顺带钉住"其余字节一处不少"：长度没变，且整份正文只差这一个字。
  assert.equal(after.length, before.length);
});

/**
 * 两份字节的**差异跨度**：公共前缀长度、被去掉的字节数、被加上去的字节数。
 *
 * 判据必须落在字节上而不是字符上：这一批的验收是"逐字节相同"，而 UTF-8 里
 * 一个汉字 3 字节、一个换行 1 字节 —— 按字符算跨度会把两类改动看成一样的。
 */
function changedSpan(
  before: Uint8Array,
  after: Uint8Array,
): { readonly start: number; readonly removed: number; readonly added: number } {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1;
    endAfter -= 1;
  }
  return { start, removed: endBefore - start, added: endAfter - start };
}

test('⚠️ 切回阅读态之前把还没到点的重解析补上', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setDocumentText('# 新标题\n\n正文\n');
  assert.equal(useAppStore.getState().rendered?.headings[0]?.text, '标题', '前提：还没到点');

  // ⚠️ **不**调 flushDebounced()：这条用例要证明的正是"切档顺手补了这一次"。
  useAppStore.getState().setMode('read');

  // 不补的话，正文面板先挂上**上一版**的渲染树、250ms 后才换成新的 ——
  // 用户看到自己刚打的字消失了一下又出现。
  assert.equal(useAppStore.getState().rendered?.headings[0]?.text, '新标题');
  assert.equal(storeTimers.size, 0, '补算之后那只定时器要清掉，不能等它再跑一遍');
});

test('⚠️ 换文档会掐掉上一份没到点的重解析', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setDocumentText('A 改过\n');
  assert.equal(storeTimers.size, 1, '前提：有一只没到点的重解析');

  await useAppStore.getState().openPath('/doc/b.md');

  // 不掐掉的话它会在 250ms 后跑一遍 —— 而 `runRender` 读的是 `get().document`，
  // 也就是**新**文档：一次与用户操作无关的全量解析（大文档上几百毫秒）。
  assert.equal(storeTimers.size, 0);
  assert.equal(useAppStore.getState().document?.path, '/doc/b.md');
  assert.equal(useAppStore.getState().savedText, useAppStore.getState().document?.text);
});

// ---------------------------------------------------------------------------
// 文档内查找（T9d 第二批）
// ---------------------------------------------------------------------------
//
// 这一组里有三条守的都是"留着一个属于**别处**的坐标"：跳转目标是**块号**，
// 而块号只在同一份文档里有意义。换文档、关栏、越界三处都要清/夹 ——
// 漏一处的症状都是"屏幕自己跳了一下，而我什么都没点"，而且都不报错。

test('⚠️ `blockTexts` 与 `nodes` 同源：一格一块，且等于那一块摊平后的文字', async () => {
  reset();
  wire.text = '# 标题\n\n第一段。\n\n第二段。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  const rendered = useAppStore.getState().rendered;
  assert.ok(rendered !== null);

  // 块号是查找与虚拟化**共用的坐标**（那边 `mountVirtualDocument` 也调
  // `splitBlocks(nodes)`）。两处不同源的话，"命中第 3 块"会指到另一块上 ——
  // 而那不报错，只是跳到一个看起来随机的位置。
  assert.equal(rendered.blockTexts.length, splitBlocks(rendered.nodes).length);
  assert.deepEqual(
    [...rendered.blockTexts],
    splitBlocks(rendered.nodes).map((block) => flattenText([block.node])),
  );

  // 前置自检：这一篇得真有内容，否则上面两条是空对空。
  assert.deepEqual(rendered.blockTexts, ['标题', '第一段。', '第二段。']);
});

test('⚠️ 命中结果**不进状态**：正文改过之后现算出来的就是新的', async () => {
  reset();
  wire.text = '甲。\n\n乙。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  const texts = (): readonly string[] | null => useAppStore.getState().rendered?.blockTexts ?? null;
  assert.deepEqual(findResultsOf('乙', texts()).hits, [{ block: 1, start: 0, end: 1 }]);

  // 编辑态改一个字，等重解析到点。
  useAppStore.getState().setDocumentText('甲。\n\n丙。\n');
  await flushDebounced();

  // 存成状态的话，这里就必须在"改查询词"与"重解析"两处都记得重算一次 ——
  // 漏掉任何一处都会留下一份**陈旧的命中表**，而症状是"列表里的位置按上一版
  // 正文算的"，不报错。
  assert.deepEqual(findResultsOf('乙', texts()).hits, [], '旧文字还能找到 ⇒ 命中表是陈旧的');
  assert.deepEqual(findResultsOf('丙', texts()).hits, [{ block: 1, start: 0, end: 1 }]);
});

test('没打开文档时查找交回零处（`rendered` 是 null）', () => {
  reset();
  assert.equal(useAppStore.getState().rendered, null, '前置：没有文档');
  assert.deepEqual(findResultsOf('甲', null), { hits: [], truncated: false });
});

test('查找：`openFind` 只开栏（查询词与当前处都留着），每次按都请一次焦点', () => {
  reset();

  assert.equal(useAppStore.getState().findOpen, false);
  assert.equal(useAppStore.getState().findFocusRequest, 0, '前置：初始没有焦点请求');

  useAppStore.getState().openFind();
  assert.equal(useAppStore.getState().findOpen, true);
  assert.equal(useAppStore.getState().findFocusRequest, 1);

  // ⚠️ 栏已经开着时再按一次 `Mod+F`：`findOpen` 不会变化，唯一能看见的信号就是
  // 这个序号 —— 没有它，那一下就是"按了没反应"，而用户按第二下就是想打字。
  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().openFind();
  assert.equal(useAppStore.getState().findQuery, '甲', '再按一次不该清掉已经输入的词');
  assert.equal(useAppStore.getState().findFocusRequest, 2);
});

test('⚠️ 改查询词：每次都回到**第一处**，并把跳转目标排上', async () => {
  reset();
  wire.text = '甲甲。\n\n甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  useAppStore.getState().setFindQuery('甲');
  assert.equal(useAppStore.getState().findIndex, 0);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 0, start: 0, end: 1 });

  // 先走到第二处，再改查询词 —— 命中表从 3 处变成 1 处，当前处必须回到第一处。
  useAppStore.getState().stepFind(1);
  assert.equal(useAppStore.getState().findIndex, 1, '前置：先走到第二处');

  useAppStore.getState().setFindQuery('甲甲');
  assert.equal(useAppStore.getState().findIndex, 0);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 0, start: 0, end: 2 });
});

test('查找：`stepFind` 环绕，且跳转目标跟着当前处走', async () => {
  reset();
  wire.text = '甲。\n\n甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');

  useAppStore.getState().stepFind(1);
  assert.equal(useAppStore.getState().findIndex, 1);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 1, start: 0, end: 1 });

  // 环绕：最后一处再往下回到第一处（"到底了没反应"会让用户以为键盘坏了）。
  useAppStore.getState().stepFind(1);
  assert.equal(useAppStore.getState().findIndex, 0);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 0, start: 0, end: 1 });

  // 往回同理。
  useAppStore.getState().stepFind(-1);
  assert.equal(useAppStore.getState().findIndex, 1);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 1, start: 0, end: 1 });
});

test('⚠️ `selectFind` 夹取越界下标（列表可能是上一份更长的结果表留下的）', async () => {
  reset();
  wire.text = '甲。\n\n甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');

  useAppStore.getState().selectFind(1);
  assert.equal(useAppStore.getState().findIndex, 1);

  // 越界：夹到最后一格 —— 不许留下一个 `hits[5]` 是 undefined 的位置。
  useAppStore.getState().selectFind(5);
  assert.equal(useAppStore.getState().findIndex, 1);
  assert.deepEqual(useAppStore.getState().pendingFindTarget, { block: 1, start: 0, end: 1 });

  // 一处都没有时夹到 0，而且**没有**跳转目标 —— 否则正文会去跳第 0 块，
  // 而那是一次没有任何理由的滚动。
  useAppStore.getState().setFindQuery('zz');
  useAppStore.getState().selectFind(3);
  assert.equal(useAppStore.getState().findIndex, 0);
  assert.equal(useAppStore.getState().pendingFindTarget, null);
});

test('⚠️ 跳转目标**一次性消费**，`closeFind` 顺手清掉它', async () => {
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().pendingFindTarget, null, '前置：先有一笔待跳');

  useAppStore.getState().consumeFindTarget();
  assert.equal(useAppStore.getState().pendingFindTarget, null);
  // 再消费一次不该出错（StrictMode 下 effect 会双跑）。
  useAppStore.getState().consumeFindTarget();
  assert.equal(useAppStore.getState().pendingFindTarget, null);

  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().pendingFindTarget, null, '前置：又排上一笔');
  useAppStore.getState().closeFind();
  assert.equal(useAppStore.getState().findOpen, false);
  assert.equal(useAppStore.getState().pendingFindTarget, null, '关栏时那一笔不该留着');
});

test('⚠️ 换文档必须丢掉上一份的跳转目标（它是块号，两份文档的块号空间不同）', async () => {
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().pendingFindTarget, null, '前置：先有一笔待跳');

  await useAppStore.getState().openPath('/doc/b.md');

  // 留着的症状是"打开新文件之后屏幕自己跳了一下" —— 旧文档的块号在新文档里
  // 仍然是一个**合法下标**，所以它跳得成、只是跳到一个没人要的位置。
  assert.equal(useAppStore.getState().pendingFindTarget, null);
  assert.equal(useAppStore.getState().findQuery, '');
  await useAppStore.getState().activateTab('/doc/a.md');
  assert.equal(useAppStore.getState().findQuery, '甲');
  assert.equal(useAppStore.getState().pendingFindTarget, null);
});

// ---------------------------------------------------------------------------
// 当前这一处命中（`findSpot`，T9d 第三批）
// ---------------------------------------------------------------------------
//
// 它与 `pendingFindTarget` 装的是**同一个形状**，所以最容易被合并成一个字段 ——
// 而那两个字段的**寿命不同**：待办是一次性的（正文组件消费完就清），当前这一处
// 是持久的（正文每帧都要问"现在该亮着哪一处"，因为虚拟化会把块反复摘掉再挂回来）。
//
// | 口径 | 破了之后长什么样 |
// |---|---|
// | 消费待办时**不碰** `findSpot` | 正文那边永远画不出高亮（消费发生在它刚画完的那一帧） |
// | 查询改了 / 查不到时跟着换 | 计数写着"没有找到"，而正文里还亮着一处 |
// | `closeFind` 清掉它 | 屏幕上永远亮着一处，而且**没有任何路**能去掉 |
// | `openFind` 把它算回来 | 重新打开栏看到"第 1 / 共 5 处"，正文里一处都没亮 |
// | 换文档必清 | 新文档的第 N 块上亮着一段**属于上一份文档**的文字区间 |
// | 切标签 / 关掉最后一个标签也要清 | 同上 —— 而且这是**三条不同的路**（`openPath` /
//   `activateTab` / 关到空），清写在一处只覆盖一条 |

test('初始没有当前命中（还没查过任何东西）', () => {
  reset();

  assert.equal(useAppStore.getState().findSpot, null);
});

test('改查询词 / 走下一处 / 点列表：三个动作都设 `findSpot`，与跳转目标同一处', async () => {
  reset();
  wire.text = '甲。\n\n甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  useAppStore.getState().setFindQuery('甲');
  assert.deepEqual(useAppStore.getState().findSpot, { block: 0, start: 0, end: 1 });

  useAppStore.getState().stepFind(1);
  assert.deepEqual(useAppStore.getState().findSpot, { block: 1, start: 0, end: 1 });
  assert.deepEqual(
    useAppStore.getState().findSpot,
    useAppStore.getState().pendingFindTarget,
    '两者说的是同一处命中 —— 不许各算一份',
  );

  useAppStore.getState().selectFind(0);
  assert.deepEqual(useAppStore.getState().findSpot, { block: 0, start: 0, end: 1 });

  // 改查询词回到第一处。
  useAppStore.getState().setFindQuery('甲');
  assert.deepEqual(useAppStore.getState().findSpot, { block: 0, start: 0, end: 1 });
});

test('⚠️ `consumeFindTarget` **只清待办**，不碰 `findSpot`（这条最要紧）', async () => {
  // 消费发生在正文组件**刚画完那一帧**。顺手把 `findSpot` 也清掉的话，
  // 高亮会在画出来之后立刻被擦掉 —— 而那是"按了查找、跳到位置了、但那一处不亮"。
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');

  assert.notEqual(useAppStore.getState().pendingFindTarget, null, '前置：先有一笔待跳');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：先有一处当前命中');

  useAppStore.getState().consumeFindTarget();

  assert.equal(useAppStore.getState().pendingFindTarget, null, '待办消费掉了');
  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 0, start: 0, end: 1 },
    '当前这一处**还在** —— 正文每帧都还要拿它去画',
  );
});

test('⚠️ 一处都没找到时 `findSpot` 是 `null`（不许留着上一处的亮）', async () => {
  // 计数写着"没有找到"而正文里还亮着一处 —— 那是两句话。
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：先亮着一处');

  useAppStore.getState().setFindQuery('zz');
  assert.equal(useAppStore.getState().findSpot, null);
  assert.equal(useAppStore.getState().pendingFindTarget, null, '两笔都该是空的');
});

test('⚠️ `closeFind` 清掉它 —— 留着就永远亮着，而且没有路能去掉', async () => {
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');

  useAppStore.getState().closeFind();

  // 清除它的唯一入口就是"换一处命中"，而栏关掉之后用户点不到那个入口。
  assert.equal(useAppStore.getState().findSpot, null);
  assert.equal(useAppStore.getState().findQuery, '甲', '查询词留着（栏一开就能看到）');
});

test('⚠️ `openFind` 按当前查询把 `findSpot` **算回来**（关掉再开，高亮还在）', async () => {
  reset();
  wire.text = '甲。\n\n甲。\n';
  await useAppStore.getState().openPath('/doc/find.md');

  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().stepFind(1);
  assert.deepEqual(useAppStore.getState().findSpot, { block: 1, start: 0, end: 1 }, '前置：第二处');

  useAppStore.getState().closeFind();
  assert.equal(useAppStore.getState().findSpot, null, '前置：关栏清掉了');

  useAppStore.getState().openFind();
  assert.equal(useAppStore.getState().findOpen, true);
  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 1, start: 0, end: 1 },
    '重开栏要按 `findIndex` 把当前这一处算回来 —— 与"查询词与当前处都留着"是同一句话',
  );
  // 重开**不是**一次跳转：那会让视口自己动一下。
  assert.equal(useAppStore.getState().pendingFindTarget, null, '重开栏不许排跳转');
});

test('⚠️ 换文档必须丢掉当前命中（它是块号，两份文档的块号空间不同）', async () => {
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：先有一处当前命中');

  await useAppStore.getState().openPath('/doc/b.md');

  // 留着的症状比"跳一下"更难看：正文那边会拿这个块号去取节点，于是新文档的
  // 第 N 块上会亮起一段**属于上一份文档**的文字区间。
  assert.equal(useAppStore.getState().findSpot, null);
});

test('⚠️ 切标签回来同样必须丢掉当前命中（`activateTab` 与 `openPath` 不是同一条路）', async () => {
  // ⚠️ 这一条**不是**上面那条的重复，也不是形式主义：清 `findSpot` 的地方写在
  // **三条不同的路**上（换文档 `openPath` / 切标签 `activateTab` / 关到空），
  // 而"漏掉其中一条"的症状与"漏掉全部"一模一样 —— 正文里亮着一段不属于这一份的
  // 文字，**没有任何报错**。
  //
  // ⚠️ 载荷是"切走**之后**在 B 里又查了一次"：不在 B 里查的话，`findSpot` 早在
  // `openPath` 那一步就已经是 `null` 了 —— 于是这条用例**不管 `activateTab` 清不清
  // 都会绿**（工作约定 22：载荷要靠跑出来，不能手推）。
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setFindQuery('甲');

  wire.text = '乙。\n';
  await useAppStore.getState().openPath('/doc/b.md');
  useAppStore.getState().setFindQuery('乙');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：B 里现在有一处当前命中');

  await useAppStore.getState().activateTab('/doc/a.md');

  assert.equal(useAppStore.getState().document?.path, '/doc/a.md', '前置：确实切回 A 了');
  assert.equal(
    useAppStore.getState().findSpot,
    null,
    'A 的块号空间与 B 不同 —— 上一份文档的块号不许留着',
  );
});

test('⚠️ 关掉最后一个标签时也要清（退回空状态之后不该还留着一处高亮）', async () => {
  reset();
  wire.text = '甲。\n';
  await useAppStore.getState().openPath('/doc/a.md');
  useAppStore.getState().setFindQuery('甲');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：先有一处当前命中');

  useAppStore.getState().closeTab('/doc/a.md');

  assert.equal(useAppStore.getState().document, null, '前置：一个标签都不剩了');
  assert.equal(useAppStore.getState().findSpot, null);
});

// ---------------------------------------------------------------------------
// 多标签（T9d 第三批）
// ---------------------------------------------------------------------------
//
// 这一组守的是"切走再切回来"这条通路上的四件事，每一件写错的症状都很具体：
//
// | 口径 | 破了之后长什么样 |
// |---|---|
// | 切走时把正文存进缓存 | 切回来，**未保存的字没了** —— 静默丢数据 |
// | 切回来不重新读盘 | 大文档上切一次标签卡几百毫秒（而且丢未保存内容） |
// | 关**后台**标签时正文不动 | 用户收一个后台标签，正在读的文档被换掉 |
// | 有未保存改动时拒绝关闭 | 关掉一个标签，一整段没存过的字消失了 |
//
// 观察口一律是**线上协议**（`openedPaths()` 数读了几次盘、`tabsSaved()` 看落盘
// 的列表），而不是 store 内部那几个字段 —— 后者改个名字就全绿了。

test('打开两个文件 = 两个标签，顺序就是打开顺序', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');

  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/b.md'],
  );
  assert.deepEqual(tabsSaved().at(-1), {
    tabs: ['/notes/a.md', '/notes/b.md'],
    active: '/notes/b.md',
  });
});

test('⚠️ 打开同一个文件两次 → 只有一个标签，而且第二次**不重新读盘**', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openPath('/notes/a.md');

  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/b.md'],
    '不新开一项，只是切回去',
  );
  assert.equal(useAppStore.getState().document?.path, '/notes/a.md');
  assert.deepEqual(openedPaths(), ['/notes/a.md', '/notes/b.md'], 'A 只被读过一次');
});

test('`Mod+O`（在当前标签打开）**替换**当前标签，位置不变', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openInCurrentTab('/notes/c.md');

  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/c.md'],
    'B 那一格换成 C —— 不是"关掉 B、在末尾开 C"',
  );
  assert.equal(useAppStore.getState().document?.path, '/notes/c.md');
});

test('⚠️ 当前文档有未保存改动时 `Mod+O` **拦住**，连盘都不读', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  useAppStore.getState().setDocumentText('# 改过的 A\n');

  await useAppStore.getState().openInCurrentTab('/notes/b.md');

  assert.equal(useAppStore.getState().document?.path, '/notes/a.md', '还是 A');
  assert.equal(openedPaths().includes('/notes/b.md'), false, 'B 根本没被打开');
  assert.equal(
    useAppStore.getState().notice,
    translate({ key: MESSAGE_KEYS.noticeUnsavedOpen, params: { name: 'a.md' } }),
  );
});

test('`Mod+O` 选了一个**已经打开**的文件 → 切过去，不再开一份', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openInCurrentTab('/notes/a.md');

  // 两个标签指向同一个文件的话，同一个文件会有两份正文，而保存时谁覆盖谁
  // 取决于用户最后点的是哪一个。
  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/b.md'],
  );
  assert.equal(useAppStore.getState().document?.path, '/notes/a.md');
});

test('⚠️ 切走再切回来，**未保存的改动还在**，而且不重新读盘', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  useAppStore.getState().setDocumentText('# 改过的 A\n');
  await useAppStore.getState().openPath('/notes/b.md');

  await useAppStore.getState().activateTab('/notes/a.md');

  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/notes/a.md');
  assert.equal(state.document?.text, '# 改过的 A\n', '字还在');
  assert.equal(isDirty(state.document, state.savedText), true, '而且照旧是脏的');
  assert.deepEqual(openedPaths(), ['/notes/a.md', '/notes/b.md'], '切回来不重新读盘');
});

test('⚠️ 切走时把"这个标签脏了"记进列表 —— 标签栏上那个点靠它', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  useAppStore.getState().setDocumentText('# 改过的\n');
  await useAppStore.getState().openPath('/notes/b.md');

  // 非活动标签的正文不在 store 里（只有一份 `document`，属于活动标签），
  // 所以"它脏不脏"**只能**在离开那一刻记下来。
  const tabs = useAppStore.getState().tabs;
  assert.equal(tabs.find((tab) => tab.path === '/notes/a.md')?.dirty, true);
  assert.equal(tabs.find((tab) => tab.path === '/notes/b.md')?.dirty, false);
});

test('⚠️ 关掉**后台**标签时正文一动不动', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openPath('/notes/c.md');

  useAppStore.getState().closeTab('/notes/a.md');

  assert.equal(useAppStore.getState().document?.path, '/notes/c.md', '正文还是 C');
  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/b.md', '/notes/c.md'],
  );
  assert.equal(tabsSaved().at(-1)?.active, '/notes/c.md', '活动标签没变');
});

test('关掉**活动**标签 → 切到右边那个', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openPath('/notes/c.md');

  useAppStore.getState().closeTab('/notes/b.md');

  assert.equal(useAppStore.getState().document?.path, '/notes/c.md');
  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/c.md'],
  );
});

test('关掉最后一个标签 → 退回空状态，并落一个空列表', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  useAppStore.getState().closeActiveTab();

  const state = useAppStore.getState();
  assert.deepEqual(state.tabs, []);
  assert.equal(state.document, null);
  assert.equal(state.rendered, null);
  assert.equal(state.status, 'idle', '正文面板据此显示空状态');
  assert.deepEqual(tabsSaved().at(-1), { tabs: [], active: null });
});

test('关闭修改过的标签时可以继续编辑、放弃修改或保存后关闭', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/notes/a.md');
  state().setDocumentText('draft A');
  state().closeActiveTab();
  assert.equal(state().closeRequest?.path, '/notes/a.md');
  await state().resolveClose('keep');
  assert.equal(state().document?.text, 'draft A');
  await state().openPath('/notes/b.md');
  state().closeTab('/notes/a.md');
  await state().resolveClose('discard');
  assert.deepEqual(state().tabs.map((tab) => tab.path), ['/notes/b.md']);
  assert.equal(saveCalls().length, 0);
  state().setDocumentText('draft B');
  state().closeActiveTab();
  wire.failures.save_document = new Error('disk full');
  await state().resolveClose('save');
  assert.equal(state().document?.text, 'draft B');
  assert.ok(state().closeRequest, '保存失败后确认仍留在屏幕上，用户可以重试或放弃');
  delete wire.failures.save_document;
  state().closeActiveTab();
  await state().resolveClose('save');
  assert.equal(saveCalls().at(-1)?.text, 'draft B');
  assert.equal(state().document, null);
});

test('关闭后台标签并另存副本只写该标签的文本，保留当前文稿和原文件', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/a/same.md');
  state().setDocumentText('background draft');
  await state().openPath('/b/same.md');
  state().setDocumentText('foreground draft');
  state().closeTab('/a/same.md');
  wire.dialogSave = '/a/copy.md';
  await state().resolveClose('copy');
  assert.deepEqual(savedAs(), [{ path: '/a/same.md', target: '/a/copy.md' }]);
  assert.equal(callsOf('save_as_utf8')[0]?.args.text, 'background draft');
  assert.equal(saveCalls().length, 0);
  assert.equal(state().closeRequest, null);
  assert.equal(state().document?.path, '/b/same.md');
  assert.equal(state().document?.text, 'foreground draft');
  assert.deepEqual(state().tabs.map(tab => tab.path), ['/b/same.md']);
});

test('另存并关闭遇到取消、写入失败或新增编辑时保留标签和最新草稿', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/a/note.md');
  state().setDocumentText('draft');
  state().closeActiveTab();
  await state().resolveClose('copy');
  assert.ok(state().closeRequest);
  assert.equal(savedAs().length, 0);
  wire.dialogSave = '/a/copy.md';
  wire.failures.save_as_utf8 = new Error('no space');
  await state().resolveClose('copy');
  assert.ok(state().closeRequest);
  assert.equal(state().document?.text, 'draft');
  delete wire.failures.save_as_utf8;
  hold('save_as_utf8');
  const copy = state().resolveClose('copy');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(callsOf('save_as_utf8').length, 2);
  state().setDocumentText('newer edit');
  release('save_as_utf8');
  await copy;
  assert.equal(state().closeRequest?.path, '/a/note.md');
  assert.equal(state().document?.text, 'newer edit');
  assert.equal(state().dirtyDocuments().length, 1);
  await state().resolveClose('keep');
});

test('保存完成前撤销关闭并再次请求，旧操作不会关掉新请求的标签', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/a/note.md');
  state().setDocumentText('draft');
  state().closeActiveTab();
  hold('save_document');
  const saving = state().resolveClose('save');
  await Promise.resolve();
  assert.equal(saveCalls().length, 1);
  await state().resolveClose('keep');
  state().closeActiveTab();
  release('save_document');
  await saving;
  assert.equal(state().document?.text, 'draft');
  assert.equal(state().closeRequest?.path, '/a/note.md');
  await state().resolveClose('keep');
});

test('应用退出清单同时包含活动与后台标签的未保存文档', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/notes/a.md');
  state().setDocumentText('draft A');
  await state().openPath('/notes/b.md');
  state().setDocumentText('draft B');

  assert.deepEqual(state().dirtyDocuments().map((snapshot) => [snapshot.path, snapshot.text]), [
    ['/notes/a.md', 'draft A'],
    ['/notes/b.md', 'draft B'],
  ]);

  await state().saveDocument();
  assert.deepEqual(state().dirtyDocuments().map((snapshot) => snapshot.path), ['/notes/a.md']);
});

test('`Mod+2` 跳到第 2 个标签（N 是**人按的那个数**）', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');
  await useAppStore.getState().openPath('/notes/c.md');

  await useAppStore.getState().activateTabNumber(2);

  assert.equal(useAppStore.getState().document?.path, '/notes/b.md');
});

test('`Mod+5` 而只有 2 个标签 → 什么都不做（不夹到最后一个）', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  await useAppStore.getState().openPath('/notes/b.md');

  await useAppStore.getState().activateTabNumber(5);

  assert.equal(useAppStore.getState().document?.path, '/notes/b.md', '还在原来那个');
});

test('⚠️ 启动时恢复标签列表，但**只读活动的那一个**', async () => {
  reset();

  wire.session = sessionOf({ tabs: ['/notes/a.md', '/notes/b.md'], lastPath: '/notes/b.md' });
  await useAppStore.getState().bootstrap();

  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md', '/notes/b.md'],
  );
  assert.equal(useAppStore.getState().document?.path, '/notes/b.md');
  // 12 个标签就是 12 次读 + 12 次解析，而用户这一刻只看得到其中一个。
  assert.deepEqual(openedPaths(), ['/notes/b.md']);
});

test('⚠️ `lastPath` 不在标签列表里时激活**第一个**', async () => {
  reset();

  wire.session = sessionOf({ tabs: ['/notes/a.md', '/notes/b.md'], lastPath: '/notes/orphan.md' });
  await useAppStore.getState().bootstrap();

  // 不判的话，启动后是"标签栏亮着 A、正文显示着 B"。
  assert.equal(useAppStore.getState().document?.path, '/notes/a.md');
  assert.deepEqual(openedPaths(), ['/notes/a.md']);
});

test('旧会话（没有 `tabs` 这一项）照旧打开 `lastPath` 那一个', async () => {
  reset();

  wire.session = sessionOf({ lastPath: '/notes/a.md' });
  await useAppStore.getState().bootstrap();

  assert.deepEqual(
    useAppStore.getState().tabs.map((tab) => tab.path),
    ['/notes/a.md'],
    '从"没有标签"长出一个标签',
  );
  assert.equal(useAppStore.getState().document?.path, '/notes/a.md');
});

test('⚠️ 关掉一个标签会**丢掉它的缓存** —— 重新打开必须重新读盘', async () => {
  reset();

  await useAppStore.getState().openPath('/notes/a.md');
  useAppStore.getState().closeActiveTab();

  // 模拟"下一次启动从会话里恢复出这个标签"。缓存要是没丢，`activateTab` 会走
  // 缓存命中那条分支 —— 于是用户看到的是**上一次运行那份正文**。
  wire.session = sessionOf({ tabs: ['/notes/a.md'], lastPath: '/notes/a.md' });
  await useAppStore.getState().bootstrap();

  assert.equal(useAppStore.getState().document?.path, '/notes/a.md');
  assert.deepEqual(
    openedPaths(),
    ['/notes/a.md', '/notes/a.md'],
    '两次：第一次打开、第二次启动恢复',
  );
});

test('⚠️ 标签满时打开新文件 → 在当前标签里打开，并**说一句**', async () => {
  reset();

  for (let index = 0; index < 12; index += 1) {
    await useAppStore.getState().openPath(`/notes/${String(index)}.md`);
  }
  assert.equal(useAppStore.getState().tabs.length, 12, '上限就是 12，另写死一次');

  await useAppStore.getState().openPath('/notes/extra.md');

  assert.equal(useAppStore.getState().tabs.length, 12, '不新开，也不挤掉最旧的');
  assert.equal(useAppStore.getState().document?.path, '/notes/extra.md', '在当前标签里打开了');
  assert.equal(useAppStore.getState().tabs.at(-1)?.path, '/notes/extra.md');
  assert.equal(
    useAppStore.getState().notice,
    translate({ key: MESSAGE_KEYS.noticeTabLimit, params: { count: '12' } }),
  );
});

test('⚠️ 标签满时 `Mod+T` **不弹对话框**，直接说一句（不许退化成换掉当前标签）', async () => {
  // 上面那一条验的是 `openPath` 的兜底：**文件已经确定了**，没地方放，那就
  // 在当前标签里打开并说一句 —— 对拖拽、命令行这类入口这是对的。
  //
  // 而 `openInNewTab` 是**用户明确要一个新标签**（`Mod+T`）。同样的兜底在这里
  // 就与请求相反了：用户选完文件，拿到的却是"当前这份被换掉"。
  // 所以它提前拒绝，连对话框都不弹 —— 一次白跑的选择不该发生。
  reset();

  for (let index = 0; index < 12; index += 1) {
    await useAppStore.getState().openPath(`/notes/${String(index)}.md`);
  }
  assert.equal(useAppStore.getState().tabs.length, 12, '上限就是 12，另写死一次');

  wire.dialogOpen = '/notes/extra.md';
  await useAppStore.getState().openInNewTab();

  // ⚠️ 这一条才是本用例的核心判据：**对话框一次都没弹**。
  //    只断言"标签数还是 12"是不够的 —— 退化成"换掉当前标签"时它也是 12。
  assert.deepEqual(callsOf('plugin:dialog|open'), [], '标签满了就不该弹对话框');
  assert.equal(
    useAppStore.getState().document?.path,
    '/notes/11.md',
    '当前标签的正文不许被换掉',
  );
  assert.equal(useAppStore.getState().tabs.at(-1)?.path, '/notes/11.md', '标签列表也不许变');
  assert.equal(
    useAppStore.getState().notice,
    translate({ key: MESSAGE_KEYS.noticeTooManyTabs, params: { count: '12' } }),
  );

  // 反面：有空位时照样弹、照样真的新开一个 —— 否则"实现里恒拒绝"也能让上面全绿。
  useAppStore.getState().closeTab('/notes/11.md');
  assert.equal(useAppStore.getState().tabs.length, 11, '前置自检：让出一个空位');

  wire.dialogOpen = '/notes/extra.md';
  await useAppStore.getState().openInNewTab();

  assert.equal(useAppStore.getState().tabs.length, 12, '有空位时该真的新开一个');
  assert.equal(useAppStore.getState().tabs.at(-1)?.path, '/notes/extra.md');
});

// ---------------------------------------------------------------------------
// 外部变更（T9e）
// ---------------------------------------------------------------------------
//
// 这一节的形状与前几节不同：它的输入是**磁盘上变了**，而这件事在替身里必须
// 单独造（`writeOnDisk` + `refreshExternal`，见那两个辅助函数的注）。
//
// 最要紧的两条在下面：**有未保存改动时不弹"接受"**，以及**拒绝之后一个字节
// 都不许写盘**。两条写错的症状都是"用户的东西没了"，而且都不报错。

test('磁盘被外部改了 → 横幅出现，判定是 clean（本地没有未保存改动）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');

  await externalChange('/tmp/a.md', '# 标题\n\n被 AI 改过的正文\n');

  const state = useAppStore.getState();
  assert.equal(state.external?.path, '/tmp/a.md');
  assert.equal(state.external?.verdict, 'clean');
  assert.equal(state.external?.diffOpen, false, '横幅先出来，差异视图要用户按一下才展开');
  // 判定 → 界面动作走**纯数据那一份**（组件不许自己判"要不要给接受按钮"）。
  // T12d2：文案走语言表了，判据跟着搬（§二十四）。
  assert.equal(
    externalPromptOf(state.external)?.acceptLabel,
    translate({ key: MESSAGE_KEYS.externalAcceptLabel, params: {} }),
  );
  // ⚠️ 横幅出现**不许**动正文：用户还没决定。
  assert.equal(state.document?.text, OPENED_TEXT);
  assert.equal(state.savedText, OPENED_TEXT);
});

test('⚠️ 本地有未保存改动时判定是 dirty，且横幅上**没有**接受按钮', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setDocumentText('# 我写的\n');

  await externalChange('/tmp/a.md', '# 标题\n\n被 AI 改过的正文\n');

  const state = useAppStore.getState();
  assert.equal(state.external?.verdict, 'dirty');

  const prompt = externalPromptOf(state.external);
  assert.equal(prompt?.acceptLabel, null, '这是本批最要紧的一条：一点就丢用户刚写的东西');
  assert.equal(prompt?.forceAccept, true, '接受只能出现在差异视图里');
  assert.notEqual(prompt?.note.trim(), '', '必须说一句为什么没有接受按钮');
  // 用户的字一个字都不许动。
  assert.equal(state.document?.text, '# 我写的\n');
});

test('⚠️ 自己保存绕回来的那次通知不弹横幅（比的是内容，不是时间）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setDocumentText('# 改过\n');
  await useAppStore.getState().saveDocument();

  // 保存之后监听器一定会报一次 —— 它只看见"这个路径被碰过"，不知道那是我们
  // 自己写的。磁盘上那份正是刚写下去的那一份 ⇒ 不是外部变更。
  await externalChange('/tmp/a.md', '# 改过\n');

  assert.equal(useAppStore.getState().external, null, '自己保存不该弹横幅');
});

test('⚠️ 文件被"碰过但内容没变"时刷新并发令牌 —— 否则之后每次保存都被闸门拦下', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  const before = useAppStore.getState().document;
  assert.ok(before);

  // 内容一字未改，只是修改时间变了：`touch`、同步工具重写、编辑器"无改动保存"。
  // 不刷新令牌的话，用户什么都没做错，而保存**永远**失败。
  await externalChange('/tmp/a.md', before.text);

  const after = useAppStore.getState().document;
  assert.ok(after);
  assert.equal(useAppStore.getState().external, null, '内容没变就不该弹横幅');
  assert.notEqual(after.modifiedMs, before.modifiedMs, '令牌必须换成刚读回来的那份');
  assert.equal(after.text, before.text, '正文一个字都不许动');
  assert.equal(useAppStore.getState().savedText, before.text);
});

test('磁盘变得和内存里一模一样 → 静默认账，脏标记自己消失', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setDocumentText('# 我写的\n');
  assert.equal(isDirty(useAppStore.getState().document, useAppStore.getState().savedText), true);

  // 外部程序把文件写成了**和用户手上一模一样**的内容。
  await externalChange('/tmp/a.md', '# 我写的\n');

  const state = useAppStore.getState();
  assert.equal(state.external, null, '内容已经一致 —— 弹出来只会让人以为接受按钮坏了');
  assert.equal(state.savedText, '# 我写的\n', '磁盘上就是这份 ⇒ 认账');
  assert.equal(isDirty(state.document, state.savedText), false, '脏标记该自己消失');
  assert.equal(state.document?.text, '# 我写的\n', '正文不许被换掉');
});

test('接受磁盘上的版本：正文换成磁盘那份，脏标记消失', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# AI 版\n');
  assert.equal(useAppStore.getState().external?.verdict, 'clean');

  useAppStore.getState().acceptExternal();

  const state = useAppStore.getState();
  assert.equal(state.external, null, '处理完横幅要收起来');
  assert.equal(state.document?.text, '# AI 版\n');
  assert.equal(state.savedText, '# AI 版\n');
  assert.equal(isDirty(state.document, state.savedText), false);
});

test('⚠️ 接受时并发令牌一起换 —— 否则下一次保存会被闸门无端拦下', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# AI 版\n');

  const onDisk = wire.disk.get('/tmp/a.md');
  assert.ok(onDisk, '前置自检：磁盘那一份应当被换过');

  useAppStore.getState().acceptExternal();

  const state = useAppStore.getState();
  // 令牌说的是"磁盘上那份长什么样"，而用户刚刚接受的**就是**磁盘上那份。
  // 只换正文的话，下一次保存必然撞上"文件被别的程序改过了"—— 而那个提示
  // 此时毫无道理，用户刚刚才亲手接受了它。
  assert.equal(state.document?.modifiedMs, onDisk.modifiedMs);
  assert.equal(state.document?.byteLen, onDisk.text.length);
});

test('⚠️ 接受会重算渲染树（阅读态看到的必须是新正文）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# 新标题\n\n新正文\n');

  useAppStore.getState().acceptExternal();
  await flushDebounced();

  // 正文换了而 `rendered` 没换的话，阅读态**还显示旧的那篇** —— 而状态栏、
  // 大纲、正文三个地方各自看着都"对"，只有内容是旧的。
  assert.equal(useAppStore.getState().rendered?.headings[0]?.text, '新标题');
});

test('⚠️ 拒绝：横幅收起来，磁盘上一个字节都不碰，令牌也不刷新', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  const before = useAppStore.getState().document;
  assert.ok(before);
  useAppStore.getState().setDocumentText('# 我写的\n');

  await externalChange('/tmp/a.md', '# AI 版\n');
  useAppStore.getState().dismissExternal();

  const state = useAppStore.getState();
  assert.equal(state.external, null, '横幅要收起来');
  assert.equal(state.document?.text, '# 我写的\n', '用户的正文不动');
  assert.equal(state.savedText, OPENED_TEXT, 'savedText 不动 —— 它说的还是"磁盘上那份"');
  assert.equal(isDirty(state.document, state.savedText), true, '未保存的改动照旧是未保存的');
  // ⚠️ 令牌**不许**被刷成磁盘那份：那等于"下次保存直接覆盖掉别人的修改"，
  // 是静默丢数据的另一种写法。
  assert.equal(state.document?.modifiedMs, before.modifiedMs);
  assert.deepEqual(callsOf('save_document'), [], '拒绝绝不许写盘');
});

test('toggleDiff 翻转展开状态；没有待处理变更时什么都不做', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');

  useAppStore.getState().toggleDiff();
  assert.equal(useAppStore.getState().external, null, '没有变更时不许凭空造一个出来');

  await externalChange('/tmp/a.md', '# AI 版\n');
  useAppStore.getState().toggleDiff();
  assert.equal(useAppStore.getState().external?.diffOpen, true);
  useAppStore.getState().toggleDiff();
  assert.equal(useAppStore.getState().external?.diffOpen, false);
});

test('⚠️ 同一个路径连着变两次时，差异视图的展开状态保留', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# 第一版\n');
  useAppStore.getState().toggleDiff();
  assert.equal(useAppStore.getState().external?.diffOpen, true, '前置自检');

  await externalChange('/tmp/a.md', '# 第二版\n');

  const state = useAppStore.getState();
  // AI 连着写两次是常态。收起差异视图的话，用户正看着的那份对照会**啪地消失**，
  // 而他会以为是自己点错了什么。
  assert.equal(state.external?.diffOpen, true, '用户正看着的那份对照该跟着刷新');
  assert.equal(state.external?.snapshot.text, '# 第二版\n');
});

test('不是我们开着的路径：既不弹横幅，也不去读盘', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');

  await externalChange('/tmp/别的.md', '# 谁\n');

  assert.equal(useAppStore.getState().external, null);
  assert.deepEqual(callsOf('read_document'), [], '不是我们开的文件，连读都不该读');
});

test('⚠️ 后台标签的变更先记下来，切过去的那一刻才判定', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await useAppStore.getState().openPath('/tmp/b.md');
  assert.equal(useAppStore.getState().document?.path, '/tmp/b.md', '前置自检：b 是活动标签');

  // a 在后台 —— 它的正文不在 store 里（在 `tabStash` 里），这一刻判定不了。
  await externalChange('/tmp/a.md', '# a 被改过\n');
  assert.equal(useAppStore.getState().external, null, '横幅只说活动文档，后台的不弹');
  // ⚠️ 连读都**不该读**：判定要的三个文本（磁盘那份 / 我们认定的那份 / 手上这份）
  // 在这一刻凑不齐，读了也只能丢掉。白读一次的代价不只是浪费一次 IO —— 它会让
  // "这条通知到底处理没处理"变成一件要靠读盘次数去猜的事。
  assert.deepEqual(callsOf('read_document'), [], '后台标签的通知不该去读盘');

  await useAppStore.getState().activateTab('/tmp/a.md');

  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/tmp/a.md');
  // 不补这一次的话，用户切过去看到的是离开时那份内容，而屏幕上**没有任何东西**
  // 提示它已经在磁盘上被改过 —— 他会以为这就是文件现在的样子。
  assert.equal(state.external?.path, '/tmp/a.md', '切过去必须立刻告诉他这个文件被改过');
  assert.equal(state.external?.verdict, 'clean');
});

test('⚠️ 读盘期间用户切走了：这次变更记在那个标签头上，不按别人的正文判定', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await useAppStore.getState().openPath('/tmp/b.md');
  await useAppStore.getState().activateTab('/tmp/a.md');
  assert.equal(useAppStore.getState().document?.path, '/tmp/a.md', '前置自检：a 是活动标签');

  // ⚠️ 这条交错只能靠**把读盘挂住**来造：`dispatch` 是同步体，靠微任务的先后
  // 顺序碰不出来（见 `hold` 的注）。
  writeOnDisk('/tmp/a.md', '# a 被改过\n');
  hold('read_document');
  const pending = useAppStore.getState().refreshExternal('/tmp/a.md');
  await useAppStore.getState().activateTab('/tmp/b.md');
  release('read_document');
  await pending;

  // 判定一律按**此刻**的状态算。拿读盘之前那份状态算的话，`document` 还是 a，
  // 于是这条变更会以"a 的正文"为基准判一遍、再挂到 a 头上 —— 而 a 此刻根本
  // 不在前面：横幅按路径核对之后**什么都不画**，用户于是永远不知道它被改过。
  assert.equal(useAppStore.getState().external, null, '横幅说的是活动文档，此刻 a 不在前面');
  assert.equal(useAppStore.getState().document?.path, '/tmp/b.md');

  // 但这条事实**不许丢**：切回 a 的那一刻补一次判定。
  await useAppStore.getState().activateTab('/tmp/a.md');
  assert.equal(useAppStore.getState().external?.path, '/tmp/a.md', '切回去必须告诉他');
  assert.equal(useAppStore.getState().external?.verdict, 'clean');
});

test('⚠️ 外部变更读盘失败迟到时，不得把错误写到后来激活的标签', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await useAppStore.getState().openPath('/tmp/b.md');
  await useAppStore.getState().activateTab('/tmp/a.md');
  assert.equal(useAppStore.getState().document?.path, '/tmp/a.md', '前置自检：a 是活动标签');

  wire.failures.read_document = new MarkdownBuddyError({
    code: 'read_failed',
    message: 'a 暂时读不到',
    path: '/tmp/a.md',
    detected: null,
  });
  const pending = useAppStore.getState().refreshExternal('/tmp/a.md');

  // `read_document` 已经返回拒绝的 Promise，但 catch 还没运行；这时切到 B。
  await useAppStore.getState().activateTab('/tmp/b.md');
  await pending;

  const state = useAppStore.getState();
  assert.equal(state.document?.path, '/tmp/b.md');
  assert.equal(state.error, null, 'A 的迟到读盘错误不得污染 B');
  assert.equal(state.external, null);
});

test('⚠️ 兜底：横幅只认标签列表里的路径（文档还在、标签已经没了）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');

  // 产品上到不了：关标签那几条路都会把 `document` 一起清掉。这里直接改状态，
  // 为的是让"路径必须是我们开着的文件"这道守卫**自己**被验一次 —— 它挡的失败
  // 方式是"为一条已经不在屏幕上的通知去读盘，再弹一条说那个文件的横幅"。
  useAppStore.setState({ tabs: [] });

  await externalChange('/tmp/a.md', '# 谁\n');

  assert.equal(useAppStore.getState().external, null, '不在标签列表里的路径不该弹横幅');
  assert.deepEqual(callsOf('read_document'), [], '连读都不该读');
});

test('后台标签的标记会被"重新读盘"清掉（读的就是磁盘，不陈旧了）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await useAppStore.getState().openPath('/tmp/b.md');

  await externalChange('/tmp/a.md', '# a 被改过\n');

  // 关掉再打开：这一路上 `loadDocument` 会把 a 从磁盘重新读一遍。
  useAppStore.getState().closeTab('/tmp/a.md');
  await useAppStore.getState().openPath('/tmp/a.md');

  assert.equal(useAppStore.getState().document?.text, '# a 被改过\n', '重新读的就是磁盘那一份');
  assert.equal(useAppStore.getState().external, null, '刚读出来的内容不陈旧 —— 不该再弹一条横幅');
});

test('⚠️ 打开别的文档会清掉上一条横幅（它说的是另一份文件）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# AI 版\n');
  assert.ok(useAppStore.getState().external, '前置自检：横幅应当在');

  await useAppStore.getState().openPath('/tmp/b.md');

  // 不清的话，屏幕上挂着一条说 a 的横幅，而用户点接受就会拿 a 的磁盘内容
  // 替换掉 b 的正文 —— 静默丢数据。
  assert.equal(useAppStore.getState().external, null);
});

test('⚠️ 接受时按路径核对：横幅说的不是当前文档就丢掉它，绝不替换正文', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# AI 版\n');

  // 绕过清横幅的那几条路，直接把状态改成"横幅还是 a 的、文档已经是 b 的"。
  // 产品上到不了（`loadDocument` / `activateTab` 都会清），所以这是**兜底**
  // 那一道守卫的用例 —— 它挡的失败方式是"拿 a 的磁盘内容替换掉 b 的正文"。
  const bText = '# b 的正文\n';
  useAppStore.setState({ document: snapshotOf('/tmp/b.md', bText), savedText: bText });

  useAppStore.getState().acceptExternal();

  const state = useAppStore.getState();
  assert.equal(state.external, null, '横幅要丢掉');
  assert.equal(state.document?.text, bText, 'b 的正文一个字都不许被 a 的磁盘内容替换');
});

test('⚠️ 保存被并发闸门拦下 → 也去读一遍磁盘（第二条"知道磁盘变了"的通路）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setDocumentText('# 我写的\n');

  // 磁盘上被别人改过，于是这次保存必然撞上闸门。
  writeOnDisk('/tmp/a.md', '# AI 版\n');
  wire.failures.save_document = new MarkdownBuddyError({
    code: 'file_changed_on_disk',
    message: 'changed on disk since it was opened',
    path: '/tmp/a.md',
    detected: null,
  });

  await useAppStore.getState().saveDocument();

  const state = useAppStore.getState();
  assert.equal(state.error?.code, 'file_changed_on_disk', '失败要如实报出来');
  // ⚠️ 少了这一段，用户在"拒绝"过一次之后按保存只会得到一句"文件被别的程序
  // 改过了"，而**没有任何入口**能再看一眼磁盘那一版。
  assert.equal(state.external?.path, '/tmp/a.md', '还要把横幅带回来');
  assert.equal(state.external?.verdict, 'dirty', '本地有未保存改动，所以是 dirty');
  assert.equal(callsOf('read_document').length, 1, '必须真的去读一遍');
});

test('保存失败但**内容其实没变**时，令牌被刷新（下一次保存就能成功）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setDocumentText('# 我写的\n');

  // 文件被碰过（修改时间变了），内容一字未改 —— 闸门照样会拒。
  writeOnDisk('/tmp/a.md', OPENED_TEXT);
  wire.failures.save_document = new MarkdownBuddyError({
    code: 'file_changed_on_disk',
    message: 'changed on disk since it was opened',
    path: '/tmp/a.md',
    detected: null,
  });

  await useAppStore.getState().saveDocument();

  const state = useAppStore.getState();
  assert.equal(state.external, null, '内容没变 ⇒ 没有"磁盘那一版"要给用户看');
  assert.equal(state.document?.modifiedMs, wire.disk.get('/tmp/a.md')?.modifiedMs);

  // 反面：令牌刷过之后，同样的正文再存一次就该成功 —— 而不是永远失败。
  //
  // ⚠️ 这里断言的是"第二次请求发出去了、而且写成了"，**不是** `error === null`：
  // 成功保存不会清掉上一条错误横幅（那是既有口径 —— 错误只由用户关掉）。
  // 拿 `error` 当判据的话，这条用例会永远红，而红的原因与本批无关。
  wire.failures = {};
  await useAppStore.getState().saveDocument();

  assert.equal(saveCalls().length, 2, '第二次保存必须真的发出去');
  assert.equal(useAppStore.getState().error, null);
  assert.equal(useAppStore.getState().savedText, '# 我写的\n', '第二次保存成功了');
  assert.equal(
    isDirty(useAppStore.getState().document, useAppStore.getState().savedText),
    false,
  );
});

test('读盘失败时说"读不到"，而不是"文件被改过了"', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  wire.failures.read_document = new MarkdownBuddyError({
    code: 'read_failed',
    message: 'no such file',
    path: '/tmp/a.md',
    detected: null,
  });

  await useAppStore.getState().refreshExternal('/tmp/a.md');

  const state = useAppStore.getState();
  assert.equal(state.external, null, '读不回来就谈不上"磁盘上那一版"');
  assert.equal(state.error?.code, 'read_failed', '要报读盘失败本身');
});

test('⚠️ 监听集合与标签列表一致（全量语义，最后一次为准）', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  assert.deepEqual(watchedPaths(), ['/tmp/a.md']);

  await useAppStore.getState().openPath('/tmp/b.md');
  assert.deepEqual(watchedPaths(), ['/tmp/a.md', '/tmp/b.md'], '新标签要被看着');

  // ⚠️ 关掉一个**后台**标签同样要同步 —— 这是另一条分支（正文一动不动那条）。
  // 漏掉它的话，Rust 侧会继续看着一个已经不在列表里的文件：它一变我们就去
  // `refreshExternal`，而那个路径会被"不是我们开着的文件"那条守卫挡掉 ——
  // 也就是每次都在做一次没有结果的读盘。
  useAppStore.getState().closeTab('/tmp/a.md');
  assert.deepEqual(watchedPaths(), ['/tmp/b.md'], '关掉后台标签也要少看一条路径');

  useAppStore.getState().closeTab('/tmp/b.md');
  assert.deepEqual(watchedPaths(), [], '关掉最后一个标签同理');
});

test('⚠️ 关掉最后一个标签时监听集合清空', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().closeTab('/tmp/a.md');

  // 留着的话，Rust 侧会继续看着一个已经不在列表里的文件；它变了我们就去
  // `refreshExternal`，而那个路径会被"不是我们开着的文件"那条守卫挡掉 ——
  // 也就是每次都在做一次没有结果的读盘。
  assert.deepEqual(watchedPaths(), []);
});

test('⚠️ 会话恢复出来的标签也要被看着（那条路上可能一个 `openPath` 都没成功）', async () => {
  reset();
  // 会话里有三个标签，而 `lastPath` 指向的那个文件**不见了** —— 于是
  // `bootstrap` 那条 `openPath` 会失败，一个监听都装不上。
  wire.session = sessionOf(
    { lastPath: '/gone/missing.md', tabs: ['/a.md', '/b.md', '/gone/missing.md'] },
  );

  await useAppStore.getState().bootstrap();

  assert.deepEqual(watchedPaths(), ['/a.md', '/b.md', '/gone/missing.md']);
});

test('关闭普通提示后仍可处理磁盘上的修改', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# AI 版\n');
  useAppStore.setState({ notice: '标签已达上限（12 个）—— 已在当前标签里打开' });

  useAppStore.getState().dismissNotice();

  assert.equal(useAppStore.getState().notice, null);
  assert.equal(useAppStore.getState().external?.path, '/tmp/a.md');
});

// ---------------------------------------------------------------------------
// 环境探测的接线（T12e）
// ---------------------------------------------------------------------------

test('T12e：字体探测的结论进 store，重新检测会把"我知道了"撤回', async () => {
  reset();
  wire.fontReply = {
    verdict: 'missing',
    reason: null,
    dirsScanned: 3,
    matches: 0,
    remedies: [{ manager: 'Debian / Ubuntu', command: 'sudo apt install fonts-noto-cjk' }],
  };

  await useAppStore.getState().probeFonts();

  assert.equal(useAppStore.getState().font?.verdict, 'missing');
  assert.equal(useAppStore.getState().fontNoticeDismissed, false, '刚探出来的结论不该是"已关掉"');

  useAppStore.getState().dismissFontNotice();
  assert.equal(useAppStore.getState().fontNoticeDismissed, true);

  // ⚠️ 重新检测要把"我知道了"撤回：用户关掉横幅说的是"这一次我懂了"，
  // 不是"以后别再说了"。少了这一行，装完字体再检测、仍是 missing 时
  // 会一声不吭 —— 而那正是"静默降级"。
  await useAppStore.getState().probeFonts();
  assert.equal(useAppStore.getState().fontNoticeDismissed, false);
});

for (const outcome of ['report', 'error'] as const) {
  test(`较早的字体检测返回 ${outcome} 时，保留最近结果与横幅状态`, async () => {
    reset();
    const latest: FontReport = { verdict: 'available', reason: null, dirsScanned: 1, matches: 2, remedies: [] };
    let finish!: () => void;
    wire.fontReply = new Promise<FontReport>((resolve, reject) => {
      finish = () => {
        if (outcome === 'error') reject(new Error('old probe failed'));
        else resolve({ ...latest, verdict: 'missing', matches: 0 });
      };
    });
    const pending = useAppStore.getState().probeFonts();
    await flushMicrotasks();
    wire.fontReply = latest;
    await useAppStore.getState().probeFonts();
    useAppStore.getState().dismissFontNotice();
    finish();
    await pending;
    assert.deepEqual(useAppStore.getState().font, latest);
    assert.equal(useAppStore.getState().fontNoticeDismissed, true);
  });
}

test('T12e：探测命令失败不写 error 横幅，也不编一个 unknown 出来', async () => {
  reset();
  wire.failures.probe_fonts = new Error('boom');

  await useAppStore.getState().probeFonts();

  // `error` 那一栏是"出事了"，而这里出的事是"探测没跑成"——
  // 给它一条红色横幅会让用户以为文档坏了。
  assert.equal(useAppStore.getState().error, null);
  // 连 `unknown` 都不写：`null`（没探过）与 `unknown`（探过、没测成）
  // 是两件事，编一个 `unknown` 出来只是假装测过。
  assert.equal(useAppStore.getState().font, null);
});

test('T12e：watch_set 返回的通道分配被写进 store —— 状态栏那一项读它', async () => {
  reset();
  wire.watchPlanReply = {
    watched: ['/tmp/plain.md'],
    polled: ['/tmp/OneDrive/x.md'],
    builtin: false,
  };
  await useAppStore.getState().openPath('/tmp/plain.md');

  // ⚠️ `watch_set` 是 **fire-and-forget**（打开一篇文档不该等监听同步完），
  // 所以计划是**异步**落进 store 的。断言前必须把微任务队列走完 ——
  // 少了这一句，读到的是"还没同步过"的 `null`，而那与"同步失败"分不开。
  await flushMicrotasks();

  assert.deepEqual(useAppStore.getState().watchPlan, wire.watchPlanReply);
});

test('T12e：监听同步失败时把计划清成 null，而不是留着上一份', async () => {
  reset();
  wire.watchPlanReply = { watched: [], polled: ['/tmp/OneDrive/x.md'], builtin: true };

  await useAppStore.getState().openPath('/tmp/a.md');
  await flushMicrotasks();
  assert.deepEqual(useAppStore.getState().watchPlan?.polled, ['/tmp/OneDrive/x.md']);

  // 下一次同步失败 ⇒ 上一份计划对应的路径集合已经过期，留在状态栏上
  // 就是一句假话：它还在说"这个目录是轮询模式"，而其实什么都没在看着。
  wire.failures.watch_set = new Error('nope');
  await useAppStore.getState().openPath('/tmp/b.md');
  await flushMicrotasks();

  assert.equal(useAppStore.getState().watchPlan, null);
});

test('T12e：自定义同步目录跟着每一次 watch_set 传下去', async () => {
  reset();

  await useAppStore.getState().openPath('/tmp/a.md');
  useAppStore.getState().setSyncDirs(['/data/cloud', '  /data/cloud  ', '/srv/team']);

  // ⚠️ 少了这一条，用户在设置里加的目录对 Rust 侧**完全不可见** ——
  // 那个目录会走回会漏事件的 watcher，而界面上看不出任何异样。
  const last = wire.calls.filter((call) => call.cmd === 'watch_set').at(-1);
  assert.deepEqual(last?.args.syncDirs, ['/data/cloud', '/srv/team']);
});

test('T12e：setSyncDirs 立刻落盘，不等 600ms 去抖', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/a.md');

  const before = viewSaves().length;
  useAppStore.getState().setSyncDirs(['/data/cloud']);

  // 用户敲完一行就切走标签、甚至直接关窗口的话，去抖里的那一次就丢了 ——
  // 而这条偏好的丢失方式是"目录悄悄回到 watcher"，一个只在网盘目录上、
  // 隔一段时间才显形的故障。
  const saves = viewSaves().slice(before);
  assert.equal(saves.length >= 1, true, 'setSyncDirs 该立刻发一次 session_save_view');
  assert.deepEqual(saves.at(-1)?.update.syncDirs, ['/data/cloud']);
});

test('T12e：自定义同步目录从会话里读回来，并过一遍 normalizeSyncDirs', async () => {
  reset();
  // 手改过的会话文件：混了空串、重复项与一个数字。
  wire.session = sessionOf({ syncDirs: ['/data/cloud', '', '/data/cloud', '/srv/team'] });

  await useAppStore.getState().bootstrap();

  // 会话里那一份是权威，但要**过一遍规范化** —— 直接信它的话，
  // 一个 5000 条的清单会原样进到每次标签变化都要跑的那个判定循环里。
  assert.deepEqual(useAppStore.getState().preferences.syncDirs, ['/data/cloud', '/srv/team']);
});

test('⚠️ 重解析时 `findSpot` 的块号**跟着走**（编辑一个字，高亮不该消失）', async () => {
  // 旧口径是"重解析一律清掉" —— 保守、正确，但症状是"编辑一个字，屏幕上的
  // 查找高亮就没了"，而查找栏还写着"第 1 / 共 1 处"。
  // 第八批起先试着平移：`reuse.sources` 认得回来就留着。
  reset();
  wire.text = '甲。\n\n乙。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('乙');
  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 1, start: 0, end: 1 },
    '前置：乙在第 1 块',
  );

  // 在**开头**插一段：乙的字节一个字没动，但它从第 1 块变成第 2 块。
  useAppStore.getState().setDocumentText('新段落\n\n甲。\n\n乙。\n');
  await flushDebounced();

  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 2, start: 0, end: 1 },
    '块号要跟着换坐标系 —— 留着 1 会在"甲"上亮一段属于"乙"的区间',
  );
  // 重解析**不是**一次跳转：视口不该自己动一下。
  assert.equal(useAppStore.getState().pendingFindTarget, null, '重解析不许排跳转');
});

test('⚠️ 改到**命中那一块自己** ⇒ `findSpot` 清掉（认不回来就别猜）', async () => {
  // 平移的前提是"那一块的字节没变"。自己变了就认不回来 —— 此时留着块号
  // 会画出一段**指向别的字**的高亮，而那不报错。
  reset();
  wire.text = '甲。\n\n乙。\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('乙');
  assert.notEqual(useAppStore.getState().findSpot, null, '前置：先亮着一处');

  useAppStore.getState().setDocumentText('甲。\n\n丙。\n');
  await flushDebounced();

  assert.equal(useAppStore.getState().findSpot, null, '那一块自己变了 ⇒ 区间已经没有意义');
});

test('⚠️ 重解析时 `findIndex` 跟着 `findSpot` 走（两份真源不许分家）', async () => {
  // `findIndex` 是"第几处"，`findSpot` 是"哪一处"。重解析之后前者是旧数字、
  // 后者是新坐标 —— 只搬后者的话，栏里写"第 2 / 共 4 处"而正文亮着第 4 处。
  reset();
  wire.text = '甲\n\n乙\n\n甲\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().stepFind(1);
  assert.equal(useAppStore.getState().findIndex, 1, '前置：走到第二处');
  assert.deepEqual(useAppStore.getState().findSpot, { block: 2, start: 0, end: 1 });

  // 开头插一段**含"甲"**的文字：命中从 2 处变成 4 处，原来那处从第 2 处变第 4 处。
  useAppStore.getState().setDocumentText('甲甲\n\n甲\n\n乙\n\n甲\n');
  await flushDebounced();

  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 3, start: 0, end: 1 },
    '前置：块号先搬对（第八批）',
  );
  assert.equal(
    useAppStore.getState().findIndex,
    3,
    '第 4 处（0 基 3）—— 不修的话它仍是 1，栏里写"第 2 处"而亮的是第 4 处',
  );
});

test('⚠️ 认不回来时 `findIndex` 与 `findSpot` **一起**收（一半对一半不对比全收更糟）', async () => {
  reset();
  wire.text = '甲\n\n乙\n\n甲\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().stepFind(1);
  assert.equal(useAppStore.getState().findIndex, 1, '前置：走到第二处');

  // 改掉的正是命中那一块。
  useAppStore.getState().setDocumentText('甲\n\n乙\n\n丙\n');
  await flushDebounced();

  assert.equal(useAppStore.getState().findSpot, null);
  assert.equal(
    useAppStore.getState().findIndex,
    0,
    '高亮没了还留着"第 2 处"，下次按"下一处"就从半路开始',
  );
});

test('⚠️ 栏关着时重解析**不许动** `findIndex`（那是"上次走到第几处"的记忆）', async () => {
  // `closeFind` 刻意留着 `findQuery` 与 `findIndex`（"查询词与当前处都留着"），
  // 于是重开栏能回到第 5 处。重解析顺手把它归零 = **静默丢状态**。
  reset();
  wire.text = '甲\n\n乙\n\n甲\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().stepFind(1);
  useAppStore.getState().closeFind();
  assert.equal(useAppStore.getState().findSpot, null, '前置：关栏清掉当前命中');

  useAppStore.getState().setDocumentText('甲\n\n乙\n\n甲\n\n丙\n');
  await flushDebounced();

  assert.equal(useAppStore.getState().findSpot, null);
  assert.equal(
    useAppStore.getState().findIndex,
    1,
    '没有当前命中就没有"该跟着谁走"这回事 —— 记忆要原样留着',
  );
});

test('⚠️ 同一块里的**两处**命中：`findIndex` 要认准那一处，不是那个块', async () => {
  // `indexOfHit` 拿"块号 + 块内区间"三样全等来认。只比块号的话，`'甲甲'` 里
  // 第二处"甲"会被认成第一处 —— 栏里写"第 1 处"而亮的是第 2 处。
  reset();
  wire.text = '甲甲\n\n乙\n';
  await useAppStore.getState().openPath('/doc/find.md');
  useAppStore.getState().setFindQuery('甲');
  useAppStore.getState().stepFind(1);
  assert.deepEqual(
    useAppStore.getState().findSpot,
    { block: 0, start: 1, end: 2 },
    '前置：同一块里的第二处',
  );

  useAppStore.getState().setDocumentText('甲甲\n\n乙\n\n丙\n');
  await flushDebounced();

  assert.deepEqual(useAppStore.getState().findSpot, { block: 0, start: 1, end: 2 });
  assert.equal(
    useAppStore.getState().findIndex,
    1,
    '只比块号会认成第一处（0）—— 块号相同不代表是同一处',
  );
});

test('磁盘提示出现后继续编辑时，只能在当前差异视图明确丢弃草稿', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', '# disk\n');
  const clean = state().external;
  assert.ok(clean);
  state().setDocumentText('draft');
  assert.equal(state().external?.verdict, 'dirty');
  state().acceptExternal(clean);
  state().acceptExternal();
  assert.equal(state().document?.text, 'draft');
  state().toggleDiff();
  const reviewed = state().external;
  assert.ok(reviewed?.diffOpen);
  state().setDocumentText('next draft');
  state().acceptExternal(reviewed);
  state().acceptExternal();
  assert.equal(state().document?.text, 'next draft');
  const current = state().external;
  assert.ok(current?.diffOpen);
  state().acceptExternal(current);
  assert.equal(state().document?.text, '# disk\n');
  assert.equal(state().external, null);
});

test('撤销重新允许接受磁盘版本，手动合并到相同内容后同步元数据', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  state().setDocumentText('draft');
  await externalChange('/tmp/a.md', 'merged');
  state().setDocumentText(OPENED_TEXT);
  assert.equal(state().external?.verdict, 'clean');
  state().setDocumentText('merged');
  assert.equal(state().external, null);
  assert.equal(state().savedText, 'merged');
  assert.equal(state().document?.modifiedMs, wire.disk.get('/tmp/a.md')?.modifiedMs);
});

test('冲突跨标签保留，另存副本用当前草稿，不解除原文档的冲突', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  await externalChange('/tmp/a.md', 'disk');
  state().setDocumentText('draft');
  await state().openPath('/tmp/b.md');
  assert.equal(state().external, null);
  await state().activateTab('/tmp/a.md');
  assert.equal(state().external?.verdict, 'dirty');
  wire.dialogSave = '/tmp/copy.md';
  await state().convertToUtf8();
  assert.equal(callsOf('save_as_utf8')[0]?.args.text, 'draft');
  assert.equal(state().external?.verdict, 'dirty');
  assert.equal(state().document?.text, 'draft');
  assert.equal(state().savedText, OPENED_TEXT);
});

test('另存路径中的点号目录和隐藏文件不视为扩展名', async () => {
  for (const path of ['/tmp/v1.2/README', 'C:\\work.v2\\README', '/tmp/.notes']) {
    reset();
    await useAppStore.getState().openPath(path);
    await useAppStore.getState().convertToUtf8();
    assert.deepEqual(saveTargetsAsked(), [path + '-utf8']);
  }
});

test('在替换标签等待期间写入的内容不会被迟到的文件覆盖', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  hold('open_document');
  const pending = state().openInCurrentTab('/tmp/b.md');
  state().setDocumentText('draft');
  release('open_document');
  await pending;
  assert.equal(state().document?.text, 'draft');
  assert.equal(state().status, 'ready');
  assert.deepEqual(state().tabs.map((tab) => tab.path), ['/tmp/a.md']);
});

test('有草稿时打开已存在的标签仅切换，不丢内容', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  await state().openPath('/tmp/b.md');
  state().setDocumentText('draft');
  await state().openInCurrentTab('/tmp/a.md');
  assert.equal(state().document?.path, '/tmp/a.md');
  await state().activateTab('/tmp/b.md');
  assert.equal(state().document?.text, 'draft');
});

test('切换标签时保存错误不污染当前文档，返回原标签重新核对', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  await state().openPath('/tmp/b.md');
  await state().activateTab('/tmp/a.md');
  state().setDocumentText('draft a');
  writeOnDisk('/tmp/a.md', 'disk a');
  wire.failures.save_document = new MarkdownBuddyError({
    code: 'file_changed_on_disk', message: 'changed on disk since it was opened',
    path: '/tmp/a.md', detected: null,
  });
  hold('save_document');
  const pending = state().saveDocument();
  await state().activateTab('/tmp/b.md');
  release('save_document');
  await pending;
  assert.equal(state().document?.path, '/tmp/b.md');
  assert.equal(state().error, null);
  await state().activateTab('/tmp/a.md');
  assert.equal(state().external?.verdict, 'dirty');
  assert.equal(state().document?.text, 'draft a');
});

test('保存等待期间切回原标签仍显示保存中，完成后恢复干净状态', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/a.md');
  await state().openPath('/tmp/b.md');
  await state().activateTab('/tmp/a.md');
  state().setDocumentText('draft a');
  hold('save_document');
  const pending = state().saveDocument();

  await state().activateTab('/tmp/b.md');
  assert.equal(state().saving, false);
  await state().activateTab('/tmp/a.md');
  assert.equal(state().saving, true);

  release('save_document');
  await pending;
  assert.equal(state().saving, false);
  assert.equal(state().savedText, 'draft a');
  assert.equal(isDirty(state().document, state().savedText), false);
});

test('关闭时接替文稿已移走，标签、监听与退出保护仍包含原文', async () => {
  reset();
  const state = useAppStore.getState;
  wire.session = sessionOf({ tabs: ['/gone.md', '/held.md'], lastPath: '/held.md' });
  await state().bootstrap();
  wire.failures.open_document = new Error('moved');
  state().closeActiveTab();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state().status, 'ready');
  assert.equal(state().document?.path, '/held.md');
  assert.deepEqual(state().tabs.map(tab => tab.path), ['/gone.md','/held.md']);
  assert.deepEqual(watchedPaths(), ['/gone.md','/held.md']);
  state().setDocumentText('last character 字');
  assert.deepEqual(state().dirtyDocuments(), [state().document]);
  state().closeActiveTab();
  assert.equal(state().closeRequest?.path, '/held.md');
  await state().resolveClose('keep');
  await state().saveDocument();
  assert.equal(saveCalls()[0]?.text, 'last character 字');
});

test('关闭等待中重新选回原稿会取消旧读取，退出检查不依赖标签完整性', async () => {
  reset();
  const state = useAppStore.getState;
  wire.session = sessionOf({ tabs: ['/slow.md', '/held.md'], lastPath: '/held.md' });
  await state().bootstrap();
  hold('open_document');
  state().closeActiveTab();
  await state().activateTab('/held.md');
  state().setDocumentText('quick edit');
  release('open_document');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state().document?.path, '/held.md');
  assert.equal(state().tabs.length, 2);
  useAppStore.setState({tabs: []});
  assert.deepEqual(state().dirtyDocuments(), [state().document]);
});

test('后台写满仅标记原标签，切回重试包含最新输入', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/save-a.md');
  state().setDocumentText('first');
  hold('save_document');
  const pending = state().saveDocument();
  state().setDocumentText('second');
  await state().openPath('/save-b.md');
  wire.failures.save_document = new Error('disk full');
  release('save_document');
  await pending;
  assert.equal(state().error, null);
  assert.equal(state().tabs[0]?.saveError?.message, 'disk full');
  await state().activateTab('/save-a.md');
  assert.equal(state().error?.message, 'disk full');
  delete wire.failures.save_document;
  await state().saveDocument();
  assert.equal(state().savedText, 'second');
  assert.equal(state().error, null);
  assert.equal(state().tabs[0]?.saveError, undefined);
  await state().activateTab('/save-b.md');
  assert.equal(state().error, null);
});

test('试写读回失败时目标已经写入完整快照，无空文件中间态', async () => {
  reset();
  wire.dialogSave = '/trial.md';
  wire.failures.open_document = new Error('moved');
  await useAppStore.getState().createDocument('柳树林 13');
  assert.equal(diskOf('/trial.md').text, '柳树林 13');
  assert.equal(useAppStore.getState().error?.message, 'moved');
  assert.equal(saveCalls().length, 0);
});

test('查找索引跨过第 200 处且按文档恢复，焦点和查询不会串用', async () => {
  reset();
  const state = useAppStore.getState;
  wire.text = '甲 '.repeat(203);
  await state().openPath('/first.md');
  state().openFind();
  state().setFindQuery('甲');
  state().selectFind(199);
  state().stepFind(1);
  assert.equal(state().findIndex, 200);
  assert.equal(state().findSpot?.start, 400);
  await state().openPath('/second.md');
  assert.equal(state().findQuery, '');
  assert.equal(state().findOpen, false);
  state().setFindQuery('乙');
  await state().activateTab('/first.md');
  assert.equal(state().findQuery, '甲');
  assert.equal(state().findIndex, 200);
  assert.equal(state().findSpot?.start, 400);
});

test('inactive large tabs evict only the expensive render tree and keep edits, position and history', async () => {
  reset();
  const { tabStash } = await import('./tabSessions.ts');
  const state = useAppStore.getState;
  wire.text = 'a'.repeat(550_000);
  await state().openPath('/first-big.md');
  state().setDocumentText(wire.text + '尾段');
  state().setProgress(.72);
  const memory = state().memory;
  await state().openPath('/second-big.md');
  await state().openPath('/third-big.md');
  assert.equal(tabStash.get('/first-big.md')?.rendered === null, true);
  assert.ok(tabStash.get('/second-big.md')?.rendered);
  assert.ok(state().dirtyDocuments().some(doc => doc.text.endsWith('尾段')));
  await state().activateTab('/first-big.md');
  assert.equal(state().memory, memory);
  assert.equal(state().progress, .72);
  assert.equal(state().rendered?.text.endsWith('尾段'), true);
  assert.ok(!tabStash.has('/first-big.md'));
});

test('另存为沿用当前目录、文件名和扩展名，原标签保留未写回修改', async () => {
  reset();
  const state = useAppStore.getState;
  await state().openPath('/tmp/世界 稿.v1.markdown');
  state().setDocumentText('修改后');
  wire.dialogSave = '/tmp/新文件.md';
  await state().createDocument('修改后', undefined, copyPath('/tmp/世界 稿.v1.markdown', '-copy'));
  assert.deepEqual(saveTargetsAsked(), ['/tmp/世界 稿.v1-copy.markdown']);
  assert.equal(state().document?.path, wire.dialogSave);
  await state().activateTab('/tmp/世界 稿.v1.markdown');
  assert.equal(state().document?.text, '修改后');
  assert.notEqual(state().savedText, '修改后');
});

test('reader type preferences survive session bootstrap and changes to the paper layout', async () => {
  reset();
  const store = useAppStore.getState();
  store.setReadingFont('sans');
  store.setReadingSpacing('relaxed');
  store.setLayout('paper');
  wire.session = sessionOf({ theme: 'light', fontScale: 1.25 });
  await store.bootstrap();
  const { preferences } = useAppStore.getState();
  assert.equal(preferences.readingSpacing, 'relaxed');
  assert.equal(preferences.readingFont, 'sans');
  assert.equal(preferences.layout, 'paper');
  assert.equal(preferences.fontScale, 1.25);
  assert.equal(domRoot.attrs.get('data-mb-reading-font'), 'sans');
  assert.equal(domRoot.attrs.get('data-mb-reading-spacing'), 'relaxed');
  assert.deepEqual(JSON.parse(storage.get('markdownbuddy.preferences') ?? '{}'), preferences);
});
