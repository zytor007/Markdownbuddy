/** Delegate table clicks to the source range of the mounted top-level block. */
import { COLUMN_ATTR, ROW_ATTR, type BlockRange } from '@markdownbuddy/md-render';

import { cellRefFrom, type CellSelection } from '../../app/table-selection.ts';

type TableRange = (table: Element) => BlockRange | null;

interface CellPath {
  readonly cell: Element;
  /** 往上找到的 `<table>`；形状异常时是 `null`（调用方放弃）。 */
  readonly table: Element | null;
}

function pathOf(target: Element | null, article: Element): CellPath | null {
  let cursor: Element | null = target;
  let cell: Element | null = null;
  let table: Element | null = null;

  // Table controls may replace the clicked node before the event bubbles.
  // Stop at the article or a detached tree's non-element parent.
  while (cursor && cursor !== article && typeof cursor.getAttribute === 'function') {
    // Sorting and menu controls own their clicks. Bubbling through the parent
    // header cell must not replace the edit target with that heading.
    if (['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(cursor.tagName)) {
      return null;
    }
    if (cell === null && cursor.getAttribute(ROW_ATTR) !== null) {
      cell = cursor;
    }
    if (table === null && cursor.tagName === 'TABLE') {
      table = cursor;
    }
    cursor = cursor.parentNode as Element | null;
  }

  return cell === null ? null : { cell, table };
}

export function cellSelectionAt(
  target: Element | null,
  article: Element,
  rangeOf: TableRange,
): CellSelection | null {
  const path = pathOf(target, article);
  if (!path?.table || path.table.parentNode !== article) {
    return null;
  }

  const table = rangeOf(path.table);
  const ref = cellRefFrom(path.cell.getAttribute(ROW_ATTR), path.cell.getAttribute(COLUMN_ATTR));
  return table && ref ? { table, ref } : null;
}

export interface TableClickOptions {
  /** 挂监听的地方（正文的滚动容器）。点击靠冒泡走到这儿。 */
  readonly root: Element;
  /** 顶层表的父元素。 */
  readonly article: Element;
  readonly rangeOf: TableRange;
  readonly onSelect: (selection: CellSelection) => void;
}

/**
 * 挂上"点表格里的一格"这条监听。交回的是卸载函数。
 *
 * 委托在 `root` 上而不是逐格挂：正文是虚拟化的，格子会随滚动**反复挂上摘下**，
 * 逐格挂监听就得在每次窗口变化时重挂一遍（漏一处的症状是"某些格子点了没反应"，
 * 且只在滚动之后出现）。
 */
export function attachTableCellClicks(options: TableClickOptions): () => void {
  let activeCell: Element | null = null;
  const onClick = (event: Event): void => {
    const target = event.target as Element | null;
    const selection = cellSelectionAt(target, options.article, options.rangeOf);
    if (selection !== null) {
      const cell = pathOf(target, options.article)?.cell;
      if (cell) {
        activeCell?.removeAttribute('data-cell-selected');
        cell.setAttribute('data-cell-selected', 'true');
        activeCell = cell;
      }
      options.onSelect(selection);
    }
  };

  options.root.addEventListener('click', onClick);
  return () => options.root.removeEventListener('click', onClick);
}
