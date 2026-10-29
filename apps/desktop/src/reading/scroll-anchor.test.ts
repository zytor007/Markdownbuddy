/**
 * 视口锚点的测试（T14 第十批）。
 *
 * 这一层是纯算术，所以判据全部能在裸 Node 里跑 —— 不需要 DOM，也不需要虚拟化
 * 控制器（要的只是它的高度模型，而那个本身就是纯数据）。
 *
 * 钉的七件事：
 *
 * 1. **块边界的归属**：恰好落在第 0 块末尾的偏移算第 1 块的 `offset = 0`。
 *    这与 `HeightModel.blockAt` 的半开区间一致；两处不一致的症状是锚点每过
 *    一轮重解析就往下漂一格，而每一轮都"看起来正常"。
 * 2. **负数夹到 0**，不是"交回 null"。滚过顶（橡皮筋）之后 `contentTop` 会短暂
 *    为负，那时用户看的就是第一块。
 * 3. **超出末尾夹到最后一块**，不是"交回 null" —— 见模块头注那段：读到底部的
 *    用户不该被送回顶部。
 * 4. **往返恒等**：`contentTopOfAnchor(m, scrollAnchorAt(m, x)) === x`。
 * 5. **越界块号交 `null`**，不夹取。块号来自外面（`sources` 平移的结果），
 *    编一个合法值出来会让视口停在一个没人要的位置上，而且不报错。
 * 6. **平移时块内偏移原样带过去** —— 依据是"认得回来 ⇒ 那一块字节没变"，
 *    见模块头注。这条判据同时钉住"块号真的换了"与"偏移真的没动"。
 * 7. **`sources` 全 `null`（换了一份文档）⇒ 锚点作废**。这条是"两列同口径"
 *    的红利，也是调用方**不需要**判断"是不是同一份文档"的原因。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHeightModel } from '@markdownbuddy/md-render';

import {
  contentTopOfAnchor,
  moveScrollAnchor,
  resolveScrollRestore,
  scrollAnchorAt,
  type ScrollAnchor,
} from './scroll-anchor.ts';

/** 三块，高 10 / 20 / 30 —— 块边界正好落在 0 / 10 / 30 / 60。 */
function model(): ReturnType<typeof createHeightModel> {
  return createHeightModel([10, 20, 30]);
}

test('scrollAnchorAt：块内偏移按块顶边算，块号按半开区间归', () => {
  assert.deepEqual(scrollAnchorAt(model(), 0), { block: 0, offset: 0 });
  assert.deepEqual(scrollAnchorAt(model(), 5), { block: 0, offset: 5 });

  // ⚠️ 恰好落在第 0 块末尾（10）算**第 1 块的开头**，不是"第 0 块的末尾"。
  // 写成 `{block: 0, offset: 10}` 也"看起来对"（往返同样给 10），但它与
  // `blockAt` 的语义分叉了 —— 两处不一致时，锚点会一轮一轮往下漂。
  assert.deepEqual(scrollAnchorAt(model(), 10), { block: 1, offset: 0 });

  assert.deepEqual(scrollAnchorAt(model(), 15), { block: 1, offset: 5 });
  assert.deepEqual(scrollAnchorAt(model(), 30), { block: 2, offset: 0 });
  assert.deepEqual(scrollAnchorAt(model(), 45), { block: 2, offset: 15 });
});

test('scrollAnchorAt：负数夹到第一块的开头（滚过顶时用户看的就是第一块）', () => {
  assert.deepEqual(scrollAnchorAt(model(), -7), { block: 0, offset: 0 });
  assert.deepEqual(scrollAnchorAt(model(), -0.5), { block: 0, offset: 0 });
});

test('⚠️ scrollAnchorAt：超出末尾夹到**最后一块**，不是交回 null', () => {
  // 读到底部时 `contentTop` 一定大于 `total()`：下面还有内边距，而
  // `scrollHeight - clientHeight` 把那一截也算进去了。交 `null` 的症状是
  // "读到最底部的用户，重解析一次就被送回顶部"。
  assert.deepEqual(scrollAnchorAt(model(), 60), { block: 2, offset: 30 }, '整篇末尾');
  assert.deepEqual(scrollAnchorAt(model(), 100), { block: 2, offset: 70 }, '底部那一段内边距');
});

test('scrollAnchorAt：空文档没有"第几块"这回事 ⇒ null', () => {
  assert.equal(scrollAnchorAt(createHeightModel([]), 0), null);
  assert.equal(scrollAnchorAt(createHeightModel([]), 42), null);
});

test('⚠️ scrollAnchorAt：非有限数 ⇒ null（夹成 0 比不记更糟）', () => {
  // 来源只有一处：容器还没量过尺寸时 `clientHeight` / `scrollTop` 可能是 NaN。
  // 那时夹成 0 会在下一次重解析把用户送回顶部 —— 而不记只是"这次不恢复"。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(scrollAnchorAt(model(), bad), null, `${String(bad)} 不该被当成一个位置`);
  }
});

test('⚠️ 往返恒等：锚点翻回去必须回到同一个内容坐标', () => {
  const m = model();
  // 覆盖：块首、块中、块边界、超出末尾、负数（负数夹到 0 ⇒ 回来是 0，不是原值）。
  for (const contentTop of [0, 3, 10, 29.5, 30, 45, 60, 100]) {
    const anchor = scrollAnchorAt(m, contentTop);
    assert.notEqual(anchor, null, `${String(contentTop)} 该读得出锚点`);
    assert.equal(
      contentTopOfAnchor(m, anchor as ScrollAnchor),
      contentTop,
      `${String(contentTop)} 往返之后变了 —— 锚点每过一轮就漂一次`,
    );
  }

  // 负数那一支**不**恒等，而是夹到 0：那不是"漂"，是"滚过顶之后按顶部算"。
  const clamped = scrollAnchorAt(m, -7) as ScrollAnchor;
  assert.equal(contentTopOfAnchor(m, clamped), 0);
});

test('contentTopOfAnchor：越界块号交 null，不夹取', () => {
  const m = model();
  for (const block of [-1, 3, 1.5, Number.NaN]) {
    assert.equal(
      contentTopOfAnchor(m, { block, offset: 0 }),
      null,
      `块号 ${String(block)} 不该被编成一个合法位置`,
    );
  }

  // 反向：合法的边界值要给得出数（免得上面那几条靠"永远交 null"过关）。
  assert.equal(contentTopOfAnchor(m, { block: 0, offset: 0 }), 0);
  assert.equal(contentTopOfAnchor(m, { block: 2, offset: 30 }), 60);
});

test('contentTopOfAnchor：非有限偏移交 null（它会一路传成 NaN 的 scrollTop）', () => {
  const m = model();
  for (const offset of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(contentTopOfAnchor(m, { block: 1, offset }), null);
  }
});

test('⚠️ moveScrollAnchor：块号跟着 `sources` 换，块内偏移**原样带过去**', () => {
  // 旧文档三块，新文档在**最前面**插了一块 ⇒ 旧 1 块变新 2 块。
  // `sources` 是"新 → 旧"，所以新 2 块那格写 1。
  const sources: readonly (number | null)[] = [null, null, 1, 2];

  assert.deepEqual(
    moveScrollAnchor({ block: 1, offset: 7 }, sources),
    { block: 2, offset: 7 },
    '块号换了、偏移没换 —— 偏移能照搬的依据是"那一块字节没变"',
  );

  // 旧 2 块 ⇒ 新 3 块。**按序号照搬**（`block: 1` 不动）会停在一个别人的块上，
  // 而且不报错，因为 1 在新文档里也是合法下标。
  assert.deepEqual(moveScrollAnchor({ block: 2, offset: 0 }, sources), { block: 3, offset: 0 });

  // 旧 0 块在新文档里认不回来（它自己变了 / 被合并了）⇒ 交 null。
  assert.equal(moveScrollAnchor({ block: 0, offset: 12 }, sources), null);
});

test('⚠️ moveScrollAnchor：`sources` 全 null（换了一份文档）⇒ 锚点作废', () => {
  // `kind: 'fresh'` 的 `sources` 就是这一列。于是调用方**不需要**再问
  // "这是不是同一份文档" —— 换文档必然走 `fresh`，这里恒交 `null`。
  const fresh: readonly (number | null)[] = [null, null, null];
  for (const block of [0, 1, 2]) {
    assert.equal(moveScrollAnchor({ block, offset: 5 }, fresh), null);
  }
});

test('读的是**活的**模型：回填实测高度之后位置跟着走', () => {
  const m = model();
  const before = scrollAnchorAt(m, 15) as ScrollAnchor;
  assert.equal(before.block, 1);

  // 第 0 块实测比估算高得多 ⇒ 15 落到第 0 块内部了。
  m.measure(0, 100);

  const after = scrollAnchorAt(m, 15) as ScrollAnchor;
  assert.deepEqual(after, { block: 0, offset: 15 }, '模型变了，锚点必须跟着变');

  // 反向也钉住：同一个**锚点**在新模型上给出**不同**的内容坐标 —— 这正是
  // "重解析后要按锚点恢复、而不是按像素"的理由。
  assert.equal(contentTopOfAnchor(m, before), 105, '旧锚点在新模型上换了位置');
});

test('⚠️ resolveScrollRestore：`restoreTo` 非空时锚点**让路**（比例恢复优先）', () => {
  // 切标签 / 打开文档时两条路都会想动 `scrollTop`。锚点那条**后**跑（effect 3.5
  // 排在 effect 3 之后），不让路就是"锚点覆盖比例恢复" —— 症状是"切回来位置
  // 差一点"，而没人会想到是重解析那条路干的。
  const sources: readonly (number | null)[] = [null, 0];
  assert.equal(
    resolveScrollRestore({ block: 0, offset: 5 }, sources, 0.42),
    null,
    '有比例要恢复时，锚点一个像素都不许动',
  );

  // 反向：`restoreTo` 为 `null` 时同一组输入必须给出平移结果（免得上面那条
  // 靠"永远交 null"过关）。
  assert.deepEqual(resolveScrollRestore({ block: 0, offset: 5 }, sources, null), {
    block: 1,
    offset: 5,
  });
});

test('resolveScrollRestore：没有锚点 / 认不回来 ⇒ null（两种情况各自独立成立）', () => {
  const sources: readonly (number | null)[] = [null, 0];

  assert.equal(resolveScrollRestore(null, sources, null), null, '没有上一份');

  // ⚠️ 这一条与上一条的"没有锚点"是**两件不同的事**：这里锚点在、`restoreTo`
  // 也为空，但那一块在新文档里认不回来（它自己变了 / 被合并了）。
  assert.equal(
    resolveScrollRestore({ block: 1, offset: 5 }, sources, null),
    null,
    '那一块认不回来 ⇒ 不恢复（按像素留着）',
  );
});
