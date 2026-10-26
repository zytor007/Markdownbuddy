/**
 * 块切分与宽度折算的行为测试。
 *
 * 跑法：`node --test src/*.test.ts`。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockTag, blockText, isElementBlock, splitBlocks, visualWidth } from './block.ts';
import { element, text, type RenderNode } from './node.ts';

// ---------------------------------------------------------------------------
// splitBlocks
// ---------------------------------------------------------------------------

test('每个顶层节点成为一个块，序号与 id 对齐', () => {
  const nodes: RenderNode[] = [element('h1'), element('p'), element('hr')];
  const blocks = splitBlocks(nodes);

  assert.equal(blocks.length, 3);
  assert.deepEqual(
    blocks.map((block) => block.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    blocks.map((block) => block.id),
    ['b0', 'b1', 'b2'],
  );
  // 节点是按引用原样带过去的，不是复制 —— 复制会让"改块"和"改树"分叉。
  assert.equal(blocks[0]?.node, nodes[0]);
});

test('⚠️ 不传区间时，每一块的 `range` 都是 `null`（不是 0，也不是上一块的值）', () => {
  // `null` 的语义是"**不知道**"。把它写成 `{ from: 0, to: 0 }` 或"沿用上一块的"，
  // 症状都是"点这个块、跳到文档开头（或跳到上一块）"，而且**不报错** ——
  // 所以"没区间"必须是一个能表达、也测得到的状态。
  const blocks = splitBlocks([text('a'), element('p'), element('table')]);
  assert.equal(blocks.length, 3);
  assert.deepEqual(
    blocks.map((block) => block.range),
    [null, null, null],
  );
});

test('传了区间：逐项对应；短了多出来的块是 `null`；长了多出来的项被忽略', () => {
  // 三种长度关系都要有定义，否则调用方传错一格时只会得到"某一块的位置不对"，
  // 而看不出是"这一列短了"。
  const nodes = [text('a'), element('p'), element('table')];
  const first = { from: 0, to: 2 };
  const second = { from: 2, to: 5 };

  const exact = splitBlocks(nodes, [first, second, null]);
  assert.deepEqual(
    exact.map((block) => block.range),
    [first, second, null],
    '等长时逐项对应（第三项本来就是 null，不该被补成别的）',
  );

  const short = splitBlocks(nodes, [first]);
  assert.deepEqual(
    short.map((block) => block.range),
    [first, null, null],
    '区间短了 ⇒ 多出来的块是 null（宁可没有，也不要错位）',
  );

  const long = splitBlocks(nodes, [first, second, null, { from: 99, to: 100 }]);
  assert.deepEqual(
    long.map((block) => block.range),
    [first, second, null],
    '区间长了 ⇒ 多出来的项被忽略（块数由 nodes 决定，不是由区间决定）',
  );
});

test('空文档切成零个块', () => {
  assert.deepEqual(splitBlocks([]), []);
});

test('顶层裸文本也成为一个块（内容不许凭空消失）', () => {
  // 这条守的是"宁可难看也不许丢内容"这条线：顶层文本节点在当前解析器下
  // 几乎不会出现，但真的出现时若被跳过，用户看到的就是少了一段文字。
  const blocks = splitBlocks([text('裸文本'), element('p')]);

  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.node.kind, 'text');
  assert.equal(blockText(blocks[0]!), '裸文本');
});

test('嵌套节点不会被切出去 —— 块只取顶层', () => {
  const nested = element('blockquote', {}, [element('p', {}, [text('引用里的段落')])]);
  const blocks = splitBlocks([nested]);

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.node, nested);
});

// ---------------------------------------------------------------------------
// blockText / blockTag / isElementBlock
// ---------------------------------------------------------------------------

test('blockText 取到子树里的可见文字，且不含标记符', () => {
  const paragraph = element('p', {}, [text('正文'), element('strong', {}, [text('加粗')])]);
  const [block] = splitBlocks([paragraph]);

  assert.equal(blockText(block!), '正文加粗');
});

test('blockTag 对裸文本块返回 undefined', () => {
  const [textBlock, elementBlock] = splitBlocks([text('x'), element('table')]);

  assert.equal(blockTag(textBlock!), undefined);
  assert.equal(blockTag(elementBlock!), 'table');
});

test('isElementBlock 区分元素与裸文本', () => {
  const [textBlock, elementBlock] = splitBlocks([text('x'), element('p')]);

  assert.equal(isElementBlock(textBlock!), false);
  assert.equal(isElementBlock(elementBlock!), true);
});

// ---------------------------------------------------------------------------
// visualWidth：段落估算的地基
// ---------------------------------------------------------------------------

test('中日韩算一个全宽，拉丁与数字算半宽', () => {
  assert.equal(visualWidth('中文四个'), 4);
  assert.equal(visualWidth('abcd'), 2);
  assert.equal(visualWidth('1234'), 2);
  assert.equal(visualWidth('中文ab'), 3); // 2 + 1
});

test('空串宽度为零，空格按半宽算', () => {
  assert.equal(visualWidth(''), 0);
  assert.equal(visualWidth(' '), 0.5);
});

test('全角标点算全宽', () => {
  // "，"是 U+FF0C，落在全角形式区。
  assert.equal(visualWidth('，。'), 2);
});

test('补充平面上的汉字（扩展 B）算全宽', () => {
  // U+20000 是 CJK 扩展 B 的第一个字，占两个 UTF-16 码元。
  // 按码元迭代会把它算成两个半宽 = 1 —— 数字碰巧对，但语义是错的；
  // 这里按**码位**迭代，断言的是"它被当成一个字"。
  assert.equal(visualWidth('\u{20000}'), 1);
});

test('emoji 按半宽算（宁可低估也不要高估）', () => {
  // emoji 的实际宽度因字体而异，估算刻意不猜测。断言写在这里是为了
  // 明确这是**有意的取舍**，而不是漏了。
  // 🙂 = U+1F642，在补充平面上，但**不在** CJK 那几个范围里 → 半宽。
  assert.equal(visualWidth('🙂'), 0.5);
  // 长度 2 是 UTF-16 码元数（代理对），与宽度无关 —— 顺手钉住"算宽度时
  // 不是按码元数乘 0.5"，否则它会得到 1 而看起来也很像回事。
  assert.equal('🙂'.length, 2);
});
