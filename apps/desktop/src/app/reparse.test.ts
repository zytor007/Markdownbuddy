/**
 * 重解析的增量（`app/reparse.ts`）—— T14 第七批，2026-10-27。
 *
 * 这一层是 `md-render` 的 `incremental/` 的**第一个生产消费者**。判据分两段：
 *
 * 1. **`changeBetween`**（第 1–7 条）：两份源码之间那一段连续替换。
 *    口径是"公共前后缀之外"，而它的**合同**只有一句话：**拼回去等于后者**。
 * 2. **`carryBlockTexts`**（第 8–14 条）：哪些块文字能照搬。
 *
 * ## 第 11 条是本文件的脑子
 *
 * 中间插一个段落时，后面那些块的**字节一个字都没变**、树可以照搬，但它们的
 * **序号整体后移**。按序号照搬 = 复用了**别人**的树，而且不报错（两边都是
 * 合法的树）。所以那条判据同时断言两件事：结果**对**，以及"按序号会**错**"——
 * 少了后半句，它就只是在证明一个碰巧成立的结论。
 *
 * ## 为什么"沿用值 = 重算值"要单独断言
 *
 * 第 10 / 11 条都用 `resolve()` 把 `carried` 填成最终那一列，再与**全量重算**
 * 逐项比。这一比同时挡两种坏法：沿用错了（拿到别的块的文字）、以及**一个都没
 * 沿用**（那样两边当然相等 —— 空转着变绿）。所以每条都另外断言 `reused` 非空。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  blockText,
  renderDocument,
  splitBlocks,
  type BlockRange,
} from '@markdownbuddy/md-render';

import { carryBlockTexts, changeBetween, moveBlockIndex, type NextRender, type RenderSnapshot } from './reparse.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 上一份渲染的四样（就是 `renderOf` 会存下来的那几列）。 */
function snapshotOf(markdown: string): RenderSnapshot {
  const doc = renderDocument(markdown);
  const blocks = splitBlocks(doc.nodes, doc.blockRanges);
  return {
    text: markdown,
    ranges: doc.blockRanges,
    globals: doc.globalInputs,
    blockTexts: blocks.map((block) => blockText(block)),
  };
}

/** 新解析的那一半。 */
function nextOf(markdown: string): NextRender {
  const doc = renderDocument(markdown);
  return {
    text: markdown,
    ranges: doc.blockRanges,
    globals: doc.globalInputs,
    blockCount: doc.nodes.length,
  };
}

/** 全量重算的那一列 —— 判据的**基准**。 */
function fullBlockTexts(markdown: string): readonly string[] {
  const doc = renderDocument(markdown);
  return splitBlocks(doc.nodes, doc.blockRanges).map((block) => blockText(block));
}

/** 按 store 的填法把 `carried` 补成最终那一列。 */
function resolve(carried: readonly (string | null)[], markdown: string): readonly string[] {
  const doc = renderDocument(markdown);
  const blocks = splitBlocks(doc.nodes, doc.blockRanges);
  return blocks.map((block, at) => carried[at] ?? blockText(block));
}

function rangesOf(markdown: string): readonly (BlockRange | null)[] {
  return renderDocument(markdown).blockRanges;
}


// ---------------------------------------------------------------------------
// 1–7：changeBetween
// ---------------------------------------------------------------------------

test('`changeBetween`：两份源码相同 ⇒ `null`（**不**造一个零长变更）', () => {
  assert.equal(changeBetween('甲\n\n乙\n', '甲\n\n乙\n'), null);
  assert.equal(changeBetween('', ''), null);
});

test('`changeBetween`：末尾纯插入 ⇒ `from === to === 旧长`', () => {
  const before = '甲\n';
  const after = '甲\n\n乙\n';
  const change = changeBetween(before, after);
  // `'甲\n'` 2 个码元 → `'甲\n\n乙\n'` 5 个 ⇒ 末尾插进来 3 个。
  assert.deepEqual(change, { from: before.length, to: before.length, insertedLength: 3 });
});

test('`changeBetween`：开头纯插入 ⇒ `{0, 0, 新长 − 旧长}`', () => {
  const before = '乙\n';
  const after = '甲\n\n乙\n';
  // 后缀 `'乙\n'` 两个码元整体共用 ⇒ 插进来的正好是前面那 3 个。
  assert.deepEqual(changeBetween(before, after), { from: 0, to: 0, insertedLength: 3 });
});

test('`changeBetween`：中间纯删除 ⇒ `insertedLength` 是 0，`to > from`', () => {
  const change = changeBetween('甲\n\n乙\n', '甲\n乙\n');
  assert.deepEqual(change, { from: 2, to: 3, insertedLength: 0 });
});

test('`changeBetween`：等长替换 ⇒ `delta` 是 0（**不等于**"没变"）', () => {
  const change = changeBetween('甲\n\n乙\n', '甲\n\n丙\n');
  assert.deepEqual(change, { from: 3, to: 4, insertedLength: 1 });
  // 这条是第四批那个坑的同一件事：`delta === 0` 与"什么都没改"是两回事。
  assert.equal(change!.insertedLength - (change!.to - change!.from), 0);
});

test('`changeBetween`：前后缀**不许重叠**（`😀` → `😀😀` 不越界）', () => {
  const change = changeBetween('😀', '😀😀');
  // 公共前缀是整整一个 emoji（两个码元）⇒ 后面没有可共用的后缀了。
  assert.deepEqual(change, { from: 2, to: 2, insertedLength: 2 });
  assert.ok(change!.from <= change!.to, '`from` 不许跑到 `to` 右边（那会当场抛）');
});

test('⚠️ `changeBetween`：合同只有一条 —— **拼回去等于后者**（含代理对边界）', () => {
  // 边界可能落在代理对中间（`'a😀b'` → `'a😁b'` 实测是 `{2,3}`），所以这里
  // **不**断言"边界在码点边界上"，只断言那条真正的合同。
  const cases: readonly (readonly [string, string])[] = [
    ['甲\n\n乙\n', '甲\n\n乙\n丙\n'],
    ['甲\n\n乙\n', '乙\n'],
    ['a😀b', 'a😁b'],
    ['😀', '😀😀'],
    ['', '整篇都是新的\n'],
    ['整篇都不要了\n', ''],
    ['abc', 'axc'],
  ];

  for (const [before, after] of cases) {
    const change = changeBetween(before, after);
    assert.ok(change !== null, `${JSON.stringify(before)} → ${JSON.stringify(after)} 应当有变更`);
    const rebuilt =
      before.slice(0, change.from) +
      after.slice(change.from, change.from + change.insertedLength) +
      before.slice(change.to);
    assert.equal(rebuilt, after, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  }
});

// ---------------------------------------------------------------------------
// 8–14：carryBlockTexts
// ---------------------------------------------------------------------------

test('`carryBlockTexts`：第一次渲染 ⇒ `fresh`，一格都不沿用', () => {
  const next = nextOf('甲\n\n乙\n');
  const decision = carryBlockTexts(null, next);

  assert.equal(decision.kind, 'fresh');
  assert.deepEqual(decision.carried, [null, null]);
});

test('`carryBlockTexts`：两份源码逐字节相同 ⇒ 整列照搬', () => {
  const markdown = '甲\n\n乙\n\n丙\n';
  const decision = carryBlockTexts(snapshotOf(markdown), nextOf(markdown));

  assert.equal(decision.kind, 'identical');
  assert.deepEqual(decision.reused, [0, 1, 2]);
  assert.deepEqual(decision.carried, ['甲', '乙', '丙']);
});

test('`carryBlockTexts`：改一个字 ⇒ 只重算被碰到的那一块，其余沿用且**值相等**', () => {
  const before = '甲\n\n乙\n\n丙\n';
  const after = '甲\n\n乙\n\n丁\n'; // 只改第三块的一个字
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(decision.kind, 'planned');
  assert.deepEqual(decision.reused, [0, 1], '前两块沿用，第三块重算');
  assert.equal(decision.carried[2], null, '被碰到的那一块必须重算');
  assert.deepEqual(resolve(decision.carried, after), fullBlockTexts(after), '沿用值必须等于重算值');
});

test('⚠️ `carryBlockTexts`：中间插一块 ⇒ 后面的块按**区间**认回来（不是按序号）', () => {
  // 本文件的脑子。按序号照搬会得到 `carried[1] = '乙'`（其实第 1 块是"新段落"），
  // 而那件事**不报错** —— 两边都是合法的文字。
  const before = '甲\n\n乙\n\n丙\n';
  const after = '甲\n\n新段落\n\n乙\n\n丙\n';
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(decision.kind, 'planned');
  // ⚠️ 实测两件事，都不是我原来猜的那样：
  // ① 插入点落在**"乙"的起点**上（公共前缀把那个空行吃掉了）⇒ 零长插入按
  //    `mapChange` 的规矩"两侧都算碰到" ⇒ **乙 被保守地算作被碰到**（不沿用）；
  // ② "甲"与"丙"照样可复用 —— 丙 在新文档里是**第 3 块**，不是第 2 块。
  assert.deepEqual(decision.reused, [0, 3], '甲仍是第 0 块；丙变成第 3 块');
  assert.deepEqual(decision.carried, ['甲', null, null, '丙']);
  // 按序号会是 `['甲', '乙', '丙', null]` —— 第 1 格挂的是"乙"，而那里是"新段落"。
  assert.notDeepEqual(decision.carried[1], '乙', '按序号照搬就是这个错');
  assert.deepEqual(resolve(decision.carried, after), fullBlockTexts(after));
});

test('`carryBlockTexts`：全局输入变了 ⇒ 谁都不沿用（哪怕字节一个字没动）', () => {
  const before = '甲\n\n见 [k]\n';
  const after = '甲\n\n[k]: http://a\n\n见 [k]\n'; // 在空行里加一条定义
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(decision.kind, 'planned');
  assert.equal(decision.plan.globalsEqual, false);
  assert.deepEqual(decision.plan.differing, ['references']);
  assert.deepEqual(decision.reused, [], '链接地址换了 ⇒ 文字可能跟着换，一个都不许沿用');
});

test('`carryBlockTexts`：区间是 `null` 的块（脚注区）永远不沿用', () => {
  const before = '甲[^a]\n\n乙\n\n[^a]: 注\n';
  const after = '甲[^a]\n\n乙\n\n[^a]: 改\n'; // 改的是脚注定义体
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(decision.kind, 'planned');
  const footnoteAt = rangesOf(before).findIndex((range) => range === null);
  assert.ok(footnoteAt >= 0, '前提：脚注区的区间是 `null`');
  assert.equal(decision.carried[footnoteAt], null, '问不出"字节变没变"的块必须重算');
  assert.deepEqual(resolve(decision.carried, after), fullBlockTexts(after));
});

test('⚠️ `carryBlockTexts`：脚注编号变了 ⇒ **字节没变的那一块**也不许沿用', () => {
  // 这条是本文件唯一一条"全局输入变了、而**可见文字真的跟着变**"的判据。
  //
  // 上面那条（改引用定义地址）分不开这件事：`见 [k]` 的可见文字是"见 k"，
  // 地址换了文字不变 ⇒ 把 `staleByGlobals` 里的块也照搬，结果**照样对**。
  // 脚注编号不一样：`乙[^b]` 的可见文字是"乙2"，前面那个引用块没了就变"乙1"，
  // 而它的**字节一个字都没动**。
  //
  // ⚠️ 夹具试了三版才立住，三版都记在这里（这条判据太容易测成别的东西）：
  // ① **在"乙"前面插一个引用块**：插入点正好落在"乙"的起点 ⇒ 按零长插入的规矩
  //    "乙"被保守地算作被碰到 ⇒ 它进 `touched`、根本不进 `staleByGlobals`；
  // ② **删掉中间那个引用块**：`changeBetween` 的公共后缀只剩末尾那个 `\n`，
  //    删除区间一路吃到"乙"的中间 ⇒ "乙"同样被算作被碰到（实测 `touched [1,2]`）；
  // ③ 最终用的这一版：**删掉最前面那个引用块**。`change` 是 `{0,7,0}`，正好是
  //    `'甲[^a]\n\n'` 那 7 个码元，删除区间的右端点落在"乙"的起点上但**不跨进去**
  //    ⇒ `touched [0]`，"乙"干干净净地进了 `staleByGlobals`。
  const before = '甲[^a]\n\n乙[^b]\n\n[^a]: 注\n\n[^b]: 注二\n';
  const after = '乙[^b]\n\n[^a]: 注\n\n[^b]: 注二\n';
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(decision.kind, 'planned');
  // 定义一条没动，动的是**引用表**：`[a, b]` → `[b]`。
  assert.deepEqual(decision.plan.differing, ['footnoteRefs']);
  assert.deepEqual(decision.plan.touched, [0], '只有被删掉的那一块被碰到');
  assert.deepEqual(decision.plan.staleByGlobals, [1], '乙[^b] 字节没变，但编号跟着变了');

  const texts = fullBlockTexts(after);
  assert.ok(texts.includes('乙1'), '前提：编号真的从 2 变回 1 了');
  assert.ok(!decision.carried.includes('乙2'), '照搬旧文字就是"乙2" —— 那是个错的编号');
  assert.equal(decision.carried[0], null, '它在新文档里是第 0 块，必须重算');
  assert.deepEqual(resolve(decision.carried, after), texts);
});

// ---------------------------------------------------------------------------
// 15–18：`sources` / `moveBlockIndex`（T14 第八批）
// ---------------------------------------------------------------------------
//
// 这一组钉的是"装块号的字段跟着重解析换坐标系"。`carried` 只回答"文字能不能
// 照搬"，而**查找命中**记的是块号 —— 中间插一段之后旧块号在新文档里仍然是
// 合法下标，只是指向了别的块。

test('`sources` 与 `carried` **同口径**（三种来源各一次，外加逐格交叉断言）', () => {
  // ① 没有上一份
  const fresh = carryBlockTexts(null, nextOf('甲\n\n乙\n'));
  assert.equal(fresh.kind, 'fresh');
  assert.deepEqual(fresh.sources, [null, null]);

  // ② 逐字节相同 ⇒ 第 at 块还是第 at 块
  const same = carryBlockTexts(snapshotOf('甲\n\n乙\n'), nextOf('甲\n\n乙\n'));
  assert.equal(same.kind, 'identical');
  assert.deepEqual(same.sources, [0, 1]);

  // ③ 算过映射
  const planned = carryBlockTexts(snapshotOf('甲\n\n乙\n'), nextOf('甲\n\n丙\n'));
  assert.equal(planned.kind, 'planned');

  // ⚠️ 两列**不许分家**：`sources[at] !== null` 必须 ⟺ `carried[at] !== null`。
  // 分开算的症状是"文字沿用了、块号没跟过去" —— 高亮画在别的块上，不报错。
  for (const decision of [fresh, same, planned]) {
    assert.equal(
      decision.sources.length,
      decision.carried.length,
      '两列必须等长（都与新块数一致）',
    );
    decision.carried.forEach((text, at) => {
      assert.equal(
        decision.sources[at] === null,
        text === null,
        `第 ${String(at)} 格：sources 与 carried 必须同时为 null 或同时非 null`,
      );
    });
  }
});

test('⚠️ `moveBlockIndex`：中间插一块 ⇒ 按**区间**搬到新块号（按序号会错）', () => {
  // 与第 11 条同一份夹具：旧块 2（丙）在新文档里是**第 3 块**。
  const before = '甲\n\n乙\n\n丙\n';
  const after = '甲\n\n新段落\n\n乙\n\n丙\n';
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(moveBlockIndex(2, decision.sources), 3, '丙从旧第 2 块搬到新第 3 块');
  // ⚠️ 按序号照搬会得到 2 —— 而新文档的第 2 块是"新段落"。这一句是这条判据的
  // 全部价值：**结果对**与"按序号会**错**"必须一起断言。
  assert.notEqual(moveBlockIndex(2, decision.sources), 2, '按序号搬就是搬到"新段落"上');
  // "乙"被零长插入保守地算作碰到 ⇒ 认不回来（第 11 条实测过）。
  assert.equal(moveBlockIndex(1, decision.sources), null);
});

test('`moveBlockIndex`：那一块自己变了 ⇒ 认不回来（不许拿别人的块顶替）', () => {
  const before = '甲\n\n乙\n\n丙\n';
  const after = '甲\n\n乙\n\n丁\n'; // 只改第三块
  const decision = carryBlockTexts(snapshotOf(before), nextOf(after));

  assert.equal(moveBlockIndex(0, decision.sources), 0, '前两块没动');
  assert.equal(moveBlockIndex(1, decision.sources), 1);
  assert.equal(moveBlockIndex(2, decision.sources), null, '被改到的那一块自己认不回来');
  // 越界的旧块号也只是"认不回来"，不抛 —— 调用方拿到的永远是 `number | null`。
  assert.equal(moveBlockIndex(9, decision.sources), null);
});

test('`moveBlockIndex`：文本逐字节相同 ⇒ 恒等（去抖窗口里"打字又撤销"）', () => {
  const markdown = '甲\n\n乙\n\n丙\n';
  const decision = carryBlockTexts(snapshotOf(markdown), nextOf(markdown));

  assert.equal(decision.kind, 'identical');
  assert.deepEqual(decision.sources, [0, 1, 2]);
  assert.equal(moveBlockIndex(2, decision.sources), 2);
  // 第一次渲染没有上一份 ⇒ 谁都不认，`sources` 全是 `null`。
  assert.equal(moveBlockIndex(0, carryBlockTexts(null, nextOf(markdown)).sources), null);
});
