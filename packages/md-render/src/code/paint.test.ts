/**
 * `code/paint.ts` 的测试 —— 高亮结果从"一串 token"变成"元素里的内容"这一步。
 *
 * ## 这一层唯一真正重要的事：**画完之后内容一个字符都不能变**
 *
 * `highlight.ts` 的出口已经保证 `tokens.join('') === source`。这个文件要守的是
 * **它没有被画的过程弄丢** —— 切片段、建节点、换子树，每一步都可能少一个换行、
 * 多一个空格，而界面上完全看不出来（浏览器把连续的空白折叠掉，用户也不会去数）。
 * 所以下面第一条实质断言就是"把画完的 DOM 里的文本按序拼回来，逐字符等于源码"。
 *
 * ## 夹具走**生产建树**
 *
 * `pre > code > text` 这个形状不手搓，而是 `renderDocument` + `createNode`
 * 建出来的 —— 手搓的夹具与真实形状一旦分叉，"`findCodeChild` 找得到"这件事
 * 就永远为真（因为夹具本身是按要找的形状写的）。所以每条用例先做一次
 * **自检**：建出来的东西确实是 `pre`，`textOf(code)` 确实等于那段源码。
 *
 * DOM 用 `fake-dom.ts` 的替身（理由同别处：两套替身一分叉就没人保证它们验同一个契约）。
 * 高亮结果则**手写**（`HighlightResult` 是纯数据），因为这一层的输入就是它 ——
 * "Prism 产出什么"由 `prism.test.ts` 用真 Prism 守。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type CodeToken, type HighlightResult } from './highlight.ts';
import {
  findCodeChild,
  HIGHLIGHT_SCOPE_ATTR,
  HIGHLIGHT_STATE_ATTR,
  HIGHLIGHT_STATE_DEGRADED,
  HIGHLIGHT_STATE_RENDERED,
  paintHighlight,
} from './paint.ts';
import { createFakeDom, fakeElement, type FakeDom, type FakeElement, type FakeNode } from '../fake-dom.ts';
import { createNode } from '../mount.ts';
import { renderDocument } from '../render.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/**
 * 一段故意挑过的源码：里面同时有 HTML 标签、`&`、引号与换行。
 *
 * 挑它是因为这几样正是"拼 HTML 字符串"那条路必须逐个转义的东西 ——
 * 本模块不拼 HTML，所以它们**本来就该原样过去**。夹具里带上它们，
 * 顺手把"哪天有人改成 innerHTML 拼接"这件事变成一条会红的用例。
 */
const SOURCE = '<div class="a">&amp; b</div>\nconst x = 1; // 中文\n';

const MARKDOWN = '```js\n' + SOURCE + '```\n';

interface Fixture {
  readonly fake: FakeDom;
  readonly pre: FakeElement;
  readonly code: FakeElement;
}

/** 把替换子树里的文本按序拼回来。**只有这一处**读替身的形状。 */
function textOf(node: FakeNode | undefined): string {
  if (node === undefined) {
    return '';
  }
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map((child) => textOf(child)).join('');
}

function fixture(): Fixture {
  const fake = createFakeDom();
  const nodes = renderDocument(MARKDOWN).nodes;
  assert.equal(nodes.length, 1, '前置自检：样例应当只有一个块');

  const pre = createNode(nodes[0]!, fake.document) as unknown as FakeElement;
  assert.equal(pre.tagName, 'PRE', '前置自检：样例的第一个节点应当是 pre（代码块）');

  const code = findCodeChild(pre as unknown as Element) as unknown as FakeElement;
  assert.ok(code !== null, '前置自检：建树必须产出 pre > code —— 找不到就没得测');
  assert.equal(code.tagName, 'CODE');

  // 自检 `textOf` 本身：还没画的时候它必须已经能读出源码，否则后面
  // "画完还是源码"那条断言可能只是"两边都读不到东西"。
  assert.equal(textOf(code), SOURCE, '前置自检：未画时 code 的文本就应当是源码');

  return { fake, pre, code };
}

function result(tokens: readonly CodeToken[], degraded = false): HighlightResult {
  return {
    language: 'js',
    degraded,
    degradedReason: degraded ? 'no-tokenizer' : null,
    tokens,
  };
}

/** 把 `code` 的子节点摘成 `{ kind, 文本 | 作用域 }` 的形状，便于一次断言对齐。 */
function shape(code: FakeElement): readonly string[] {
  return code.children.map((child) => {
    if (child.kind === 'text') {
      return `text:${child.text}`;
    }
    assert.equal(child.kind, 'element', '画的产物只应当是文本节点或元素');
    return `span[${child.attrs[HIGHLIGHT_SCOPE_ATTR] ?? '无作用域'}]:${textOf(child)}`;
  });
}

// ---------------------------------------------------------------------------
// 跨模块契约
// ---------------------------------------------------------------------------

test('状态属性与作用域属性的名字/取值是跨模块契约 —— 改它等于让前端的 CSS 静默失效', () => {
  // 前端会写 `code[data-highlight-state="degraded"]` 与 `[data-scope="keyword"]` 这类选择器。
  // 名字或取值一改，那些选择器**一声不响地**不再命中（CSS 不认识的选择器不算错）。
  assert.deepEqual(
    [HIGHLIGHT_STATE_ATTR, HIGHLIGHT_STATE_RENDERED, HIGHLIGHT_STATE_DEGRADED, HIGHLIGHT_SCOPE_ATTR],
    ['data-highlight-state', 'rendered', 'degraded', 'data-scope'],
  );
});

// ---------------------------------------------------------------------------
// 核心不变量
// ---------------------------------------------------------------------------

test('画完之后 code 的纯文本**逐字符**等于源码 —— 这是整个模块存在的理由', () => {
  const { code } = fixture();
  const tokens: readonly CodeToken[] = [
    { text: '<div class="a">', scope: 'tag' },
    { text: '&amp;', scope: 'entity' },
    { text: ' b', scope: null },
    { text: '</div>\n', scope: 'tag' },
    { text: 'const', scope: 'keyword' },
    { text: ' x = 1; // 中文\n', scope: null },
  ];

  paintHighlight(code as unknown as Element, result(tokens));

  // 先确认"确实画了"：没画的话下面那条会因为"两边都是原文"而绿 —— 假绿。
  assert.equal(code.children.length, tokens.length, '前置自检：每个片段都应当变成一个子节点');
  assert.equal(textOf(code), SOURCE);
});

test('片段与节点一一对应：有作用域建 span[data-scope]，无作用域建**裸文本节点**', () => {
  const { code } = fixture();

  paintHighlight(
    code as unknown as Element,
    result([
      { text: 'const', scope: 'keyword' },
      { text: ' a', scope: null },
      { text: ';', scope: 'punctuation' },
    ]),
  );

  // 无作用域的片段**不套空 span**：套了的话"有作用域"与"没作用域"在 DOM 上长得一样，
  // CSS 与断言都分不出来（而"这段没有语义作用域"本身是有用的信息）。
  assert.deepEqual(shape(code), [
    'span[keyword]:const',
    'text: a',
    'span[punctuation]:;',
  ]);
});

test('空片段照画 —— 静默跳过它就是内容少一段', () => {
  const { code } = fixture();

  // tokenizer 不该产出空片段，但"真产出了"也不许被当成"没有"。
  paintHighlight(
    code as unknown as Element,
    result([
      { text: '', scope: 'keyword' },
      { text: SOURCE, scope: null },
    ]),
  );

  assert.deepEqual(shape(code), ['span[keyword]:', `text:${SOURCE}`]);
  assert.equal(textOf(code), SOURCE);
});

test('作用域里的空格原样留在属性里 —— 用属性而不是 class 的理由', () => {
  const { code } = fixture();

  // Prism 的 `Token` 允许带空格的类型名。写成 `class="foo bar"` 会被拆成**两个类**，
  // 表现是"某些语言的高亮少了几个颜色"，没有任何报错。属性值不做拆分。
  paintHighlight(code as unknown as Element, result([{ text: SOURCE, scope: 'foo bar' }]));

  assert.deepEqual(shape(code), ['span[foo bar]:' + SOURCE]);
});

test('覆盖式替换：重画之后上一次的 span 一个都不剩', () => {
  const { code } = fixture();

  paintHighlight(
    code as unknown as Element,
    result([
      { text: 'const', scope: 'keyword' },
      { text: ' rest', scope: null },
    ]),
  );
  assert.equal(code.children.length, 2, '前置自检：第一次画应当留下两个子节点');

  paintHighlight(code as unknown as Element, result([{ text: SOURCE, scope: null }]));

  // 换子树而不是追加。追加的写法会让界面上出现两份代码（内容重复），
  // 而"复制粘贴出去"的结果里也是两份。
  assert.deepEqual(shape(code), [`text:${SOURCE}`]);
  assert.equal(textOf(code), SOURCE);
});

test('降级时**照样画**，并且状态是 degraded', () => {
  const { code } = fixture();

  paintHighlight(code as unknown as Element, result([{ text: SOURCE, scope: null }], true));

  // "跳过不画"会让"降级"与"还没画完"在 DOM 上长得一样 —— 而它们该被区分：
  // 前者要给用户一个提示，后者不该被看见。
  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_DEGRADED);
  assert.equal(textOf(code), SOURCE);
});

// ---------------------------------------------------------------------------
// 不能碰的东西
// ---------------------------------------------------------------------------

test('正常画完时状态是 rendered，且**不碰** code 上的其它属性', () => {
  const { pre, code } = fixture();
  const before = { ...code.attrs };
  assert.equal(before['data-language'], 'js', '前置自检：建树应当带上 data-language');

  paintHighlight(code as unknown as Element, result([{ text: SOURCE, scope: 'keyword' }]));

  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], HIGHLIGHT_STATE_RENDERED);
  // `data-language` / `class` 是"这个块是什么语言"的**唯一**载体（语言标签、复制、
  // 下次高亮都要读它）。换子树时把属性一起冲掉的话，标签会变空、语言会变纯文本。
  assert.deepEqual(code.attrs, { ...before, [HIGHLIGHT_STATE_ATTR]: HIGHLIGHT_STATE_RENDERED });
  // 状态只打在自己身上：函数碰了什么应当是"看签名就知道"的，不该顺手往父节点写。
  assert.deepEqual(pre.attrs, { 'data-block': 'code' });
});

test('还没画过时**没有**状态属性 —— 属性缺席就是"还没画"', () => {
  const { code } = fixture();

  // 钉住"没有 pending 这个状态值"：多一个状态值意味着多一个 CSS 分支，而
  // "还没画"与"画完了但降级"在界面上的正确处理方式完全不同。
  assert.equal(code.attrs[HIGHLIGHT_STATE_ATTR], undefined);
});

test('findCodeChild 只认 code 子元素，找不到就返回 null', () => {
  const fake = createFakeDom();

  const empty = fakeElement(fake, 'pre');
  assert.equal(findCodeChild(empty as unknown as Element), null);

  // 无关标签不算（`pre > div` 不是代码块）。
  const other = fakeElement(fake, 'pre');
  other.append(fakeElement(fake, 'div'));
  assert.equal(findCodeChild(other as unknown as Element), null);

  // 大小写按规范：替身与真 DOM 的 HTML 元素 `tagName` 都是**大写**。
  const nested = fakeElement(fake, 'pre');
  const code = fakeElement(fake, 'CODE');
  nested.append(code);
  assert.equal(findCodeChild(nested as unknown as Element), code);

  // `code` **不是第一个子元素**时也要找到。函数名说的是"找 code 子元素"，
  // 于是判据必须是"有没有"而不是"第一个是不是" —— 写成"看第一个、不是就返回 null"
  // 的版本在上面三条上都照样绿（上面每一条的 `code` 要么是首个子元素、要么没有），
  // 却会在 `pre > div > code` 这种形状上悄悄返回 null（表现：这块代码永远不高亮）。
  const second = fakeElement(fake, 'pre');
  second.append(fakeElement(fake, 'div'));
  const inner = fakeElement(fake, 'code');
  second.append(inner);
  assert.equal(findCodeChild(second as unknown as Element), inner);
});
