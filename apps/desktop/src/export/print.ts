import type { LayoutId } from '@markdownbuddy/md-export';
import { numberAppKitPages } from './folios.ts';
import { detectPlatform } from '../app/accelerator.ts';

/** Print the complete export in the main WebView, including blocks outside the reading viewport. */
export async function printHtmlDocument(
  html: string, signal: AbortSignal, host = window, printWithMargins?: () => Promise<boolean>,
  layout?: LayoutId,
): Promise<void> {
  signal.throwIfAborted();
  const { document } = host;
  const source = new host.DOMParser().parseFromString(html, 'text/html');
  // The input is the document from buildHtmlDocument. Only its rendered article
  // and export stylesheet belong in the host window.
  const article = document.importNode(source.querySelector('article.mb-export')!, true);
  if (source.documentElement?.lang) article.setAttribute('lang', source.documentElement.lang);
  article.classList.add('app-print-document');
  // AppKit can ignore break-after on a heading. Give short heading/lead
  // pairs one printable box, while leaving long paragraphs free to paginate.
  for (const heading of Array.from(article.children ?? [])) {
    const lead = heading.nextElementSibling;
    if (!/^H[1-6]$/.test(heading.tagName) || lead?.tagName !== 'P' ||
        (lead.textContent?.length ?? 0) > 240 || lead.querySelector('img,svg,video')) continue;
    const pair = document.createElement('div');
    pair.className = 'mb-heading-lead';
    heading.before(pair);
    pair.append(heading, lead);
  }
  const style = document.createElement('style');
  style.textContent = source.querySelector('style')!.textContent;
  const appKit = '__TAURI_INTERNALS__' in host && detectPlatform(host.navigator) === 'macos';
  // In WebKit PDFs the first code point for a shared glyph wins. Keep
  // ideographs and actual radicals in separate faces. AppKit also remaps
  // CIDs of the embedded CFF subset, so use its system faces there.
  const loadHan = typeof document.fonts.load === 'function' && /[\u3400-\u9fff]/.test(article.textContent ?? '');
  if (loadHan) {
    const subset = new URL('../../src-tauri/fonts/NotoSansSC-Regular.otf', import.meta.url);
    const bold = new URL('../../src-tauri/fonts/NotoSansSC-Bold.otf', import.meta.url);
    const face = (weight: string, url: URL) => appKit
      ? 'local("HiraginoSansGB-' + weight + '")'
      : 'url("' + url.href + '") format("opentype")';
    const radicals = appKit ? 'MBPrintRadicals, ' : '';
    style.textContent += `
      @font-face { font-family: MBPrintHan; src: ${face('W3', subset)};
        unicode-range: U+3400-4DBF,U+4E00-9FFF; }
      @font-face { font-family: MBPrintHan; font-weight: 700; src: ${face('W6', bold)};
        unicode-range: U+3400-4DBF,U+4E00-9FFF; }
      ${appKit ? `
        @font-face { font-family: MBPrintRadicals; src: local("PingFangSC-Regular");
          unicode-range: U+2E80-2FDF; }
        @media print { .app-print-document.mb-export > :last-child { margin-bottom: 0; } }
      ` : ''}
      .app-print-document.mb-export, .app-print-document.mb-export :is(h1,h2,h3,h4,h5,h6,th,td,p,li,blockquote) {
        font-family: MBPrintHan, ${radicals}var(--mb-font-body, system-ui), sans-serif;
      }
      .app-print-document.mb-export code { font-family: MBPrintHan, ${radicals}ui-monospace, monospace; }
    `;
  }
  if (!appKit && layout) {
    style.textContent += '@page { @bottom-center { content: counter(page); font: 9pt system-ui; } }';
  }
  const previousTitle = document.title;

  function dispose(): void {
    host.removeEventListener('afterprint', dispose);
    signal.removeEventListener('abort', dispose);
    if (!article.isConnected) {
      return;
    }
    article.remove();
    style.remove();
    document.documentElement.classList.remove('app-print-active');
    document.title = previousTitle;
  }

  document.head.append(style);
  document.body.append(article);
  document.documentElement.classList.add('app-print-active');
  // WKWebView emits afterprint while AppKit is still preparing its
  // preview. Saving from that panel requests another layout. The dialog
  // owns this surface until close or retry, both of which abort the signal.
  if (!printWithMargins && !appKit) {
    host.addEventListener('afterprint', dispose);
  }
  signal.addEventListener('abort', dispose);
  try {
    const images = Array.from(article.querySelectorAll('img'), (image) => {
      image.loading = 'eager';
      return image.decode();
    });
    // Force layout so the font set knows about previously unmounted formulae.
    // The preview can be display:none on screen. fonts.ready alone will
    // resolve immediately when print-only faces have never been requested.
    const fonts = loadHan ? ['400', '700'].map(weight =>
      document.fonts.load(weight + ' 16px MBPrintHan', '水')) : [];
    article.getBoundingClientRect();
    await new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done);
      void Promise.allSettled([...images, ...fonts, document.fonts.ready]).then(done);
    });
    signal.throwIfAborted();
    if (appKit && layout) numberAppKitPages(article, style, layout);
    document.title = source.title;
    // GTK resolves only after the native panel has finished.
    if (printWithMargins) {
      const printed = await printWithMargins();
      dispose();
      if (!printed) {
        throw new DOMException('Print cancelled', 'AbortError');
      }
    } else {
      await host.print();
    }
  } catch (error) {
    dispose();
    throw error;
  }
}
