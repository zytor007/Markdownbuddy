/**
 * statically render Markdown into the platform-neutral tree from [`./node.ts`].
 *
 * ## 为什么走 `md.parse()` 的 token 流，而不是 `md.render()` 的 HTML 字符串
 *
 * `md.render()` 直接吐 HTML 字符串。看起来省事，但接下来每一件事都会变难：
 *
 * * 要给标题加锚点 id，只能拿正则去改字符串（`<h2>` 里可能已经有 id）
 * * 要提高解析结果的安全性，只能上 HTML 解析 + 白名单（多一个 parse5）
 * * 要按块做缓存 / 虚拟化（§4.1、§4.6），得先把 HTML 字符串切回块 —— 而
 *   "把 HTML 安全地切块"本身就是个难题
 *
 * token 流是结构化的，上面每件事都变成一次树遍历。多写的这部分代码是一次性的，
 * 换来的是后面四个里程碑不必回头。
 *
 * ## M0 的能力边界（有意为之，不是漏做）
 *
 * 覆盖：标题 / 段落 / 有序与无序列表（含嵌套与紧凑列表）/ 引用 / 链接 / 图片 /
 * 分割线 / 行内代码 / 强调 / 删除线 / 围栏代码块（纯文本，无高亮）/
 * 表格（朴素语义表格）/ 公式（`$…$`、`$$…$$`、```` ```math ````）/
 * 脚注 / 任务列表 / 提示框。
 *
 * **公式只产"带源码的节点"，不产画好的公式**：TeX → HTML 那一步由应用层注入的
 * 渲染器做（`math/tex.ts`），渲染树本身不携带任何**生成出来的 HTML 片段** ——
 * 理由见 `math/tex.ts` 与 `math/katex.ts` 的文件头。
 *
 * **表格与围栏代码块是"保底"而非"成品"**：实施方案把表格网格与 Prism 高亮
 * 分别排在 M1 的 `md-blocks-table`、`md-blocks-code`。这里先按最朴素的语义
 * 标签渲染出来，唯一目的是**不让内容凭空消失** —— 一个打开表格却什么都不显示的
 * 阅读器，比一个表格丑的阅读器严重得多。M1 会用块注册表整体替换掉这两条路径。
 *
 * **原始 HTML 不渲染**：引擎以 `html: false` 构造，`<div>` 这类标签会作为
 * 可见文本出现，而不是被执行或解析。这是 M0 的安全选择（无 HTML 解析器、
 * 无 XSS 面）；将来要做，也应该是显式开关 + 白名单清洗。
 *
 * **唯一的例外是 HTML 注释**：`<!-- … -->` 会被**剥掉**（`comment.ts`）。
 * 它是行内批注（`docs/04` §3 T11e）的持久化形态 —— 注释是**给人看的旁注**，
 * 不是内容，所以"注释真的只是注释"（带批注的文档与去掉批注的同一份文档
 * 渲染出的树逐字节相同）比"`<div>` 一律当文本"这条一致性更重要。
 * 注意这不影响上一条：`html: false` 下连注释都只是普通文本，剥它**不需要**
 * 任何 HTML 解析器。
 */

import MarkdownIt, { type Token } from 'markdown-it';

import { element, flattenText, isElement, type ElementNode, type RenderNode, text } from './node.ts';
import { type Heading, Slugger } from './slug.ts';
import { applyCallouts } from './callout.ts';
import { stripCommentNodes, stripInlineComments } from './comment.ts';
import {
  footnoteAnchorElement,
  footnoteContainerAttrs,
  footnotePlugin,
  footnoteRefElement,
} from './footnote.ts';
import { displaySource, MATH_FENCE_LANGUAGE, mathElement, mathPlugin } from './math/syntax.ts';
import { ALIGN_ATTR } from './table/model.ts';
import { applyTaskLists } from './tasklist.ts';

/** 渲染选项。 */
export interface RenderOptions {
  /**
   * 把 Markdown 里写的图片路径，转成当前环境真的能加载的 URL。
   *
   * 桌面端传 Tauri 的 asset 协议转换函数（本地文件默认加载不了）；
   * 导出 HTML 时传 undefined，路径原样保留。
   * 放在参数里而不是写死，是为了让这个包不依赖任何平台 API。
   */
  readonly resolveImage?: (src: string) => string;

  /**
   * 是否给标题写入 `id`（锚点）。默认 `true`。
   *
   * 关掉它的场景是"只想要纯排版、不要锚点"（例如嵌到别的页面里）。
   */
  readonly headingIds?: boolean;

  /**
   * 是否把裸 URL / 裸邮箱自动变成链接（GFM 的 autolink 扩展）。默认 `true`。
   *
   * 关掉它得到的是**严格 CommonMark 语义**：`https://example.com` 就是一段普通
   * 文字。两个场景需要它：
   *
   * * **对拍**。`spec.test.ts` 的基准跑法就是关掉它 —— 否则 spec 里 4 个用例
   *   会因为这条扩展而失配，而"失配原因是 linkify"就只能写在注释里当断言，
   *   没人验证得了。开关一开，那句话变成可执行的。
   * * **保真导出**。把文档交给别的 Markdown 工具链时，擅自把裸 URL 变成链接
   *   会改变文档语义（源码真源原则）。
   *
   * 阅读视图当然是开着 —— 一个不认裸链接的阅读器是反直觉的。
   */
  readonly linkify?: boolean;

  /**
   * 是否把 `- [ ] foo` / `- [x] foo` 渲染成任务列表（GFM 的 task list 扩展）。
   * 默认 `true`。
   *
   * 阅读视图要它（勾选框是这类清单存在的全部意义）。关掉它的场景是对拍：
   * 两份规范语料的 profile 各自声明口径，见 `spec-compare.ts` 的 `SpecProfile`。
   *
   * 关掉之后 `- [ ] foo` 回到 CommonMark 的字面理解 —— 列表项正文就是 `[ ] foo`。
   * 这正是"原始 Markdown 是唯一真源"的体现：这是个**视图**开关，
   * 文档里的字节一个都不动。
   */
  readonly taskLists?: boolean;
}

/** 一次渲染的结果。 */
export interface RenderedDocument {
  /** 文档正文的渲染树。 */
  readonly nodes: readonly RenderNode[];
  /** 按文档顺序抽取出的标题树，供大纲侧栏使用。 */
  readonly headings: readonly Heading[];
  /**
   * **每一个顶层表格**在源码里的起始偏移，按文档顺序。T9c 第五批加的。
   *
   * ## 它解决什么问题
   *
   * "点阅读态表格里的一格 → 切到编辑态、把光标落到那一格的源码位置"这条通道
   * 需要一个**源码位置**，而渲染树里一个位置都没有（`block.ts` 头注讲过为什么
   * 当初刻意不加）。表格有 `token.map`，于是位置在这里就能**精确**拿到 ——
   * 比"两侧各自数一数这是第几张表、按下标对上"强得多：那种约定把
   * markdown-it 与 lezer **两套解析器**耦合在一起，谁哪天多认/少认一张表，
   * 症状是"光标跳到了另一张表上"，而且**不报错**。
   *
   * ## 为什么只有一个 `from`，没有 `to`
   *
   * 用得上"这是哪张表"的那个动作（`md-editor` 的 `tableAt(root, offset)`）
   * 只吃一个偏移。而"表格到哪儿结束"两侧口径**本来就差一位**：
   * 这里按行算到下一行行首（含最后一个 `\n`），lezer 的 `Table.to` 正好落在
   * 那个 `\n` 上。给一个用不上的 `to` 只会多一个迟早被人当成"应该相等"的坑。
   *
   * ## 判据与守卫
   *
   * * **只收顶层的表**：嵌套在引用块 / 列表项里的表**不收**（它们也不是独立的
   *   块，阅读态根本不会给它们装表格装具）。`renderDocument` 的顶层循环本来
   *   就只走顶层 token，所以这一点是结构上成立的，不是筛出来的。
   * * **只在"这个 token 真的产出了一张表"时才记**：`table_open` 走的是通用
   *   容器分支，理论上可能被改成产出别的节点。记之前先确认 `step.nodes`
   *   恰好是**一个** `table` 元素 —— 不满足就不记（位置少一个 ⇒ 点击时定位
   *   失效，而不是**定位到错的地方**）。
   * * **与顶层表格块的数量对账**是一条断言（`render.test.ts`）：数量不等就说明
   *   上面那条前提坏了。顺序不需要另证 —— 顶层循环天然按文档顺序走。
   *
   * ## ⚠️ 它是 M2 的临时替代品
   *
   * §4.1 给块画的是 `{ id, type, range, hash, node }`，`range` 要等
   * `token.map` 一路传到 `Block` 上。那一天到来时，这一列应当**被删掉**
   * （换成 `block.range.from`），而不是留成第二份"源码位置"的口径。
   */
  readonly tableStarts: readonly number[];
  /**
   * 与 `nodes` **等长**的顶层块源码区间（半开），2026-10-26 加的。
   *
   * ## 为什么是"可能为 null"的数组，而不是"有的块多一个字段"
   *
   * 区间不是挂在节点上的：`renderBlock` 一步可能产出**多个**节点（例如脚注区
   * 那种在文档末尾拼出来的结构），那时一个 `token.map` 无法平分给几个节点。
   * 硬塞给第一个节点等于撒谎。所以这里如实给 `null`，由调用方决定要不要用
   * —— **"没有区间"必须是一个能表达的状态**，不是缺字段。
   *
   * ## ⚠️ 与 `tableStarts` 的关系
   *
   * `tableStarts` 是这张表的**特例**（顶层表格的 `from`）。两者同源、同一次
   * 计算，`render.test.ts` 有一条判据逐项对账。等 `Block.range` 真的落到
   * `block.ts` 上时，`tableStarts` 应当**被删掉**（换成 `blockRanges[i].from`），
   * 而不是留成第二份口径。
   *
   * ## ⚠️ 两道工序之后才对得上
   *
   * `nodes` 是跑完提示框 / 任务列表两道工序之后的数组，而区间是**按步骤**算的。
   * 两者等长**不是**结构上必然的 —— 它是那两道工序"1:1"这条不变量的**结论**。
   * 所以长度不匹配时这里整列退化成 `null`（宁可没有区间，也不要错位的区间：
   * 错位的症状是"点这个块、跳到那个块"，不报错）。
   */
  readonly blockRanges: readonly (BlockRange | null)[];
}

/** 一个顶层块的源码区间（半开，`to` 指向块之后那一行的行首）。 */
export interface BlockRange {
  readonly from: number;
  readonly to: number;
}

/** 顶层渲染的结果，**两道工序之前**。见 `renderDocumentParts`。 */
export interface RenderedParts {
  /** 渲染树，未跑提示框 / 任务列表两道工序。 */
  readonly nodes: readonly RenderNode[];
  /** 标题树（与 `renderDocument` 交回的同一份）。 */
  readonly headings: readonly Heading[];
  /** 与 `nodes` 等长；`null` = 这一步给不出可信区间（见 `blockRanges`）。 */
  readonly ranges: readonly (BlockRange | null)[];
  /** 顶层表格的源码起点，口径与 `RenderedDocument.tableStarts` 逐字相同。 */
  readonly tableStarts: readonly number[];
}

/**
 * 引擎实例。按 `linkify` 取值的不同各建一个，模块级缓存。
 *
 * `linkify` 是 markdown-it 的**构造选项**（规则表在构造时装配），不是 `parse()`
 * 的参数，所以两种取值必须各有一个实例 —— 每次渲染重建引擎会白付一遍规则装配
 * 的成本，而首屏预算是 300ms（§6.3），这笔钱不值得花。
 *
 * 其余选项逐条都有理由，两种取值共用：
 *
 * * `html: false` —— 不解析原始 HTML（见文件头）
 * * `linkify` —— 见 `RenderOptions.linkify`
 * * `typographer: false` —— 不做引号/破折号的艺术化替换。Markdown 是纯文本
 *   真源，阅读视图擅自把 `--` 变成 `—` 会让"我看到的"和"我写的"不一致
 * * `breaks: false` —— 单个换行仍是软换行（CommonMark 行为），不擅自升级成 `<br>`
 */
type MarkdownItInstance = InstanceType<typeof MarkdownIt>;

const engines = new Map<boolean, MarkdownItInstance>();

function engineFor(linkify: boolean): MarkdownItInstance {
  const cached = engines.get(linkify);
  if (cached) {
    return cached;
  }

  const created = new MarkdownIt({
    html: false,
    linkify,
    typographer: false,
    breaks: false,
  });

  // 脚注是**唯一**以 markdown-it 规则形式实现的能力（块规则 + 行内规则 + core 规则）。
  // 其余扩展（任务列表、提示框）都是"解析完再在渲染树上动"的工序，脚注做不到 ——
  // 裸 markdown-it 会把 `[^1]: …` 当成链接引用定义吃掉，定义正文再也拿不回来。
  // 完整理由见 `footnote.ts` 的文件头。
  footnotePlugin(created);

  // 公式是**第二处**、也是最后一处注册引擎规则的能力，理由同样是"引擎对这段语法的
  // 默认理解是错的"：`\$` 的反斜杠在 token 流里就已经被吃掉，树工序再也分不出
  // "字面美元号"与"公式开头"；块级 `$$` 更必须在块解析阶段就决定这一行算不算段落。
  // 见 `math/syntax.ts` 的文件头。
  mathPlugin(created);

  // markdown-it 把 `fuzzyLink` 显式关着（`new LinkifyIt()` 之后又 `set({fuzzyLink:false})`），
  // 所以默认只认带协议的 URL 和邮箱，**不认裸域名** `www.example.com`。
  // 而 GFM 的 autolink 扩展要认它（spec「Autolinks (extension)」11 个用例里 8 个在测裸域名）。
  // 打开它才是"阅读器该有的样子"：一个不认裸链接的阅读器是反直觉的。
  if (linkify) {
    created.linkify.set({ fuzzyLink: true });
  }

  engines.set(linkify, created);
  return created;
}

/**
 * markdown-it 的工具集。这里只用到 `unescapeAll`：反转义 + 解实体。
 *
 * 从实例上取而不是直接 import `markdown-it/lib/common/utils` —— 后者是内部
 * 路径，跨小版本可能搬家；`md.utils` 是公开挂在实例上的。
 */
const { unescapeAll } = engineFor(true).utils;

/**
 * 容器型 token → 标签名。
 *
 * 列表、引用、表格全部走这一张表。它们在这套结构下没有区别：都是
 * "一个 `<x>_open`、一段子节点、一个 `<x>_close`"。把它们分开写只会得到
 * 五个几乎一样的函数。
 */
const CONTAINERS: Readonly<Record<string, string>> = {
  bullet_list_open: 'ul',
  ordered_list_open: 'ol',
  list_item_open: 'li',
  blockquote_open: 'blockquote',
  table_open: 'table',
  thead_open: 'thead',
  tbody_open: 'tbody',
  tr_open: 'tr',
  th_open: 'th',
  td_open: 'td',
  // 脚注区（`footnote.ts` 在 token 流末尾追加的那一组）。语义上是"文末注释列表"，
  // 用 `<section>` + `<ol>` 而不是 `<div>` + `<ul>`：脚注天然有序（编号即引用顺序），
  // 而 `<section>` 让这块在无障碍树里成为一个可跳转的区域。
  footnote_block_open: 'section',
  footnote_list_open: 'ol',
  footnote_item_open: 'li',
};

/** 行内容器 → 标签名。 */
const INLINE_CONTAINERS: Readonly<Record<string, string>> = {
  strong_open: 'strong',
  em_open: 'em',
  // 删除线用 `<del>` 而不是 `<s>`。两者都能让浏览器画出横线，语义却不同：
  // `<s>` 是"不再准确"，`<del>` 是"被删除"。Markdown 的 `~~x~~` 表达的是后者，
  // 而 cmark-gfm 与 GitHub 输出的也正是 `<del>`（spec「Strikethrough (extension)」
  // 的期望输出写死了它）。用 `<s>` 会同时偏离语义和字节。markdown-it 的 token
  // 名沿用了 `<s>`，这里换掉的是标签，不是 token 名。
  s_open: 'del',
  link_open: 'a',
};

/** 认得出是外部链接的协议前缀。 */
const EXTERNAL_LINK = /^(?:https?:|mailto:|tel:)/i;

/** 从 markdown-it 塞在 `style` 里的对齐声明中取值。 */
const TEXT_ALIGN = /text-align:\s*(left|center|right)/;

/** 渲染过程中的共享状态。 */
interface Context {
  readonly slugger: Slugger;
  readonly headings: Heading[];
  readonly options: RenderOptions;
}

/**
 * 取一个属性的值，**一律返回字符串**。
 *
 * 强制转字符串不是防御性编程，是修一个真实差异：markdown-it 往 `attrs` 里塞的
 * 值**不保证是字符串**（有序列表的 `start` 就是数字）。DOM 属性值只能是字符串，
 * 而这里的节点将来要原样跨 Worker 传递、经 `setAttribute` 落盘 —— 在入口统一
 * 转换，好过让每个调用点各自记得转。
 */
function attr(token: Token, name: string): string | undefined {
  if (!token.attrs) {
    return undefined;
  }
  for (const [key, value] of token.attrs) {
    if (key === name) {
      return String(value);
    }
  }
  return undefined;
}

/**
 * 把 markdown-it 的 `style="text-align:right"` 换成 `data-align="right"`。
 *
 * 换掉的理由不是洁癖：对齐要落到 CSS 上，而 CSS 那边要**同时**管住 `th` 和
 * `td`。用 `data-align` 属性选择器能一处写对；散在 `style` 里的行内样式则
 * 只能各自为政 —— 这正是先前"表头没跟着数字列右对齐"那个 bug 的成因。
 */
function alignment(token: Token): Record<string, string> {
  const style = attr(token, 'style');
  const align = style ? TEXT_ALIGN.exec(style)?.[1] : undefined;
  return align ? { [ALIGN_ATTR]: align } : {};
}

/**
 * 找出与 `open` 配对的闭合 token 下标。
 *
 * markdown-it 把嵌套结构拍平成一个数组，只用 `nesting`（`+1` 开 / `-1` 合）
 * 表达层级。顺着数一遍就能配平，比按类型猜可靠 —— 同名嵌套（列表套列表）
 * 也能正确配对。
 *
 * 找不到时返回 `-1`（理论上不会发生；真发生了就当作"到末尾为止"，宁可少渲染
 * 一个闭合标签，也不要抛异常让整篇文档打不开）。
 */
function matchingClose(tokens: readonly Token[], open: number): number {
  let depth = 0;

  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) {
      return -1;
    }
    if (token.nesting === 1) {
      depth += 1;
    } else if (token.nesting === -1) {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

/** 区间渲染的结果：产出的节点 + 下一个待处理的 token 下标。 */
interface Step {
  readonly nodes: readonly RenderNode[];
  readonly next: number;
}

/** 造一个"跳过这个 token"的结果。 */
function skip(index: number): Step {
  return { nodes: [], next: index + 1 };
}

/**
 * 图片 alt 的文本：把行内子节点压成**纯文本**。
 *
 * 为什么不能直接用 `token.content`：那是 alt 的**源码原文**。`![foo *bar*]` 的
 * `content` 是 `foo *bar*`，而 alt 应该是 `foo bar` —— 标记必须被剥掉。
 * CommonMark 对这一点有明确要求，spec 里 7 个用例在测它（#573–#589）。
 *
 * 规则照抄 cmark 的"plain 模式"：只有文本（含行内代码的文本）进入结果，
 * 换行类节点变成一个空格，其余元素**不产出自己的标签、但子节点继续参与**。
 * 所以嵌套图片取它自己的 alt。
 */
function altText(nodes: readonly RenderNode[]): string {
  let out = '';

  for (const node of nodes) {
    if (node.kind === 'text') {
      // 树里的裸 `\n` 只可能来自软换行（markdown-it 不为它单开节点），
      // 而 cmark 在 plain 模式下把换行一律写成空格。
      out += node.text.replaceAll('\n', ' ');
      continue;
    }

    if (node.tag === 'img') {
      // 我们的 img 节点没有子节点（`element('img', attrs, [])`），
      // 所以嵌套图片的文本只能从它自己的 alt 上取。
      out += node.attrs.alt ?? '';
      continue;
    }

    if (node.tag === 'br') {
      out += ' ';
      continue;
    }

    out += altText(node.children);
  }

  return out;
}

/** 渲染一张图片。 */
function renderImage(token: Token, context: Context): ElementNode {
  const source = attr(token, 'src') ?? '';
  const resolve = context.options.resolveImage;
  const src = resolve ? resolve(source) : source;

  // alt 走"渲染行内子节点 → 压成纯文本"，而不是取 `token.content`。
  // 见 altText 的注释：`content` 是源码原文，标记还在里面。
  const children = token.children ?? [];
  const alt = altText(renderInline(children, context, 0, children.length));

  const attrs: Record<string, string> = { src, alt };

  const title = attr(token, 'title');
  if (title) {
    attrs.title = title;
  }

  // 长文档里图片常常远在视口之外。交给浏览器延迟解码，首屏能省下不少时间
  // （§6.3 的首屏预算是 300ms）。注意这不等于 §4.6 的视口虚拟化 ——
  // 那是"连 DOM 都不建"，这是"建了但晚点解码"，两者互补。
  attrs.loading = 'lazy';
  attrs.decoding = 'async';

  return element('img', attrs, []);
}

/** 渲染一个链接。 */
function renderLink(token: Token, children: readonly RenderNode[]): ElementNode {
  const href = attr(token, 'href') ?? '';
  const attrs: Record<string, string> = { href };

  const title = attr(token, 'title');
  if (title) {
    attrs.title = title;
  }

  if (EXTERNAL_LINK.test(href)) {
    // 不去设 `target="_blank"`：在 WebView 里它的行为取决于宿主配置，
    // 而外部链接正确的归宿是**系统浏览器**。这个判断由外壳做（拦截点击、
    // 调系统打开），渲染器只负责把"这是外链"这件事标出来。
    attrs['data-external'] = 'true';
    attrs.rel = 'noopener noreferrer';
  }

  return element('a', attrs, children);
}

/** 渲染一段行内 token。 */
function renderInline(
  tokens: readonly Token[],
  context: Context,
  from: number,
  to: number,
): RenderNode[] {
  const nodes: RenderNode[] = [];
  let index = from;

  while (index < to) {
    const token = tokens[index];
    if (!token) {
      break;
    }

    const containerTag = INLINE_CONTAINERS[token.type];
    if (containerTag) {
      const close = matchingClose(tokens, index);
      const inner = renderInline(tokens, context, index + 1, close < 0 ? to : close);

      nodes.push(
        token.type === 'link_open'
          ? renderLink(token, inner)
          : element(containerTag, {}, inner),
      );
      index = close < 0 ? to : close + 1;
      continue;
    }

    switch (token.type) {
      case 'text':
      case 'text_special':
        nodes.push(text(token.content));
        break;

      // 软换行是**源码里的换行**，不是"要断行"。渲染成一个换行符，
      // 交给 HTML 的空白折叠规则把它变成一个空格 —— 与 CommonMark 的语义一致。
      case 'softbreak':
        nodes.push(text('\n'));
        break;

      case 'hardbreak':
        nodes.push(element('br', {}, []));
        break;

      case 'code_inline':
        nodes.push(element('code', {}, [text(token.content)]));
        break;

      // 行内公式 `$…$`（`math/syntax.ts` 的行内规则产出）。
      // 判定（定界符、空白、不跨行）全在规则里做完了，这里拿到的一定是已经认下的式子，
      // 翻成节点即可 —— 与 `footnote_ref` 不同，它不需要再查一次"有没有定义"。
      case 'math_inline':
        nodes.push(mathElement(token.content, false));
        break;

      // 引擎以 `html: false` 构造时不会产生这两个 token；留着是为了万一
      // 将来打开 HTML，行为也仍然是"可见文本"而不是"被解析"。
      case 'html_inline':
        nodes.push(element('span', { 'data-raw-html': 'true' }, [text(token.content)]));
        break;

      case 'image':
        nodes.push(renderImage(token, context));
        break;

      // 脚注引用 `[^1]` 与脚注项末尾的返回链接。两个都是行内 token，但**落点不同**，
      // 所以两处都要认：
      //
      // * `footnote_ref` 只出现在正文的行内流里
      // * `footnote_anchor` 在"末块是段落"时被追加进那个段落的行内流（这里），
      //   在"末块是列表 / 代码块 / 空定义"时成了脚注项的直接子节点（`renderBlock`）
      case 'footnote_ref':
        nodes.push(footnoteRefElement(token));
        break;

      case 'footnote_anchor':
        nodes.push(footnoteAnchorElement(token));
        break;

      default:
        // `*_close`（由上面的容器分支消费）以及将来新增的 token 类型。
        break;
    }

    index += 1;
  }

  // 第三道**渲染树工序**（前两道在 `renderDocument` 末尾）：剥掉 HTML 注释批注。
  // 放在这里而不是只放在段落那一层，是因为注释可能整个待在容器里面
  // （`**<!-- a -->加粗**` 的注释在 `strong` 的行内流里，不在段落那一层）。
  // 详见 `comment.ts` 文件头。
  return stripCommentNodes(nodes);
}

/**
 * 从区间里取出唯一的行内 token 的 children，渲染出来。
 *
 * 这里多做一步**收边**（`stripInlineComments`）：段落 / 标题 / 表格单元格
 * 这一层的边缘空白，markdown-it 在切块时已经吃过一次，剥注释可能把它暴露出来。
 */
function inlineOf(
  tokens: readonly Token[],
  context: Context,
  from: number,
  to: number,
): RenderNode[] {
  for (let index = from; index < to; index += 1) {
    const token = tokens[index];
    if (token?.type === 'inline' && token.children) {
      return stripInlineComments(
        renderInline(token.children, context, 0, token.children.length),
        token.content,
      );
    }
  }
  return [];
}

/** 渲染一个标题，并登记它的锚点。 */
function renderHeading(
  token: Token,
  tokens: readonly Token[],
  context: Context,
  from: number,
  to: number,
): RenderNode[] {
  const level = Number(token.tag.slice(1));
  const children = inlineOf(tokens, context, from, to);
  // 标题文本要去掉行内标记：`## **加粗**的标题` 的锚点里不该有星号。
  const label = flattenText(children);

  const attrs: Record<string, string> = { 'data-level': String(level) };

  // 锚点是"文档里第几个标题"的稳定映射，必须按文档顺序分配 ——
  // Slugger 在 context 里跨递归共享，正是为了这个。
  const id = context.slugger.next(label);
  context.headings.push({ id, level, text: label });

  // 关掉 id 注入时仍照常登记大纲条目 —— "文档里有哪些标题"和
  // "标题元素上要不要挂 id"是两件事。调用方自己清楚为什么不要 id。
  if (context.options.headingIds !== false) {
    attrs.id = id;
  }

  return [element(token.tag, attrs, children)];
}

/** 渲染 fence / code_block —— 围栏是 ```` ```math ```` 时改渲染成显示公式。 */
function renderCodeOrMath(token: Token): ElementNode {
  // info string 的形式是 ```js extra info，语言取第一个词。
  //
  // **必须 `unescapeAll`**：info string 是源码原文，反斜杠转义和实体都还没解开。
  // 不处理的话 ```foo\+bar 会得到 `language-foo\+bar`，```f&ouml;&ouml; 会得到
  // `language-f&amp;ouml;&amp;ouml;` —— 而且后者错得更难查：实体先被我们
  // 当成普通字符转义，再进 class，链路里没有任何一步会报错。
  // （spec #24、#34 就是这两条。）
  const raw = token.info.trim().split(/\s+/)[0] ?? '';
  const language = raw ? unescapeAll(raw) : '';

  // ```` ```math ```` 是**显示公式**，不是代码。判定放在这里而不是 `renderBlock`：
  // 语言已经在上面算好了（含 `unescapeAll`），换个地方再算一遍就是两份口径。
  // 大小写不敏感 —— info string 是自由文本，`Math` / `MATH` 显然是同一个意思。
  // 缩进代码块（`code_block`）没有 info，永远走不到这一支。
  if (token.type === 'fence' && language.toLowerCase() === MATH_FENCE_LANGUAGE) {
    return mathElement(displaySource(token.content), true);
  }

  const attrs: Record<string, string> = {};
  if (language) {
    attrs.class = `language-${language}`;
    attrs['data-language'] = language;
  }

  return element('pre', { 'data-block': 'code' }, [
    element('code', attrs, [text(codeLiteral(token.content))]),
  ]);
}

/**
 * 补齐代码块字面量的**结尾换行**。
 *
 * cmark 保证代码块的内容总是以换行结束 —— 源码没有也能补上。markdown-it 只在
 * 真的读到那一行换行时才带上它，于是**源码不以换行结尾**时内容就短了一个 `\n`：
 *
 * ```text
 * "```\naaa"        → cmark `<pre><code>aaa\n</code></pre>`
 *                     直接取 content 会得到 `<pre><code>aaa</code></pre>`
 * ```
 *
 * 这个形态在 CommonMark 语料里一个都没有（那批用例的 markdown 全都以换行结尾），
 * 所以它躲过了 CommonMark 门禁，是被 GFM 语料抓出来的（#97 / #107 / #109）。
 * 三处都是"围栏一路延伸到文件末尾、而文件末尾没有换行"。
 *
 * **空内容不补**：`"```\n```\n"` 的期望输出是 `<pre><code></code></pre>`，
 * 补了会多一个换行。
 */
function codeLiteral(content: string): string {
  return content !== '' && !content.endsWith('\n') ? `${content}\n` : content;
}

/**
 * 渲染一段块级 token。
 *
 * 返回值里的 `next` 为 `-1` 表示"下标由调用方推进"（用在需要先算闭合位置的
 * 分支里，由调用方统一处理），这样上面几个 render* 函数不必都关心游标。
 */
function renderBlock(
  tokens: readonly Token[],
  context: Context,
  index: number,
  to: number,
): Step {
  const token = tokens[index];
  if (!token) {
    return skip(index);
  }

  // ---- 叶子块 ----

  if (token.type === 'hr') {
    return { nodes: [element('hr', {}, [])], next: index + 1 };
  }

  if (token.type === 'fence' || token.type === 'code_block') {
    return { nodes: [renderCodeOrMath(token)], next: index + 1 };
  }

  if (token.type === 'math_block') {
    // `$$…$$`（`math/syntax.ts` 的块规则产出）。内容在规则里已经 trim 过、
    // 也保证非空（空的直接不认），这里只需翻成节点。
    return { nodes: [mathElement(token.content, true)], next: index + 1 };
  }

  if (token.type === 'html_block') {
    return {
      nodes: [element('div', { 'data-raw-html': 'true' }, [text(token.content)])],
      next: index + 1,
    };
  }

  if (token.type === 'footnote_anchor') {
    // 返回链接落在脚注项**直接子节点**上的那一形态（末块是列表 / 代码块 / 空定义）。
    // 它在语法上是行内元素，却站在块的位置上 —— 因为脚注项里确实只剩它一个。
    // 落在段落里的那一形态走 `renderInline`，两个 case 不是重复。
    return { nodes: [footnoteAnchorElement(token)], next: index + 1 };
  }

  if (token.type === 'inline') {
    const children = token.children;
    // 表格单元格走这条路（`th_open` / `td_open` 的直接子节点是 `inline`），
    // 所以这里同样要收边 —— 单元格内容也被 markdown-it 处理过一遍。
    return {
      nodes: stripInlineComments(
        renderInline(children ?? [], context, 0, children?.length ?? 0),
        token.content,
      ),
      next: index + 1,
    };
  }

  // ---- 容器块 ----

  const close = matchingClose(tokens, index);

  if (token.type === 'heading_open') {
    const end = close < 0 ? to : close;
    return {
      nodes: renderHeading(token, tokens, context, index + 1, end),
      next: end + 1,
    };
  }

  if (token.type === 'paragraph_open') {
    const end = close < 0 ? to : close;
    const children = inlineOf(tokens, context, index + 1, end);

    // 整段只有一条注释 ⇒ 剥完什么都不剩。**必须整段丢掉**，否则会多出一个
    // 空的 `<p></p>`，而"去掉批注的参照"那边那一段根本不存在
    // （`'<!-- a -->\n\n正文'` 的参照是 `'\n\n正文'`，markdown-it 只产一个段落）。
    //
    // 不担心误伤：markdown-it 不会为一个没有内容的段落产 `inline` token，
    // 所以"段落却拿不到任何节点"在**没有注释**的文档里不会发生。
    if (children.length === 0) {
      return { nodes: [], next: end + 1 };
    }

    // 紧凑列表里，markdown-it 会把段落的 `paragraph_open` 标成 `hidden`。
    // 此时**必须**丢掉 `<p>` 外层：留着它，紧凑列表的行间距会和松散列表一样，
    // 列表看起来就散了。
    return {
      nodes: token.hidden ? children : [element('p', {}, children)],
      next: end + 1,
    };
  }

  const tag = CONTAINERS[token.type];
  if (tag) {
    const end = close < 0 ? to : close;
    const children: RenderNode[] = [];

    let cursor = index + 1;
    while (cursor < end) {
      const step = renderBlock(tokens, context, cursor, end);
      children.push(...step.nodes);
      cursor = step.next > cursor ? step.next : cursor + 1;
    }

    // 属性来源有两处：表格单元格的对齐（`data-align`），以及脚注容器
    // （`data-footnotes` / 脚注项的 `id`）。两者不会落在同一个 token 上，
    // 合并只是省一个分支 —— `footnoteContainerAttrs` 对别的 token 一律返回 `{}`。
    const attrs: Record<string, string> = {
      ...alignment(token),
      ...footnoteContainerAttrs(token),
    };

    // 有序列表的起始序号：从 1 开始时 markdown-it 根本不写这个属性
    // （HTML 默认就是 1），从 3 开始时才必须落出来，否则 `3.` 会渲染成 `1.`。
    if (token.type === 'ordered_list_open') {
      const start = attr(token, 'start');
      if (start !== undefined && start !== '1') {
        attrs.start = start;
      }
    }

    return { nodes: [element(tag, attrs, children)], next: end + 1 };
  }

  // 认不出的 token：跳过。`*_close` 会大量落在这里（它们由上面的容器分支
  // 一次性消费掉了），所以这条路径本来就是常态，不该报警告。
  return skip(index);
}

/**
 * 每一行行首的字符偏移：`result[L]` 是第 `L` 行（0 起）第一个字符的下标。
 *
 * ## 三种行尾都要切，而且**只切一次**
 *
 * markdown-it 在 `parse()` 的第一步就把 `\r\n` 与裸 `\r` 都规范化成 `\n`
 * （core 规则 `normalize`），所以它给出的 `token.map` 里，**这三种行尾各算一个
 * 换行**。这里必须按同一套口径数，否则行号与偏移对不上：
 *
 * * `\r\n` —— 只在 `\n` 那一支切（`\r` 落在上一行**末尾**，行首不受影响）
 * * 裸 `\r` —— 必须自己切。**漏了它的症状是静默的**：`lineStarts[map[0]]`
 *   取到 `undefined` ⇒ 区间给 `null`、`tableStarts` 少一项 ⇒ 一份 CR 文档
 *   既拿不到块区间、也点不动表格，而**没有任何一处报错**
 * * `\n` —— 常规
 *
 * ⚠️ 裸 `\r` 这一支是 2026-10-26 补的（T14 第一批的探针抓出来的）：
 * 语料 `tests/roundtrip/corpus/cr-utf8.md` 上，18 个顶层块里 17 个区间是
 * `null`，唯一非 null 的那个从 0 覆盖到全文（因为 `to` 也退到了 `length`）。
 * `md-fs` 交给前端的正文已经是 `\n` 口径，所以生产链路上碰不到 —— 但
 * `renderDocument` 是公开的纯函数，导出链路与测试都可能直接把原始文本喂进来，
 * 而"看起来支持 CR、实际全 null"正是最不该留的那种坑。
 *
 * 数行号 → 偏移是**唯一**需要它的地方：markdown-it 的 `token.map` 给的是行号。
 */
function lineOffsets(text: string): number[] {
  const offsets = [0];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\n') {
      offsets.push(index + 1);
      continue;
    }
    // `\r\n` 交给上面那一支，别在这里多切一行。
    if (char === '\r' && text[index + 1] !== '\n') {
      offsets.push(index + 1);
    }
  }
  return offsets;
}

/**
 * 把 Markdown 渲染成渲染树，并抽出标题结构。
 *
 * 纯函数：同一个输入每次得到完全相同的输出（锚点编号也是确定的）。
 * 这一点是刻意保证的 —— 大纲里的链接与正文标题的 id 必须永远对得上，
 * 否则"跳到第四个标题"这类操作会因为重新解析而错位。
 */
export function renderDocumentParts(
  markdown: string,
  options: RenderOptions = {},
): RenderedParts {
  const context: Context = {
    slugger: new Slugger(),
    headings: [],
    options,
  };

  const tokens = engineFor(options.linkify !== false).parse(markdown, {});

  const nodes: RenderNode[] = [];
  /** 与 `nodes` 等长：这一步的源码区间，或 `null`。 */
  const ranges: (BlockRange | null)[] = [];
  /** 顶层表格的源码起点（见 `RenderedDocument.tableStarts`）。 */
  const tableStarts: number[] = [];
  /** 行首偏移表。**用到才建** —— 没有表格的文档不该为它多走一遍正文。 */
  let lineStarts: number[] | null = null;

  let index = 0;
  while (index < tokens.length) {
    const step = renderBlock(tokens, context, index, tokens.length);
    const token = tokens[index];

    // 区间只在这一步**恰好产出一个节点**、且 token 带 `map` 时才给。
    // 一步产出多个节点时一个 `map` 无法平分 —— 那时给 `null`，
    // 而不是把同一个区间挂到每一个节点上（那是"看起来有、其实错"）。
    let range: BlockRange | null = null;
    if (step.nodes.length === 1 && token !== undefined && token.map !== null) {
      lineStarts ??= lineOffsets(markdown);
      const from = lineStarts[token.map[0]];
      const to = lineStarts[token.map[1]] ?? markdown.length;
      if (from !== undefined && to >= from) {
        range = { from, to };
      }
    }

    if (token?.type === 'table_open' && token.map !== null) {
      const only = step.nodes.length === 1 ? step.nodes[0] : undefined;
      // 见 `tableStarts` 的判据：**确认这一步真的产出了一张表**才记。
      if (only !== undefined && isElement(only) && only.tag === 'table') {
        lineStarts ??= lineOffsets(markdown);
        const start = lineStarts[token.map[0]];
        if (start !== undefined) {
          tableStarts.push(start);
        }
      }
    }

    for (const node of step.nodes) {
      nodes.push(node);
      ranges.push(range);
    }

    index = step.next > index ? step.next : index + 1;
  }

  return { nodes, headings: context.headings, ranges, tableStarts };
}

/**
 * 把顶层渲染结果跑完两道工序，交出 `RenderedDocument`。
 *
 * ⚠️ `blockRanges` 与 `nodes` 等长的前提是**两道工序 1:1**（不改节点数）。
 * 那条不变量今天由 `block-range.test.ts` 钉着；这里再兜一层：长度一旦不等，
 * 整列退化成 `null` —— 宁可没有区间，也不要**错位**的区间。
 */
export function renderDocument(
  markdown: string,
  options: RenderOptions = {},
): RenderedDocument {
  const parts = renderDocumentParts(markdown, options);

  // 两道**渲染树工序**，都不占 markdown-it 的 token 流（理由见各自文件头）：
  //
  // 1. 提示框（`> [!NOTE]`）—— 只认**文档顶层**的引用块，所以必须拿到完整的顶层数组。
  // 2. 任务列表（`- [ ] foo`）—— 读的是"列表项第一个段落以什么开头"这个树上的位置关系。
  //
  // 第三道工序（剥 HTML 注释批注，`comment.ts`）不在这里 —— 它必须发生在
  // **每一层行内流**上（注释可能整个待在 `strong` 里面），所以挂在 `renderInline`
  // 的出口上，不挂在顶层。
  //
  // 这两道工序的判定互不干涉：提示框只看 `blockquote` 的第一个段落，任务列表只看
  // `li` 的第一个段落；一个节点不可能同时是这两者。所以顺序不影响结果 ——
  // 但**不能只靠这句话**：`callout.test.ts` 里有一条"两个标记出现在同一份文档里"
  // 的用例把这件事钉住（`> [!NOTE]` 里套一个 `- [ ] foo`）。
  //
  // 不含标记时两者都原样返回同一批节点，所以普通文档不会因为多了这两道工序而多分配。
  const withCallouts = applyCallouts(parts.nodes);
  const nodes = options.taskLists === false ? withCallouts : applyTaskLists(withCallouts);

  return {
    nodes,
    headings: parts.headings,
    tableStarts: parts.tableStarts,
    blockRanges:
      nodes.length === parts.ranges.length ? parts.ranges : nodes.map(() => null),
  };
}
