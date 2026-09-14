/**
 * 提示框（GitHub alert）的测试。
 *
 * ## 分四块，各盯一件事
 *
 * 1. **判定表**（`matchCalloutLine`）—— 规则逐条正反各来一遍。
 * 2. **树形态**（`applyCallouts`）—— 用手造的树测"删什么、留什么、删不递归"，
 *    不借助解析器。顺带测纯函数性质：不改输入、不变就返回同一个数组、幂等。
 * 3. **字节**（`serializeHtml`）—— 端到端逐字节。
 * 4. **接线**（`renderDocument`）—— 工序真的接上了、且与任务列表共存。
 *
 * ## 期望值是哪来的
 *
 * GFM 规范里**没有** alert（见 `callout.ts` 文件头），规范门禁对这块**零覆盖**
 * （两份语料里唯一含 `[!` 的两条是 `[![moon](moon.jpg)](/uri)`，链接套图片，
 * 触发不到这里）。所以第 3 块里那些期望值来自**参考实现实测** ——
 * GitHub 官方 `POST https://api.github.com/markdown`，`mode: gfm`，30 个探针。
 *
 * ⚠️ 它们是**实测记录，不是自动门禁**（测试不联网，期望值是当时抄下来的）。
 * 转发的人要注意：**GitHub 网页版不是 cmark-gfm 的原样输出**，它的形态是
 * `<div class="markdown-alert markdown-alert-note">` + octicon 标题行；
 * 我们跟它的**语义**（认不认、删什么），不跟它的形态（两处偏离见文件头）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyCallouts, CALLOUT_ATTR, CALLOUT_TYPES, matchCalloutLine } from './callout.ts';
import { serializeHtml } from './html.ts';
import { element, type ElementNode, isElement, type RenderNode, text } from './node.ts';
import { renderDocument } from './render.ts';

/** 递归冻结，用来证明 `applyCallouts` 真的没改输入（改了会抛）。 */
function deepFreeze(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
}

/** 源文本 → HTML（这条流水线是本文件所有端到端断言的入口）。 */
function html(source: string): string {
  return serializeHtml(renderDocument(source).nodes);
}

/** 收集树里所有带 `data-callout` 的元素。 */
function callouts(nodes: readonly RenderNode[]): ElementNode[] {
  const found: ElementNode[] = [];
  const visit = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (!isElement(node)) {
        continue;
      }
      if (CALLOUT_ATTR in node.attrs) {
        found.push(node);
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return found;
}

// ── 1. 判定表 ────────────────────────────────────────────────────────────

test('名单：恰好五种，且就是文档化的那五个（加第六种时这条要红）', () => {
  // 名单写进断言是**有意的**：它是方案 §4.5 定下的产品规格，加类型必须是一次
  // 有意识的改动（视觉层要跟着出样式）。没有这条断言的话，"加了第六种但只有
  // 一半地方知道"不会有任何报错。
  assert.equal(CALLOUT_TYPES.length, 5);
  assert.deepEqual([...CALLOUT_TYPES].sort(), ['caution', 'important', 'note', 'tip', 'warning']);
});

test('判定表：整行就是标记，大小写不敏感，名字须在五种之内', () => {
  const accepted: readonly (readonly [string, string])[] = [
    ['[!NOTE]', 'note'],
    ['[!note]', 'note'],
    ['[!Note]', 'note'],
    ['[!nOtE]', 'note'],
    ['[!TIP]', 'tip'],
    ['[!IMPORTANT]', 'important'],
    ['[!WARNING]', 'warning'],
    ['[!CAUTION]', 'caution'],
  ];

  for (const [value, type] of accepted) {
    assert.equal(matchCalloutLine(value), type, `${JSON.stringify(value)} 应当判为 ${type}`);
  }

  const rejected: readonly string[] = [
    '[!FOO]', // 名字不在五种之内（H）
    '[! NOTE]', // 括号里不能有空格（U）
    '[!NOTE!]', // 多一个感叹号（V）
    '[!NOTE] body', // 同一行还有正文（D）—— 标记必须占满整行
    '[!NOTE] ', // 行尾多一个空格：**整行**不等于标记
    ' [!NOTE]', // 行首空格同理
    '[!NOTE]\n', // 换行不是行尾空白
    '[!]', // 括号里没有名字
    '', // 空串
    'text', // 普通文本
    '[![moon](moon.jpg)](/uri)', // 语料里唯一含 `[!` 的那条：链接套图片
  ];

  for (const value of rejected) {
    assert.equal(matchCalloutLine(value), null, `${JSON.stringify(value)} 不该判为提示框`);
  }
});

// ── 2. 树形态 ────────────────────────────────────────────────────────────

test('树形态：删掉标记与紧跟的行尾节点，其余字节一个不动', () => {
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('[!NOTE]'), text('\n'), text('body')]),
    ]),
  ];

  const result = applyCallouts(tree);

  assert.notEqual(result, tree, '命中时必须返回新数组');
  assert.deepEqual(result, [
    {
      kind: 'element',
      tag: 'blockquote',
      attrs: { [CALLOUT_ATTR]: 'note' },
      children: [{ kind: 'element', tag: 'p', attrs: {}, children: [text('body')] }],
    },
  ]);
});

test('树形态：硬换行（`<br />`）也当行尾删掉', () => {
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('[!NOTE]'), element('br', {}, []), text('body')]),
    ]),
  ];

  const result = applyCallouts(tree);
  const quote = result[0] as ElementNode;

  assert.equal(quote.attrs[CALLOUT_ATTR], 'note');
  // `<br />` 不该剩下 —— 剩下的表现是一个空行 + 一个多余的换行。
  assert.deepEqual(quote.children, [
    { kind: 'element', tag: 'p', attrs: {}, children: [text('body')] },
  ]);
});

test('树形态：标记与换行之间的空文本节点不算"同一行还有内容"', () => {
  // markdown-it 的行内序列里会夹内容为 `''` 的文本节点（实测 `[!NOTE]**bold**`
  // 的兄弟节点里就有一个）。判"行尾在哪"时把它们当内容，正常写法会被误杀 ——
  // 这条用例把"跳过空文本节点"钉住（`firstVisibleIndex`）。
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('[!NOTE]'), text(''), text('\n'), text('body')]),
    ]),
  ];

  const result = applyCallouts(tree);
  const quote = result[0] as ElementNode;

  assert.equal(quote.attrs[CALLOUT_ATTR], 'note');
  assert.deepEqual(quote.children, [
    { kind: 'element', tag: 'p', attrs: {}, children: [text('body')] },
  ]);
});

test('树形态：标记与换行之间还有行内元素 → 不是提示框，字面文本一个不丢', () => {
  // 这一格最关键（实测 U1–U3）：`> [!NOTE]**bold**` 在树里标记是**独立**文本节点，
  // "拿第一个文本节点去匹配"就会既误判、又把用户字面的 `[!NOTE]` 删掉。
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('[!NOTE]'), element('strong', {}, [text('bold')]), text('\n'), text('body')]),
    ]),
  ];
  deepFreeze(tree);

  const result = applyCallouts(tree);

  assert.equal(result, tree, '不是提示框时必须原样返回同一个数组');
  assert.equal((tree[0] as ElementNode).attrs[CALLOUT_ATTR], undefined);
});

test('树形态：标记独占首段时整段移除，后面接段落 / 列表都行', () => {
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('[!NOTE]')]),
      element('p', {}, [text('body')]),
      element('ul', {}, [element('li', {}, [text('a')])]),
    ]),
  ];

  const result = applyCallouts(tree);
  const quote = result[0] as ElementNode;

  assert.equal(quote.attrs[CALLOUT_ATTR], 'note');
  // 空的 `<p></p>` 不许留下。
  assert.deepEqual(quote.children, [
    { kind: 'element', tag: 'p', attrs: {}, children: [text('body')] },
    { kind: 'element', tag: 'ul', attrs: {}, children: [{ kind: 'element', tag: 'li', attrs: {}, children: [text('a')] }] },
  ]);
});

test('树形态：引用块上原有的属性必须保留（只**加**一个，不重建 attrs）', () => {
  // 今天 `render.ts` 不给 `blockquote` 加任何属性，所以"保留原有属性"这条性质
  // 从真实输出里**看不出来** —— 但 M2 的块身份（`data-block`）就打在顶层节点上，
  // 到那天"只加一个"和"顺手把 attrs 换掉"就会分岔。手造一棵带属性的树钉住它。
  const tree: RenderNode[] = [
    element('blockquote', { 'data-block': 'quote', id: 'q1' }, [
      element('p', {}, [text('[!NOTE]'), text('\n'), text('body')]),
    ]),
  ];

  const quote = applyCallouts(tree)[0] as ElementNode;

  assert.deepEqual(quote.attrs, { 'data-block': 'quote', id: 'q1', [CALLOUT_ATTR]: 'note' });
});

test('树形态：标记独占且后面什么都没有 → 不是提示框（实测 E / O / AE）', () => {
  const tree: RenderNode[] = [
    element('blockquote', {}, [element('p', {}, [text('[!NOTE]')])]),
  ];
  deepFreeze(tree);

  assert.equal(applyCallouts(tree), tree);
  assert.equal((tree[0] as ElementNode).attrs[CALLOUT_ATTR], undefined);
});

test('树形态：标记后只有行尾、没有内容 → 不是提示框', () => {
  const tree: RenderNode[] = [
    element('blockquote', {}, [element('p', {}, [text('[!NOTE]'), text('\n')])]),
  ];
  deepFreeze(tree);

  assert.equal(applyCallouts(tree), tree);
});

test('树形态：第一个子块不是段落（setext 标题 / 嵌套引用）→ 不是提示框', () => {
  const heading: RenderNode[] = [
    element('blockquote', {}, [element('h2', {}, [text('[!NOTE]')])]),
  ];
  const nested: RenderNode[] = [
    element('blockquote', {}, [
      element('blockquote', {}, [element('p', {}, [text('[!NOTE]'), text('\n'), text('body')])]),
    ]),
  ];
  deepFreeze(heading);
  deepFreeze(nested);

  assert.equal(applyCallouts(heading), heading);
  assert.equal(applyCallouts(nested), nested);
});

test('树形态：第一个子块是**标题**但后面还有段落 → 也不是提示框', () => {
  // 这条专门盯"必须判 `first.tag === \'p\'`"这件事：`> [!NOTE]\n> ---\n> tail` 的树是
  // `[h2('[!NOTE]'), p('tail')]`，标题的第一个子节点恰好就是标记文本。少了那道判定，
  // 标记会被认下来、标题被当成"标记行"整段删掉 —— 用户的字面文本就没了。
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('h2', {}, [text('[!NOTE]')]),
      element('p', {}, [text('tail')]),
    ]),
  ];
  deepFreeze(tree);

  assert.equal(applyCallouts(tree), tree);
});

test('树形态：空引用块 / 空段落不许抛（判定要能容忍"什么都没有"）', () => {
  // `> ` 在 markdown 里真的会产出**没有子节点**的引用块（不是理论情形）。
  const emptyQuote: RenderNode[] = [element('blockquote', {}, [])];
  // 空段落解析器产不出来，但手造的树会有 —— 判定照样不许炸。
  const emptyParagraph: RenderNode[] = [element('blockquote', {}, [element('p', {}, [])])];
  deepFreeze(emptyQuote);
  deepFreeze(emptyParagraph);

  assert.equal(applyCallouts(emptyQuote), emptyQuote);
  assert.equal(applyCallouts(emptyParagraph), emptyParagraph);
});

test('树形态：第一段第一个节点不是文本（前面有行内元素）→ 不是提示框', () => {
  // 说实话：这条**没有**把 `head.kind !== 'text'` 那道判定钉成承重的 —— 就算把
  // 它删掉，元素节点取 `.text` 得 `undefined`，`RegExp.exec` 转成 `"undefined"`
  // 也匹配不上，结果一样（突变验证把它归为"等价"）。那道判定真正的作用是
  // **类型收窄**：没有它 `head.text` 根本编译不过。这条用例留着是因为它钉的是
  // 行为本身（这种写法不是提示框、字面文本要留着），不是那道 `if`。
  const tree: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [element('em', {}, [text('x')]), text(' [!NOTE]'), text('\n'), text('body')]),
    ]),
  ];
  deepFreeze(tree);

  assert.equal(applyCallouts(tree), tree);
});

test('**不递归**：只认传入数组的直接子节点（实测 I / J：嵌套与列表内都不认）', () => {
  // 这条同时钉两件事：
  //   * 外层不被误判（它的第一个子是 `p('outer')`，不是标记）；
  //   * 内层引用块**完全不被访问** —— 递归实现会把它标成提示框，于是这条会红。
  const nested: RenderNode[] = [
    element('blockquote', {}, [
      element('p', {}, [text('outer')]),
      element('blockquote', {}, [
        element('p', {}, [text('[!NOTE]'), text('\n'), text('inner')]),
      ]),
    ]),
  ];
  const inList: RenderNode[] = [
    element('ul', {}, [
      element('li', {}, [
        element('blockquote', {}, [
          element('p', {}, [text('[!NOTE]'), text('\n'), text('body')]),
        ]),
      ]),
    ]),
  ];
  deepFreeze(nested);
  deepFreeze(inList);

  assert.equal(applyCallouts(nested), nested);
  assert.equal(applyCallouts(inList), inList);
});

test('树形态：非引用块（段落 / 表格 / 带 `data-block` 的 div）原样返回', () => {
  const tree: RenderNode[] = [
    element('p', {}, [text('[!NOTE]'), text('\n'), text('body')]),
    element('table', {}, []),
  ];
  deepFreeze(tree);

  assert.equal(applyCallouts(tree), tree);

  // M2 的图表块就是顶层 `div`，里面完全可能有一个以 `[!NOTE]` 开头的段落。
  // "只改引用块"这条判据少了，这个 div 就会被贴上 `data-callout`（块身份被污染）。
  // 光是上面那两个节点测不出来：段落的第一个子是**文本**，判定早就从别处折返了。
  const chart: RenderNode[] = [
    element('div', { 'data-block': 'chart' }, [
      element('p', {}, [text('[!NOTE]'), text('\n'), text('body')]),
    ]),
  ];
  deepFreeze(chart);

  assert.equal(applyCallouts(chart), chart);
});

test('树形态：纯函数性质 —— 不改输入、不变共享、幂等', () => {
  const untouched: RenderNode[] = [
    element('blockquote', {}, [element('p', {}, [text('普通引用')])]),
    element('p', {}, [text('段落')]),
  ];
  deepFreeze(untouched);

  // 一个都没有命中时返回**同一个数组**（调用方靠这个决定"要不要重建树"）。
  assert.equal(applyCallouts(untouched), untouched);

  const source = '> [!NOTE]\n> body\n';
  const once = applyCallouts(renderDocument(source).nodes);
  const twice = applyCallouts(once);
  // 幂等：出线后的树里已经没有未处理的标记，第二遍必然"没变"。
  assert.equal(twice, once);
  assert.equal(serializeHtml(once), serializeHtml(twice));
});

// ── 3. 字节（端到端） ────────────────────────────────────────────────────

test('字节：五种类型都出 `blockquote[data-callout]`，名字归一化成小写', () => {
  for (const type of CALLOUT_TYPES) {
    const upper = type.toUpperCase();
    // 源里故意写大写 / 混合大小写，输出必须是小写（实测 A/B/C）。
    assert.equal(
      html(`> [!${upper}]\n> body\n`),
      `<blockquote data-callout="${type}">\n<p>body</p>\n</blockquote>\n`,
      `${type} 的输出不对`,
    );
  }

  assert.equal(
    html('> [!Tip]\n> body\n'),
    '<blockquote data-callout="tip">\n<p>body</p>\n</blockquote>\n',
  );
});

test('字节：多段落用 `>` 空行隔开，标记行整段消失', () => {
  assert.equal(
    html('> [!NOTE]\n> one\n>\n> two\n'),
    '<blockquote data-callout="note">\n<p>one</p>\n<p>two</p>\n</blockquote>\n',
  );

  // 标记行后面直接空行（`>\n>`）：标记那段被整段摘掉，正文段落原样。
  assert.equal(
    html('> [!NOTE]\n>\n> body\n>\n> more\n'),
    '<blockquote data-callout="note">\n<p>body</p>\n<p>more</p>\n</blockquote>\n',
  );
});

test('字节：标记行后接标题 / 列表 / 代码块 / 分隔线 都算（实测 L / M / N / P）', () => {
  assert.equal(
    html('> [!NOTE]\n>\n> ## H\n'),
    '<blockquote data-callout="note">\n<h2 data-level="2" id="h">H</h2>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]\n>\n> - a\n> - b\n'),
    '<blockquote data-callout="note">\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]\n>\n> ```js\n> 1\n> ```\n'),
    '<blockquote data-callout="note">\n<pre data-block="code"><code class="language-js" data-language="js">1\n</code></pre>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]\n> ***\n'),
    '<blockquote data-callout="note">\n<hr />\n</blockquote>\n',
  );
});

test('字节：硬换行 / CRLF 都算，输出与软换行完全一致', () => {
  const expected = '<blockquote data-callout="note">\n<p>body</p>\n</blockquote>\n';

  assert.equal(html('> [!NOTE]  \n> body\n'), expected, '硬换行（两个空格）');
  assert.equal(html('> [!NOTE]\r\n> body\r\n'), expected, 'CRLF');
  assert.equal(html('> [!NOTE]\nbody\n'), expected, 'lazy continuation');
});

test('字节：两个提示框在同一个文档里互不影响', () => {
  assert.equal(
    html('> [!TIP]\n> a\n\n> [!WARNING]\n> b\n'),
    '<blockquote data-callout="tip">\n<p>a</p>\n</blockquote>\n' +
      '<blockquote data-callout="warning">\n<p>b</p>\n</blockquote>\n',
  );
});

test('字节·反向：标记没占满整行时**字面文本必须原样留在视图里**', () => {
  // 这一组是与 GitHub 实测逐条对齐的：这些源文本 GitHub 也不认，而且它把
  // `[!NOTE]` 原样输出。断言整串字节（而不只是 `!includes('data-callout')`）才能
  // 同时钉住"没标记"与"文本没被吞掉"。
  assert.equal(
    html('> [!NOTE] body\n'),
    '<blockquote>\n<p>[!NOTE] body</p>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]**bold**\n> body\n'),
    '<blockquote>\n<p>[!NOTE]<strong>bold</strong>\nbody</p>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]`x`\n> body\n'),
    '<blockquote>\n<p>[!NOTE]<code>x</code>\nbody</p>\n</blockquote>\n',
  );

  assert.equal(
    html('> [!NOTE]\n> ---\n'),
    // 第一行被 setext 变成标题，压根不再是段落 —— 判定自然不命中（实测 AD）。
    '<blockquote>\n<h2 data-level="2" id="note">[!NOTE]</h2>\n</blockquote>\n',
  );
});

test('字节·反向：名字不在名单里 / 位置不对 / 没内容 → 全都不认', () => {
  assert.equal(
    html('> [!FOO]\n> body\n'),
    '<blockquote>\n<p>[!FOO]\nbody</p>\n</blockquote>\n',
  );

  assert.equal(
    html('> preface\n> [!NOTE]\n> body\n'),
    '<blockquote>\n<p>preface\n[!NOTE]\nbody</p>\n</blockquote>\n',
  );

  assert.equal(
    html('> 内容 [!NOTE] 中间\n'),
    '<blockquote>\n<p>内容 [!NOTE] 中间</p>\n</blockquote>\n',
  );

  assert.equal(html('> [!NOTE]\n'), '<blockquote>\n<p>[!NOTE]</p>\n</blockquote>\n');

  // `---` 把首行变成 setext 标题；后面**还有**内容也不行 —— 标记行不是段落。
  assert.equal(
    html('> [!NOTE]\n> ---\n> tail\n'),
    '<blockquote>\n<h2 data-level="2" id="note">[!NOTE]</h2>\n<p>tail</p>\n</blockquote>\n',
  );

  // 空引用块（`> `）真的会出现，不许因为没东西可判而炸。
  assert.equal(html('> \n'), '<blockquote>\n</blockquote>\n');
});

test('字节·反向：嵌套引用 / 列表内 / 代码围栏里都**不**认', () => {
  assert.equal(
    html('> > [!NOTE]\n> > body\n'),
    '<blockquote>\n<blockquote>\n<p>[!NOTE]\nbody</p>\n</blockquote>\n</blockquote>\n',
  );

  assert.equal(
    html('- > [!NOTE]\n  > body\n'),
    '<ul>\n<li>\n<blockquote>\n<p>[!NOTE]\nbody</p>\n</blockquote>\n</li>\n</ul>\n',
  );

  assert.equal(
    html('```\n> [!NOTE]\nbody\n```\n'),
    '<pre data-block="code"><code>&gt; [!NOTE]\nbody\n</code></pre>\n',
  );
});

// ── 4. 接线 ──────────────────────────────────────────────────────────────

test('接线：`renderDocument` 之后顶层引用块带上了 `data-callout`', () => {
  const { nodes } = renderDocument('段前\n\n> [!TIP]\n> body\n');

  const found = callouts(nodes);
  assert.equal(found.length, 1, '应当恰好有一个提示框');
  assert.equal(found[0]?.attrs[CALLOUT_ATTR], 'tip');
});

test('接线：提示框与任务列表在同一份文档里共存（且互不干涉）', () => {
  // `render.ts` 里说"两道工序判定互不干涉"—— 光有那句话不算，这条用例把它钉住。
  const source = '> [!NOTE]\n> - [ ] foo\n';
  const { nodes } = renderDocument(source);

  assert.equal(
    serializeHtml(nodes),
    '<blockquote data-callout="note">\n<ul>\n<li><input disabled="" type="checkbox"> foo</li>\n</ul>\n</blockquote>\n',
  );

  // 关掉任务列表开关只影响 checkbox（字面 `[ ] foo` 回来了），
  // 提示框**没有开关**、照旧。
  assert.equal(
    serializeHtml(renderDocument(source, { taskLists: false }).nodes),
    '<blockquote data-callout="note">\n<ul>\n<li>[ ] foo</li>\n</ul>\n</blockquote>\n',
  );
});
