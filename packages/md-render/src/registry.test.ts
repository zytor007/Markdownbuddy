/**
 * 块注册表的行为测试。
 *
 * 跑法：`node --test src/*.test.ts`。
 *
 * 这里守的三件事都属于**静默出错**：优先级不确定（换一套渲染却不报错）、
 * 兜底缺失（页面上少一块）、估算返回 `NaN`（污染整棵高度索引）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Block } from './block.ts';
import { element, text, type RenderNode } from './node.ts';
import {
  BlockRegistryError,
  DEFAULT_BLOCK_HEIGHT,
  FALLBACK_BLOCK_NAME,
  MIN_BLOCK_HEIGHT,
  createRegistry,
  type BlockHandle,
  type BlockMountContext,
  type BlockPlugin,
} from './registry.ts';

/** 造一个块。默认是 `p`，需要别的标签时传进来。 */
function blockOf(tag: string, attrs: Record<string, string> = {}): Block {
  return { id: 'b0', index: 0, node: element(tag, attrs), range: null };
}

/** 造一个块（节点直接给）。 */
function blockWithNode(node: RenderNode): Block {
  return { id: 'b0', index: 0, node, range: null };
}

const FALLBACK: BlockPlugin = {
  name: FALLBACK_BLOCK_NAME,
  priority: Number.NEGATIVE_INFINITY,
  match: () => true,
};

/** 一个只认某个标签的插件。 */
function claiming(name: string, priority: number, tag: string): BlockPlugin {
  return { name, priority, match: (block) => block.node.kind === 'element' && block.node.tag === tag };
}

// ---------------------------------------------------------------------------
// 解析：优先级与同优先级的确定解
// ---------------------------------------------------------------------------

test('优先级高者胜，与注册顺序无关', () => {
  const low = claiming('low', 10, 'p');
  const high = claiming('high', 90, 'p');
  // 两种注册顺序都必须得到同一个答案 —— 这就"与 import 顺序无关"。
  assert.equal(createRegistry([low, high, FALLBACK]).resolve(blockOf('p')).name, 'high');
  assert.equal(createRegistry([high, low, FALLBACK]).resolve(blockOf('p')).name, 'high');
});

test('优先级相同时按名字字典序升序 —— 确定解，不靠注册顺序', () => {
  const zebra = claiming('zebra', 50, 'p');
  const alpha = claiming('alpha', 50, 'p');

  assert.equal(createRegistry([zebra, alpha, FALLBACK]).resolve(blockOf('p')).name, 'alpha');
  assert.equal(createRegistry([alpha, zebra, FALLBACK]).resolve(blockOf('p')).name, 'alpha');
});

test('优先级是数值比较，极大与极小值也排得对', () => {
  // 用减法比较大小在极大值上会丢精度（`Number.MAX_VALUE - 1 === Number.MAX_VALUE`），
  // 所以实现里用的是三段式比较。这条用例把那个选择钉住。
  const huge = claiming('huge', Number.MAX_VALUE, 'p');
  const tiny = claiming('tiny', Number.MIN_VALUE, 'p');

  assert.equal(createRegistry([tiny, huge, FALLBACK]).resolve(blockOf('p')).name, 'huge');
  assert.equal(createRegistry([huge, tiny, FALLBACK]).resolve(blockOf('p')).name, 'huge');
});

test('都不匹配时落到兜底', () => {
  const registry = createRegistry([claiming('paragraph', 40, 'p'), FALLBACK]);

  assert.equal(registry.resolve(blockOf('完全没听说过的标签')).name, FALLBACK_BLOCK_NAME);
});

test('兜底 match 恒真，但永远抢不到能匹配的插件前面', () => {
  // 兜底的 `match` 是 `() => true`，所以"兜底不会抢先"这件事**不能**靠它的
  // match 保证，只能靠注册表把它排除在优先队列之外。这条用例就是钉这个的：
  // 把兜底的优先级设成最高，它依然必须排在最后。
  const greedy: BlockPlugin = { ...FALLBACK, priority: Number.MAX_VALUE };
  const registry = createRegistry([claiming('paragraph', 40, 'p'), greedy]);

  assert.equal(registry.resolve(blockOf('p')).name, 'paragraph');
  assert.equal(registry.resolve(blockOf('没听说过')).name, FALLBACK_BLOCK_NAME);
});

test('裸文本块也会被解析（不会返回 undefined）', () => {
  const registry = createRegistry([claiming('paragraph', 40, 'p'), FALLBACK]);

  assert.equal(registry.resolve(blockWithNode(text('裸文本'))).name, FALLBACK_BLOCK_NAME);
});

// ---------------------------------------------------------------------------
// 配置错误：当场抛，不留到运行时
// ---------------------------------------------------------------------------

test('插件名重复时抛错（否则后者静默覆盖前者）', () => {
  assert.throws(
    () => createRegistry([claiming('dup', 10, 'p'), claiming('dup', 20, 'h1'), FALLBACK]),
    (error: unknown) => error instanceof BlockRegistryError && /重复/.test(error.message),
  );
});

test('缺兜底插件时抛错', () => {
  assert.throws(
    () => createRegistry([claiming('paragraph', 40, 'p')]),
    (error: unknown) => error instanceof BlockRegistryError && /兜底/.test(error.message),
  );
});

test('兜底插件多于一条时也抛错', () => {
  // 注意抛的是**名字重复**那条，不是"兜底多于一条"那条 —— 注册表先查重名，
  // 因为那是更普适的不变量（两条同名插件无论叫什么都会静默互相覆盖）。
  // 断言写死具体措辞，是为了让"校验顺序被改过"这件事也能被发现。
  assert.throws(
    () => createRegistry([FALLBACK, { ...FALLBACK }]),
    (error: unknown) => error instanceof BlockRegistryError && /插件名重复/.test(error.message),
  );
});

// ---------------------------------------------------------------------------
// 高度估算：唯一出口处的非有限值守卫
// ---------------------------------------------------------------------------

test('插件给的估算被采用', () => {
  const sizing: BlockPlugin = { ...claiming('sizing', 40, 'p'), estimateHeight: () => 137 };

  assert.equal(createRegistry([sizing, FALLBACK]).estimateHeight(blockOf('p')), 137);
});

test('没写估算的插件落到默认高度', () => {
  const registry = createRegistry([claiming('paragraph', 40, 'p'), FALLBACK]);

  assert.equal(registry.estimateHeight(blockOf('p')), DEFAULT_BLOCK_HEIGHT);
  assert.equal(registry.estimateHeight(blockOf('没听说过')), DEFAULT_BLOCK_HEIGHT);
});

test('估算返回 NaN / ±Infinity / 负数时一律落到默认高度', () => {
  // 这是本文件最要紧的一条。NaN 会一路传进 Fenwick 高度索引，把整棵索引
  // 污染成 NaN —— 症状是"滚动位置错乱"，而日志里什么都没有。
  // 这个项目已经因为 `f64::clamp` 不处理 NaN 吃过一次同类的亏。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, -0.5]) {
    const broken: BlockPlugin = { ...claiming('broken', 40, 'p'), estimateHeight: () => bad };
    const height = createRegistry([broken, FALLBACK]).estimateHeight(blockOf('p'));

    assert.equal(
      height,
      DEFAULT_BLOCK_HEIGHT,
      `估算返回 ${String(bad)} 时应当落到默认高度，实得 ${String(height)}`,
    );
    assert.ok(Number.isFinite(height), '估算出口保证是有限数');
  }
});

test('估算为 0 时抬到最小高度（0 高的块会让高度索引退化）', () => {
  const zero: BlockPlugin = { ...claiming('zero', 40, 'p'), estimateHeight: () => 0 };
  const height = createRegistry([zero, FALLBACK]).estimateHeight(blockOf('p'));

  assert.equal(height, MIN_BLOCK_HEIGHT);
  assert.ok(MIN_BLOCK_HEIGHT > 0);
});

test('估算出口永远给出有限的正数', () => {
  // 把上面几类坏值合起来扫一遍，防止将来有人"优化"掉其中某个分支。
  const values = [-1000, -1, -0, 0, 0.4, 1, 28, 1e9, Number.NaN, Number.POSITIVE_INFINITY];
  for (const value of values) {
    const plugin: BlockPlugin = { ...claiming('probe', 40, 'p'), estimateHeight: () => value };
    const height = createRegistry([plugin, FALLBACK]).estimateHeight(blockOf('p'));

    assert.ok(Number.isFinite(height) && height > 0, `估算 ${String(value)} 得到了坏高度 ${String(height)}`);
  }
});

// ---------------------------------------------------------------------------
// isHeavy 与 mount
// ---------------------------------------------------------------------------

test('isHeavy 跟着解析结果走', () => {
  const heavy: BlockPlugin = { ...claiming('heavy', 60, 'table'), isHeavy: true };
  const registry = createRegistry([heavy, claiming('paragraph', 40, 'p'), FALLBACK]);

  assert.equal(registry.isHeavy(blockOf('table')), true);
  assert.equal(registry.isHeavy(blockOf('p')), false);
  assert.equal(registry.isHeavy(blockOf('没听说过')), false);
});

test('isHeavy 缺省是 false（不是 undefined 传出去）', () => {
  const registry = createRegistry([claiming('paragraph', 40, 'p'), FALLBACK]);

  assert.equal(registry.isHeavy(blockOf('p')), false);
});

test('没有 mounter 的插件被挂载时抛错并点名', () => {
  const registry = createRegistry([claiming('math', 60, 'div'), FALLBACK]);

  assert.throws(
    () => registry.mount(blockOf('div'), fakeElement()),
    (error: unknown) =>
      error instanceof BlockRegistryError &&
      error.message.includes('math') &&
      /还没有 mounter/.test(error.message),
  );
});

test('有 mounter 时挂载成功，并拿到块上下文', () => {
  const seen: BlockMountContext[] = [];
  const destroy = (): void => undefined;
  const mount = (_el: HTMLElement, context: BlockMountContext): BlockHandle => {
    seen.push(context);
    return { destroy };
  };
  const registry = createRegistry([{ ...claiming('paragraph', 40, 'p'), mount }, FALLBACK]);
  const block = blockOf('p');

  const handle = registry.mount(block, fakeElement());

  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.block, block);
  assert.equal(handle.destroy, destroy);
});

// ---------------------------------------------------------------------------
// plugins() 视图
// ---------------------------------------------------------------------------

test('plugins() 按解析顺序给出，且不含兜底', () => {
  const registry = createRegistry([
    claiming('b-mid', 50, 'p'),
    claiming('a-mid', 50, 'p'),
    claiming('top', 90, 'p'),
    claiming('bottom', 10, 'p'),
    FALLBACK,
  ]);

  assert.deepEqual(
    registry.plugins().map((plugin) => plugin.name),
    ['top', 'a-mid', 'b-mid', 'bottom'],
  );
});

// ---------------------------------------------------------------------------
// 纯度：注册表不许碰 DOM
// ---------------------------------------------------------------------------

test('把 DOM 换成抛异常的 getter 后，注册表照常工作', () => {
  // 头注里说"这个模块不碰 DOM"。这句话如果没有断言守着，就只是一句话 ——
  // 将来谁在 `resolve()` 或 `estimateHeight()` 里顺手读一下 `document`，
  // 在 Node 里照样跑得通（`document` 本来就不存在，结果是 undefined 而不是报错），
  // 直到进了浏览器才在某个分支上炸。
  //
  // 做法：把 `document` / `window` 定义成**抛异常的取值器**。任何一次读取都会
  // 当场抛，于是"碰没碰 DOM"变成了一条可执行的判据。
  const restore = installDomSentinel();
  try {
    const registry = createRegistry([
      { ...claiming('paragraph', 40, 'p'), estimateHeight: () => 28 },
      FALLBACK,
    ]);
    const block = blockOf('p');

    // 走一遍全部公开 API。
    assert.equal(registry.resolve(block).name, 'paragraph');
    assert.equal(registry.estimateHeight(block), 28);
    assert.equal(registry.isHeavy(block), false);
    assert.equal(registry.plugins().length, 1);
    // `mount` 也要走一遍：这条插件没写 mounter，期望它抛**注册表自己的**错误。
    // 断言错误类型（而不是"没抛"）很关键 —— 如果它抛的是 DOM 哨兵那句，
    // 说明注册表在挂载路径上读了 DOM，而这条用例会误判成"如预期抛了"。
    assert.throws(
      () => registry.mount(block, fakeElement()),
      (error: unknown) =>
        error instanceof BlockRegistryError && /还没有 mounter/.test(error.message),
    );
  } finally {
    restore();
  }
});

/** 把 `document` / `window` 换成抛异常的取值器，返回还原函数。 */
function installDomSentinel(): () => void {
  const targets = ['document', 'window'] as const;
  const saved = targets.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

  for (const name of targets) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        throw new Error(`块注册表读取了 ${name} —— 纯数据层不许碰 DOM`);
      },
    });
  }

  return () => {
    targets.forEach((name, index) => {
      const descriptor = saved[index];
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, name);
      } else {
        Object.defineProperty(globalThis, name, descriptor);
      }
    });
  };
}

/** 一个占位元素。注册表只把它透传给 mounter，自己不碰它。 */
function fakeElement(): HTMLElement {
  return {} as unknown as HTMLElement;
}
