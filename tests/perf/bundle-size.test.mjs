#!/usr/bin/env node
/**
 * `bundle-size.mjs`（前端资源体积的秤）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 这条秤的两种失败方式
 *
 * * **量错东西**：量的目录其实不发货（`frontendDist` 被改到别处去了）⇒
 *   门禁一路绿，而真正的产物没人看。**没有任何症状。**
 * * **把"必要条件"读成"充要条件"**：前端 10MB 就宣布"安装包达标"——
 *   而 Rust 二进制与 WebView 运行时还没算进去。
 *
 * 下面每一条都在把这两件事逼出来：前者靠"目录是从配置里解出来的，对不上就红"，
 * 后者靠"报告里必须写明这是必要条件"。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DEBUG_EXTENSIONS,
  REPO_ROOT,
  TAURI_CONF,
  analyze,
  extensionOf,
  formatReport,
  main,
  resolveFrontendDist,
} from './bundle-size.mjs';
import { metricById } from './metrics.mjs';
import { cleanupTemp } from './tmp.mjs';

const MB = 1024 * 1024;

/** 造一个临时的"仓库"，里面只有一个 `tauri.conf.json` 与一棵 `dist`。 */
function makeRepo({ dist = null, frontendDist = '../dist' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mbb-bundle-'));
  const tauriDir = join(root, 'apps', 'desktop', 'src-tauri');
  mkdirSync(tauriDir, { recursive: true });
  writeFileSync(
    join(tauriDir, 'tauri.conf.json'),
    JSON.stringify({ build: { frontendDist } }),
    'utf8',
  );

  if (dist !== null) {
    for (const [path, bytes] of Object.entries(dist)) {
      const full = join(root, 'apps', 'desktop', 'dist', path);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, Buffer.alloc(bytes, 0x61));
    }
  }

  return root;
}

/** 跑 `main` 并把输出收成数组。 */
function runMain(argv, io) {
  const lines = [];
  const code = main(argv, { ci: false, ...io, log: (line) => lines.push(line) });
  return { code, text: lines.join('\n'), lines };
}

// ---------------------------------------------------------------------------
// 扩展名
// ---------------------------------------------------------------------------

test('扩展名取小写，带点', () => {
  assert.equal(extensionOf('a/b/c.js'), '.js');
  assert.equal(extensionOf('a/b/c.JS'), '.js');
  assert.equal(extensionOf('a/b/index-BVebHhzn.js.map'), '.map');
});

test('没有扩展名时给 `(none)`，不给空串', () => {
  // 空串会让分组结果里出现一个**看不见的键** —— 报告里那一行会以空格开头。
  assert.equal(extensionOf('a/b/LICENSE'), '(none)');
  assert.equal(extensionOf('LICENSE'), '(none)');
});

test('点开头的隐藏文件不算"扩展名"', () => {
  // `.gitignore` 的"扩展名"是 `.gitignore` 还是空？取前者会让按扩展名分组
  // 出现一堆只有一个成员的组；取 `(none)` 更接近直觉。
  assert.equal(extensionOf('.gitignore'), '(none)');
  assert.equal(extensionOf('a/.env'), '(none)');
});

// ---------------------------------------------------------------------------
// analyze：纯函数，喂任意形状
// ---------------------------------------------------------------------------

test('analyze 把"会发货的"与"调试产物"切开', () => {
  const result = analyze(
    [
      { path: 'a/index.js', bytes: 100 },
      { path: 'a/index.js.map', bytes: 900 },
      { path: 'a/app.css', bytes: 50 },
    ],
    { budgetBytes: 1000 },
  );
  assert.equal(result.fileCount, 3);
  assert.equal(result.total, 1050);
  assert.equal(result.shippable, 150);
  assert.equal(result.debug, 900);
  assert.equal(result.debugCount, 1);
  assert.equal(result.overBudget, false);
  assert.equal(result.debugInDist, true);
});

test('`DEBUG_EXTENSIONS` 今天只有 `.map` —— 加一项要在这里写理由', () => {
  assert.deepEqual(DEBUG_EXTENSIONS, ['.map']);
});

test('⚠️ 预算是拿 `shippable` 比，不是 `total`', () => {
  // 这条把"调试产物算不算进预算"这个决定钉死：不算（它们是结构问题，不是体积问题）。
  // 如果哪天改成算 total，这条会红 —— 而那个改动是**有意的**才该发生。
  const files = [
    { path: 'a/index.js', bytes: 100 },
    { path: 'a/index.js.map', bytes: 9999 },
  ];
  const result = analyze(files, { budgetBytes: 500 });
  assert.equal(result.total, 10_099);
  assert.equal(result.shippable, 100);
  assert.equal(result.overBudget, false, '把 map 算进预算了');
});

test('恰好等于预算不算超（判据是"超过"）', () => {
  const result = analyze([{ path: 'a/index.js', bytes: 500 }], { budgetBytes: 500 });
  assert.equal(result.overBudget, false);
  assert.equal(analyze([{ path: 'a/index.js', bytes: 501 }], { budgetBytes: 500 }).overBudget, true);
});

test('按扩展名分组，从大到小', () => {
  // ⚠️ `index.js.map` 的扩展名是 **`.map`** 而不是 `.js.map` —— 取"最后一个点"
  // 而不是"第一个点"。这一条是调试产物能被认出来的**前提**：取第一个点的话
  // `index.js.map` 会被归到 `.js`，于是它被算进"会发货的部分"，
  // 34.8MB 会静静地混进预算里。
  const result = analyze(
    [
      { path: 'a/1.js', bytes: 10 },
      { path: 'a/2.js', bytes: 10 },
      { path: 'a/3.css', bytes: 100 },
      { path: 'a/4.js.map', bytes: 50 },
    ],
    { budgetBytes: 1000 },
  );
  assert.deepEqual(
    result.byExtension.map((entry) => [entry.ext, entry.bytes, entry.count]),
    [
      ['.css', 100, 1],
      ['.map', 50, 1],
      ['.js', 20, 2],
    ],
  );
});

test('"最大的 N 个"按体积降序，且 N 可配', () => {
  const files = Array.from({ length: 5 }, (_, index) => ({
    path: `a/${index}.js`,
    bytes: index * 100,
  }));
  const result = analyze(files, { budgetBytes: 1000, largest: 2 });
  assert.deepEqual(
    result.largest.map((file) => file.bytes),
    [400, 300],
  );
  assert.equal(analyze(files, { budgetBytes: 1000 }).largest.length, 5);
});

test('空目录：全零，且不报"超标"', () => {
  // fresh clone 里 `dist` 可能是**空的**（构建失败留下的空目录）。
  // 那时 `overBudget` 必须是 false —— 否则每个新克隆的人第一次跑门禁就红。
  const result = analyze([], { budgetBytes: 1000 });
  assert.equal(result.fileCount, 0);
  assert.equal(result.total, 0);
  assert.equal(result.overBudget, false);
  assert.equal(result.debugInDist, false);
  assert.deepEqual(result.byExtension, []);
});

test('入参非法就抛', () => {
  assert.throws(() => analyze('nope', { budgetBytes: 1 }), /文件数组/);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1000', undefined]) {
    assert.throws(() => analyze([], { budgetBytes: bad }), /budgetBytes/, `budgetBytes=${String(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// 目录从配置里解出来（"量错东西"那道闸）
// ---------------------------------------------------------------------------

test('真的 tauri.conf.json 里的 frontendDist 解得出 dist 目录', () => {
  const { declared, absolute } = resolveFrontendDist(TAURI_CONF);
  assert.equal(declared, '../dist');
  assert.equal(absolute, join(REPO_ROOT, 'apps', 'desktop', 'dist'));
});

test('配置里没有 frontendDist ⇒ 抛（这条秤不知道自己在量什么）', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-conf-'));
  const conf = join(root, 'tauri.conf.json');
  writeFileSync(conf, JSON.stringify({ build: {} }), 'utf8');
  assert.throws(() => resolveFrontendDist(conf), /frontendDist/);
  cleanupTemp(root);
});

test('⚠️ frontendDist 指向别处 ⇒ 红，而不是继续量那个不发货的 dist', () => {
  // 这是"量错东西"那道闸。没有它，有人把 frontendDist 改到 `../build` 之后，
  // 这条秤会继续量 `dist`、一路绿，而真正发货的目录没人看。
  const root = makeRepo({ dist: { 'index.js': 10 }, frontendDist: '../build' });
  assert.throws(() => runMain([], { repoRoot: root }), /先把秤对准/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// main：三条出口
// ---------------------------------------------------------------------------

test('dist 不存在 ⇒ 只报不判，退出码 0', () => {
  const root = makeRepo();
  const { code, text } = runMain([], { repoRoot: root });
  assert.equal(code, 0);
  assert.match(text, /dist_status=ABSENT/);
  assert.match(text, /只报不判/);
  assert.match(text, /pnpm --filter @markdownbuddy\/desktop run build/);
  cleanupTemp(root);
});

test('dist 在、没超预算且没有 map ⇒ 绿', () => {
  const root = makeRepo({
    dist: { 'assets/index.js': 100 },
  });
  const { code, text } = runMain([], { repoRoot: root });
  assert.equal(code, 0);
  assert.match(text, /dist_status=PRESENT files=1/);
  assert.match(text, /budget_status=PASS/);
  assert.match(text, /budget_status=PASS maps_in_dist=0/);
  cleanupTemp(root);
});

test('dist 在、超预算 ⇒ 红', () => {
  const root = makeRepo({ dist: { 'assets/index.js': 20 * MB } });
  const { code, text } = runMain([], { repoRoot: root });
  assert.equal(code, 1);
  assert.match(text, /budget_status=FAIL/);
  assert.match(text, /超过预算/);
  cleanupTemp(root);
});

test('`--json` 段能被解析，且带全部关键字段', () => {
  const root = makeRepo({ dist: { 'assets/index.js': 100, 'assets/index.js.map': 200 } });
  const { text } = runMain(['--json'], { repoRoot: root });
  const start = text.indexOf('<<<PERF-JSON>>>');
  const end = text.indexOf('<<<END-PERF-JSON>>>');
  assert.ok(start >= 0 && end > start, '没有 JSON 段');

  const payload = JSON.parse(text.slice(start + '<<<PERF-JSON>>>'.length, end).trim());
  assert.equal(payload.distExists, true);
  assert.equal(payload.files, 2);
  assert.equal(payload.total, 300);
  assert.equal(payload.shippable, 100);
  assert.equal(payload.debug, 200);
  assert.equal(payload.debugCount, 1);
  assert.equal(payload.budget, metricById('installer-size').budget * MB);
  assert.equal(payload.overBudget, false);
  cleanupTemp(root);
});

test('dist 不存在时 `--json` 段只有 distExists: false', () => {
  const root = makeRepo();
  const { text } = runMain(['--json'], { repoRoot: root });
  const payload = JSON.parse(
    text.slice(text.indexOf('<<<PERF-JSON>>>') + '<<<PERF-JSON>>>'.length, text.indexOf('<<<END-PERF-JSON>>>')).trim(),
  );
  assert.deepEqual(payload, { script: 'tests/perf/bundle-size.mjs', distExists: false });
  cleanupTemp(root);
});

test('⚠️ 报告必须写明这是"必要条件"，不能让人读成"安装包达标"', () => {
  const root = makeRepo({ dist: { 'assets/index.js': 100 } });
  const { text } = runMain([], { repoRoot: root });
  assert.match(text, /必要条件/);
  assert.match(text, /过了\*\*不说明\*\*安装包达标/);
  cleanupTemp(root);
});

test('预算取自 §6.3 那一条，不在本文件里另写一个 15', () => {
  // 单源：改了 `metrics.mjs` 的门槛，这条秤跟着动。
  assert.equal(metricById('installer-size').budget, 15);
  const root = makeRepo({ dist: { 'assets/index.js': 16 * MB } });
  const { code, text } = runMain([], { repoRoot: root });
  assert.equal(code, 1);
  assert.match(text, /16\.00 MB 超过预算 15\.00 MB/);
  cleanupTemp(root);
});

test('release build 中的 source map 会让体积门禁失败', () => {
  const root = makeRepo({ dist: { 'assets/index.js': 100, 'assets/index.js.map': 200 } });
  const { code, text } = runMain([], { repoRoot: root });
  assert.equal(code, 1);
  assert.match(text, /release_map_gate=FAIL maps_in_dist=1/);
  cleanupTemp(root);
});

test('Vite production build 显式关闭 source map', () => {
  const config = readFileSync(join(REPO_ROOT, 'apps/desktop/vite.config.ts'), 'utf8');
  assert.match(config, /sourcemap:\s*false/);
});

// ---------------------------------------------------------------------------
// formatReport 的边角
// ---------------------------------------------------------------------------

test('formatReport 的"按扩展名"会把调试产物标出来', () => {
  const text = formatReport(
    analyze([{ path: 'a/index.js.map', bytes: 100 }], { budgetBytes: 1000 }),
    { distDir: '/x/dist', declared: '../dist', distExists: true },
  );
  assert.match(text, /\.map.*← 调试产物，不该发货/);
  assert.match(text, /release_map_gate=FAIL/);
});

test('CI requires a built non-empty desktop entry point', () => {
  for (const dist of [null, {}, { 'assets/index.js': 100 }, { 'index.html': 0 }]) {
    const { code, text } = runMain([], { repoRoot: makeRepo({ dist }), ci: true });
    assert.equal(code, 1);
    assert.match(text, /index\.html/);
  }
  assert.equal(runMain([], { repoRoot: makeRepo({ dist: { 'index.html': 46 } }), ci: true }).code, 0);
});
