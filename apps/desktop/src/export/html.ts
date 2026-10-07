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
  externalRefs,
  type DegradedItem as ExportDegradedItem,
  type HtmlExport,
} from '@markdownbuddy/md-export';

import { MATH } from '../reading/math.ts';
import { nativePathToFileUrl, resolveLocalPath } from './paths.ts';
import { yieldToUi } from './yield.ts';

export const EXPORT_CSS = `
:root { color-scheme: light; }
html { background: #fff; }
body { margin: 0; color: #202526; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
.mb-export { max-width: 52rem; margin: 0 auto; padding: 3rem 2rem 5rem; font-size: 16px; line-height: 1.75; overflow-wrap: anywhere; }
.mb-export h1, .mb-export h2, .mb-export h3, .mb-export h4, .mb-export h5, .mb-export h6 { line-height: 1.3; color: #172322; }
.mb-export h1 { margin: 0 0 1.5rem; font-size: 2rem; }
.mb-export h2 { margin-top: 2.2rem; padding-bottom: .35rem; border-bottom: 1px solid #d7dfdc; font-size: 1.55rem; }
.mb-export h3 { margin-top: 1.8rem; font-size: 1.25rem; }
.mb-export a { color: #087e70; text-underline-offset: .16em; }
.mb-export img { max-width: 100%; height: auto; }
.mb-export blockquote { margin: 1.2rem 0; padding: .25rem 1rem; border-inline-start: 3px solid #78a99d; color: #465553; background: #f4f8f6; }
.mb-export pre { overflow: auto; padding: 1rem 1.15rem; border: 1px solid #dce3e0; border-radius: 4px; background: #f5f7f6; color: #202526; font:  .9rem/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; }
.mb-export code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .92em; }
.mb-export pre code { font-size: 1em; }
.mb-export table { width: 100%; border-collapse: collapse; display: block; overflow-x: auto; }
.mb-export th, .mb-export td { padding: .5rem .7rem; border: 1px solid #cfd9d5; text-align: start; }
.mb-export th { background: #edf3f0; font-weight: 650; }
.mb-export hr { margin: 2rem 0; border: 0; border-top: 1px solid #cfd9d5; }
.mb-export [data-math='block'] { overflow-x: auto; text-align: center; }
@media print { .mb-export { max-width: none; padding: 0; } .mb-export pre, .mb-export table { break-inside: avoid; } }
`;

export interface HtmlBodyResult {
  readonly body: string;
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
  readonly title: string;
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
    const path = resolveLocalPath(href, sourcePath, { withinSourceDirectory: false });
    const url = path === null ? null : nativePathToFileUrl(path);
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
  return { body: article.outerHTML, degraded };
}

export async function inlineHtmlAssets(input: HtmlAssetsInput): Promise<HtmlExportResult> {
  const scan = `<style>${EXPORT_CSS}\n${katexCss}</style>${input.body}`;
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
    css: `${EXPORT_CSS}\n${katexCss}`,
    meta: { title: input.title, lang: 'zh-CN' },
    resolveAsset: (reference) => assets.get(reference) ?? null,
  });
  return { ...built, degraded: [] };
}
