import { currentLanguage } from '../locales/i18n.ts';
import { typstPictures } from './graphSnapshot.ts';
import { dataUri, MARGIN_TOP_MM, MARGIN_BOTTOM_MM, pageMarginMm, type DegradedItem, type HtmlExport, type LayoutId, type MissingAsset } from '@markdownbuddy/md-export';
import type { ExportFormat, ExportWriteReport, PdfAsset, PdfExportStatus } from '../ipc/types.ts';
import {
  MarkdownBuddyError,
  assetUrl,
  cancelPdfExport,
  forgetPdfExport,
  isTauri,
  openExportFile,
  pdfExportStatus,
  printWithPageSetup,
  readExportAsset,
  revealExportFile,
  startPdfExport,
  writeExport, exportRevision,
} from '../ipc/index.ts';

import { currentPlatform } from '../app/accelerator.ts';
import { exportNodes, localImageReferences, typstSource } from './prepare.ts';
import { nativePathToFileUrl, resolveLocalPath, typstImagePath } from './paths.ts';
import { pdfTerminalOutcome } from './pdf-state.ts';
import { printHtmlDocument } from './print.ts';
import type { ExportTarget } from './route.ts';
import { yieldToUi } from './yield.ts';

const MAX_RESOURCE_BYTES = 32 * 1024 * 1024;

export type ExportPhase = 'prepare' | 'render' | 'assets' | 'write' | 'print';

export interface ExportProgress {
  readonly phase: ExportPhase;
  readonly percent: number;
  readonly completed?: number;
  readonly total?: number;
  readonly printFallback?: boolean;
}

export interface DesktopExportOptions {
  readonly target: ExportTarget;
  readonly sourcePath: string;
  readonly sourceDirectory: string;
  readonly sourceName: string;
  readonly markdown: string;
  readonly layout: LayoutId;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: ExportProgress) => void;
}

interface ExportNotes {
  readonly degraded: readonly DegradedItem[];
  readonly missingAssets: readonly MissingAsset[];
}

interface ExportedFile extends ExportNotes {
  readonly kind: 'file';
  readonly format: ExportFormat;
  readonly outputPath: string;
  readonly bytesWritten: number;
  readonly htmlSize: HtmlExport['size'] | null;
  readonly pdfEngineFromCache: boolean | null;
}

export type DesktopExportResult = ExportedFile | (ExportNotes & { readonly kind: 'print'; readonly fallback: boolean });

function titleFromName(name: string): string {
  return name.replace(/\.(?:md|markdown|mdown|mkd)$/i, '') || name;
}

function mimeFor(reference: string, contentType: string | null): string {
  const declared = contentType?.split(';', 1)[0]?.trim();
  if (declared && declared !== 'application/octet-stream') {
    return declared;
  }
  const extension = reference.split(/[?#]/, 1)[0]?.split('.').at(-1)?.toLowerCase();
  switch (extension) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'avif': return 'image/avif';
    case 'svg': return 'image/svg+xml';
    case 'woff': return 'font/woff';
    case 'woff2': return 'font/woff2';
    case 'ttf': return 'font/ttf';
    case 'otf': return 'font/otf';
    default: return 'application/octet-stream';
  }
}

interface ResourceBytes {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

async function fetchBytes(url: string, reference: string, signal: AbortSignal): Promise<ResourceBytes | null> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) {
      return null;
    }
    const blob = await response.blob();
    if (blob.size === 0 || blob.size > MAX_RESOURCE_BYTES) {
      return null;
    }
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mimeType: mimeFor(reference, response.headers.get('content-type')),
    };
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return null;
  }
}

// Check local references sequentially. Do not contact remote hosts or retain
// the file contents. Export still re-reads assets in case a file changed.
export async function unavailableImages(
  references: readonly string[], directory: string, sourcePath: string, signal: AbortSignal,
) {
  const missing: string[] = [];
  for (const reference of references) {
    if (signal.aborted) break;
    if (reference.startsWith('data:')) continue;
    const resource = await readLocalResource(reference, directory, sourcePath, signal);
    if (!resource) missing.push(reference);
  }
  return missing;
}

async function readLocalResource(
  reference: string,
  directory: string,
  sourcePath: string,
  signal: AbortSignal,
): Promise<ResourceBytes | null> {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(reference)) {
    return null;
  }
  const localPath = resolveLocalPath(reference, sourcePath);
  if (localPath === null) {
    return null;
  }
  if (isTauri()) {
    try {
      const bytes = await readExportAsset(localPath, sourcePath);
      if (signal.aborted) {
        throw abortError();
      }
      if (bytes.length === 0 || bytes.length > MAX_RESOURCE_BYTES) {
        return null;
      }
      return { bytes, mimeType: mimeFor(reference, null) };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return null;
    }
  }
  const url = assetUrl(reference, directory);
  return fetchBytes(url, reference, signal);
}

async function readApplicationResource(reference: string, signal: AbortSignal): Promise<ResourceBytes | null> {
  try {
    const url = new URL(reference, import.meta.url);
    if (url.origin !== window.location.origin) {
      return null;
    }
    return await fetchBytes(url.href, reference, signal);
  } catch {
    return null;
  }
}

function assertNotCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    const error = new Error('Export was cancelled');
    error.name = 'AbortError';
    throw error;
  }
}

function stagedAssetPath(reference: string, index: number): string {
  const leaf = reference.replaceAll('\\', '/').split('/').at(-1) ?? `asset-${index}`;
  const safe = leaf.replace(/[^a-zA-Z0-9._-]/g, '_') || `asset-${index}`;
  return `assets/${index}-${safe}`;
}

function pdfPhase(phase: PdfExportStatus['phase']): ExportPhase {
  switch (phase) {
    case 'preparing': return 'prepare';
    case 'staging': return 'assets';
    case 'compiling': return 'render';
    case 'finalizing':
    case 'complete':
    case 'cancelled':
    case 'failed':
      return 'write';
  }
}

function abortError(): Error {
  const error = new Error('Export was cancelled');
  error.name = 'AbortError';
  return error;
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function compilePdfExport(
  options: DesktopExportOptions,
  outputPath: string,
  source: string,
  assets: readonly PdfAsset[],
  degraded: readonly DegradedItem[],
  revision: string,
): Promise<ExportedFile | null> {
  const started = await startPdfExport({
    sourcePath: options.sourcePath,
    outputPath,
    typstSource: source, revision,
    assets,
  });
  let terminal = false;
  let cancelRequested = false;
  try {
    while (true) {
      if (options.signal.aborted && !cancelRequested) {
        cancelRequested = true;
        await cancelPdfExport(started.jobId);
      }
      const status = await pdfExportStatus(started.jobId);
      options.onProgress({ phase: pdfPhase(status.phase), percent: status.percent });
      if (status.done) {
        terminal = true;
        const outcome = pdfTerminalOutcome(status, options.signal.aborted);
        if (outcome === 'cancelled') {
          throw abortError();
        }
        if (outcome === 'print') {
          return null;
        }
        if (outcome !== 'complete' || status.outputPath === null || status.bytesWritten === null) {
          throw new MarkdownBuddyError({
            code: status.errorCode ?? 'pdf_compile_failed',
            message: status.errorMessage ?? 'PDF compilation failed without a diagnostic',
            path: outputPath,
            detected: null,
          });
        }
        return {
          kind: 'file',
          format: 'pdf',
          outputPath: status.outputPath,
          bytesWritten: status.bytesWritten,
          degraded,
          missingAssets: [],
          htmlSize: null,
          pdfEngineFromCache: status.engineFromCache,
        };
      }
      if (!cancelRequested && options.signal.aborted) {
        cancelRequested = true;
        await cancelPdfExport(started.jobId);
      }
      await sleep(100);
    }
  } finally {
    if (terminal) {
      await forgetPdfExport(started.jobId).catch(() => undefined);
    }
  }
}

export async function exportDocument(options: DesktopExportOptions): Promise<DesktopExportResult> {
  let printFallback = false;
  const report = (phase: ExportPhase, percent: number, completed?: number, total?: number): void => {
    options.onProgress({ phase, percent, printFallback, ...(completed === undefined ? {} : { completed }), ...(total === undefined ? {} : { total }) });
  };

  async function saveFile(
    format: 'html' | 'typst', outputPath: string, contents: string, notes: ExportNotes,
    htmlSize: HtmlExport['size'] | null,
  ): Promise<ExportedFile> {
    assertNotCancelled(options.signal);
    report('write', 90);
    await yieldToUi();
    assertNotCancelled(options.signal);
    const written: ExportWriteReport = await writeExport(outputPath, options.sourcePath, format, contents, revision);
    report('write', 100);
    return {
      kind: 'file', format, outputPath: written.path, bytesWritten: written.bytesWritten,
      ...notes, htmlSize, pdfEngineFromCache: null,
    };
  }

  const target = options.target;
  assertNotCancelled(options.signal);
  const revision = target.kind === 'print' ? '' : await exportRevision(target.outputPath);
  assertNotCancelled(options.signal);
  report('prepare', 3);
  await yieldToUi();
  assertNotCancelled(options.signal);
  const nodes = exportNodes(options.markdown);
  const title = titleFromName(options.sourceName);
  if (target.kind === 'typst') {
    const images = localImageReferences(nodes);
    const available = new Map<string, string>();
    const pdfAssets: PdfAsset[] = [];
    report('assets', 12, 0, images.length);
    for (let index = 0; index < images.length; index += 1) {
      assertNotCancelled(options.signal);
      const reference = images[index];
      if (reference !== undefined) {
        const localPath = resolveLocalPath(reference, options.sourcePath);
        if (localPath !== null) {
          const bytes = await readLocalResource(reference, options.sourceDirectory, options.sourcePath, options.signal);
          if (bytes !== null) {
            if (target.pdf) {
              const relativePath = stagedAssetPath(reference, index);
              available.set(reference, relativePath);
              pdfAssets.push({ sourcePath: localPath, relativePath });
            } else {
              const relativePath = typstImagePath(localPath, target.outputPath);
              if (relativePath !== null) available.set(reference, relativePath);
            }
          }
        }
      }
      report('assets', 12 + (images.length === 0 ? 45 : 45 * (index + 1) / images.length), index + 1, images.length);
    }
    assertNotCancelled(options.signal);
    const { pictures, failed } = await typstPictures(nodes, options.signal);
    const settings = { layout: options.layout, tier: target.tier, title, language: currentLanguage() };
    let prepared = typstSource(nodes, { ...settings, pictures, mathAlt: target.pdf }, available);
    const exceedsLimit = () => new TextEncoder().encode(prepared.source).length > 16 * 1024 * 1024;
    // Never lose a diagram or fail an otherwise valid export for optional tags.
    if (target.pdf && exceedsLimit()) {
      prepared = typstSource(nodes, { ...settings, pictures }, available);
    }
    // Avoid pushing a previously exportable PDF over the native 16 MiB limit.
    if (target.pdf && pictures.size && exceedsLimit()) {
      prepared = typstSource(nodes, { ...settings, mathAlt: true }, available);
      if (exceedsLimit()) prepared = typstSource(nodes, settings, available);
      failed.push('PDF · 16 MiB');
    }
    const degraded: DegradedItem[] = [...prepared.degraded, ...failed.map(detail => ({ kind: 'graph' as const, detail }))];
    if (!target.pdf) {
      return saveFile('typst', target.outputPath, prepared.source, { degraded, missingAssets: [] }, null);
    }
    const file = await compilePdfExport(options, target.outputPath, prepared.source, pdfAssets, degraded, revision);
    if (file !== null) {
      return file;
    }
    // A cancellation can arrive while the completed job is being forgotten.
    assertNotCancelled(options.signal);
    printFallback = true;
  }

  report('render', 10, 0, nodes.length);
  const { inlineHtmlAssets, renderHtmlBody } = await import('./html.ts');
  assertNotCancelled(options.signal);
  const rendered = await renderHtmlBody(nodes, {
    // Resolve images before the article ever enters a live browsing context.
    document: document.implementation.createHTMLDocument(),
    sourcePath: options.sourcePath,
    signal: options.signal,
    onProgress: (completed, total) => report('render', 10 + (total === 0 ? 34 : 34 * completed / total), completed, total),
  });
  const degraded = rendered.degraded;
  assertNotCancelled(options.signal);
  const gtkPrint = target.kind !== 'html' && isTauri() && currentPlatform() === 'linux';
  const packaged = await inlineHtmlAssets({
    nativePrintMargins: gtkPrint,
    body: rendered.body,
    usesKatex: rendered.usesKatex,
    title,
    standalone: target.kind === 'html',
    // ⚠️ T11f：在此之前 HTML 那条路**不读** `options.layout`，
    // 于是面板里选"论文"只对 PDF 生效，导出的 HTML 还是技术文档的样子 ——
    // 两个出口对同一个选项给出不同结果，而且不报错。面板那一半（HTML 也要
    // 露出版式选择器）在 `options.ts`；`tier` 这条路**不读**，面板也就不露。
    layout: options.layout,
    signal: options.signal,
    readLocalAsset: async (reference, signal) => {
      const bytes = await readLocalResource(reference, options.sourceDirectory, options.sourcePath, signal);
      return bytes === null ? null : dataUri(bytes.mimeType, bytes.bytes);
    },
    readApplicationAsset: async (reference, signal) => {
      const bytes = await readApplicationResource(reference, signal);
      return bytes === null ? null : dataUri(bytes.mimeType, bytes.bytes);
    },
    onProgress: (completed, total) => report('assets', 45 + (total === 0 ? 32 : 32 * completed / total), completed, total),
  });
  const notes = { degraded, missingAssets: packaged.assets.missing };
  if (target.kind === 'html') {
    return saveFile('html', target.outputPath, packaged.html, notes, packaged.size);
  }

  assertNotCancelled(options.signal);
  report('print', 90);
  const printWithMargins = gtkPrint ? () => printWithPageSetup({
    top: MARGIN_TOP_MM, bottom: MARGIN_BOTTOM_MM, side: pageMarginMm(options.layout),
  }) : undefined;
  await printHtmlDocument(packaged.html, options.signal, window, printWithMargins, options.layout);
  return { kind: 'print', fallback: printFallback, ...notes };
}

export async function openExportResult(path: string): Promise<void> {
  await openExportFile(path);
}

export async function revealExportResult(path: string): Promise<void> {
  await revealExportFile(path);
}

export function defaultExportPath(directory: string, sourceName: string, format: ExportFormat): string {
  const extension = format === 'html' ? 'html' : format === 'pdf' ? 'pdf' : 'typ';
  const baseName = titleFromName(sourceName);
  const separator = directory.endsWith('/') || directory.endsWith('\\') ? '' : '/';
  return `${directory}${separator}${baseName}.${extension}`;
}

export function exportFileUrl(path: string): string | null {
  return nativePathToFileUrl(path)?.href ?? null;
}
