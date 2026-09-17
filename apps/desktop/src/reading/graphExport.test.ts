/**
 * Viewer 那三项**要宿主能力**的动作的应用层接线测试 —— 导出 / 全屏 / 复制源码。
 *
 * ## 这一层要守的是什么
 *
 * `md-render` 那边（`graph/viewer.test.ts`）已经验过"哪个按钮调哪个动作、点下去
 * 交给宿主的是什么"。这里验的是**另一件事**：宿主真的把这件事做对了吗 ——
 * 而这条路上的每一处错法都是静默的：
 *
 * | 错法 | 界面上长什么样 |
 * |---|---|
 * | SVG 也走光栅化 | 导出的矢量图变成位图（发虚、变大），而文件照样存下来 |
 * | PNG 忘了用 `request.raster`（2x） | 高分屏上导出的图发虚，没人会为此报 bug |
 * | 光栅化失败时抛出 | `void` 调用它 ⇒ 没人认领的 rejection，控制台一行红字，用户看不到任何反馈 |
 * | 剪贴板缺失时仍建按钮 | 一个点了没反应的按钮，与"功能坏了"分不开 |
 * | 全屏不看 `requestFullscreen` 在不在 | 部分 WebView 上是一次 `TypeError` |
 * | `revokeObjectURL` 收得太早 | **一个 0 字节的文件**，而下载"成功了" |
 *
 * 每一条都不报错，所以每一条都得有一条断言。
 *
 * ## PNG 2x 的边界（本批的已知缺口）
 *
 * 光栅化那一步（`rasterizeGraph`）要真 `Image` + 真 `canvas`，裸 Node 里一个都
 * 没有 —— 它列在 `docs/04` §2.3 的"真机验收项"里，**不算完成**。
 * 但"**决定**画布多大"的那一半是纯函数（`md-render` 的 `graphRasterSize`），
 * 而"有没有把那个尺寸交给光栅化"是这一层的判据 —— 两条都在自动化里。
 *
 * 存盘那一步（`downloadGraphBlob`）**在**自动化里：它的成员只有
 * `document.createElement` / `URL.createObjectURL` / `setTimeout`，都能打桩
 * （见 `test-globals.ts` 的 `stubDownload`）。唯一没被自动化覆盖的只剩
 * `rasterizeGraph` 自己。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_EXPORT_FORMATS,
  GRAPH_EXPORT_MIME,
  graphExportRequest,
  type GraphExportRequest,
} from '@markdownbuddy/md-render';

import { CLIPBOARD } from './clipboard.ts';
import { downloadGraphBlob, graphViewerActions, type GraphExportHost } from './graphExport.ts';
import { stubDownload } from './test-globals.ts';

/** 一份产物与它的固有尺寸。内容形状无所谓 —— 这一层不做解析。 */
const SVG = '<svg viewBox="0 0 800 360"><path d="M0 0" /></svg>';
const CONTENT = { width: 800, height: 360 };

/** 一个固定时刻 —— 文件名断言要逐字符。2026-09-16 13:05:07（本地时间）。 */
const AT = new Date(2026, 8, 16, 13, 5, 7);

/** 一份按格式算好的导出请求（**不手写**：口径在 `md-render` 的 `export.ts` 里）。 */
function request(format: 'svg' | 'png'): GraphExportRequest {
  return graphExportRequest({ svg: SVG, content: CONTENT }, format, AT);
}

/** 一个记录调用的宿主。三项能力都可以换成替身。 */
interface HostSpy {
  readonly host: GraphExportHost;
  /** `download` 收到的每一对 (blob, filename)。 */
  readonly saved: readonly { readonly blob: Blob; readonly filename: string }[];
  /** `rasterize` 收到的每一次 (svg, size)。 */
  readonly rasterized: readonly { readonly svg: string; readonly size: { width: number; height: number } }[];
}

/**
 * 造一个宿主替身。
 *
 * `rasterize` 默认交回一个"像 PNG"的 blob —— 具体内容无所谓，判据是"谁把它存下来的"。
 */
function hostSpy(options: {
  readonly rasterize?: (svg: string, size: { width: number; height: number }) => Promise<Blob | null>;
} = {}): HostSpy {
  const saved: { blob: Blob; filename: string }[] = [];
  const rasterized: { svg: string; size: { width: number; height: number } }[] = [];

  const host: GraphExportHost = {
    rasterize: (svg, size) => {
      rasterized.push({ svg, size });
      return (options.rasterize ?? (() => Promise.resolve(new Blob([svg], { type: 'image/png' }))))(svg, size);
    },
    download: (blob, filename) => {
      saved.push({ blob, filename });
    },
  };

  return { host, saved, rasterized };
}

/**
 * 等一个任务。
 *
 * 收 `setTimeout(…, 0)` 排下的东西，也收 unhandled rejection。
 */
async function nextTask(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * 跑一段代码，收集它留下的**没人认领的 rejection**。
 *
 * 为什么需要它：`exportPng` / 剪贴板 / 全屏这三处都是 `void` 调用的（没有调用方
 * 接得住），所以"忘了 `.catch`"的症状是控制台里一行红字 —— 而**测试进程里
 * `node --test` 会把它算成失败**，只是失败在**另一个**用例名下，看着像别的问题。
 * 显式收一次之后，断言写在**这一条**用例里。
 *
 * 装了监听器就关掉了 Node 的默认行为（进程崩溃），这正是我们要的：先记下来，
 * 再自己断言。
 */
async function unhandledRejectionsFrom(run: () => void): Promise<readonly unknown[]> {
  const seen: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    run();
    // 一个任务之后才判：unhandled rejection 是在"微任务清空之后"才被认定的。
    await nextTask();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  return seen;
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：宿主替身一开始什么都没收到，且两份请求的格式与倍率不同', () => {
  const spy = hostSpy();

  assert.deepEqual(spy.saved, []);
  assert.deepEqual(spy.rasterized, []);

  // 前提：这条用例里 `request('svg')` 与 `request('png')` 必须**真的**不一样，
  // 否则下面那些"按格式走哪条路"的断言等于什么都没验。
  assert.equal(request('svg').scale, 1);
  assert.equal(request('png').scale, 2);
  assert.notEqual(request('svg').filename, request('png').filename);
  assert.deepEqual(GRAPH_EXPORT_FORMATS, ['svg', 'png'], '格式表的顺序变了，下面的顺序断言要跟着改');
});

test('夹具自检：`stubDownload` 造出来的锚能记下 href / 点击 / 挂载', () => {
  const download = stubDownload();
  try {
    const url = URL.createObjectURL(new Blob(['x'], { type: 'image/png' }));
    assert.deepEqual(download.created, [url], 'createObjectURL 没被记下来');
    URL.revokeObjectURL(url);
    assert.deepEqual(download.revoked, [url], 'revokeObjectURL 没被记下来');
  } finally {
    download.restore();
  }
});

// ---------------------------------------------------------------------------
// 导出：两种格式走的是两条路
// ---------------------------------------------------------------------------

test('导出 SVG：**不过光栅化**，直接把产物字符串存下来', () => {
  // 反向断言是这一条的重点：矢量图走位图那条路只会损失精度，而且多一次解码
  // —— 而"导出的图变模糊了"没有人会当成 bug 报上来。
  const spy = hostSpy();
  const actions = graphViewerActions(spy.host);

  actions.export?.run(request('svg'));

  assert.deepEqual(spy.rasterized, [], 'SVG 走了光栅化 —— 矢量图不该经过画布');
  assert.equal(spy.saved.length, 1, 'SVG 没被存下来');
  assert.equal(spy.saved[0]?.blob.type, GRAPH_EXPORT_MIME.svg);
  assert.equal(spy.saved[0]?.filename, request('svg').filename);
});

test('导出 PNG：尺寸用的是 `request.raster`（2x），存下来的是光栅化交回的那个 blob', async () => {
  // 尺寸这条是这一层的载荷性判据：光栅化**不做乘法**（见 `rasterizeGraph` 的注），
  // 所以"忘了乘 2"只会表现为"导出的图发虚"—— 没有任何报错。
  const marker = new Blob(['PNG'], { type: 'image/png' });
  const spy = hostSpy({ rasterize: () => Promise.resolve(marker) });
  const actions = graphViewerActions(spy.host);

  actions.export?.run(request('png'));
  await nextTask();

  assert.equal(spy.rasterized.length, 1, 'PNG 没走光栅化');
  assert.equal(spy.rasterized[0]?.svg, SVG, '光栅化拿到的不是这一份产物字符串');
  assert.deepEqual(
    spy.rasterized[0]?.size,
    request('png').raster,
    '交给光栅化的不是 2x 的画布尺寸',
  );
  assert.equal(spy.saved.length, 1);
  assert.equal(spy.saved[0]?.blob, marker, '存下来的不是光栅化交回的那个 blob');
  assert.equal(spy.saved[0]?.filename, request('png').filename);
});

test('导出 PNG：光栅化交回 `null`（这个环境没有画布）时**不下载**，也不抛', async () => {
  const spy = hostSpy({ rasterize: () => Promise.resolve(null) });
  const actions = graphViewerActions(spy.host);

  const rejections = await unhandledRejectionsFrom(() => {
    actions.export?.run(request('png'));
  });

  assert.deepEqual(rejections, [], '失败路径留下了没人认领的 rejection');
  assert.deepEqual(spy.saved, [], '光栅化没成功却还是存了一个文件');
});

test('导出 PNG：光栅化**抛**（产物解码不了）时同样不下载、不抛', async () => {
  const spy = hostSpy({ rasterize: () => Promise.reject(new Error('SVG 解码失败')) });
  const actions = graphViewerActions(spy.host);

  const rejections = await unhandledRejectionsFrom(() => {
    actions.export?.run(request('png'));
  });

  assert.deepEqual(rejections, [], '失败路径留下了没人认领的 rejection');
  assert.deepEqual(spy.saved, [], '光栅化抛了却还是存了一个文件');
});

test('导出：格式表与两种文案都注进去了（文案是应用层的 T12 i18n 债）', () => {
  const spy = hostSpy();
  const actions = graphViewerActions(spy.host);

  assert.deepEqual(actions.export?.formats, GRAPH_EXPORT_FORMATS);
  // 两个键都要有：`GraphViewerActions` 的注写了"少一个键会静默少一个按钮"，
  // 而这里能验的是"这一份实现没少写"。
  assert.deepEqual(Object.keys(actions.export?.labels ?? {}).sort(), [...GRAPH_EXPORT_FORMATS].sort());
  for (const label of Object.values(actions.export?.labels ?? {})) {
    assert.notEqual(label, '', '有格式的文案是空串 —— 会建出一个空按钮');
  }
});

// ---------------------------------------------------------------------------
// 全屏
// ---------------------------------------------------------------------------

test('全屏：遮罩上没有 `requestFullscreen` 时什么都不做（部分 WebView 就是这样）', () => {
  // 直接调的话是一次 `TypeError`，而它会从按钮的点击监听里飞出去 ——
  // 用户只会以为是自己没点中。
  const actions = graphViewerActions({});

  assert.doesNotThrow(() => {
    actions.fullscreen?.run({} as unknown as Element);
  });
});

test('全屏：调的是**遮罩自己**的 `requestFullscreen`（不是全局的 `document`）', () => {
  // 全屏对象搞错的话，整个页面（含工具条）会全屏 —— 而工具条正是"放大看这张图"
  // 时要用的东西。`this` 也要对：真机上它必须绑在元素上。
  const seen: unknown[] = [];
  const element = {
    requestFullscreen(this: unknown): Promise<void> {
      seen.push(this);
      return Promise.resolve();
    },
  };
  const actions = graphViewerActions({});

  actions.fullscreen?.run(element as unknown as Element);

  assert.equal(seen.length, 1, '没调 requestFullscreen');
  assert.equal(seen[0], element, 'requestFullscreen 的 this 不是遮罩 —— 真机上会抛 Illegal invocation');
});

test('全屏：平台拒绝（不在用户手势里 / 用户按了 Esc）时不留下没人认领的 rejection', async () => {
  const element = {
    requestFullscreen: (): Promise<void> => Promise.reject(new Error('拒绝')),
  };
  const actions = graphViewerActions({});

  const rejections = await unhandledRejectionsFrom(() => {
    actions.fullscreen?.run(element as unknown as Element);
  });

  assert.deepEqual(rejections, [], '"平台拒绝"被当成了程序错误');
});

// ---------------------------------------------------------------------------
// 复制源码
// ---------------------------------------------------------------------------

test('复制源码：给了剪贴板就出按钮，写进去的是**产物字符串**', async () => {
  const written: string[] = [];
  const actions = graphViewerActions({
    clipboard: {
      writeText: (text: string) => {
        written.push(text);
        return Promise.resolve();
      },
    },
  });

  assert.notEqual(actions.copySource, undefined, '给了剪贴板却没出复制按钮');
  actions.copySource?.run(SVG);
  await nextTask();

  assert.deepEqual(written, [SVG]);
});

test('复制源码：剪贴板缺失时**一个键都没有**（不是"给一个总是失败的实现"）', () => {
  // 反向断言。`CLIPBOARD` 是模块级常量（`clipboard.ts` 在 import 那一刻读
  // `globalThis.navigator`），所以"这台机器有没有剪贴板"在这一层只判一次。
  // 前置自检放在前面：裸 Node 的 `navigator` 没有 `clipboard`，于是这里是
  // `undefined` —— 真变成有的话，这条用例的**前提**就变了，要显式改。
  assert.equal(CLIPBOARD, undefined, '前置自检：这个进程里居然有剪贴板 —— 这条用例的前提变了');

  const actions = graphViewerActions({});

  assert.equal(
    Object.prototype.hasOwnProperty.call(actions, 'copySource'),
    false,
    '没有剪贴板却给出了 copySource —— 界面上会多一个点了没反应的按钮',
  );
});

test('复制源码：写剪贴板被拒（用户没授权 / 文档不在前台）时不留下没人认领的 rejection', async () => {
  const actions = graphViewerActions({
    clipboard: { writeText: () => Promise.reject(new Error('没授权')) },
  });

  const rejections = await unhandledRejectionsFrom(() => {
    actions.copySource?.run(SVG);
  });

  assert.deepEqual(rejections, [], '剪贴板被拒被当成了程序错误');
});

// ---------------------------------------------------------------------------
// 存盘（`downloadGraphBlob`）—— 唯一一个"真实现"在自动化里能跑通的部分
// ---------------------------------------------------------------------------

test('存盘：造一个 `<a download>`，挂进 body、点一次、再摘掉', async () => {
  const download = stubDownload();
  try {
    const blob = new Blob([SVG], { type: GRAPH_EXPORT_MIME.svg });

    downloadGraphBlob(blob, 'markdownbuddy-graph-20260916-130507.svg');

    assert.equal(download.anchors.length, 1, '没造锚');
    const live = download.anchors[0];
    assert.notEqual(live, undefined);
    assert.deepEqual(download.created.length, 1, '没申请下载地址');
    assert.equal(live?.href, download.created[0], '锚指向的不是刚申请的地址');
    assert.equal(live?.download, 'markdownbuddy-graph-20260916-130507.svg', '文件名没落到 download 上');
    assert.equal(live?.rel, 'noopener');
    assert.equal(live?.style.display, 'none', '锚没藏起来 —— 某些 WebView 会在页面上闪一下');
    assert.equal(live?.clicks, 1, '没点它 —— 点了才有下载');
    assert.equal(download.attached, 0, '点完没摘掉 —— 它会一直挂在 body 上');
    assert.equal(download.blobAt(live?.href ?? '')?.type, GRAPH_EXPORT_MIME.svg, '交给下载的不是这一份 blob');
    assert.deepEqual(download.revoked, [], '点完当场就把地址收了 —— 那是下一条用例的判据');

    // ⚠️ **必须在这里把那个定时器落掉**（而不是留给下一条用例）。
    //
    // `downloadGraphBlob` 排了一个 `setTimeout(…, 0)` 去收地址；不在这里等它，
    // 它就会在下一条用例的 `await` 里才跑，而那时全局 `URL` 已经是**下一条的桩**
    // —— 于是下一条会看到"多收了一个地址"，红在一条完全无关的断言上。
    // （第一版就是这样：两条桩的地址都从 0 数，泄漏被"两边都是 `blob:stub/0`"
    // 掩盖了，症状是"同一个地址收了两遍"。）
    await nextTask();
  } finally {
    download.restore();
  }
});

test('存盘：`revokeObjectURL` **推迟一个任务**（当场收会得到一个 0 字节的文件）', async () => {
  // 这是这一段唯一**会静默错**的地方：`click()` 之后立刻收，浏览器可能还没开始
  // 读那个地址 —— 结果是一个 0 字节的文件，而下载动作本身"成功了"
  // （文件名、进度条、完成提示都正常）。所以判据必须是"那一刻收没收"，
  // 而不是"最后收没收"。
  const download = stubDownload();
  try {
    downloadGraphBlob(new Blob([SVG], { type: GRAPH_EXPORT_MIME.svg }), 'a.svg');

    assert.deepEqual(download.revoked, [], '点完当场就把地址收了 —— 下载会得到一个 0 字节的文件');

    await nextTask();

    assert.deepEqual(
      download.revoked,
      [...download.created],
      '推迟之后没把地址收掉 —— 每一份导出都漏一个 blob 在内存里',
    );
  } finally {
    download.restore();
  }
});
