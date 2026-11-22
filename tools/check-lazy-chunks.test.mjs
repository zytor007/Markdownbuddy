#!/usr/bin/env node
/**
 * `check-lazy-chunks.mjs` 的语义测试。
 *
 *     node --test tools/
 *
 * ## 为什么这道门禁的测试比它自己还重要
 *
 * 因为它的**假绿**形态特别多，而且全都"看起来一切正常"：
 *
 * * 入口 chunk 读成了空文件 → "入口里不含 X"对每个 X 都成立 → 全绿；
 * * 引擎根本没被打进产物 → 同上 → 全绿；
 * * 判别串失效（引擎里其实没有那个串了）→ 同上 → 全绿。
 *
 * 三条都让门禁变成**空操作**，而它们与"真的没进入口"在退出码上完全一样。
 * 下面每一条假绿形态都有专门用例，并且每条坏产物用例都**先断言"入口确实不含它"**
 * —— 那是它之所以叫"假绿"的前提。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ENGINES, MIN_ENTRY_LENGTH, inspectChunks, readEntryName } from './check-lazy-chunks.mjs';

/** 一段足够长的填充（让入口 chunk 过前置自检），且不含任何判别串。 */
const FILLER = '/*' + 'x'.repeat(MIN_ENTRY_LENGTH + 16) + '*/\n';

const ENTRY = 'index-entry.js';
const MERMAID_CHUNK = 'mermaid.core.js';
const ECHARTS_CHUNK = 'echarts.js';

/** 两个引擎各自的判别串 —— 从被测模块里取，避免测试与实现各写一份。 */
const signatureOf = (name) => {
  const engine = ENGINES.find((entry) => entry.name === name);
  assert.notEqual(engine, undefined, `前置自检：${name} 不在 ENGINES 里`);
  return engine.signature;
};

/**
 * 一份**健康**的产物：入口只含两个动态 import 的接缝，引擎各自独立成 chunk。
 *
 * 入口里显式写上 `import("./<chunk>")`，而不是让用例自己拼 —— 因为"接缝长什么样"
 * 正是被测代码在找的东西（`import("./xxx.js")`）。
 */
function healthyDist() {
  return new Map([
    [
      ENTRY,
      `${FILLER}import("./${MERMAID_CHUNK}");import("./${ECHARTS_CHUNK}");`,
    ],
    [MERMAID_CHUNK, `const ${signatureOf('mermaid')} = {};`],
    [ECHARTS_CHUNK, `const ${signatureOf('echarts')} = {};`],
  ]);
}

test('文档分块可通过静态共享模块按需加载图引擎', () => {
  const files = healthyDist();
  const loader = files.get(ENTRY);
  files.set(ENTRY, FILLER + 'import("./document.js")');
  files.set('document.js', 'import "./blocks.js"');
  files.set('blocks.js', 'export * from "./document.js";' + loader);
  assert.deepEqual(inspectChunks(ENTRY, files).problems, []);
});

test('文档模块静态加载图引擎时失败，即使另有动态入口', () => {
  const files = healthyDist();
  files.set(ENTRY, files.get(ENTRY) + 'import("./document.js")');
  files.set('document.js', `import "./${MERMAID_CHUNK}"`);
  assert.ok(inspectChunks(ENTRY, files).problems.some(problem => problem.includes('mermaid')));
});

test('孤立文件及字符串中的导入不能证明用户能加载引擎', () => {
  const files = healthyDist();
  files.set('orphan.js', files.get(ENTRY));
  files.set(ENTRY, FILLER + `const example = 'import("./${MERMAID_CHUNK}")'`);
  assert.equal(inspectChunks(ENTRY, files).engines.find(engine => engine.name === 'mermaid').seam, false);
});

// ── readEntryName ─────────────────────────────────────────────────────────

test('readEntryName：从 <script src> 里取出入口文件名（去掉 assets/ 前缀）', () => {
  const html = '<html><head><script type="module" crossorigin src="assets/index-B8TQ4XME.js"></script></head></html>';
  assert.equal(readEntryName(html), 'index-B8TQ4XME.js');
});

test('readEntryName：`/assets/…` 这种带前导斜杠的也认（base 配了绝对路径时）', () => {
  assert.equal(readEntryName('<script src="/assets/index-abc.js"></script>'), 'index-abc.js');
});

test('readEntryName：没有 script 时返回 null（不许猜一个文件名）', () => {
  assert.equal(readEntryName('<html><body>空的</body></html>'), null);
});

// ── 健康产物 ──────────────────────────────────────────────────────────────

test('健康产物：两个引擎都不在入口、都在产物里、都有接缝', () => {
  const report = inspectChunks(ENTRY, healthyDist());

  // 先断言这条 —— 否则下面那些"坏产物会红"的用例可能因为"健康产物也红"而失真。
  assert.deepEqual(report.problems, [], '健康产物不该有 problem');
  assert.equal(report.entry, ENTRY);

  for (const engine of report.engines) {
    assert.equal(engine.inEntry, false, `${engine.name} 被误判成进了入口`);
    assert.equal(engine.holders.length, 1, `${engine.name} 的持有 chunk 数不对`);
    assert.equal(engine.seam, true, `${engine.name} 的接缝没被认出来`);
  }
});

// ── 三种坏产物（真红）─────────────────────────────────────────────────────

test('引擎被打进入口 → 红（源码从动态 import 改成静态 import 的形态）', () => {
  const files = healthyDist();
  // 引擎本体**就在入口里**，而独立 chunk 也没有了（静态 import 会让 vite 合并它）。
  files.delete(MERMAID_CHUNK);
  files.set(ENTRY, `${FILLER}const ${signatureOf('mermaid')} = {};`);

  const report = inspectChunks(ENTRY, files);
  const mermaid = report.engines.find((engine) => engine.name === 'mermaid');

  assert.equal(mermaid.inEntry, true, '前置自检：这个夹具里 mermaid 确实在入口');
  assert.ok(
    report.problems.some((problem) => problem.includes('mermaid') && problem.includes('入口')),
    `没报"进了入口"：${report.problems.join(' / ')}`,
  );
  // ⚠️ 这条是**不该**出现的：本体在入口里，不该同时说它"不在产物里"——
  // 那样报错会把人引去查"为什么没打包"，而真问题是"打包进了错的地方"。
  assert.equal(
    report.problems.some((problem) => problem.includes('不在产物里')),
    false,
    '引擎进了入口时不该同时报"不在产物里"',
  );
});

test('引擎不在产物里 → 红（**假绿形态一**：入口确实不含它，因为根本没打进来）', () => {
  const files = healthyDist();
  files.delete(MERMAID_CHUNK);
  files.set(ENTRY, FILLER);

  const report = inspectChunks(ENTRY, files);
  const mermaid = report.engines.find((engine) => engine.name === 'mermaid');

  assert.equal(mermaid.inEntry, false, '前置自检：这正是假绿的形态 —— 入口不含它');
  assert.ok(
    report.problems.some((problem) => problem.includes('不在产物里')),
    `没报"不在产物里"：${report.problems.join(' / ')}`,
  );
});

test('chunk 在产物里但入口没有引用它 → 红（成了死 chunk）', () => {
  const files = healthyDist();
  files.set(ENTRY, FILLER); // 接缝没了，两个引擎 chunk 都还在

  const report = inspectChunks(ENTRY, files);

  assert.equal(
    report.engines.every((engine) => !engine.inEntry),
    true,
    '前置自检：入口确实不含任何判别串',
  );
  assert.ok(
    report.problems.some((problem) => problem.includes('没有指向') && problem.includes('mermaid')),
    `没报"接缝缺失"：${report.problems.join(' / ')}`,
  );
});

test('入口 chunk 读空了 → 红（**假绿形态二**：空串里什么都不含）', () => {
  const files = healthyDist();
  files.set(ENTRY, '');

  const report = inspectChunks(ENTRY, files);

  // 这一条是整道门禁最危险的形态：空文件让**每一条**"入口里不含 X"都成立。
  assert.equal(
    report.engines.every((engine) => !engine.inEntry),
    true,
    '前置自检：空文件让"入口不含"对每个引擎都成立 —— 这就是要防的形态',
  );
  assert.ok(
    report.problems.some((problem) => problem.includes('字符')),
    `没报"入口 chunk 太小"：${report.problems.join(' / ')}`,
  );
});

test('入口 chunk 不在产物里 → 红，且当场说清是 index.html 与磁盘对不上', () => {
  const report = inspectChunks('index-根本不存在.js', healthyDist());

  assert.equal(report.entry, null);
  assert.equal(report.problems.length, 1);
  assert.match(report.problems[0], /不在产物里/);
});

// ── 判别串本身 ────────────────────────────────────────────────────────────

test('判别串不许是 `mermaid` / `echarts` 这种"包名"', () => {
  // 入口 chunk 里本来就有 18 处 `mermaid`（语言别名表、`GRAPH_ENGINES`、适配器
  // 里的错误文案），拿包名当判别串会让这道门禁**永远红**。`flowchart` /
  // `sequenceDiagram` 同理 —— 那些在 Prism 的 mermaid 语法高亮定义里，而 Prism
  // 本来就该在入口。实测结论，别改回去。
  const forbidden = new Set(['mermaid', 'echarts', 'flowchart', 'sequenceDiagram', 'classDiagram', 'gantt']);
  for (const engine of ENGINES) {
    assert.equal(
      forbidden.has(engine.signature),
      false,
      `${engine.name} 的判别串 \`${engine.signature}\` 太泛 —— 入口里本来就有，门禁会永远红`,
    );
    assert.ok(engine.signature.length > 0, `${engine.name} 没有判别串`);
  }
});
