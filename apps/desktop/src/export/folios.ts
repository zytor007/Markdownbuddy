import { A4_HEIGHT_MM, A4_WIDTH_MM, MARGIN_BOTTOM_MM, MARGIN_TOP_MM, pageMarginMm, type LayoutId } from '@markdownbuddy/md-export';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { formatCount } from '../app/format.ts';
import { t } from '../locales/i18n.ts';

// A block which spans sheets needs WebKit's native fragmentation (tables,
// long code, etc.). Never clip the block or print an incorrect page count.
export function pageStarts(heights: readonly number[], capacity: number): number[] | null {
  if (!(capacity > 0) || !heights.length) return null;
  const starts = [0];
  let used = 0;
  for (const [index, height] of heights.entries()) {
    if (!Number.isFinite(height) || height < 0 || height > capacity) return null;
    if (used + height > capacity) {
      starts.push(index);
      used = 0;
    }
    used += height;
  }
  return starts;
}

// WKWebView ignores CSS margin boxes. Measure the loaded, selectable blocks
// once at the export width, then move (never rasterise) them into A4 sheets.
export function numberAppKitPages(article: Element, style: HTMLStyleElement, layout: LayoutId) {
  const doc = article.ownerDocument;
  // AppKit's print operation lays out the content at approximately 90
  // CSS pixels per physical inch on A4. Leave a rounding allowance on
  // each axis rather than allowing a footer to spill onto a blank sheet.
  const scale = 90 / 96;
  const width = (A4_WIDTH_MM - 2 * pageMarginMm(layout) - 1) * scale;
  const height = (A4_HEIGHT_MM - MARGIN_TOP_MM - MARGIN_BOTTOM_MM - 6) * scale;
  const base = style.textContent ?? '';
  const rules = `
    .app-print-document.mb-export .mb-page-block { display: flow-root; }
    .app-print-document.mb-export .mb-heading-lead { display: flow-root; }
    .app-print-document.mb-export h3 { margin-block: .85em .35em; }
    .app-print-document.mb-export .mb-heading-lead p { margin-block: .55em; }
    .app-print-document.mb-export .mb-sheet { display: flow-root; position: relative; min-height: ${height}mm; }
    .app-print-document.mb-export .mb-sheet + .mb-sheet { page-break-before: always; break-before: page; }
    .app-print-document.mb-export .mb-folio {
      position: absolute; bottom: 0; left: 0; width: 100%; color: #41484a;
      font: 9pt/1.35 MBPrintHan, system-ui; text-align: center; font-variant-numeric: tabular-nums;
    }`;
  const original = Array.from(article.childNodes);
  const blocks = original.map(node => {
    const item = doc.createElement('div');
    item.className = 'mb-page-block';
    item.append(node);
    return item;
  });
  const gauge = doc.createElement('div');
  gauge.style.height = (height - 9) + 'mm';
  article.replaceChildren(...blocks, gauge);
  try {
    // Use the same print cascade, including the font size and table padding.
    // Restore it synchronously so the on-screen editor never paints this style.
    style.textContent = base.replaceAll('@media print', '@media all') + rules +
      `.app-print-document.mb-export {width:${width}mm;max-width:none}`;
    const starts = pageStarts(blocks.map(b => b.getBoundingClientRect().height), gauge.getBoundingClientRect().height);
    if (!starts) {
      article.replaceChildren(...original);
      return;
    }
    const pages = starts.map((start, i) => {
      const sheet = doc.createElement('section');
      sheet.className = 'mb-sheet';
      const footer = doc.createElement('footer');
      footer.className = 'mb-folio';
      footer.textContent = t(MESSAGE_KEYS.printPage, { number: formatCount(i + 1) });
      sheet.append(...blocks.slice(start, starts[i + 1]), footer);
      return sheet;
    });
    article.replaceChildren(...pages);
  } finally {
    style.textContent = base + '\n@media print {' + rules + '}';
  }
}
