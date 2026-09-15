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
 *
 * ## 这个文件里的 DOM 在哪
 *
 * 判定（`match`）、估算（`estimateHeight`）、优先级都是**纯数据**。DOM 触点只有
 * 两个 mounter：
 *
 * * **公式** —— `math/paint.ts` 的薄接线，只写（`innerHTML` / `textContent`），
 *   不建节点、也不读全局 `document`；
 * * **图片** —— `image/figure.ts` 的换标签 + 灯箱接线，用 `el.ownerDocument`
 *   建节点、用 `el.parentNode` 换标签，同样**不读全局 `document`**。
 *
 * 两个都在这里而不在 `mount.ts`，是因为 `registry.ts` 从 T1 就定下的规矩：
 * **各块的 mounter 填进本表的同一条记录里**（"这一块的一切"只有一个定义处）。
 * 而 `mount.ts` 在依赖方向上**低于**本文件，反过来 import 会倒挂。
 *
 * 于是"注册表 / 内置插件表不碰 DOM"这条性质由 `registry.test.ts` 的 DOM 哨兵守着：
 * 它把 `globalThis.document` 换成抛异常的取值器，再把公开 API 全走一遍。
 * 哨兵不会拦住 mounter —— 因为 mounter 只在有人**传进真实元素**时才执行，
 * 而那种调用本来就是要碰 DOM 的。
 */

import { blockTag, blockText, lineCount, visualWidth } from './block.ts';
import { createImageMounter, imageFigure, type LightboxFactory } from './image/figure.ts';
import { paintMath } from './math/paint.ts';
import { type MathRegistry } from './math/tex.ts';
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
   * 图片块的**固定**占位高度 —— 图片本身的高度。
   *
   * 与 `chartHeight` 同一个处境：**这张图多高，渲染树里没有**（Markdown 没有
   * 表达"图片尺寸"的语法），所以只能给固定占位。真正的修正途径是图片解码完之后
   * 的实测回填（M2 的 Fenwick 更新），不是把公式编得更巧。
   *
   * 取 240 而不是 `chartHeight` 那个 360：正文里插入的图以截图、示意图居多，
   * 高过一整屏的图反而不常见；估高了的代价比估矮了更糟（spacer 撑出一个空屏）。
   */
  readonly imageHeight: number;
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
  imageHeight: 240,
};

/**
 * 内置插件表的**可选能力**。
 *
 * 与 `BlockMetrics` 同一个理由（注入而非依赖）：`md-render` 的运行时依赖仍然
 * 只有 markdown-it，KaTeX 由应用层装、由应用层注入。
 */
export interface BuiltinPluginOptions {
  /**
   * 公式渲染器链。**没注入就没有 mounter** —— 届时 `registry.mount()` 会点名报错，
   * 而不是安静地挂出一块空白（`registry.ts` 的既定约定）。
   *
   * 注入它等于应用层声明"我要渲染公式"；不注入则是"公式只当纯文本看"，
   * 两者都是合法状态，但**不能是同一个状态** —— 这就是"没有 mounter 就抛错"的意义。
   */
  readonly math?: MathRegistry;
  /**
   * 灯箱工厂：**遮罩挂到哪个元素里**由应用层决定（`(doc) => createLightbox(doc.body)`）。
   *
   * 与 `math` 不同，不注入**不会**让 `registry.mount()` 抛错 —— 图片块的
   * mounter 在没灯箱时照样工作（换 figure、出图注），只是点击不放大。
   * 理由是两者的"缺省状态"不一样：没 KaTeX 时公式**没有别的正确形态**
   * （源码不是"渲染结果"），而没灯箱时 figure + 图注本身就是一个完整正确的形态。
   *
   * 工厂而不是实例：模块加载时 `document.body` 还不一定在（而且那样一来
   * 测试里 import 一下这个包就得有 DOM）。详见 `image/figure.ts` 的头注。
   */
  readonly lightbox?: LightboxFactory;
}

/** 一段文字按全宽字折算后要占几行。至少一行 —— 空段落也占一行。 */
function wrappedLines(text: string, charsPerLine: number): number {
  return Math.max(1, Math.ceil(visualWidth(text) / charsPerLine));
}

/**
 * 造公式块的 mounter。**没注入渲染器就返回 `undefined`**。
 *
 * 为什么不给一个"什么都不做"的 mounter：那会让 `registry.mount()` 成功返回一个
 * 空白元素，把"公式渲染链路没接"伪装成"这块内容本来就空"。两者在界面上长得一样，
 * 在排查时的代价却差一个量级。
 */
function makeMathMounter(math: MathRegistry | undefined): BlockPlugin['mount'] | undefined {
  if (math === undefined) {
    return undefined;
  }

  return (el, context) => {
    const paint = (node: RenderNode): void => {
      if (paintMath(el, node, math) === null) {
        // `match` 认下的块却读不出公式源码 = 两处判据分叉了。当场炸，
        // 而不是把一块空白留给用户 —— 这正是 `registry.mount` 不肯静默的理由。
        throw new Error(
          '公式块插件拿到了读不出公式的节点：match 的判据（data-block="math"）' +
            '与 paintMath 的判据（data-math + 源码）必须一致。',
        );
      }
    };

    paint(context.block.node);

    return {
      update(next) {
        paint(next);
      },
      // KaTeX 的产物是**静态 DOM**：没有实例、没有监听、没有定时器。
      // 虚拟化回收元素时整个丢掉即可。所以这里是空实现 —— 不是"忘了写清理"，
      // 而是"确实没有可清理的东西"（有变更再加，不要预先写个假的）。
      destroy() {
        // 有意为空。
      },
    };
  };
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
 * | 45 | `image` | 标签就是 `p`，只能靠**内容**认；比"有专属标签"那一档弱，比通用段落强 |
 * | 40 | `paragraph` | 最通用的那一个，永远排在具体块后面 |
 * | −∞ | `fallback` | 兜底：只有前面全不认才轮到它 |
 *
 * `image` 单独占一档（而不是并进 50）是想让"判据的强弱"在数字上看得见：
 * 50 那一档判标签（`h1`…`h6` / `ul` / `blockquote`…），而 45 这一档得把
 * 子节点结构读一遍（`imageFigure`）。将来若有别的"内容判据"的块，
 * 它该落在 45 而不是 50。
 */
export function makeBuiltinPlugins(
  metrics: BlockMetrics = DEFAULT_BLOCK_METRICS,
  options: BuiltinPluginOptions = {},
): readonly BlockPlugin[] {
  assertMetrics(metrics);

  const mathMount = makeMathMounter(options.math);
  const imageMount = createImageMounter(options.lightbox);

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
      // 条件展开而不是 `mount: mathMount`：`exactOptionalPropertyTypes` 下
      // "没这个属性"与"属性是 undefined"是两种状态，而 `registry.mount()`
      // 只认前者（`plugin.mount === undefined`）。写 `mount: undefined`
      // 会被类型系统当场拒绝 —— 这是它在帮我们守规矩，不是在找麻烦。
      ...(mathMount === undefined ? {} : { mount: mathMount }),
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

    // ── 45：内容判据的块（标签是通用的 `p`，靠子节点结构认） ──────────
    {
      // 图片块：`p` 里恰好一张图（裸图或被链接包着的图）。
      //
      // ⚠️ **在树里它仍然是 `<p><img></p>`** —— 换成 `figure` 是 DOM 侧的事。
      // 理由与判据全部写在 `image/figure.ts` 的头注里（一句话版：两份 spec 语料
      // 有 40 条"段落只含一张图"的用例，把 p 换成 figure 会当场打破
      // CommonMark 652 / GFM 672 两道门禁，而 `spec-compare` 只剥属性不剥结构）。
      //
      // `isHeavy: true`：图片是 §4.2 点名的"视口优先 + 懒加载"那一类。
      // ⚠️ 今天**还没有**任何懒加载机制 —— `isHeavy` 是给 M2 的虚拟化读的声明，
      // 顺手标上它是因为"这张图要不要在视口外先解码"的答案现在就已经确定了。
      name: 'image',
      priority: 45,
      isHeavy: true,
      match: (block) => imageFigure(block.node) !== null,
      estimateHeight: (block) => {
        // 忽略：图片自身的宽高比（树里没有）。所以给固定占位（见 `imageHeight`），
        // 与 `chart` 同一个立场。图注倒是能估 —— 它是文本，按 measure 折算行数。
        const caption = imageFigure(block.node)?.caption ?? '';
        const captionLines = caption === '' ? 0 : wrappedLines(caption, metrics.charsPerLine);
        return metrics.imageHeight + captionLines * metrics.lineHeight + metrics.paragraphGap;
      },
      // 无条件给 mount：图片块的 mounter **总是**存在（哪怕没注入灯箱）。
      // 这与公式那条条件展开不同 —— 那边的 mounter 是"渲染器接上了没有"的一部分，
      // 这边换 figure / 出图注是"这一块本来该有的样子"，不依赖任何注入。
      mount: imageMount,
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
