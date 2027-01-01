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
 * 四个 mounter：
 *
 * * **公式** —— `math/paint.ts` 的薄接线，只写（`innerHTML` / `textContent`），
 *   不建节点、也不读全局 `document`；
 * * **图片** —— `image/figure.ts` 的换标签 + 灯箱接线，用 `el.ownerDocument`
 *   建节点、用 `el.parentNode` 换标签，同样**不读全局 `document`**；
 * * **代码** —— 两个模块，各管一半：`code/paint.ts` 换 `code` 子树（`replaceChildren`
 *   + 建 span/text），`code/chrome.ts` 建装具（头部条 / 折叠条 / 复制按钮）并管折叠。
 *   两者都只碰传进来的元素。与公式相反，它们**不需要**注入 HTML 字符串：
 *   高亮结果给的是结构化 token（安全论证写在那个文件头）。
 * * **表格** —— `table/paint.ts` 建表头排序按钮 + 交互条（筛选 / 列显隐 /
 *   三种格式的复制）+ 写那些 `data-*` 属性（权威清单在那个文件头的"写在这份
 *   DOM 上的属性"一节里，这里不复制一遍）+ 按模型重排行序。同样只碰传进来的
 *   元素，也**不需要**任何注入（交互条唯一要的外部能力是剪贴板，而它是
 *   **注入**的 `ClipboardWriter`，不是 `navigator.clipboard` ——
 *   见 `makeTableMounter`）。
 *
 * 四个都在这里而不在 `mount.ts`，是因为 `registry.ts` 从 T1 就定下的规矩：
 * **各块的 mounter 填进本表的同一条记录里**（"这一块的一切"只有一个定义处）。
 * 而 `mount.ts` 在依赖方向上**低于**本文件，反过来 import 会倒挂。
 *
 * 于是"注册表 / 内置插件表不碰 DOM"这条性质由 `registry.test.ts` 的 DOM 哨兵守着：
 * 它把 `globalThis.document` 换成抛异常的取值器，再把公开 API 全走一遍。
 * 哨兵不会拦住 mounter —— 因为 mounter 只在有人**传进真实元素**时才执行，
 * 而那种调用本来就是要碰 DOM 的。
 */

import { blockTag, blockText, lineCount, visualWidth } from './block.ts';
import { buildCodeChrome } from './code/chrome.ts';
import { foldPlan } from './code/fold.ts';
import { plainResult } from './code/highlight.ts';
import { findCodeChild, paintHighlight, type HighlightSource } from './code/paint.ts';
import { codeChrome } from './code/plan.ts';
import { type ClipboardWriter } from './copy.ts';
import { createGraphMounter, type GraphMounterOptions } from './graph/paint.ts';
import { readGraphBlock } from './graph/plan.ts';
import { createImageMounter, imageFigure, type ImageLightbox } from './image/figure.ts';
import { type Translator } from './i18n.ts';
import { paintMath } from './math/paint.ts';
import { type MathRegistry } from './math/tex.ts';
import { flattenText, type RenderNode, isElement } from './node.ts';
import { FALLBACK_BLOCK_NAME, type BlockPlugin } from './registry.ts';
import { readTable } from './table/model.ts';
import { chartFenceSource, tableChartOption } from './table/chart.ts';
import { buildTableChrome } from './table/paint.ts';
import { nextSortDirection } from './table/sort.ts';
import {
  EMPTY_VIEW,
  withColumnFilter,
  withSort,
  withToggledColumn,
  type TableView,
} from './table/view.ts';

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
  /**
   * 代码块**头部条**的高度（语言标签 + 复制按钮那一条）。
   *
   * 它是估算的一项，而真值在 `app.css`（`--mb-code-head-h`，按 em 写以便跟随
   * 版式缩放）——与 `codeLineHeight` / `codePadding` 同一个处境：**这两处的数
   * 只求量级对得上**，准不准由挂载后的实测回填修正（§4.2）。
   * 按默认字号反推：正文 16px × 代码块 0.92em = 14.72px，2em ≈ 29px。
   */
  readonly codeHeadHeight: number;
  /**
   * 折叠条（"展开全部（还有 N 行）"那一条）的高度。**只在可折叠的块上有**。
   *
   * 与 `codeHeadHeight` 同一处境，同样按默认字号反推（2em ≈ 29px）。
   */
  readonly codeFoldBarHeight: number;
  /** 标题行高。估算用单一值；各档字号的差异由 M2 的实测回填修正。 */
  readonly headingLineHeight: number;
  /** 表格行 / 列表项在行高之外额外占的间距。 */
  readonly rowExtra: number;
  /**
   * 表格**交互条**（`caption` 那一行：展开按钮 + 摘要）的高度。T10b 加的。
   *
   * 与 `codeHeadHeight` 同一个处境、同一个理由：它**恒在**（生产里表格的
   * mounter 无条件注入两个回调，见 `makeTableMounter`），所以估算公式必须把它
   * 算进去 —— 漏一项的话，一篇有几十张表的文档攒出上千像素的偏差，spacer 与真实
   * 内容对不上，滚过去露白。
   *
   * ⚠️ 与表头那枚排序按钮**不同**：那枚按钮被 CSS reset 成 `font: inherit` +
   * `padding: 0`，行盒与没有按钮时一样，所以估算里没有它（`app.css` 有门禁钉着）。
   * 交互条是一整行新盒子，藏不掉。
   *
   * 按默认字号反推：正文 16px × 0.86em ≈ 13.8px，行高与内边距合起来 ≈ 29px。
   * 与另外几个一样是**估算**，准不准等 M2 用实测回填修正（§4.2）。
   */
  readonly tableMenuHeight: number;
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
  // 两条装具的高度（见 `codeHeadHeight` / `codeFoldBarHeight` 的注）。
  codeHeadHeight: 29,
  codeFoldBarHeight: 29,
  headingLineHeight: 32,
  rowExtra: 12,
  tableMenuHeight: 29,
  chartHeight: 360,
  mathLineHeight: 42,
  imageHeight: 240,
};

/**
 * 图块的渲染链路。每一项都是**注入**的，`md-render` 一个真实现都不持有。
 *
 * 与 `math` / `highlight` 同一条口径（引擎只出现在 devDependency 与测试里），
 * 但多几项，各自都有"不注入就退化成另一种合法状态"的明确后果：
 *
 * | 注入项 | 不注入时 |
 * |---|---|
 * | `render` | 图块插件**整条不注册** ⇒ ```mermaid 落到 `code` 插件上 |
 * | `parseSvg` | 同上（它是 `render` 那条链路的一部分） |
 * | `translate` | 同上 |
 * | `cache` / `theme` | 每块都渲染（**不缓存**）—— 两者必须一起给，键少一维就会"换主题后还是旧配色" |
 * | `registerRedraw` | 主题变更时已经挂着的图**不会**重画（mermaid 把颜色内联在 SVG 里，换 CSS 无效） |
 * | `openViewer` | 正文里**不出**"放大查看"按钮 |
 *
 * 直接复用 `GraphMounterOptions` 而不是再抄一遍字段：两处各有一份口径迟早分叉，
 * 而分叉的表现是"某一项注入了却不起作用"（不报错）。
 */
export type GraphRenderOptions = GraphMounterOptions;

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
   * 灯箱注入项：**工厂 + 放大按钮的文案**（`{ make, zoomLabel }`）。
   *
   * 工厂回答"遮罩挂到哪个元素里"（应用层给的是 `(doc) => createLightbox(doc.body)`）；
   * `zoomLabel` 是正文里那颗**放大按钮**的可见文字 —— 键盘用户打开灯箱的唯一入口
   * （T12c 收口 `docs/04` §T4e 登记的那条缺口）。
   *
   * 与 `math` 不同，不注入**不会**让 `registry.mount()` 抛错 —— 图片块的
   * mounter 在没灯箱时照样工作（换 figure、出图注），只是点击不放大、
   * 也**不建放大按钮**（红线 14：链路没接就不给入口）。
   * 理由是两者的"缺省状态"不一样：没 KaTeX 时公式**没有别的正确形态**
   * （源码不是"渲染结果"），而没灯箱时 figure + 图注本身就是一个完整正确的形态。
   *
   * ⚠️ **T12c 起工厂与文案合成一项**，而不是两个独立的可选项：分开给的话，
   * "接上了灯箱却忘了文案"与"给了文案却没接灯箱"都会静默地留下同一个后果 ——
   * 键盘用户打不开灯箱（或者 Tab 到一颗按不动的按钮）。合成一项之后，
   * "接了就两样都有"是结构性的。判据在 `image/figure.ts` 的 `entryFor()`。
   *
   * 工厂而不是实例：模块加载时 `document.body` 还不一定在（而且那样一来
   * 测试里 import 一下这个包就得有 DOM）。详见 `image/figure.ts` 的头注。
   */
  readonly lightbox?: ImageLightbox;
  /**
   * 高亮来源。**没注入就没有 mounter** —— 与 `math` 同一条约定（`registry.mount()`
   * 会点名报错，而不是安静地挂出一块不高亮的代码）。
   *
   * 为什么不给一个"直接把源码原样画上去"的默认 mounter：那会把"高亮链路没接"
   * 伪装成"这块代码本来就该是这个颜色"。两者在界面上长得一样，排查时的代价却
   * 差一个量级 —— 这正是 `registry.ts` 里"没有 mounter 是合法状态，但不能与
   * 有 mounter 混为一谈"的由来。
   *
   * 注入的是**异步来源**（`HighlightSource`），因为真实现是"Worker 池 + 主线程降级"。
   * 这也是它比 `math` 多出来的一层：公式是同步渲染，代码高亮永远是异步的。
   */
  readonly highlight?: HighlightSource;
  /**
   * 翻译器（T12d）。**没注入就不出文案** —— 严格说：装具与交互条要用到文案的那一刻
   * 点名报错（`requireTranslator`），而不是画一颗没有字的按钮。
   *
   * 为什么渲染核心不自己带一张语言表：那会把"当前语言"这份**全局状态**拖进来，
   * 于是同一棵渲染树在不同语言下产出不同的结果，spec 门禁与往返校验的口径就说不清了。
   * 所以键在渲染核心（`i18n.ts` 的 `MESSAGE_KEYS`）、字在应用层
   * （`apps/desktop/src/locales/zh-CN.ts`）。图块早在 T8 就是这么做的。
   *
   * ⚠️ 它与 `clipboard` **不是**同一档：没有剪贴板只是少一颗按钮（合法降级），
   * 而没有 `t` 是**装配漏了一项** —— 那条链路今天就接不上，所以那一种是报错。
   */
  readonly translate?: Translator;
  /**
   * 剪贴板。**没注入就不出复制按钮** —— 与灯箱同一条立场，与 `math` / `highlight`
   * 相反：缺了剪贴板，代码块本身仍是完整正确的形态（看得到、选得中、用户自己按
   * 快捷键也能复制），所以它的缺席不该让挂载失败。
   *
   * 注入而不是直接读 `navigator.clipboard`：`md-render` 要能在裸 Node 里跑
   * （`registry.test.ts` 的 DOM 哨兵会把全局换成抛异常的取值器），而写剪贴板
   * 是这一层唯一需要宿主的能力。
   */
  readonly clipboard?: ClipboardWriter;
  /**
   * 图块的渲染链路。**没注入就没有图块插件** —— 与 `math` / `highlight` 同一条约定。
   *
   * ⚠️ 但"没有 mounter"在这里的表现与那两处**不一样**，这是有意的：
   * 图块插件**整条不注册**（而不是"注册了但没有 mount"），于是
   * `registry.resolve()` 会把 ```mermaid 交给 `code` 插件 ——
   * 用户看到的是一个**带高亮的代码块**（mermaid 在 Prism 里有语法），
   * 而不是 `registry.mount()` 的一句点名报错。
   *
   * 两种状态仍然区分得开：注入了却渲染失败 ⇒ 降级块（`data-graph-state="degraded"`
   * + 一行小字）；没注入 ⇒ 代码块（`data-block="code"`、有代码块装具）。
   * 后者是 `kind.ts` 头注承诺的降级路径，也是"图块插件不在也能用"的全部意义。
   */
  readonly graph?: GraphRenderOptions;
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

/**
 * 造代码块的 mounter。**没注入高亮来源就返回 `undefined`**（理由同 `makeMathMounter`）。
 *
 * ## 这个 mounter 是**异步**的，所以它有两条别人没有的责任
 *
 * 1. **`destroy()` 必须取消在途的那次高亮。** 虚拟化会频繁拆块（滚出窗口就拆），
 *    而高亮要走一次 Worker 往返。不取消的话，结果回来时会去改一个**可能已经属于
 *    别的块**的元素 —— 虚拟化复用下标，`code` 元素被回收再分配是正常现象。
 *    症状是"某块代码偶尔显示成另一块的内容"，而且极难复现。
 * 2. **不许在异步回调里抛。** 这是一个游离的定时器/微任务，抛出去没有调用方接得住
 *    （`registry.mount()` 早就返回了）。所以判据不一致那两处的报错**都在同步段**里炸。
 *
 * ## 有意**不提供** `update`
 *
 * `BlockHandle.update` 是可选成员，而今天应用层**没有任何调用者**
 * （`virtual.ts` 只调 `destroy`；文档一变就整篇重建）。写一个没人走的 `update`
 * 等于多一条没人守着的路径 —— 与本项目删 `mountDocument` 是同一条理由：
 * 测试守一条没人走的路，比不写它更糟。
 *
 * ## 高度这件事要分三段看，别混成一件
 *
 * 1. **高亮不改高度。** 它只把**同一段字符**切成带作用域的片段（`highlight.ts`
 *    的出口保证 `tokens.join('') === source`），字符数、行数、字体、行高、内边距
 *    一个都没变。所以画完之后**不需要**重新量。
 * 2. **装具（头部条 / 折叠条）改高度**，但它改的是"一块代码块本来有多高"——
 *    估算公式已经把那两条算进去了（见 code 插件的 `estimateHeight`），
 *    所以它不需要任何额外通知。⚠️ 这一条直到 M1-b 末批才成立：在那之前代码块
 *    压根没有装具，估算里也没有这两项。
 * 3. **折叠是唯一"用户按下时才变高度"的动作**，它必须通知虚拟化
 *    （`context.onHeightChange` → `virtual.ts` 把那一块标成待重量）。漏了不会
 *    报错：高度模型里那一块**下面所有块的坐标全是旧的**，滚过去会露出一片空白。
 */
function makeCodeMounter(
  highlight: HighlightSource | undefined,
  clipboard: ClipboardWriter | undefined,
  translate: Translator | undefined,
): BlockPlugin['mount'] | undefined {
  if (highlight === undefined) {
    return undefined;
  }

  return (el, context) => {
    const chrome = codeChrome(context.block);
    if (chrome === null) {
      // 与公式那条同一个形态：`match` 认下的块却读不出素材 = 两处判据分叉了。
      throw new Error(
        '代码块插件拿到了读不出源码的节点：match 的判据（pre[data-block="code"]）' +
          '与 codeChrome 必须一致。',
      );
    }

    // **同步**定位要画的元素。找不到就当场炸 —— 建树（`mount.ts`）一定产出
    // `pre > code`，找不到说明有人绕过 `createNode` 手搓了元素。
    // 放在同步段里炸而不是等异步回调：那时没有调用方接得住。
    const code = findCodeChild(el);
    if (code === null) {
      throw new Error(
        '代码块元素里没有 <code> 子元素：建树（mount.ts 的 pre > code）与这里必须一致。',
      );
    }

    let cancelled = false;

    // 装具与高亮各管各的一半：装具是同步的（标签 / 复制 / 折叠），高亮是异步的。
    // 装具先建 —— 它建出来的头部条与折叠条本来就应该**先于**高亮结果存在，
    // 否则一块长代码会先显示成"没装具"的样子，然后头部条突然插进来把内容顶下去。
    const chromeHandle = buildCodeChrome(el, chrome, {
      ...(context.onHeightChange === undefined
        ? {}
        : { onHeightChange: context.onHeightChange }),
      ...(clipboard === undefined ? {} : { clipboard }),
      // 文案查表器（T12d）：装具要写"复制 / 展开全部（还有 N 行）"这些字。
      // 与 `clipboard` 一样条件展开（`exactOptionalPropertyTypes` 之下"没有这个属性"
      // 与"属性是 undefined"是两种状态）—— 没给就没给，装具那一层会点名报错。
      ...(translate === undefined ? {} : { translate }),
    });

    // 用两参 `then(ok, err)` 而不是 `.catch()`：后者会把 `ok`（也就是 `paintHighlight`）
    // 抛出的异常也吸进错误分支，于是同一个元素被画两次；而实现里的 bug 应当以
    // unhandled rejection 的形式**大声**冒出来，不该被降级路径顺手接住。
    //
    // ⚠️ 两条路画完都要报一次 `onContentChange`（**不是** `onHeightChange`，
    // 见 `registry.ts` 里那一段）：这一步把 `code` 的子树整批换掉了，而叠在块上的
    // 东西（逐字高亮）拿着指向**具体文本节点**的 `Range` —— 不报的话，那一处
    // 高亮会静默消失，而且**没有任何触发源会再画一次**（它不产生滚动事件、
    // 也不改高度，`DocumentBody` 的两条观察器都收不到）。
    //
    // 放在 `paintHighlight` **之后**：先让新节点就位，重画的人来了才有东西可指。
    // 降级那一支（来源 reject）同样换了内容，所以同样要报。
    void highlight.highlight(chrome.rawLanguage, chrome.source).then(
      (result) => {
        if (!cancelled) {
          paintHighlight(code, result);
          context.onContentChange?.();
        }
      },
      (error: unknown) => {
        if (cancelled) {
          return;
        }
        // 注入进来的来源没守约（`HighlightSource` 承诺永不 reject）。**不许静默**：
        // 画成降级态 —— 内容照旧逐字符完整，而状态属性让"这条链路坏了"看得见。
        const message = error instanceof Error ? error.message : String(error);
        paintHighlight(
          code,
          plainResult(chrome.rawLanguage, chrome.source, `highlight-source-rejected: ${message}`),
        );
        context.onContentChange?.();
      },
    );

    return {
      // ⚠️ 一律**不动 DOM**：`destroy()` 之后这个元素已经被虚拟化摘出文档，而
      // **下标会被复用** —— 同一个下标下一次挂出来的是另一个元素（`attachBlocks`
      // 每次都现建），旧那个就此作废。再往里写没有任何人能看到，只会让闭包一直
      // 攥着它不放。所以两条异步路径（高亮、复制反馈）各自都要能被取消。
      destroy() {
        cancelled = true;
        chromeHandle.destroy();
      },
    };
  };
}

/**
 * 造表格的 mounter。**无条件给**（与图片块同一个立场）—— 整列对齐、列标签、
 * 表头排序、筛选与列显隐都不依赖任何注入：`md-render` 自己就能算，没有
 * "链路没接"这种状态。
 *
 * ## 视图状态由这一层持有，于是它有一个已知的寿命
 *
 * 与折叠态（`buildCodeChrome` 的 `expanded`）同一个处境：状态在这个闭包里，
 * 而虚拟化会把滚出视口的块**拆掉重建**，于是那一块回到文档顺序 / 全部可见。
 * 要跨卸载保住它，得把状态挪到应用层的 store（`README.md` 的"已知偏离"里
 * 记着同一条，那一条说的是折叠）。
 *
 * 这里**不做**"把状态写进 DOM 属性再读回来"那一手：属性是界面状态，不是记忆；
 * 读回来的那份还得判断来源可不可信 —— 而它解决不了根因（元素本身会被丢弃）。
 * ⚠️ 一个**例外**：筛选输入框与比较符下拉框**确实**是状态的草稿（用户打了一半的
 * `1.` 不是合法条件）—— 但那是界面层内部的草稿，不是"跨卸载的记忆"，
 * 所以它留在 DOM 里，而视图里只放**生效的**条件（见 `paint.ts` 的 `paintMenu`）。
 *
 * ## 三个回调都把新视图算完之后再画
 *
 * `withSort` / `withColumnFilter` / `withToggledColumn` 都是**纯函数**（判断在
 * `table/view.ts` 里），这一层只负责"把老状态换成新状态、重画、报高度"。
 * 于是"点第二列的复选框藏了第三列"这类错法在裸 Node 里就能钉住，而这里只剩
 * 三行连线。
 *
 * ## 每次交互之后为什么要报高度
 *
 * 三件事**都会**改这一块的高度：
 *
 * * 排序 —— 行序变了 → `table-layout: auto` 重算列宽；
 * * 筛选 —— 行少了，整块矮一截；
 * * 列显隐 —— 列宽重新分配，单元格内容换行与否跟着变。
 *
 * 不通知的话，高度模型里它下面所有块的坐标全是旧的：滚过去露出一片空白，
 * 而且没有任何报错 —— 与折叠代码块走的是同一条通道、同一个理由。
 *
 * ## 剪贴板是**注入**进来的，而且只影响"多不多一颗按钮"
 *
 * 与 `makeCodeMounter` 同一个处境、同一条红线：`md-render` 不读
 * `navigator.clipboard`（那会让它在裸 Node 里跑不起来，也让复制这件事在测试里
 * 只能靠打桩全局）。没注入就没有复制按钮 —— 表格本身仍然是完整正确的形态。
 *
 * ⚠️ 但它**不**影响 `estimateHeight`：复制按钮住在**已经算过的**交互条那一行里
 * （`metrics.tableMenuHeight` 是"一整行"的估算，那一行在不在由 mounter 决定，
 * 而 mounter 无条件给）—— 所以有 / 没剪贴板的那张表，估算高度**相同**。
 * 这条与代码块头部条的处境不同：那边的头部条是"标签 + 复制 + 折叠"三件事
 * 拼出来的，高度也只有一个数。
 */
function makeTableMounter(
  clipboard: ClipboardWriter | undefined,
  translate: Translator | undefined,
): NonNullable<BlockPlugin['mount']> {
  return (el, context) => {
    const model = readTable(context.block);
    if (model === null) {
      // 收窄类型用的绊线，顺带把"分叉"这条留个落点（与 image / math / code
      // 三条同款）。⚠️ 说清它今天**可达性**成什么样：`match` 与本句读的是
      // **同一个** `blockTag`，所以结构上分不了叉 —— 这里不可能真炸。
      // 真正会分叉的是 `readTable`（读**渲染树**）与 `paint.ts` 的
      // `readSkeleton`（读 **DOM**）：后者是前者的重写，"第 j 行"的取法差一点，
      // 模型里的行号就映射不回 DOM 行 —— 那一处的检查在 `paintRows` 里，
      // 也是唯一有测试专门喂坏输入的那一处。
      throw new Error(
        '表格块插件拿到了读不出表格的节点：match 的判据（table 标签）' +
          '与 readTable 必须一致。',
      );
    }

    /** 这一块的视图状态。初始是"不排序 / 不筛选 / 全列可见"。 */
    let view: TableView = EMPTY_VIEW;

    /** 重画：模型与视图**同一次**落下去（管线只在 `applyView` 里走一遍）。 */
    const redraw = (): void => {
      chrome.apply(model, view);
    };

    // 生成图表（T10d）：只有"注入落盘通路 + 这一块有源码区间"才建按钮。
    // 区间为 null（阅读态没穿 ranges）时不建 —— 拿不到插入点，建了也是颗死按钮。
    const insertChart = context.onInsertChart;
    const tableRange = context.block.range;
    const chartHook =
      insertChart !== undefined && tableRange !== null
        ? {
            onChart: (): void => {
              const out = tableChartOption(model, view.visibility);
              if (out.ok) {
                insertChart(chartFenceSource(out.option), tableRange);
              }
            },
          }
        : {};

    const chrome = buildTableChrome(el, model, {
      onMenuToggle: () => context.onHeightChange?.(),
      onSort(column) {
        // 三态循环在 `sort.ts`：无 → 升 → 降 → 无；换一列从升序重来。
        view = withSort(view, nextSortDirection(view.sort, column));
        redraw();
        context.onHeightChange?.();
      },
      onFilter(column, filter) {
        view = withColumnFilter(view, column, filter);
        redraw();
        context.onHeightChange?.();
      },
      onToggleColumn(column) {
        // 列数是**原始**模型的（菜单里列的是源码列，藏了列也还在菜单里）。
        view = withToggledColumn(view, column, model.columnCount);
        redraw();
        context.onHeightChange?.();
      },
      // 复制**不是**视图状态：它不重画、不报高度（复制按钮的样子由它自己的
      // 定时器管），所以这里没有 `onCopy` 那一项，只有写手本身。
      ...(clipboard === undefined ? {} : { clipboard }),
      // 文案查表器（T12d）：交互条的标签 / 占位符 / 复制按钮 / 摘要都要它。
      ...(translate === undefined ? {} : { translate }),
      ...chartHook,
    });

    redraw();

    return {
      destroy() {
        // 装具那边只有"监听"可摘（没有定时器、没有在途请求）：三件事都是同步的。
        chrome.destroy();
      },
    };
  };
}

/**
 * 造图块的 mounter。**没注入渲染链路就返回 `undefined`** —— 与公式 / 代码同款。
 *
 * ⚠️ 但 `undefined` 在这里的**后果**与那两处不同，值得写清楚：公式与代码的插件
 * 照旧注册（`match` 照旧命中），只是没有 `mount`，于是 `registry.mount()` 会
 * 点名报错。图块**整条不注册** —— 因为"图块插件不在"必须能让 ```mermaid
 * 落到 `code` 插件上（见 `kind.ts` 头注与 `BuiltinPluginOptions.graph` 的注）。
 *
 * 这个差别不是随手定的：公式没有"别的正确形态"（源码不是渲染结果），
 * 而 ```mermaid 的源码**本来就是一个合法的代码块**。
 */
function makeGraphMounter(
  graph: GraphRenderOptions | undefined,
): BlockPlugin['mount'] | undefined {
  if (graph === undefined) {
    return undefined;
  }
  return createGraphMounter(graph);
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
 * | 65 | `graph` | **必须严格高于 `code`** —— 它与 `code` 认的是**同一个块**（`pre[data-block="code"]` + 引擎名语言），优先级是唯一的胜负判据。⚠️ 且它是**条件注册**的（没注入渲染链路就不进表），"不在"正是 ```mermaid 降级成代码块的机制 |
 * | 60 | `code` `table` `math` | 带专属属性的结构块 —— 判定要用到 `data-*`，比标签名更具体 |
 * | 50 | `heading` `list` `blockquote` `raw-html` `hr` | 有专属标签的块级容器 |
 * | 45 | `image` | 标签就是 `p`，只能靠**内容**认；比"有专属标签"那一档弱，比通用段落强 |
 * | 40 | `paragraph` | 最通用的那一个，永远排在具体块后面 |
 * | −∞ | `fallback` | 兜底：只有前面全不认才轮到它 |
 *
 * ⚠️ **T8d 摘掉了一个 `chart` 插件**（原本占 60 档，认 `div[data-block="chart"]`）。
 * 它是 T1 时"契约先落、生产者后到"的产物，而 T8c 定下"图块走 `pre[data-block="code"]`
 * + 引擎名语言"之后，它就**永远不会被匹配到**了 —— `render.ts` 从不产出
 * `div[data-block="chart"]`。T8d 又定下"本批只做 ECharts"（Chart.js 只能出 canvas、
 * 产不出 SVG，与整条 SVG 中心的管线冲突），于是那个生产者不会来。
 * 一段没有生产者的 `match` 比没有更糟：它会让人以为"图表块有两条路"。
 * §4.2 的"对图表给一个固定占位高度"由 `graph` 插件承担（`estimateHeight` 同样是
 * `metrics.chartHeight`），所以 `chartHeight` 这个尺寸**留着**。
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
  const codeMount = makeCodeMounter(options.highlight, options.clipboard, options.translate);
  const imageMount = createImageMounter(options.lightbox);
  const graphMount = makeGraphMounter(options.graph);

  const paragraphLike = (text: string): number =>
    wrappedLines(text, metrics.charsPerLine) * metrics.lineHeight + metrics.paragraphGap;

  const plugins: BlockPlugin[] = [
    // ── 60：带专属属性的结构块 ──────────────────────────────────────────
    {
      name: 'code',
      priority: 60,
      // `isHeavy` 保持 `false`：§4.2 / §4.6 把"代码高亮"列进过"重组件延迟挂载"那一类，
      // 但那是**高亮还在主线程上跑**的年代。今天高亮走 Worker 池
      // （`workers/compose.ts`），主线程只剩"把 token 画成 span"这一步 ——
      // 既没有初始化成本，也没有能靠"接近视口"省掉的解析工作。
      // （懒加载机制本身也还没有消费者：`isHeavy` 是给 M2 的 `IntersectionObserver` 读的声明。）
      isHeavy: false,
      match: (block) => blockTag(block) === 'pre' && attrIs(block, 'data-block', 'code'),
      estimateHeight: (block) => {
        // 忽略：软换行（长行在窄容器里折行）。代码块通常横向滚动，不折行。
        // 行数走 `lineCount` 这个单一真源 —— 折叠判定（T2）用的是同一个函数，
        // 否则"估算说 31 行、折叠说 30 行"，阈值两侧的行为会不一致。
        //
        // ⚠️ 估算按**初始态**算，而初始态是**折叠**的：>30 行的块第一眼只显示
        // 30 行。不这么算的话，每个长代码块的 spacer 都会多撑出几百像素
        // （50 行的块白白多算 20 行 × 行高），一堆块下来就是一屏的偏差。
        // 用户手动展开之后不再回到估算 —— 那一步由实测回填写进模型，
        // 且折叠按钮会把那一块标成待重量（见 `makeCodeMounter`）。
        const lines = lineCount(codeContent(block.node));
        const fold = foldPlan(lines);
        const chromeHeight =
          metrics.codeHeadHeight + (fold.foldable ? metrics.codeFoldBarHeight : 0);
        return fold.visibleLines * metrics.codeLineHeight + metrics.codePadding + chromeHeight;
      },
      // 条件展开而不是 `mount: codeMount`：`exactOptionalPropertyTypes` 下
      // "没这个属性"与"属性是 undefined"是两种状态，而 `registry.mount()`
      // 只认前者。理由与 math 那条逐字相同。
      ...(codeMount === undefined ? {} : { mount: codeMount }),
    },
    {
      name: 'table',
      priority: 60,
      isHeavy: false,
      match: (block) => blockTag(block) === 'table',
      estimateHeight: (block) => {
        // 忽略：单元格内的折行、行高的行间差异。按行数估已足够摆 spacer。
        const rows = Math.max(1, countTag(block.node, 'tr'));
        // 加的是**交互条**那一行（T10b）：它恒在（mounter 无条件注入两个回调），
        // 藏不掉，所以估算必须算上 —— 理由见 `tableMenuHeight` 的注。
        return (
          rows * (metrics.lineHeight + metrics.rowExtra) +
          metrics.paragraphGap +
          metrics.tableMenuHeight
        );
      },
      // 无条件给 mount（与 image 同款）。⚠️ **表头那枚排序按钮**不改表格的高度：
      // 它在 CSS 里被 reset 成 `font: inherit` + `padding: 0`，行盒与没有按钮时
      // 一样 —— 所以估算里没有它那一项（`app.css` 有门禁钉着）。
      // ⚠️ 但**交互条**（`caption` 那一行）不一样：它是一整行新盒子、藏不掉，
      // 所以估算里有 `tableMenuHeight` 一项（见上）。两者别混。
      mount: makeTableMounter(options.clipboard, options.translate),
    },
    {
      // 公式块（`math/syntax.ts` 产 `div[data-block="math"]`）。
      // §4.2 / §4.6 把 KaTeX 列进"重组件延迟挂载"那一类（Mermaid / KaTeX /
      // 代码高亮 / 表格网格，都等 `IntersectionObserver` 报"接近视口"才初始化），
      // 所以 `isHeavy: true`。
      //
      // 与 `graph` 不同，这里**给的不是固定高度**：显示公式的高度从一行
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

  // 图块插件**条件注册**（见 `makeGraphMounter` 的注）：没注入渲染链路时它
  // 根本不进表，于是 ```mermaid 落到 `code` 插件上渲染成一个代码块。
  //
  // ⚠️ `priority: 65` 这个数是**判据的一部分**，不是随手挑的：它必须**严格大于**
  // `code` 的 60。两个插件认的是**同一个块**（`pre[data-block="code"]` 且语言是
  // 引擎名），所以"谁赢"完全由优先级决定。低了 = 图永远渲染不出来、被当代码块
  // 高亮，**且没有任何报错**（`kind.ts` 头注里那条不变量）。
  // `blocks.test.ts` 有一条断言专门钉这件事 —— 把 65 改成 60 它当场红。
  //
  // 位置（push 到末尾）不影响解析顺序：`createRegistry` 按优先级降序排，
  // 与数组顺序无关。
  if (graphMount !== undefined) {
    plugins.push({
      name: 'graph',
      priority: 65,
      // §4.2 / §4.6 把 Mermaid 列进"重组件延迟挂载"那一类（与 KaTeX、图表网格
      // 一起等 `IntersectionObserver` 报"接近视口"才初始化），所以 `isHeavy: true`。
      isHeavy: true,
      // 判据就是 `readGraphBlock`（纯数据、裸 Node 可跑）—— 与 mounter 里重算的
      // 是**同一个函数**，于是"match 认了、mounter 读不出"这条分叉在结构上不存在。
      match: (block) => readGraphBlock(block.node) !== null,
      // 与 `chart` 插件同一个立场：图多高，渲染树里没有（引擎才知道），
      // 所以给固定占位，靠挂载后的实测回填修正（§4.2）。
      estimateHeight: () => metrics.chartHeight,
      mount: graphMount,
    });
  }

  return plugins;
}

/** 默认尺寸下的内置插件表。 */
export const BUILTIN_PLUGINS: readonly BlockPlugin[] = makeBuiltinPlugins();

// ---------------------------------------------------------------------------

function attrIs(block: { readonly node: RenderNode }, name: string, value: string): boolean {
  const node = block.node;
  return isElement(node) && node.attrs[name] === value;
}
