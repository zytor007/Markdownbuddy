/**
 * Viewer 工具条上那三个**要宿主能力**的动作 —— 全屏 / 导出 / 复制源码。
 *
 * ## 为什么单独一个文件，而不是塞进 `graphViewer.ts`
 *
 * 因为这三件事与"Viewer 怎么摆、文案是什么"没有关系：它们要的是 `Blob`、
 * `URL.createObjectURL`、`canvas`、`navigator.clipboard` —— 都是**宿主**的东西。
 * 与 `svg.ts`（第八条边界的真实现）、`media.ts`（媒体查询）同一种分工：
 * `md-render` 只认注入进来的接口，真实现按能力分文件放在应用层。
 *
 * ## 为什么这些动作是**注入**给 Viewer 的（红线 14）
 *
 * `md-render` 的运行时依赖是零，它不认识 `canvas`。所以 §4.5 那张工具条上的八项里，
 * 后四项要由应用层回答"这台机器能不能做"。做不到就**不出按钮** ——
 * 一个点了没反应的按钮在界面上与"功能坏了"分不开。
 *
 * ## ⚠️ PNG 2x 这一条**本机没有自动化判据**
 *
 * 真实现要 `new Image()` + `canvas.getContext('2d')` + `canvas.toBlob()`，而
 * 裸 Node 里一个都没有。所以：
 *
 * * 可以自动测的那部分已经**抽走**了 —— 画布尺寸在 `graph/export.ts` 的
 *   `graphRasterSize` 里（纯函数，"忘乘倍率"是它的判据）；
 * * 这一层的两个宿主能力（`rasterize` / `download`）**都是注入的**，于是测试能
 *   注入替身断言"PNG 走的是光栅化那条路、拿到的尺寸是 2x"；
 * * **剩下唯一没被测的就是 `rasterizeGraph` 自己**（真 `Image` + 真 canvas）。
 *   它列在 `docs/04` §2.3 的"真机验收项"里，**不算完成**。
 */

import { MESSAGE_KEYS, GRAPH_EXPORT_FORMATS, GRAPH_EXPORT_MIME, type ClipboardWriter, type GraphExportRequest, type GraphSize, type GraphViewerActions } from '@markdownbuddy/md-render';

import { CLIPBOARD } from './clipboard.ts';

import { t } from '../locales/i18n.ts';
/**
 * 把一份产物存成文件。
 *
 * ⚠️ `URL.revokeObjectURL` **不能**在 `click()` 之后立刻调：那一刻浏览器可能还没
 * 开始读那个 URL，结果是**一个 0 字节的文件** —— 而下载动作本身"成功了"
 * （文件名、进度条、完成提示都正常）。推迟一个任务再收。
 *
 * 导出而不是私有：`graphExport.test.ts` 会用一个假的 `URL` 断言"收得掉"。
 */
export function downloadGraphBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  // 藏起来：不藏的话某些 WebView 会在页面上闪一下一个空链接。
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

/**
 * 把 SVG 光栅化成 PNG。**这是本批唯一没有自动化判据的一段代码**（见文件头）。
 *
 * 尺寸由调用方给（`GraphExportRequest.raster`，已经按倍率算好）——
 * 这个函数**不做乘法**：那是第二份口径，而"忘乘 2"的表现只是图发虚。
 */
export async function rasterizeGraph(svg: string, size: GraphSize): Promise<Blob | null> {
  const source = new Blob([svg], { type: GRAPH_EXPORT_MIME.svg });
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => {
        resolve();
      };
      image.onerror = () => {
        // 产物解析不了（比如里面有外部引用）。这条 reject 由调用方接住并记一句，
        // **不**冒成 unhandled rejection —— 那是一个没人认领的报错。
        reject(new Error('SVG 解码失败'));
      };
      image.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (context === null) {
      return null;
    }
    context.drawImage(image, 0, 0, size.width, size.height);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => {
        resolve(blob);
      }, GRAPH_EXPORT_MIME.png);
    });
  } finally {
    // 解码完就收，不等下载 —— 这一份 URL 只给 `Image` 用。
    URL.revokeObjectURL(url);
  }
}

/**
 * 宿主能给的几样东西。**每一项都可以换** —— 它们是测试的注入点。
 *
 * 三项都是"这台机器能不能做这件事"：光栅化要 `canvas`、存盘要 `URL` + 一个
 * `<a download>`、剪贴板要 `navigator.clipboard`。可换才有判据 ——
 * 而"没给剪贴板就不出按钮"这条反向断言，只能靠注入一个 `undefined` 来验。
 */
export interface GraphExportHost {
  /** 光栅化。默认 `rasterizeGraph`。 */
  readonly rasterize?: (svg: string, size: GraphSize) => Promise<Blob | null>;
  /** 存盘。默认 `downloadGraphBlob`。 */
  readonly download?: (blob: Blob, filename: string) => void;
  /**
   * 剪贴板写手。默认是应用唯一的那一份（`clipboard.ts` 的 `CLIPBOARD`）。
   *
   * 与上两项同一个理由：`CLIPBOARD` 是**模块级**常量（在 import 那一刻读
   * `globalThis.navigator`），测试没法在同一个进程里把它换成"有"或"没有"——
   * 而"没有剪贴板就不出复制按钮"恰恰是要验的那条。
   */
  readonly clipboard?: ClipboardWriter;
}

/**
 * PNG 那条路。**永远不抛**（`void` 调用它，没有调用方接得住）。
 *
 * 失败时只 `console.warn` 一句：导出这条路上没有可用的状态栏，而"点了没反应"
 * 与"静默失败"在用户眼里是同一件事 —— 至少让开发者能在控制台看到。
 */
async function exportPng(
  request: GraphExportRequest,
  rasterize: (svg: string, size: GraphSize) => Promise<Blob | null>,
  download: (blob: Blob, filename: string) => void,
): Promise<void> {
  try {
    const blob = await rasterize(request.svg, request.raster);
    if (blob === null) {
      console.warn('导出 PNG 失败：这个环境没有可用的画布（真机上不该发生）');
      return;
    }
    download(blob, request.filename);
  } catch (error) {
    console.warn('导出 PNG 失败：', error);
  }
}

/**
 * 拼出 Viewer 要的那三项动作。
 *
 * 文案写死在这里，与 `VIEWER_LABELS` 同一批 **T12 的 i18n 债**。
 */
export function graphViewerActions(host: GraphExportHost): GraphViewerActions {
  const rasterize = host.rasterize ?? rasterizeGraph;
  const download = host.download ?? downloadGraphBlob;
  /**
   * ⚠️ 必须先落到一个**局部常量**上，不能在三处各自写 `host.clipboard ?? CLIPBOARD`。
   *
   * `CLIPBOARD` 是 `import` 进来的绑定，而 TS 的收窄**不跨模块边界保留** ——
   * 在下面那个箭头函数里它会变回 `ClipboardWriter | undefined`（实测
   * `TS18048: 'CLIPBOARD' is possibly 'undefined'`）。局部 `const` 才保留收窄，
   * 而且"到底用哪一份写手"也就只有一个地方回答。
   */
  const clipboard = host.clipboard ?? CLIPBOARD;

  return {
    fullscreen: {
      label: t(MESSAGE_KEYS.viewerFullscreen),
      run: (overlay) => {
        // 用可选调用而不是直接调：`requestFullscreen` 在部分 WebView 里不存在，
        // 而"这个平台不支持"不该表现成一次 TypeError。
        const enter = (overlay as Element & { requestFullscreen?: () => Promise<void> })
          .requestFullscreen;
        if (typeof enter !== 'function') {
          return;
        }
        // 用户按 Esc 退出、或平台拒绝（比如不在用户手势里）都会 reject ——
        // 那不是错误，什么都不做。
        void enter.call(overlay).catch(() => undefined);
      },
    },
    export: {
      // 顺序就是 §4.5 那张工具条上的顺序：SVG 在前、PNG 2x 在后。
      formats: GRAPH_EXPORT_FORMATS,
      labels: { png: t(MESSAGE_KEYS.viewerExportPng), svg: t(MESSAGE_KEYS.viewerExportSvg) },
      run: (request) => {
        if (request.format === 'svg') {
          // SVG 是**直接把产物字符串存下来**，不过 canvas —— 矢量图走位图那条路
          // 只会损失精度，而且多一次解码。
          download(new Blob([request.svg], { type: GRAPH_EXPORT_MIME.svg }), request.filename);
          return;
        }
        void exportPng(request, rasterize, download);
      },
    },
    // 条件展开而不是"给一个总是失败的实现"：`CLIPBOARD` 是 `undefined` 时
    // 应该**一个按钮都不出**（`createClipboardWriter` 的文件头里那条纪律）。
    // `exactOptionalPropertyTypes` 之下"属性缺失"与"属性是 undefined"是两种状态，
    // 所以这里不能写 `copySource: CLIPBOARD === undefined ? undefined : {...}`。
    ...(clipboard === undefined
      ? {}
      : {
          copySource: {
            label: t(MESSAGE_KEYS.viewerCopySource),
            run: (svg: string) => {
              // 写剪贴板可能 reject（用户没授权、文档不在前台）。吞掉，
              // 理由与 `exportPng` 相同 —— 这条路上没有能显示失败的地方。
              void clipboard.writeText(svg).catch(() => undefined);
            },
          },
        }),
  };
}
