/**
 * 导出路由决策层的判据（快档那批）。
 *
 * 钉三件事：
 *
 * 1. **PDF + 快 → 打印**：这是快档存在的理由。判据写成 deepEqual 整个 plan，
 *    不是 `kind === 'print'` 一个字段 —— 路由多带一个字段也算分叉。
 * 2. **Typst 路由永不带 fast**：穷举所有（格式 × 档位）组合，凡是 typst 路由，
 *    档位必须在 `TEMPLATE_TIERS` 里。类型上已经保证了这件事，这条判据防的是
 *    有人把 `ExportPlan.tier` 放宽回 `TemplateTier`。
 * 3. **全函数**：每个组合都有路由，没有 throw、没有 undefined。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TEMPLATE_TIERS, type TemplateTier } from '@markdownbuddy/md-export';

import type { ExportFormat } from '../ipc/types.ts';
import { planExport, selectExportTarget } from './route.ts';

const FORMATS: readonly ExportFormat[] = ['html', 'typst', 'pdf'];
const TIERS: readonly TemplateTier[] = [...TEMPLATE_TIERS, 'fast'];

test('HTML 不看档位 —— 三档都走 HTML 路', () => {
  for (const tier of TIERS) {
    assert.deepEqual(planExport('html', tier), { kind: 'html' }, `html+${tier} 不该受档位影响`);
  }
});

test('PDF + 快 → 浏览器打印（快档存在的理由）', () => {
  assert.deepEqual(planExport('pdf', 'fast'), { kind: 'print' });
});

test('快档直接交给系统打印，不会先弹出文件保存框', async () => {
  assert.deepEqual(
    await selectExportTarget(planExport('pdf', 'fast'), () => assert.fail('unexpected file picker')),
    { kind: 'print' },
  );
});

test('文件导出采用选中的路径，取消选择会终止该次导出', async () => {
  for (const format of FORMATS) {
    const plan = planExport(format, 'fine');
    assert.deepEqual(await selectExportTarget(plan, async () => '/export'), { ...plan, outputPath: '/export' });
    assert.equal(await selectExportTarget(plan, async () => null), null);
  }
});

test('PDF + 好/精 仍走 Typst 编译，pdf=true', () => {
  assert.deepEqual(planExport('pdf', 'good'), { kind: 'typst', tier: 'good', pdf: true });
  assert.deepEqual(planExport('pdf', 'fine'), { kind: 'typst', tier: 'fine', pdf: true });
});

test('Typst + 好/精 出 .typ 源码，pdf=false', () => {
  assert.deepEqual(planExport('typst', 'good'), { kind: 'typst', tier: 'good', pdf: false });
  assert.deepEqual(planExport('typst', 'fine'), { kind: 'typst', tier: 'fine', pdf: false });
});

test('Typst + 快：面板给不出这个组合；真到了落回好档（全函数，不抛异常）', () => {
  assert.deepEqual(planExport('typst', 'fast'), { kind: 'typst', tier: 'good', pdf: false });
});

test('⚠️ 穷举：每个（格式 × 档位）都有路由，且 typst 路由的档位必在 TEMPLATE_TIERS 里', () => {
  for (const format of FORMATS) {
    for (const tier of TIERS) {
      const plan = planExport(format, tier);
      if (plan.kind === 'typst') {
        assert.ok(
          TEMPLATE_TIERS.includes(plan.tier),
          `${format}+${tier} 把 fast 漏进了 Typst 路由`,
        );
      }
    }
  }
});
