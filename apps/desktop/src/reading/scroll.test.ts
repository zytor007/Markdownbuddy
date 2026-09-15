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
 * 4. **查不到 id 时交给注册的定位器**（块级虚拟化：窗口外的标题不在 DOM 里，
 *    不补这条路就是"点目录静默没反应"）。反过来，**查得到就不许惊动定位器** ——
 *    定位器那条路会驱动一次整篇重排，白付这笔钱只是慢，而它顺带把锚点摆回去，
 *    于是"看起来只是慢一点"，没人会去查。
 *
 * 替身和 `md-render` 的 `mount.test.ts` 同一个思路：不引 jsdom，只记录调用。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  contentOrigin,
  preferredScrollBehavior,
  scrollToHeading,
  setHeadingLocator,
} from './scroll.ts';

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

// ---------------------------------------------------------------------------
// 虚拟化：窗口外的标题
// ---------------------------------------------------------------------------

test('查不到 id 时交给注册的定位器（窗口外的标题不在 DOM 里）', (t) => {
  const fake = installWindow(false, false);
  const asked: string[] = [];
  setHeadingLocator((id) => asked.push(id));
  // 定位器是模块级状态，**必须**在用例结束时注销：漏了的话，后面每一条
  // "目标不存在时静默返回"的断言都会因为上一条用例的残留而失效。
  t.after(() => setHeadingLocator(null));

  scrollToHeading('第三章');

  assert.deepEqual(asked, ['第三章']);
  assert.deepEqual(fake.scrollCalls, [], 'DOM 里没有目标，原生路径不该有任何滚动');
});

test('查得到 id 时**不**惊动定位器（原生路径最准，也最便宜）', (t) => {
  const fake = installWindow(true, false);
  let asked = 0;
  setHeadingLocator(() => {
    asked += 1;
  });
  t.after(() => setHeadingLocator(null));

  scrollToHeading('第一节');

  assert.equal(asked, 0, 'DOM 里有目标时不该再走模型那条路 —— 它会多一次整篇重排');
  assert.deepEqual(fake.scrollCalls, [{ behavior: 'smooth', block: 'start' }]);
});

test('没注册定位器时，窗口外的目标静默返回（不抛）', () => {
  const fake = installWindow(false, false);

  assert.doesNotThrow(() => {
    scrollToHeading('第三章');
  });

  assert.deepEqual(fake.scrollCalls, []);
});

test('注销之后不再被调用', (t) => {
  const fake = installWindow(false, false);
  let asked = 0;
  setHeadingLocator(() => {
    asked += 1;
  });
  setHeadingLocator(null);
  t.after(() => setHeadingLocator(null));

  scrollToHeading('第三章');

  assert.equal(asked, 0);
  assert.deepEqual(fake.scrollCalls, []);
});

test('`preferredScrollBehavior` 是"减少动效"的唯一判据', () => {
  // 正文组件的定位器路径也用这一支（它没法复用 `scrollToHeading` 里那次判断），
  // 所以这条规则必须只有一个出口 —— 否则今天是"目录平滑、正文链接瞬移"。
  installWindow(true, false);
  assert.equal(preferredScrollBehavior(), 'smooth');

  installWindow(true, true);
  assert.equal(preferredScrollBehavior(), 'auto');
});

// ---------------------------------------------------------------------------
// 坐标系换算
// ---------------------------------------------------------------------------

test('contentOrigin：正文内容原点在滚动坐标里的位置', () => {
  // 这里**不搬整套 DOM 替身**：函数只读两个矩形的 `top` 与一个 `scrollTop`，
  // 参数就是按这个形状声明的。搬替身只会让一条减法变得难以阅读。
  const root = {
    scrollTop: 250,
    getBoundingClientRect: () => ({ top: 100 }),
  };
  const article = { getBoundingClientRect: () => ({ top: 148 }) };

  // 正文相对容器下移了 48（`.app-prose` 的上内边距），而容器已经滚了 250 ——
  // 两个都要算进去，缺一个就是"当前章节只认第一个标题 + 跳转差一个屏幕"。
  assert.equal(contentOrigin(root, article), 48 + 250);

  // 反向：滚到顶部时换算结果就只是那 48，不许把 `scrollTop` 漏成别的来源。
  assert.equal(contentOrigin({ ...root, scrollTop: 0 }, article), 48);

  // 再反向一步：正文与容器顶对齐（没有内边距）时，结果必须**恰好等于** `scrollTop`。
  assert.equal(contentOrigin(root, { getBoundingClientRect: () => ({ top: 100 }) }), 250);
});
