/**
 * 自包含单文件 HTML 的用例。
 *
 * ## 判据的形状
 *
 * 这一层的全部意义是**"产物里一条外链都没有"**，所以判据不能只写"我处理过了" ——
 * 得有一个**独立**的东西去读产物。三条路：
 *
 * * **`externalRefs()` 当独立读回器**（它刻意不复用重写器的正则）。产物扫出空数组
 *   才算过。⚠️ 光有"扫出空"证明不了扫描器有牙 —— 所以配了**阳性对照**：
 *   把一段**没处理过**的 HTML 喂给它，必须报出东西来。没有这一条，一个恒返回
 *   `[]` 的扫描器能让整套用例全绿。
 * * **拿上游的真实形状当输入**。KaTeX 的 `katex.min.css` 实测是 20 个 `@font-face`、
 *   60 个 `url()`、`src: url(a.woff2) format("woff2"),url(a.woff) format("woff"),…`
 *   这个形状。夹具按**逐字同形**造（自己的字体名，不搬上游内容 —— 许可上干净），
 *   断言"60 个 `url()` 处理完只剩 20 个，且一个 `format("woff")` 都不许残留"。
 * * **反向断言**。三处最容易写成"看起来对"的地方：① 用户自己写的链接**必须还在**
 *   （只断言"没有 http"会让"把用户链接也吃掉"这种做法全绿）；② `url(#frag)` 这类
 *   **文档内**引用不许被当外链；③ `data:` 已经内联过的不许再动（解析器**不该被调用**）。
 *
 * ## 本批实测踩到的两个形状（都写成了会红的用例）
 *
 * 1. **删 `url()` 必须连 `format(…)` 一起删** —— 只删函数会留下
 *    `src: url(a) format("woff2"), format("woff")` 这种**非法 CSS**，浏览器整条
 *    `src` 丢弃 ⇒ 没有字体 ⇒ 公式静默乱码。
 * 2. **`@import` 的目标名里不许带分号** —— 正则的回退分支会把 `other.css;`
 *    当成文件名，报告里的名字对不上任何一个真实文件。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  base64,
  buildHtmlDocument,
  dataUri,
  externalRefs,
  inlineBody,
  inlineCss,
  MISSING_ATTR,
  MISSING_PLACEHOLDER,
  utf8Bytes,
  type AssetResolver,
  type ResolvedAsset,
} from './html.ts';

// ────────────────────────────────────────────────────────────────────────────
// 夹具
// ────────────────────────────────────────────────────────────────────────────

/** 造一段可预测的字节。 */
function bytes(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = (i * 31 + seed) % 256;
  }
  return out;
}

/**
 * 一个**只认 woff2** 的解析器 —— "只带 woff2"那个口径就落在这里。
 *
 * 顺带记下每次调用，用来断言"已经内联过的没被再问一遍"。
 */
function woff2Only(): { resolve: AssetResolver; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    resolve: (src: string): ResolvedAsset | null => {
      asked.push(src);
      if (src.endsWith('.woff2')) {
        return dataUri('font/woff2', bytes(64));
      }
      if (src === 'pic.png') {
        return dataUri('image/png', bytes(128, 7));
      }
      return null;
    },
  };
}

/** 假名字体名（**不搬上游的名字**，只是形状一致）。 */
const FONT_NAMES: readonly string[] = [
  'MB_AMS', 'MB_Caligraphic', 'MB_Fraktur', 'MB_Main', 'MB_Math', 'MB_SansSerif',
  'MB_Script', 'MB_Size1', 'MB_Size2', 'MB_Size3', 'MB_Size4', 'MB_Typewriter',
  'MB_Alpha', 'MB_Beta', 'MB_Gamma', 'MB_Delta', 'MB_Epsilon', 'MB_Zeta',
  'MB_Eta', 'MB_Theta',
];

/**
 * 与 KaTeX 的 `katex.min.css` **逐字同形**的一段 CSS。
 *
 * 实测的真身是（20 个 `@font-face` / 60 个 `url()` / 24788 字节）：
 * ```css
 * @font-face{font-display:block;font-family:KaTeX_AMS;font-style:normal;font-weight:400;
 *   src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),
 *       url(fonts/KaTeX_AMS-Regular.woff) format("woff"),
 *       url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}
 * ```
 * 这里用**自己的字体名**复现同一个形状：三个 `url()`、三个 `format()`、
 * 逗号紧贴、无空格 —— 要处理的难点一个不少，但不搬上游内容（许可上干净）。
 */
function fontFaceCss(): string {
  return FONT_NAMES.map(
    (name) =>
      `@font-face{font-display:block;font-family:${name};font-style:normal;font-weight:400;` +
      `src:url(fonts/${name}-Regular.woff2) format("woff2"),` +
      `url(fonts/${name}-Regular.woff) format("woff"),` +
      `url(fonts/${name}-Regular.ttf) format("truetype")}`,
  ).join('\n');
}

/** 数一段文本里的 `url(` 个数。 */
function countUrls(css: string): number {
  return [...css.matchAll(/url\(/gi)].length;
}

/** 删项之后可能留下的残留。 */
const DANGLING = [', ,', '(,', ',)', ': ;', ', ;', ':;}', ';}'];

/**
 * 断言一段 CSS 里没有删项残留。
 *
 * ⚠️ 最后那条正则（`,\s*[;}]`）是**突变验证补上的**。原来只查 `, ,` / `(,` 这些，
 * 查不到**列表末尾的孤儿逗号**（`src: url(a),}`）—— 而它和空值一样是非法 CSS，
 * 浏览器会把整条声明丢掉、不报错。实测：把"删前面那个逗号"改成空操作，
 * 全套 44 条用例**一条都没红**，就是因为这条断言没写。
 */
function assertNoDangling(css: string, label: string): void {
  for (const bad of DANGLING) {
    assert.equal(css.includes(bad), false, `${label}：产物里有删项残留 ${JSON.stringify(bad)}`);
  }
  // 连续两个逗号（允许中间有空白）
  assert.equal(/,\s*,/.test(css), false, `${label}：产物里有连续逗号`);
  // 孤儿逗号：紧贴在 `;` 或 `}` 前面
  assert.equal(/,\s*[;}]/.test(css), false, `${label}：产物里有孤儿逗号`);
}

// ────────────────────────────────────────────────────────────────────────────
// base64 与 data URI
// ────────────────────────────────────────────────────────────────────────────

test('手写 base64 与 `Buffer` 逐字节一致（长度 0–12 全覆盖，含三种 padding）', () => {
  // ⚠️ 这是**独立参照**：手写编码器最大的风险就是它自己悄悄错了，
  // 而"自己编了再自己解"是发现不了的。
  for (let length = 0; length <= 12; length += 1) {
    const input = bytes(length, length);
    assert.equal(
      base64(input),
      Buffer.from(input).toString('base64'),
      `长度 ${length} 的 base64 对不上`,
    );
  }
});

test('base64 覆盖三种 padding（0 / 1 / 2 个 `=`）', () => {
  assert.equal(base64(bytes(3)).endsWith('='), false, '3 字节不该有 padding');
  assert.equal(base64(bytes(4)).endsWith('=='), true, '4 字节该有 2 个 padding');
  assert.equal(base64(bytes(5)).endsWith('='), true, '5 字节该有 1 个 padding');
  assert.equal(base64(bytes(5)).endsWith('=='), false, '5 字节不该有 2 个 padding');
});

test('`dataUri` 的形状与 `bytes` 都是解析器自己给的', () => {
  const asset = dataUri('font/woff2', bytes(64));
  assert.equal(asset.uri.startsWith('data:font/woff2;base64,'), true);
  assert.equal(asset.bytes, 64, 'bytes 必须原样带出来 —— 反推 base64 长度会在边界上算错');
});

test('`utf8Bytes` 数的是字节不是码元（中文一个字 3 字节）', () => {
  assert.equal(utf8Bytes('abc'), 3);
  assert.equal(utf8Bytes('中文'), 6);
  assert.equal('中文'.length, 2, '码元数是 2 —— 与字节数不同，这正是要区分的');
});

// ────────────────────────────────────────────────────────────────────────────
// CSS 的 url()
// ────────────────────────────────────────────────────────────────────────────

test('四种 `url()` 写法都认（裸 / 双引号 / 单引号 / 括号内有空白）', () => {
  const { resolve } = woff2Only();
  for (const form of [
    'url(fonts/MB_Main-Regular.woff2)',
    'url("fonts/MB_Main-Regular.woff2")',
    "url('fonts/MB_Main-Regular.woff2')",
    'url(  fonts/MB_Main-Regular.woff2  )',
  ]) {
    const out = inlineCss(`@font-face{src:${form}}`, resolve);
    assert.equal(out.inlined.length, 1, `${form} 没被内联`);
    assert.equal(out.css.includes('data:font/woff2;base64,'), true, `${form} 没换掉`);
    assert.equal(out.missing.length, 0, `${form} 不该有 missing`);
  }
});

test('⚠️ 裸写法不许把后面的 `format(…)` 吞进 URL 里', () => {
  // 未加引号那一支如果写成 `[^)]*`，`url(a) format("woff")` 会把 format 一起吃掉。
  const out = inlineCss(
    '@font-face{src:url(fonts/MB_Main-Regular.woff2) format("woff2")}',
    woff2Only().resolve,
  );
  assert.equal(out.css.includes('format("woff2")'), true, 'format("woff2") 必须还在');
  assert.equal(out.missing.some((m) => m.src.includes('format')), false, 'URL 里混进了 format');
});

test('`url(#frag)` 是文档内引用，**不是外链**，解析器不该被叫', () => {
  const { resolve, asked } = woff2Only();
  const out = inlineCss('.g{fill:url(#gradient)}.h{clip-path:url(#clip)}', resolve);
  assert.equal(out.css.includes('url(#gradient)'), true, '片段引用被改掉了');
  assert.equal(asked.length, 0, `片段引用不该去问解析器，实际问了 ${asked.length} 次`);
  assert.equal(out.missing.length, 0);
});

test('`url(data:…)` 与 `url(about:blank)` 原样放过，也不问解析器', () => {
  const { resolve, asked } = woff2Only();
  const inline = 'data:image/gif;base64,R0lGODlh';
  const out = inlineCss(`.a{background:url(${inline})}.b{background:url(about:blank)}`, resolve);
  assert.equal(out.css.includes(inline), true, '已经内联过的被动了');
  assert.equal(out.css.includes('url(about:blank)'), true);
  assert.equal(asked.length, 0, `这两种都不该问解析器，实际问了 ${asked.length} 次`);
});

test('拿不到 ⇒ **删掉这一项**（含相邻逗号），并记进 missing', () => {
  const out = inlineCss('.a{background:url(a.png)}', () => null);
  assert.equal(out.css.includes('url(a.png)'), false, '拿不到却没删');
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.src, 'a.png');
  assert.equal(out.missing[0]!.reason, 'not-found');
  assertNoDangling(out.css, '单项删除');
});

test('没有解析器时所有引用都进 missing，理由 `no-resolver`', () => {
  const out = inlineCss('.a{background:url(a.png)}', undefined);
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.reason, 'no-resolver');
  assert.equal(out.inlined.length, 0);
});

test('⚠️ 解析器返回**非 `data:`** 的值要判成"没拿到"（零外链是结构性的保证）', () => {
  // 这一条是"零外链"的地基：不能指望调用方老实返回 data URI。
  const out = inlineCss('.a{background:url(a.png)}', () => ({
    uri: 'https://cdn.example.com/a.png',
    bytes: 10,
  }));
  assert.equal(out.css.includes('cdn.example.com'), false, '外链被写进产物了');
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.reason, 'not-data-uri');
});

test('`@import` 整条删掉，且目标名里**不许带分号**', () => {
  const out = inlineCss('@import "other.css";\n.a{color:red}', () => null);
  assert.equal(out.css.includes('@import'), false, '`@import` 没删 —— 那是零外链的一个洞');
  assert.equal(out.css.includes('color:red'), true, '不该动别的规则');
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.reason, 'import');
  assert.equal(out.missing[0]!.src, 'other.css', '目标名带上了结尾的分号');
});

test('`@import url(…)` 两种写法都认', () => {
  for (const rule of ['@import url(a.css);', "@import url('a.css') screen;"]) {
    const out = inlineCss(rule, () => null);
    assert.equal(out.css.includes('@import'), false, `${rule} 没删`);
    assert.equal(out.missing[0]!.src, 'a.css', `${rule} 的目标名不对：${out.missing[0]!.src}`);
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 多格式 src 列表：本批最容易漏的一处
// ────────────────────────────────────────────────────────────────────────────

test('⚠️ KaTeX 那个形状：60 个 `url()` 处理完只剩 20 个（只留 woff2）', () => {
  const css = fontFaceCss();
  assert.equal(countUrls(css), 60, '夹具本身该有 60 个 url()');

  const out = inlineCss(css, woff2Only().resolve);

  assert.equal(countUrls(out.css), 20, '该只剩 20 个 woff2');
  assert.equal(out.inlined.length, 20);
  assert.equal(out.missing.length, 40, '丢掉的 woff/ttf 要如实记账（每族 2 条）');
  assertNoDangling(out.css, '多格式裁剪');
});

test('⚠️ 删 `url()` 必须**连 `format(…)` 一起删**（只删函数 = 非法 CSS = 公式静默乱码）', () => {
  const out = inlineCss(fontFaceCss(), woff2Only().resolve);

  // 留下的那一项配着自己的 format
  assert.equal(out.css.includes('format("woff2")'), true, 'woff2 的 format 被误删了');
  assert.equal(out.css.includes('format("woff")'), false, '`format("woff")` 成了孤儿');
  assert.equal(out.css.includes('format("truetype")'), false, '`format("truetype")` 成了孤儿');

  // 更狠的一条：**任何** `format(` 前面必须紧跟着一个 `url(`
  const orphans = [...out.css.matchAll(/format\(/gi)].filter((m) => {
    const before = out.css.slice(0, m.index as number);
    return !/url\([^)]*\)\s*$/.test(before);
  });
  assert.equal(orphans.length, 0, `有 ${orphans.length} 个 format() 前面不是 url()`);
});

test('裁剪后每一条 `src:` 都还是**合法 CSS**（值不为空）', () => {
  const out = inlineCss(fontFaceCss(), woff2Only().resolve);
  for (const decl of out.css.matchAll(/src:([^;}]*)/gi)) {
    assert.notEqual((decl[1] ?? '').trim(), '', '出现了一条空 src —— 浏览器会整条丢掉');
  }
  assert.equal(out.css.includes('src:;'), false);
});

test('全都拿不到时 `src` 声明被整条清掉，不留 `src:;`', () => {
  const out = inlineCss('@font-face{font-family:X;src:url(a.woff)}', () => null);
  assert.equal(/src\s*:/.test(out.css), false, `留下了空的 src：${out.css}`);
  assert.equal(out.css.includes('font-family:X'), true, '不该动别的声明');
});

// ⚠️ 以下三条是**突变验证补的** —— 它们覆盖的都是"看起来已经有判据、其实那一支
// 一次都没走到"的地方。三条都实测过：改坏之后原来的 44 条一条都不会红。

test('⚠️ 删项要连**后面**那个逗号一起删（可用项排在被删项之后时才走到这一支）', () => {
  // 上面那个 KaTeX 形状里 **woff2 排在最前面且一定拿得到**，于是删除是从后往前、
  // 每次删的都是"当时最后一个"，走的全是"删前面那个逗号"那一支 ——
  // "删后面那个逗号"**一次都没走到**。实测把它改成空操作，全套 44 条一条都没红。
  const out = inlineCss(
    '@font-face{src:url(a.woff) format("woff"),url(b.woff2) format("woff2")}',
    woff2Only().resolve,
  );
  assert.equal(out.css.includes('format("woff2")'), true, '留下的那一项配着自己的 format');
  assert.equal(out.css.includes('format("woff")'), false, '拿不到的那一项没删干净');
  assert.equal(/src:\s*url\(data:/.test(out.css), true, `前面留下了孤儿逗号：${out.css}`);
  assertNoDangling(out.css, '删中间项');
});

test('⚠️ 裁剪后不许在 `}` 前留下孤儿逗号（`src:a,}` 会被浏览器整条丢掉）', () => {
  // 与上一条同源：KaTeX 那个形状每次删"当时最后一个"，所以留下残留的形状正好是
  // `,}` —— 而原来的 DANGLING 里没有这一条，查不到。实测把"删前面那个逗号"改成
  // 空操作，全套一条都没红。
  const out = inlineCss(fontFaceCss(), woff2Only().resolve);
  assert.equal(/,\s*[;}]/.test(out.css), false, `有孤儿逗号：${out.css.slice(0, 160)}`);
  assertNoDangling(out.css, '末尾孤儿逗号');
});

test('中间那条空声明也要清掉（`src:` 后面还有别的声明）', () => {
  // ⚠️ `EMPTY_DECLARATION`（吃分号的那条）原来**没有任何用例覆盖**：上游 KaTeX 的
  // 形状里 `src:` 恰好是每个 `@font-face` 的最后一条声明，只走 `_LAST` 那条。
  // 实测把 `EMPTY_DECLARATION` 那一半删掉，全套一条都没红。
  const out = inlineCss('@font-face{font-family:X;src:url(a.woff);font-weight:400}', () => null);
  assert.equal(/src\s*:/.test(out.css), false, `留下了空的 src：${out.css}`);
  assert.equal(out.css.includes('font-family:X'), true, '不该动前面的声明');
  assert.equal(out.css.includes('font-weight:400'), true, '不该动后面的声明');
  assertNoDangling(out.css, '中间空声明');
});

// ────────────────────────────────────────────────────────────────────────────
// 正文的资源属性
// ────────────────────────────────────────────────────────────────────────────

test('`<img src>` 被内联', () => {
  const out = inlineBody('<p><img src="pic.png" alt="图" /></p>', woff2Only().resolve);
  assert.equal(out.html.includes('data:image/png;base64,'), true);
  assert.equal(out.html.includes('src="pic.png"'), false);
  assert.equal(out.inlined.length, 1);
});

test('`srcset` 的每一项都单独内联，描述符原样留着', () => {
  const resolve: AssetResolver = (src) => (src === 'a.png' || src === 'b.png' ? dataUri('image/png', bytes(16)) : null);
  const out = inlineBody('<img srcset="a.png 1x, b.png 2x" />', resolve);
  assert.equal(out.html.includes('a.png'), false, 'a.png 没换掉');
  assert.equal(out.html.includes('b.png'), false, 'b.png 没换掉');
  assert.equal(out.html.includes(' 1x'), true, '描述符 1x 丢了');
  assert.equal(out.html.includes(' 2x'), true, '描述符 2x 丢了');
  assert.equal(out.inlined.length, 2);
});

test('⚠️ `srcset` 里拿不到的那一项也降级成占位（不许保留原地址）', () => {
  // ⚠️ 突变验证补的：上面那个 srcset 用例**两个地址都拿得到**，所以"拿不到"那一支
  // 完全没被走到。实测把降级改成"保留原地址"，全套一条都没红 ——
  // 而保留原地址就等于在单文件里留了一条指向不存在位置的引用，正是本批要消灭的东西。
  const resolve: AssetResolver = (src) => (src === 'a.png' ? dataUri('image/png', bytes(16)) : null);
  const out = inlineBody('<img srcset="a.png 1x, gone.png 2x" />', resolve);
  assert.equal(out.html.includes('gone.png'), false, '拿不到的那一项还留着原地址');
  assert.equal(out.html.includes(MISSING_PLACEHOLDER), true, '没换成占位');
  assert.equal(out.html.includes(' 2x'), true, '描述符 2x 丢了');
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.src, 'gone.png');
  assert.equal(out.missing[0]!.where, 'body');
});

test('`video[poster]` / `link[href]` / `object[data]` 都算资源位置', () => {
  const resolve: AssetResolver = () => dataUri('image/png', bytes(16));
  const out = inlineBody(
    '<video poster="p.jpg"></video><link rel="stylesheet" href="s.css" /><object data="o.svg"></object>',
    resolve,
  );
  assert.equal(out.html.includes('poster="p.jpg"'), false);
  assert.equal(out.html.includes('href="s.css"'), false);
  assert.equal(out.html.includes('data="o.svg"'), false);
  assert.equal(out.inlined.length, 3);
});

test('行内 `style` 里的 `url()` 也要内联', () => {
  const out = inlineBody('<div style="background:url(pic.png)"></div>', woff2Only().resolve);
  assert.equal(out.html.includes('url(pic.png)'), false);
  assert.equal(out.html.includes('data:image/png;base64,'), true);
});

test('⚠️ 反向断言：`<a href>` 是**用户自己写的链接**，必须逐字还在', () => {
  // 只断言"产物里没有 http"会让"把用户链接也吃掉"这种做法全绿。
  const { resolve, asked } = woff2Only();
  const html = '<p><a href="https://example.com/a?b=1">外链</a><a href="./local.md">内链</a></p>';
  const out = inlineBody(html, resolve);
  assert.equal(out.html.includes('https://example.com/a?b=1'), true, '用户的外链被吃掉了');
  assert.equal(out.html.includes('./local.md'), true, '用户的相对链接被吃掉了');
  assert.equal(out.html, html, '整段应当逐字不变');
  assert.equal(asked.length, 0, '`<a href>` 不该去问解析器，实际问了 ' + asked.length + ' 次');
});

test('`<area href>` 同样放行（它也是导航链接）', () => {
  const out = inlineBody('<map><area href="https://example.com" /></map>', woff2Only().resolve);
  assert.equal(out.html.includes('https://example.com'), true);
});

test('拿不到的图片 ⇒ 占位 + 原地址留在属性里 + 记 missing', () => {
  const out = inlineBody('<img src="gone.png" alt="说明" />', () => null);
  assert.equal(out.html.includes(MISSING_PLACEHOLDER), true, '没换成占位');
  assert.equal(out.html.includes(` ${MISSING_ATTR}="gone.png"`), true, '原地址没留下 —— 信息丢了');
  assert.equal(out.html.includes('alt="说明"'), true, 'alt 不该被动');
  assert.equal(out.missing.length, 1);
  assert.equal(out.missing[0]!.where, 'body');
});

test('降级时原地址写回属性要**转义**，不会破坏属性、也不会多出实体', () => {
  // 属性值里能合法出现 `&` 与 `<`（`"` 不可能，它已经闭合了属性）。
  // 原样写回去的话 `&` 会被当成实体的开头 —— 读出来就不是原来那个地址了。
  const out = inlineBody('<img src="a&b<c.png" />', () => null);
  assert.equal(
    out.html.includes(` ${MISSING_ATTR}="a&amp;b&lt;c.png"`),
    true,
    `写回去时没转义：${out.html}`,
  );
  assert.equal(out.html.includes(`${MISSING_ATTR}="a&b<c.png"`), false, '原样写回去了');
  // 而且这个属性值里不许出现裸的 `"`（否则属性会被提前闭合）
  const captured = /data-export-missing="([^"]*)"/.exec(out.html);
  assert.notEqual(captured, null, '属性没写出来');
  assert.equal(captured![1]!.includes('"'), false);
});

test('`data:` 与 `#` 开头的属性值原样放过，不解析', () => {
  const { resolve, asked } = woff2Only();
  const html = `<img src="${MISSING_PLACEHOLDER}" /><use xlink:href="#icon" />`;
  const out = inlineBody(html, resolve);
  assert.equal(out.html, html);
  assert.equal(asked.length, 0);
});

// ────────────────────────────────────────────────────────────────────────────
// 独立读回器：externalRefs
// ────────────────────────────────────────────────────────────────────────────

test('⚠️ 阳性对照：没处理过的 HTML 必须**扫得出来**（否则恒返回空也能全绿）', () => {
  const dirty = [
    '<img src="a.png" />',
    '<img src="https://cdn.example.com/a.png" />',
    '<img src="./rel.png" />',
    '<link rel="stylesheet" href="s.css" />',
    '<video poster="p.jpg"></video>',
    '<div style="background:url(bg.png)"></div>',
    '<style>@font-face{src:url(f.woff2)}</style>',
    '<style>@import "x.css";</style>',
    '<img srcset="a.png 1x, b.png 2x" />',
  ];
  for (const html of dirty) {
    assert.notEqual(
      externalRefs(html).length,
      0,
      `这个没处理过的片段没被扫出来：${html}`,
    );
  }
});

test('⚠️ 相对路径也算外链（单文件导出之后那个位置根本不存在）', () => {
  assert.equal(externalRefs('<img src="./a.png" />').length, 1);
  assert.equal(externalRefs('<img src="a.png" />').length, 1);
  assert.equal(externalRefs('<img src="/abs/a.png" />').length, 1);
  assert.equal(externalRefs('<img src="//cdn/a.png" />').length, 1);
});

test('⚠️ 用户链接不算外链（`<a href>` / `<area href>`）', () => {
  assert.equal(externalRefs('<a href="https://example.com">x</a>').length, 0);
  assert.equal(externalRefs('<a href="./doc.md">x</a>').length, 0);
  assert.equal(externalRefs('<area href="https://example.com" />').length, 0);
  // 但同一个 href 挂在 link 上就是资源
  assert.equal(externalRefs('<link href="https://example.com" />').length, 1);
});

test('`data:` / `#` / `about:` 不算外链', () => {
  assert.equal(externalRefs(`<img src="${MISSING_PLACEHOLDER}" />`).length, 0);
  assert.equal(externalRefs('<style>.g{fill:url(#f)}</style>').length, 0);
  assert.equal(externalRefs('<style>.a{background:url(about:blank)}</style>').length, 0);
  assert.equal(externalRefs('<img src="" />').length, 0, '空值不是外链');
});

test('⚠️ 正文**文本**里的 `url(` 不许被误报（那不是资源位置）', () => {
  // 对整份文档裸扫 `url(` 就会踩这一条，而重写器没法处理它（它不该处理）。
  const html = '<p>见 <code>url(a.png)</code> 的写法</p><img alt="也写 url(b.png)" src="c.png" />';
  const refs = externalRefs(html);
  assert.equal(refs.length, 1, `只该报 c.png 一条，实际：${JSON.stringify(refs)}`);
  assert.equal(refs[0]!.value, 'c.png');
});

// ────────────────────────────────────────────────────────────────────────────
// 组装：骨架、零外链、体积
// ────────────────────────────────────────────────────────────────────────────

/** 一份"什么都有"的输入。 */
function fullInput() {
  return {
    body:
      '<h1>标题</h1><p>正文 <img src="pic.png" alt="图" />' +
      '<a href="https://example.com/x">用户链接</a>' +
      '<img src="gone.png" alt="缺图" /></p>',
    css: `${fontFaceCss()}\nbody{background:url(pic.png)}\n.g{fill:url(#g)}\n@import "x.css";`,
    meta: { title: '测试文档', lang: 'zh-CN', author: '作者' },
  };
}

test('产物里**一条外链都没有**（含 CSS 与正文两处）', () => {
  const out = buildHtmlDocument({ ...fullInput(), resolveAsset: woff2Only().resolve });
  const refs = externalRefs(out.html);
  assert.equal(refs.length, 0, `产物里还有外链：${JSON.stringify(refs, null, 2)}`);
});

test('⚠️ 反向断言：用户链接**还在**（"零外链"不等于"清掉所有 URL"）', () => {
  const out = buildHtmlDocument({ ...fullInput(), resolveAsset: woff2Only().resolve });
  assert.equal(out.html.includes('https://example.com/x'), true, '用户链接被清掉了');
});

test('降级是**申报**过的：missing 里的每一条都能在产物里找到痕迹', () => {
  const out = buildHtmlDocument({ ...fullInput(), resolveAsset: woff2Only().resolve });
  const bodyMissing = out.assets.missing.filter((m) => m.where === 'body');
  assert.equal(bodyMissing.length, 1, '只有 gone.png 是真·缺图');
  assert.equal(bodyMissing[0]!.src, 'gone.png');
  assert.equal(out.html.includes(`${MISSING_ATTR}="gone.png"`), true, '降级了却没留下痕迹');
});

test('文档骨架：DOCTYPE / charset / lang / title / viewport', () => {
  const out = buildHtmlDocument({ body: '<p>x</p>', meta: { title: '标题' }, resolveAsset: () => null });
  assert.equal(out.html.startsWith('<!DOCTYPE html>\n<html lang="zh-CN">'), true);
  assert.equal(out.html.includes('<meta charset="utf-8" />'), true);
  assert.equal(out.html.includes('<meta name="viewport"'), true);
  assert.equal(out.html.includes('<title>标题</title>'), true);
  assert.equal(out.html.endsWith('</html>\n'), true);
});

test('缺省标题与语言有兜底，且 title 里的尖括号被转义', () => {
  const bare = buildHtmlDocument({ body: '', resolveAsset: () => null });
  assert.equal(bare.html.includes('<title>MarkdownBuddy 导出</title>'), true);

  const escaped = buildHtmlDocument({ body: '', meta: { title: '</title><script>x</script>' }, resolveAsset: () => null });
  assert.equal(escaped.html.includes('</title><script>'), false, 'title 能闭合标签 = 注入面');
  assert.equal(escaped.html.includes('&lt;/title&gt;'), true);
});

test('⚠️ 属性值里的 `"` 必须被转义（否则属性能被提前闭合 ⇒ 注入面）', () => {
  // ⚠️ 突变验证补的：上面那两条转义用例只喂了 `&` 与 `<`，`"` 那一支没被走到 ——
  // 而 `<meta content="…">` 里的 `"` 一旦不转义，后面就能挂一个新属性上去。
  const out = buildHtmlDocument({
    body: '',
    meta: { title: 't', author: 'a" onload="alert(1)' },
    resolveAsset: () => null,
  });
  assert.equal(out.html.includes('onload="alert(1)"'), false, 'author 的引号把属性提前闭合了');
  assert.equal(out.html.includes('&quot;'), true, '没转义引号');
  assert.equal(/<meta name="author" content="[^"]*"/.test(out.html), true, 'author 的 meta 没写出来');
});

test('⚠️ CSS 里的 `</style` 被中和（否则能提前闭合、把后面当 HTML 解析）', () => {
  const out = buildHtmlDocument({
    body: '<p>x</p>',
    css: '.a{content:"</style><script>alert(1)</script>"}',
    resolveAsset: () => null,
  });
  assert.equal(out.html.includes('</style><script>'), false, 'CSS 逃出了 <style>');
  assert.equal(out.html.includes('<\\/style'), true);
  // 而且 `<style>` 标签本身恰好一对
  assert.equal([...out.html.matchAll(/<\/style>/gi)].length, 1);
});

test('没有 CSS 时不出空 `<style>` 标签', () => {
  const out = buildHtmlDocument({ body: '<p>x</p>', resolveAsset: () => null });
  assert.equal(out.html.includes('<style>'), false);
});

test('体积报告：total 与 utf8Bytes(html) 一致，且分项加起来对得上', () => {
  const out = buildHtmlDocument({ ...fullInput(), resolveAsset: woff2Only().resolve });
  assert.equal(out.size.totalBytes, utf8Bytes(out.html));
  assert.equal(out.size.bodyBytes > 0, true);
  assert.equal(out.size.cssBytes > 0, true);
  assert.equal(
    out.size.totalBytes > out.size.bodyBytes + out.size.cssBytes,
    true,
    '整份文档还要算上骨架与 base64 的膨胀',
  );
});

test('⚠️ 内联资源确实"膨胀"了：真实尺寸上约 4/3，且 encoded > raw', () => {
  // 用真实量级的资源（25KB）——几十字节的假资源会让固定前缀主导这个比值。
  const raw = bytes(25 * 1024);
  const resolve: AssetResolver = (src) => (src === 'big.png' ? dataUri('image/png', raw) : null);
  const out = buildHtmlDocument({ body: '<img src="big.png" />', resolveAsset: resolve });

  assert.equal(out.size.assetRawBytes, 25 * 1024);
  assert.equal(out.size.assetEncodedBytes > out.size.assetRawBytes, true);
  assert.equal(out.size.inflation > 1.3 && out.size.inflation < 1.4, true, `inflation=${out.size.inflation}`);
});

test('没有内联资源时 inflation 是 1（不是 0、也不是 NaN）', () => {
  const out = buildHtmlDocument({ body: '<p>纯文字</p>', resolveAsset: () => null });
  assert.equal(out.size.assetRawBytes, 0);
  assert.equal(out.size.inflation, 1);
});

test('`inlined` 逐条记了原始字节与写进产物的字节', () => {
  const out = buildHtmlDocument({ body: '<img src="pic.png" />', resolveAsset: woff2Only().resolve });
  assert.equal(out.assets.inlined.length, 1);
  const item = out.assets.inlined[0]!;
  assert.equal(item.src, 'pic.png');
  assert.equal(item.bytes, 128);
  // encoded 就是那条 URI 自己的长度（含 `data:` 前缀），不是 base64 载荷的长度
  assert.equal(item.encodedBytes, utf8Bytes(dataUri('image/png', bytes(128, 7)).uri));
  assert.equal(item.encodedBytes > item.bytes, true, 'base64 之后该更长');
});

test('纯函数：同一个输入两次得到逐字节相同的产物', () => {
  const input = { ...fullInput(), resolveAsset: woff2Only().resolve };
  assert.equal(buildHtmlDocument(input).html, buildHtmlDocument(input).html);
});

test('空正文也能组出一份合法的空文档', () => {
  const out = buildHtmlDocument({ body: '', resolveAsset: () => null });
  assert.equal(out.html.includes('<body>'), true);
  assert.equal(out.html.includes('</body>'), true);
  assert.equal(out.assets.inlined.length, 0);
  assert.equal(out.assets.missing.length, 0);
});
