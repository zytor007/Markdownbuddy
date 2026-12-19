import { copyFor } from './copy.ts';
/**
 * 渲染结果 → **自包含单文件 HTML**。
 *
 * ## 这一层只做"把已经有的东西缝起来"
 *
 * 正文 HTML 是**调用方传进来的字符串** —— 因为公式、代码高亮、图块 SVG 都是
 * **DOM 侧挂载出来的**（`md-render` 的 `registry.mount()` 那条路）。`md-render`
 * 的 `serializeHtml(树)` 序列化的是**未挂载的树**，那里公式只剩 LaTeX 源码、
 * 代码块没有高亮、图块只有降级态 —— 拿它当正文，`docs/05-T11` 那句"KaTeX 的 CSS
 * 与字体也要内联，否则公式变成乱码"就无从谈起（压根没有 KaTeX 产物可内联）。
 *
 * 所以本模块的契约是：**正文进来是字符串，出去还是字符串**，中间只做三件事 ——
 * 把资源引用换成 `data:` URI、把 CSS 缝进 `<style>`、把体积量出来报给你。
 * 不 spawn、不读盘、不碰 DOM（工作约定：纯数据层先做透）。
 *
 * ## 为什么资源解析是**注入**的
 *
 * 同 T11a 的 `ExportOptions.resolveImage`：这一层不该知道"图片在哪、怎么读"。
 * 调用方给一个 `(src) => ResolvedAsset | null`，我们只管调它。
 *
 * ⚠️ **返回值必须是 `data:` URI**，别的值一律判成"没拿到"并走降级 —— 这条不是
 * 洁癖：零外链是**结构性的保证**，不能建立在"调用方会老实返回 data URI"之上。
 * 一个返回 `https://…` 的解析器会让产物悄悄带上外链，而那正是本批要消灭的东西。
 *
 * ## 拿不到的资源：两个位置的处理**故意不一样**
 *
 * | 位置 | 拿不到时 | 为什么 |
 * |---|---|---|
 * | CSS 的 `url()` | **删掉这一项**（连同 `format(…)` 与相邻逗号） | 让**下一档 fallback 接着生效**。这正是"只带 woff2"的实现方式：`src: url(a.woff2) format("woff2"), url(a.woff) format("woff")` 里把后两项删掉，产物只剩 woff2 |
 * | 正文的 `<img src>` | **换成 1×1 透明占位** + 记下原地址 | 删掉整个元素会**丢内容**（图没了、`alt` 也没了）。占位保住布局与 `alt`，原地址写进 `data-export-missing` 属性 —— 信息一个字都没丢，同时产物里也没有外链 |
 *
 * 两处都会进 `assets.missing`，**降级不是静默的**。
 *
 * ⚠️ 于是"只带 woff2"这个口径会**如实**在报告里表现为"每个 `@font-face` 少了两项"
 * —— 一篇带公式的文档导出后 `missing` 里会有 40 条 `…woff` / `…ttf`。**这是对的**：
 * 产物里确实没有它们。但也意味着 `missing` **不是**"出错了"的同义词，
 * 调用方要按 `where` 与后缀自己分辨（真正要报警的是 `where: 'body'` 的那些）。
 * 把这个数字写进注释，是因为它第一眼看上去很像 bug。
 *
 * ## ⚠️ 删 `url()` 时必须**连 `format(…)` 一起删**
 *
 * KaTeX 的 `katex.min.css` 实测是（20 个 `@font-face`、60 个 `url()`、24788 字节）：
 *
 * ```css
 * @font-face{font-display:block;font-family:KaTeX_AMS;font-style:normal;font-weight:400;
 *   src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),
 *       url(fonts/KaTeX_AMS-Regular.woff) format("woff"),
 *       url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}
 * ```
 *
 * 只删 `url(…)` 会留下 `src: url(a.woff2) format("woff2"), format("woff"), format("truetype")`
 * —— 这是**非法 CSS**，浏览器会把整条 `src` 丢掉 ⇒ **没有字体 ⇒ 公式静默乱码**。
 * 所以"一项"的定义是 `url(…) [format(…)|tech(…)]?`，不是一个 `url(…)` 函数。
 *
 * ## `url()` 里三种**不是资源**的写法
 *
 * * `url(#grad)` —— 文档内的 SVG 片段引用，**不是外链**（漏了这条会把正常的渐变
 *   当成外链，判据当场误报）；
 * * `url(data:…)` —— 已经内联过了，原样留着；
 * * `url(about:blank)` —— 同样不是可抓取的资源。
 *
 * ## `@import` 单独处理
 *
 * `@import "x.css";` 不带 `url()`，扫 `url()` 是扫不到的 —— 但它**确实是一条外链**。
 * 本层没有文件系统，缝不进去 ⇒ **整条删掉并记进 `missing`**（理由 `import`）。
 * 不删就等于给"零外链"开了一个洞。
 */

/** 一个资源解析出来的东西。 */
export interface ResolvedAsset {
  /** 写进产物的 URI。**必须是 `data:`** —— 别的值会被判成"没拿到"。 */
  readonly uri: string;
  /** 原始字节数。用来算 base64 的膨胀倍数，解析器那边顺手就知道。 */
  readonly bytes: number;
}

/** 资源解析器。拿不到交回 `null`（**不要抛**，抛出去会让整篇文档导不出来）。 */
export type AssetResolver = (src: string) => ResolvedAsset | null;

/** 内联成功的一条。 */
export interface InlinedAsset {
  /** 原始引用（CSS 里 `url()` 的实参 / 正文里属性值的原样）。 */
  readonly src: string;
  readonly bytes: number;
  /** 写进产物后占的字节数（`uri` 的 UTF-8 长度）。 */
  readonly encodedBytes: number;
}

/** 降级的一条。 */
export interface MissingAsset {
  readonly src: string;
  /** 它在哪儿被引用的。 */
  readonly where: 'css' | 'body';
  /** 为什么没内联上。 */
  readonly reason: 'no-resolver' | 'not-found' | 'not-data-uri' | 'import';
}

/** 资源报告。 */
export interface AssetReport {
  readonly inlined: readonly InlinedAsset[];
  readonly missing: readonly MissingAsset[];
}

/** 体积报告。`docs/05-T11` 的 T11d 一节要求"产物体积要报出来"。 */
export interface HtmlSizeReport {
  /** 整份文档的字节数。 */
  readonly totalBytes: number;
  /** 其中 `<style>` 里那份 CSS 的字节数。 */
  readonly cssBytes: number;
  /** 其中正文的字节数。 */
  readonly bodyBytes: number;
  /** 内联进来的资源**原始**字节数之和。 */
  readonly assetRawBytes: number;
  /** 内联进来的资源**写进产物**的字节数之和（base64 之后）。 */
  readonly assetEncodedBytes: number;
  /**
   * 膨胀倍数 = `assetEncodedBytes / assetRawBytes`。没有内联资源时是 `1`。
   *
   * ⚠️ 它**含 `data:` 前缀**（`data:font/woff2;base64,` 那一截是固定开销），
   * 所以真实资源上约等于 4/3（`docs/05-T11` 说的"base64 图片会膨胀 33%"），
   * 而**很小的资源会显著高于 4/3**（3 字节的字节数配上 27 字节的 URI ⇒ 9 倍）。
   * 想让判据稳定，就别拿几十字节的假资源去断言这个数。
   */
  readonly inflation: number;
}

/** 组装的结果。 */
export interface HtmlExport {
  /** 完整的自包含文档。 */
  readonly html: string;
  readonly assets: AssetReport;
  readonly size: HtmlSizeReport;
}

/** 文档元信息。 */
export interface HtmlMeta {
  /** `<title>` 与 `<h1>` 之外的文档标题。缺省用 `'MarkdownBuddy 导出'`。 */
  readonly title?: string;
  /** `<html lang>`。缺省 `'zh-CN'`。 */
  readonly lang?: string;
  readonly author?: string;
  /** ISO 日期串，原样写进 `<meta name="date">`。 */
  readonly date?: string;
}

/** 组装选项。 */
export interface HtmlDocumentOptions {
  /** 正文 HTML（**已挂载的 DOM** 序列化而来）。 */
  readonly body: string;
  /** 样式表内容。会被原样（除 `url()` 外）缝进 `<style>`。 */
  readonly css?: string;
  readonly meta?: HtmlMeta;
  /** 资源解析器。不提供 = 所有资源都按"拿不到"处理并进 `missing`。 */
  readonly resolveAsset?: AssetResolver;
}

/**
 * 降级占位：1×1 透明 GIF。
 *
 * 选 GIF 而不是 SVG：SVG 的 data URI 要 URL 编码，源码里会变成一大团 `%3Csvg…`；
 * 这一串是 43 个字节、人人认得，也不会因为某个字符没编码而变成一个破图。
 */
export const MISSING_PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** 记下原地址的属性名。写成常量是为了让判据能指着它。 */
export const MISSING_ATTR = 'data-export-missing';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * 手写 base64。
 *
 * 不用 `Buffer`（WebView 里没有）也不用 `btoa`（要先把字节拼成一个"二进制字符串"，
 * 多一层转换就多一个错处）。手写的代价是它自己可能写错，所以 `html.test.ts` 拿
 * `Buffer.from(bytes).toString('base64')` 当**独立参照**逐组对照。
 */
export function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] as number) : -1;
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] as number) : -1;

    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 < 0 ? 0 : b1 >> 4)];
    out += b1 < 0 ? '=' : BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 < 0 ? 0 : b2 >> 6)];
    out += b2 < 0 ? '=' : BASE64_ALPHABET[b2 & 0x3f];
  }
  return out;
}

/** UTF-8 字节数。`TextEncoder` 在 Node 11+ 与所有 WebView 里都有。 */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 把一段字节打包成 `data:` URI。调用方读文件时顺手就有 `bytes`，不用这里反推。 */
export function dataUri(mime: string, bytes: Uint8Array): ResolvedAsset {
  return { uri: `data:${mime};base64,${base64(bytes)}`, bytes: bytes.length };
}

/** HTML 文本与属性值的转义。`&` 必须最先替换。 */
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * 一个 `url()` 的实参是不是"不用解析"的。
 *
 * `#` 开头的是**文档内**引用（SVG 渐变 / 滤镜），`data:` 已经内联过，
 * `about:` 是不可抓取的伪协议。三者都不是外链。
 */
function isInlineAlready(ref: string): boolean {
  return ref.startsWith('#') || ref.startsWith('data:') || ref.startsWith('about:');
}

/** 解析器交回来的东西能不能用。见文件头"返回值必须是 `data:` URI"那一段。 */
function acceptResolved(
  resolved: ResolvedAsset | null,
  src: string,
  where: 'css' | 'body',
  inlined: InlinedAsset[],
  missing: MissingAsset[],
  hasResolver: boolean,
): string | null {
  if (!hasResolver) {
    missing.push({ src, where, reason: 'no-resolver' });
    return null;
  }
  if (resolved === null) {
    missing.push({ src, where, reason: 'not-found' });
    return null;
  }
  if (!resolved.uri.startsWith('data:')) {
    // ⚠️ 这一条不是多余的：解析器返回 `https://…` 时如果照写，产物就带了外链，
    // 而"零外链"这条保证正是本批的全部意义。
    missing.push({ src, where, reason: 'not-data-uri' });
    return null;
  }
  inlined.push({
    src,
    bytes: resolved.bytes,
    encodedBytes: utf8Bytes(resolved.uri),
  });
  return resolved.uri;
}

/**
 * `url(…)` 匹配。
 *
 * 三种写法都要认：`url(a)` / `url("a")` / `url('a')`，且允许括号内外有空白。
 *
 * 未加引号那一支排除 `)` —— **这一条才是防吞的边界**：`url(a) format("woff")`
 * 必须停在第一个 `)`，不能把后面的 `format("woff")` 一起吞进来。
 *
 * ⚠️ 顺带排除 `'` `"` 是**防御性的**，不是防吞的关键 —— 这条是**实测**出来的：
 * 把这两个字符从排除集里拿掉之后，`url(x) format("y")` / 多档 src 列表 / 加引号 /
 * 括号内空白这些**良构输入上逐字相同**，只在 `url(a'b)` 这类畸形输入上才有差别
 * （而那种输入不在本层的形状里 —— 正文来自我们自己的序列化器）。
 * 写在这里是因为原来的注释把因果说反了（写成"不排除引号就会吞 `format`"），
 * 而突变验证正是靠"把这两支申报成等价"去核对它的。
 */
const URL_FN = /url\(\s*(?:'([^']*)'|"([^"]*)"|([^'")]*?))\s*\)/gi;

/** `url()` 后面紧跟的、属于**同一项**的东西。删的时候要一起删（见文件头）。 */
const URL_ENTRY_TAIL = /^\s*(?:format|tech)\([^)]*\)/i;

/**
 * 一项删掉之后可能留下的空值声明。
 *
 * ⚠️ **两条正则，不是一条**：第一条吃带分号的（`{a:1;src:;b:2}`），
 * 第二条吃**紧贴在 `}` 前面的**（`@font-face{font-family:X;src:}`）——
 * 最后一条声明**可以没有分号**，只写 `:\s*;` 会把它漏掉，产物里留下一个
 * `src:` 空值（实测踩到过）。空值的声明在浏览器里会被整条丢掉，不报错。
 */
const EMPTY_DECLARATION = /([;{])\s*[-\w]+\s*:\s*;/g;
const EMPTY_DECLARATION_LAST = /([;{])\s*[-\w]+\s*:\s*(?=})/g;

/**
 * `@import` 整条（含结尾分号）。
 *
 * ⚠️ 那个括号**必须是捕获组**：写成 `(?:…)` 的话回调里拿不到目标，
 * 只能退回去 `replace` 整条匹配，于是 `src` 里会多出一个结尾的分号
 * （实测踩到过：`other.css;`）—— 报告里的名字脏了，对不上任何一个真实文件。
 */
const IMPORT_RULE = /@import\s+(url\(\s*(?:'[^']*'|"[^"]*"|[^'")]*)\s*\)|'[^']*'|"[^"]*")[^;]*;/gi;

/**
 * 把一段 CSS 里的资源引用内联掉。
 *
 * 删一项时**连相邻逗号一起删**，规则是"优先删它后面那个逗号"——
 * `url(a), url(b), url(c)` 删 b 得到 `url(a), url(c)`，再删 c 时后面没有逗号了，
 * 就删它前面那个，得到 `url(a)`。两个方向都试过才不会有 `url(a), ,` 这种残留。
 */
export function inlineCss(css: string, resolve?: AssetResolver): { css: string; inlined: InlinedAsset[]; missing: MissingAsset[] } {
  const inlined: InlinedAsset[] = [];
  const missing: MissingAsset[] = [];
  const hasResolver = resolve !== undefined;

  // `@import` 先摘掉：它不带 `url()` 也可能存在，扫 `url()` 扫不到它。
  let out = css.replace(IMPORT_RULE, (_whole, target: string | undefined) => {
    const inner =
      target === undefined ? null : /url\(\s*(?:'([^']*)'|"([^"]*)"|([^'")]*?))\s*\)/i.exec(target);
    const src = (inner ? (inner[1] ?? inner[2] ?? inner[3] ?? '') : (target ?? ''))
      .replace(/['"]/g, '')
      .trim();
    missing.push({ src, where: 'css', reason: 'import' });
    return '';
  });

  // 从后往前替换：这样前面还没处理的 match 的 index 不会被前面的删除挪走。
  const matches = [...out.matchAll(URL_FN)];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const match = matches[i] as RegExpMatchArray;
    const start = match.index as number;
    const ref = (match[1] ?? match[2] ?? match[3] ?? '').trim();

    if (isInlineAlready(ref)) {
      continue;
    }

    const uri = acceptResolved(
      hasResolver ? (resolve as AssetResolver)(ref) : null,
      ref,
      'css',
      inlined,
      missing,
      hasResolver,
    );

    if (uri !== null) {
      out = `${out.slice(0, start)}url(${uri})${out.slice(start + match[0].length)}`;
      continue;
    }

    // 拿不到 ⇒ 删掉这一项（含 `format(…)` 与一个相邻逗号），让下一档 fallback 生效。
    let end = start + match[0].length;
    const tail = URL_ENTRY_TAIL.exec(out.slice(end));
    if (tail !== null) {
      end += tail[0].length;
    }

    let from = start;
    let to = end;
    const after = /^\s*,/.exec(out.slice(end));
    if (after !== null) {
      to = end + after[0].length;
    } else {
      const before = /,\s*$/.exec(out.slice(0, start));
      if (before !== null) {
        from = start - before[0].length;
      }
    }
    out = out.slice(0, from) + out.slice(to);
  }

  out = out.replace(EMPTY_DECLARATION, '$1').replace(EMPTY_DECLARATION_LAST, '$1');

  return { css: out, inlined, missing };
}

/**
 * 哪些属性是**资源位置**。
 *
 * `href` 要单独判：`<a href>` / `<area href>` 是**用户自己写的链接**，属于内容，
 * 必须原样放行 —— `docs/05-T11` 明确要求这条断言"要能区分这两者，别写成
 * '产物里没有 http'"。其余标签上的 `href`（`<link>` 等）才是资源。
 */
function isResourceAttr(tag: string, attr: string): boolean {
  if (attr === 'href' || attr === 'xlink:href') {
    return tag !== 'a' && tag !== 'area';
  }
  return attr === 'src' || attr === 'srcset' || attr === 'poster' || attr === 'data';
}

/** `srcset` 的一项：`url [descriptor]`。 */
function rewriteSrcset(
  value: string,
  resolve: AssetResolver | undefined,
  inlined: InlinedAsset[],
  missing: MissingAsset[],
  hasResolver: boolean,
): string {
  return value
    .split(',')
    .map((candidate) => {
      const parts = candidate.trim().split(/\s+/);
      const url = parts[0];
      if (url === undefined || url === '') {
        return candidate;
      }
      if (isInlineAlready(url)) {
        return candidate;
      }
      const uri = acceptResolved(hasResolver ? (resolve as AssetResolver)(url) : null, url, 'body', inlined, missing, hasResolver);
      parts[0] = uri ?? MISSING_PLACEHOLDER;
      return parts.join(' ');
    })
    .join(', ');
}

/**
 * 把正文里所有资源引用内联掉。
 *
 * 标签级正则，不是解析器：正文来自**我们自己渲染器**挂载后的 DOM 序列化
 * （属性一定是双引号、一定闭合），所以这一层的输入形状是可控的 ——
 * 这一点写清楚，是因为"用正则处理 HTML"在别的场合确实是个坏主意。
 * 独立的那道判据（`externalRefs`）刻意**不复用**这里的正则，见它的文件头。
 */
export function inlineBody(body: string, resolve?: AssetResolver): { html: string; inlined: InlinedAsset[]; missing: MissingAsset[] } {
  const inlined: InlinedAsset[] = [];
  const missing: MissingAsset[] = [];
  const hasResolver = resolve !== undefined;

  const html = body.replace(/<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (_whole, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    let extra = '';
    let dropped = false;

    const attrs = rawAttrs.replace(/(\s)([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*"([^"]*)"/g, (attrWhole, space: string, name: string, value: string) => {
      const attr = name.toLowerCase();

      if (attr === 'style') {
        const inner = inlineCss(value, resolve);
        inlined.push(...inner.inlined);
        missing.push(...inner.missing);
        return `${space}${name}="${inner.css}"`;
      }

      if (!isResourceAttr(tag, attr)) {
        return attrWhole;
      }

      if (attr === 'srcset') {
        return `${space}${name}="${rewriteSrcset(value, resolve, inlined, missing, hasResolver)}"`;
      }

      if (value === '' || isInlineAlready(value)) {
        return attrWhole;
      }

      const uri = acceptResolved(hasResolver ? (resolve as AssetResolver)(value) : null, value, 'body', inlined, missing, hasResolver);
      if (uri !== null) {
        return `${space}${name}="${uri}"`;
      }

      // 降级：占位 + 把原地址留在属性里（信息一个字都不丢）。
      dropped = true;
      extra += ` ${MISSING_ATTR}="${escapeHtml(value)}"`;
      return `${space}${name}="${MISSING_PLACEHOLDER}"`;
    });

    if (!dropped) {
      return `<${rawTag}${attrs}>`;
    }
    return `<${rawTag}${extra}${attrs}>`;
  });

  return { html, inlined, missing };
}

/**
 * 把正文与样式组装成一份自包含文档，并把体积量出来。
 *
 * ⚠️ **`<style>` 里的 `</style` 必须中和掉**：CSS 是外部传进来的字符串，
 * 里面出现 `</style>` 就能提前闭合标签、把后面的内容当 HTML 解析。
 * 按 CSS 的转义规则写成 `<\/style` —— 在 CSS 字符串里 `\/` 就是 `/`，
 * 语义不变，但不再能闭合标签。
 */
export function buildHtmlDocument(options: HtmlDocumentOptions): HtmlExport {
  const meta = options.meta ?? {};
  const lang = meta.lang ?? 'zh-CN';
  const title = meta.title ?? copyFor(/^en(?:-|$)/i.test(lang) ? 'en' : 'zh').htmlTitle;

  const bodyResult = inlineBody(options.body, options.resolveAsset);
  const cssResult = inlineCss(options.css ?? '', options.resolveAsset);
  const safeCss = cssResult.css.replace(/<\/style/gi, '<\\/style');

  const head: string[] = [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(lang)}">`,
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
  ];
  if (meta.author !== undefined) {
    head.push(`<meta name="author" content="${escapeHtml(meta.author)}" />`);
  }
  if (meta.date !== undefined) {
    head.push(`<meta name="date" content="${escapeHtml(meta.date)}" />`);
  }
  if (safeCss !== '') {
    head.push('<style>', safeCss, '</style>');
  }
  head.push('</head>', '<body>');

  const html = [...head, bodyResult.html, '</body>', '</html>', ''].join('\n');

  const inlined = [...cssResult.inlined, ...bodyResult.inlined];
  const missing = [...cssResult.missing, ...bodyResult.missing];
  const assetRawBytes = inlined.reduce((sum, item) => sum + item.bytes, 0);
  const assetEncodedBytes = inlined.reduce((sum, item) => sum + item.encodedBytes, 0);

  return {
    html,
    assets: { inlined, missing },
    size: {
      totalBytes: utf8Bytes(html),
      cssBytes: utf8Bytes(safeCss),
      bodyBytes: utf8Bytes(bodyResult.html),
      assetRawBytes,
      assetEncodedBytes,
      inflation: assetRawBytes === 0 ? 1 : assetEncodedBytes / assetRawBytes,
    },
  };
}

/** 产物里的一条外部引用。 */
export interface ExternalRef {
  /** `attr` 表示属性位置，`css` 表示 `url()`。 */
  readonly kind: 'attr' | 'css';
  readonly where: string;
  readonly value: string;
}

/**
 * 独立扫一遍产物里的**外部引用**。空数组 = 零外链。
 *
 * ⚠️ **这个函数刻意不复用 `inlineBody` / `inlineCss` 的正则。** 它要当"独立读回器"
 * （工作约定：不用被测代码读自己的产物），所以写得**更宽**：属性名只要在
 * `src` / `srcset` / `poster` / `data` / `href` / `xlink:href` 里就查，
 * 只把 `<a>` / `<area>` 的 `href` 摘出去（那是用户链接）。宽一点的方向是对的 ——
 * 它多报，重写器就得跟上；它少报，才会有洞。
 *
 * ## "外链"的判据：**不是 `data:` / `#` / `about:` 的，全是外链**
 *
 * 包括**相对路径**（`./a.png` / `a.png`）—— 单文件导出之后它们指向的位置根本不存在，
 * 所以它们是必须被内联掉的东西，不是"没关系"的东西。写成"只查 `http(s)://`"
 * 就会漏掉整整一类（而 `docs/05-T11` 明确点过这句：别写成"产物里没有 http"）。
 *
 * ## 扫描范围只到**资源位置**，不扫全文
 *
 * 只扫 `<style>` 块内容与标签属性。**不能**对整份文档裸扫 `url(` —— 正文文本里
 * 一句 `alt="见 url(x)"` 会被误报成外链，而重写器**没法处理它**（那不是资源位置）。
 * 判据误报的代价是它变成噪声、然后被无视。
 */
export function externalRefs(html: string): readonly ExternalRef[] {
  const found: ExternalRef[] = [];

  // ① `<style>` 块里的 `url()` 与 `@import`
  for (const block of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    for (const ref of cssExternalRefs(block[1] as string)) {
      found.push({ kind: 'css', where: 'style', value: ref });
    }
  }

  // ② 标签上的资源属性
  for (const tag of html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const name = (tag[1] as string).toLowerCase();
    const attrs = tag[2] as string;
    for (const attr of attrs.matchAll(/([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*"([^"]*)"/g)) {
      const attrName = (attr[1] as string).toLowerCase();
      const value = attr[2] as string;

      // ⚠️ `style` 必须**排在 `isResourceAttr` 前面**：`isResourceAttr` 认的是
      // "属性名本身是不是资源位置"，而 `style` 的价值在**它的值里**。
      // 顺序写反了这个分支就成了死代码 —— 实测被阳性对照抓出来过一次
      // （`<div style="background:url(bg.png)">` 一条都扫不出来）。
      if (attrName === 'style') {
        for (const ref of cssExternalRefs(value)) {
          found.push({ kind: 'css', where: `${name}[style]`, value: ref });
        }
        continue;
      }

      if (!isResourceAttr(name, attrName)) {
        continue;
      }
      if (attrName === 'srcset') {
        for (const candidate of value.split(',')) {
          const url = candidate.trim().split(/\s+/)[0] ?? '';
          if (isExternalRef(url)) {
            found.push({ kind: 'attr', where: `${name}[srcset]`, value: url });
          }
        }
        continue;
      }
      if (isExternalRef(value)) {
        found.push({ kind: 'attr', where: `${name}[${attrName}]`, value });
      }
    }
  }

  return found;
}

/** 一个值是不是"必须被内联掉"的引用。 */
function isExternalRef(value: string): boolean {
  const trimmed = value.trim();
  return trimmed !== '' && !isInlineAlready(trimmed);
}

/** 一段 CSS 文本里的外部 `url()` 实参，以及 `@import`。 */
function cssExternalRefs(css: string): string[] {
  const refs: string[] = [];
  for (const match of css.matchAll(/url\(\s*(?:'([^']*)'|"([^"]*)"|([^'")]*?))\s*\)/gi)) {
    const ref = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (isExternalRef(ref)) {
      refs.push(ref);
    }
  }
  for (const match of css.matchAll(IMPORT_RULE)) {
    refs.push(match[0].trim());
  }
  return refs;
}
