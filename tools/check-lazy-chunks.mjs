#!/usr/bin/env node
/**
 * 懒加载门禁 —— 守的是"两个图引擎**不在**首屏入口 chunk 里，而且是**懒加载**进来的"。
 *
 *     node tools/check-lazy-chunks.mjs          # 读 apps/desktop/dist
 *     node tools/check-lazy-chunks.mjs <目录>    # 读指定产物目录（用于测试）
 *
 * ## 为什么这道门禁落在**产物**上，而不是断言"源码里写了 `import()`
 *
 * 因为"写了 `import()`"与"首屏不背它的体积"是两件事，而它们分叉的方式**每一道
 * 别的门禁都看不见**：
 *
 * | 源码 | 产物 | 只断言源码会怎样 |
 * |---|---|---|
 * | `import('mermaid')` | 独立 chunk ✅ | 绿（对） |
 * | 静态 `import mermaid from 'mermaid'` | 进入口 chunk ❌ | 绿（**漏报**） |
 * | `import(/* @vite-ignore *\/ 'mermaid')` | 产物里原样保留说明符，**浏览器解析不到** | 绿（**漏报**） |
 *
 * 第三行是真事：T8c 为了让"包还没装时 `pnpm test` 不炸"挂了 `@vite-ignore`，
 * 而它的代价是打包器**不解析**那个说明符 —— 真机上图永远渲染不出来（降级成源码块，
 * 不报错）。T8d 把包装上之后才把这条修掉。
 *
 * ## 判据的四条腿
 *
 * 每个引擎各两条，**正反配对**：
 *
 * 1. **反向**：入口 chunk 里**不含**这个引擎的特征串 ⇒ 本体没被打进入口；
 * 2. **正向**：产物里**存在**含该特征串的 chunk ⇒ 本体确实在产物里（不是被摇掉了）。
 *    少了这一条，第 1 条会因为"引擎根本没打进来"而**假绿**；
 * 3. **接缝**：沿入口可达的模块依赖，检查图引擎由 `import()` 载入。
 *    少了这一条，"有人改成静态 import 但 vite 恰好还是拆了 chunk"会漏过去。
 * 4. **前置自检**：入口 chunk 读出来不能是空的 —— 读空文件会让第 1 条对**每个**
 *    特征串都成立，于是整道门禁静默变绿。
 *
 * ## 特征串是怎么挑的（两个都实测过）
 *
 * * **mermaid** → `themeVariables`：mermaid 的配置项名，引擎 chunk 里 62 处、
 *   入口里 0 处。⚠️ **不能**用 `mermaid` 这个词 —— 入口里有 18 处（语言别名表、
 *   `GRAPH_ENGINES`、适配器里的错误文案），也不能用 `flowchart` / `sequenceDiagram`
 *   —— Prism 的 mermaid 语法高亮定义也使用这些词。
 * * **echarts** → `zrender`：它的渲染层，引擎 chunk 里 2 处、入口里 0 处。
 *
 * ## 它**不**在 `pnpm test` 里
 *
 * 因为它要一份 `pnpm build:desktop` 的产物（十几秒 + 沙箱里跑不动 fs）。
 * 定位是"**发布前**跑的那一道"，与 `pnpm perf` 同类。产物不存在时退出 2
 * （"没法检查" ≠ "产物合格"，与 `check-js-licenses.mjs` 的口径一致）。
 */

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

/** 产物目录（相对本文件）。 */
const DEFAULT_DIST = fileURLToPath(new URL('../apps/desktop/dist/', import.meta.url));

/**
 * 入口 chunk 的最小体积（字符数）。
 *
 * 只用来挡住"读了个空文件 / 读错了文件"—— 那种情况下每一条"入口里不含 X"都会
 * 成立，整道门禁变成空操作。真入口有 250 万字符量级，1 万是个极宽的底线。
 */
export const MIN_ENTRY_LENGTH = 10_000;

/**
 * 要守的引擎，以及各自的**判别串**。
 *
 * 判别串必须满足两条：引擎 chunk 里出现、入口 chunk 里不出现。两条都要实测 ——
 * 猜一个串的结果是门禁要么永远绿（入口里恰好也有），要么永远红（引擎里没有）。
 */
export const ENGINES = [
  { name: 'mermaid', signature: 'themeVariables' },
  { name: 'echarts', signature: 'zrender' },
];

// Stop at engine code. Its own import of a diagram type cannot establish
// that the application can load the engine in the first place.
function traceApplicationImports(entry, files, engines) {
  const pending = [entry];
  const visited = new Set();
  const eagerEngines = new Set();
  const lazyEngines = new Set();

  while (pending.length > 0) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    visited.add(name);
    const source = ts.createSourceFile(name, files.get(name), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    function visit(node) {
      const dynamic = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
      let specifier;
      if (dynamic) {
        specifier = node.arguments[0];
      } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        specifier = node.moduleSpecifier;
      }
      if (specifier && ts.isStringLiteralLike(specifier) && specifier.text.startsWith('./')) {
        const target = specifier.text.slice(2);
        if (engines.has(target)) {
          (dynamic ? lazyEngines : eagerEngines).add(target);
        } else if (files.has(target)) {
          pending.push(target);
        }
      }
      ts.forEachChild(node, visit);
    }
    ts.forEachChild(source, visit);
  }
  return { eagerEngines, lazyEngines };
}

/**
 * 核心判据（**纯数据**，不碰文件系统）。
 *
 * @param entryName 入口 chunk 的文件名（从 `index.html` 里解析出来的）
 * @param files `Map<文件名, 源码>`，只含 `.js` 产物
 */
export function inspectChunks(entryName, files) {
  const problems = [];
  const entry = files.get(entryName);

  if (entry === undefined) {
    return {
      entry: null,
      entrySize: 0,
      engines: [],
      problems: [`入口 chunk ${entryName} 不在产物里 —— \`index.html\` 引用的文件与磁盘上的对不上`],
    };
  }

  // 前置自检：读空文件会让下面每一条"入口里不含 X"都成立。
  if (entry.length < MIN_ENTRY_LENGTH) {
    problems.push(
      `入口 chunk 只有 ${entry.length} 个字符（底线 ${MIN_ENTRY_LENGTH}）—— ` +
        `读空文件会让"入口里不含引擎"这条判据对每个引擎都成立，门禁静默变绿`,
    );
  }

  const candidates = ENGINES.map(engine => ({
    ...engine,
    holders: [...files.keys()].filter(name => name !== entryName && files.get(name).includes(engine.signature)),
  }));
  const targets = new Set(candidates.flatMap(engine => engine.holders));
  const { eagerEngines, lazyEngines } = traceApplicationImports(entryName, files, targets);
  const engines = candidates.map((engine) => {
    const { holders } = engine;
    const inEntry = entry.includes(engine.signature) || holders.some(holder => eagerEngines.has(holder));

    if (inEntry) {
      problems.push(
        `${engine.name} 的引擎本体被打进入口 chunk 或被应用模块静态引用。` +
          `（多半是源码里从动态 \`import()\` 改成了静态 \`import\`。）`,
      );
    }
    if (holders.length === 0 && !inEntry) {
      problems.push(
        `${engine.name} 的引擎本体**不在产物里** —— 没有 chunk 含判别串 ` +
          `\`${engine.signature}\`。要么它没被打进来，要么判别串失效了（先复核判别串）。`,
      );
    }
    const seam = holders.some(holder => lazyEngines.has(holder));
    if (holders.length > 0 && !seam) {
      problems.push(
        `入口可达的应用模块没有指向 ${engine.name} 引擎的 \`import()\` —— ` +
          `本体在产物里，但入口没有动态引用它（它成了死 chunk，或者引用方式变了）。`,
      );
    }

    return { name: engine.name, signature: engine.signature, holders, inEntry, seam };
  });

  return { entry: entryName, entrySize: entry.length, engines, problems };
}

/** 从 `index.html` 里解析出入口 chunk 的文件名。解析不出来返回 `null`。 */
export function readEntryName(html) {
  // 只认 `<script ... src="assets/xxx.js">` 里的那个 —— 产物目录下只有它是入口。
  const match = /<script[^>]*\ssrc="([^"]+\.js)"/.exec(html);
  if (match === null) return null;
  // `assets/index-XXXX.js` → `index-XXXX.js`（判据按文件名匹配，不按路径）。
  const parts = match[1].split('/');
  return parts[parts.length - 1];
}

/** 读一个产物目录，返回 `{ entryName, files }`。 */
function readDist(directory) {
  const html = readFileSync(join(directory, 'index.html'), 'utf8');
  const entryName = readEntryName(html);
  if (entryName === null) {
    throw new Error(`${join(directory, 'index.html')} 里找不到 <script src="…js"> —— 产物形态变了`);
  }

  const assetsDirectory = join(directory, 'assets');
  const files = new Map();
  for (const name of readdirSync(assetsDirectory)) {
    // 只读 `.js`：`.js.map` 里含有源码原文（会带着引擎的判别串），读它等于自己骗自己。
    if (!name.endsWith('.js')) continue;
    files.set(name, readFileSync(join(assetsDirectory, name), 'utf8'));
  }
  return { entryName, files };
}

export function main(argv = process.argv.slice(2)) {
  const directory = argv[0] ?? DEFAULT_DIST;

  try {
    statSync(directory);
  } catch {
    console.error(`\n❌ 产物目录不存在：${directory}`);
    console.error('这道门禁要读构建产物，请先跑 `pnpm build:desktop`。\n');
    return 2;
  }

  let entryName;
  let files;
  try {
    ({ entryName, files } = readDist(directory));
  } catch (error) {
    console.error(`\n❌ 读不了产物：${String(error.message ?? error)}\n`);
    return 2;
  }

  const report = inspectChunks(entryName, files);

  const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
  console.log(`\n入口 chunk：${report.entry}（${kb(report.entrySize)}）`);
  for (const engine of report.engines) {
    // 只列前几个 chunk：mermaid 的判别串会命中它全部的图型 chunk（二十来个，
    // 它们共用配置处理），全列出来会把报告淹掉 —— 判据是"入口不含 + 产物里有
    // + 入口有接缝"，与"命中几个"无关。
    const shown = engine.holders.slice(0, 3).join('、');
    const rest = engine.holders.length > 3 ? ` 等 ${engine.holders.length} 个` : '';
    const where = engine.holders.length === 0 ? '**不在产物里**' : `${shown}${rest}`;
    console.log(
      `${engine.name.padEnd(8)} 判别串 \`${engine.signature}\` → ` +
        `${engine.inEntry ? '❌ 被提前加载' : '✅ 按需加载'}；chunk：${where}；` +
        `接缝 ${engine.seam ? '✅' : '❌'}`,
    );
  }

  if (report.problems.length > 0) {
    console.error(`\n❌ ${report.problems.length} 条不通过：\n`);
    for (const problem of report.problems) console.error(`   ${problem}`);
    console.error('');
    return 1;
  }

  console.log(`\n✅ ${report.engines.length} 个引擎都不在首屏入口 chunk 里，且都由 \`import()\` 懒加载。\n`);
  return 0;
}

/**
 * 本文件是被 `node` 直接执行的，还是被 `import` 的。
 *
 * `argv[1]` 必须过 `realpathSync`（经符号链接执行时它是链接路径，而
 * `import.meta.url` 已经是真实路径），否则门禁**静默空转并退出 0**。
 * 与 `check-js-licenses.mjs` 里那个 `invokedDirectly()` 逐字同款。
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
