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

import { findAll } from '@markdownbuddy/md-render';

import { MarkdownBuddyError } from '../ipc/index.ts';
import type {
  DocumentSnapshot,
  RecentFile,
  SaveReport,
  SessionData,
  ViewState,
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

function snapshotOf(path: string, text = '# 标题\n\n正文\n'): DocumentSnapshot {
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
    modifiedMs: 1,
  };
}

function sessionOf(view: Partial<ViewState> = {}, recent: readonly RecentFile[] = []): SessionData {
  return {
    recent,
    view: { theme: null, fontScale: null, lastPath: null, scrollRatio: null, ...view },
  };
}

const SAVE_REPORT: SaveReport = {
  path: '/tmp/a-utf8.md',
  bytesWritten: 5,
  encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
  encodingChanged: true,
  modifiedMs: 2,
};

interface Backend {
  session: SessionData;
  argv: DocumentSnapshot | null;
  /** `open_document` 返回的正文。`null` 表示用默认的那份。 */
  text: string | null;
  dialogOpen: string | null;
  dialogSave: string | null;
  /**
   * 按命令名安排"这一条要抛错"。
   *
   * 真实故障（文件被占用、磁盘满、会话文件写不进去）都从这里喂 —— 替身里
   * 不留任何 `if (测试模式)` 的分支，这样测的就是真代码会走的那条路。
   */
  failures: Record<string, unknown>;
  readonly calls: WireCall[];
}

const wire: Backend = {
  session: sessionOf(),
  argv: null,
  text: null,
  dialogOpen: null,
  dialogSave: null,
  failures: {},
  calls: [],
};

function resetWire(): void {
  wire.session = sessionOf();
  wire.argv = null;
  wire.text = null;
  wire.dialogOpen = null;
  wire.dialogSave = null;
  wire.failures = {};
  wire.calls.length = 0;
}

async function dispatch(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  wire.calls.push({ cmd, args });

  // 先看这条命令有没有被安排失败。
  const failure = wire.failures[cmd];
  if (failure !== undefined) {
    throw failure;
  }

  switch (cmd) {
    case 'initial_document':
      return wire.argv;

    case 'open_document':
      return snapshotOf(String(args.path), wire.text ?? undefined);

    case 'save_as_utf8':
      return SAVE_REPORT;

    case 'session_load':
    case 'session_remember':
    case 'session_forget':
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

// ---------------------------------------------------------------------------
// 计时器：只接管 store 那一只去抖定时器
// ---------------------------------------------------------------------------

/**
 * 视图设置的落盘是去抖的（600ms）。真等会让每条用例慢半秒，更麻烦的是
 * **上一条用例遗留的定时器会飘到下一条里**，让"只写了一次"这类断言随机变红。
 *
 * 所以这里把 `setTimeout` 包一层，但**只跟踪去抖窗口那一个时长的调用**，
 * 其余原样交给真定时器 —— 否则会连 `node:test` 自己的超时机制一起接管。
 */
interface StoreTimer {
  id: number;
  run: () => void;
  cancel: () => void;
}

let storeTimers = new Map<number, StoreTimer>();
let timerSeq = 0;

function installTimerHarness(debounceMs: number): void {
  const realSetTimeout = globalThis.setTimeout.bind(globalThis);
  const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

  Reflect.set(globalThis, 'setTimeout', (handler: () => void, ms?: number) => {
    if (ms !== debounceMs || typeof handler !== 'function') {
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

/** 让去抖定时器立刻到点，并等落盘那个 async 调用跑完。 */
async function flushViewSave(): Promise<void> {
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
 */
const CACHED_AT_BOOT: Preferences = { theme: 'dark', fontScale: 1.25, layout: 'paper' };

installDom();
cachePreferences(CACHED_AT_BOOT);

// 复刻 `main.tsx` 第 27 行：渲染之前先把缓存贴到 `<html>` 上。
applyPreferences(readCachedPreferences());

const { VIEW_SAVE_DELAY_MS, useAppStore } = await import('./store.ts');

installTimerHarness(VIEW_SAVE_DELAY_MS);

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
  await flushViewSave();
  assert.equal(viewSaves().at(-1)?.update.theme, 'dark');

  useAppStore.getState().setTheme('system');
  await flushViewSave();

  const update = viewSaves().at(-1)?.update;
  assert.ok(update, '应当写了一次视图设置');
  assert.ok('theme' in update, 'theme 字段必须在场 —— 不传等于"别动这一项"，语义完全不同');
  assert.equal(update.theme, null, '跟随系统在契约里就是"没有值"');
  assert.notEqual(update.theme, 'system');
});

test('显式主题按原样写下去', async () => {
  reset();

  useAppStore.getState().setTheme('light');
  await flushViewSave();

  assert.equal(viewSaves().at(-1)?.update.theme, 'light');
});

test('落盘时三样字段一律在场 —— 缺一项在 Rust 那边就是"别动这一项"', async () => {
  reset();

  useAppStore.getState().setFontScale(1.3);
  await flushViewSave();

  const update = viewSaves().at(-1)?.update;
  assert.deepEqual(Object.keys(update ?? {}).sort(), ['fontScale', 'scrollRatio', 'theme']);
  assert.equal(update?.fontScale, 1.3);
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
  await flushViewSave();

  assert.equal(viewSaves().length, 1, '去抖没生效 —— 每改一次就写一次文件');
  assert.equal(viewSaves()[0]?.update.theme, 'light', '写下去的应当是最后那次的状态');
  assert.equal(viewSaves()[0]?.update.fontScale, 1);
});

test('落盘带上当前文档的路径', async () => {
  reset();
  await useAppStore.getState().openPath('/doc/a.md');

  useAppStore.getState().setTheme('dark');
  await flushViewSave();

  assert.equal(viewSaves().at(-1)?.path, '/doc/a.md');
});

test('没有打开的文档时 path 写成空串，而不是省略这次调用', async () => {
  reset();

  useAppStore.getState().setTheme('dark');
  await flushViewSave();

  // Rust 侧靠"path 是不是空串"判断该不该顺手更新 `lastPath`。省略这次调用
  // 等于用户在空窗口里调的字号没被记住。
  assert.equal(viewSaves().length, 1);
  assert.equal(viewSaves()[0]?.path, '');
});

test('落盘失败不打扰用户', async () => {
  reset();
  wire.failures.session_save_view = new Error('磁盘满了');

  useAppStore.getState().setTheme('dark');
  await flushViewSave();

  // 视图设置写不进去不值得打断阅读：既不该弹错误横幅，也不该改状态。
  assert.equal(useAppStore.getState().error, null);
  assert.equal(useAppStore.getState().notice, null);
  assert.equal(useAppStore.getState().status, 'idle');
  // 但内存里的偏好要照改 —— 这一次会话内仍然生效，只是下次启动不记得。
  assert.equal(useAppStore.getState().preferences.theme, 'dark');
});

// ---------------------------------------------------------------------------
// 阅读进度
// ---------------------------------------------------------------------------

test('进度的小抖动不触发写盘（阈值 0.002）', async () => {
  reset();

  useAppStore.getState().setProgress(0.5);
  await flushViewSave();
  assert.equal(viewSaves().length, 1);

  useAppStore.getState().setProgress(0.5 + 0.001);
  await flushViewSave();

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
  wire.argv = snapshotOf('/from-argv.md');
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

  await useAppStore.getState().bootstrap();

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
  wire.argv = snapshotOf('/from-argv.md');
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

test('打开失败时进错误态，并保留错误码与探测到的编码', async () => {
  reset();
  wire.failures.open_document = new MarkdownBuddyError({
    code: 'non_utf8',
    message: '这不是 UTF-8',
    path: '/doc/b.md',
    detected: 'GBK',
  });

  // 先打开一份好文档，再让第二份打开失败 —— 这样"打不开的那一份不许占住文档位"
  // 才是有内容的断言（窗口里本来就什么都没有时，它恒真）。
  await useAppStore.getState().openPath('/doc/a.md');
  await useAppStore.getState().openPath('/doc/b.md');

  const state = useAppStore.getState();
  assert.equal(state.status, 'error', '不能停在 loading —— 用户会一直看着转圈');
  assert.equal(state.error?.code, 'non_utf8');
  assert.equal(state.error?.detected, 'GBK');
  assert.notEqual(state.document?.path, '/doc/b.md', '打不开的那一份不能留在文档位上');

  // App 是靠 `status === 'ready'` 决定渲不渲染正文的（App.tsx §ready）。
  // 这条断言把那个前提钉在这里：错误态下正文不会被渲染出来。
  assert.notEqual(state.status, 'ready');
});

// ---------------------------------------------------------------------------
// 逃生通道：另存为 UTF-8
// ---------------------------------------------------------------------------

test('另存为 UTF-8 时给出带 -utf8 的默认文件名，且不动原文件', async () => {
  reset();
  await useAppStore.getState().openPath('/tmp/报告.md');
  wire.dialogSave = '/tmp/报告-utf8.md';

  await useAppStore.getState().convertToUtf8();

  assert.deepEqual(saveTargetsAsked(), ['/tmp/报告-utf8.md']);
  // 原文件一个字节都不能动 —— 这条通道是"另存一份"，不是"强行覆盖"。
  assert.deepEqual(savedAs(), [{ path: '/tmp/报告.md', target: '/tmp/报告-utf8.md' }]);
  assert.match(useAppStore.getState().notice ?? '', /原始文件未改动/);
  // 当前文档仍然指向原文件（另存为不改"我在读哪一份"）。
  assert.equal(useAppStore.getState().document?.path, '/tmp/报告.md');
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
