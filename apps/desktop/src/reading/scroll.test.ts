/**
 * 页内跳转的测试。
 *
 * 这个函数只有 8 行，但里面有三个"写错也不报错、只是行为不对"的决定，
 * 正好都能用替身盯住：
 *
 * 1. **目标是 `getElementById` 拿的，不是 `querySelector`。** 标题 id 由
 *    `slug.ts` 生成、**保留汉字**（`#第一节`），也可以带连字符。`querySelector('#第一节')`
 *    在多数浏览器里能侥幸工作，但一旦 id 以数字开头、或者含点号/冒号就会抛
 *    `SyntaxError` —— 于是"点大纲没反应"会变成"点大纲崩了"。`getElementById`
 *    按字面查，没有这个问题。
 * 2. **`prefers-reduced-motion` 时用 `auto` 而不是 `smooth`。** 前庭功能敏感的
 *    用户会被平滑滚动晃到。
 * 3. **目标不存在时静默返回。** 大纲与正文来自同一次解析，理论上不会失配，
 *    但外链形如 `[看这里](#别的文件里的标题)` 是完全可能的 —— 那时不该把
 *    整个页面搞崩。
 *
 * 替身和 `md-render` 的 `mount.test.ts` 同一个思路：不引 jsdom，只记录调用。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scrollToHeading } from './scroll.ts';

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

interface ScrollCall {
  readonly behavior: string | undefined;
  readonly block: string | undefined;
}

interface FakeWindow {
  readonly log: string[];
  readonly scrollCalls: ScrollCall[];
  readonly querySelectorCalls: number;
}

/** 装一个 `window` 替身，返回记录器。`found` 决定 id 查得到查不到。 */
function installWindow(found: boolean, reduceMotion: boolean): FakeWindow {
  const log: string[] = [];
  const scrollCalls: ScrollCall[] = [];
  const state = { querySelectorCalls: 0 };

  const target = {
    scrollIntoView(options?: ScrollIntoViewOptions): void {
      scrollCalls.push({ behavior: options?.behavior, block: options?.block });
    },
  };

  const doc = {
    getElementById(id: string): unknown {
      log.push(`getElementById ${id}`);
      return found ? target : null;
    },
    querySelector(selector: string): unknown {
      state.querySelectorCalls += 1;
      log.push(`querySelector ${selector}`);
      return null;
    },
  };

  Reflect.set(globalThis, 'window', {
    document: doc,
    matchMedia(query: string): { matches: boolean } {
      log.push(`matchMedia ${query}`);
      return { matches: reduceMotion };
    },
  });

  return {
    log,
    scrollCalls,
    get querySelectorCalls() {
      return state.querySelectorCalls;
    },
  };
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

test('默认走平滑滚动，且顶端对齐', () => {
  const fake = installWindow(true, false);

  scrollToHeading('第一节');

  assert.deepEqual(fake.scrollCalls, [{ behavior: 'smooth', block: 'start' }]);
});

test('系统开了"减少动态效果"时瞬移，不做平滑滚动', () => {
  const fake = installWindow(true, true);

  scrollToHeading('第一节');

  assert.deepEqual(fake.scrollCalls, [{ behavior: 'auto', block: 'start' }]);

  // 查了正确的媒体查询，而不是别的。
  assert.deepEqual(
    fake.log.filter((line) => line.startsWith('matchMedia')),
    ['matchMedia (prefers-reduced-motion: reduce)'],
  );
});

test('目标不存在时静默返回：不抛、不滚动、也不去问动效偏好', () => {
  const fake = installWindow(false, false);

  assert.doesNotThrow(() => {
    scrollToHeading('不存在的标题');
  });

  assert.deepEqual(fake.scrollCalls, []);
  assert.deepEqual(
    fake.log.filter((line) => line.startsWith('matchMedia')),
    [],
    '目标都没找到就不该再问动效偏好 —— 那是一次多余的 matchMedia',
  );
});

test('按字面查 id，不用 querySelector', () => {
  // 见文件头：标题 id 保留汉字，也可能以数字开头或含点号，
  // 那些形态进 querySelector 是会抛 SyntaxError 的。
  const fake = installWindow(true, false);

  scrollToHeading('2026-第 1 节：概览');

  assert.deepEqual(fake.log.filter((line) => line.startsWith('getElementById')), [
    'getElementById 2026-第 1 节：概览',
  ]);
  assert.equal(
    fake.querySelectorCalls,
    0,
    'querySelector 对以数字开头或含点号/冒号的 id 会抛 SyntaxError',
  );
});
