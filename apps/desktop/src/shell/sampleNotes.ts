import { isElement, numericValue, readTableNode, renderDocument, type RenderedDocument } from '@markdownbuddy/md-render';

// Keep the editable excerpt short. The regular sample file retains the instructions,
// code, diagrams and checklist. All four blocks come from the bundled Markdown.
export function sampleExcerpt(source: string): string {
  const { nodes, blockRanges } = renderDocument(source);
  const parts: string[] = [];
  for (const tag of ['h1', 'p', 'h2', 'table']) {
    const index = nodes.findIndex(node => isElement(node) && node.tag === tag);
    const range = blockRanges[index];
    if (!range) return source;
    parts.push(source.slice(range.from, range.to).trimEnd());
  }
  return parts.join('\n\n') + '\n';
}

// Preserve the strict legacy observation detector for consumers that require
// four nonnegative series. The interactive notebook also supports other shapes.
export function observationData(rendered: RenderedDocument) {
  const data = notebookTable(rendered);
  return data && data.table.columnCount === 4 && data.metric === 2 &&
    data.counts.every(n => n !== null && n >= 0) ? data : null;
}

// Only offer source actions for cells the user actually wrote. The renderer
// pads short GFM rows, and ignores surplus cells, so check the original spans.
export function notebookTable({ nodes, blockRanges }: RenderedDocument, source?: string) {
  const index = nodes.findIndex(node => isElement(node) && node.tag === 'table');
  const node = nodes[index];
  const range = blockRanges[index];
  const table = node && readTableNode(node);
  if (!table?.header || !range || table.columnCount < 2 || !table.body.length) return null;
  if (source !== undefined) {
    const rows = source.slice(range.from, range.to).trimEnd().split('\n');
    if (rows.length !== table.body.length + 2 || rows.some(row => {
      const content = row.trim().replace(/\\./g, 'x').replace(/^\||\|$/g, '');
      return content.split('|').length !== table.columnCount;
    })) return null;
  }
  let metric = -1;
  let counts: (number | null)[] = [];
  // Prefer the original count column, then any fully quantitative column.
  for (const i of [2, ...table.header.cells.map((_, i) => i)]) {
    if (i >= table.columnCount) continue;
    const values = table.body.map(row => row.cells[i]?.text.trim() ?? '');
    const numbers = values.map(numericValue);
    if (!numbers.some(n => n !== null) || numbers.some((n, k) => values[k] && (n === null || !Number.isFinite(n)))) continue;
    metric = i;
    counts = numbers;
    break;
  }
  let min = 0, max = 0;
  for (const count of counts) {
    if (count === null) continue;
    min = Math.min(min, count);
    max = Math.max(max, count);
  }
  const maximum = max - min || 1;
  const origin = -min / maximum * 100;
  function bar(row: number) {
    const n = counts[row - 1] ?? 0;
    return { width: Math.abs(n) / maximum * 100 + '%', marginInlineStart: (Math.min(n, 0) - min) / maximum * 100 + '%' };
  }
  const category = metric === 2 ? 1 : metric === 0 ? 1 : 0;
  return { index, range, table, counts, metric, category, origin, bar, maximum };
}
