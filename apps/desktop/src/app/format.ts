/**
 * 展示用的小格式化函数。
 *
 * 一律走 `Intl`，不手写字符串拼接（§8.4）："1.2 MB" 和 "1,024 字节" 这类格式
 * 在不同语言下的写法不一样，而 `Intl` 已经把这些规则带来了。手写一份迟早
 * 会在加英文界面时全部返工。
 */

/** 把字节数格式化成人读的形式。 */
export function formatBytes(bytes: number): string {
  const format = (
    unit: 'byte' | 'kilobyte' | 'megabyte',
    value: number,
    maximumFractionDigits: number,
  ): string =>
    new Intl.NumberFormat(undefined, {
      style: 'unit',
      unit,
      unitDisplay: 'short',
      maximumFractionDigits,
    }).format(value);

  if (bytes < 1024) {
    return format('byte', bytes, 0);
  }
  if (bytes < 1024 * 1024) {
    return format('kilobyte', bytes / 1024, 1);
  }
  return format('megabyte', bytes / (1024 * 1024), 1);
}

/** 把 0–1 的进度格式化成百分比整数。 */
export function formatPercent(ratio: number): string {
  return new Intl.NumberFormat(undefined, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(ratio);
}
