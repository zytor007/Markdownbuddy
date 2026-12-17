// The synchronous tree always has readable TeX. Only an actual math node
// requests KaTeX. A rejected expression can then request the local SVG engine.
import {
  createKatexRenderer, createMathRegistry, KATEX_RENDERER_NAME, MATHJAX_RENDERER_NAME,
  type MathRegistry, type MountOptions,
} from '@markdownbuddy/md-render';

export const MATH: MathRegistry = createMathRegistry();
export const MOUNT_OPTIONS: MountOptions = { math: MATH };

let loading: Promise<void> | undefined;
async function prepareEngine(): Promise<void> {
  if (!MATH.has(KATEX_RENDERER_NAME)) {
    const [katex] = await Promise.all([
      import('katex'),
      typeof document === 'undefined' ? undefined : import('katex/dist/katex.min.css'),
    ]);
    MATH.register(KATEX_RENDERER_NAME, createKatexRenderer(katex.default));
  } else {
    const { MATHJAX_RENDERER } = await import('./mathjax.ts');
    MATH.register(MATHJAX_RENDERER_NAME, MATHJAX_RENDERER);
  }
}

function prepareNext(): Promise<void> | undefined {
  if (MATH.has(MATHJAX_RENDERER_NAME)) return;
  return loading ??= prepareEngine().finally(() => { loading = undefined; });
}
MATH.prepareNext = prepareNext;

// Exports render an inert tree, so every formula must settle before serialization.
export async function ensureMath(): Promise<void> {
  while (!MATH.has(MATHJAX_RENDERER_NAME)) await prepareNext();
}
