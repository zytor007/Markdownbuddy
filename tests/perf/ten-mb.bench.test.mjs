#!/usr/bin/env node
/**
 * `ten-mb.bench.mjs`（10MB 全链路基准）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 这份文件里**不跑基准**
 *
 * `tests/perf/*.test.mjs` 由 `pnpm test:perf` 跑，而 `ten-mb.bench.mjs` 一次要
 * 十秒出头（解析 10MB 就要 0.9 秒 × 4 次）。把基准塞进用例里，`test:perf` 会从
 * 秒级变成十几秒 —— 而**慢的判据迟早会被人跳过**（工作约定 5 的同一件事：
 * 一个没人愿意等的门禁，最后一定会被 `|| true` 掉）。
 *
 * 所以这里全部是**源码文本判据**：读两个脚本的源码、断言几件结构上的事。
 * 它们跑起来是毫秒级的，而它们管的是**基准自己会不会静默漂掉**。
 *
 * ## 要防的四种漂
 *
 * 1. **重放漂了**：`ten-mb.bench.mjs` 的 §③ 是**重放** `sync()` 的调用序列
 *    （`sync()` 逐句都要 DOM，裸 Node 里调不起来）。`sync()` 哪天多调一次
 *    `computeViewport`，重放就少算一半的活，而**它照样绿**。
 * 2. **重放跑到生产不走的路径上**：生产代码 `measureWindow` 只量**未实测**的块；
 *    重放若整窗每帧重量一遍，每帧的 Fenwick 更新会多出几十倍（工作约定 21）。
 * 3. **噪声地板把容差吞掉**：`judgeOne` 先判地板再判比值，地板一旦接近测量值本身，
 *    这一项就永远返回 `noise`、永远不判红（工作约定 26）。
 *    本脚本第一版就是 20µs 的地板配 10.6µs 的测量值。
 * 4. **两档退化成一档**（⚠️ **突变验证补的**）：`RUNS` 只剩"全程遍历"的话，
 *    "每帧新建 100 块"会重新变成唯一那个数字 —— 而那正是文件头说的"最容易被
 *    读错的一处"；存档改取稳态那一档的话，门禁对"跳"变慢**完全失明**。
 *    两件事此前**一条判据都没有**（实测：全套 136 条不红）。
 *
 * ⚠️ 这些判据**读源码当文本**，所以它们保证的是"某段文本在不在"，
 * 不是"那段代码跑起来是什么行为"。这是刻意的取舍：那几种漂全都**静默**
 * （门禁照跑、报告照出、数字照有），除了钉文本没有更便宜的抓手。
 * 每一处的失败信息都指名"要跟着改的是哪一份"。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_TOLERANCE } from './baseline.mjs';
import { metricById } from './metrics.mjs';

/** 被测的基准脚本。 */
const BENCH = fileURLToPath(new URL('./ten-mb.bench.mjs', import.meta.url));

/** 被重放的那份生产代码（`sync()` 的家）。 */
const VIRTUAL = fileURLToPath(new URL('../../apps/desktop/src/reading/virtual.ts', import.meta.url));

/** 存档 —— 里面记着两个指标的 p50，地板判据要拿它算。 */
const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url));

const benchSource = readFileSync(BENCH, 'utf8');

// ---------------------------------------------------------------------------
// 从源码里切函数体 / 读常量的小工具
// ---------------------------------------------------------------------------

/**
 * 把注释与字符串字面量换成空格（长度不变）。
 *
 * 只为了能安全地按大括号配对：一段注释里的 `{` 会让配对算错，而配对算错的后果是
 * "切出来的函数体多一段或少一段"，于是**判据静默地看错地方**。
 * 不用正则一把梭是因为正则分不清"字符串里的 `//`"与"真的行注释"。
 */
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

/**
 * 切出 `marker` 之后**函数体**的那一段（不含大括号本身）。
 *
 * `marker` 用一段**短而稳定**的前缀（比如 `'const sync = ('`），
 * 而不是整行签名 —— 签名会变（改个参数名就红），前缀不会。
 *
 * ⚠️ **不能直接找 marker 之后第一个 `{`。** 第一版就是这么写的，于是
 * `function scrollThrough({ step, from })` 切出来的是 ` step, from ` 12 个字符
 * —— **解构参数里那个 `{` 骗过了配对**，而三条判据全部静默地看错地方
 * （`callSequence` 返回空数组 ⇒ 报"序列对不上"，把人往错的方向带）。
 *
 * 正确的做法是**按括号深度找**：跳过参数表（含解构与类型里的括号），
 * 遇到第一个"不在任何括号里"的 `{` 才是函数体。
 */
function bodyOf(source, marker) {
  const from = source.indexOf(marker);
  assert.ok(from >= 0, `源码里找不到「${marker}」—— 这段代码改名了，本文件要跟着改`);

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
  return assert.fail(`「${marker}」的大括号没配平 —— 源码被切坏了`);
}

/** 读一个 `const NAME = 数字;` 常量。**取不到就抛**（不许静默给 0）。 */
function constantOf(source, name) {
  const match = new RegExp(`const ${name} = ([0-9_]+(?:\\.[0-9]+)?);`).exec(source);
  assert.ok(match !== null, `源码里找不到常量 ${name} —— 它被改名或改成了表达式`);
  return Number(match[1].replaceAll('_', ''));
}

/** 某个函数体里按出现顺序列出的调用名（只认给定的词表）。 */
function callSequence(body, vocabulary) {
  const pattern = new RegExp(`\\b(${vocabulary.join('|')})\\(`, 'g');
  return [...body.matchAll(pattern)].map((match) => match[1]);
}

/**
 * 把 `const RUNS = [...]` 那个数组切成**每一档**的原文（含大括号）。
 *
 * ⚠️ 切分要在 `blankOut()` 之后做（注释里的 `[` / `{` 会让配对算错），
 * 但**取字段值要在原文上做** —— `blankOut()` 把字符串内容换成空格，
 * `key: 'traverse'` 会变成 `key:           `，读出来是空的。
 * 两者长度一致（`blankOut` 明说了"长度不变"），所以按同一组下标切原文即可。
 */
function runsOf(source) {
  const marker = 'const RUNS = [';
  const from = source.indexOf(marker);
  assert.ok(from >= 0, `源码里找不到「${marker}」—— RUNS 改名了，本文件要跟着改`);
  const open = source.indexOf('[', from);

  let depth = 0;
  let close = -1;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '[') {
      depth += 1;
    } else if (source[index] === ']') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  assert.ok(close > open, '`RUNS` 的方括号没配平 —— 源码被切坏了');

  const blanked = blankOut(source.slice(open, close + 1));
  const raw = source.slice(open, close + 1);

  const runs = [];
  let inner = 0;
  let start = -1;
  for (let index = 0; index < blanked.length; index += 1) {
    if (blanked[index] === '{') {
      if (inner === 0) {
        start = index;
      }
      inner += 1;
    } else if (blanked[index] === '}') {
      inner -= 1;
      if (inner === 0) {
        runs.push(raw.slice(start, index + 1));
      }
    }
  }
  assert.ok(runs.length > 0, '`RUNS` 里一档都没有 —— 它被清空了');
  return runs;
}

/** 读一档里的一个字面量字段（`key` / `step` / `reachesEnd`）。取不到就抛。 */
function fieldOf(run, name) {
  // ⚠️ 值的结束符有**两个**：`,`（本文件里的写法）与 `}`（一档只有这一个字段时）。
  // 少了 `}` 的话，`{ ..., reachesEnd: true }` 会读出 `'true }'` —— 一条**看起来
  // 在断言、其实永远不相等**的判据。自检用例里当场撞到过。
  const match = new RegExp(`\\b${name}:\\s*([^,}\\n]+)`).exec(run);
  assert.ok(match !== null, `这一档里没有 ${name}: —— RUNS 的形状变了，本文件要跟着改`);
  return match[1].trim();
}

// ---------------------------------------------------------------------------
// ① 先自检夹具：下面几条判据全靠它
// ---------------------------------------------------------------------------

test('⚠️ 切函数体 / 读常量这两个小工具先自检（工作约定 4）', () => {
  // ⚠️ 这条是**被一个真事故逼出来的**：`bodyOf` 的第一版直接找 marker 之后
  // 第一个 `{`，于是 `function scrollThrough({ step, from })` 切出来的是
  // ` step, from ` 12 个字符 —— **解构参数里的 `{` 骗过了配对**。
  // 后果不是"某条判据红"，而是三条判据**一起静默地看错地方**：
  // `callSequence` 返回空数组，报出来的是"序列对不上了"，把人往"sync() 改了"
  // 那个方向带 —— 而 sync() 一个字都没动。
  //
  // 夹具自己不先自检，"看起来有判据" 与 "那一支被走到过" 就分不开了。
  const sample = blankOut(`
    // 这段注释里有大括号 { } 和引号 ' ，空白化必须把它们吃掉
    function outer() {
      const inner = ({ a, b }) => { return a + b; };
      return inner({ a: 1, b: 2 });
    }
    function target({ step, from }) {
      const x = callOne(1);
      callTwo(x, "带大括号的字符串 { }");
    }
  `);

  const body = bodyOf(sample, 'function target(');
  assert.ok(
    body.includes('callOne('),
    '切出来的不是 target 的函数体 —— 解构参数里的 `{` 骗过了配对',
  );
  assert.ok(!body.includes('callTwo(x, "带'), '字符串没有被空白化 —— 引号会被当成语法');
  assert.ok(!body.includes('function outer'), '切过头了：把前面的函数也切进来了');
  assert.ok(!body.includes('这段注释'), '注释没有被空白化 —— 注释里的大括号会让配对算错');

  // 箭头函数那种"参数表后面是 `=>` 而不是 `)`"的形状也要能切
  const arrow = blankOut('const alpha = (x: number, y: number): number => { return x + y; };');
  assert.ok(
    bodyOf(arrow, 'const alpha = (').includes('return x + y'),
    '箭头函数的函数体切不出来 —— `sync()` 就是这种形状',
  );

  // 读常量：取不到必须抛，不许静默给 0（`0` 会让"地板小于容差"永远成立）
  assert.equal(constantOf('const A = 1500;', 'A'), 1500);
  assert.equal(constantOf('const B = 0.0005;', 'B'), 0.0005);
  assert.equal(constantOf('const C = 6_000;', 'C'), 6000);
  assert.throws(() => constantOf('const D = 1 + 1;', 'D'), /找不到常量 D/);
  assert.throws(() => constantOf('const E = 1;', 'F'), /找不到常量 F/);

  // ⚠️ 切数组的两个小工具也要自检（它们是**补判据时新加的**，同款风险）。
  // 关键差别：切分要在空白化之后做（注释里的 `[` / `{` 会让配对算错），
  // 而**取值要在原文上做** —— `blankOut()` 会把 `key: 'traverse'` 里的字符串
  // 内容换成空格，在空白化的文本上取值只会拿到空串，于是"两档的 key 一样"
  // 这种假结论会**静默**成立。下面两条就是钉这个差别的。
  const sampleRunsSource = `
    const RUNS = [
      { key: 'traverse', step: traversalStep, reachesEnd: true },
      { key: 'steady', step: STEADY_STEP_PX, reachesEnd: false },
    ];
  `;
  const sampleRuns = runsOf(sampleRunsSource);
  assert.equal(sampleRuns.length, 2, '`RUNS` 的两档没切开');
  assert.deepEqual(sampleRuns.map((run) => fieldOf(run, 'key')), ["'traverse'", "'steady'"]);
  assert.deepEqual(sampleRuns.map((run) => fieldOf(run, 'reachesEnd')), ['true', 'false']);
  assert.equal(fieldOf(sampleRuns[0], 'step'), 'traversalStep');
  assert.equal(fieldOf(sampleRuns[1], 'step'), 'STEADY_STEP_PX');
  assert.throws(() => fieldOf(sampleRuns[0], 'nope'), /没有 nope:/);

  // 反面：**在空白化的文本上**取值只会拿到空串 —— 这就是"取值要在原文上做"的理由。
  assert.equal(
    fieldOf(runsOf(blankOut(sampleRunsSource))[0], 'key'),
    '',
    '在空白化的文本上居然还能取到 key —— `blankOut` 的行为变了，本文件的切分方式要复核',
  );
});

// ---------------------------------------------------------------------------
// ② 重放的那条序列
// ---------------------------------------------------------------------------

test('⚠️ `sync()` 的调用序列逐字冻结 —— 改了就让本用例红（工作约定 18）', () => {
  // ⚠️ **这条是本文件存在的首要理由。** `ten-mb.bench.mjs` 的 §③ 不调 `sync()`
  // （它逐句都要 DOM），而是**按顺序重放**它里面那几步纯计算。重放与实际之间
  // 没有任何自动联系：`sync()` 多调一次 `computeViewport`，重放就少算一半的活，
  // 而基准**照样打印出一个看着很正常的数字、照样绿**。
  //
  // 所以把序列本身写死在这里。`sync()` 改了 → 这条红 → 失败信息指名要改哪一份。
  const body = bodyOf(blankOut(readFileSync(VIRTUAL, 'utf8')), 'const sync = (');
  const sequence = callSequence(body, [
    'refreshElements',
    'computeViewport',
    'applyWindow',
    'measureWindow',
    'writeSpacers',
  ]);

  assert.deepEqual(
    sequence,
    [
      'refreshElements', // 先把"哪个块是哪个元素"从 DOM 里对回来
      'computeViewport', // 第一遍：视口落在哪几块
      'applyWindow', // 拆 / 挂
      'measureWindow', // 量高度 + 补偿
      'computeViewport', // **第二遍**：回填改了 total() 与落点
      'applyWindow', // 窗口变了才补挂
      'writeSpacers', // 按**新**模型写占位高
    ],
    '`sync()` 的调用序列变了 —— `ten-mb.bench.mjs` 的 §③ 重放的是这条序列，' +
      '它的 `scrollThrough()` 必须跟着改，否则基准在量一件与实际不同的事',
  );
});

test('⚠️ 第二遍 `computeViewport` 是序列的一部分，不是"可选的优化"', () => {
  // 单独钉一次：这一遍是**载荷性**的（回填改了 `total()` 与视口落点，不重算的
  // 症状是"滚动条按估算走、内容按实测摆"）。有人把它当成"重复劳动"删掉时，
  // 上面那条也会红 —— 但那条的失败信息说的是"序列变了"，
  // 这一条说的是"你删掉的是为什么"，两者对读的人价值不同。
  const body = bodyOf(blankOut(readFileSync(VIRTUAL, 'utf8')), 'const sync = (');
  const sequence = callSequence(body, ['computeViewport', 'applyWindow']);
  assert.deepEqual(
    sequence,
    ['computeViewport', 'applyWindow', 'computeViewport', 'applyWindow'],
    '两遍 computeViewport / applyWindow 的形状变了 —— 重放要跟着改，且第二遍不能省',
  );
});

test('重放的那一侧也钉住：`scrollThrough` 里各调两次', () => {
  // 上面两条盯的是**被重放的**那一侧。这一条盯**重放的**那一侧：
  // 两边必须一起动。只改一边的症状是"基准量的是半帧"，而它照样绿。
  const body = bodyOf(blankOut(benchSource), 'function scrollThrough(');
  assert.deepEqual(
    callSequence(body, ['computeViewport', 'planMount']),
    ['computeViewport', 'planMount', 'computeViewport', 'planMount'],
    '`ten-mb.bench.mjs` 的 `scrollThrough()` 与 `sync()` 的序列对不上了 —— 两边要一起改',
  );
});

test('⚠️ 重放必须照抄 `measureWindow` 的 `isMeasured` 守卫（工作约定 21）', () => {
  // 生产代码 `measureWindow` 的第一句是
  // `if (model.isMeasured(index) || !elements.has(index)) continue;`
  // —— 它**只量还没量过的块**。
  //
  // 少了这个守卫的重放会整窗每帧重量一遍：那是一条**生产里不存在**的路径
  // （工作约定 21），而且它看起来更"充分"、跑出来也只是慢一点 ——
  // 每帧的 Fenwick 更新会多出几十倍，报告上没有任何异常。
  // 本脚本第一版就是这样，报出的"每帧回填 127.6 块"是假的。
  const body = bodyOf(blankOut(benchSource), 'function scrollThrough(');
  assert.ok(
    /model\.isMeasured\(/.test(body),
    '`scrollThrough()` 里没有 `model.isMeasured(` —— 它在整窗每帧重量一遍，' +
      '而生产代码只量未实测的块。重放跑到生产不走的路径上了',
  );
});

// ---------------------------------------------------------------------------
// ②b 两档速度 —— 本批最容易被读错的一处
// ---------------------------------------------------------------------------
//
// ⚠️ **这一节是突变验证逼出来的。** 补之前，"把稳态那一档整个删掉"与
// "存档改取稳态那一档"这两件事**全套 136 条判据一条都不红**：
//
// * 删档那一条：`RUNS` 从两档变一档，于是"每帧新建 100 块"又成了**唯一**的数字
//   —— 而那正是文件头写的"本批最容易被读错的一处"（真实值是稳态下的 0.56 块，
//   差 200 倍）。删档之后报告**照样出、照样绿**，数字还更"充分"。
// * 存档那一条：`--json` 段那句注释写着"拿稳态那一档进存档等于给自己放水 ——
//   门禁从此对'拖动滚动条变慢了'失明"。**注释说了，判据没说**（工作约定 6 的镜像）。
//
// 两条都是同一个形状：**"看起来有判据、其实那一支从没被走到过"**。

test('⚠️ 两档速度都在，而且它们**不是同一档**', () => {
  const runs = runsOf(benchSource);
  assert.deepEqual(
    runs.map((run) => fieldOf(run, 'key')),
    ["'traverse'", "'steady'"],
    '`RUNS` 少了一档 —— 只剩"全程遍历"的话，"每帧新建 100 块"会被当成滚动成本' +
      '（真实值在稳态档是 0.56 块，差 200 倍），而报告照样绿',
  );

  // 两档的步进必须**真的不同**：同一个步进等于只有一档。
  const steps = runs.map((run) => fieldOf(run, 'step'));
  assert.notEqual(
    steps[0],
    steps[1],
    '两档的步进一样 —— 那就不是两档，只是同一档跑了两遍',
  );
  // 稳态那一档必须用 `STEADY_STEP_PX`（否则那个常量是个摆设，而它被"十个阈值"钉着）。
  assert.equal(
    steps[1],
    'STEADY_STEP_PX',
    '稳态档的步进不是 `STEADY_STEP_PX` —— 那个常量被改成了摆设',
  );
  // `reachesEnd` 只对"全程遍历"成立 —— 结构核对里"窗口到末尾"那条靠它分流。
  assert.deepEqual(
    runs.map((run) => fieldOf(run, 'reachesEnd')),
    ['true', 'false'],
    '`reachesEnd` 的分布变了 —— 结构核对里"窗口到末尾"那条会挑错档',
  );
});

test('⚠️ 进存档的是**最坏那一档**，不是更便宜的稳态那一档', () => {
  // 门禁拿存档里的 p50 判回归。取稳态那一档的话，它对
  // "拖动滚动条 / Ctrl+F 跳转 / 首屏"这类**跳**变慢了会**完全失明** ——
  // 而那些正是每帧要新建整个窗口（实测最坏 129 块）的帧。
  const body = bodyOf(blankOut(benchSource), 'if (process.argv.includes(');
  assert.ok(
    body.includes('scrollResults.traverse.stats'),
    '存档取的不是 `traverse`（最坏）那一档 —— 门禁对"拖动滚动条变慢"会失明',
  );
  assert.ok(
    !body.includes('scrollResults.steady'),
    '存档里出现了稳态那一档 —— 那一档更便宜，拿它当回归基准等于给自己放水',
  );
});

// ---------------------------------------------------------------------------
// ③ 阈值：值与语义各钉一次
// ---------------------------------------------------------------------------

test('十个阈值的值逐字冻结（工作约定 18）', () => {
  // 常量的**值**必须另写死一次，否则断言与常量一起动，等于没测。
  // 左边是"我以为应该是这样"，右边是脚本里实际的数。
  const FROZEN = {
    TARGET_MS: 1500,
    REGRESSION_CEILING_MS: 6000,
    SCALING_MAX_RATIO: 15,
    VACUITY_FLOOR_MS: 100,
    FRAME_P95_CEILING_MS: 2,
    FRAME_NOISE_FLOOR_MS: 0.0005,
    PARSE_NOISE_FLOOR_MS: 36,
    VIEWPORT_HEIGHT: 900,
    FRAMES: 600,
    STEADY_STEP_PX: 50,
  };
  const actual = Object.fromEntries(
    Object.keys(FROZEN).map((name) => [name, constantOf(benchSource, name)]),
  );
  assert.deepEqual(
    actual,
    FROZEN,
    '基准的阈值变了 —— 改它等于改"什么算达标"，要单独说明理由',
  );
});

test('⚠️ `TARGET_MS` 必须等于 §6.3 里 `open-10mb` 的门槛', () => {
  // 脚本里那句 `open-10mb 预算 1500ms → PASS/FAIL` 是从 `TARGET_MS` 打的。
  // 两者脱钩的症状：条款改成 2000ms 了，基准还在拿 1500ms 说 PASS/FAIL ——
  // 一个**与条款无关**的结论，而它印在报告最显眼的位置。
  assert.equal(
    constantOf(benchSource, 'TARGET_MS'),
    metricById('open-10mb').budget,
    '`ten-mb.bench.mjs` 的 TARGET_MS 与 §6.3 的 open-10mb 门槛对不上了',
  );
});

test('⚠️ 帧预算断言必须落在**一帧**之内，否则它没有意义', () => {
  // `FRAME_P95_CEILING_MS` 的用途是"纯计算有没有开始吃掉帧预算"。
  // 它要是大于一帧（55fps ⇒ 18.2ms），那条断言就永远不会红 ——
  // 纯计算超一帧的时候帧率早就崩了，而那正是它该喊的时候。
  const frameBudget = 1000 / metricById('scroll-fps-10mb').budget;
  assert.ok(
    constantOf(benchSource, 'FRAME_P95_CEILING_MS') < frameBudget,
    `帧预算断言的余量 ${constantOf(benchSource, 'FRAME_P95_CEILING_MS')}ms ` +
      `不小于一帧 ${frameBudget.toFixed(1)}ms —— 它永远不会红`,
  );
});

test('⚠️ 两个噪声地板都不许把容差吞掉（工作约定 26）', () => {
  // `judgeOne` 的顺序是"先判噪声地板、再判比值"，所以地板一旦接近测量值本身，
  // 这一项就**永远**返回 `noise`、永远不判红 —— 门禁天天在跑，而它没有区分力。
  //
  // 拿存档里的 p50 算：容差带宽 = `DEFAULT_TOLERANCE` × p50，地板必须明显小于它。
  // ⚠️ 用 `DEFAULT_TOLERANCE` 而不是另抄一个 0.15：容差改了、地板没跟着改，
  // 正是这条判据要抓的东西。
  const archive = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const entries = archive.metrics ?? archive;

  const pairs = [
    ['parse-10mb', constantOf(benchSource, 'PARSE_NOISE_FLOOR_MS')],
    ['viewport-frame-10mb', constantOf(benchSource, 'FRAME_NOISE_FLOOR_MS')],
  ];
  for (const [id, floor] of pairs) {
    const entry = entries[id];
    assert.ok(entry !== undefined, `存档里没有 ${id} —— 基线还没重记（先跑 regression.mjs --write）`);
    const band = entry.p50 * DEFAULT_TOLERANCE;
    assert.ok(
      floor < band,
      `${id} 的噪声地板 ${floor} 不小于容差带宽 ${band}（= ${DEFAULT_TOLERANCE} × ${entry.p50}）` +
        ' —— 地板会把容差整个吞掉，这一项从此永远只报 noise、不判红',
    );
  }
});

// ---------------------------------------------------------------------------
// ④ 它得真的被门禁跑到
// ---------------------------------------------------------------------------

test('`ten-mb.bench.mjs` 在 `pnpm perf` 的串里（否则它永远不会跑）', () => {
  // 工作约定 5 的另一面：一个**没人跑**的基准与不存在没有区别。
  // `regression.mjs` 靠 `PROXIES[].script` 找基准 —— 脚本不在 `perf` 串里的话，
  // 门禁会在"这一项没有数据"上打转（或更糟：拿一份陈旧的数据去比）。
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
  );
  const perf = manifest.scripts?.perf ?? '';
  assert.ok(
    perf.includes('tests/perf/ten-mb.bench.mjs'),
    `package.json 的 perf 串里没有 ten-mb.bench.mjs：${perf}`,
  );

  // ⚠️ 顺序也是载荷性的：基准必须在 `regression.mjs` **之前**跑完，
  // 否则门禁读到的还是上一轮的 JSON（或者什么都没有）。
  const benchAt = perf.indexOf('tests/perf/ten-mb.bench.mjs');
  const gateAt = perf.indexOf('tests/perf/regression.mjs');
  assert.ok(gateAt > 0, `perf 串里没有 regression.mjs：${perf}`);
  assert.ok(
    benchAt < gateAt,
    'ten-mb.bench.mjs 排在 regression.mjs 之后 —— 门禁会读到上一轮的 JSON',
  );
});
