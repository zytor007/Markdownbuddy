import { findInBlocks, type FindHit, type FindResults } from '../shell/find.ts';

const empty: FindResults = { hits: [], truncated: false };
const versions = new WeakMap<readonly string[], { query: string; results: FindResults }>();

export function cachedResults(query: string, blocks: readonly string[] | null) {
  if (!blocks || !query) return empty;
  const entry = versions.get(blocks);
  return entry?.query === query ? entry.results : null;
}

export function findResultsOf(query: string, blocks: readonly string[] | null): FindResults {
  const cached = cachedResults(query, blocks);
  if (cached || !blocks) return cached ?? empty;
  const results = findInBlocks(query, blocks, Infinity);
  versions.set(blocks, { query, results });
  return results;
}

// A fenced block can be the whole file. Keep only a prefix table across yields,
// never a second array containing every character in the document.
function* scan(query: string, blocks: readonly string[], hits: FindHit[]) {
  if (!query) return;
  const literal = /^[^a-zA-Z\uD800-\uDFFF]+$/.test(query) && query.toLowerCase() === query.toUpperCase();
  const ascii = /^[\x00-\x7F]+$/.test(query);
  const lower = query.toLowerCase();
  const word = Array.from(query, char => char.toLowerCase());
  const prefix = new Uint32Array(word.length);
  for (let i = 1, match = 0; i < word.length; i++) {
    while (match && word[match] !== word[i]) match = prefix[match - 1] ?? 0;
    if (word[match] === word[i]) match++;
    prefix[i] = match;
  }
  let remaining = 16384;
  const pair = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;
  for (let block = 0; block < blocks.length; block++) {
    const text = blocks[block]!;
    if (text.length < 16384 && word.length <= 64) {
      // A BMP literal cannot begin inside a surrogate pair. Look for the
      // first hit before scanning for pairs. Count each preceding pair
      // just once, even when the same paragraph has thousands of matches.
      if (literal) {
        let start = text.indexOf(query);
        if (start >= 0) {
          pair.lastIndex = 0;
          let next = pair.exec(text);
          let skipped = 0;
          do {
            while (next && next.index < start) {
              skipped++;
              next = pair.exec(text);
            }
            hits.push({ block, start: start - skipped, end: start + query.length - skipped });
            start = text.indexOf(query, start + query.length);
          } while (start !== -1);
        }
      } else if (ascii && /^[\x00-\x7F]*$/.test(text)) {
        const source = text.toLowerCase();
        for (let start = source.indexOf(lower); start !== -1; start = source.indexOf(lower, start + lower.length)) {
          hits.push({ block, start, end: start + lower.length });
        }
      } else {
        for (const { start, end } of findInBlocks(query, [text], Infinity).hits) hits.push({ block, start, end });
      }
      remaining -= text.length + 1;
      if (remaining <= 0) { yield; remaining = 16384; }
      continue;
    }
    let end = 0, match = 0;
    for (const char of text) {
      const value = char.toLowerCase();
      while (match && word[match] !== value) match = prefix[match - 1] ?? 0;
      if (word[match] === value) match++;
      end++;
      if (match === word.length) {
        hits.push({ block, start: end - match, end });
        match = 0;
      }
      if (--remaining <= 0) { yield; remaining = 16384; }
    }
  }
}

export async function indexInSlices(query: string, blocks: readonly string[], current: () => boolean) {
  const hits: FindHit[] = [];
  const scanner = scan(query, blocks, hits);
  // Let the input and pending indicator paint before starting a long
  // scan. Hidden windows cannot rely on an animation frame being issued.
  if (typeof requestAnimationFrame === 'function' && !document.hidden) {
    await new Promise<void>(resolve => {
      const fallback = setTimeout(resolve, 40);
      requestAnimationFrame(() => { clearTimeout(fallback); resolve(); });
    });
  }
  for (;;) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const until = performance.now() + 6;
    do {
      if (!current()) return null;
      if (scanner.next().done) {
        const results = { hits, truncated: false };
        versions.set(blocks, { query, results });
        return results;
      }
    } while (performance.now() < until);
  }
}
