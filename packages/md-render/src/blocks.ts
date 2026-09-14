/**
 * 内置块插件表 —— 把 `render.ts` 今天**真的会产出**的那些块登进注册表。
 *
 * ## 为什么高度估算要接参数，而不是写死数字
 *
 * 估算公式里的每一个数都是**排版决策**，而排版决策的真源在 `md-tokens`
 * （行高 1.75、`--measure: 46rem`、正文字号 ≥ 16px…）。`md-render` 不能反过来
 * 依赖 `md-tokens` —— 依赖方向是单向的（`md-tokens` 是零依赖的叶子）。
 * 所以走注入：应用层把令牌值算好传进来，这里只留一组**能独立跑测试**的默认值。
 *
 * 默认值是按令牌反推的（正文 16px × 行高 1.75 = 28px；measure 672px ÷ 16px
 * ≈ 42 个全宽字/行），但**它们不是排版真源**，只是"没人注入时也能工作"的兜底。
 *
 * ## 估算只求"量级对"，求准要靠实测回填
 *
 * 实施方案 §4.2 说得很清楚：占位高度用于摆放 spacer，滚动时再用**实测值**修正
 * （Fenwick 更新 O(log n)）。所以估算的目标不是"一次算准"，而是
 * **不要让 spacer 差出一个屏幕** —— 差一个屏幕，滚动条就会跳。
 * 下面每个公式的注释都写明了它忽略了什么，方便 M2 拿到实测数据后决定要不要补。
 */

import { blockTag, blockText, lineCount, visualWidth } from './block.ts';
import { flattenText, type RenderNode, isElement } from './node.ts';
import { FALLBACK_BLOCK_NAME, type BlockPlugin } from './registry.ts';

/** 估算高度要用到的排版尺寸。单位统一是 px。 */
export interface BlockMetrics {
  /** 正文行高。 */
  readonly lineHeight: number;
  /** 一行放得下多少个**全宽**字符。中英混排下英文按半宽折算，见 `visualWidth`。 */
  readonly charsPerLine: number;
  /** 段间距。 */
  readonly paragraphGap: number;
  /** 代码块行高（等宽字体通常略高于正文）。 */
  readonly codeLineHeight: number;
  /** 代码块上下内边距 + 边框的合计。 */
  readonly codePadding: number;
  /** 标题行高。估算用单一值；各档字号的差异由 M2 的实测回填修正。 */
  readonly headingLineHeight: number;
  /** 表格行 / 列表项在行高之外额外占的间距。 */
  readonly rowExtra: number;
  /** 图表块的**固定**占位高度（§4.2：对图表给一个固定占位高度）。 */
  readonly chartHeight: number;
  /**
   * 显示模式公式**每行源码**占的高度。
   *
   * 取得比正文行高大：分数、上下标、根号、矩阵都会把行撑开。这里按正文行高的
   * 1.5 倍估（28 → 42）——**是估算**，与别的值一样等 M2 用实测回填修正。
   */
  readonly mathLineHeight: number;
}

/**
 * 默认尺寸，按 `md-tokens` 的排版决策反推。
 *
 * ⚠️ 改任何一个之前请先想清楚：它们是**估算**的输入，估算错了 spacer 就错了。
 * 应用层应当注入自己算出来的真值（见文件头注）。
 */
export const DEFAULT_BLOCK_METRICS: BlockMetrics = {
  lineHeight: 28,
  charsPerLine: 42,
  paragraphGap: 21,
  codeLineHeight: 20,
  codePadding: 26,
  headingLineHeight: 32,
  rowExtra: 12,
  chartHeight: 360,
  mathLineHeight: 42,
};

/** 一段文字按全宽字折算后要占几行。至少一行 —— 空段落也占一行。 */
function wrappedLines(text: string, charsPerLine: number): number {
  return Math.max(1, Math.ceil(visualWidth(text) / charsPerLine));
}

/** 直接子元素里指定标签的个数。 */
function childCount(node: RenderNode, tag: string): number {
  if (!isElement(node)) {
    return 0;
  }
  return node.children.filter((child) => isElement(child) && child.tag === tag).length;
}

/** 递归数指定标签的个数（表格的 `tr` 在 `thead` / `tbody` 里面）。 */
function countTag(node: RenderNode, tag: string): number {
  if (!isElement(node)) {
    return 0;
  }
  let total = 0;
  for (const child of node.children) {
    if (isElement(child) && child.tag === tag) {
      total += 1;
    }
    total += countTag(child, tag);
  }
  return total;
}

/** 代码块里的正文（`pre > code > text`）。 */
function codeContent(node: RenderNode): string {
  return flattenText([node]);
}

/** 检查注入的尺寸都讲道理。坏值会让估算变成 `Infinity` / `NaN`。 */
function assertMetrics(metrics: BlockMetrics): void {
  for (const [key, value] of Object.entries(metrics)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`块尺寸 ${key} 必须是正的有限数，实得 ${String(value)}`);
    }
  }
}

/**
 * 造内置插件表。
 *
 * **优先级分组**（数字本身不重要，分组才重要）：
 *
 * | 优先级 | 谁 | 为什么 |
 * |---|---|---|
 * | 60 | `code` `table` `chart` `math` | 带专属属性的结构块 —— 判定要用到 `data-*`，比标签名更具体 |
 * | 50 | `heading` `list` `blockquote` `raw-html` `hr` | 有专属标签的块级容器 |
 * | 40 | `paragraph` | 最通用的那一个，永远排在具体块后面 |
 * | −∞ | `fallback` | 兜底：只有前面全不认才轮到它 |
 */
export function makeBuiltinPlugins(
  metrics: BlockMetrics = DEFAULT_BLOCK_METRICS,
): readonly BlockPlugin[] {
  assertMetrics(metrics);

  const paragraphLike = (text: string): number =>
    wrappedLines(text, metrics.charsPerLine) * metrics.lineHeight + metrics.paragraphGap;

  return [
    // ── 60：带专属属性的结构块 ──────────────────────────────────────────
    {
      name: 'code',
      priority: 60,
      isHeavy: false,
      match: (block) => blockTag(block) === 'pre' && attrIs(block, 'data-block', 'code'),
      estimateHeight: (block) => {
        // 忽略：软换行（长行在窄容器里折行）。代码块通常横向滚动，不折行。
        // 行数走 `lineCount` 这个单一真源 —— 折叠判定（T2）用的是同一个函数，
        // 否则"估算说 31 行、折叠说 30 行"，阈值两侧的行为会不一致。
        const lines = lineCount(codeContent(block.node));
        return lines * metrics.codeLineHeight + metrics.codePadding;
      },
    },
    {
      name: 'table',
      priority: 60,
      isHeavy: false,
      match: (block) => blockTag(block) === 'table',
      estimateHeight: (block) => {
        // 忽略：单元格内的折行、行高的行间差异。按行数估已足够摆 spacer。
        const rows = Math.max(1, countTag(block.node, 'tr'));
        return rows * (metrics.lineHeight + metrics.rowExtra) + metrics.paragraphGap;
      },
    },
    {
      // ⚠️ 契约先落、生产者后到：图表的渲染在 M2（§4.5），但 §4.2 明确点名
      // "对图表给一个固定占位高度"，所以这条估算现在就定下来并配断言。
      // M2 实现图表块时**必须**给顶层节点打 `data-block="chart"` —— 否则匹配不上，
      // 会落到兜底的 24px 上，图表区就会出现一次明显的滚动跳动。
      name: 'chart',
      priority: 60,
      isHeavy: true,
      match: (block) => attrIs(block, 'data-block', 'chart'),
      estimateHeight: () => metrics.chartHeight,
    },
    {
      // 公式块（`math/syntax.ts` 产 `div[data-block="math"]`）。
      // §4.2 / §4.6 把 KaTeX 列进"重组件延迟挂载"那一类（Mermaid / KaTeX /
      // 代码高亮 / 表格网格，都等 `IntersectionObserver` 报"接近视口"才初始化），
      // 所以 `isHeavy: true`。
      //
      // 与 `chart` 不同，这里**给的不是固定高度**：显示公式的高度从一行
      // `x^2` 到十几行 `\begin{aligned}` 都有，用常数会让长公式的 spacer
      // 差出一个屏幕。按**源码行数**估，量级才跟得上。
      name: 'math',
      priority: 60,
      isHeavy: true,
      match: (block) => attrIs(block, 'data-block', 'math'),
      estimateHeight: (block) => {
        // 忽略：分数 / 根号 / 矩阵会把单行撑得比 `mathLineHeight` 高很多。
        // 这一项要靠 M2 的实测回填补，估算这里只保证"长公式占得更多"。
        const lines = Math.max(1, lineCount(blockText(block)));
        return lines * metrics.mathLineHeight + metrics.paragraphGap;
      },
    },

    // ── 50：有专属标签的块级容器 ────────────────────────────────────────
    {
      name: 'heading',
      priority: 50,
      isHeavy: false,
      match: (block) => /^h[1-6]$/.test(blockTag(block) ?? ''),
      estimateHeight: (block) =>
        wrappedLines(blockText(block), metrics.charsPerLine) * metrics.headingLineHeight +
        metrics.paragraphGap,
    },
    {
      name: 'list',
      priority: 50,
      isHeavy: false,
      match: (block) => {
        const tag = blockTag(block);
        return tag === 'ul' || tag === 'ol';
      },
      estimateHeight: (block) => {
        // 忽略：条目内的折行。列表项普遍很短，按条目数估已经够用。
        const items = childCount(block.node, 'li');
        return Math.max(1, items) * (metrics.lineHeight + metrics.rowExtra) + metrics.paragraphGap;
      },
    },
    {
      name: 'blockquote',
      priority: 50,
      isHeavy: false,
      match: (block) => blockTag(block) === 'blockquote',
      estimateHeight: (block) => paragraphLike(blockText(block)),
    },
    {
      name: 'hr',
      priority: 50,
      isHeavy: false,
      match: (block) => blockTag(block) === 'hr',
      estimateHeight: () => metrics.lineHeight,
    },
    {
      name: 'raw-html',
      priority: 50,
      isHeavy: false,
      match: (block) => blockTag(block) === 'div' && attrIs(block, 'data-raw-html', 'true'),
      estimateHeight: (block) => paragraphLike(blockText(block)),
    },

    // ── 40：最通用的段落 ────────────────────────────────────────────────
    {
      name: 'paragraph',
      priority: 40,
      isHeavy: false,
      match: (block) => blockTag(block) === 'p',
      estimateHeight: (block) => paragraphLike(blockText(block)),
    },

    // ── 兜底 ────────────────────────────────────────────────────────────
    //
    // 它**是可达的**，不是摆设：顶层裸文本节点（`render.ts` 的 inline 兜底分支）
    // 和将来任何没登记的标签都会落到这里。故意不给它 `estimateHeight` ——
    // 让注册表用默认高度，而不是在这里再编一个公式。
    {
      name: FALLBACK_BLOCK_NAME,
      priority: Number.NEGATIVE_INFINITY,
      isHeavy: false,
      match: () => true,
    },
  ];
}

/** 默认尺寸下的内置插件表。 */
export const BUILTIN_PLUGINS: readonly BlockPlugin[] = makeBuiltinPlugins();

// ---------------------------------------------------------------------------

function attrIs(block: { readonly node: RenderNode }, name: string, value: string): boolean {
  const node = block.node;
  return isElement(node) && node.attrs[name] === value;
}
