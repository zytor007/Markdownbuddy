import katexCss from 'katex/dist/katex.min.css?inline';
import {
  createNode,
  isElement,
  paintMath,
  readMath,
  type RenderNode,
} from '@markdownbuddy/md-render';
import {
  buildHtmlDocument,
  exportCssFor,
  externalRefs,
  type DegradedItem as ExportDegradedItem,
  type HtmlExport,
  type LayoutId,
} from '@markdownbuddy/md-export';

import { MATH } from '../reading/math.ts';
import { currentLanguage } from '../locales/i18n.ts';
import { resolveLocalUrl } from './paths.ts';
import { yieldToUi } from './yield.ts';

export interface HtmlBodyResult {
  readonly body: string;
  readonly usesKatex: boolean;
  readonly degraded: readonly ExportDegradedItem[];
}

export interface HtmlBodyOptions {
  readonly document: Document;
  readonly sourcePath: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (completed: number, total: number) => void;
  readonly yieldToUi?: () => Promise<void>;
}

export interface HtmlAssetsInput {
  readonly body: string;
  readonly usesKatex: boolean;
  readonly title: string;
  /** 系统打印使用主窗口已加载的 KaTeX 字体。单文件 HTML 需要把字体一起带走。 */
  readonly standalone: boolean;
  readonly nativePrintMargins?: boolean;
  /**
   * 版式（T11f）。导出的 HTML 从此与 PDF 吃**同一个选项** ——
   * 在此之前这个值只在 PDF 那条路上被读，HTML 用的是写死的一份 CSS，
   * 于是"面板里选了论文、导出的 HTML 还是技术文档的样子"，**不报错**。
   *
   * ⚠️ 类型来自 `md-export` 的 `LayoutId`，不是这里另定义一份 ——
   * 两份的话，加一档时只有一边知道，而症状是"选得到、导出时是 `undefined`"。
   */
  readonly layout: LayoutId;
  readonly signal: AbortSignal;
  readonly onProgress?: (completed: number, total: number) => void;
  readonly readLocalAsset: (reference: string, signal: AbortSignal) => Promise<{ uri: string; bytes: number } | null>;
  readonly readApplicationAsset: (reference: string, signal: AbortSignal) => Promise<{ uri: string; bytes: number } | null>;
}

export interface HtmlExportResult extends HtmlExport {
  readonly degraded: readonly ExportDegradedItem[];
}

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error('Export was cancelled');
    error.name = 'AbortError';
    throw error;
  }
}

function defaultYield(document: Document): Promise<void> {
  return yieldToUi(document.defaultView?.requestAnimationFrame);
}

function paintMathTree(
  model: RenderNode,
  mounted: Node,
  degraded: ExportDegradedItem[],
): void {
  if (!isElement(model) || mounted.nodeType !== 1) {
    return;
  }

  const formula = readMath(model);
  if (formula !== null) {
    const result = paintMath(mounted as Element, model, MATH);
    if (result?.degraded) {
      degraded.push({ kind: 'math', detail: `公式无法排版，源码已保留：${formula.source.slice(0, 120)}` });
    }
    return;
  }

  const children = mounted.childNodes;
  for (let index = 0; index < model.children.length; index += 1) {
    const child = model.children[index];
    const childNode = children.item(index);
    if (child !== undefined && childNode !== null) {
      paintMathTree(child, childNode, degraded);
    }
  }
}

function rewriteRelativeLinks(article: Element, sourcePath: string): void {
  for (const anchor of article.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href');
    if (href === null) {
      continue;
    }
    const url = resolveLocalUrl(href, sourcePath, { withinSourceDirectory: false });
    if (url !== null) {
      anchor.setAttribute('href', url.href);
    }
  }
}

export async function renderHtmlBody(
  nodes: readonly RenderNode[],
  options: HtmlBodyOptions,
): Promise<HtmlBodyResult> {
  const article = options.document.createElement('article');
  article.className = 'mb-export';
  const degraded: ExportDegradedItem[] = [];
  const yieldToUi = options.yieldToUi ?? (() => defaultYield(options.document));

  for (let index = 0; index < nodes.length; index += 1) {
    cancelled(options.signal);
    const model = nodes[index];
    if (model === undefined) {
      continue;
    }
    const mounted = createNode(model, options.document);
    article.append(mounted);
    paintMathTree(model, mounted, degraded);
    options.onProgress?.(index + 1, nodes.length);
    if ((index + 1) % 24 === 0 && index + 1 < nodes.length) {
      await yieldToUi();
      cancelled(options.signal);
    }
  }

  rewriteRelativeLinks(article, options.sourcePath);
  return { body: article.outerHTML, usesKatex: article.querySelector('.katex') !== null, degraded };
}

export async function inlineHtmlAssets(input: HtmlAssetsInput): Promise<HtmlExportResult> {
  // 版式的 CSS 只算一次：它同时要拼进"找外链"的那段扫描文本与最终产物 ——
  // 两次各算一遍的话，`Math.max` / `toFixed` 这类写法一旦不是纯函数，
  // 扫描与产物就会看到两份不同的 CSS（今天不会，但那是运气不是保证）。
  const layoutCss = exportCssFor(input.layout, input.standalone ? 'all' : input.nativePrintMargins ? 'native-print' : 'print');
  const css = input.standalone && input.usesKatex ? `${layoutCss}\n${katexCss}` : layoutCss;
  const scan = `<style>${css}</style>${input.body}`;
  const references = new Map<string, 'css' | 'body'>();
  for (const reference of externalRefs(scan)) {
    references.set(reference.value, reference.kind === 'css' ? 'css' : 'body');
  }

  const assets = new Map<string, { uri: string; bytes: number } | null>();
  const entries = [...references];
  for (let offset = 0; offset < entries.length; offset += 8) {
    cancelled(input.signal);
    const batch = entries.slice(offset, offset + 8);
    const resolved = await Promise.all(batch.map(async ([reference, kind]) => {
      if (kind === 'css') {
        return input.readApplicationAsset(reference, input.signal);
      }
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference)) {
        return null;
      }
      return input.readLocalAsset(reference, input.signal);
    }));
    batch.forEach(([reference], index) => assets.set(reference, resolved[index] ?? null));
    input.onProgress?.(Math.min(offset + batch.length, entries.length), entries.length);
  }

  const built = buildHtmlDocument({
    body: input.body,
    css,
    meta: { title: input.title, lang: currentLanguage() },
    resolveAsset: (reference) => assets.get(reference) ?? null,
  });
  return { ...built, degraded: [] };
}
