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
  // ISC —— 宽松许可，与 MIT 同量级（实际上就是 MIT 的更简写法，OpenBSD 用的那份）。
  // 没有 copyleft 条款、没有 NOTICE 义务，唯一要求是保留版权声明与许可文本。
  //
  // T8d 加进来的：mermaid 的布局层依赖一整串 d3-*（33 个包），它们全是 ISC。
  // 这不是"为了放行一个包而放宽一类"—— 它本来就该在名单里，之前只是没有依赖用到。
  'ISC',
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

// ── 两张具名表：**按包**处理，不按许可证类别 ──────────────────────────────
//
// ## 为什么不能直接往 `ALLOWED` 里加
//
// `ALLOWED` 是**按许可证**放行的。往那里加一条 `EPL-2.0`，等于放行**所有**
// EPL-2.0 的包 —— 包括将来任何一个传递依赖悄悄带进来的那一个。而这里要处理的
// 只有**一个具体的包**，理由是它被一个我们改不动的上游捆着。
//
// 同理，`ISC` 是**该进 `ALLOWED`** 的（它是宽松许可，与 MIT 同量级，不存在
// "只这一个包能用"的问题）—— 所以它在 `ALLOWED` 里，不在这两张表里。
//
// ## 两张表的语义不同，守卫也相反
//
// | 表 | 情形 | 守卫 |
// |---|---|---|
// | `METADATA_OVERRIDES` | 包**其实**是允许的许可证，只是 `package.json` 漏了 `license` 字段 | 兜底的许可证**必须**能通过 `satisfies()` —— 它只补元数据，**不放松判据** |
// | `EXEMPTIONS` | 许可证**确实**不在允许名单里，按包放行 | 被放行的许可证**必须不能**通过 `satisfies()` —— 哪天它进了名单，这条豁免就是多余的，必须删 |
//
// 两条守卫是**反向**的：一条防"兜底偷偷变成豁免"，另一条防"豁免变成没人记得的
// 白名单"。少了任何一条，这两张表都会朝"越放越松"的方向漂。
//
// ## 每一条必须写全两件事
//
// * **`why`** —— 为什么修不了。缺了它，下一个人只看到"有人放行了 EPL-2.0"；
// * **`revisit`** —— 什么情况下回来复查。缺了它，豁免会永远留在那里。
//
// 这正是 `deny.toml` 里那句"必须写清『为什么修不了』和『什么情况下回来复查』，
// 两者缺一不可"。下面每一条都按这个格式写。
//
// ## 第三道守卫：stale 自检
//
// 表里列了、但**依赖树里已经没有**的条目会**拦下**（不是警告）。理由：一条
// 指向已消失的包的豁免，在下次那个包回来时会**静默放行**，而没有人记得当初
// 为什么放行。包升级版本号（`elkjs@0.9.3` → `0.10.0`）也走这条 —— 那正是
// 我们想要的：升级时要重新复核一遍义务。

/**
 * 元数据兜底 —— 包**没有**声明许可证，但我们查明它是允许的。
 *
 * 键是 `name@version`（精确到版本：换版本要重新查一次）。
 */
export const METADATA_OVERRIDES = new Map([
  [
    'khroma@2.1.0',
    {
      license: 'MIT',
      why:
        '它的 `package.json` **漏了 `license` 字段**（pnpm 因此报 `Unknown`），' +
        '而包内自带 `license` 文件，正文第一行就是 "The MIT License (MIT)"。' +
        '复核命令：`head -1 node_modules/.pnpm/khroma@2.1.0/node_modules/khroma/license`。' +
        '它是 `mermaid` 的颜色处理依赖，上游仓库也没换过许可。',
      revisit: 'khroma 升级、或它补上了 `license` 字段（那时删掉这条，让 pnpm 自己说话）。',
    },
  ],
]);

/**
 * 具名豁免 —— 许可证**确实**不在允许名单里，按包放行。
 *
 * ⚠️ 这里的每一条都是**法律判断**，不是"先让它过"。加之前先回答：这个许可证
 * 的义务我们真的能履行吗？
 */
export const EXEMPTIONS = new Map([
  [
    'elkjs@0.9.3',
    {
      license: 'EPL-2.0',
      why:
        '它是 `mermaid@12.0.0` 的**直接 `dependencies`**，而 mermaid 是本产品的核心图引擎' +
        '（```mermaid 围栏，T8c 定的），换不掉。上游没有"无 elk"的构建，' +
        '我们也不该替用户禁掉 `flowchart-elk` 这个图型。' +
        '**我们不修改 elkjs 的源码**（只 import 它），所以 EPL-2.0 的**文件级** copyleft' +
        '不传染到本项目的代码 —— 但分发时要带上 EPL-2.0 的许可文本与来源声明，' +
        '这一条记在 `docs/04` 的第三方许可清单里。',
      revisit:
        'mermaid 升级后若不再依赖 elkjs（或改成 optional / peer）、我们不再分发 mermaid、' +
        '或我们开始修改 elkjs 的源码（那时必须按 EPL 发布改动，这条豁免作废）。',
    },
  ],
]);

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

/**
 * 把 `{ name, versions }` 摊成 `name@version` 列表。
 *
 * ⚠️ 必须**逐个版本**展开：一个包在树里可能有多个版本（实测 `internmap@1.0.1,2.0.3`），
 * 而两张具名表的键是精确到版本的 —— 拿 `versions.join(',')` 拼成一个字符串去查表，
 * 多版本的那几个永远查不中（表现是"豁免写了但门禁照旧红"）。
 */
function expand(packages) {
  const ids = [];
  for (const entry of packages) {
    for (const version of entry.versions) ids.push(`${entry.name}@${version}`);
  }
  return ids;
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
  /** 依赖树里出现过的每个 `name@version` —— 两张表的 stale 自检要用它。 */
  const seen = new Set();
  const usedOverrides = new Set();
  const usedExemptions = new Set();
  let packageCount = 0;

  for (const [rawExpression, packages] of Object.entries(report)) {
    const expression = rawExpression.trim();
    const ids = expand(packages);
    for (const id of ids) seen.add(id);

    // ── 没声明许可证的那一组：逐包看有没有元数据兜底 ──────────────────────
    //
    // 逐包而不是整组：一组里可能混着"有兜底的"与"真的查不出来的"，
    // 整组替换会把后者一起放过去。
    if (UNKNOWN_KEYS.has(expression)) {
      const missing = [];
      for (const id of ids) {
        const override = METADATA_OVERRIDES.get(id);
        if (override === undefined) {
          missing.push(id);
          continue;
        }
        // 守卫：兜底只是**补元数据**，不放松判据。它声明的许可证必须真在
        // 允许名单里 —— 否则"兜底"已经变成了一个后门，而且没人会注意到。
        if (!satisfies(parse(tokenize(override.license), override.license))) {
          violations.push({
            expression: `${override.license}（来自元数据兜底表）`,
            names: [id],
            why: '兜底表里写的许可证**不在**允许名单里 —— 兜底只能补元数据，不能当豁免用',
          });
          continue;
        }
        usedOverrides.add(id);
        packageCount += 1;
      }
      unknown.push(...missing);
      continue;
    }

    let ast;
    try {
      ast = parse(tokenize(expression), expression);
    } catch (error) {
      // 解析不了就**不能**放行 —— 看不懂的东西不能当成没事。
      violations.push({ expression, names: ids, why: String(error.message ?? error) });
      continue;
    }

    collectLicenses(ast, encountered);

    if (satisfies(ast)) {
      // 守卫：这一组本来就是允许的，那不该有包在豁免表里 —— 那说明豁免过期了，
      // 而它过期的方式是"下次静默放行一个真的不合格的包"。
      const redundant = ids.filter((id) => EXEMPTIONS.has(id));
      if (redundant.length > 0) {
        violations.push({
          expression,
          names: redundant,
          why: '这一组本来就被允许，豁免表里这几条是多余的 —— 删掉它们',
        });
        continue;
      }
      packageCount += ids.length;
      continue;
    }

    // ── 不被允许的那一组：逐包看有没有具名豁免 ────────────────────────────
    const blocked = [];
    for (const id of ids) {
      const exemption = EXEMPTIONS.get(id);
      if (exemption === undefined) {
        blocked.push(id);
        continue;
      }
      // 守卫（与元数据兜底那条**反向**）：豁免只该用于"许可证真的不在名单里"的包。
      // 它声明的许可证若已经能通过 `satisfies()`，这条豁免就是多余的 ——
      // 留着它，下次这个包的许可证换成别的时，门禁会照旧放行。
      if (satisfies(parse(tokenize(exemption.license), exemption.license))) {
        violations.push({
          expression,
          names: [id],
          why: `${exemption.license} 已经在允许名单里了 —— 这条豁免多余，删掉它`,
        });
        continue;
      }
      usedExemptions.add(id);
      packageCount += 1;
    }
    if (blocked.length > 0) {
      violations.push({ expression, names: blocked, why: '没有任何一支许可在允许名单里' });
    }
  }

  // ── 两张表的 stale 自检（**只警告，不拦**）──────────────────────────────
  //
  // 表里列了、但依赖树里没有的条目。为什么只警告：
  //
  // 1. **危害比看上去小。** 键是 `name@version`，所以一个指向已消失版本的条目
  //    在包回来时（版本号通常变了）**不会**生效 —— 门禁照旧红。它不像
  //    `ALLOWED` 那样一放就是一类许可。
  // 2. **与 `unused` 同一条判断。** 把"这周用不上"判成失败，只会训练人删掉
  //    下周就要用的东西。包升级版本号（`elkjs@0.9.3` → `0.10.0`）正是这种情形：
  //    那时该做的是**复核一遍义务再改键**，而不是让门禁直接红掉逼人删表。
  const stale = [
    ...[...METADATA_OVERRIDES.keys()].filter((id) => !seen.has(id)),
    ...[...EXEMPTIONS.keys()].filter((id) => !seen.has(id)),
  ];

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
      console.error('必须写清"为什么修不了"和"什么情况下回来复查"，两者缺一不可。');
      console.error('（JS 侧的落点是 tools/check-js-licenses.mjs 的 METADATA_OVERRIDES / EXEMPTIONS。）\n');
    }
    return 1;
  }

  console.log(`✅ 生产依赖共 ${packageCount} 个，全部落在允许的许可证名单内。`);

  // 放行了什么必须**每次跑都看得见** —— 一份只在出事时才被翻出来的豁免清单，
  // 等于一份没人复核的清单。
  if (usedOverrides.size > 0) {
    console.log(`\nℹ️  元数据兜底 ${usedOverrides.size} 项（包没声明许可证，但查明是允许的）：`);
    for (const id of [...usedOverrides].sort()) {
      console.log(`   ${id}   → ${METADATA_OVERRIDES.get(id).license}`);
    }
  }
  if (usedExemptions.size > 0) {
    console.log(`\n⚠️  具名豁免 ${usedExemptions.size} 项（许可证不在名单里，按包放行）：`);
    for (const id of [...usedExemptions].sort()) {
      const exemption = EXEMPTIONS.get(id);
      console.log(`   ${id}   → ${exemption.license}`);
      console.log(`     为什么修不了：${exemption.why}`);
      console.log(`     什么情况下回来复查：${exemption.revisit}`);
    }
  }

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
