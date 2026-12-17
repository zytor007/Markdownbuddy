#!/usr/bin/env node
/**
 * 前端资源体积的秤 —— §6.3 的「安装包体积 < 15MB（三平台）」在本机能量的那一段。
 *
 *     node tests/perf/bundle-size.mjs
 *     node tests/perf/bundle-size.mjs --json      # 额外打印机器可读段
 *
 * ## 这条秤量的是"必要条件"，不是那条条款
 *
 * §6.3 说的是**三平台安装包**。本机量不了：要 Windows / macOS / Linux 各自的
 * 打包产物，而这个仓库里没有那条流水线（`src-tauri/target/` 不在版本控制里）。
 * 所以这一项在 `metrics.mjs` 里的 `where` 是 `build`、`proxy` 指向本文件，
 * 而 `bounds` 是 **`necessary`** —— 意思是：
 *
 * * 前端资源**超过** 15MB ⇒ 安装包必然超过 15MB（它只是安装包的一部分）；
 * * 前端资源**没超过** 15MB ⇒ **什么也不能说明**（Rust 二进制 + WebView 运行时
 *   还要占地方）。
 *
 * ⚠️ 这个方向**不能反过来读**。把"前端 10MB，没超标"当成"安装包达标"
 * 是这条秤最容易犯的错，所以报告里每一项都标了它给的是上界还是必要条件。
 *
 * ## 为什么必须读 `tauri.conf.json` 的 `frontendDist`
 *
 * 因为这条秤的前提是"**我量的这个目录真的会进安装包**"。那是一句可以被改坏的假设：
 * 有人把 `frontendDist` 改到 `../build`，本脚本就会继续量一个**不发货**的 `dist`，
 * 一路绿下去。所以目录不是写死的，是**从配置里解出来的**，并对不上就红。
 *
 * ## Release map gate
 *
 * Production source maps are disabled because no crash service consumes them.
 * A map under `frontendDist` is now a release-blocking structural failure.
 *
 * ## `dist` 不存在时只报不判
 *
 * fresh clone 没有 `dist`（它不在版本控制里），而"没构建"与"构建出来超标"
 * 是两件事。前者不能判红 —— 否则每个新克隆的人第一次跑门禁就红一次，
 * 然后学会忽略它。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { metricById } from './metrics.mjs';

/** 仓库根。 */
export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Tauri 配置 —— `frontendDist` 的出处。 */
export const TAURI_CONF = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');

/**
 * 调试产物的扩展名。
 *
 * ⚠️ 这份名单是**故意的白名单**，不是"越大越可疑"。判据不是"多大"，
 * 而是"**它不该在这儿**"：`.map` 是给人调试用的，它进安装包既撑体积
 * 又把完整源码交给用户。加一项就要在这里写清理由。
 */
export const DEBUG_EXTENSIONS = ['.map'];

const MB = 1024 * 1024;

/** 从 `tauri.conf.json` 解出"前端资源会从哪个目录发货"。 */
export function resolveFrontendDist(confPath = TAURI_CONF) {
  const raw = JSON.parse(readFileSync(confPath, 'utf8'));
  const dist = raw?.build?.frontendDist;
  if (typeof dist !== 'string' || dist === '') {
    throw new Error(`${confPath} 里没有 build.frontendDist —— 这条秤不知道自己在量什么`);
  }
  // `frontendDist` 是**相对 tauri.conf.json 所在目录**的（Tauri 的约定）。
  return { declared: dist, absolute: resolve(join(confPath, '..'), dist) };
}

/**
 * 把一棵目录树摊平成 `{ path, bytes }`。
 *
 * `path` 用**相对仓库根**的写法（报告里好读，也不会因为机器不同而变）。
 */
export function collectFiles(root, repoRoot = REPO_ROOT) {
  const out = [];

  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const stats = statSync(full);
      if (stats.isDirectory()) {
        walk(full);
      } else if (stats.isFile()) {
        out.push({ path: relative(repoRoot, full).split(sep).join('/'), bytes: stats.size });
      }
    }
  };

  walk(root);
  return out;
}

/** 扩展名（小写，含点）。没有扩展名时给 `(none)` —— 空串会让分组结果里出现一个看不见的键。 */
export function extensionOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '(none)' : base.slice(dot).toLowerCase();
}

/**
 * 分析一批文件。**纯函数** —— 不读盘、不看环境，所以能被用例喂任意形状的输入。
 *
 * 返回里的 `shippable` / `debug` 是这条秤的核心切分：
 * 运行时会加载的（`shippable`）与调试产物（`debug`）。
 */
export function analyze(files, { budgetBytes, largest = 10 } = {}) {
  if (!Array.isArray(files)) {
    throw new Error('analyze 需要文件数组');
  }
  if (typeof budgetBytes !== 'number' || !Number.isFinite(budgetBytes) || budgetBytes <= 0) {
    throw new Error(`budgetBytes 必须是正数，收到 ${String(budgetBytes)}`);
  }

  let total = 0;
  let shippable = 0;
  let debug = 0;
  let debugCount = 0;
  const byExt = new Map();

  for (const file of files) {
    const ext = extensionOf(file.path);
    const bucket = byExt.get(ext) ?? { ext, bytes: 0, count: 0 };
    bucket.bytes += file.bytes;
    bucket.count += 1;
    byExt.set(ext, bucket);

    total += file.bytes;
    if (DEBUG_EXTENSIONS.includes(ext)) {
      debug += file.bytes;
      debugCount += 1;
    } else {
      shippable += file.bytes;
    }
  }

  const extensions = [...byExt.values()].sort((a, b) => b.bytes - a.bytes);
  const biggest = [...files].sort((a, b) => b.bytes - a.bytes).slice(0, largest);

  return {
    fileCount: files.length,
    total,
    shippable,
    debug,
    debugCount,
    budgetBytes,
    byExtension: extensions,
    largest: biggest,
    /** 必要条件：`shippable` 超预算 ⇒ 安装包必然超。 */
    overBudget: shippable > budgetBytes,
    /**
     * ⚠️ 本批实测出来的那条缺陷：**调试产物躺在会发货的目录里**。
     * 这不是"超标"（那是预算问题），是"**它不该在这儿**"（那是结构问题）。
     * 两个问题分开报，因为它们的处置完全不同。
     */
    debugInDist: debugCount > 0,
  };
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

const mb = (bytes) => `${(bytes / MB).toFixed(2)} MB`;

export function formatReport(result, { distDir, declared, distExists }) {
  const lines = [];
  lines.push('前端资源体积 —— §6.3「安装包体积 < 15MB」的必要条件');
  lines.push('='.repeat(78));

  if (!distExists) {
    lines.push('dist_status=ABSENT');
    lines.push('');
    lines.push(`没有 ${distLabel(distDir)} —— 本项**只报不判**。`);
    lines.push('  fresh clone 没有构建产物（`dist` 不在版本控制里）。要量它先跑：');
    lines.push('    pnpm --filter @markdownbuddy/desktop run build');
    return lines.join('\n');
  }

  lines.push(
    `dist_status=PRESENT files=${result.fileCount} total=${mb(result.total)} ` +
      `shippable=${mb(result.shippable)} debug=${mb(result.debug)} ` +
      `budget_status=${result.overBudget ? 'FAIL' : 'PASS'} maps_in_dist=${result.debugCount}`,
  );
  lines.push(`  量的是 \`${distLabel(distDir)}\`（来自 tauri.conf.json 的 frontendDist: "${declared}"）`);
  lines.push('');

  lines.push('按扩展名：');
  for (const entry of result.byExtension) {
    const mark = DEBUG_EXTENSIONS.includes(entry.ext) ? '  ← 调试产物，不该发货' : '';
    lines.push(
      `  ${entry.ext.padEnd(8)}${mb(entry.bytes).padStart(10)}  ×${String(entry.count).padStart(3)}${mark}`,
    );
  }

  lines.push('');
  lines.push(`最大的 ${result.largest.length} 个：`);
  for (const file of result.largest) {
    lines.push(`  ${mb(file.bytes).padStart(10)}  ${file.path}`);
  }

  lines.push('');
  lines.push(`预算：${mb(result.budgetBytes)}（§6.3 的安装包门槛，当作**前端**的上限来用）`);
  lines.push(`  会发货的部分 ${mb(result.shippable)} → ${result.overBudget ? 'FAIL' : 'PASS'}（必要条件，会抛错）`);
  lines.push(`  调试产物     ${mb(result.debug)} → 只报不判（结构问题，不是预算问题）`);
  lines.push('');
  lines.push('  ⚠️ 这条秤给的是**必要条件**：它过了**不说明**安装包达标（Rust 二进制');
  lines.push('     与 WebView 运行时还要占地方）。它红了才说明安装包**必然**超标。');

  if (result.debugInDist) {
    lines.push('');
    lines.push(`release_map_gate=FAIL maps_in_dist=${result.debugCount} maps_bytes=${result.debug} ` +
      `maps_mb=${(result.debug / MB).toFixed(2)}`);
    lines.push(`  ${result.debugCount} 个调试产物躺在会发货的目录里（${mb(result.debug)}）。`);
    lines.push('  `frontendDist` 指向 dist，因此 release build 不得包含 source map。');
  }

  return lines.join('\n');
}

function distLabel(distDir) {
  return relative(REPO_ROOT, distDir).split(sep).join('/');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function fail(message) {
  throw new Error(message);
}

/**
 * 跑一遍。**返回退出码，不调用 `process.exit`**（工作约定 5：判据要能被测试）。
 */
export function main(argv = process.argv.slice(2), io = {}) {
  const log = io.log ?? ((line) => process.stdout.write(`${line}\n`));
  const repoRoot = io.repoRoot ?? REPO_ROOT;
  const confPath = io.confPath ?? join(repoRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');

  const { declared, absolute } = resolveFrontendDist(confPath);

  // ⚠️ 结构性核对：配置说发货的是哪个目录，就量哪个。对不上说明
  // **这条秤量错了东西** —— 那比超标严重得多，必须红。
  const expected = join(repoRoot, 'apps', 'desktop', 'dist');
  if (resolve(absolute) !== resolve(expected)) {
    fail(
      `tauri.conf.json 的 frontendDist 现在指向 ${absolute}，而这条秤只认 ${expected}` +
        ' —— 先把秤对准，再谈超没超标。',
    );
  }

  let distExists = true;
  try {
    if (!statSync(absolute).isDirectory()) {
      distExists = false;
    }
  } catch {
    distExists = false;
  }

  const result = distExists
    ? analyze(collectFiles(absolute, repoRoot), {
        budgetBytes: metricById('installer-size').budget * MB,
      })
    : null;

  log(formatReport(result ?? emptyResult(), { distDir: absolute, declared, distExists }));

  if (argv.includes('--json')) {
    const payload = distExists
      ? {
          script: 'tests/perf/bundle-size.mjs',
          distExists: true,
          files: result.fileCount,
          total: result.total,
          shippable: result.shippable,
          debug: result.debug,
          debugCount: result.debugCount,
          debugInDist: result.debugInDist,
          budget: result.budgetBytes,
          overBudget: result.overBudget,
        }
      : { script: 'tests/perf/bundle-size.mjs', distExists: false };
    log(`<<<PERF-JSON>>>\n${JSON.stringify(payload)}\n<<<END-PERF-JSON>>>`);
  }

  const strict = io.ci ?? (argv.includes('--require-dist') || ['1', 'true'].includes(process.env.CI));
  const entry = statSync(join(absolute, 'index.html'), { throwIfNoEntry: false });
  if (strict && (!entry?.isFile() || entry.size === 0)) {
    log('✗ Missing built desktop entry point dist/index.html. Run pnpm build:desktop first.');
    return 1;
  }
  if (!distExists) {
    log('');
    log('✓ 没有 dist，本项跳过（只报不判）。');
    return 0;
  }

  if (result.debugInDist) {
    log('');
    log('✗ release build contains debug artifacts under frontendDist');
    return 1;
  }

  if (result.overBudget) {
    log('');
    log(`✗ 会发货的前端资源 ${mb(result.shippable)} 超过预算 ${mb(result.budgetBytes)}`);
    return 1;
  }

  log('');
  log('✓ 会发货的前端资源在预算内。');
  return 0;
}

/** `dist` 不在时的空结果（让 `formatReport` 不必到处判空）。 */
function emptyResult() {
  return {
    fileCount: 0,
    total: 0,
    shippable: 0,
    debug: 0,
    debugCount: 0,
    budgetBytes: 0,
    byExtension: [],
    largest: [],
    overBudget: false,
    debugInDist: false,
  };
}

export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`\n✗ ${error.message}\n`);
    process.exitCode = 1;
  }
}
