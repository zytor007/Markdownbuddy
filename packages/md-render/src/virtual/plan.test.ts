/**
 * 挂载计划的测试。
 *
 * ## 这份测试的重心：**最小性**，而不是"结果对不对"
 *
 * 一个"旧的全拆、新的全挂"的实现，屏幕上的结果与正确实现**完全一样** ——
 * 往返判据（挂完之后等于新窗口）照样成立，覆盖判据也照样成立。所以那几条断言
 * 单独拿出来**分不出对错**。
 *
 * 它真正错的地方是"改了多少"：每次滚动重挂整窗口 = 丢光 DOM 状态
 * （图片重新解码、灯箱监听重接、横向滚动归零）+ 虚拟化白做。
 *
 * 所以这里有一条别处没有的判据：**同时在旧窗口与新窗口里的块，既不许出现在
 * `remove` 里，也不许出现在 `add` 里**。它与实现无关（交集是用朴素循环算的），
 * 也是全批唯一一条能咬住"全拆全挂"的断言。
 *
 * ## 另外两条
 *
 * 1. **往返**：`remove` 补上保留区应该恰好等于旧区间；`add` 补上保留区应该恰好
 *    等于新区间。少拆一块 = 屏幕外还挂着东西，少挂一块 = 屏幕上缺一段。
 * 2. **升序无重复**：DOM 层按这个顺序插入。乱序不会报错，只会让内容**错位**。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHeightModel } from './heights.ts';
import { planMount, type LiveRange, type MountPlan } from './plan.ts';
import { computeViewport, type ViewportWindow } from './viewport.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/**
 * 只关心下标的窗口。
 *
 * `planMount` **不读** spacer 那三个字段（占位高的真源是 `spacerHeights`，
 * 在 `viewport.test.ts` 里单独测），所以这里一律填 0。填了真值也不会被读到 ——
 * 而"填了值"会给人"它被用了"的错觉，那种错觉正是让过期字段活下来的土壤。
 */
function win(start: number, end: number): ViewportWindow {
  return { start, end, topSpacer: 0, bottomSpacer: 0, total: 0 };
}

/** `[start, end)` 的下标数组。 */
function indices(start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start; i < end; i += 1) {
    out.push(i);
  }
  return out;
}

/**
 * 朴素参照：这一对区间之下**应该**被保留的块。
 *
 * 直接用交集的定义算（两个循环），**不调 `planMount`** —— 判据与实现各走一条路。
 */
function naivelyKept(previous: LiveRange | null, next: ViewportWindow): number[] {
  if (previous === null) {
    return [];
  }
  const kept: number[] = [];
  for (let i = previous.start; i < previous.end; i += 1) {
    if (i >= next.start && i < next.end) {
      kept.push(i);
    }
  }
  return kept;
}

/** 排序去重 —— 用来把"集合相等"从"顺序相等"里剥出来。 */
function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/** 把计划"应用"到上一帧：保留区留着，`add` 新建，`remove` 丢掉。 */
function applyPlan(previous: LiveRange | null, plan: MountPlan, next: ViewportWindow): number[] {
  const kept = naivelyKept(previous, next);
  return sorted([...kept, ...plan.add]);
}

/**
 * 三条与实现无关的不变量，扫随机输入用。
 *
 * 返回违反项的描述（空数组 = 全过），而不是当场 assert —— 扫描里要能报出
 * "哪一组输入坏了"，只给一句"断言失败"没法复现。
 */
function invariantViolations(
  previous: LiveRange | null,
  next: ViewportWindow,
  count: number,
): string[] {
  const plan = planMount(previous, next, count);
  const kept = naivelyKept(previous, next);
  const problems: string[] = [];

  const addSet = new Set(plan.add);
  const removeSet = new Set(plan.remove);

  // 1. 最小性：保留的块一处都不许出现。
  for (const i of kept) {
    if (addSet.has(i)) {
      problems.push(`块 ${i} 在保留区里却要重挂`);
    }
    if (removeSet.has(i)) {
      problems.push(`块 ${i} 在保留区里却要拆掉`);
    }
  }

  // 2. 往返：保留区 + remove 恰好是旧的；保留区 + add 恰好是新的。
  const liveOld = previous === null ? [] : indices(previous.start, previous.end);
  const liveNext = indices(next.start, next.end);
  if (JSON.stringify(sorted([...kept, ...plan.remove])) !== JSON.stringify(sorted(liveOld))) {
    problems.push(`保留区 + remove 不等于上一帧：[${sorted([...kept, ...plan.remove])}]`);
  }
  if (JSON.stringify(sorted([...kept, ...plan.add])) !== JSON.stringify(sorted(liveNext))) {
    problems.push(`保留区 + add 不等于这一帧：[${sorted([...kept, ...plan.add])}]`);
  }

  // 3. 升序无重复，且两段不重叠。
  for (const [name, list] of [
    ['remove', plan.remove],
    ['add', plan.add],
  ] as const) {
    for (let i = 1; i < list.length; i += 1) {
      const previousItem = list[i - 1];
      const current = list[i];
      if (previousItem !== undefined && current !== undefined && current <= previousItem) {
        problems.push(`${name} 不是严格升序：${previousItem} → ${current}`);
      }
    }
  }
  for (const i of plan.add) {
    if (removeSet.has(i)) {
      problems.push(`块 ${i} 同时出现在 add 与 remove 里`);
    }
  }

  // 4. 下标必须落在文档里。
  for (const i of [...plan.add, ...plan.remove]) {
    if (!Number.isInteger(i) || i < 0 || i >= count) {
      problems.push(`下标 ${i} 越出 [0, ${count})`);
    }
  }

  return problems;
}

// ---------------------------------------------------------------------------
// 直接用例
// ---------------------------------------------------------------------------

test('上一帧什么都没挂：整个窗口都是新增', () => {
  const plan = planMount(null, win(3, 8), 20);
  assert.deepEqual(plan.add, [3, 4, 5, 6, 7]);
  assert.deepEqual(plan.remove, []);
});

test('窗口没动：一个块都不碰', () => {
  const plan = planMount({ start: 3, end: 8 }, win(3, 8), 20);
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.remove, []);
});

test('窗口右移一格：只挂新进来的那一块、只拆离开的那一块', () => {
  const plan = planMount({ start: 0, end: 5 }, win(1, 6), 20);
  assert.deepEqual(plan.add, [5]);
  assert.deepEqual(plan.remove, [0]);
});

test('窗口左移一格：与右移对称', () => {
  const plan = planMount({ start: 1, end: 6 }, win(0, 5), 20);
  assert.deepEqual(plan.add, [0]);
  assert.deepEqual(plan.remove, [5]);
});

test('跳到不相交的位置：旧的全拆、新的全挂', () => {
  const plan = planMount({ start: 0, end: 5 }, win(100, 104), 200);
  assert.deepEqual(plan.remove, [0, 1, 2, 3, 4]);
  assert.deepEqual(plan.add, [100, 101, 102, 103]);
});

test('窗口收缩进旧窗口内部：只拆不挂', () => {
  const plan = planMount({ start: 0, end: 10 }, win(3, 7), 20);
  assert.deepEqual(plan.remove, [0, 1, 2, 7, 8, 9]);
  assert.deepEqual(plan.add, []);
});

test('窗口扩张到包住旧窗口：只挂不拆', () => {
  const plan = planMount({ start: 5, end: 8 }, win(0, 12), 20);
  assert.deepEqual(plan.add, [0, 1, 2, 3, 4, 8, 9, 10, 11]);
  assert.deepEqual(plan.remove, []);
});

test('窗口为空（start === end）：拆光，但一块都不挂', () => {
  const plan = planMount({ start: 2, end: 5 }, win(7, 7), 10);
  assert.deepEqual(plan.remove, [2, 3, 4]);
  assert.deepEqual(plan.add, []);
});

test('上一帧是空区间，与从未挂过等价', () => {
  assert.deepEqual(
    planMount({ start: 4, end: 4 }, win(1, 3), 10),
    planMount(null, win(1, 3), 10),
  );
});

test('旧窗口与新窗口恰好相邻（不重叠）：没有保留区，新的全挂', () => {
  const plan = planMount({ start: 0, end: 5 }, win(5, 9), 20);
  assert.deepEqual(plan.remove, [0, 1, 2, 3, 4]);
  assert.deepEqual(plan.add, [5, 6, 7, 8]);
});

test('空文档（count === 0）：什么都不挂也不拆', () => {
  const plan = planMount(null, win(0, 0), 0);
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.remove, []);
});

test('单块文档：窗口恰好是那一块', () => {
  const plan = planMount(null, win(0, 1), 1);
  assert.deepEqual(plan.add, [0]);
  assert.deepEqual(plan.remove, []);
});

test('窗口贴着文档末尾：不越出块数', () => {
  const plan = planMount({ start: 6, end: 10 }, win(8, 10), 10);
  assert.deepEqual(plan.remove, [6, 7]);
  assert.deepEqual(plan.add, []);
});

// ---------------------------------------------------------------------------
// 核心判据：最小性
// ---------------------------------------------------------------------------

test('重叠的块绝不出现在 remove／add 里 —— 这条是防"全拆全挂"的', () => {
  // ⚠️ 这条断言是本模块**唯一**能咬住"旧的全拆、新的全挂"的判据。
  // 那种实现的往返与覆盖判据全部成立（屏幕上的结果一模一样），所以别的用例
  // 都分不出对错；而它每滚动一帧就丢掉整窗口的 DOM 状态、并把虚拟化变成
  // "每帧重建 320 个元素"。扫一组"部分重叠"的输入把它钉住。
  const cases: readonly (readonly [LiveRange, ViewportWindow])[] = [
    [{ start: 0, end: 10 }, win(5, 15)], // 右移一半
    [{ start: 5, end: 15 }, win(0, 10)], // 左移一半
    [{ start: 0, end: 10 }, win(3, 7)], // 收缩
    [{ start: 5, end: 8 }, win(0, 12)], // 扩张
    [{ start: 0, end: 10 }, win(0, 10)], // 不动
    [{ start: 0, end: 10 }, win(9, 19)], // 只重叠一格
  ];

  for (const [previous, next] of cases) {
    const plan = planMount(previous, next, 64);
    const kept = naivelyKept(previous, next);
    // 先自检夹具：这些用例**真的**有重叠区 —— 否则下面的循环空转、断言恒真。
    assert.ok(kept.length > 0, `夹具没造出重叠区：${JSON.stringify(previous)} → ${JSON.stringify(next)}`);

    for (const i of kept) {
      assert.ok(!plan.remove.includes(i), `块 ${i} 在保留区里却被拆掉`);
      assert.ok(!plan.add.includes(i), `块 ${i} 在保留区里却被重挂`);
    }
  }
});

test('重叠区的块数不变时，拆与挂的数量都只等于"换掉的那几块"', () => {
  // 右移 3 格、窗口 10 块 ⇒ 进 3 出 3，其余 7 块原样不动。
  const plan = planMount({ start: 0, end: 10 }, win(3, 13), 64);
  assert.equal(plan.add.length, 3);
  assert.equal(plan.remove.length, 3);
  assert.deepEqual(plan.add, [10, 11, 12]);
  assert.deepEqual(plan.remove, [0, 1, 2]);
});

test('把计划应用到上一帧，恰好得到这一帧的窗口（往返）', () => {
  const previous: LiveRange = { start: 4, end: 14 };
  const next = win(9, 21);
  const plan = planMount(previous, next, 64);

  assert.deepEqual(applyPlan(previous, plan, next), indices(next.start, next.end));
  // 反向：保留区 + remove 必须恰好覆盖上一帧（少拆一块 = 屏幕外还挂着东西）。
  assert.deepEqual(
    sorted([...naivelyKept(previous, next), ...plan.remove]),
    indices(previous.start, previous.end),
  );
});

// ---------------------------------------------------------------------------
// 脏输入：夹取，不抛
// ---------------------------------------------------------------------------

test('上一帧越界（块数变少）时夹回文档范围，不抛', () => {
  // 换文档之后 `previous` 常常还指着旧文档的下标。抛出去会被滚动帧吞掉。
  const plan = planMount({ start: 8, end: 40 }, win(0, 3), 10);
  assert.deepEqual(plan.remove, [8, 9]);
  assert.deepEqual(plan.add, [0, 1, 2]);
});

test('上一帧整个在文档之外时，等价于什么都没挂', () => {
  const plan = planMount({ start: 50, end: 60 }, win(0, 2), 10);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.add, [0, 1]);
});

test('上一帧含 NaN / 小数时不抛，且产出的下标都是合法整数', () => {
  for (const previous of [
    { start: Number.NaN, end: 5 },
    { start: 2, end: Number.NaN },
    { start: 1.7, end: 4.2 },
    { start: -3, end: 4 },
  ]) {
    const plan = planMount(previous, win(0, 3), 10);
    for (const i of [...plan.add, ...plan.remove]) {
      assert.ok(Number.isInteger(i) && i >= 0 && i < 10, `非法下标 ${i}`);
    }
  }
});

test('反向区间（end < start）被夹成空区间，不产出负长度', () => {
  const plan = planMount({ start: 6, end: 2 }, win(4, 6), 10);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.add, [4, 5]);
});

test('块数本身是非有限值时按 0 处理', () => {
  const plan = planMount(null, win(0, 3), Number.NaN);
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.remove, []);
});

// ---------------------------------------------------------------------------
// 随机扫描
// ---------------------------------------------------------------------------

/** 固定种子的线性同余发生器（失败必须可复现）。 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

test('随机扫描：任意区间对的往返 / 最小性 / 升序三条不变量都成立', () => {
  const random = prng(0x7b6b);
  const count = 128;
  const problems: string[] = [];

  for (let round = 0; round < 400; round += 1) {
    const liveStart = Math.floor(random() * count);
    const liveEnd = liveStart + Math.floor(random() * (count - liveStart));
    const nextStart = Math.floor(random() * count);
    const nextEnd = nextStart + Math.floor(random() * (count - nextStart));

    const previous: LiveRange = { start: liveStart, end: liveEnd };
    const next = win(nextStart, nextEnd);

    for (const problem of invariantViolations(previous, next, count)) {
      problems.push(`[${liveStart},${liveEnd}) → [${nextStart},${nextEnd})：${problem}`);
    }
  }

  assert.deepEqual(problems, []);
});

test('随机扫描：刻意造"部分重叠"的输入，确保最小性那一格被真扫到', () => {
  // 均匀取两个区间时"重叠很多但又不完全一样"的比例不算小，但也不算大；
  // 而**最小性**只在那种输入上才被考验（完全不相交时全拆全挂与正确实现同解）。
  // 所以这里把新窗口**故意**放在旧窗口附近，让重叠区必然非空。
  const random = prng(0x51f3);
  const count = 64;
  let overlapped = 0;
  const problems: string[] = [];

  for (let round = 0; round < 400; round += 1) {
    const liveStart = Math.floor(random() * (count - 20));
    const width = 5 + Math.floor(random() * 15);
    const drift = Math.floor(random() * 9) - 4; // −4 … +4
    const nextStart = Math.max(0, Math.min(count - 1, liveStart + drift));
    const nextEnd = Math.min(count, nextStart + width);

    const previous: LiveRange = { start: liveStart, end: liveStart + width };
    const next = win(nextStart, nextEnd);

    if (naivelyKept(previous, next).length > 0) {
      overlapped += 1;
    }
    for (const problem of invariantViolations(previous, next, count)) {
      problems.push(`[${liveStart},${liveStart + width}) → [${nextStart},${nextEnd})：${problem}`);
    }
  }

  // 夹具自检：重叠样本**真的**占多数 —— 否则这个扫描退化成上一个，
  // 而最小性会在"没人测"的情况下显示成"全绿"。
  assert.ok(overlapped > 300, `重叠样本只有 ${overlapped} / 400，扫描没有真的压到最小性`);
  assert.deepEqual(problems, []);
});

test('随机扫描：脏掉的上一帧也不会抛，且结果始终合法', () => {
  const random = prng(0x2d9a);
  const count = 32;

  for (let round = 0; round < 300; round += 1) {
    // 刻意混入 NaN / 负数 / 越界 / 反向区间。
    const pick = (): number => {
      const roll = random();
      if (roll < 0.15) return Number.NaN;
      if (roll < 0.3) return -Math.floor(random() * 50);
      if (roll < 0.5) return Math.floor(random() * 200);
      return Math.floor(random() * count);
    };
    const previous: LiveRange = { start: pick(), end: pick() };
    const next = win(Math.floor(random() * count), count);

    const plan = planMount(previous, next, count);
    for (const i of [...plan.add, ...plan.remove]) {
      assert.ok(Number.isInteger(i) && i >= 0 && i < count, `非法下标 ${i}（脏输入 ${JSON.stringify(previous)}）`);
    }
  }
});

// ---------------------------------------------------------------------------
// 与 `computeViewport` 串起来（真实链路：窗口 → 计划）
// ---------------------------------------------------------------------------

test('接在 computeViewport 后面：连续滚动时每次只动两端各几块', () => {
  // 这一条把两个模块串起来跑，用的是真实模型。判据不是"窗口对不对"
  // （那是 viewport.test.ts 的事），而是**每帧的改动量必须有界**。
  const model = createHeightModel(Array.from({ length: 500 }, () => 30));
  const viewportHeight = 600;
  const buffer = 20;
  const maxLive = 320;

  let live: LiveRange | null = null;
  const totalAdded: number[] = [];

  for (let scrollTop = 0; scrollTop <= 3000; scrollTop += 25) {
    const window = computeViewport(model, scrollTop, viewportHeight, { buffer, maxLive });
    const plan = planMount(live, window, model.count);

    if (live === null) {
      // 首帧要挂满整个窗口 —— 那不是"改动过大"，是"从头开始"。
      // （这条也顺手钉住"首帧的计划就是整窗口"，别再让它与后续帧共用一条判据。）
      assert.equal(plan.add.length, window.end - window.start);
      assert.deepEqual(plan.remove, []);
    } else {
      // 每次滚动 25px、块高 30px ⇒ 至多跨过一块；窗口两端各多挂 `buffer` 块，
      // 所以每次进出都不会超过 2 块。
      assert.ok(
        plan.add.length <= 2 && plan.remove.length <= 2,
        `滚动到 ${scrollTop} 时改动过大：add ${plan.add.length} / remove ${plan.remove.length}`,
      );
    }

    totalAdded.push(...plan.add);
    live = { start: window.start, end: window.end };
  }

  // 夹具自检 + 反向断言：整段滚动**确实**挂过很多块（不是"每次都不动"）。
  // 没有这一条的话，"改动量有界"可能只是因为窗口压根没动。
  assert.ok(totalAdded.length > 100, `整段滚动只挂过 ${totalAdded.length} 块，窗口几乎没动`);
  // 而且每块只被挂过一次 —— 重复挂载就是"拆了又建"，正是最小性要防的。
  assert.equal(new Set(totalAdded).size, totalAdded.length, '有块被重复挂载');
});

test('a split difference keeps earlier plans intact across later jumps', () => {
  const prior = planMount(win(0, 60000), win(24, 59990), 60000);
  const removed = [...indices(0, 24), ...indices(59990, 60000)];
  const reversed = planMount(win(24, 59990), win(0, 60000), 60000);
  assert.deepEqual(prior, { add: [], remove: removed });
  assert.deepEqual(reversed, { add: removed, remove: [] });
});
