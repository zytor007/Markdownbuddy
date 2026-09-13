/**
 * 折叠策略的测试。
 *
 * 守验收点名的**阈值边界**，外加两条容易漏的不变量：
 * 账本要平（可见 + 隐藏 = 总数）、折叠只影响渲染（复制永远是全文）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lineCount } from '../block.ts';
import { copyText, FOLD_THRESHOLD, foldPlan, foldPlanFor } from './fold.ts';

// ---------------------------------------------------------------------------
// 阈值
// ---------------------------------------------------------------------------

test('阈值是 30，且是个正常的正整数', () => {
  assert.equal(FOLD_THRESHOLD, 30);
  assert.ok(Number.isInteger(FOLD_THRESHOLD) && FOLD_THRESHOLD > 0);
});

test('阈值边界：29 / 30 不折，31 折（严格大于，不是大于等于）', () => {
  // 验收点名的那一条。`>=` 与 `>` 在这里差一个块，而单看一个块"都说得过去"。
  assert.equal(foldPlan(FOLD_THRESHOLD - 1).foldable, false, '29 行不该折');
  assert.equal(foldPlan(FOLD_THRESHOLD).foldable, false, '恰好 30 行不该折');
  assert.equal(foldPlan(FOLD_THRESHOLD + 1).foldable, true, '31 行该折');
});

test('折叠状态下只看前 30 行，隐藏的是剩下的', () => {
  const plan = foldPlan(100);

  assert.equal(plan.foldable, true);
  assert.equal(plan.collapsed, true);
  assert.equal(plan.visibleLines, FOLD_THRESHOLD);
  assert.equal(plan.hiddenLines, 70);
  assert.equal(plan.totalLines, 100);
});

test('31 行折叠时只多藏一行（账本别算成总数）', () => {
  // 把 hiddenLines 写成 totalLines 的实现，这里会得到 31 而不是 1 ——
  // 症状是按钮上写着"还有 31 行"，点开只多出一行。
  const plan = foldPlan(31);

  assert.equal(plan.visibleLines, 30);
  assert.equal(plan.hiddenLines, 1);
});

test('不折叠的块没有"收起"状态', () => {
  const plan = foldPlan(10, { expanded: true });

  assert.equal(plan.foldable, false);
  // expanded 对不该折叠的块没有意义 —— 但也不能反过来把它变成"折叠"。
  assert.equal(plan.collapsed, false);
  assert.equal(plan.hiddenLines, 0);
  assert.equal(plan.visibleLines, 10);
});

test('手动展开后可见全文，但 foldable 仍为 true（按钮要留着，好收回去）', () => {
  const plan = foldPlan(100, { expanded: true });

  assert.equal(plan.foldable, true, '展开不等于"不需要折叠按钮"');
  assert.equal(plan.collapsed, false);
  assert.equal(plan.visibleLines, 100);
  assert.equal(plan.hiddenLines, 0);
});

// ---------------------------------------------------------------------------
// 账本不变量
// ---------------------------------------------------------------------------

test('账本永远平：可见 + 隐藏 = 总数', () => {
  for (let total = 0; total <= 200; total += 1) {
    for (const expanded of [false, true]) {
      const plan = foldPlan(total, { expanded });
      assert.equal(
        plan.visibleLines + plan.hiddenLines,
        plan.totalLines,
        `总 ${total} 行、expanded=${String(expanded)} 时账本不平`,
      );
    }
  }
});

test('账本里全是非负整数（不许漏出小数 / 负数 / NaN）', () => {
  for (let total = 0; total <= 120; total += 1) {
    const plan = foldPlan(total);
    for (const [key, value] of Object.entries(plan)) {
      if (typeof value !== 'number') {
        continue;
      }
      assert.ok(Number.isFinite(value) && Number.isInteger(value) && value >= 0, `${key} 坏了：${String(value)}`);
    }
  }
});

test('坏入参收敛成"不折叠"，而不是产出坏账本', () => {
  // 防御性：调用方算错时宁可"不折叠"，也不能让按钮文案里出现 NaN。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -1e9]) {
    const plan = foldPlan(bad);

    assert.equal(plan.foldable, false, `${String(bad)} 不该判成可折叠`);
    assert.equal(plan.totalLines, 0);
    assert.equal(plan.visibleLines, 0);
    assert.equal(plan.hiddenLines, 0);
    assert.equal(plan.collapsed, false);
  }
});

test('小数行数向下取整（30.9 仍算 30，不折）', () => {
  assert.equal(foldPlan(30.9).foldable, false, '向下取整后是 30，不该折');
  assert.equal(foldPlan(31.0).foldable, true);
  assert.ok(Number.isInteger(foldPlan(30.9).totalLines));
});

test('超大行数不炸、也不产坏值', () => {
  const plan = foldPlan(1e9);

  assert.equal(plan.foldable, true);
  assert.equal(plan.visibleLines, FOLD_THRESHOLD);
  assert.equal(plan.hiddenLines, 1e9 - FOLD_THRESHOLD);
  assert.ok(Number.isFinite(plan.hiddenLines));
});

// ---------------------------------------------------------------------------
// 从文本算
// ---------------------------------------------------------------------------

test('foldPlanFor 的行数口径与 lineCount 完全一致（含尾换行）', () => {
  // 两套口径分叉的症状是"估算说 31 行、折叠说 30 行"。
  const samples = ['', 'a', 'a\n', 'a\nb', 'a\nb\n', 'a\nb\nc\n', '中\n文\n'];
  for (const sample of samples) {
    assert.equal(
      foldPlanFor(sample).totalLines,
      lineCount(sample),
      `行数口径分叉：「${JSON.stringify(sample)}」`,
    );
  }
});

test('尾换行不算一行，所以 30 行代码写成 31 个换行结尾也不折', () => {
  const thirtyLines = `${Array.from({ length: 30 }, (_, index) => `line${String(index)}`).join('\n')}\n`;

  assert.equal(foldPlanFor(thirtyLines).totalLines, 30);
  assert.equal(foldPlanFor(thirtyLines).foldable, false);
});

test('空代码块算 1 行，不折', () => {
  const plan = foldPlanFor('');

  assert.equal(plan.totalLines, 1);
  assert.equal(plan.foldable, false);
});

// ---------------------------------------------------------------------------
// 折叠只是视图
// ---------------------------------------------------------------------------

test('复制永远是全文 —— 与折叠状态无关', () => {
  // "复制了可见部分"是个只在折叠状态下才复现的坑，所以单独钉一条。
  const source = Array.from({ length: 100 }, (_, index) => `line ${String(index)}`).join('\n');

  assert.equal(copyText(source), source, '复制必须原样给出全文');
  assert.equal(foldPlanFor(source).collapsed, true, '这条用例前提是它确实处于折叠状态');
  assert.ok(copyText(source).length > 0);
  assert.equal(copyText(source).split('\n').length, 100, '折叠状态下也不许少行');
});

test('折叠是纯函数：同样的入参永远给同样的账本', () => {
  const a = foldPlan(77);
  const b = foldPlan(77);

  assert.deepEqual(a, b);
});
