/**
 * 展示用的小格式化函数。
 *
 * 一律走 `Intl`，不手写字符串拼接（§8.4）："1.2 MB" 和 "1,024 字节" 这类格式
 * 在不同语言下的写法不一样，而 `Intl` 已经把这些规则带来了。手写一份迟早
 * 会在加英文界面时全部返工。
 */

import { currentLanguage } from '../locales/i18n.ts';

// Keep compact counters (including search positions) free of grouping separators.
const counts = new Map<string, Intl.NumberFormat>();
export function formatCount(value: number, digits = 1): string {
  const language = currentLanguage();
  const key = language + '/' + digits;
  let formatter = counts.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(language, { useGrouping: false, minimumIntegerDigits: digits });
    counts.set(key, formatter);
  }
  return formatter.format(value);
}

/** 把字节数格式化成人读的形式。 */
export function formatBytes(bytes: number): string {
  const format = (
    unit: 'byte' | 'kilobyte' | 'megabyte',
    value: number,
    maximumFractionDigits: number,
  ): string =>
    new Intl.NumberFormat(currentLanguage(), {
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
  return new Intl.NumberFormat(currentLanguage(), {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(ratio);
}

/** Use the current UI locale and local time zone for both release and attempt dates. */
export function formatUpdateDate(value: number | string, withTime = false): string | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(currentLanguage(), {
    dateStyle: 'medium',
    ...(withTime ? { timeStyle: 'short' } : {}),
  }).format(date);
}
