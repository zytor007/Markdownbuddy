/**
 * `media.ts` 的测试 —— 守的是"**读不到那个全局时也不炸**"，以及订阅那条路真的订上了。
 *
 * ## 为什么这条值得单独立一个文件
 *
 * 这个模块只有两个短函数，但它们的消费者（`graph.ts` 判真实主题、订系统配色、
 * `graphViewer.ts` 判减少动态效果）**都跑在裸 Node 里做测试**，而裸 Node 里没有
 * `matchMedia`。所以"取不到"不是边角情况，是**测试环境里唯一会发生的那种情况**：
 *
 * * 写成 `window.matchMedia(...)` ⇒ 测试以 `ReferenceError: window is not defined`
 *   炸掉。而这条路径在真机上**从来不会**走到，于是极容易被误判成"测试环境的问题"，
 *   而不是"代码不该假设有 `window`"。
 * * 写成 `globalThis.matchMedia(...)` 不判有没有 ⇒ 以 `TypeError: not a function` 炸掉。
 *   同一个误判，更隐蔽一点（看起来像"这个 API 在这儿不可用"）。
 *
 * 两条都不会在真机上出问题，两条都会让整组测试红。所以这里钉住的是**契约**
 * （"取不到返回 `false`" / "订不上交回 `null`"），而不是某一个实现细节。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mediaQueryMatches, watchMediaQuery } from './media.ts';
import { removeGlobal, stubGlobal, stubMatchMedia } from './test-globals.ts';

/** 这个查询串在真机上是这两处调用点唯一会问的那一条。 */
const DARK = '(prefers-color-scheme: dark)';

/** `globalThis` 上**自己**有没有这个成员（不看原型链）。 */
function hasGlobal(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(globalThis, name);
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：桩真的装上了，还原之后回到**原状**（不是"设成 undefined"）', () => {
  const before = hasGlobal('matchMedia');

  const stub = stubMatchMedia(true);
  assert.equal(hasGlobal('matchMedia'), true, '前置没造出来：桩没装上');
  assert.equal(mediaQueryMatches(DARK), true, '前置没造出来：桩没生效');

  stub.restore();
  assert.equal(hasGlobal('matchMedia'), before, '还原之后与装之前的存在性不一致');
});

test('夹具自检：还原两次是无害的（`finally` 与 `t.after` 都会调它）', () => {
  const stub = stubMatchMedia(true);
  stub.restore();
  assert.doesNotThrow(() => {
    stub.restore();
  });
});

// ---------------------------------------------------------------------------
// 取不到那个全局 —— 这是它存在的理由
// ---------------------------------------------------------------------------

test('没有 `matchMedia` 时返回 `false`，**不抛**', () => {
  const removed = removeGlobal('matchMedia');
  try {
    assert.equal(
      typeof (globalThis as { matchMedia?: unknown }).matchMedia,
      'undefined',
      '前置没造出来：这个全局还在',
    );
    // 不判有没有的话这里是 `TypeError: … is not a function`；写成 `window.matchMedia`
    // 则是 `ReferenceError`。两种都会让整组测试红，而真机永远走不到。
    assert.equal(mediaQueryMatches(DARK), false);
  } finally {
    removed.restore();
  }
});

// ---------------------------------------------------------------------------
// 读得到的时候
// ---------------------------------------------------------------------------

test('匹配时 `true`', () => {
  const stub = stubMatchMedia(true);
  try {
    assert.equal(mediaQueryMatches(DARK), true);
  } finally {
    stub.restore();
  }
});

test('不匹配时 `false`', () => {
  const stub = stubMatchMedia(false);
  try {
    assert.equal(mediaQueryMatches(DARK), false);
  } finally {
    stub.restore();
  }
});

test('查询串**原样**传下去（口径只有一份，不在这一层拼）', () => {
  const stub = stubMatchMedia(false);
  try {
    mediaQueryMatches(DARK);
    mediaQueryMatches('(prefers-reduced-motion: reduce)');

    assert.deepEqual(
      stub.queries,
      [DARK, '(prefers-reduced-motion: reduce)'],
      '查询串被改写 / 被拼接过 —— 那么"谁决定问哪一条"就不止一个地方了',
    );
  } finally {
    stub.restore();
  }
});

test('`matches` 不是 `true` 时按不匹配算（判的是 `=== true`，不是真值）', () => {
  // 真机上 `MediaQueryList.matches` 一定是布尔。但注入进来的桩、将来换掉的实现、
  // 以及某些 polyfill 都可能给一个真值 —— 而"真值就当匹配"会让
  // `{ matches: 'no' }` 这种明显表示"不匹配"的东西被读成匹配。
  // `removeGlobal` 在这里当"先存原状再清空"用：下面自己装一个返回非布尔的实现。
  const saved = removeGlobal('matchMedia');
  try {
    (globalThis as { matchMedia?: unknown }).matchMedia = () => ({ matches: 1 });
    assert.equal(mediaQueryMatches(DARK), false);
  } finally {
    saved.restore();
  }
});

// ---------------------------------------------------------------------------
// 订阅版（`watchMediaQuery`）—— "系统配色变了"那条路
// ---------------------------------------------------------------------------

test('没有 `matchMedia` 时订阅交回 `null`，**不抛**', () => {
  // 订阅失败只意味着"系统配色变了图不会跟着重画" —— 那是一档可选增强
  // （用户显式选了亮/暗时根本不需要它）。为它把文档打开流程炸掉不值得。
  const removed = removeGlobal('matchMedia');
  try {
    assert.equal(watchMediaQuery(DARK, () => undefined), null);
  } finally {
    removed.restore();
  }
});

test('订阅之后变化能叫到回调，且收到的是**新值**', () => {
  const media = stubMatchMedia(false);
  try {
    const seen: boolean[] = [];
    const stop = watchMediaQuery(DARK, (matches) => seen.push(matches));
    assert.notEqual(stop, null, '前置没造出来：没订上');

    media.setMatches(true);
    media.setMatches(false);

    assert.deepEqual(seen, [true, false], '回调没拿到 `event.matches`，或者压根没被叫');
  } finally {
    media.restore();
  }
});

test('退订之后不再收到（`removeEventListener` 真的摘掉了）', () => {
  const media = stubMatchMedia(false);
  try {
    const seen: boolean[] = [];
    const stop = watchMediaQuery(DARK, (matches) => seen.push(matches));
    assert.notEqual(stop, null);
    (stop as () => void)();

    media.setMatches(true);

    assert.deepEqual(seen, [], '退订之后还在回调 —— effect 清理之后还在改已经作废的状态');
  } finally {
    media.restore();
  }
});

test('退订**幂等**：调两次是安全的', () => {
  const media = stubMatchMedia(false);
  try {
    const stop = watchMediaQuery(DARK, () => undefined);
    assert.notEqual(stop, null);
    const unsubscribe = stop as () => void;

    unsubscribe();
    assert.doesNotThrow(() => {
      unsubscribe();
    });
  } finally {
    media.restore();
  }
});

test('`matchMedia` 在、但它的产物不支持订阅时交回 `null`', () => {
  // 交回 `null` 而**不是**一个什么都没订上的退订函数：后者会让调用方以为订上了，
  // 而"系统配色变了没人通知"这件事就再也没有线索。
  const saved = stubGlobal('matchMedia', () => ({ matches: false }));
  try {
    assert.equal(watchMediaQuery(DARK, () => undefined), null);
  } finally {
    saved.restore();
  }
});

test('订阅时查询串**原样**传下去', () => {
  const media = stubMatchMedia(false);
  try {
    watchMediaQuery('(prefers-reduced-motion: reduce)', () => undefined);
    assert.deepEqual(media.queries, ['(prefers-reduced-motion: reduce)']);
  } finally {
    media.restore();
  }
});
