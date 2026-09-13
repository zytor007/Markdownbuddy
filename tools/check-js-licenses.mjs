#!/usr/bin/env node
/**
 * JS 侧依赖许可证门禁 —— 对应实施方案 §6.2 红线门禁第 5 条的后半截
 * （前半截是 Rust 侧的 `cargo deny check licenses`）。
 *
 *     node tools/check-js-licenses.mjs              # 读 pnpm 的实际依赖清单
 *     node tools/check-js-licenses.mjs <json 文件>   # 读指定清单（用于测试）
 *
 * ## 为什么零依赖
 *
 * 因为它要守的东西必须简单到能被一眼读懂。一个"用来防止有人偷偷引入 GPL 依赖"
 * 的脚本，如果本身引了 200 个包，那它自己就是一个需要被审查的供应链。
 * 所以这里只用 Node 内置模块，并把 SPDX 表达式求值的那几十行摊开写。
 * 求值逻辑全部 `export`，配套 `check-js-licenses.test.mjs` 锁住语义。
 *
 * ## 关键：许可证是表达式，不是标签
 *
 * `pnpm licenses list` 给出的 key 直接就是 SPDX 表达式。这个仓库里就有：
 *
 *     @tauri-apps/api        "Apache-2.0 OR MIT"
 *     @tauri-apps/plugin-*   "MIT OR Apache-2.0"
 *
 * 一个 `if (license.includes('GPL')) fail()` 的写法在这里侥幸能过，
 * 但换成 `MIT OR GPL-3.0` 就会**误报** —— 然后有人把它加进白名单，
 * 于是一个真能选 MIT 的依赖被当成 GPL 记了一笔，白名单就此开始腐烂。
 *
 * 反过来，`GPL-2.0-only AND MIT` 是**真的**不能用（两个条件必须同时满足）。
 * 分不清 OR 和 AND，护栏就是错的。所以这里老老实实做表达式求值：
 * AND 比 OR 结合更紧，括号优先。
 *
 * 顺带：这个文件里**不许出现**任何 GPL 许可证的完整字符串作为"黑名单" ——
 * 黑名单是最容易被绕过的东西，而且会诱使人往里加"例外"。判据只有 allow 名单。
 *
 * ## 范围：只看生产依赖
 *
 * 用 `--prod`。构建工具（vite / tsc / @tauri-apps/cli）不进产物，它们是不是 GPL
 * 不影响我们分发出去的二进制。红线说的是"禁止进入产物"。
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * 允许的许可证 —— 与 `deny.toml` 的 `[licenses] allow` 保持一一对应。
 *
 * 两处名单必须同步：Rust 依赖和 JS 依赖最终装进**同一个二进制**，
 * 只在一边设防等于没设防。
 */
export const ALLOWED = new Set([
  'MIT',
  'Apache-2.0',
  'Apache-2.0 WITH LLVM-exception',
  'MIT-0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Zlib',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'Unicode-3.0',
  'MPL-2.0',
  // Python Software Foundation License 2.0。
  // markdown-it 依赖的 argparse 用的就是它 —— 一个 TypeScript 重写版，
  // 沿用 PSF-2.0。宽松、与 MIT 同量级、无 copyleft 条款。
  'PSF-2.0',
]);

/** pnpm 在"这个包没有声明许可证"时给出的 key，逐一列出以便报错时指名道姓。 */
const UNKNOWN_KEYS = new Set(['Unknown', 'UNKNOWN', 'UNLICENSED', '']);

// ── SPDX 表达式求值 ────────────────────────────────────────────────────────

/**
 * 把表达式切成 token。
 *
 * `X WITH Y` 合成**一个**原子：`Apache-2.0 WITH LLVM-exception` 是一个完整的
 * 许可证标识，不是"Apache-2.0"再加点什么。漏了这条会把一个完全正常的
 * 许可证判成非法。
 */
export function tokenize(expression) {
  const words = expression.replaceAll('(', ' ( ').replaceAll(')', ' ) ').split(/\s+/).filter(Boolean);

  const tokens = [];
  for (let index = 0; index < words.length; index += 1) {
    if (words[index + 1]?.toUpperCase() === 'WITH') {
      tokens.push({ kind: 'atom', value: `${words[index]} WITH ${words[index + 2]}` });
      index += 2;
    } else if (words[index] === '(' || words[index] === ')') {
      tokens.push({ kind: words[index] });
    } else {
      tokens.push({ kind: 'atom', value: words[index] });
    }
  }
  return tokens;
}

/** 递归下降解析。优先级：AND 比 OR 紧，括号最高。 */
export function parse(tokens, expression = '(unknown)') {
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];

  function parseOr() {
    let left = parseAnd();
    while (peek()?.kind === 'atom' && peek().value.toUpperCase() === 'OR') {
      take();
      left = { op: 'OR', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseAtom();
    while (peek()?.kind === 'atom' && peek().value.toUpperCase() === 'AND') {
      take();
      left = { op: 'AND', left, right: parseAtom() };
    }
    return left;
  }

  function parseAtom() {
    const token = take();
    if (!token) throw new Error(`表达式意外结束：${expression}`);
    if (token.kind === '(') {
      const inner = parseOr();
      if (take()?.kind !== ')') throw new Error(`括号不配对：${expression}`);
      return inner;
    }
    if (token.kind !== 'atom') throw new Error(`意外的 ${token.kind}：${expression}`);
    // 运算符跑到原子位置上，说明表达式本身畸形 —— 宁可报错也不要猜。
    if (['AND', 'OR'].includes(token.value.toUpperCase())) {
      throw new Error(`运算符位置不对：${expression}`);
    }
    return { op: 'LICENSE', id: token.value };
  }

  const ast = parseOr();
  if (position !== tokens.length) throw new Error(`表达式尾部有多余内容：${expression}`);
  return ast;
}

/** 任选一支满足即算通过（OR）；每一支都必须满足才算通过（AND）。 */
export function satisfies(node, allowed = ALLOWED) {
  if (node.op === 'LICENSE') return allowed.has(node.id);
  if (node.op === 'OR') return satisfies(node.left, allowed) || satisfies(node.right, allowed);
  return satisfies(node.left, allowed) && satisfies(node.right, allowed);
}

export function collectLicenses(node, into = new Set()) {
  if (node.op === 'LICENSE') {
    into.add(node.id);
    return into;
  }
  collectLicenses(node.left, into);
  collectLicenses(node.right, into);
  return into;
}

// ── 主流程 ────────────────────────────────────────────────────────────────

function readProductionLicenses(fromFile) {
  // `pnpm licenses list` 的 JSON 形如 { "<SPDX 表达式>": [ {name, versions, ...} ] }
  const raw = fromFile
    ? readFileSync(fromFile, 'utf8')
    : execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
  return JSON.parse(raw);
}

export function main(argv = process.argv.slice(2)) {
  let report;
  try {
    report = readProductionLicenses(argv[0]);
  } catch (error) {
    console.error('无法取得依赖清单，请先在本仓库根目录跑 `pnpm install`。');
    console.error(String(error.message ?? error));
    return 2;
  }

  const violations = [];
  const unknown = [];
  const encountered = new Set();
  let packageCount = 0;

  for (const [expression, packages] of Object.entries(report)) {
    const names = packages.map((entry) => `${entry.name}@${entry.versions.join(',')}`);

    if (UNKNOWN_KEYS.has(expression.trim())) {
      unknown.push(...names);
      continue;
    }

    let ast;
    try {
      ast = parse(tokenize(expression), expression);
    } catch (error) {
      // 解析不了就**不能**放行 —— 看不懂的东西不能当成没事。
      violations.push({ expression, names, why: String(error.message ?? error) });
      continue;
    }

    collectLicenses(ast, encountered);
    if (satisfies(ast)) {
      packageCount += names.length;
      continue;
    }

    violations.push({ expression, names, why: '没有任何一支许可在允许名单里' });
  }

  const unused = [...ALLOWED].filter((license) => !encountered.has(license)).sort();

  if (unknown.length > 0) {
    console.error(`\n❌ ${unknown.length} 个包没有声明许可证，必须逐个查明：\n`);
    for (const name of unknown) console.error(`   ${name}`);
  }

  if (violations.length > 0) {
    console.error(`\n❌ ${violations.length} 组许可证不被允许：\n`);
    for (const violation of violations) {
      console.error(`   ${violation.expression}   （${violation.why}）`);
      for (const name of violation.names) console.error(`       ${name}`);
    }
  }

  // 这两类必须一起判 —— 早先这里只在 violations 非空时 return 1，
  // 于是"某个包没声明许可证"会**打印错误然后退出码 0**，
  // 也就是 CI 全绿。是测试把它揪出来的，别再合并成一条分支。
  if (unknown.length > 0 || violations.length > 0) {
    if (violations.length > 0) {
      console.error('\n如果确实要放行，请先读一遍 deny.toml 里的豁免规矩：');
      console.error('必须写清"为什么修不了"和"什么情况下回来复查"，两者缺一不可。\n');
    }
    return 1;
  }

  console.log(`✅ 生产依赖共 ${packageCount} 个，全部落在允许的许可证名单内。`);

  if (unused.length > 0) {
    // 只警告不拦。JS 依赖换得比 Rust 勤，把一个"这周用不上"的条目判成失败，
    // 只会训练人删掉下周就要用的东西 —— 那是把名单越改越薄，不是越改越准。
    // Rust 侧同理（cargo-deny 的 license-not-encountered 也是警告）。
    console.log(`\n⚠️  名单里有 ${unused.length} 项这次没遇到：`);
    for (const license of unused) console.log(`   ${license}`);
    console.log('   （不拦，但值得顺手确认一下是不是还有必要留着。）');
  }

  return 0;
}

/**
 * 本文件是被 `node` 直接执行的，还是被 `import` 的。
 *
 * `argv[1]` 必须过 `realpathSync`：经符号链接执行时它是链接路径（`node_modules/.bin`
 * 里全是符号链接，`pnpm link` 也是），而 Node 解析主入口时给出的 `import.meta.url`
 * **已经是真实路径**。不归一化它就会判不相等 → 门禁**静默空转并退出 0**。
 * 与两道语料门禁里的 `invokedDirectly()` 保持同一写法（右侧的 `realpathSync`
 * 是双保险、不是必需 —— 突变验证时删掉它不会红）。
 */
function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// 只有被直接执行时才跑主流程；被 import 时（测试）不要有副作用。
// 用 `process.exitCode` 而不是 `process.exit()`：后者在 stdout 被管道接住时
// **会截断还没刷出去的输出**，而 CI 正是管道。
if (invokedDirectly()) {
  process.exitCode = main();
}
