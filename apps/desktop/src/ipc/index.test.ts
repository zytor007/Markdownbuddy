/**
 * `ipc/index.ts` 的测试 —— 界面与 Rust 外壳之间唯一的接缝。
 *
 * ## 为什么这一层值得单独测
 *
 * 这里有三段逻辑，写法看起来都对，但**错了都不会报错**，只会在用户面前出洋相：
 *
 * 1. **`toError` 要收下三种形状的 rejection。** Rust 返回的是结构化对象而不是
 *    字符串，天真实现 `String(error)` 得到 `[object Object]` —— 这句话会原样
 *    显示在错误横幅上。
 * 2. **`assetUrl` 里有一段只为 Windows 写的路径处理**（剥掉盘符前那个斜杠，
 *    否则 asset 协议会去找一个叫 `C:` 的目录）。Windows 是本项目的首要平台，
 *    而这段代码此前**一次都没被执行过**。
 * 3. **命令名与参数名是逐字契约。** Tauri 在参数名对不上时只会说"缺少参数"，
 *    不会说哪个参数。所以键名必须被钉住。
 *
 * ## 不需要 jsdom
 *
 * `@tauri-apps/api/core` 只在**调用时**读 `window.__TAURI_INTERNALS__`，
 * 模块顶层不碰 `window`。所以给 `globalThis.window` 装一个手写替身就够了 ——
 * 被测代码一行都不改，也拿不到"这是测试"的信号。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  assetUrl,
  cancelPdfExport,
  CHANGE_EVENT,
  forgetPdfExport,
  isTauri,
  MARKDOWN_EXTENSIONS,
  MarkdownBuddyError,
  onDocumentChanged,
  openDocument,
  pickDocument,
  pickExportTarget,
  pickSaveTarget,
  pdfExportStatus,
  readExportAsset,
  readDocument,
  sessionSaveView,
  startPdfExport,
  toError,
  watchSet,
} from './index.ts';

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

/** `window.__TAURI_INTERNALS__` 的替身：记录调用，不碰真实 WebView。 */
class FakeInternals {
  /** 每次 `convertFileSrc` 收到的**路径**（不是最终 URL）。 */
  readonly converted: string[] = [];
  readonly invocations: { command: string; args: unknown }[] = [];
  /**
   * `transformCallback` 登记过的回调，键是它交回去的 id。
   *
   * 事件订阅要走它：`@tauri-apps/api/event` 的 `listen` 会把处理函数登记成
   * 一个 id 再 `invoke('plugin:event|listen', …)`，后端按那个 id 回调。
   * 替身里照做，于是"订阅了哪个事件"这件事**可以断言**。
   */
  readonly callbacks = new Map<number, (payload: unknown) => void>();
  /** `invoke` 的返回值，按命令名决定。 */
  reply: (command: string, args: unknown) => unknown = () => null;
  /** 置为 true 时 `convertFileSrc` 抛错，用来走 assetUrl 的兜底分支。 */
  failConvert = false;
  private nextCallbackId = 0;

  convertFileSrc(path: string, protocol = 'asset'): string {
    if (this.failConvert) {
      throw new Error('asset protocol unavailable');
    }
    this.converted.push(path);
    return `${protocol}://localhost/${encodeURIComponent(path)}`;
  }

  invoke(command: string, args: unknown): Promise<unknown> {
    this.invocations.push({ command, args });
    return Promise.resolve(this.reply(command, args));
  }

  transformCallback(callback: (payload: unknown) => void): number {
    this.nextCallbackId += 1;
    this.callbacks.set(this.nextCallbackId, callback);
    return this.nextCallbackId;
  }
}

function installTauri(): FakeInternals {
  const internals = new FakeInternals();
  Reflect.set(globalThis, 'window', {
    __TAURI_INTERNALS__: internals,
    // 退订时 `@tauri-apps/api/event` 会先调它。缺了这个对象，退订会变成一个
    // 未处理的 rejection —— 在测试里是噪音，在真机上是一条没人看见的控制台错误。
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  });
  return internals;
}

function uninstallTauri(): void {
  Reflect.deleteProperty(globalThis, 'window');
}

// ---------------------------------------------------------------------------
// isTauri —— 决定"能不能访问文件系统"
// ---------------------------------------------------------------------------

test('裸浏览器（pnpm dev 的预览）里 isTauri 为 false', () => {
  uninstallTauri();
  assert.equal(isTauri(), false);
});

test('有 __TAURI_INTERNALS__ 就是 true —— 判据不能靠别的推测', () => {
  installTauri();
  assert.equal(isTauri(), true);
  uninstallTauri();
});

test('浏览器预览里 window 在、但没有内部对象 —— 这仍然是"不在 Tauri 里"', async () => {
  // 这条才是 isTauri 存在的理由。`pnpm dev` 在真浏览器里跑的时候 window 一直都在，
  // 缺的只是 `__TAURI_INTERNALS__`。判据写成"window 存在不存在"会把它当成桌面应用，
  // 然后界面就永远卡在加载态 —— 而下面那个测试（完全没有 window）根本区分不出这两种
  // 实现：Node 里 window 不存在，两个写法都返回 false。
  Reflect.set(globalThis, 'window', {
    localStorage: { getItem: () => null, setItem: () => undefined },
  });

  assert.equal(isTauri(), false);

  await assert.rejects(
    () => openDocument('/tmp/a.md'),
    (reason: unknown) => {
      assert.ok(reason instanceof MarkdownBuddyError);
      assert.equal(reason.code, 'not_running_in_tauri');
      return true;
    },
  );

  uninstallTauri();
});

test('不在 Tauri 里时给出明确报错，而不是让界面卡在加载态', async () => {
  uninstallTauri();

  await assert.rejects(
    () => openDocument('/tmp/a.md'),
    (reason: unknown) => {
      assert.ok(reason instanceof MarkdownBuddyError, '应该是类型化异常');
      assert.equal(reason.code, 'not_running_in_tauri');
      // 光说"失败了"没用，得告诉人怎么才能跑起来。
      assert.match(reason.message, /pnpm tauri dev/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// toError —— 别让用户看到 "[object Object]"
// ---------------------------------------------------------------------------

test('已经是 MarkdownBuddyError 的原样返回同一个实例', () => {
  const original = new MarkdownBuddyError({
    code: 'non_utf8',
    message: '编码不是 UTF-8',
    path: '/tmp/a.md',
    detected: 'GBK',
  });

  // 必须是同一个实例：重新包一层会把栈和原始上下文丢掉。
  assert.equal(toError(original), original);
});

test('Rust 侧返回的普通对象被收成带 code 的异常', () => {
  const error = toError({
    code: 'non_utf8',
    message: '这个文件不是 UTF-8，自动保存已停用',
    path: '/tmp/a.md',
    detected: 'GBK',
  });

  assert.ok(error instanceof MarkdownBuddyError);
  assert.equal(error.name, 'MarkdownBuddyError');
  assert.equal(error.code, 'non_utf8');
  assert.equal(error.message, '这个文件不是 UTF-8，自动保存已停用');
  assert.equal(error.path, '/tmp/a.md');
  assert.equal(error.detected, 'GBK');
});

test('只有 message 的对象不会被丢成 "[object Object]"', () => {
  // 这条曾是真缺口：原来的判据要求同时有 code 与 message，少一个就落到
  // `String(reason)` 分支 —— 而那正好产出这个模块存在的理由要避免的那句话。
  const error = toError({ message: '插件只告诉了这么一句' });

  assert.equal(error.message, '插件只告诉了这么一句');
  assert.doesNotMatch(error.message, /\[object Object\]/);
  // 没给 code 就退到通用码，而不是变成 undefined。
  assert.equal(error.code, 'ipc_failed');
  // path / detected 的声明类型是 `string | null`；对象里缺字段时必须是 null，
  // 否则 `error.path === null` 这类判断会静默失手。
  assert.equal(error.path, null);
  assert.equal(error.detected, null);
});

test('Error 实例取它的 message', () => {
  const error = toError(new Error('boom'));
  assert.equal(error.code, 'ipc_failed');
  assert.equal(error.message, 'boom');
  assert.equal(error.path, null);
  assert.equal(error.detected, null);
});

test('字符串 / null / undefined 都不会变成 [object Object]', () => {
  const cases: readonly [unknown, string][] = [
    ['disk on fire', 'disk on fire'],
    [null, 'null'],
    [undefined, 'undefined'],
    [42, '42'],
  ];

  for (const [reason, expected] of cases) {
    const error = toError(reason);
    assert.equal(error.code, 'ipc_failed');
    assert.equal(error.message, expected);
    assert.doesNotMatch(error.message, /\[object Object\]/);
  }
});

test('toError 永远返回 MarkdownBuddyError —— 界面只需接一种类型', () => {
  for (const reason of [new Error('x'), 'x', null, undefined, { code: 'a', message: 'b' }, 7]) {
    assert.ok(toError(reason) instanceof MarkdownBuddyError);
  }
});

// ---------------------------------------------------------------------------
// assetUrl —— 本地图片能不能显示，全看这里
// ---------------------------------------------------------------------------

test('已经带协议或指向页内锚点的写法一律不改写', () => {
  const tauri = installTauri();
  const untouched = [
    'https://cdn.example.com/a.png',
    'HTTP://CDN.EXAMPLE.COM/A.PNG',
    'data:image/png;base64,AAAA',
    '//cdn.example.com/a.png',
    '#figure-1',
    'file:///tmp/a.png',
  ];

  for (const src of untouched) {
    assert.equal(assetUrl(src, '/home/u/doc'), src);
  }

  // 一个都不该经过 asset 协议 —— 外链和锚点走了 asset 协议就是坏的。
  assert.deepEqual(tauri.converted, []);
  uninstallTauri();
});

test('相对路径按文档所在目录解析成绝对路径再交给 asset 协议', () => {
  const tauri = installTauri();

  assert.match(assetUrl('img/a.png', '/home/u/doc'), /^asset:\/\//);
  assert.deepEqual(tauri.converted, ['/home/u/doc/img/a.png']);

  uninstallTauri();
});

test('`..` 会被折叠，且不依赖手写的字符串拼接', () => {
  const tauri = installTauri();

  assetUrl('../up.png', '/home/u/doc'); // 上一级
  assetUrl('img/../a.png', '/home/u/doc'); // 同级折返
  assetUrl('a.png', '/home/u/doc/'); // 目录已带尾斜杠

  assert.deepEqual(tauri.converted, [
    '/home/u/up.png',
    '/home/u/doc/a.png',
    '/home/u/doc/a.png',
  ]);

  uninstallTauri();
});

test('Windows：反斜杠目录与盘符前那个斜杠', () => {
  // 这一段此前从没被执行过，而它专为 Windows 而写。两条都要成立：
  //   · 反斜杠路径能被折叠（URL 解析器会把 `\` 当分隔符）
  //   · 盘符前的 `/` 必须剥掉，否则 asset 协议会去找一个叫 `C:` 的目录
  const tauri = installTauri();

  assetUrl('img/a.png', 'C:\\Users\\u\\doc');
  assetUrl('..\\..\\x.png', 'C:\\Users\\u\\doc');
  assetUrl('img/a.png', 'C:/Users/u/doc');

  assert.deepEqual(tauri.converted, [
    'C:/Users/u/doc/img/a.png',
    'C:/Users/x.png',
    'C:/Users/u/doc/img/a.png',
  ]);

  uninstallTauri();
});

test('POSIX 绝对目录的前导斜杠不能被误剥掉', () => {
  // 上面那条剥盘符的逻辑只该命中 `/[A-Za-z]:`，不能顺手吃掉 `/home`。
  const tauri = installTauri();
  assetUrl('a.png', '/home/u/doc');
  assert.deepEqual(tauri.converted, ['/home/u/doc/a.png']);
  uninstallTauri();
});

test('中文文件名与空格都要还原成真实路径', () => {
  const tauri = installTauri();

  assetUrl('a b c.png', '/home/u/doc');
  assetUrl('图/封面.png', '/home/u/doc');

  assert.deepEqual(tauri.converted, [
    '/home/u/doc/a b c.png',
    '/home/u/doc/图/封面.png',
  ]);

  uninstallTauri();
});

test('文件名里有字面量 % 时，仍然要拿到 asset 地址', () => {
  // 这是一个真缺口：`decodeURIComponent` 遇到不合法的转义序列会抛 URIError
  // （`100%` 里的 `%` 后面不是两位十六进制）。原来的实现把整个 try 包住，
  // 于是一次解码失败就把**已经解析好的路径**一起丢掉、退回原始相对路径 ——
  // WebView 去加载一个相对于页面而非文件的地址，图片静默消失。
  // 而 URL 解析器本身会原样保留这个 `%`，所以这条路本该走通。
  const tauri = installTauri();

  const url = assetUrl('完成度100%.png', '/home/u/doc');

  assert.match(url, /^asset:\/\//, '退回相对路径 = 图片加载不到，而且没有任何报错');
  assert.deepEqual(tauri.converted, ['/home/u/doc/完成度100%.png']);

  uninstallTauri();
});

test('asset 协议不可用时原样返回，不让整篇文档渲染失败', () => {
  const tauri = installTauri();
  tauri.failConvert = true;

  assert.equal(assetUrl('img/a.png', '/home/u/doc'), 'img/a.png');

  uninstallTauri();
});

// ---------------------------------------------------------------------------
// 命令名与参数名 —— 逐字契约
// ---------------------------------------------------------------------------

test('命令名与参数名逐字固定，改了只会有这一处报错', async () => {
  const tauri = installTauri();
  tauri.reply = () => null;

  await openDocument('/tmp/a.md');
  await sessionSaveView('/tmp/a.md', { theme: null, fontScale: 1.25, scrollRatio: 0.5 });

  assert.deepEqual(
    tauri.invocations.map((call) => call.command),
    ['open_document', 'session_save_view'],
  );

  assert.deepEqual(tauri.invocations[0]?.args, { path: '/tmp/a.md' });

  // 第二个参数的键名必须是 `update`（Rust 侧就叫这个）。写成别的，Tauri 只会
  // 报"缺少参数"，不会说是哪一个。
  assert.deepEqual(tauri.invocations[1]?.args, {
    path: '/tmp/a.md',
    update: { theme: null, fontScale: 1.25, scrollRatio: 0.5 },
  });

  uninstallTauri();
});

test('PDF job 的启动、轮询、取消和释放使用同一组命令与驼峰参数', async () => {
  const tauri = installTauri();
  tauri.reply = (command) => {
    if (command === 'start_pdf_export') {
      return { jobId: 'pdf-1' };
    }
    if (command === 'pdf_export_status') {
      return {
        jobId: 'pdf-1',
        phase: 'complete',
        percent: 100,
        done: true,
        cancelling: false,
        outputPath: '/tmp/note.pdf',
        bytesWritten: 123,
        engineFromCache: true,
        errorCode: null,
        errorMessage: null,
      };
    }
    return null;
  };

  const request = {
    sourcePath: '/tmp/note.md',
    outputPath: '/tmp/note.pdf',
    revision: '',
    typstSource: '= 中文\n',
    assets: [{ sourcePath: '/tmp/image.png', relativePath: 'assets/0-image.png' }],
  };
  assert.deepEqual(await startPdfExport(request), { jobId: 'pdf-1' });
  assert.equal((await pdfExportStatus('pdf-1')).phase, 'complete');
  await cancelPdfExport('pdf-1');
  await forgetPdfExport('pdf-1');

  assert.deepEqual(
    tauri.invocations.map((call) => call.command),
    ['start_pdf_export', 'pdf_export_status', 'cancel_pdf_export', 'forget_pdf_export'],
  );
  assert.deepEqual(tauri.invocations[0]?.args, { request });
  assert.deepEqual(tauri.invocations[1]?.args, { jobId: 'pdf-1' });
  assert.deepEqual(tauri.invocations[2]?.args, { jobId: 'pdf-1' });
  assert.deepEqual(tauri.invocations[3]?.args, { jobId: 'pdf-1' });
  uninstallTauri();
});

test('导出资源读取使用源文档路径和目标路径，并还原为 Uint8Array', async () => {
  const tauri = installTauri();
  tauri.reply = (command) => command === 'read_export_asset' ? [60, 115, 118, 103, 62] : null;

  const bytes = await readExportAsset('/tmp/docs/image.svg', '/tmp/docs/note.md');

  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [60, 115, 118, 103, 62]);
  assert.deepEqual(tauri.invocations, [
    {
      command: 'read_export_asset',
      args: { targetPath: '/tmp/docs/image.svg', sourcePath: '/tmp/docs/note.md' },
    },
  ]);
  uninstallTauri();
});

test('PDF 保存框只允许 .pdf，并把取消原样交回 null', async () => {
  const tauri = installTauri();
  tauri.reply = () => '/tmp/note.pdf';

  assert.equal(await pickExportTarget('/tmp/note.pdf', 'pdf'), '/tmp/note.pdf');
  const save = tauri.invocations.find((call) => call.command === 'plugin:dialog|save');
  assert.deepEqual(save?.args, {
    options: {
      defaultPath: '/tmp/note.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    },
  });

  tauri.reply = () => null;
  assert.equal(await pickExportTarget('/tmp/note.pdf', 'pdf'), null);
  uninstallTauri();
});

test('返回值原样透传，不吞掉也不二次包装', async () => {
  const tauri = installTauri();
  const snapshot = { path: '/tmp/a.md', directory: '/tmp', text: '# hi' };
  tauri.reply = () => snapshot;

  assert.equal(await openDocument('/tmp/a.md'), snapshot);

  uninstallTauri();
});

// ---------------------------------------------------------------------------
// 原生对话框
// ---------------------------------------------------------------------------

test('对话框返回数组时不会被当成路径（multiple:false 的理论保证挡一下）', async () => {
  const tauri = installTauri();
  tauri.reply = () => ['/tmp/a.md', '/tmp/b.md'];

  assert.equal(await pickDocument(), null);

  uninstallTauri();
});

test('用户取消时返回 null —— 这是"取消"而不是"失败"', async () => {
  const tauri = installTauri();
  tauri.reply = () => null;

  assert.equal(await pickDocument(), null);
  assert.equal(await pickSaveTarget('/tmp/a.md'), null);

  uninstallTauri();
});

test('选中文件时返回那个路径', async () => {
  const tauri = installTauri();
  tauri.reply = () => '/tmp/picked.md';

  assert.equal(await pickDocument(), '/tmp/picked.md');
  assert.equal(await pickSaveTarget('/tmp/a.md'), '/tmp/picked.md');

  uninstallTauri();
});

// ---------------------------------------------------------------------------
// 与 tauri.conf.json 的一致性
// ---------------------------------------------------------------------------

test('对话框的扩展名列表与 tauri.conf.json 的 fileAssociations 一致', () => {
  // 两处列表说的是同一件事："哪些文件算 Markdown"。对不上不会有任何症状 ——
  // 只是"双击能打开、但对话框里挑不到"（或反过来）。
  const config = JSON.parse(
    readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  ) as { bundle?: { fileAssociations?: { ext?: string[] }[] } };

  const declared = (config.bundle?.fileAssociations ?? []).flatMap(
    (association) => association.ext ?? [],
  );

  assert.ok(declared.length > 0, 'tauri.conf.json 里应当有 fileAssociations');
  assert.deepEqual([...MARKDOWN_EXTENSIONS].sort(), [...declared].sort());
});

test('Tauri CSP 允许导出读取 asset:// 本地资源', () => {
  const config = JSON.parse(
    readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  ) as { app?: { security?: { csp?: string } } };
  const csp = config.app?.security?.csp ?? '';

  assert.match(
    csp,
    /connect-src[^;]*\basset:/,
    'connect-src 必须放行 asset:，导出资源读取才不会被 WebView CSP 拦截',
  );
});

// ---------------------------------------------------------------------------
// 文件监听（T9e）
// ---------------------------------------------------------------------------

test('readDocument 与 openDocument 走两条不同的命令', async () => {
  const tauri = installTauri();
  tauri.reply = () => null;

  await readDocument('/tmp/a.md');
  await openDocument('/tmp/a.md');

  assert.deepEqual(
    tauri.invocations.map((call) => call.command),
    ['read_document', 'open_document'],
    '两条命令的副作用不同（记不记最近文件、放不放行 asset 目录），不能合并成一条',
  );
  assert.deepEqual(tauri.invocations[0]?.args, { path: '/tmp/a.md' });

  uninstallTauri();
});

test('watchSet 传的是 paths，空数组也是合法调用', async () => {
  const tauri = installTauri();
  tauri.reply = () => null;

  await watchSet(['/tmp/a.md', '/tmp/b.md'], []);
  await watchSet([], ['/data/cloud', '/srv/team']);

  assert.deepEqual(
    tauri.invocations.map((call) => call.command),
    ['watch_set', 'watch_set'],
  );
  assert.deepEqual(tauri.invocations[0]?.args, {
    paths: ['/tmp/a.md', '/tmp/b.md'],
    syncDirs: [],
  });
  assert.deepEqual(
    tauri.invocations[1]?.args,
    // ⚠️ `syncDirs` 必须**每一次**都传：少了它 Rust 侧会按"用户没有自定义目录"
    // 处理，于是用户在设置里加的那个网盘目录会被当成普通目录、走回会漏事件的 watcher。
    { paths: [], syncDirs: ['/data/cloud', '/srv/team'] },
    '空数组表示"现在没有打开的文件"—— 不是错误',
  );

  uninstallTauri();
});

test('事件名与 Rust 侧的常量逐字一致', () => {
  // 两边都是裸字符串，写错一个字**不会有任何编译错误** ——
  // 症状是"事件永远收不到"，也就是整个外部变更检测静默失效。
  const source = readFileSync(new URL('../../src-tauri/src/watch.rs', import.meta.url), 'utf8');

  assert.match(source, /pub const CHANGE_EVENT: &str = "document:changed";/);
  assert.equal(CHANGE_EVENT, 'document:changed');
});

test('导出结果的打开与定位命令已进入 Tauri capability 且限制在用户目录', () => {
  const capability = JSON.parse(
    readFileSync(new URL('../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'),
  ) as { permissions?: unknown[] };
  const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  assert.ok(Array.isArray(capability.permissions));
  assert.match(index, /requireTauri\('opener\.open_path'\)/);
  assert.match(index, /requireTauri\('opener\.reveal_item_in_dir'\)/);
  assert.ok(capability.permissions.includes('opener:allow-reveal-item-in-dir'));
  const openPath = capability.permissions.find(
    (permission): permission is { identifier: string; allow?: unknown[] } =>
      typeof permission === 'object' && permission !== null &&
      (permission as { identifier?: unknown }).identifier === 'opener:allow-open-path',
  );
  assert.deepEqual(openPath?.allow, [{ path: '$HOME/**' }]);
});

test('⚠️ TS 侧发的命令与 lib.rs 注册的命令**一一对应**（两份都从源码里抠）', () => {
  // ⚠️ 这条判据以前是一张**手抄的名单**，只列了当时新加的那几条命令。于是
  // "这一批新加了一条命令、却忘了注册"照样绿 —— 名单里根本没有它。本批的
  // `ensure_sample` 就是照这个形状漏掉的那一条（工作约定 19：清单要由脚本复算，
  // 不要手数）。
  //
  // 忘了注册的症状是运行时"命令不存在"，而编译、类型检查、其他测试全绿。
  const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  const lib = readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8');

  /** 抠出第一个捕获组。抠不到就**报错**，不是静默交回空串。 */
  const captures = (source: string, pattern: RegExp): string[] =>
    [...source.matchAll(pattern)].map((match) => {
      const value = match[1];
      assert.ok(value !== undefined, `前置自检：${String(pattern)} 没抠到捕获组`);
      return value;
    });

  // 真源取**真正发出去的那一下**（`invoke(...)`），不是注释、也不是声明。
  const invoked = captures(index, /invoke(?:<[^>]*>)?\('([^']+)'/g);
  // 插件命令（`dialog.open` / `opener.open_path`）由各自的插件注册，不进
  // `generate_handler![]` —— 按"名字里带点"区分，不按前缀白名单（白名单会漏）。
  const commands = [...new Set(invoked)].filter((name) => !name.includes('.'));
  // 只认 `ipc::<模块>::<命令>,` 这一种形状：`ipc::pdf::PdfJobs::default()` 那类
  // 构造调用后面跟的是 `::`，抠不下来。
  const registered = [...new Set(captures(lib, /ipc::\w+::(\w+)\s*,/g))];

  // 夹具自检：两份都抠不出东西的话，下面两条断言是空对空。
  assert.ok(commands.length >= 15, `从 ipc/index.ts 抠出的命令太少（实得 ${commands.length} 个）`);
  assert.ok(registered.length >= 15, `从 lib.rs 抠出的注册太少（实得 ${registered.length} 个）`);

  const missing = commands.filter((name) => !registered.includes(name));
  assert.deepEqual(missing, [], `TS 在用、lib.rs 没注册：${missing.join(', ')}`);

  // 反方向也要报：注册了却没人调用是**死掉的攻击面**，而它同样不报错。
  const orphan = registered.filter((name) => !commands.includes(name));
  assert.deepEqual(orphan, [], `lib.rs 注册了、TS 没在用：${orphan.join(', ')}`);

  // `requireTauri('x')` 是裸浏览器里的"点名报错"那一条 —— 它点错名字的话，
  // 报出来的错会指向一条根本不存在的命令。
  const guarded = [...new Set(captures(index, /requireTauri\('([^']+)'\)/g))];
  const unguarded = commands.filter((name) => !guarded.includes(name));
  assert.deepEqual(unguarded, [], `这些命令没有 requireTauri 守卫：${unguarded.join(', ')}`);
});

test('裸浏览器里订阅监听不抛错 —— 预览环境没有文件系统，那不是错误', () => {
  uninstallTauri();

  const dispose = onDocumentChanged(() => {
    throw new Error('裸浏览器里不该收到事件');
  });

  assert.equal(typeof dispose, 'function');
  assert.doesNotThrow(() => dispose());
});

test('订阅的正是那个事件，payload.paths 被原样交出来', async () => {
  const tauri = installTauri();
  tauri.reply = () => 7;

  const seen: (readonly string[])[] = [];
  const dispose = onDocumentChanged((paths) => seen.push(paths));

  // 订阅是异步建立的（`listen` 返回 Promise）。
  await new Promise((resolve) => setTimeout(resolve, 0));

  const subscribe = tauri.invocations.find((call) => call.command === 'plugin:event|listen');
  assert.ok(subscribe, '应当发起了一次事件订阅');

  const args = subscribe.args as { event: string; handler: number };
  assert.equal(args.event, 'document:changed');

  tauri.callbacks.get(args.handler)?.({
    event: 'document:changed',
    id: 1,
    payload: { paths: ['/tmp/a.md'] },
  });

  assert.deepEqual(seen, [['/tmp/a.md']]);

  dispose();
  uninstallTauri();
});

test('订阅还没建立就退订 —— 退订必须仍然生效', async () => {
  // StrictMode 下必然发生：effect 跑一遍、立刻清理、再跑一遍。
  // 不退的话会留下一个引用着旧 store 的监听器，而它是**看不见**的 ——
  // 症状是"文件变了，横幅弹两次"。
  const tauri = installTauri();
  let settle: ((id: number) => void) | undefined;
  tauri.reply = (command) =>
    command === 'plugin:event|listen'
      ? new Promise<number>((resolve) => {
          settle = resolve;
        })
      : null;

  const dispose = onDocumentChanged(() => undefined);
  dispose();

  const settleNow = settle;
  assert.ok(settleNow !== undefined, '订阅应当已经发出去了，只是还没回来');
  settleNow(3);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(
    tauri.invocations.some((call) => call.command === 'plugin:event|unlisten'),
    '订阅建立之后必须立刻退订',
  );

  uninstallTauri();
});

test('literal directory punctuation survives relative image URL decoding', () => {
  const tauri = installTauri();
  try {
    assetUrl('media/封面%20%231.svg?size=2#pic', '/tmp/文稿 #1 %20');
    assetUrl('封面%20%231.svg', 'C:\\文稿 #1 %20\\');
    assetUrl('图.png', '/notes?/2026');
    assert.deepEqual(tauri.converted, [
      '/tmp/文稿 #1 %20/media/封面 #1.svg',
      'C:/文稿 #1 %20/封面 #1.svg',
      '/notes?/2026/图.png',
    ]);
  } finally {
    uninstallTauri();
  }
});
