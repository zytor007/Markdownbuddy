#!/usr/bin/env node
/**
 * DOM 注入门禁 —— 把"`innerHTML` 全包唯一"这条规矩变成**会红**的脚本。
 *
 *     node tools/check-dom-boundaries.mjs            # 扫本仓库
 *     node tools/check-dom-boundaries.mjs <根目录>    # 扫指定根（用于测试）
 *
 * ## 为什么要有它
 *
 * 红线 8 写着"`math/paint.ts` 的 `innerHTML` 是**全包唯一**一处"，而这条规矩
 * 在 T8a 时被发现**一条自动化门禁都没有** —— 全仓 Grep 过（含 `tools/`、`tests/`），
 * 它只出现在注释、文档与测试断言里，**没有任何脚本在扫源码**。
 *
 * 也就是说：在 T8c 之前，"全包唯一"是一句**没人守着的承诺**。有人写出第二处
 * `innerHTML`，门禁全绿。这个脚本就是把它变成判据。
 *
 * ## 判据：只认**写入**，不认读与定义
 *
 * 三种注入形态（其余一律不算）：
 *
 * | 形态 | 例子 |
 * |---|---|
 * | `innerHTML` 赋值 | `el.innerHTML = result.html` |
 * | `outerHTML` 赋值 | `el.outerHTML = '<b>x</b>'` |
 * | `insertAdjacentHTML` | `el.insertAdjacentHTML('beforeend', html)` |
 *
 * 刻意**不**匹配的：
 *
 * * **读**（`node.innerHTML !== null` / `== null`）—— `fake-dom.ts` 的 `toRenderTree`
 *   正是靠读它来判"这棵子树被字符串换过、不可对账"，那是**检查**不是注入。
 *   正则里 `=(?!=)` 那个负向断言就是为了把 `==` / `===` 挡在外面。
 * * **定义**（`set innerHTML(value)` / `get innerHTML()`）—— 替身 DOM 要实现这两个
 *   访问器。判据要求前面有个 `.`（成员访问），`set innerHTML(` 前面是空格，不命中。
 *
 * ## 白名单只有一条，且必须写清"为什么它安全"
 *
 * 与 `check-js-licenses.mjs` 同一个立场：**不做黑名单**（黑名单是最容易被绕过、
 * 也最容易被加"例外"的东西）。放行一处就得在这里写一段理由，而理由是给人读的 ——
 * 加第二处的人会先读到第一处的论证，那正是我们想要的。
 *
 * ## 已知局限（写出来，不藏着）
 *
 * 这是**文本扫描**，不是 AST 分析。两个后果：
 *
 * 1. 注释里写 `.innerHTML =` 会被误报 —— 所以整行注释（`*` / `//` / `/*` 开头）
 *    会被跳过，行内注释里的则可能误报。真撞上了改一下注释措辞即可，别为它写解析器。
 * 2. 间接调用（把 `el` 存起来、换个名字再赋值）扫不到。守的是"顺手写第二处"
 *    这一类，不是"处心积虑绕过去"—— 后者要靠 code review。
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 放行的注入点。**一条一处**，每条都要写清"为什么这里安全"。
 *
 * ⚠️ 加条目之前先读一遍上一条的理由 —— 大概率你要加的那处不满足同样的前提。
 */
export const ALLOWED = [
  {
    path: 'packages/md-render/src/math/paint.ts',
    why:
      '公式链路的唯一注入点。安全论证在那个文件头（红线 8）：进来的 HTML 是 KaTeX ' +
      '的产物、KATEX_OPTIONS 里 trust:false 已关（\\href{javascript:…} 产出的 HTML ' +
      '里一个 href= 都没有，有实测断言钉住）、文档里的 TeX 源码走 data-latex ' +
      '**属性**而不进 HTML 字符串。',
  },
];

/** 三种注入形态。顺序即报错时的分类顺序。 */
export const PATTERNS = [
  { kind: 'innerHTML', re: /\.innerHTML\s*(\+=|=(?!=))/ },
  { kind: 'outerHTML', re: /\.outerHTML\s*(\+=|=(?!=))/ },
  { kind: 'insertAdjacentHTML', re: /\.insertAdjacentHTML\s*\(/ },
];

/** 要扫的目录（相对仓库根）。 */
export const SCAN_ROOTS = ['packages/md-render/src', 'apps/desktop/src'];

/** 扫的文件后缀。`.tsx` 也要扫 —— 界面层才是最可能顺手写一处的地方。 */
const SCAN_EXTENSIONS = ['.ts', '.tsx'];

/** 测试文件跳过：它们可能**故意**写一处来验门禁自己。 */
const SKIP_SUFFIXES = ['.test.ts', '.test.tsx'];

/** 整行注释（文件头那种）跳过 —— 见"已知局限"第 1 条。 */
function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*');
}

/**
 * 扫一批源码，交出所有注入点。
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
          // 一行只记一次：同一行既赋值 innerHTML 又赋 outerHTML 不现实，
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
      // 目录不存在就跳过：这个脚本要能在只有 `packages/` 的浅检出上跑。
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
 * （喂一处白名单外的注入，`violations` 必须非空），而不是靠读一遍代码相信它。
 * `stale` 与突变验证的"等价白名单 stale 自检"同一条纪律：名单只增不减，
 * 迟早变成一段对不上代码的谎话。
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
    // **零个文件**不能当成"全绿"。这正是"退出码非 0 但零条 FAIL 判成套件损坏"
    // 那条纪律的另一面：扫不到东西时，最可能的解释是路径写错了。
    console.error(`❌ 在 ${root} 下一个源文件都没扫到 —— 检查 SCAN_ROOTS 是否还对。`);
    return 2;
  }

  const { hits, violations, stale } = findViolations(sources);

  if (violations.length > 0) {
    console.error(`\n❌ ${violations.length} 处白名单外的 DOM 注入：\n`);
    for (const violation of violations) {
      console.error(`   ${violation.path}:${violation.line}  [${violation.kind}]`);
      console.error(`       ${violation.snippet}`);
    }
    console.error('\n红线 8：`math/paint.ts` 的 `innerHTML` 是全包唯一一处。');
    console.error('要加第二处，得先在 tools/check-dom-boundaries.mjs 的 ALLOWED 里');
    console.error('写清"为什么这处的安全前提与公式那处一样"—— 写不出来就别加。');
    console.error('（多数情况有更好的写法：DOMParser + importNode、createElement、textContent。）\n');
    return 1;
  }

  if (stale.length > 0) {
    // 白名单条目失效 = 那条理由已经不对应任何代码了。与突变验证的
    // "等价白名单 stale 自检"同一条纪律：名单只增不减，迟早变成一段谎话。
    console.error(`\n❌ 白名单里有 ${stale.length} 条已经对不上任何代码：\n`);
    for (const entry of stale) console.error(`   ${entry.path}`);
    console.error('\n（文件改名 / 那处注入被删掉了？把这一条也删掉。）\n');
    return 1;
  }

  console.log(
    `✅ 扫了 ${sources.length} 个源文件，${hits.length} 处 DOM 注入，全部在白名单内（${ALLOWED.length} 条）。`,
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
