/**
 * 脚注（`[^1]` / `[^1]: …`）的测试。
 *
 * ## 分四块，各盯一件事
 *
 * 1. **实测的 12 条规则**（`footnote.ts` 文件头那份清单）—— 逐条钉住。
 * 2. **形态与完整性** —— 纯数据属性、id/href 双向配对、id 唯一、文本守恒。
 * 3. **边界与畸形输入** —— 空定义、重复定义、未定义引用、未闭合括号、CRLF。
 * 4. **接线** —— 插件真的装在了**两个**引擎上、状态不跨次泄漏、与另外两道工序共存。
 *
 * ## 期望值是哪来的
 *
 * 脚注**不在 GFM 0.29 规范里**：两份门禁语料里含 `[^` 的用例是 **0 条**，
 * 所以规范门禁对这个能力**零覆盖**。第 1 块的期望值全部来自**参考实现实测** ——
 * GitHub 官方 `POST https://api.github.com/markdown`（`mode: gfm`），
 * 每条用例的注释里挂着探针名。
 *
 * ⚠️ 它们是**实测记录，不是自动门禁**（测试不联网，期望值是当时抄下来的）。
 * 另外两个必须记住的边界：
 *
 * * **`cmark-gfm` 不是这里的参考实现** —— 它没有 footnotes 扩展
 *   （`extensions/` 下只有 autolink / strikethrough / table / tagfilter / tasklist），
 *   脚注是 GitHub 自己那一层。想复验只能打那个 REST 接口，而它**未鉴权时
 *   60 次/小时/IP** —— 一次跑完 25 个探针要留神配额。
 * * **我们跟 GitHub 的语义，不跟它的形态**（它带 `user-content-` 前缀、32 位文档哈希、
 *   一个进大纲的 `sr-only` 标题）。三处有意偏离与形态差异见 `footnote.ts` 文件头。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import MarkdownIt from 'markdown-it';

import {
  FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR,
  footnoteContainerAttrs,
  footnotePlugin,
} from './footnote.ts';
import { serializeHtml } from './html.ts';
import { type ElementNode, findAll, flattenText, isElement, type RenderNode } from './node.ts';
import { renderDocument, type RenderOptions } from './render.ts';

/** 返回链接那个箭头。带变体选择符 `\uFE0E`，否则 iOS 会把它渲染成彩色 emoji。 */
const ARROW = '\u21A9\uFE0E';

/** 源文本 → HTML（端到端断言的入口）。 */
function html(source: string, options?: RenderOptions): string {
  return serializeHtml(renderDocument(source, options).nodes);
}

/** 收集带某个属性的元素（属性名当选择器用，跟 `callout.test.ts` 同一套）。 */
function withAttr(nodes: readonly RenderNode[], name: string): ElementNode[] {
  return findAll(nodes, (node) => name in node.attrs);
}

/** 文末的脚注区。没有就是 `undefined` —— "不产"和"产了个空的"必须能区分。 */
function section(nodes: readonly RenderNode[]): ElementNode | undefined {
  if (nodes.length === 0) {
    return undefined;
  }
  const last = nodes[nodes.length - 1]!;
  return isElement(last) && FOOTNOTE_SECTION_ATTR in last.attrs ? last : undefined;
}

/** 文末脚注区的纯文本（没有脚注区时是空串）。 */
function sectionText(nodes: readonly RenderNode[]): string {
  const found = section(nodes);
  return found === undefined ? '' : flattenText([found]);
}

/**
 * 脚注区里那个 `<ol>`。
 *
 * ⚠️ 查脚注项**不能**用"带 `id` 的元素"当选择器：引用处那个 `a` 也带 `id`
 * （`fnref-1`），它在同一棵子树里，会被一起捞出来 —— 一个只会在写测试时
 * 被人发现的假绿。这里按结构走：`section > ol`。
 */
function itemList(nodes: readonly RenderNode[]): ElementNode | undefined {
  const ol = section(nodes)?.children[0];
  return ol !== undefined && isElement(ol) && ol.tag === 'ol' ? ol : undefined;
}

/** 脚注项（`<li>`），按文档顺序。 */
function items(nodes: readonly RenderNode[]): ElementNode[] {
  const ol = itemList(nodes);
  return ol === undefined ? [] : ol.children.filter(isElement);
}

/** 脚注项的 `id`，按文档顺序。 */
function itemIds(nodes: readonly RenderNode[]): string[] {
  return items(nodes).map((node) => node.attrs.id!);
}

/** 引用处（`<sup>` 里那个 `a`）的 `[id, href, 编号]`。 */
function refs(nodes: readonly RenderNode[]): [string, string, string][] {
  return withAttr(nodes, FOOTNOTE_REF_ATTR).map((node) => [
    node.attrs.id!,
    node.attrs.href!,
    flattenText(node.children),
  ]);
}

/** 返回链接的 `[href, 文本]`。 */
function anchors(nodes: readonly RenderNode[]): [string, string][] {
  return withAttr(nodes, FOOTNOTE_BACKREF_ATTR).map((node) => [
    node.attrs.href!,
    flattenText(node.children),
  ]);
}

/** 文档里所有元素的 `id`（用来查唯一性与配对）。 */
function allIds(nodes: readonly RenderNode[]): string[] {
  return findAll(nodes, (node) => node.attrs.id !== undefined).map((node) => node.attrs.id!);
}

/**
 * 锚点完整性：`href="#x"` 的每一头都得有对应的 `id="x"`，**而且反过来也要**。
 *
 * 只查一个方向会假绿：`refId` 若退化成常量，引用之间 id 撞车、`href` 却仍然
 * 指向一个真实存在的 id（只是指向错的那一个），正向检查照样通过。
 */
function assertLinksResolve(nodes: readonly RenderNode[], who: string): void {
  const ids = new Set(allIds(nodes));

  for (const [id, href] of [...refs(nodes).map((ref) => [ref[0], ref[1]] as const)]) {
    assert.ok(ids.has(id), `${who}: 引用处 id=${id} 在文档里查无此物`);
    assert.ok(ids.has(href.slice(1)), `${who}: 引用处 href=${href} 指向不存在的 id`);
  }

  for (const [href] of anchors(nodes)) {
    assert.ok(ids.has(href.slice(1)), `${who}: 返回链接 href=${href} 指向不存在的 id`);
  }

  // 反向：每个 `fn-*` / `fnref-*` 的 id 都得有东西指过来，否则是"造了没人用的锚"。
  const targets = new Set([
    ...refs(nodes).map((ref) => ref[1].slice(1)),
    ...anchors(nodes).map(([href]) => href.slice(1)),
  ]);
  for (const id of ids) {
    if (id.startsWith('fn-') || id.startsWith('fnref-')) {
      assert.ok(targets.has(id), `${who}: id=${id} 没有任何 href 指向它`);
    }
  }
}

// ── 1. 实测的 12 条规则 ─────────────────────────────────────────────────

test('规则 1：编号按**首次引用顺序**，脚注区也跟着这个顺序（探针 order-ref）', () => {
  const source = 'a[^b] b[^a]\n\n[^a]: A\n\n[^b]: B\n';
  const { nodes } = renderDocument(source);

  // 引用处是 1(b) / 2(a) —— 定义顺序是 a 在前，但编号跟的是引用顺序。
  assert.deepEqual(
    refs(nodes).map((ref) => [ref[0], ref[2]]),
    [
      ['fnref-b', '1'],
      ['fnref-a', '2'],
    ],
  );

  // 脚注区里 **B 也排在 A 前面**。
  assert.deepEqual(itemIds(nodes), ['fn-b', 'fn-a']);
});

test('规则 2：没被引用的定义整块消失，不是"留着但不编号"（探针 def-only）', () => {
  const { nodes } = renderDocument('para\n\n[^1]: hello\n');

  assert.equal(section(nodes), undefined);
  // 反向断言：定义正文一个字都不许留在树里。
  assert.equal(flattenText(nodes).includes('hello'), false);
  // 而别的段落照常在。
  assert.equal(flattenText(nodes), 'para');
});

test('规则 3：一条引用都没有 → 连脚注区都不产（探针 def-only）', () => {
  assert.equal(html('[^1]: hello\n'), '');
  assert.equal(section(renderDocument('a\n').nodes), undefined);
});

test('规则 4：同一个脚注引用多次 —— 一项、多个 id、每个引用一个返回链接（探针 reuse）', () => {
  const { nodes } = renderDocument('x[^1] y[^1] z[^1]\n\n[^1]: note\n');

  // 脚注项只有一条。
  assert.deepEqual(itemIds(nodes), ['fn-1']);

  // 引用处各自独立：第 2 个起 id 加 `-2` `-3`。
  assert.deepEqual(
    refs(nodes).map((ref) => ref[0]),
    ['fnref-1', 'fnref-1-2', 'fnref-1-3'],
  );

  // 每个引用各有一个返回链接，第 2 个起带 `<sup>n</sup>`。
  assert.deepEqual(anchors(nodes), [
    ['#fnref-1', ARROW],
    ['#fnref-1-2', `${ARROW}2`],
    ['#fnref-1-3', `${ARROW}3`],
  ]);
});

test('规则 5a：末块是段落 → 返回链接追加在段尾行内（探针 multiline）', () => {
  assert.equal(
    html('a[^1]\n\n[^1]: first\n    second\n'),
    [
      '<p>a<sup><a data-footnote-ref="" href="#fn-1" id="fnref-1">1</a></sup></p>',
      '<section data-footnotes="">',
      '<ol>',
      '<li id="fn-1">',
      `<p>first\nsecond<a data-footnote-backref="" href="#fnref-1">${ARROW}</a></p>`,
      '</li>',
      '</ol>',
      '</section>',
      '',
    ].join('\n'),
  );
});

test('规则 5b：末块是列表 → 返回链接成了脚注项的直接子节点（探针 nested-blocks）', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: intro\n\n    - one\n    - two\n');
  const item = items(nodes)[0]!;

  // 直接子节点的顺序：p(intro)、ul、a(返回链接) —— 最后一个块里塞不下，就往后排。
  assert.deepEqual(
    item.children.map((child) => (isElement(child) ? child.tag : '#text')),
    ['p', 'ul', 'a'],
  );
  assert.equal((item.children[2] as ElementNode).attrs.href, '#fnref-1');
});

test('规则 5c：末块是代码块 → 返回链接也是直接子节点（探针 code-block-in-def）', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: see:\n\n        indented code\n');
  const item = items(nodes)[0]!;

  assert.deepEqual(
    item.children.map((child) => (isElement(child) ? child.tag : '#text')),
    ['p', 'pre', 'a'],
  );
});

test('规则 5d：空定义 → 脚注项里只有返回链接（探针 empty-def）', () => {
  assert.equal(
    html('a[^1]\n\n[^1]:\n'),
    [
      '<p>a<sup><a data-footnote-ref="" href="#fn-1" id="fnref-1">1</a></sup></p>',
      '<section data-footnotes="">',
      '<ol>',
      `<li id="fn-1"><a data-footnote-backref="" href="#fnref-1">${ARROW}</a></li>`,
      '</ol>',
      '</section>',
      '',
    ].join('\n'),
  );
});

test('规则 6：定义体是真 Markdown —— 段落、列表、代码块、行内格式都照常解析', () => {
  const inline = renderDocument('a[^1]\n\n[^1]: has **bold** and `code`\n').nodes;
  assert.deepEqual(
    findAll(inline, (node) => node.tag === 'strong' || node.tag === 'code').map((node) => node.tag),
    ['strong', 'code'],
  );

  // 定义体里再来一层列表（紧凑列表：`<li>` 里没有 `<p>`）。
  const nested = renderDocument('a[^1]\n\n[^1]: intro\n\n    - one\n    - two\n').nodes;
  assert.equal(sectionText(nested).includes('intro'), true);
  // 按结构取那个 `ul` —— 直接 `findAll(tag==='li')` 会把脚注项自己也捞进来。
  const list = findAll(nested, (node) => node.tag === 'ul')[0]!;
  assert.deepEqual(
    list.children.filter(isElement).map((node) => flattenText(node.children)),
    ['one', 'two'],
  );

  // 定义体里再来一个围栏代码块（缩进 4 = 定义体自己的那一级）。
  const fenced = renderDocument('a[^1]\n\n[^1]: see:\n\n    ```\n    x\n    ```\n').nodes;
  assert.deepEqual(
    findAll(fenced, (node) => node.tag === 'pre').map((node) => flattenText(node.children)),
    ['x\n'],
  );

  // **不用空行**的列表也照样中断定义体的段落（`- one` 缩进 4 = 定义体的那一级）。
  // ⚠️ 别把这条当成"`state.parentType = 'footnote'` 在起作用"的证据 —— 那句在当前
  // markdown-it 里**观察不到效果**（`parentType` 唯一的读者要求 `silent === true`，
  // 而传 `silent === true` 的只有各规则自己的终止探测，探测前它们都会把
  // `parentType` 覆盖成自己的名字；`footnote.ts` 里那段注释记了这件事）。
  // 这条钉的是**行为**，不是那道赋值。
  const tight = renderDocument('a[^1]\n\n[^1]: intro\n    - one\n').nodes;
  assert.deepEqual(
    items(tight)[0]!.children.map((child) => (isElement(child) ? child.tag : '#text')),
    ['p', 'ul', 'a'],
  );
});

test('规则 7：标签大小写不敏感 —— `[^A]` 能引到 `[^a]: …`（探针 label-upper）', () => {
  const { nodes } = renderDocument('a[^A]\n\n[^a]: lower\n');

  assert.deepEqual(
    refs(nodes).map((ref) => [ref[0], ref[1]]),
    [['fnref-a', '#fn-a']],
  );
  assert.deepEqual(itemIds(nodes), ['fn-a']);
});

test('规则 8：标签里不能有空白 —— `[^n o]` 不是引用（探针 label-space）', () => {
  // 两侧都不认：引用侧不认（所以是普通文本），定义侧也不认（于是这一行落回
  // CommonMark 的链接引用定义语义 —— 这正是"原始 Markdown 是唯一真源"的样子，
  // 我们不替用户"修"这种写法）。
  assert.equal(html('a[^n o]\n\n[^n o]: weird\n'), '<p>a<a href="weird">^n o</a></p>\n');
});

test('规则 9：定义可以出现在任意块容器里，而容器会留下空壳（探针 def-in-bq / def-in-li）', () => {
  // 引用块里只有一条定义 → 引用块空了，但仍然在。
  const quote = renderDocument('> [^1]: alone\n\na[^1]\n');
  assert.deepEqual(
    quote.nodes[0],
    { kind: 'element', tag: 'blockquote', attrs: {}, children: [] },
  );
  assert.deepEqual(
    quote.nodes.map((node) => (isElement(node) ? node.tag : '#text')),
    ['blockquote', 'p', 'section'],
  );

  // 列表项里只有一条定义 → 空 `<li>` 也留着。
  const list = renderDocument('- [^1]: alone\n\na[^1]\n');
  assert.deepEqual(
    list.nodes[0],
    {
      kind: 'element',
      tag: 'ul',
      attrs: {},
      children: [{ kind: 'element', tag: 'li', attrs: {}, children: [] }],
    },
  );

  // 同一行/同一个容器里既有正文又有定义：正文留下，定义搬走。
  const mixed = renderDocument('> a[^1]\n> [^1]: in-bq\n');
  assert.deepEqual(
    mixed.nodes.map((node) => (isElement(node) ? node.tag : '#text')),
    ['blockquote', 'section'],
  );
  assert.equal(flattenText(mixed.nodes).includes('in-bq'), true);
});

test('规则 10：定义与上一段之间不需要空行（探针 no-blank-line）', () => {
  const { nodes } = renderDocument('a[^1]\n[^1]: right after\n');

  assert.deepEqual(
    nodes.map((node) => (isElement(node) ? node.tag : '#text')),
    ['p', 'section'],
  );
  // `right after` 不能在正文段落里 —— 它被定义认领了。
  assert.equal(flattenText([nodes[0]!]).includes('right after'), false);
  assert.equal(flattenText(nodes).includes('right after'), true);
});

test('规则 11：代码里不认 —— 行内代码与围栏里的 `[^1]:` 都是字面文本', () => {
  // 行内代码：不认。
  const span = renderDocument('`[^1]`\n\n[^1]: note\n').nodes;
  assert.deepEqual(
    findAll(span, (node) => node.tag === 'code').map((node) => flattenText(node.children)),
    ['[^1]'],
  );
  // 那个定义没被引用（引用在代码里），于是连脚注区都不产。
  assert.equal(section(span), undefined);

  // 围栏里的定义是代码内容，不参与认领；外面那条真定义照常生效。
  const fenced = renderDocument('a[^1]\n\n```\n[^1]: fenced\n```\n\n[^1]: real\n').nodes;
  assert.deepEqual(
    findAll(fenced, (node) => node.tag === 'pre').map((node) => flattenText(node.children)),
    ['[^1]: fenced\n'],
  );
  assert.equal(sectionText(fenced).includes('real'), true);
});

test('规则 12：没有 `^[行内脚注]` 这种写法 —— 上游有，我们故意不注册（探针 inline-caret）', () => {
  assert.equal(html('a^[inline]\n'), '<p>a^[inline]</p>\n');
});

test('未定义的引用是字面文本，不是空上标', () => {
  assert.equal(html('a[^1]\n'), '<p>a[^1]</p>\n');
});

test('只认"有定义"的标签 —— 文档里有别的定义也不行', () => {
  // 这条与上一条是两件事：上一条是"一个定义都没有"，这条是"有定义、但标签对不上"。
  // 少了它，判据退化成"只要出现过任意一条定义，所有 `[^x]` 都算引用" —— 那时
  // `[^missing]` 会拿到一个**空**的脚注项（`bodies` 里查不到就 `?? []`），
  // 而且不报错。这是本轮突变验证抓出来的一个真实盲区（M18）。
  assert.equal(
    html('a[^2] b[^1]\n\n[^1]: x\n'),
    [
      '<p>a[^2] b<sup><a data-footnote-ref="" href="#fn-1" id="fnref-1">1</a></sup></p>',
      '<section data-footnotes="">',
      '<ol>',
      '<li id="fn-1">',
      `<p>x<a data-footnote-backref="" href="#fnref-1">${ARROW}</a></p>`,
      '</li>',
      '</ol>',
      '</section>',
      '',
    ].join('\n'),
  );

  // 反过来：标签对不上时连脚注区都不产（定义仍然整块消失）。
  assert.equal(html('a[^missing]\n\n[^1]: x\n'), '<p>a[^missing]</p>\n');
});

test('标签后面没跟 `:` 的行不是定义，标签也不是引用', () => {
  // mutation M05 的守卫：去掉"标签后必须是冒号"这一条，`[^1] no colon` 会被
  // 认成定义（于是这一行凭空消失、`a[^1]` 凭空变成引用）—— 两处都是静默改内容。
  assert.equal(html('a[^1]\n\n[^1] no colon\n'), '<p>a[^1]</p>\n<p>[^1] no colon</p>\n');
  assert.equal(html('a[^1]\n\n[^1]note\n'), '<p>a[^1]</p>\n<p>[^1]note</p>\n');
});

test('重复定义：取**第一份**（探针 dup-def）', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: first\n\n[^1]: second\n');

  assert.deepEqual(itemIds(nodes), ['fn-1']);
  const text = sectionText(nodes);
  assert.equal(text.includes('first'), true);
  assert.equal(text.includes('second'), false);
});

// ── 2. 形态与完整性 ─────────────────────────────────────────────────────

test('形态：脚注区是 `section[data-footnotes]` + `ol` + `li[fn-*]`，全程不加 class', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: note\n');
  const classes = findAll(nodes, (node) => node.attrs.class !== undefined);

  // 跟 `callout.ts` / `tasklist.ts` 同一套约定：`data-*` 是纯数据属性。
  // 加 class 会让两条落地路径（html.ts / mount.ts）的选择器分家。
  assert.deepEqual(classes, []);
  assert.equal(section(nodes)!.tag, 'section');
});

test('形态：引用处是 `sup > a`，编号文本 = 序号 + 1', () => {
  const { nodes } = renderDocument('a[^a] b[^b] c[^c]\n\n[^a]: A\n\n[^b]: B\n\n[^c]: C\n');

  assert.deepEqual(refs(nodes), [
    ['fnref-a', '#fn-a', '1'],
    ['fnref-b', '#fn-b', '2'],
    ['fnref-c', '#fn-c', '3'],
  ]);
  for (const node of withAttr(nodes, FOOTNOTE_REF_ATTR)) {
    assert.equal(node.tag, 'a');
    assert.equal(node.children.length, 1);
  }
});

test('锚点完整性：id/href 双向都对得上，且文档里 `id` 唯一', () => {
  // 这个用例是"跳转去错地方"这一整类 bug 的守卫：单看引用处 href 会假绿
  // （退化成常量时引用之间会撞车、而 href 依然指向一个存在的 id）。
  const sources = [
    'a[^1]\n\n[^1]: note\n',
    'x[^1] y[^1] z[^1]\n\n[^1]: note\n',
    'a[^b] b[^a]\n\n[^a]: A\n\n[^b]: B\n',
    'a[^my_note] b[^2]\n\n[^my_note]: one\n\n[^2]: two\n',
    'a[^1]\n\n[^1]: see [^2]\n\n[^2]: two\n',
  ];

  for (const source of sources) {
    const { nodes } = renderDocument(source);
    assertLinksResolve(nodes, JSON.stringify(source));

    const ids = allIds(nodes);
    assert.equal(new Set(ids).size, ids.length, `id 撞车了：${ids.join(', ')}`);
  }
});

test('编号先于定义：只按引用定序，与定义出现的位置无关', () => {
  const { nodes } = renderDocument('a[^late]\n\n[^early]: E\n\n[^late]: L\n');

  assert.deepEqual(itemIds(nodes), ['fn-late']);
  assert.equal(sectionText(nodes).includes('E'), false);
});

test('脚注区不进大纲：`headings` 里没有它（我们不像 GitHub 那样产 `sr-only` 标题）', () => {
  const { headings } = renderDocument('# 唯一标题\n\na[^1]\n\n[^1]: note\n');

  assert.deepEqual(headings, [{ id: '唯一标题', level: 1, text: '唯一标题' }]);
});

test('已知形态：标题里的引用会把自己的编号算进锚点文本', () => {
  // `flattenText` 是"看得见的文字"，而上标数字确实看得见。这条钉住的是**现状**，
  // 不是"理想"：想改的话得先决定"标题里的脚注号算不算标题的一部分"。
  const { headings } = renderDocument('# head[^1]\n\n[^1]: note\n');

  assert.deepEqual(headings, [{ id: 'head1', level: 1, text: 'head1' }]);
});

test('已知碰撞：`fn-*` 与标题锚点共用一个 id 命名空间（文件头记的 ⚠️）', () => {
  // 记录一个**已知的、刻意不修**的问题：`## fn-1` 会和脚注项的 id 撞车。
  // 处理它的代价（所有脚注 id 加前缀）大于收益，所以这里只把现状钉住 ——
  // 哪天要修，这条会红，是个显式提醒。
  const { nodes } = renderDocument('## fn-1\n\na[^1]\n\n[^1]: note\n');
  const ids = allIds(nodes);

  assert.equal(ids.filter((id) => id === 'fn-1').length, 2);
});

test('文本守恒：定义体的每个字都在树里出现一次（不许静默丢内容）', () => {
  // 每条都给出"只可能来自定义体"的那个词 —— 用同一个词会让断言在前置没造出来时
  // 依然通过（比如正文里本来就有那个词）。
  const sources: readonly (readonly [string, string])[] = [
    ['a[^1]\n\n[^1]: first\n    second\n', 'second'],
    ['a[^1]\n\n[^1]: intro\n\n    - one\n    - two\n', 'two'],
    ['a[^1]\n\n[^1]: has **bold** and `code`\n', 'bold'],
    ['a[^1]\n\n[^1]: see:\n\n        indented code\n', 'indented code'],
    ['a[^1]\n\n[^1]: multi\n\n    second para\n', 'second para'],
    ['a[^1]\n\n[^1]: one  \n    two\n', 'two'],
  ];

  for (const [source, marker] of sources) {
    const nodes = renderDocument(source).nodes;
    // 前置自检：那个词不在正文里，只能来自定义体。
    assert.equal(flattenText([nodes[0]!]).includes(marker), false, `前置没造出来：${marker}`);
    assert.equal(sectionText(nodes).includes(marker), true, `丢了正文：${marker}`);
  }

  // 定义体一旦被摘早（行内工序之前），`<p>` 会变成空的 —— 这条就是那个坑的守卫。
  assert.deepEqual(
    findAll(renderDocument('a[^1]\n\n[^1]: note\n').nodes, (node) => node.tag === 'p').map(
      (node) => flattenText(node.children),
    ),
    ['a1', `note${ARROW}`],
  );
});

test('确定性：同一输入渲染两次得到深度相等的结果（纯函数）', () => {
  const source = 'x[^1] y[^1]\n\n[^1]: a\n\n    b\n';
  const first = renderDocument(source);
  const second = renderDocument(source);

  assert.deepEqual(second.nodes, first.nodes);
  assert.deepEqual(second.headings, first.headings);
});

// ── 3. 边界与畸形输入 ───────────────────────────────────────────────────

test('畸形输入一律不抛，且不悄悄吃掉正文', () => {
  const sources = [
    'a[^]\n\n[^]: x\n', // 空标签
    'a[^1\n\n[^1]: note\n', // 未闭合
    'a[^1]\n', // 无定义
    '[^1]:\n', // 只有定义
    '[^]:\n', // 空标签的定义
    '[^1]: x\n[^1]: y\n', // 重复且没被引用
    'a[^1]\n\n[^1]:\n', // 空定义体
    '> [^1]: alone\n\na[^1]\n', // 容器里的孤立定义
    'a[^1]\r\n\r\n[^1]: note\r\n', // CRLF
    '[^1]: only\n\na[^1]\n', // 定义在前、引用在后
  ];

  for (const source of sources) {
    assert.doesNotThrow(() => html(source), JSON.stringify(source));
  }

  // 空标签两侧都不认，于是这一行落回 CommonMark 的引用定义语义。
  assert.equal(html('a[^]\n\n[^]: x\n'), '<p>a<a href="x">^</a></p>\n');
  // 未闭合的 `[^1` 是普通文本。
  assert.equal(html('a[^1\n\n[^1]: note\n'), '<p>a[^1</p>\n');
});

test('定义标签后面的制表符按"下一个 4 的倍数"进位，不是一律 +4', () => {
  // `[^1]:` 占 5 个字符（`offset % 4 === 1`），所以第一个制表符只补 3 格。
  // "一律 +4" 会让 `sCount` 多出 1 —— 两个制表符时正好把 `- item` 推过
  // "缩进 ≥ blkIndent + 4" 那条线，列表变成缩进代码块（mutation M14 的守卫）。
  assert.equal(
    html('a[^1]\n\n[^1]:\t\t- item\n'),
    [
      '<p>a<sup><a data-footnote-ref="" href="#fn-1" id="fnref-1">1</a></sup></p>',
      '<section data-footnotes="">',
      '<ol>',
      '<li id="fn-1">',
      '<ul>',
      '<li>item</li>',
      '</ul>',
      `<a data-footnote-backref="" href="#fnref-1">${ARROW}</a></li>`,
      '</ol>',
      '</section>',
      '',
    ].join('\n'),
  );
});

test('契约：`[^1](url)` 由 `link` 先认 —— 行内规则的相对位置', () => {
  // 这是**契约**而非一致性断言：脚注不在任何规范里，`[^1](url)` 这种写法也没向
  // GitHub 探过。它钉的是"我们选了哪一边"：`link` 排在 `footnote_ref` 前面
  // （markdown-it 的默认优先级），所以这里是个链接；那条定义没人引用，
  // 于是连脚注区都不产。把 `footnote_ref` 挪到 `link` 前面会让这条红。
  assert.equal(html('a[^1](url)\n\n[^1]: note\n'), '<p>a<a href="url">^1</a></p>\n');

  // 标签没定义时本来就是链接 —— 两种写法的结果一致，这条把"一致"也钉住。
  assert.equal(html('a[^1](url)\n'), '<p>a<a href="url">^1</a></p>\n');
});

test('CRLF 源与 LF 源得到同一棵树', () => {
  const lf = renderDocument('a[^1]\n\n[^1]: note\n');
  const crlf = renderDocument('a[^1]\r\n\r\n[^1]: note\r\n');

  assert.deepEqual(crlf.nodes, lf.nodes);
});

test('标签里的 `_` `-` `:` 都合法', () => {
  for (const label of ['my_note', 'my-note', 'note:1']) {
    const { nodes } = renderDocument(`a[^${label}]\n\n[^${label}]: yes\n`);
    assert.deepEqual(itemIds(nodes), [`fn-${label}`], `标签 ${label} 应当被认`);
  }
});

test('定义在正文之前也照常工作（引用在定义之后）', () => {
  const { nodes } = renderDocument('[^1]: only\n\na[^1]\n');

  assert.deepEqual(
    nodes.map((node) => (isElement(node) ? node.tag : '#text')),
    ['p', 'section'],
  );
  assert.deepEqual(refs(nodes).map((ref) => ref[2]), ['1']);
});

test('脚注项里的引用也算一次引用（探针 ref-before-def-in-body）', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: see [^2]\n\n[^2]: two\n');

  assert.deepEqual(itemIds(nodes), ['fn-1', 'fn-2']);
  // 正文里那个是 1，定义体里的那个是 2 —— 「首次引用顺序」包含了定义体里的引用。
  assert.deepEqual(refs(nodes).map((ref) => ref[2]), ['1', '2']);
});

test('定义体里的硬换行 / 嵌套代码块都照常（探针 hardbreak-in-def）', () => {
  const hard = renderDocument('a[^1]\n\n[^1]: one  \n    two\n').nodes;
  assert.equal(withAttr(hard, 'data-footnote-backref').length, 1);
  assert.equal(findAll(hard, (node) => node.tag === 'br').length, 1);
});

test('`footnoteContainerAttrs`：脚注容器给属性，别的 token 一律空对象', () => {
  const { nodes } = renderDocument('a[^1]\n\n[^1]: note\n');
  const item = items(nodes)[0]!;

  // 长得很像但不该认的 token —— 返回空对象而不是乱塞属性。
  assert.deepEqual(footnoteContainerAttrs({ type: 'bullet_list_open' } as never), {});
  assert.deepEqual(footnoteContainerAttrs({ type: 'footnote_list_open' } as never), {});
  // 真的落在脚注项上的属性只有 `id`，而它的值来自标签。
  assert.deepEqual(item.attrs, { id: 'fn-1' });
});

/** 某标签的元素数量（`input[type=checkbox]` 这类查法用它）。 */
function countTag(nodes: readonly RenderNode[], tag: string): number {
  return findAll(nodes, (node) => node.tag === tag).length;
}

// ── 4. 接线 ─────────────────────────────────────────────────────────────

test('接线：`linkify` 的两个取值下都装上了插件（engineFor 里那行注册）', () => {
  const source = 'a[^1] https://example.com\n\n[^1]: note\n';

  for (const linkify of [false, true]) {
    const { nodes } = renderDocument(source, { linkify });
    assert.deepEqual(itemIds(nodes), ['fn-1'], `linkify=${linkify}`);
    assert.deepEqual(refs(nodes).map((ref) => ref[0]), ['fnref-1']);
  }

  // 两个引擎真的不同（否则上面那个循环等于只测了一个）。
  assert.notEqual(html(source, { linkify: false }), html(source, { linkify: true }));
});

test('接线：插件的状态不跨次泄漏（`env` 是每次 parse 新建的）', () => {
  assert.equal(section(renderDocument('a[^1]\n\n[^1]: x\n').nodes) !== undefined, true);
  // 第二次解析没有引用 —— 上一次的 order / defined 一个都不该留下。
  assert.equal(section(renderDocument('[^1]: y\n').nodes), undefined);
  assert.equal(html('a[^1]\n'), '<p>a[^1]</p>\n');
});

test('接线：与提示框、任务列表共存（三道工序互不干涉）', () => {
  const nodes = renderDocument('> [!NOTE]\n> - [x] done[^1]\n\n[^1]: note\n').nodes;

  assert.equal(findAll(nodes, (node) => 'data-callout' in node.attrs).length, 1);
  assert.equal(countTag(nodes, 'input'), 1);
  assert.deepEqual(itemIds(nodes), ['fn-1']);
  assertLinksResolve(nodes, 'callout+tasklist+footnote');
});

test('接线：`taskLists: false` 不影响脚注', () => {
  const source = '- [x] done[^1]\n\n[^1]: note\n';
  const { nodes } = renderDocument(source, { taskLists: false });

  assert.equal(countTag(nodes, 'input'), 0);
  assert.deepEqual(itemIds(nodes), ['fn-1']);
});

test('接线：插件装到**裸**引擎上也能工作（不依赖我们那四个构造选项）', () => {
  // 顺带在 token 层面钉住一件事：那对 `footnote_def_open/close` **不会**留在
  // 最终 token 流里 —— `render.ts` 假装它们不存在，这条是那个假设的守卫。
  const engine = new MarkdownIt();
  footnotePlugin(engine);

  const tokens = engine.parse('a[^1]\n\n[^1]: note\n', {});

  // 顶层 token 与行内 token 的 children 要一起收 —— `footnote_ref` / `footnote_anchor`
  // 是行内 token，只查顶层数组会得出"一个都没有"的错误结论。
  const types: string[] = [];
  const collect = (list: readonly { type: string; children: unknown }[]): void => {
    for (const token of list) {
      types.push(token.type);
      if (Array.isArray(token.children)) {
        collect(token.children as { type: string; children: unknown }[]);
      }
    }
  };
  collect(tokens);

  assert.equal(types.filter((type) => type === 'footnote_block_open').length, 1);
  assert.equal(types.filter((type) => type === 'footnote_list_open').length, 1);
  assert.equal(types.filter((type) => type === 'footnote_item_open').length, 1);
  assert.equal(types.includes('footnote_def_open'), false);
  assert.equal(types.includes('footnote_def_close'), false);
  assert.equal(types.filter((type) => type === 'footnote_ref').length, 1);
  assert.equal(types.filter((type) => type === 'footnote_anchor').length, 1);
});
