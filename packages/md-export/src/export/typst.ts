import { copyFor } from './copy.ts';
/**
 * 渲染树 → Typst 源码。
 *
 * ## 这一层是什么、不是什么
 *
 * 是**纯函数**：进一棵渲染树（`md-render` 产出的纯数据）、出一段 Typst 源码
 * （一个字符串）外加一张"哪些地方没能转"的清单。不碰文件系统、不碰 DOM、
 * 不调二进制 —— 所以它能在裸 Node 里被测透，而整个导出管线里唯一需要
 * `spawn` 的只有最后那句 `typst compile`（T11b）。
 *
 * ## 为什么要有 `degraded` 这张清单
 *
 * 导出失败有**两种**，一种会报错，一种不会：
 *
 * * `typst compile` 报错 —— 那是响的，谁都知道出了事；
 * * 产物**看着正常、内容却少了一块** —— 那才是要命的。公式变成乱码、
 *   图片变成一个不存在的路径、原始 HTML 整段消失，都属于这一类。
 *
 * 所以每一个"转不了"的节点都走两步：**产物里留下一眼能看见的痕迹**，
 * 同时把明细塞进 `degraded` 让调用方能提示"有 3 处公式没能转换"。
 * 绝不出现"什么都不说、那一块就没了"。
 *
 * ## 产物分成两段：`preamble` 与 `body`
 *
 * `preamble` 是**模板**（纸张、版式令牌、分页保证、精档的封面/页眉/目录），
 * 由 `template.ts` 按"档位 × 版式"两个正交维度生成；`body` 是这一层从渲染树
 * 翻出来的正文。`source` 是两段拼起来的完整文档 —— 直接写进 `.typ` 就能编译。
 *
 * 拆开是因为它们的**变化原因完全不同**：改版式只动 preamble，改渲染树的映射
 * 只动 body。合在一起的话，"正文没变但整份源码变了"和"正文变了"分不清，
 * 而测试恰恰要盯的就是后者。
 *
 * ## 已知限制（不是漏做，是有意不做）
 *
 * * 调用方可按节点提供已验证的静态 SVG。缺图时完整保留代码块。
 * * **脚注**在引用处展开成 `#footnote[…]`（Typst 会把注排到页脚）。原先文末那一段
 *   定义**不再单独输出**，返回链接也丢弃 —— 它们指向的编号体系在分页排版里不存在了。
 *   没有引用过的定义会追加到文末，不让内容消失。
 * * **图片**只在能确定是"文件路径"时才写进 `#image(…)`；`data:` 与 `http(s):`
 *   这两种**没法在纯文本里表达**（前者要字节、后者要网络），一律留可见占位 + 记进
 *   `degraded`。调用方可以用 `resolveImage` 把它们换成落地后的路径。
 *   "段落里只有一张图"会走 `#figure(…, caption: […])`，图注来自 `title`
 *   （判据在 `figure.ts`，与 `md-render` 的 `imageFigure()` 逐字段对账）。
 *   注意这条判据在**渲染树里**成立而 `renderDocument` 不产 `figure`：
 *   figure 是 DOM 侧换的标签（`image/figure.ts` 头注），所以导出必须自己认一次。
 * * **原始 HTML** 不解析（渲染器本来就以 `html: false` 构造），以可见源码 + 记录处理。
 */

import {
  ALIGN_ATTR,
  BLOCK_ATTR,
  BLOCK_CHART_VALUE,
  BLOCK_MATH_VALUE,
  CALLOUT_ATTR,
  CALLOUT_LABELS,
  CODE_LANGUAGE_ATTR,
  FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR,
  MATH_ATTR,
  MATH_DISPLAY_VALUE,
  MATH_SOURCE_ATTR,
  RAW_HTML_ATTR,
  flattenText,
  isElement,
  type ElementNode,
  type RenderNode,
} from './attrs.ts';
import { escapeTypst, escapeTypstString } from './escape.ts';
import { exportFigure, type ExportFigure } from './figure.ts';
import { DEFAULT_LAYOUT, LAYOUTS, type LayoutId } from './layout.ts';
import { convertTexMath } from './math.ts';
import {
  DEFAULT_TIER,
  buildPreamble,
  type TemplateOptions,
  type TypstTier,
} from './template.ts';

/**
 * 降级的种类。调用方按它分组提示。
 *
 * ⚠️ **这是一份数组，类型是从它投影出来的** —— 顺序反过来（先写联合类型、
 * 再手抄一份数组）会造出两个来源说同一件事，而它们分叉时没有任何判据会响：
 * `tsc` 只认类型那一份，数组那份会安静地少一个成员。
 *
 * 运行时枚举是**有人用的**：结构对照矩阵要问"有没有哪个种类从来没有被
 * 任何一个结构产生过"（死条目）以及"有没有出现过清单外的种类"。
 * 没有这份数组，那个问题只能靠手抄一份清单去问 —— 而手抄的那份
 * 在新增种类时会**静默漏掉**它（本仓出现过多次的一类缺陷）。
 */
export const DEGRADED_KINDS = [
  'math',
  'html',
  'graph',
  'image',
  'footnote',
  'unreferenced-footnote',
] as const;

export type DegradedKind = (typeof DEGRADED_KINDS)[number];

/** 一处没能转换的地方。 */
export interface DegradedItem {
  readonly kind: DegradedKind;
  /** 给人看的说明 —— 要能定位到是哪一处。 */
  readonly detail: string;
}

/** 导出参数。**纯数据**：生成器只吃它，不读全局状态。 */
export interface ExportOptions {
  /** Tag PDF equations with their TeX source. Keep editable Typst concise by default. */
  readonly mathAlt?: boolean;
  /** Only figures rendered from this exact parse tree can replace a code block. */
  readonly pictures?: ReadonlyMap<RenderNode, string> | undefined;

  /**
   * 图片路径改写。
   *
   * 收到的是一棵子树里的 `src` 原值，返回**要写进 `#image("…")` 的路径**。
   * 典型用途是把相对路径改成绝对路径，或把 `data:` URI 先落地成临时文件。
   * 不提供时按"原值就是文件路径"处理（`data:` / `http(s):` 除外，见文件头）。
   */
  readonly resolveImage?: (src: string) => string | null;

  /**
   * 模板档位。默认 `'good'`（`docs/02` §4.7 说"好"是"默认推荐"）。
   *
   * 只收 `TypstTier`（好 / 精）—— `'fast'` 走浏览器打印，类型上到不了这里。
   *
   * 与 `layout` 是**两个正交维度** —— 别把它们合成一个枚举，那是 2 × 4 个名字，
   * 下一批加一档就翻倍（`docs/05-T11` 的 T11c 一节把这条写成了硬要求）。
   */
  readonly tier?: TypstTier;

  /** 文档版式。默认 `'technical'`（`docs/02` §5.3 的"技术文档（默认）"）。 */
  readonly layout?: LayoutId;

  /**
   * 模板的元信息：封面标题 / 副标题 / 作者 / 日期 / 页眉文字 / 要不要目录。
   *
   * **只对 `'fine'` 档有意义** —— `'good'` 档没有封面也没有页眉，给了也进不去。
   * 一个字段都不给时，`'fine'` 档仍然产出一份编译得过的文档（封面用兜底标题）。
   */
  readonly template?: TemplateOptions;
}

/** 一次导出的产物。 */
export interface TypstExport {
  /** 完整文档源码（`preamble` + `body`）。以换行结尾，可直接写文件。 */
  readonly source: string;
  /**
   * 模板前导：纸张 / 页边距 / 字体 / 版式令牌 / 分页保证，
   * 精档还有封面、页眉、目录、标题编号。
   */
  readonly preamble: string;
  /** 由渲染树翻出来的正文（不含模板）。 */
  readonly body: string;
  /** 没能转换的地方，按出现顺序。空数组 = 全量转换。 */
  readonly degraded: readonly DegradedItem[];
}

/** 会被当成"块"看待的标签。列表项里靠它区分"接在标记后面的正文"与"另起一块"。 */
const BLOCK_TAGS: ReadonlySet<string> = new Set([
  'p',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'table',
  'hr',
  'figure',
  'div',
  'section',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

/** 渲染过程中的共享状态。 */
interface Ctx {
  readonly copy: ReturnType<typeof copyFor>;
  readonly options: ExportOptions;
  readonly degraded: DegradedItem[];
  /** 脚注 `id` → 定义体（已经剥掉返回链接）。 */
  readonly footnotes: ReadonlyMap<string, readonly RenderNode[]>;
  /** 已经在引用处展开过的脚注 `id`，用来找"没人引用的定义"。 */
  readonly usedFootnotes: Set<string>;
}

// ────────────────────────────────────────────────────────────────────────────
// 入口
// ────────────────────────────────────────────────────────────────────────────

/** 把一棵渲染树导出成 Typst 源码。 */
export function exportTypst(
  nodes: readonly RenderNode[],
  options: ExportOptions = {},
): TypstExport {
  const ctx: Ctx = {
    copy: copyFor(options.template?.language),
    options,
    degraded: [],
    footnotes: collectFootnotes(nodes),
    usedFootnotes: new Set(),
  };

  const blocks: string[] = [];
  for (const [index, node] of nodes.entries()) {
    if (!isElement(node)) {
      // 顶层出现纯文本不是渲染器的常态（块都是元素），但**丢掉它等于丢内容**。
      const raw = escapeTypst(node.text);
      if (raw.trim() !== '') {
        blocks.push(raw);
      }
      continue;
    }
    const text = renderBlock(node, ctx, 0);
    if (text !== '') {
      // Keep a short introduction with the following code example.
      const following = nodes[index + 1];
      const lead = node.tag === 'p' && text.length <= 160 && !text.includes('\n')
        && following && isElement(following) && following.tag === 'pre';
      blocks.push(lead ? `#block(sticky: true)[${text}]` : text);
    }
  }

  appendUnreferencedFootnotes(blocks, ctx);

  const body = `${blocks.join('\n\n')}\n`;
  const preamble = buildPreamble(
    options.tier ?? DEFAULT_TIER,
    LAYOUTS[options.layout ?? DEFAULT_LAYOUT],
    options.template,
  );

  return { source: `${preamble}${body}`, preamble, body, degraded: ctx.degraded };
}

// ────────────────────────────────────────────────────────────────────────────
// 脚注：先建索引，再在引用处展开
// ────────────────────────────────────────────────────────────────────────────

/** 收集所有脚注定义：`section[data-footnotes] > ol > li[id]`。 */
function collectFootnotes(nodes: readonly RenderNode[]): Map<string, readonly RenderNode[]> {
  const map = new Map<string, readonly RenderNode[]>();

  for (const section of findElements(nodes, (el) => FOOTNOTE_SECTION_ATTR in el.attrs)) {
    for (const item of findElements(section.children, (el) => el.tag === 'li')) {
      const id = item.attrs.id;
      if (id === undefined || id === '') {
        continue;
      }
      map.set(id, stripBackrefs(item.children));
    }
  }

  return map;
}

/** 递归去掉返回链接（`a[data-footnote-backref]`）。 */
function stripBackrefs(nodes: readonly RenderNode[]): RenderNode[] {
  const out: RenderNode[] = [];
  for (const node of nodes) {
    if (isElement(node)) {
      if (FOOTNOTE_BACKREF_ATTR in node.attrs) {
        continue;
      }
      out.push({ ...node, children: stripBackrefs(node.children) });
      continue;
    }
    out.push(node);
  }
  return out;
}

/**
 * 没人引用过的脚注定义会被单独追加到文末。
 *
 * ## ⚠️ 这条分支在**今天的渲染器**下不可达（有意留着，但别被骗）
 *
 * 实测：`正文\n\n[^9]: 没人引用\n` 走一遍 `renderDocument`，产出的树**只有
 * `<p>正文</p>`** —— 定义连树都没进（有别的脚注被引用时也一样，那一节的
 * `<ol>` 里只放被引用过的那些）。所以 `ctx.footnotes` 里天然不会有"没人引用"的
 * 条目，这段追加逻辑对**真实渲染树**永远不触发。
 *
 * 它仍然留着，因为渲染树是**跨模块的契约**：手造的树（后面几批要做的编辑态预览、
 * 或者哪天上游改了脚注规则）完全可能带一个没人引用的定义进来，而那时的后果是
 * "内容凭空没了"。留着它的代价是零，删掉它换来的是"将来静默丢内容"。
 *
 * `typst.test.ts` 两侧都钉着：手造树那侧断言它**真的**把定义补了回来；
 * 真实渲染那侧断言今天的行为（定义根本没进树），标题里写明这是**上游**的限制 ——
 * 哪天那条红了，说明上游开始把未引用的定义放进树，这段逻辑就活了。
 */
function appendUnreferencedFootnotes(blocks: string[], ctx: Ctx): void {
  const orphans: string[] = [];
  for (const [id, body] of ctx.footnotes) {
    if (ctx.usedFootnotes.has(id)) {
      continue;
    }
    orphans.push(`#footnote[${renderFootnoteBody(body, ctx)}]`);
    ctx.degraded.push({
      kind: 'unreferenced-footnote',
      detail: ctx.copy.orphan(id),
    });
  }
  if (orphans.length > 0) {
    blocks.push(`${ctx.copy.orphans}\n\n${orphans.join('\n\n')}`);
  }
}

/** 脚注定义体：单个段落就直接摊平，多块就按块拼。 */
function renderFootnoteBody(body: readonly RenderNode[], ctx: Ctx): string {
  const blocks: string[] = [];
  for (const node of body) {
    if (!isElement(node)) {
      const raw = escapeTypst(node.text);
      if (raw.trim() !== '') {
        blocks.push(raw);
      }
      continue;
    }
    if (node.tag === 'p') {
      blocks.push(renderInline(node.children, ctx));
      continue;
    }
    const text = renderBlock(node, ctx, 0);
    if (text !== '') {
      blocks.push(text);
    }
  }
  return blocks.join('\n\n');
}

// ────────────────────────────────────────────────────────────────────────────
// 块
// ────────────────────────────────────────────────────────────────────────────

/** 渲染一个块级节点。返回空串表示"这个节点不产出内容"。 */
function renderBlock(node: ElementNode, ctx: Ctx, depth: number): string {
  const heading = /^h([1-6])$/.exec(node.tag);
  if (heading) {
    const level = Number(heading[1]);
    return `${'='.repeat(level)} ${renderInline(node.children, ctx)}`.trimEnd();
  }

  switch (node.tag) {
    case 'p': {
      // ⚠️ "段落里只有一张图"要先认出来：`![alt](a.png "图 1")` 的 `title` 是**作者
      //    写下的图注**，走 `renderInline` 会把它整条丢掉（不报错、产物照出）。
      const figure = exportFigure(node);
      return figure === null ? renderInline(node.children, ctx) : renderFigureNode(figure, ctx);
    }

    case 'hr':
      // ⚠️ **不能写 `---`**：Typst 的标记模式会把 `---` 变成**破折号**，
      //    编译完全正常、产物里少一条分隔线多一个 `—`。实测留证在探针的
      //    "分隔线陷阱"那一格里（`typst-facts.json` 的 `markup.bad` 之外，
      //    它是**通过**的一格 —— 证明 `---` 确实会渲染成破折号）。
      return '#line(length: 100%)';

    case 'pre': {
      const svg = ctx.options.pictures?.get(node);
      if (!svg) return renderCodeBlock(node);
      const code = node.children.find(child => isElement(child) && child.tag === 'code');
      if (!isElement(code)) return renderCodeBlock(node);
      const source = escapeTypstString(flattenText(code.children));
      const language = escapeTypstString(code.attrs[CODE_LANGUAGE_ATTR] ?? '');
      // The source lives in a string literal. Comments could accidentally end
      // inside a diagram and expose arbitrary user text as Typst instructions.
      return `#let mb-graph-source = "${source}"\n#align(center, image(bytes("${escapeTypstString(svg)}"), format: "svg", width: 100%, alt: "${language}"))`;
    }

    case 'ul':
    case 'ol':
      return renderList(node, ctx, depth);

    case 'blockquote':
      return renderQuote(node, ctx, depth);

    case 'table':
      return renderTable(node, ctx);

    case 'figure':
      return renderFigureTag(node, ctx);

    case 'div':
      return renderDiv(node, ctx, depth);

    case 'section':
      // 脚注区已经在引用处展开过，这里必须**不产出**，否则内容出现两遍。
      if (FOOTNOTE_SECTION_ATTR in node.attrs) {
        return '';
      }
      return renderChildrenAsBlocks(node.children, ctx, depth);

    default:
      // 认不出的块：把子节点摊平，**不丢内容**。渲染器的块标签是封闭集合，
      // 走到这里说明是手造的树或将来新增的标签 —— 摊平总比消失好。
      return renderChildrenAsBlocks(node.children, ctx, depth);
  }
}

/** 把一串子节点当一个块序列渲染。 */
function renderChildrenAsBlocks(
  nodes: readonly RenderNode[],
  ctx: Ctx,
  depth: number,
): string {
  const blocks: string[] = [];
  for (const child of nodes) {
    if (!isElement(child)) {
      const raw = escapeTypst(child.text);
      if (raw.trim() !== '') {
        blocks.push(raw);
      }
      continue;
    }
    const text = renderBlock(child, ctx, depth);
    if (text !== '') {
      blocks.push(text);
    }
  }
  return blocks.join('\n\n');
}

/** 代码块 → `#raw("…", lang: "…", block: true)`。 */
function renderCodeBlock(node: ElementNode): string {
  const code = node.children.find((child) => isElement(child) && child.tag === 'code');
  const language = isElement(code) ? (code.attrs[CODE_LANGUAGE_ATTR] ?? '') : '';

  let content = flattenText(isElement(code) ? code.children : node.children);
  // 渲染器（`codeLiteral`）保证代码块内容以换行结尾 —— 那是 CommonMark 的
  // "块终止符"，不是"末尾有一个空行"。直接交给 `#raw` 会多出一行，
  // 所以这里**正好去掉一个**。
  if (content.endsWith('\n')) {
    content = content.slice(0, -1);
  }

  // Insert print-only line breaks. Never turn a user-authored U+200B into
  // a newline. Typst clusters() preserves combining marks and emoji sequences.
  const literal = `"${escapeTypstString(content)}"`;
  let printed = literal;
  if (/[!-~]{64}/.test(content) && !content.includes('\u200b')) {
    printed += '.replace(regex("[!-~]{32}"), m => m.text + "\\u{200b}").replace("\\u{200b}", "\\n")';
  }
  if (/[^\s]{32,}/u.test(content) && /[^\x00-\x7F]/.test(content)) {
    printed += '.replace(regex("\\\\S{32,}"), m => m.text.clusters().chunks(24).map(c => c.join()).join("\\n"))';
  }
  // The template keeps short code together. Allow page breaks between
  // bounded groups for long listings, also counting wrapped identifiers.
  const long = content.split('\n').reduce((lines, row) => lines + 1 + Math.floor(row.length / 48), 0) > 24;
  const args = [long ? 'lines.join("\\n")' : printed];
  if (language !== '') {
    args.push(`lang: "${escapeTypstString(language)}"`);
  }
  args.push('block: true');
  return long
    ? `#for lines in ${printed}.split("\\n").chunks(16) { raw(${args.join(', ')}) }`
    : `#raw(${args.join(', ')})`;
}

/** 列表。嵌套靠缩进，有序列表的起始序号走 `#enum(start: n)`。 */
function renderList(node: ElementNode, ctx: Ctx, depth: number): string {
  const items = node.children.filter(
    (child): child is ElementNode => isElement(child) && child.tag === 'li',
  );

  const start = node.attrs.start;
  const useEnum = node.tag === 'ol' && start !== undefined && start !== '' && start !== '1';

  if (useEnum) {
    const parts = items.map((item) => `[${renderListItem(item, ctx, depth + 1)}]`);
    return `${indent(depth)}#enum(start: ${start})${parts.join('')}`;
  }

  const marker = node.tag === 'ol' ? '+' : '-';
  return items
    .map((item) => `${indent(depth)}${marker} ${renderListItem(item, ctx, depth + 1)}`)
    .join('\n');
}

/**
 * 一个列表项的内容。
 *
 * **首段要摊平**：紧凑列表里渲染器直接给行内子节点；松散列表给的是 `li > p`。
 * 两种形态都必须在标记同一行开始，否则紧凑列表会被排成松散的样子。
 * 第一个块级子节点之后的（嵌套列表、代码块…）另起行、再缩进一级。
 *
 * ⚠️ **后续段落要空行分隔**：Typst 里单换行等价于空格，`p` 接单换行会并进
 * 上一块那一行（实测：第二段排在第一段行内，编译、分页全绿）。空行 + 缩进到
 * 内容列才是项内新段落；缩进不能省 —— 省了段落逃出列表项，有序列表会断成
 * 两截重新编号。其余块（嵌套列表 / `#raw` / `#quote` / 标题 / 显示公式）
 * 自己就是块级构造，单换行即可。三格实测留证在探针的"列表段距"那几格。
 */
function renderListItem(item: ElementNode, ctx: Ctx, depth: number): string {
  const head: RenderNode[] = [];
  const rest: string[] = [];
  let absorbedFirstBlock = false;

  for (const child of item.children) {
    const isBlock = isElement(child) && BLOCK_TAGS.has(child.tag);
    if (!isBlock) {
      head.push(child);
      continue;
    }
    if (!absorbedFirstBlock && child.tag === 'p') {
      // 首段：正文接在标记后面，不另起块
      head.push(...child.children);
      absorbedFirstBlock = true;
      continue;
    }
    absorbedFirstBlock = true;
    const text = renderBlock(child, ctx, depth);
    if (text !== '') {
      const separator = child.tag === 'p' ? '\n\n' : '\n';
      rest.push(`${separator}${indent(depth)}${text}`);
    }
  }

  const headText = renderInline(head, ctx);
  if (rest.length === 0) {
    return headText;
  }
  return `${headText}${rest.join('')}`;
}

/** 引用块；带 `data-callout` 的引用走提示框形态。 */
function renderQuote(node: ElementNode, ctx: Ctx, depth: number): string {
  const callout = node.attrs[CALLOUT_ATTR];
  const body = renderChildrenAsBlocks(node.children, ctx, depth + 1);

  if (callout !== undefined && callout !== '') {
    const label = CALLOUT_LABELS[callout] ?? callout;
    // 提示框用 `#quote` 加署名位承载"这是哪种提示" —— Typst 里没有 GitHub 那种
    // 五色告示牌原生构造，颜色与图标留给 T11c 的模板层。
    return `${indent(depth)}#quote(block: true, attribution: "${escapeTypstString(label)}")[\n${body}\n${indent(depth)}]`;
  }

  return `${indent(depth)}#quote(block: true)[\n${body}\n${indent(depth)}]`;
}

/** 表格 → `#table(columns: …, align: …, table.header(…), …)`。 */
function renderTable(node: ElementNode, ctx: Ctx): string {
  const headRows = rowsOf(node, 'thead');
  const bodyRows = rowsOf(node, 'tbody');
  const loose = headRows.length === 0 && bodyRows.length === 0 ? rowsOf(node, '') : [];

  const header = headRows[0] ?? loose[0] ?? null;
  const body = headRows.length > 0 || bodyRows.length > 0
    ? bodyRows
    : loose.slice(1);

  // 列数取**所有行里最宽的那一行**。用手数的表头长度会让多出来的列
  // 凭空消失 —— 这与 `md-render` 的 `readTableNode` 是同一条口径
  // （`table/model.ts` 的 `columnCount` 注释），`typst.test.ts` 拿它对照。
  const rows = [header, ...body].filter((row): row is ElementNode => row !== null);
  const columnCount = rows.reduce((max, row) => Math.max(max, cellsOf(row).length), 0);

  if (columnCount === 0) {
    return '[]';
  }

  const aligns = alignmentOf(header, columnCount);

  if (columnCount > 6) {
    // Keep row identity when a wide table has to be read in several panels.
    // Materialize cells only once so footnotes and degradation reports are stable.
    const values = rows.map(row => cellsOf(row).map(cell => cellSource(cell, ctx)));
    const panels: string[] = [];
    for (let first = 1; first < columnCount; first += 5) {
      const columns = [0, ...Array.from({ length: Math.min(5, columnCount - first) }, (_, i) => first + i)];
      const panel = ['#table(', '  inset: 4pt,',
        `  columns: (${columns.map(() => '1fr').join(', ')}),`,
        `  align: (${columns.map(i => aligns[i]).join(', ')}),`];
      for (const [i, cells] of values.entries()) {
        const row = columns.map(column => cells[column] ?? '[]').join(', ');
        panel.push(header && i === 0 ? `  table.header(${row}),` : `  ${row},`);
      }
      panels.push([...panel, ')'].join('\n'));
    }
    return panels.join('\n\n');
  }

  const lines = [
    '#table(',
    `  columns: (${Array.from({ length: columnCount }, () => 'auto').join(', ')}),`,
    `  align: (${aligns.join(', ')}),`,
  ];

  if (header !== null) {
    lines.push(`  table.header(${cellsOf(header).map((cell) => cellSource(cell, ctx)).join(', ')}),`);
  }
  for (const row of body) {
    lines.push(`  ${cellsOf(row).map((cell) => cellSource(cell, ctx)).join(', ')},`);
  }

  lines.push(')');
  return lines.join('\n');
}

/** 每列的对齐。**只认写在单元格上的显式对齐**（`data-align`）。 */
function alignmentOf(header: ElementNode | null, columnCount: number): string[] {
  const aligns: string[] = [];
  const cells = header === null ? [] : cellsOf(header);
  for (let index = 0; index < columnCount; index += 1) {
    const cell = cells[index];
    const value = cell?.attrs[ALIGN_ATTR];
    aligns.push(value === 'left' || value === 'center' || value === 'right' ? value : 'auto');
  }
  return aligns;
}

/** 取某个节（`thead` / `tbody` / 空串表示 table 直下）里的行。 */
function rowsOf(table: ElementNode, section: string): ElementNode[] {
  const rows: ElementNode[] = [];
  for (const child of table.children) {
    if (!isElement(child)) {
      continue;
    }
    if (section === '') {
      if (child.tag === 'tr') {
        rows.push(child);
      }
      continue;
    }
    if (child.tag === section) {
      for (const row of child.children) {
        if (isElement(row) && row.tag === 'tr') {
          rows.push(row);
        }
      }
    }
  }
  return rows;
}

/** 一行里的单元格。 */
function cellsOf(row: ElementNode): ElementNode[] {
  return row.children.filter(
    (child): child is ElementNode => isElement(child) && (child.tag === 'th' || child.tag === 'td'),
  );
}

/** 一个单元格的内容块 `[…]`。`]` 已被 `escapeTypst` 转义，不会把块切坏。 */
function cellSource(cell: ElementNode, ctx: Ctx): string {
  return `[${renderInline(cell.children, ctx)}]`;
}

/**
 * 产物里那段表达式写在**什么上下文**里。
 *
 * Typst 的 `#` 只在**标记模式**起头一个代码表达式；一旦进到代码模式的实参列表里，
 * `#` 就是**非法字符**（`error: the character `#` is not valid in code`）。
 * 而进了 `[…]` 内容块又回到标记模式 —— 所以同一个 `#image(…)` 在
 * `#figure(image(…))` 里要去掉 `#`，在 `#figure(link(…)[#image(…)], …)` 里要留着。
 *
 * 这不是理论推演：三种写法都拿真二进制跑过，见探针的"图与图注"两格与
 * `shapes` 里的 `figD`（去掉内层 `#` 后编译得过、但渲染成字面量 `image("…")`）。
 */
type ExprMode = 'markup' | 'code';

/** 某个上下文里代码表达式要不要 `#` 前缀。 */
function prefixOf(mode: ExprMode): string {
  return mode === 'markup' ? '#' : '';
}

/**
 * 图片块 → `#figure(…, caption: […])`。
 *
 * 两个来源：**真实渲染树**里是 `p` 里只含一张图（`exportFigure()` 认出来），
 * 手造的树里可能是现成的 `figure` + `figcaption`。两条都走这里，
 * 免得"图注怎么排"有两份实现。
 *
 * 图被链接包着时**保留链接**：`[![alt](a.png "t")](href)` 里那个 href
 * 是内容的一部分，Typst 的 figure 完全容得下它。
 *
 * 两个 `#` 的取舍是本函数最容易写错的地方：`figure(…)` 的实参是**代码模式**
 * （所以 `image(…)` 不带 `#`），而 `link(…)[…]` 的方括号里**回到标记模式**
 * （所以里面那个 `#image(…)` 必须带 `#`）。
 */
function renderFigureNode(figure: ExportFigure, ctx: Ctx): string {
  const image = renderImage(figure.img, ctx, 'code');
  const inner =
    figure.link === null || (figure.link.attrs.href ?? '') === ''
      ? image
      : `link("${escapeTypstString(figure.link.attrs.href ?? '')}")[${renderImage(figure.img, ctx, 'markup')}]`;

  if (figure.caption === null) {
    return `#figure(${inner})`;
  }

  return ['#figure(', `  ${inner},`, `  caption: [${escapeTypst(figure.caption)}],`, ')'].join('\n');
}

/** 手造的 `figure` 标签（`figure > img` + 可选 `figcaption`）也走上面那条。 */
function renderFigureTag(node: ElementNode, ctx: Ctx): string {
  const image = node.children.find((child) => isElement(child) && child.tag === 'img');
  if (!isElement(image)) {
    return renderChildrenAsBlocks(node.children, ctx, 0);
  }

  const caption = node.children.find(
    (child) => isElement(child) && child.tag === 'figcaption',
  );

  return renderFigureNode(
    {
      img: image,
      link: null,
      caption: isElement(caption) ? flattenText(caption.children).trim() || null : null,
    },
    ctx,
  );
}

/** `div` 的特殊形态，其余当容器摊平。 */
function renderDiv(node: ElementNode, ctx: Ctx, depth: number): string {
  if (node.attrs[BLOCK_ATTR] === BLOCK_MATH_VALUE) {
    return renderMath(node, ctx, true);
  }
  if (node.attrs[BLOCK_ATTR] === BLOCK_CHART_VALUE) {
    // 图表块的固定占位（T8d 的 `div[data-block="chart"]`）。图要画出来得有
    // 引擎产出的字节，本批不做 —— 但**不能让它悄悄消失**。
    const source = flattenText(node.children);
    ctx.degraded.push({
      kind: 'graph',
      detail: ctx.copy.graphDetail + truncate(ctx, source),
    });
    return degradedBlock(ctx, ctx.copy.graph, source);
  }
  if (RAW_HTML_ATTR in node.attrs) {
    const source = flattenText(node.children);
    ctx.degraded.push({ kind: 'html', detail: ctx.copy.htmlBlockDetail + truncate(ctx, source) });
    return degradedBlock(ctx, ctx.copy.rawBlock, source);
  }
  return renderChildrenAsBlocks(node.children, ctx, depth);
}

// ────────────────────────────────────────────────────────────────────────────
// 行内
// ────────────────────────────────────────────────────────────────────────────

/** 渲染一段行内序列。 */
function renderInline(nodes: readonly RenderNode[], ctx: Ctx): string {
  let out = '';
  for (const node of nodes) {
    out += node.kind === 'text' ? escapeTypst(node.text) : renderInlineElement(node, ctx);
  }
  return out;
}

/** 渲染一个行内元素。 */
function renderInlineElement(node: ElementNode, ctx: Ctx): string {
  if (FOOTNOTE_REF_ATTR in node.attrs) {
    return renderFootnoteRef(node, ctx);
  }
  if (FOOTNOTE_BACKREF_ATTR in node.attrs) {
    // 返回链接：TeX 的编号体系在分页排版里不存在，直接丢弃（见文件头）。
    return '';
  }

  const math = node.attrs[MATH_ATTR];
  if (math !== undefined) {
    return renderMath(node, ctx, math === MATH_DISPLAY_VALUE);
  }

  if (RAW_HTML_ATTR in node.attrs) {
    const source = flattenText(node.children);
    ctx.degraded.push({ kind: 'html', detail: ctx.copy.htmlInlineDetail + truncate(ctx, source) });
    return degradedInline(ctx, ctx.copy.rawInline, source);
  }

  const inner = (): string => renderInline(node.children, ctx);

  switch (node.tag) {
    case 'strong':
      return `*${inner()}*`;
    case 'em':
      return `_${inner()}_`;
    case 'del':
      return `#strike[${inner()}]`;
    case 'code':
      return inlineCode(flattenText(node.children));
    case 'br':
      return '\\\n';
    case 'img':
      return renderImage(node, ctx, 'markup');
    case 'a': {
      const href = node.attrs.href ?? '';
      return href === '' ? inner() : `#link("${escapeTypstString(href)}")[${inner()}]`;
    }
    case 'sup':
      // 脚注引用整条走 `#footnote[…]`（Typst 自己会排成上标），不要再套一层。
      if (containsFootnoteRef(node.children)) {
        return inner();
      }
      return `#super[${inner()}]`;
    case 'sub':
      return `#sub[${inner()}]`;
    case 'input':
      return node.attrs.checked !== undefined ? '☑' : '☐';
    default:
      return inner();
  }
}

/** 子树里有没有脚注引用。 */
function containsFootnoteRef(nodes: readonly RenderNode[]): boolean {
  for (const node of nodes) {
    if (!isElement(node)) {
      continue;
    }
    if (FOOTNOTE_REF_ATTR in node.attrs || containsFootnoteRef(node.children)) {
      return true;
    }
  }
  return false;
}

/**
 * 脚注引用 → `#footnote[…]`。
 *
 * `href` 形如 `#fn-1`，定义项的 `id` 与它同名 —— 按这个把定义体搬到引用处。
 * 找不到定义时**不静默**：退回上标编号并记一条降级（内容在别处，但至少要看见）。
 */
function renderFootnoteRef(node: ElementNode, ctx: Ctx): string {
  const href = node.attrs.href ?? '';
  const id = href.startsWith('#') ? href.slice(1) : href;
  const body = ctx.footnotes.get(id);

  if (body === undefined) {
    ctx.degraded.push({
      kind: 'footnote',
      detail: ctx.copy.missingNote(href),
    });
    return `#super[${escapeTypst(flattenText(node.children))}]`;
  }

  ctx.usedFootnotes.add(id);
  return `#footnote[${renderFootnoteBody(body, ctx)}]`;
}

/** 图 → `#image("…")`，或一个可见的占位。`mode` 决定要不要 `#`（见 `ExprMode`）。 */
function renderImage(node: ElementNode, ctx: Ctx, mode: ExprMode): string {
  const src = node.attrs.src ?? '';
  const resolved = ctx.options.resolveImage === undefined ? src : ctx.options.resolveImage(src);

  if (resolved === null) {
    ctx.degraded.push({
      kind: 'image',
      detail: ctx.copy.blocked,
    });
    return degradedInline(ctx, ctx.copy.unavailable, '', mode);
  }

  if (resolved === '') {
    ctx.degraded.push({ kind: 'image', detail: ctx.copy.missingSrcDetail });
    return degradedInline(ctx, ctx.copy.missingSrc, '', mode);
  }

  // `data:` 要字节、`http(s):` 要网络 —— Typst 源码里都表达不了。
  // 写成路径的话产物里就是一张**画不出来的图**，而编译期不一定报错。
  if (resolved.startsWith('data:') || /^https?:/i.test(resolved)) {
    ctx.degraded.push({
      kind: 'image',
      detail: ctx.copy.embedDetail(truncate(ctx, resolved)),
    });
    return degradedInline(ctx, ctx.copy.embed, truncate(ctx, resolved), mode);
  }

  return `${prefixOf(mode)}image("${escapeTypstString(resolved)}")`;
}

/** 数学（行内或显示）。转换不了就**可见地**退化成源码。 */
function renderMath(node: ElementNode, ctx: Ctx, display: boolean): string {
  const source = node.attrs[MATH_SOURCE_ATTR] ?? flattenText(node.children);
  const conversion = convertTexMath(source);

  if (conversion.degraded.length === 0) {
    // 显示模式在 Typst 里靠**前后空格**表达（`$ x $`），行内是紧贴（`$x$`）。
    const equation = display ? `$ ${conversion.typst} $` : `$${conversion.typst}$`;
    if (!ctx.options.mathAlt || !source.trim()) return equation;
    // One Formula element, with no extra glyphs. Alt is accessible metadata,
    // not an instruction to replace the viewer's clipboard text.
    return `#math.equation(block: ${display}, alt: "${escapeTypstString(source)}", ${equation}.body)`;
  }

  ctx.degraded.push({
    kind: 'math',
    detail: ctx.copy.mathDetail(conversion.degraded.join(' ')) + truncate(ctx, source),
  });

  return display
    ? degradedBlock(ctx, ctx.copy.mathBlock, source)
    : degradedInline(ctx, ctx.copy.mathInline, source);
}

/**
 * 行内代码 → Typst 的 raw。
 *
 * ## 反引号数不是"内容里最长一串 + 1"那么简单
 *
 * Typst 的 raw 定界符用的是反引号，规则与 Markdown **不一样**。实测
 * （v0.15.1）内容里最长反引号串长度 `r` 与最少需要的反引号数 `N`：
 *
 * | r | 0 | 1 | 2 | 3 | 4 | 5 |
 * |---|---|---|---|---|---|---|
 * | 最小 N | 1 | **3** | 3 | 4 | 5 | 6 |
 *
 * `r=1` 那一格是真测出来的例外（`N=2` 会报 `unclosed raw text`）——
 * 按"r+1"写会在这格上翻车，而且是**报错**，不是静默。
 *
 * 两侧补一个空格：`N ≥ 2` 时 Typst 会把内容两侧各去掉一个空格，于是补的这一格
 * 既让"内容本身以空格/反引号开头结尾"能表达，又不会把空格带进产物。
 */
function inlineCode(content: string): string {
  const longest = longestBacktickRun(content);
  const needsTicks = longest > 0 || content.startsWith('`') || content.endsWith('`');
  const spaced = needsTicks || content.startsWith(' ') || content.endsWith(' ');

  const ticks = '`'.repeat(needsTicks ? (longest === 1 ? 3 : Math.max(3, longest + 1)) : 1);
  return spaced ? `${ticks} ${content} ${ticks}` : `${ticks}${content}${ticks}`;
}

/** 内容里最长的一串连续反引号有多长。 */
function longestBacktickRun(content: string): number {
  let longest = 0;
  let current = 0;
  for (const ch of content) {
    if (ch === '`') {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

// ────────────────────────────────────────────────────────────────────────────
// 降级显示
// ────────────────────────────────────────────────────────────────────────────

/**
 * 一块"看得见的降级"。
 *
 * 这是本模块最要紧的一处约定：转不了的东西必须在产物里**留痕**。
 * 灰底 + 边框 + 一句说明 + 等宽源码 —— 谁翻到这一页都知道这里少了点什么，
 * 而不是以为文档本来就这样。
 *
 * 只负责产**标记**，不负责记账 —— 记账（`ctx.degraded.push`）留在调用点上，
 * 因为只有调用点知道"为什么"（命令名是什么、src 长什么样）。
 */
function degradedBlock(ctx: Ctx, label: string, source: string): string {
  return [
    '#block(stroke: 0.4pt, inset: 6pt)[',
    `  ${escapeTypst(label)}`,
    `  #raw("${escapeTypstString(truncate(ctx, source, 2000))}")`,
    ']',
  ].join('\n');
}

/** 行内的可见降级：`#box` 不打断段落。 */
function degradedInline(ctx: Ctx, label: string, source: string, mode: ExprMode = 'markup'): string {
  const shown = source === '' ? '' : ` #raw("${escapeTypstString(truncate(ctx, source, 200))}")`;
  return `${prefixOf(mode)}box(stroke: 0.4pt, inset: 3pt)[${escapeTypst(label)}${shown}]`;
}

/** 截断一段可能很长的东西（`data:` URI 可以几十万字符）。 */
function truncate(ctx: Ctx, text: string, limit = 120): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}${ctx.copy.length(text.length)}`;
}

/** 一层缩进两个空格 —— Typst 的嵌套列表按缩进分级。 */
function indent(depth: number): string {
  return '  '.repeat(depth);
}

/** 按条件找元素（深度优先，保持文档顺序）。 */
function findElements(
  nodes: readonly RenderNode[],
  predicate: (node: ElementNode) => boolean,
): ElementNode[] {
  const found: ElementNode[] = [];
  const visit = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (!isElement(node)) {
        continue;
      }
      if (predicate(node)) {
        found.push(node);
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return found;
}
