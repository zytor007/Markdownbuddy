// Resolve the same ESM export used by render.ts, including under pnpm isolation.
import MarkdownIt from 'markdown-it';
export { MarkdownIt };

// Used synchronously in an isolated benchmark process. Time the actual parse
// inside each render so both phases experience the same scheduling delays.
export function measureParse(render, now = () => performance.now()) {
  const original = MarkdownIt.prototype.parse;
  let calls = 0;
  let parse = 0;
  MarkdownIt.prototype.parse = function (...args) {
    calls += 1;
    const start = now();
    const tokens = original.apply(this, args);
    parse = now() - start;
    return tokens;
  };
  try {
    const start = now();
    render();
    const total = now() - start;
    if (calls !== 1) throw new Error(`Expected a single markdown-it parse per render, received ${calls}`);
    if (!(parse > 0 && total > parse)) throw new Error(`Invalid paired timing: parse=${parse}, total=${total}`);
    return { total, parse, tree: total - parse };
  } finally {
    MarkdownIt.prototype.parse = original;
  }
}
