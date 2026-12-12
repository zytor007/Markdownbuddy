#!/usr/bin/env node
/**
 * `check-notice-obligations.mjs` 的语义测试。
 *
 *     node --test tools/
 *
 * 这道门禁守的是一条"**失效时什么都没发生**"的义务（Apache-2.0 §4(d) / MIT 的
 * 版权声明要求）。所以它的测试重点在两侧：
 *
 * * **不漏**：带 `NOTICE` 的包没被照录时必须红（含"记了 A 就以为顶替了 B"那种）；
 * * **不误报**：正文里的普通词（`Apache-2.0` / `Third-party` / `2017-2026`）
 *   不许被当成包名 —— 一份满是误报的警告等于没有警告，实测第一版就报了 8 个。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { audit, cargoPackageNames, findNoticeHolders, mentionsPackage } from './check-notice-obligations.mjs';

// ── mentionsPackage：词边界 ────────────────────────────────────────────────

test('mentionsPackage：`es-toolkit@1.52.0` 这种写法算提到', () => {
  assert.equal(mentionsPackage('   es-toolkit@1.52.0 — MIT', 'es-toolkit'), true);
  assert.equal(mentionsPackage('echarts\n', 'echarts'), true, '行首也要认');
  assert.equal(mentionsPackage('（echarts）', 'echarts'), true, '中文括号也要认');
});

test('mentionsPackage：**不许**被更长的名字满足（记了 A 不等于记了 B）', () => {
  // 裸 `includes` 会在这里判 true —— 于是"NOTICE 里写了 es-toolkit-compat"
  // 就能顶替 es-toolkit，而那是真漏记。
  assert.equal(mentionsPackage('es-toolkit-compat@1.0.0', 'es-toolkit'), false);
  assert.equal(mentionsPackage('my-es-toolkit', 'es-toolkit'), false);
  assert.equal(mentionsPackage('@scope/es-toolkit', 'es-toolkit'), false);
});

test('mentionsPackage：名字里的正则元字符要转义（否则 `+` 会变成量词）', () => {
  assert.equal(mentionsPackage('foo+bar 在这里', 'foo+bar'), true);
  assert.equal(mentionsPackage('fooooo 在这里', 'foo+bar'), false);
});

// ── findNoticeHolders：扫依赖树 ────────────────────────────────────────────

/**
 * 在临时目录里造一棵 pnpm 形状的依赖树。
 *
 * ⚠️ key 是 **`.pnpm` 的目录名**，不是包名 —— pnpm 会把 scope 里的 `/` 编码成 `+`
 * （`@scope/thing` → `@scope+thing@1.0.0`）。这里第一版把它写成了 `@scope/thing@1.0.0`，
 * 于是那条用例红在**夹具**上（多出来的一层目录让扫描器找不到 `node_modules`），
 * 看起来却像实现有问题。
 *
 * @param packages `{ '<.pnpm 目录名>': { name, version, license, notices } }`
 */
function fakeTree(packages) {
  const root = mkdtempSync(join(tmpdir(), 'mb-notice-'));
  for (const [id, pkg] of Object.entries(packages)) {
    const dir = join(root, 'node_modules', '.pnpm', id, 'node_modules', pkg.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, license: pkg.license }));
    for (const notice of pkg.notices ?? []) writeFileSync(join(dir, notice), '原文');
  }
  return root;
}

test('findNoticeHolders：找出带 NOTICE 的包（含 @scope 那种）', () => {
  const root = fakeTree({
    'echarts@6.1.0': { name: 'echarts', version: '6.1.0', license: 'Apache-2.0', notices: ['NOTICE'] },
    '@scope+thing@1.0.0': { name: '@scope/thing', version: '1.0.0', license: 'MIT', notices: ['NOTICE.md'] },
  });

  const holders = findNoticeHolders(root);
  assert.deepEqual([...holders.keys()].sort(), ['@scope/thing@1.0.0', 'echarts@6.1.0']);
  assert.equal(holders.get('echarts@6.1.0').license, 'Apache-2.0');
});

test('findNoticeHolders：没有 NOTICE 的包不算（否则整棵树都会进来）', () => {
  const root = fakeTree({
    'plain@1.0.0': { name: 'plain', version: '1.0.0', license: 'MIT' },
    'has-notice@1.0.0': { name: 'has-notice', version: '1.0.0', license: 'MIT', notices: ['NOTICE'] },
  });

  assert.deepEqual([...findNoticeHolders(root).keys()], ['has-notice@1.0.0']);
});

test('findNoticeHolders：依赖树不存在时交回空表（不抛）', () => {
  const root = mkdtempSync(join(tmpdir(), 'mb-empty-'));
  assert.equal(findNoticeHolders(root).size, 0);
});

// ── audit：核心判据 ────────────────────────────────────────────────────────

const HOLDERS = new Map([
  ['echarts@6.1.0', { name: 'echarts', version: '6.1.0', license: 'Apache-2.0', notices: ['NOTICE'] }],
  ['es-toolkit@1.52.0', { name: 'es-toolkit', version: '1.52.0', license: 'MIT', notices: ['NOTICE'] }],
]);

test('audit：两个包都照录了 → 没有缺失（先断言这条，否则下面那些"缺了会红"会失真）', () => {
  const report = audit(HOLDERS, 'Apache ECharts 见 echarts@6.1.0\nes-toolkit@1.52.0 的 Lodash 声明');
  assert.deepEqual(report.missing, [], '健康情形不该报缺失');
});

test('audit：漏了一个 → 点名是哪个', () => {
  const report = audit(HOLDERS, '只写了 echarts@6.1.0');
  assert.deepEqual(report.missing, ['es-toolkit@1.52.0']);
});

test('audit：**反向断言** —— 正文里的普通词不许被当成"树里没有的包名"', () => {
  // 这三类都实测误报过。全小写 + 含连字符 + 至少一个字母，三条一起才把它们排掉。
  const report = audit(
    HOLDERS,
    [
      'echarts@6.1.0',
      'es-toolkit@1.52.0',
      'Apache-2.0 与 MIT',
      'Copyleft-style components',
      'Third-party notices',
      '2017-2026 The Apache Software Foundation',
      'LICENSE-MIT / LICENSE-APACHE',
    ].join('\n'),
  );

  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.orphaned, [], `误报成了包名：${report.orphaned.join('、')}`);
});

test('audit：确实提到过、但树里已经没有了的小写名字 → 进 orphaned（只警告）', () => {
  const report = audit(HOLDERS, 'echarts@6.1.0\nes-toolkit@1.52.0\nold-helper@0.1.0 已经不用了');
  assert.deepEqual(report.orphaned, ['old-helper']);
});

test('Cargo.lock：读取其他包清单时忽略非 package 段和重复版本', () => {
  const names = cargoPackageNames([
    'version = 4',
    '[[package]]',
    'name = "webpki-root-certs"',
    'version = "1.0.12"',
    '[[package]]',
    'name = "webpki-root-certs"',
    'version = "1.0.11"',
    '[[package]]',
    'name = "some-crate"',
    'version = "0.1.0"',
  ].join('\n'));

  assert.deepEqual([...names].sort(), ['some-crate', 'webpki-root-certs']);
});

test('audit：pnpm 之外、仍锁定于 Cargo.lock 的 NOTICE 包不报孤项', () => {
  const otherPackageNames = cargoPackageNames([
    '[[package]]',
    'name = "webpki-root-certs"',
    'version = "1.0.12"',
  ].join('\n'));
  const report = audit(
    HOLDERS,
    'echarts@6.1.0\nes-toolkit@1.52.0\nwebpki-root-certs@1.0.12',
    { otherPackageNames },
  );

  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.orphaned, []);
});
