/**
 * 两份规范语料（CommonMark / GFM）共用的「渲染 → 比较用 HTML」管道。
 *
 * ## 为什么必须共用
 *
 * 两个门禁做的是同一件事：把规范给的 markdown 渲染出来，和规范给的 HTML
 * 逐字节比。差别只有"用哪套引擎 profile"和"账本里记了哪些偏离"。
 * 如果各写一份剥离逻辑，`DECORATIONS` 就会变成两份，然后各自漂移 ——
 * 一边为了让自己绿而加了一条，另一边并不知道。共用一份名单，
 * 任何放宽都同时作用在两个门禁上，改不动声色的可能性就没了。
 *
 * ## 输出的定位
 *
 * 这里产出的 HTML **只用于和规范对拍**，不是给用户看的东西。差别就是把
 * 渲染器的私有表达翻译回规范的写法（见 `DECORATION_ALIASES`）。
 * 真正的用户可见输出是渲染树本身，序列化器在 `html.ts`。
 */

import MarkdownIt, { type Token } from 'markdown-it';

import { serializeHtml } from './html.ts';
import { type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';

/**
 * 渲染器**有意**额外挂上的属性，比较之前剥掉。
 *
 * 剥的是"我们加的装饰"，不是"我们不认同规范"。每一条都能说清来路：
 * `id`/`data-level` 给大纲跳转用，`data-block` 给 M1 的块注册表定位，
 * `data-language` 给将来的高亮器，`data-external`/`rel` 标记外链归宿，
 * `loading`/`decoding` 是图片懒加载。
 *
 * ## 哪些 `data-*` **不在**这张名单里（判据同样是"来路"）
 *
 * `data-callout`（提示框）与 `data-footnotes` / `data-footnote-ref` /
 * `data-footnote-backref`（脚注）**不剥**。它们只可能出现在两份语料根本不覆盖的
 * 构造上（alert 与脚注都不在 GFM 0.29 里，含 `[^` 的用例是 0 条）。真撞上时
 * 差异也不止一个属性：提示框会把 `[!NOTE]` 那行文字从树里去掉，脚注会多出
 * 一个 `<section>` —— 剥属性盖不住结构差异，留着反而能红给你看。
 *
 * ⚠️ 这张名单有**自毁风险**：如果某个装饰在渲染器里被删掉了，剥离空转，
 * 两道门禁依然全绿 —— 名单悄悄变成一句空话。所以有一组专门的测试
 * （两份 spec 测试各一条 `装饰剥离名单没有腐坏`）盯着"到底剥掉了哪些属性"。
 */
export const DECORATIONS: ReadonlySet<string> = new Set([
  'id',
  'data-level',
  'data-block',
  'data-language',
  'data-external',
  'rel',
  'loading',
  'decoding',
]);

/**
 * 不是"剥掉"而是"翻译回规范写法"的装饰属性。
 *
 * `data-align` 顶替的是 markdown-it 塞在行内 `style="text-align:right"` 里的对齐
 * 声明（见 `render.ts` 的 `alignment()`）。直接剥掉会**丢掉信息** ——
 * 表格对齐是规范里真实存在的东西（GFM「Tables (extension)」的期望输出写的是
 * `<th align="center">`），剥掉就等于永远测不到它。所以这里换成规范的 `align`。
 *
 * 这比剥掉更严：改名之后，对齐一旦渲染错，门禁会红。
 */
export const DECORATION_ALIASES: ReadonlyMap<string, string> = new Map([['data-align', 'align']]);

/** 深拷贝并把装饰属性剥掉 / 翻译回规范写法。 */
export function stripDecorations(nodes: readonly RenderNode[]): RenderNode[] {
  return nodes.map((node) => {
    if (node.kind === 'text') {
      return node;
    }
    return {
      kind: 'element',
      tag: node.tag,
      attrs: mapAttrs(node.attrs),
      children: stripDecorations(node.children),
    };
  });
}

function mapAttrs(attrs: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [name, value] of Object.entries(attrs)) {
    const alias = DECORATION_ALIASES.get(name);
    if (alias !== undefined) {
      out[alias] = value;
      continue;
    }
    if (DECORATIONS.has(name)) {
      continue;
    }
    out[name] = value;
  }

  return out;
}

/**
 * 引擎 profile：两个开关都会改变输出，所以**由调用方逐个声明**，不留默认值。
 *
 * 不留默认值是有意的：`RenderOptions` 里这两项的默认值是"阅读视图"的口径
 * （都开），而门禁要的是"严格口径"（都关）。同一个开关两套默认值放在一起，
 * 迟早有人把"门禁绿"读成"阅读视图对"。所以 profile 里必须显式写出来。
 */
export interface SpecProfile {
  readonly linkify: boolean;
  readonly taskLists: boolean;
}

/**
 * 严格 profile：GFM 扩展全关。**两份门禁共用这一个常量。**
 *
 * 放这儿而不是各测试文件各写一份字面量，理由跟本文件开头的 `DECORATIONS` 一样：
 * 两份一样的配置迟早漂移，然后一边悄悄放宽、另一边不知道。
 * 门禁里"裸用例走严格口径"这件事必须两边是同一个口径。
 */
export const STRICT_PROFILE: SpecProfile = { linkify: false, taskLists: false };

/** 渲染成"剥掉装饰、翻译回规范写法"的 HTML。 */
export function renderForSpec(markdown: string, profile: SpecProfile): string {
  const { nodes } = renderDocument(markdown, {
    headingIds: false,
    linkify: profile.linkify,
    taskLists: profile.taskLists,
  });
  return serializeHtml(stripDecorations(nodes));
}

/**
 * 这个用例的期望 HTML 是否依赖**原始 HTML 直通**。
 *
 * 判据不是"源码里有没有尖括号"（`\<div>` 和 `4 < 5` 都有），而是**让引擎真去
 * 解析一遍**：换一个 `html: true` 的实例 parse 同一个输入，看有没有产出
 * `html_block` / `html_inline`。有 → 这个用例的期望输出建立在"原样透传 HTML"
 * 上，而 M0 明确不做这件事。
 *
 * ⚠️ 必须**递归进 `children`**：行内 token 藏在 `inline` token 的 children 里，
 * 只看顶层会漏掉 `<p>a <b>x</b></p>` 这种最常见的情形，于是本该跳过的用例
 * 混进失败清单 —— 而失败原因是"M0 不做原始 HTML"，排查方向会完全跑偏。
 */
const htmlEngine = new MarkdownIt({ html: true });

export function hasHtmlToken(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) =>
      token.type === 'html_block' ||
      token.type === 'html_inline' ||
      (token.children !== undefined && token.children !== null && hasHtmlToken(token.children)),
  );
}

export function htmlDependent(markdown: string): boolean {
  return hasHtmlToken(htmlEngine.parse(markdown, {}));
}
