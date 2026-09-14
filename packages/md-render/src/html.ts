/**
 * 渲染树 → HTML 字符串。
 *
 * ## 为什么不复用 `mount.ts`
 *
 * `mount.ts` 是**结构化地建节点**（`createElement` / `createTextNode`），转义层
 * 在那里根本不存在 —— 浏览器负责它。而拼字符串时转义是**我们**的责任，忘一处
 * 就是一个 XSS 面。两件事的失效模式不同，不该合在一起。
 *
 * ## 输出与 cmark 逐字节对齐（这是刻意的）
 *
 * 换行位置、`<br />` 的写法、`"` 在正文里也转义成 `&quot;` —— 都照着 cmark 来。
 * 理由只有一个：**CommonMark 官方 spec 的 expected HTML 就是 cmark 的输出**。
 * 对齐之后，`spec.test.ts` 可以做**精确字符串比较**，而不是先过一遍规范化器
 * 再比。规范化器是测试里最危险的东西 —— 它会把真差异一起吃"回去。
 *
 * 代价是这里有几处看起来"没必要"的写法（比如给 `<li>` 里的块级子节点插入换行）。
 * 它们不是可读性问题，是正确性的一部分，注释里逐条标了原因。
 *
 * ## 转义规则
 *
 * 正文与属性值用**同一个**函数，转义 `&` `<` `>` `"` 四个字符：
 *
 * * `&` 必须最先替换，否则会把后面刚生成的实体再转一遍
 * * `"` 在正文里其实**不是必须**转义的，但 cmark 转了 —— 而我们要精确比对
 * * `'` **不转**（CommonMark 0.31 不转，全 spec 里 `&#39;` 出现 0 次）
 */

import { type RenderNode } from './node.ts';
import { renderDocument, type RenderOptions } from './render.ts';

/**
 * 块级标签：它们之间要换行分隔。
 *
 * 这不是"HTML 规范里的块级元素"的完整列表，而是**我们渲染器会产出的**那一批。
 * `div` 在表里是因为 `html_block` 会落到它上面（虽然 M0 用 `html: false` 时
 * 走不到那条路）—— 留着的成本是一个字符串，漏掉的成本是封 HTML 时排版塌掉。
 */
const BLOCK_TAGS: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'dd', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre',
  'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

/**
 * 空元素，以及每个空元素**收尾怎么写**。
 *
 * HTML5 允许直接写 `<br>`，但 cmark 写 `<br />`，而我们跟 cmark 对齐 ——
 * 除了 `input`。这不是笔误：
 *
 * * `br` / `hr` / `img` 的期望字节来自 cmark 的原始输出（`lit("<br />")`），带空格与斜杠。
 * * `input` 的期望字节来自 **GFM 规范的任务列表**，写的是
 *   `<input disabled="" type="checkbox">` —— **不带** ` />`。
 *   上游 `tasklist.c` 的 html 渲染器其实写的是 `<input ... />`，
 *   但规范生成流程把它规范化成了现在这个形式，而我们的 GFM 门禁是与
 *   **规范产物**逐字节比的（`spec-compare.ts` 只做两处翻译，都不是这一处）。
 *
 * 所以这里逐个列出收尾写法，而不是用一个"空元素集合 + 统一 ` />`"。
 * 想合并成一条规则的话，先去看那三门门禁的期望字节 —— 它们不一致。
 */
const VOID_TAILS: ReadonlyMap<string, string> = new Map([
  ['br', ' />'],
  ['hr', ' />'],
  ['img', ' />'],
  ['input', '>'],
]);

/**
 * 开标签后**写死**一个换行、闭标签前再 `cr()` 一次的容器。
 *
 * 这一个集合是从 cmark 的 html.c 里抄出来的，不是自己定的规矩 ——
 * `<blockquote>` / `<ul>` / `<ol>` 的分支写的是 `lit("<blockquote>\n")`，
 * 而 `<li>` 的分支只写 `lit("<li>")`。差别在这里暴露：
 *
 *   `>`      → `<blockquote>\n</blockquote>\n`   （空的也要有那个换行）
 *   `- foo`  → `<li>foo</li>`                    （紧接内容，不能有换行）
 *
 * 不这么分的话，空引用块会少一个字节（spec #239/#240），
 * 而松散列表项会多一个字节（spec #300）—— 两处都是差一个换行，
 * 方向却相反，靠"统一加一个换行"是修不出来的。
 */
const NEWLINE_WRAPPED: ReadonlySet<string> = new Set(['blockquote', 'ul', 'ol']);

/** 转义 HTML 特殊字符。顺序要紧：`&` 必须先替换。 */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** 把一个元素的属性拼成 ` key="value"`（含每个属性前面的那个空格）。 */
function serializeAttrs(attrs: Readonly<Record<string, string>>): string {
  let out = '';
  // Object.entries 的枚举顺序在这里是可靠的：属性名全是非索引字符串键，
  // 因此严格按插入顺序返回。属性顺序影响输出字节，靠的就是这个保证。
  for (const [name, value] of Object.entries(attrs)) {
    out += ` ${name}="${escapeHtml(value)}"`;
  }
  return out;
}

/**
 * 序列化时的游标状态。
 *
 * `cr()` 直接照搬 cmark 的同名函数：**只在行首不是换行时补一个换行**。
 * 这一个判断就解释了 `<blockquote>\n<p>` 和 `<li>\n<p>` 两处的换行从哪来 ——
 * 它不是"容器开标签后面写死一个换行"，而是"每个块级元素在开始前要求换行"。
 * 写成写死的形式，紧凑列表（`<li>foo</li>`）就会平白多出一个换行。
 */
class Serializer {
  private out = '';

  private cr(): void {
    if (this.out.length > 0 && !this.out.endsWith('\n')) {
      this.out += '\n';
    }
  }

  write(nodes: readonly RenderNode[]): void {
    for (const node of nodes) {
      if (node.kind === 'text') {
        this.out += escapeHtml(node.text);
        continue;
      }

      const block = BLOCK_TAGS.has(node.tag);
      if (block) {
        this.cr();
      }

      this.out += `<${node.tag}${serializeAttrs(node.attrs)}`;

      const tail = VOID_TAILS.get(node.tag);
      if (tail !== undefined) {
        this.out += tail;
        // `<br />` 后面这个换行不是排版，是 cmark 的输出约定 ——
        // 它的 LINEBREAK 分支直接把 `"<br />\n"` 一次写出去。spec 里的
        // expected HTML 就是这个样子，不加换行会让所有硬换行用例都差一个字节。
        if (block || node.tag === 'br') {
          this.out += '\n';
        }
        continue;
      }

      this.out += '>';

      if (NEWLINE_WRAPPED.has(node.tag)) {
        this.out += '\n';
      }

      this.write(node.children);

      if (block) {
        if (NEWLINE_WRAPPED.has(node.tag)) {
          this.cr();
        }
        this.out += `</${node.tag}>\n`;
      } else {
        this.out += `</${node.tag}>`;
      }
    }
  }

  toString(): string {
    return this.out;
  }
}

/**
 * 把渲染树序列化成 HTML。
 *
 * 纯函数：同一个树每次得到完全相同的字符串（属性顺序也是确定的）。
 */
export function serializeHtml(nodes: readonly RenderNode[]): string {
  const serializer = new Serializer();
  serializer.write(nodes);
  return serializer.toString();
}

/**
 * Markdown 直接到 HTML 的便捷入口。
 *
 * ⚠️ 这个输出**没有净化过**。M0 的引擎以 `html: false` 构造，原始 HTML 会作为
 * 文本转义输出，所以目前没有 XSS 面；但一旦有人打开 HTML 解析，这里的产物
 * 就**不能**直接插进页面 —— 到那时净化必须在树这一层做（白名单标签/属性），
 * 而不是在这里做字符串替换。
 */
export function renderHtml(markdown: string, options: RenderOptions = {}): string {
  return serializeHtml(renderDocument(markdown, options).nodes);
}

export { BLOCK_TAGS, VOID_TAILS };
