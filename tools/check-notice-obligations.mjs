#!/usr/bin/env node
/**
 * `NOTICE` 义务门禁 —— 守的是"上游自带 `NOTICE` 的包，我们分发时**必须**照录它"。
 *
 *     node tools/check-notice-obligations.mjs
 *
 * ## 它守的那条义务，以及为什么"写文档提醒"不够
 *
 * Apache-2.0 §4(d) 的原话：**If the Work includes a NOTICE text file as part of
 * its distribution, then any Derivative Works that You distribute must include a
 * readable copy of the attribution notices contained within such NOTICE file.**
 * MIT 那一份则是"保留版权声明"的直接要求。
 *
 * 这条义务的失效方式很典型：**新增一个依赖，忘了改 `NOTICE`**。而它的症状是
 * "什么都没发生"—— 没有编译错、没有测试红、没有运行时异常。项目里已有的
 * `docs/02` 许可证表只是**提醒**，提醒不是门禁：表上预列了 ECharts 这一行，
 * 而从 T8c 到 T8d 之间，`NOTICE` 文件一直是**不存在**的。
 *
 * 所以这里从**依赖树**反推：扫出所有带 `NOTICE` 文件的包，逐个要求它们出现在
 * 根 `NOTICE` 里。新增依赖时不必记得改文件 —— 门禁会提醒。
 *
 * ## 不过滤 devDependencies（刻意的）
 *
 * `licenses:js` 只看 `--prod`（它的判据是"进产物的许可证"）。这里**不**过滤：
 * 多记一笔的成本是写一行字，漏记一笔的成本是一个合规缺口。而实测下来带 `NOTICE`
 * 的包本来就只有两个（`echarts`、`es-toolkit`），噪音可以忽略。
 *
 * ## 与 T11 的产物校验是**两道**，不是一道
 *
 * T11 要在**产物解包**里查"`NOTICE` 在不在、内容含不含 Typst"。那一道管的是
 * "发布时到底带没带上"，这一道管的是"该带的都记了没有"。两道都要 ——
 * 前者查不出"漏记了一个包"，后者查不出"构建脚本忘了拷文件"。
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 上游可能用的几种 `NOTICE` 文件名（大小写与扩展名都见过）。 */
export const NOTICE_FILE_NAMES = ['NOTICE', 'NOTICE.txt', 'NOTICE.md'];

/** 仓库根（本文件在 `tools/` 下）。 */
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 根 `NOTICE` 文件。 */
export const NOTICE_PATH = join(REPO_ROOT, 'NOTICE');

/** pnpm 的虚拟商店目录。 */
export const PNPM_STORE = 'node_modules/.pnpm';

/**
 * `NOTICE` 文本里有没有提到这个包名。
 *
 * ⚠️ 必须带**词边界**：裸 `includes('es-toolkit')` 会被 `es-toolkit-compat` 之类的
 * 名字满足 —— 于是"记了 A 就能顶替 B"，而那正是这条门禁要防的漏记。
 * 允许的右边界是"非 word、非 `-`"（`es-toolkit@1.52.0` 里那个 `@` 就算边界）。
 */
export function mentionsPackage(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w@/-])${escaped}(?![\\w-])`, 'm').test(text);
}

/**
 * 扫依赖树，找出所有**自带 `NOTICE` 文件**的包。
 *
 * 扫的是 pnpm 的虚拟商店（`node_modules/.pnpm/<id>/node_modules/<pkg>/`），
 * 而不是顶层 `node_modules`：后者只有直接依赖，而传递依赖（`es-toolkit` 就是
 * mermaid 的传递依赖）才是最容易漏的。
 *
 * @param root 仓库根目录（测试传临时目录）
 * @returns `Map<name@version, { name, version, license, notices }>`
 */
export function findNoticeHolders(root) {
  const store = join(root, PNPM_STORE);
  const holders = new Map();
  if (!existsSync(store)) return holders;

  /** 一个 `<id>/node_modules/` 下的包目录可能是 `pkg` 或 `@scope/pkg`。 */
  const visit = (base) => {
    let names;
    try {
      names = readdirSync(base);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(base, name);
      if (name.startsWith('@')) {
        visit(full);
        continue;
      }
      let manifest;
      try {
        if (!statSync(full).isDirectory()) continue;
        manifest = JSON.parse(readFileSync(join(full, 'package.json'), 'utf8'));
      } catch {
        // 没有 package.json / 不是目录 / JSON 坏了 —— 都不是"带 NOTICE 的包"。
        continue;
      }
      let files;
      try {
        files = readdirSync(full).filter((file) => NOTICE_FILE_NAMES.includes(file));
      } catch {
        continue;
      }
      if (files.length === 0) continue;
      holders.set(`${manifest.name}@${manifest.version}`, {
        name: manifest.name,
        version: manifest.version,
        license: manifest.license ?? '(未声明)',
        notices: files,
      });
    }
  };

  for (const id of readdirSync(store)) {
    visit(join(store, id, 'node_modules'));
  }
  return holders;
}

/**
 * 核心判据（**纯数据**）。
 *
 * @returns `{ holders, missing, orphaned }`
 *   * `missing` —— 带 NOTICE 但 `NOTICE` 文件里没提到（**拦**）；
 *   * `orphaned` —— `NOTICE` 里提到、但 pnpm 虚拟商店和 Cargo.lock 都没有（**只警告**：
 *     包被移掉之后留下的记录不影响合规，删不删都行；而"提到"这件事没有词边界之外的风险）。
 */
export function cargoPackageNames(lockText) {
  const names = new Set();
  for (const block of lockText.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const match = block.match(/^name = "([^"]+)"$/m);
    if (match) names.add(match[1]);
  }
  return names;
}

export function audit(holders, noticeText, { otherPackageNames = new Set() } = {}) {
  const missing = [];
  const mentioned = new Set();

  for (const [id, holder] of holders) {
    if (mentionsPackage(noticeText, holder.name)) mentioned.add(holder.name);
    else missing.push(id);
  }

  // 反查"NOTICE 里提到了但树里没有"。判据刻意收得很紧：**全小写 + 含连字符**。
  //
  // npm 的包名规范就是全小写（新包名不允许大写），所以这一条能把正文里的
  // `Apache-2.0` / `Third-party` / `LICENSE-MIT` / `2017-2026` 全部排掉 ——
  // 实测第一版没加这个约束时，反查一次报了 8 个名字，全是正文里的普通词。
  // 一份满是误报的警告等于没有警告（下次真出现"该删的条目"时没人会看）。
  const orphaned = [];
  const candidate = /^(?=.*[a-z])[a-z0-9][a-z0-9._-]*$/;
  for (const token of noticeText.split(/[\s,()、，]+/)) {
    const name = token.replace(/@[\d.].*$/, '');
    if (!candidate.test(name)) continue;
    if (!name.includes('-')) continue; // 单词名（`license` / `notice`）噪音太大
    if (mentioned.has(name)) continue;
    if (otherPackageNames.has(name)) continue;
    if ([...holders.values()].some((holder) => holder.name === name)) continue;
    if (!orphaned.includes(name)) orphaned.push(name);
  }

  return { holders, missing, orphaned: orphaned.sort() };
}

export function main() {
  if (!existsSync(NOTICE_PATH)) {
    console.error(`\n❌ 根目录没有 \`NOTICE\` 文件：${NOTICE_PATH}\n`);
    return 2;
  }

  const holders = findNoticeHolders(REPO_ROOT);
  const lockPath = join(REPO_ROOT, 'Cargo.lock');
  const otherPackageNames = existsSync(lockPath)
    ? cargoPackageNames(readFileSync(lockPath, 'utf8'))
    : new Set();
  const report = audit(holders, readFileSync(NOTICE_PATH, 'utf8'), { otherPackageNames });

  console.log(`\n带 \`NOTICE\` 文件的依赖：${holders.size} 个`);
  for (const [id, holder] of [...holders].sort()) {
    const ok = !report.missing.includes(id);
    console.log(`   ${ok ? '✅' : '❌'} ${id.padEnd(28)} ${holder.license.padEnd(14)} ${holder.notices.join('、')}`);
  }

  if (report.missing.length > 0) {
    console.error(`\n❌ ${report.missing.length} 个包自带 \`NOTICE\`，但根 \`NOTICE\` 里没有照录它：\n`);
    for (const id of report.missing) console.error(`   ${id}`);
    console.error('\n   Apache-2.0 §4(d) 要求随包分发时照录上游 NOTICE 的原文；');
    console.error('   MIT 那份则是"保留版权声明"的直接要求。请把原文追加进 `NOTICE`。\n');
    return 1;
  }

  if (report.orphaned.length > 0) {
    // 只警告：包被移掉之后留下的记录不影响合规，而"删不删"是维护性判断。
    console.log(`\n⚠️  \`NOTICE\` 里提到了但 pnpm 虚拟商店和 Cargo.lock 都没有的名字（可能已经不需要了）：`);
    console.log(`   ${report.orphaned.join('、')}`);
  }

  console.log(`\n✅ ${holders.size} 个自带 \`NOTICE\` 的依赖都已照录。\n`);
  return 0;
}

/**
 * 本文件是被 `node` 直接执行的，还是被 `import` 的。
 *
 * `argv[1]` 必须过 `realpathSync`，否则经符号链接执行时门禁**静默空转并退出 0**。
 * 与 `check-js-licenses.mjs` / `check-lazy-chunks.mjs` 里那两份逐字同款。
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

if (invokedDirectly()) {
  process.exitCode = main();
}
