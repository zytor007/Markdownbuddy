import type { EditorSelection, Text } from '@codemirror/state';
import type { SearchQuery } from '@codemirror/search';
import type { BlockRange } from '@markdownbuddy/md-render';

export interface ReadingAnchor {
  source: number;
  offset: number;
  end: boolean;
  fromEditor?: boolean;
}

export interface EditorMemory {
  readonly history: unknown;
  readonly selection: EditorSelection;
  readonly query: SearchQuery;
  readonly searchOpen: boolean;
  readonly doc: Text;
  top: number;
  left: number;
}

// Owned by one open tab. No DOM nodes, view listeners or preview decorations.
export interface DocumentSession {
  editor?: EditorMemory;
  reading?: ReadingAnchor;
  enterEditor?: number;
  restoreReading?: ReadingAnchor;
  editPosition?: number;
}

export function sourceBlock(ranges: readonly (BlockRange | null)[], offset: number) {
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const range = ranges[mid];
    if (!range) return ranges.findLastIndex(item => item !== null && item.from <= offset);
    if (range.from <= offset) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}
