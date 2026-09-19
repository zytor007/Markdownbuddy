/**
 * 正文遍历（块 → 文本节点列表）的用例 —— **拿替身 DOM 跑**。
 *
 * ## 为什么这一层必须有用例
 *
 * 它是整条逐字高亮链路里**唯一**一段遍历 DOM 的代码（`dom-text.ts` 头注），
 * 而遍历写错的症状全是静默的：
 *
 * | 错法 | 症状 |
 * |---|---|
 * | 用 `children` 而不是 `childNodes` | `<p>纯文字</p>` 一个文本节点都收不到 |
 * | 漏掉某一层子树 | 后面所有偏移整体前移，高亮画在**别的字**上、长度还对 |
 * | 顺序错了 | 同上，只是错法更随机 |
 * | 跳过装具（语言标签 / 折叠条） | 偏移整体错位（装具的文字占了串里的一段） |
 *
 * 本仓没有 `.test.tsx`、也不引 jsdom —— 写在组件里，这段代码**只能靠真机看**。
 * 抽成 `dom-text.ts` 之后它就能在裸 Node 里拿替身跑，而这就是这一层能有的最强判据。
 *
 * ## 替身 `children` 与真 DOM 语义分叉，这里**故意碰它**
 *
 * 替身的 `el.children` 建模的是 `childNodes`（**含文本节点**），真 DOM 的
 * `Element.children` 只有元素。所以"用 `children` 遍历"这个错法在替身上是对的、
 * 在真机上是错的 —— 这是"测试绿、真机错"的经典来源。
 *
 * 下面第 1 条用例把**替身**的这一面也钉住（`el.children` 里确实有文本节点）：
 * 那条断言本身不验生产代码，它验的是"这个替身确实会放过那个错法"——
 * 也就是在提醒下一个人：**别拿替身上的绿来证明 `children` 能用**。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFakeDom, fakeElement, type FakeDom, type FakeElement, type FakeNode, type FakeText } from '@markdownbuddy/md-render/fake-dom';

import { collectTextRuns } from './dom-text.ts';

/** 替身节点 → 真实节点类型（形式 cast，与 `virtual.test.ts` 同款）。 */
function asNode(node: FakeElement | FakeText): Node {
  return node as unknown as Node;
}

/** 建一个替身元素，子节点按参数顺序挂上去。 */
function el(fake: FakeDom, tag: string, ...children: readonly FakeNode[]): FakeElement {
  const node = fakeElement(fake, tag);
  node.append(...children);
  return node;
}

/** 建一个替身文本节点。 */
function t(fake: FakeDom, data: string): FakeText {
  return (fake.document.createTextNode as unknown as (value: string) => FakeText)(data);
}

/** 收集出来的那串文字（高亮的坐标系就是它）。 */
function texts(root: FakeElement | FakeText): string[] {
  return collectTextRuns(asNode(root)).map((run) => run.text);
}

// ---------------------------------------------------------------------------
// 替身自己的语义分叉（钉住"别拿替身的绿当真"）
// ---------------------------------------------------------------------------

test('前置自检：替身的 `children` **含文本节点**（真 DOM 的只有元素）', () => {
  const fake = createFakeDom();
  const p = el(fake, 'p', t(fake, '纯文字'));

  assert.equal(p.children.length, 1, '替身把 childNodes 建模成了 children');
  assert.equal(p.children[0]?.kind, 'text', '而这正是真 DOM 上会丢掉的那个节点');
  assert.deepEqual(p.childNodes, p.children, '两个名字指向同一件事');
});

// ---------------------------------------------------------------------------
// 收集：顺序、层级、装具
// ---------------------------------------------------------------------------

test('⚠️ 用的是 `childNodes` 而**不是** `children`', () => {
  // ⚠️ 这一条**必须手搓节点**：替身的 `el.children` 就是 `childNodes`（上面那条
  // 前置自检钉着这件事），所以拿替身建出来的树**区分不出**这两种写法 ——
  // 换成 `children` 之后全部用例照旧绿，而真机上 `Element.children` 只有元素，
  // `<p>纯文字</p>` 会一个文本节点都收不到。
  //
  // 手搓一个两者不同的节点，那个错法就**当场**看得见。
  const fake = createFakeDom();
  const inChildNodes = t(fake, '只在 childNodes 里');
  const inChildren = t(fake, '只在 children 里');
  const root = {
    nodeType: 1,
    childNodes: [inChildNodes],
    children: [inChildren],
  } as unknown as Node;

  assert.deepEqual(
    collectTextRuns(root).map((run) => run.text),
    ['只在 childNodes 里'],
    '遍历入口必须是 childNodes',
  );
});

test('一个段落里就一个文本节点', () => {
  const fake = createFakeDom();

  assert.deepEqual(texts(el(fake, 'p', t(fake, '纯文字'))), ['纯文字']);
});

test('⚠️ 按**文档顺序**收：行内标记会把它切成好几个节点', () => {
  // `**粗**` 这类行内标记在 DOM 里是 `前` / `粗` / `后` **三个**文本节点。
  // 顺序错了的话，拼出来的串与块文字对不上，高亮整体错位。
  const fake = createFakeDom();
  const p = el(fake, 'p', t(fake, '前'), el(fake, 'strong', t(fake, '粗')), t(fake, '后'));

  assert.deepEqual(texts(p), ['前', '粗', '后']);
});

test('⚠️ 深度优先：嵌套里的文字要按位置插进串里，不是排到末尾', () => {
  const fake = createFakeDom();
  const p = el(
    fake,
    'p',
    el(fake, 'em', t(fake, 'a')),
    el(fake, 'span', t(fake, 'b'), el(fake, 'i', t(fake, 'c'))),
    t(fake, 'd'),
  );

  assert.deepEqual(texts(p), ['a', 'b', 'c', 'd']);
  assert.equal(texts(p).join(''), 'abcd', '拼出来的串就是用户在正文里看到的顺序');
});

test('⚠️ 装具的文字**照样收**（不跳任何子树）', () => {
  // 代码块的语言标签与折叠条是"渲染出来的装具"，而它们的文字**占了 DOM 串的一段**。
  // 跳掉的话，"块文字在不在里面"这条判据会看起来更干净，而偏移会整体错位
  //（实测：短代码块的 DOM 串是 `rust` + 代码，长到折叠的是两头都多）。
  const fake = createFakeDom();
  const pre = el(
    fake,
    'pre',
    el(fake, 'div', el(fake, 'span', t(fake, 'rust'))),
    el(fake, 'code', t(fake, 'let x = 1;')),
    el(fake, 'div', el(fake, 'button', t(fake, '展开全部（还有 6 行）'))),
  );

  assert.deepEqual(texts(pre), ['rust', 'let x = 1;', '展开全部（还有 6 行）']);
  assert.equal(texts(pre).join(''), 'rustlet x = 1;展开全部（还有 6 行）');
});

test('空文本节点**照样收**（长度 0 对偏移没有影响）', () => {
  // "收不收空节点"一旦变成一条判断，`ranges` 里的节点下标就会与调用方数的对不上。
  // 长度 0 的段在 `locateTextRange` 里天然被跳过，所以收进来是安全的那一侧。
  const fake = createFakeDom();
  const p = el(fake, 'p', t(fake, ''), t(fake, 'x'), t(fake, ''));

  assert.deepEqual(texts(p), ['', 'x', '']);
});

test('根节点自己就是文本（顶层**裸文本块**）', () => {
  // `render.ts` 的 inline 兜底分支真的会产出这种块（`block.ts` 的兜底路径）。
  const fake = createFakeDom();

  assert.deepEqual(texts(t(fake, '裸文本')), ['裸文本']);
});

test('没有任何文本的块交回空数组', () => {
  const fake = createFakeDom();

  assert.deepEqual(texts(el(fake, 'hr')), []);
});

// ---------------------------------------------------------------------------
// 交回的节点引用（`Range` 要拿它去 `setStart`）
// ---------------------------------------------------------------------------

test('⚠️ `node` 就是**那个**文本节点本身，不是副本', () => {
  // 高亮要 `range.setStart(run.node, …)` —— 拿一个副本的话，`Range` 指着一个
  // 游离节点，高亮**画不出来**且不报错。
  const fake = createFakeDom();
  const target = t(fake, '找得到');
  const p = el(fake, 'p', t(fake, '前'), target);

  const runs = collectTextRuns(asNode(p));

  assert.equal(runs.length, 2);
  assert.equal(runs[1]?.node, target, '第二个 run 的 node 必须**是**那个节点');
  assert.equal(runs[1]?.text, '找得到');
  assert.equal(runs[1]?.node.data, '找得到', '`.data` 与 `.text` 是同一个串');
});

test('⚠️ 收的是**此刻的**子树 —— 子树被换掉之后要重新收', () => {
  // 这条钉的是"不许缓存 `TextRun[]`"：虚拟化摘块再挂回来是**新节点**，
  // 而代码块的异步高亮也会 `code.replaceChildren(...)`。缓存下来的话，
  // 高亮会指着游离节点 —— 症状是"滚远一点再滚回来，高亮没了"，不报错。
  const fake = createFakeDom();
  const code = el(fake, 'code', t(fake, '原始文字'));
  const p = el(fake, 'p', code);

  const before = collectTextRuns(asNode(p));
  assert.deepEqual(
    before.map((run) => run.text),
    ['原始文字'],
  );

  // 换掉子树（这就是 `paintHighlight` 干的事）。
  const replacement = t(fake, '换过的高亮片段');
  code.replaceChildren(replacement);

  const after = collectTextRuns(asNode(p));
  assert.deepEqual(
    after.map((run) => run.text),
    ['换过的高亮片段'],
  );
  assert.equal(after[0]?.node, replacement, '拿到的是**新**节点');
  assert.notEqual(after[0]?.node, before[0]?.node, '旧引用已经作废了');
});
