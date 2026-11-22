/**
 * Viewer 的**应用层接线** —— 回答"遮罩挂到哪个元素里""文案是什么"，并让它在换文档时收得掉。
 *
 * 结构与 `lightbox.ts` 逐字同源（同一个包、同一个处境），差别只有两处：
 *
 * * 这里多传一个 `parseSvg`。灯箱只要一个 `<img src>`，而 Viewer 要**把 SVG 画出来**
 *   —— 那是第八条边界的活，应用侧只有一份实现（`svg.ts`），正文与 Viewer 共用。
 * * 这里多传一个 `prefersReducedMotion`。`md-render` 一条全局都不读，所以
 *   "用户要不要减少动态效果"必须由应用层回答（`media.ts`）。
 *
 * ## 为什么注入的是"工厂"而不是"实例"
 *
 * `blocks.ts` 里的插件表是**模块级常量**，在 import 时就被造出来了 —— 那时候
 * `document.body` 还不该被碰（而且碰了就没法在裸 Node 里 import 这个模块做测试）。
 * 所以"一个文档一个 Viewer"那件事推迟到真正要用时（`appGraphViewer`）。
 *
 * ## 为什么这里还要再记一份（`md-render` 已经按文档记过一次）
 *
 * 与灯箱同款：`md-render` 那份守的是"**一个文档一个遮罩**"，这一份守的是
 * "**关得掉**" —— `closeGraphViewer()` 得够得着那个实例，否则换文档时上一份
 * 遮罩会留在屏幕上挡着新文档，唯一的出路是按 Esc。
 */

import {
  createGraphViewer,
  type GraphViewer,
  type GraphViewerLabels,
  type GraphViewerPayload,
  type GraphViewerRequest,
} from '@markdownbuddy/md-render';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { currentLanguage, t } from '../locales/i18n.ts';
import { mediaQueryMatches } from './media.ts';
import { graphViewerActions } from './graphExport.ts';
import { parseSvg } from './svg.ts';

/**
 * 遮罩里的文案。
 *
 * ⚠️ **T12 的 i18n 债就在这里**（与 `graph.ts` 的 `NOTE_TEXT`、`code/chrome.ts`
 * 里那几处写死的中文是同一批）。放在应用层而不是 `md-render` 里是有意的：
 * 渲染核心不产出用户可见的文字，加语言表时不必改它。
 */
function viewerLabels(): GraphViewerLabels {
  // ⚠️ **写成函数而不是常量**：常量会在 import 那一刻就把字翻好，
  // 切语言时它永远不会变（与 `preferences.ts` 那几张 `*_LABEL_KEYS` 同一条）。
  // 它在 `appGraphViewer` 里被调用 —— 也就是“每个文档造 Viewer”那一刻。
  return {
    close: t(MESSAGE_KEYS.viewerClose),
    fit: t(MESSAGE_KEYS.viewerFit),
    actual: t(MESSAGE_KEYS.viewerActual),
    zoomIn: t(MESSAGE_KEYS.viewerZoomIn),
    zoomOut: t(MESSAGE_KEYS.viewerZoomOut),
  };
}

/**
 * 内容的无障碍名（落在 `<svg>` 的 `aria-label` 上）—— Viewer 里那份与正文里那份
 * **是同一个串**，所以这里是唯一真源（T12c 起正文那块也读它，见 `reading/graph.ts`
 * 的 `contentLabel`）。
 *
 * 与"放大查看"（正文那个按钮）分开是必要的：一个说的是"这个按钮做什么"，
 * 一个说的是"这块内容是什么"。合成一句会让屏幕阅读器读出
 * "放大查看 图形"这种半截话。
 *
 * ⚠️ 正文那块由 `md-render` 的 `nameGraph()` **只补不覆盖**：产物自带名字
 * （mermaid 有 `aria-labelledby`）就一个字都不动，只有 ECharts 那种纯 `<svg>`
 * 才落到这个串上。
 */
export function contentLabel(): string {
  // 同 `viewerLabels`：函数，不是常量。两个调用点各取一次：
  // 正文那颗“放大查看”按钮（`graph.ts`）与遮罩的 `aria-label`。
  return t(MESSAGE_KEYS.viewerContent);
}

/** 每个文档一个 Viewer。用 `WeakMap` 而不是普通 `Map`：文档换掉了就该被回收。 */
const viewers = new WeakMap<Document, { language: string; viewer: GraphViewer }>();

/**
 * 取这个文档的 Viewer（没有就造一个）。
 *
 * 遮罩挂在 `body` 上而不是正文容器里（与灯箱同款）：正文容器有 `overflow: hidden`
 * 与 `transform` 之类的祖先，`position: fixed` 在那种祖先下会被限制成
 * "相对最近的变换祖先" —— 遮罩就盖不满窗口了。
 */
export function appGraphViewer(doc: Document): GraphViewer {
  const existing = viewers.get(doc);
  const language = currentLanguage();
  if (existing?.language === language) return existing.viewer;
  existing?.viewer.close();

  const created = createGraphViewer(doc.body, {
    parseSvg,
    labels: viewerLabels(),
    // 工具条上那三项要宿主能力的动作（全屏 / 导出 / 复制源码）。传空对象 =
    // 三个都用真实现（`graphExport.ts`）。"这台机器有没有剪贴板"由那份实现
    // 自己判（`CLIPBOARD` 是 `undefined` 时连按钮都不建）。
    actions: graphViewerActions({}),
    prefersReducedMotion: () => mediaQueryMatches('(prefers-reduced-motion: reduce)'),
  });
  viewers.set(doc, { language, viewer: created });
  return created;
}

/**
 * 打开 Viewer。**用应用唯一的那个文档。**
 *
 * 参数里不带 `doc` 是有意的：唯一的调用者是 `graph.ts` 里那个按钮的回调，
 * 而它拿不到元素（`GraphViewerEntry.open` 只收到产物与尺寸）。要让调用方多带一个
 * `doc` 就得在 `md-render` 那边把元素一路传下来 —— 那是为一个桌面应用
 * （只有一个文档）付的代价，不值。
 *
 * 需要按文档打开的场景（测试、将来的多窗口）走 `appGraphViewer(doc).open(…)`。
 */
export function openGraphViewer(request: GraphViewerRequest): void {
  const payload: GraphViewerPayload = { ...request, label: contentLabel() };
  appGraphViewer(document).open(payload);
}

/**
 * 收掉这个文档里开着的 Viewer（**幂等**）。
 *
 * 调用点与 `closeLightbox` 并列：`virtual.ts` 在换文档时。换文档**不会**卸载
 * `DocumentBody`（`nodes` 变了而已），而遮罩挂在 `document.body` 上 ——
 * 不收掉它就会留在屏幕上挡着新文档。
 */
export function closeGraphViewer(doc: Document): void {
  viewers.get(doc)?.viewer.close();
}
