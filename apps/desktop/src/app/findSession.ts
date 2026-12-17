import type { AppState } from './store.ts';
import type { RenderedDocument } from './renderedDocument.ts';
import type { FindResults } from '../shell/find.ts';
import { cachedResults, indexInSlices } from './findIndex.ts';

// Restart interrupted work on tab activation, reopening or a fresh render.
// The request identity also handles A → B → A before the next timer fires.
let latest = 0;
export function deferSearch(
  get: () => AppState,
  rendered: RenderedDocument | null,
  query: string,
  done: (results: FindResults) => void,
): boolean {
  const id = ++latest;
  if (!rendered || rendered.text.length < 256_000 || cachedResults(query, rendered.blockTexts)) return false;
  const current = () => id === latest && get().rendered === rendered &&
    get().findQuery === query && get().finding;
  void indexInSlices(query, rendered.blockTexts, current).then(results => {
    if (results && current()) done(results);
  });
  return true;
}
