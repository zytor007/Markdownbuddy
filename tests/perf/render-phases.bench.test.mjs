#!/usr/bin/env node
/**
 * `render-phases.bench.mjs`（解析成本分相）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 这份文件里**不跑基准**
 *
 * 与 `ten-mb.bench.test.mjs` 同款：基准一次要好几秒（10MB 分词 ~0.8s × 多次），
 * 塞进 `test:perf` 会让它从秒级变十几秒，而**慢的判据迟早被跳过**。所以这里全是
 * **源码文本判据**（毫秒级），管的是基准自己会不会**静默漂掉**。
 *
 * ## 要防的漂
 *
 * 1. **复现漂了**（首要）：基准的 A 相不调 `engineFor`（它没导出），而是 import 同一套
 *    插件、按同一组选项**复现**一个引擎只调 `.parse()`。`engineFor` 改了选项 / 插件，
 *    复现就少算或多算规则的成本，而基准**照样绿、照样出一个看着正常的占比**。
 *    所以把 `engineFor` 的配置与基准的复现**两边一起钉住**。
 * 2. **相位分解漂了**：B = 总量 − A 是这份基准的命根子。有人把 A 改成量别的
 *    （比如量 `renderDocumentParts`），占比就在答非所问。钉住"量 parse、量 renderDocument、
 *    两者相减"这三件事都在。
 * 3. **研究数据混进回归存档**：本份**不是** §6.3 门槛的代理，刻意不 emit `--json`、
 *    不进 `PROXIES`。有人给它接上存档，等于给随机器漂的相位记基线。钉住它没被接进去。
 * 4. **没人跑**：基准不在 `pnpm perf` 的串里就等于不存在。钉住它在串里。
 *
 * ⚠️ 这些判据读源码当文本，保证的是"某段文本在不在"，不是"跑起来什么行为"。
 * 这是刻意取舍：上面几种漂全都**静默**，除了钉文本没有更便宜的抓手。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { MarkdownIt, measureParse } from '../../packages/md-render/tests/measure-parse.mjs';
import { renderDocument } from '../../packages/md-render/src/index.ts';
import { PROXIES } from './metrics.mjs';

const BENCH = fileURLToPath(new URL('./render-phases.bench.mjs', import.meta.url));
const RENDER = fileURLToPath(new URL('../../packages/md-render/src/render.ts', import.meta.url));
const MANIFEST = fileURLToPath(new URL('../../package.json', import.meta.url));

const benchSource = readFileSync(BENCH, 'utf8');
const renderSource = readFileSync(RENDER, 'utf8');

// ---------------------------------------------------------------------------
// 切函数体 / 读常量的小工具（与 ten-mb.bench.test.mjs 同款）
// ---------------------------------------------------------------------------

/** 把注释与字符串字面量换成空格（长度不变），好按大括号安全配对。 */
function blankOut(source) {
  const out = [...source];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        out[index] = ' ';
        index += 1;
      }
      continue;
    }
    if (char === '/' && next === '*') {
      out[index] = ' ';
      out[index + 1] = ' ';
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] !== '\n') {
          out[index] = ' ';
        }
        index += 1;
      }
      if (index < source.length) {
        out[index] = ' ';
        out[index + 1] = ' ';
        index += 2;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      out[index] = ' ';
      index += 1;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') {
          out[index] = ' ';
          index += 1;
        }
        if (index < source.length && source[index] !== '\n') {
          out[index] = ' ';
        }
        index += 1;
      }
      if (index < source.length) {
        out[index] = ' ';
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return out.join('');
}

/** 切出 marker 之后函数体那一段（按括号深度跳过参数表，含解构里的 `{`）。 */
function bodyOf(source, marker) {
  const from = source.indexOf(marker);
  assert.ok(from >= 0, `源码里找不到「${marker}」—— 改名了，本文件要跟着改`);
  let depth = 0;
  let open = -1;
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (char === '{') {
      if (depth === 0) {
        open = index;
        break;
      }
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
    }
  }
  assert.ok(open >= 0, `「${marker}」后面找不到函数体的大括号`);
  let body = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') {
      body += 1;
    } else if (source[index] === '}') {
      body -= 1;
      if (body === 0) {
        return source.slice(open + 1, index);
      }
    }
  }
  return assert.fail(`「${marker}」的大括号没配平`);
}

/** 读 `const NAME = 数字;`，取不到就抛（不许静默给 0）。 */
function constantOf(source, name) {
  const match = new RegExp(`const ${name} = ([0-9_]+(?:\\.[0-9]+)?);`).exec(source);
  assert.ok(match !== null, `源码里找不到常量 ${name}`);
  return Number(match[1].replaceAll('_', ''));
}

// ---------------------------------------------------------------------------
// ① 夹具自检（工作约定 4）
// ---------------------------------------------------------------------------

test('⚠️ 切函数体 / 读常量先自检（解构参数里的 `{` 不许骗过配对）', () => {
  const sample = blankOut(`
    // 注释里有 { } 和引号 '
    function target({ a, b }) {
      const x = callOne(1);
      callTwo(x, "字符串 { }");
    }
  `);
  const body = bodyOf(sample, 'function target(');
  assert.ok(body.includes('callOne('), '切出来的不是 target 的函数体');
  assert.ok(!body.includes('callTwo(x, "'), '字符串没被空白化');
  assert.ok(!body.includes('注释里有'), '注释没被空白化');
  assert.equal(constantOf('const A = 15;', 'A'), 15);
  assert.equal(constantOf('const B = 1_000;', 'B'), 1000);
  assert.throws(() => constantOf('const C = 1 + 1;', 'C'), /找不到常量 C/);
});

// ---------------------------------------------------------------------------
// ② 复现的两边一起钉（首要防漂）
// ---------------------------------------------------------------------------

test('⚠️ 生产侧 `engineFor` 的引擎配置逐字冻结', () => {
  const body = bodyOf(blankOut(renderSource), 'function engineFor(');
  // 四个构造选项（linkify 是参数，单独钉）。
  for (const option of ['html: false', 'typographer: false', 'breaks: false']) {
    assert.ok(body.includes(option), `engineFor 少了选项「${option}」—— 基准的复现要跟着改`);
  }
  assert.ok(/\blinkify\b/.test(body), 'engineFor 不再按 linkify 建引擎 —— 复现要跟着改');
  // 两条引擎规则（脚注 / 公式）与 fuzzyLink。
  assert.ok(body.includes('footnotePlugin('), 'engineFor 没装 footnotePlugin —— A 相会少算脚注规则');
  assert.ok(body.includes('mathPlugin('), 'engineFor 没装 mathPlugin —— A 相会少算公式规则');
  assert.ok(body.includes('configureAutolinks(created.linkify)'), 'engineFor 的 fuzzyLink 变了 —— 复现要跟着改');
});

test('⚠️ 基准侧 `replicatedEngine` 与 engineFor 同口径', () => {
  const body = bodyOf(blankOut(benchSource), 'function replicatedEngine(');
  for (const option of ['html: false', 'linkify: true', 'typographer: false', 'breaks: false']) {
    assert.ok(body.includes(option), `复现引擎少了选项「${option}」—— 与 engineFor 脱钩了`);
  }
  assert.ok(body.includes('footnotePlugin('), '复现引擎没装 footnotePlugin');
  assert.ok(body.includes('mathPlugin('), '复现引擎没装 mathPlugin');
  assert.ok(body.includes('configureAutolinks(md.linkify)'), '复现引擎的 fuzzyLink 与 engineFor 对不上');
});

test('⚠️ 复现引擎的保真核对在基准里（脚注 / 公式 token 真的产出来）', () => {
  // 光钉配置文本还不够：基准运行时真的拿探针验证了规则装上没有。这两条 check 要在。
  assert.ok(
    benchSource.includes("type.startsWith('footnote')"),
    '基准没有脚注 token 的保真核对 —— 复现引擎装没装脚注规则没人验',
  );
  assert.ok(
    benchSource.includes("type.startsWith('math')"),
    '基准没有公式 token 的保真核对 —— 复现引擎装没装公式规则没人验',
  );
});

// ---------------------------------------------------------------------------
// ③ 相位分解的命根子
// ---------------------------------------------------------------------------

test('分词和总量在同一轮渲染中计时，逐轮相减后再取中位数', () => {
  const body = bodyOf(blankOut(benchSource), 'function phases(');
  assert.ok(body.includes('measureParse(() => renderDocument(src))'));
  assert.ok(body.includes('stats(samples.map(sample => sample.tree)).p50'));
  const ticks = [0, 2, 22, 27];
  const sample = measureParse(() => renderDocument('# Test\n\nBody'), () => ticks.shift());
  assert.deepEqual(sample, { total: 27, parse: 20, tree: 7 });
  assert.equal(ticks.length, 0);
});

test('探针拒绝漏测和重复分词，并在失败后恢复原方法', () => {
  const original = MarkdownIt.prototype.parse;
  assert.throws(() => measureParse(() => {}), /received 0/);
  assert.throws(() => measureParse(() => { renderDocument('one'); renderDocument('two'); }), /received 2/);
  assert.throws(() => measureParse(() => { throw new Error('failed'); }), /failed/);
  assert.equal(MarkdownIt.prototype.parse, original);
});

// ---------------------------------------------------------------------------
// ④ 阈值冻结
// ---------------------------------------------------------------------------

test('阈值的值逐字冻结（工作约定 18）', () => {
  const FROZEN = {
    SCALING_MAX_RATIO: 15,
    VACUITY_FLOOR_MS: 100,
    WARMUP: 1,
    ITERATIONS: 5,
  };
  const actual = Object.fromEntries(
    Object.keys(FROZEN).map((name) => [name, constantOf(benchSource, name)]),
  );
  assert.deepEqual(actual, FROZEN, '基准的阈值变了 —— 改它等于改"什么算达标"，要单独说明理由');
});

// ---------------------------------------------------------------------------
// ⑤ 它是研究证据，不是回归存档项
// ---------------------------------------------------------------------------

test('⚠️ 不进 §6.3 存档：PROXIES 没有它，基准也不 emit --json', () => {
  assert.ok(
    !PROXIES.some((proxy) => proxy.script.includes('render-phases')),
    'render-phases 被接进了 PROXIES —— 它是研究证据不是门槛代理，不该进回归存档',
  );
  assert.ok(
    !benchSource.includes('<<<PERF-JSON>>>'),
    '基准 emit 了 PERF-JSON —— 研究数据不该进存档（会随机器漂，无门槛可判）',
  );
});

// ---------------------------------------------------------------------------
// ⑥ 它得真的被门禁跑到
// ---------------------------------------------------------------------------

test('`render-phases.bench.mjs` 在 `pnpm perf` 的串里（否则它永远不会跑）', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const perf = manifest.scripts?.perf ?? '';
  assert.ok(
    perf.includes('tests/perf/render-phases.bench.mjs'),
    `package.json 的 perf 串里没有 render-phases.bench.mjs：${perf}`,
  );
});
