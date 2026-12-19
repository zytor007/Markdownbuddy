/**
 * 展示用格式化函数的测试。
 *
 * ## 断言为什么长这样
 *
 * 输出里带单位和千位分隔符，形态由 `Intl` **和运行时 locale** 一起决定
 * （CI 上是 en-US，开发机可能是 zh-CN）。所以期望值不能写成字面量：
 * `assert.equal(formatBytes(1024), '1 KB')` 在中文环境下会红，而那不是 bug。
 *
 * 做法：用同一套 `Intl` 选项、但**由测试自己指定单位**算期望值。这样钉住的是
 * 被测函数真正做的那个决定 ——「1024 该归到哪个单位、保留几位小数」——
 * 而不是 `Intl` 的本地化行为。单位选择就是这两个函数里全部的"逻辑"。
 *
 * 两处都用了第二把尺子：`Intl` 探针负责精确比对，正则负责"数值 + 百分号在不在"。
 * 单一比对方式被写错时，另一把还能发现。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { currentLanguage, setLanguage, LANGUAGES } from '../locales/i18n.ts';
import { formatCount, formatBytes, formatPercent } from './format.ts';

/** 按**指定的**单位与小数位算期望值 —— 单位不进被测代码，由这里喂进去。 */
function expectedBytes(
  unit: 'byte' | 'kilobyte' | 'megabyte',
  value: number,
  digits: number,
): string {
  return new Intl.NumberFormat(currentLanguage(), {
    style: 'unit',
    unit,
    unitDisplay: 'short',
    maximumFractionDigits: digits,
  }).format(value);
}

const KB = 1024;
const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
// formatBytes：单位边界
// ---------------------------------------------------------------------------

test('不到 1 KiB 时按字节显示，并且不留小数', () => {
  assert.equal(formatBytes(0), expectedBytes('byte', 0, 0));
  assert.equal(formatBytes(1), expectedBytes('byte', 1, 0));
  // 1023 是最后一个还属于"字节"的值。
  assert.equal(formatBytes(KB - 1), expectedBytes('byte', KB - 1, 0));
});

test('正好 1 KiB 时换成千字节', () => {
  assert.equal(formatBytes(KB), expectedBytes('kilobyte', 1, 1));
});

test('单位切换正好发生在 1024 上，不多不少', () => {
  // 这两条是同一个判断的两侧：差一个字节就换单位。
  // 写成 `bytes <= 1024`（而不是 `<`）会让 1024 显示成 "1024 B"。
  assert.notEqual(formatBytes(KB), formatBytes(KB - 1));
  assert.equal(formatBytes(KB - 1), expectedBytes('byte', KB - 1, 0));
});

test('1 MiB 之前一直是千字节', () => {
  assert.equal(formatBytes(MB - 1), expectedBytes('kilobyte', (MB - 1) / KB, 1));
});

test('正好 1 MiB 时换成兆字节', () => {
  assert.equal(formatBytes(MB), expectedBytes('megabyte', 1, 1));
});

test('千字节与兆字节都保留一位小数', () => {
  // 1536 B = 1.5 KB；2.5 MB。两位数会被截成一位 —— 状态栏不需要更精确。
  assert.equal(formatBytes(1.5 * KB), expectedBytes('kilobyte', 1.5, 1));
  assert.equal(formatBytes(2.5 * MB), expectedBytes('megabyte', 2.5, 1));
  // 1.25 MB 会被四舍五入到一位。
  assert.equal(formatBytes(1.25 * MB), expectedBytes('megabyte', 1.25, 1));
});

test('没有 GB 一档 —— 再大也按兆字节显示', () => {
  // 当前行为：只有 B / KB / MB 三档。Markdown 文档到不了 GB 量级，
  // 所以这不是遗漏。这条用例把现状钉住：哪天有人加了一档，他会看见这里，
  // 然后需要在"多一档更好看"和"状态栏宽度会跳"之间做决定。
  assert.equal(formatBytes(3 * 1024 * MB), expectedBytes('megabyte', 3 * 1024, 1));
});

// ---------------------------------------------------------------------------
// formatPercent
// ---------------------------------------------------------------------------

test('百分比取整，不带小数位', () => {
  for (const ratio of [0, 0.5, 1]) {
    assert.equal(formatPercent(ratio), new Intl.NumberFormat(currentLanguage(), {
      style: 'percent',
      maximumFractionDigits: 0,
    }).format(ratio));
  }
});

test('百分比真的四舍五入，而不是截断', () => {
  // 截断的话 2/3 会显示成 66%。差一个百分点不致命，但"进度条走到头了
  // 而状态栏说 99%"这种不一致会被用户看见。
  assert.match(formatPercent(2 / 3), /^67\s*%$/u);
  assert.match(formatPercent(0.005), /^1\s*%$/u);
  assert.match(formatPercent(0.004), /^0\s*%$/u);
});

test('0 与 1 的写法是干净的整数', () => {
  // 状态栏右边常驻这两个值。`0.0000001%` 那种形态会让人以为进度坏了。
  assert.match(formatPercent(0), /^0\s*%$/u);
  assert.match(formatPercent(1), /^100\s*%$/u);
});

test('units and compact counters follow the selected language across switches', () => {
  const saved = currentLanguage();
  try {
    for (const tag of [...LANGUAGES, saved]) {
      setLanguage(tag);
      assert.equal(formatCount(50000), new Intl.NumberFormat(tag, { useGrouping: false }).format(50000));
      assert.equal(formatBytes(25), new Intl.NumberFormat(tag, { style: 'unit', unit: 'byte',
        unitDisplay: 'short', maximumFractionDigits: 0 }).format(25));
      assert.equal(formatPercent(0.754), new Intl.NumberFormat(tag, {style: 'percent'}).format(0.754));
    }
  } finally {
    setLanguage(saved);
  }
});
