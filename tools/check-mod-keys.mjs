#!/usr/bin/env node
/**
 * `Mod` 键位门禁 —— 把"平台差异只有一处口径"变成**会红**的脚本。
 *
 *     node tools/check-mod-keys.mjs            # 扫本仓库
 *     node tools/check-mod-keys.mjs <根目录>    # 扫指定根（用于测试）
 *
 * ## 为什么要有它
 *
 * `docs/02` §3.2 **W10** 要求"建立统一的 `Mod` 抽象层，UI 上显示的键位随之切换。
 * 命令面板、菜单、工具提示统一走它"。而这条要求在本脚本之前**没有任何东西在守**：
 * 抽象层在 `app/accelerator.ts`，而绕过它只需要一行 `event.metaKey || event.ctrlKey`
 * —— 写下去不报错、类型检查也过，症状是"某个平台上某个键位没反应"。
 *
 * 本仓库真的有过这样一行：`App.tsx` 的 `isModifier`。它就在 T9b 开工时被本脚本的
 * 判据抓出来（见下面 `PATTERNS` 的第一条）。
 *
 * ## 判据：三类"绕开抽象层"的写法
 *
 * | 形态 | 例子 | 为什么算绕开 |
 * |---|---|---|
 * | 直接读事件上的修饰键 | `event.metaKey \|\| event.ctrlKey` | 这就是"两份没人测过的口径" |
 * | 自己探测平台 | `navigator.platform.startsWith('Mac')` | 第二份平台判断，与 `detectPlatform` 迟早分叉 |
 *
 * 平台探测那一条**连 `navigator` 一起判**（`platform` / `userAgent` / `userAgentData`），
 * 而不是只判 `'Mac'` / `'Win'` 这类字面量 —— 后者的写法太多（`startsWith` / `includes` /
 * 正则 / `userAgentData.platform === 'Windows'`），逐个列举必然漏。
 *
 * ## 刻意**不**匹配的
 *
 * * **测试文件**（`.test.ts` / `.test.tsx`）—— 它们**必须**能造出带 `metaKey` 的事件，
 *   否则"三平台判定"这件事根本没法测。`accelerator.test.ts` 里就有几十处。
 * * **整行注释** —— 见"已知局限"。
 * * `navigator.clipboard` 这类**别的** `navigator` 成员：正则要求 `.platform` /
 *   `.userAgent` / `.userAgentData` 紧跟其后，`reading/clipboard.ts` 不会被误报。
 *
 * ## 白名单只有一条，且必须写清"为什么这里可以"
 *
 * 与 `check-dom-boundaries.mjs` / `check-js-licenses.mjs` 同一个立场：**不做黑名单**
 * （黑名单是最容易被绕过、也最容易被加"例外"的东西）。放行一处就得在这里写一段理由，
 * 而理由是给人读的 —— 想加第二处的人会先读到第一处的论证。
 *
 * ## 已知局限（写出来，不藏着）
 *
 * 这是**文本扫描**，不是 AST 分析：
 *
 * 1. 注释里写 `metaKey` 会被误报 —— 所以整行注释（`*` / `//` / `/*` 开头）会被跳过，
 *    行内注释里的则可能误报。真撞上了改一下措辞即可，别为它写解析器。
 * 2. 间接调用扫不到（把 `event` 存起来、换个名字再读 `.metaKey`）。守的是"顺手写第二处"
 *    这一类，不是"处心积虑绕过去"—— 后者要靠 code review。
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 放行的文件。**一条一处**，每条都要写清"为什么这里可以"。
 *
 * ⚠️ 加条目之前先读一遍上一条的理由 —— 大概率你要加的那处不满足同样的前提。
 */
export const ALLOWED = [
  {
    path: 'apps/desktop/src/app/accelerator.ts',
    why:
      '`Mod` 抽象层的**唯一**实现处：它必须读 `event.metaKey` / `event.ctrlKey` 才能把' +
      '“那个平台惯用的命令键”翻译成判定，也必须读 `navigator.platform` / `userAgent` 才能' +
      '判平台。判定与显示都从同一张 `SHORTCUTS` 表派生，所以这里不是"又一份口径"，' +
      '而是唯一那份。它在 `accelerator.test.ts` 里有三平台各自的正反用例。',
  },
];

/** 三类"绕开抽象层"的写法。顺序即报错时的分类顺序。 */
export const PATTERNS = [
  { kind: 'event-modifier', re: /metaKey|ctrlKey/ },
  { kind: 'platform-probe', re: /navigator\s*\.\s*(platform|userAgent|userAgentData)/ },
];

/** 要扫的目录（相对仓库根）。`md-editor` 是纯数据层，更不该碰平台键位。 */
export const SCAN_ROOTS = ['packages/md-editor/src', 'apps/desktop/src'];

/** 扫的文件后缀。`.tsx` 也要扫 —— 界面层才是最可能顺手写一处的地方。 */
const SCAN_EXTENSIONS = ['.ts', '.tsx'];

/** 测试文件跳过：它们**必须**能造出带 `metaKey` 的事件，否则三平台判定没法测。 */
const SKIP_SUFFIXES = ['.test.ts', '.test.tsx'];

/** 整行注释（文件头那种）跳过 —— 见"已知局限"第 1 条。 */
function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*');
}

/**
 * 扫一批源码，交出所有绕开抽象层的地方。
 *
 * 入参是 `[{ path, text }]`（而不是自己去读盘）—— 于是测试可以直接喂字符串，
 * 不用造目录。`path` 用**相对仓库根的 POSIX 形式**，与 `ALLOWED` 对得上。
 */
export function scanSources(sources) {
  const hits = [];

  for (const source of sources) {
    const lines = source.text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (isCommentLine(line)) continue;

      for (const pattern of PATTERNS) {
        if (pattern.re.test(line)) {
          hits.push({
            path: source.path,
            line: index + 1,
            kind: pattern.kind,
            snippet: line.trim(),
          });
          // 一行只记一次：同一行既读 `metaKey` 又探平台不现实，
          // 而重复记账会让"命中几处"这个数字变得没法读。
          break;
        }
      }
    }
  }

  return hits;
}

/** 递归收集要扫的文件。返回 `[{ path, text }]`，`path` 是相对 `root` 的 POSIX 形式。 */
export function collectSources(root) {
  const sources = [];

  for (const scanRoot of SCAN_ROOTS) {
    let entries;
    try {
      entries = readdirSync(join(root, scanRoot), { recursive: true, withFileTypes: true });
    } catch {
      // 目录不存在就跳过：这个脚本要能在只有 `apps/` 的浅检出上跑。
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (!SCAN_EXTENSIONS.some((extension) => name.endsWith(extension))) continue;
      if (SKIP_SUFFIXES.some((suffix) => name.endsWith(suffix))) continue;

      const absolute = join(entry.parentPath ?? entry.path, name);
      sources.push({
        path: relative(root, absolute).split(sep).join('/'),
        text: readFileSync(absolute, 'utf8'),
      });
    }
  }

  return sources;
}

/**
 * 判定：哪些命中是违规、哪些白名单条目已经失效。
 *
 * 抽成导出函数是为了**可测** —— "门禁有牙"这件事必须能被断言证明
 * （喂一处白名单外的写法，`violations` 必须非空），而不是靠读一遍代码相信它。
 */
export function findViolations(sources, allowed = ALLOWED) {
  const hits = scanSources(sources);
  const allowedPaths = new Set(allowed.map((entry) => entry.path));
  const usedAllowed = new Set(hits.map((hit) => hit.path));

  return {
    hits,
    violations: hits.filter((hit) => !allowedPaths.has(hit.path)),
    stale: allowed.filter((entry) => !usedAllowed.has(entry.path)),
  };
}

export function main(argv = process.argv.slice(2)) {
  const root = resolve(argv[0] ?? join(fileURLToPath(import.meta.url), '..', '..'));
  const sources = collectSources(root);

  if (sources.length === 0) {
    // **零个文件**不能当成"全绿"：扫不到东西时最可能的解释是路径写错了。
    console.error(`❌ 在 ${root} 下一个源文件都没扫到 —— 检查 SCAN_ROOTS 是否还对。`);
    return 2;
  }

  const { hits, violations, stale } = findViolations(sources);

  if (violations.length > 0) {
    console.error(`\n❌ ${violations.length} 处绕开了 Mod 抽象层：\n`);
    for (const violation of violations) {
      console.error(`   ${violation.path}:${violation.line}  [${violation.kind}]`);
      console.error(`       ${violation.snippet}`);
    }
    console.error('\n`docs/02` §3.2 W10：快捷键的平台差异只许有一处口径。');
    console.error('要判定按了什么键，用 `matchShortcut(event, currentPlatform())`；');
    console.error('要在界面上写键位，用 `resolveAccelerator(platform, SHORTCUTS.x)`。');
    console.error('两者从同一张表派生 —— 分开写就是"提示里写 ⌘E、处理器在等 Ctrl+E"。\n');
    return 1;
  }

  if (stale.length > 0) {
    // 白名单条目失效 = 那条理由已经不对应任何代码了。名单只增不减，迟早变成谎话。
    console.error(`\n❌ 白名单里有 ${stale.length} 条已经对不上任何代码：\n`);
    for (const entry of stale) console.error(`   ${entry.path}`);
    console.error('\n（文件改名 / 那处读取被删掉了？把这一条也删掉。）\n');
    return 1;
  }

  console.log(
    `✅ 扫了 ${sources.length} 个源文件，${hits.length} 处平台键位读取，全部在白名单内（${ALLOWED.length} 条）。`,
  );
  return 0;
}

/** 见 `check-js-licenses.mjs` 里同名的那个 —— 包括"必须过 realpathSync"的理由。 */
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
