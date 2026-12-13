/**
 * 高度索引 —— 树状数组（Fenwick tree）。
 *
 * ## 它解决什么问题
 *
 * 虚拟化每一帧都要回答两个问题：
 *
 * 1. **滚动到 y 的位置时，第一块可见的块是第几块？**（视口定位）
 * 2. **第 i 块上面一共堆了多高？**（spacer 高度）
 *
 * 两者都是"高度前缀和"。10 万块的文档里，每次滚动都从头累加一遍是 O(n) ——
 * 一帧 10 万次加法，滚动必然掉帧。而**高度还会变**：块一挂上去就拿到实测高度
 * （估算值可能差一倍），于是每挂一批块就要改一批高度。
 *
 * 所以两个操作都得便宜。三种做法的账：
 *
 * | 结构 | 前缀和查询 | 单点更新 |
 * |---|---|---|
 * | 普通数组现算 | O(n) | O(1) |
 * | 前缀和数组 | O(1) | **O(n)** |
 * | 树状数组 | O(log n) | O(log n) |
 *
 * 第二行是关键：前缀和数组把代价挪到了**更新**上，而更新恰好发生在滚动帧里
 * （视口移动 → 挂新块 → 回填实测高度）。10 万块时一次更新的 O(n) 就是 10 万次
 * 写 —— 比查询还贵。树状数组两头都是 O(log n)，17 次操作封顶。
 *
 * ## `indexAt` 为什么不用二分找
 *
 * 直觉写法是对 `prefix(k)` 做二分 —— 但那是 **O(log² n)**：每次 `prefix` 自己
 * 就要 O(log n)。树状数组有个专门的下标查找法（二进制提升）：从不超过 `size`
 * 的最大 2 的幂开始往下试，每一步用已经累出的前缀和判断"这一段能不能整段吃掉"，
 * 一趟 O(log n) 直接得到答案。这个函数**每个滚动帧都会跑**，所以值得为它写
 * 一版不那么直观、但有交叉校验守着的实现（见下）。
 *
 * ## 值域守卫：不合法的高度**当场抛**，不静默夹取
 *
 * `NaN` 一旦进树，整棵索引全变 `NaN`，而症状是**滚动位置错乱且没有任何报错**
 * —— 这个项目已经因为 `f64::clamp` 不处理 `NaN` 吃过一次同类的亏（见
 * `registry.ts` 头注第 3 条与工作记忆 §十）。
 *
 * `registry.estimateHeight()` 已经在唯一出口处过了 `Number.isFinite`，所以进到
 * 这里的值本该是干净的。**那这里就不该再兜一次底** —— 兜底会把"上游守卫被绕过"
 * 这件事故意压成静默，而它正是需要被发现的那种。于是非有限值 / 负数在入口抛错，
 * 消息里点名是第几项、拿到了什么。
 *
 * ## 为什么用 `Float64Array`
 *
 * 一是省内存（10 万项：双精度 8 字节，而不是装箱的 `number[]`）；
 * 二是**写入**路径干净：`values[index] = value` 在类型化数组上就是写 `number`，
 * 不会像 `number[]` 那样被 `noUncheckedIndexedAccess` 变成"可能写入 `undefined`"。
 *
 * ⚠️ 但**读**没有豁免 —— 这一点最初写错了，是 `tsc` 抓出来的：
 * `noUncheckedIndexedAccess` 对类型化数组的 `[index: number]` 签名同样生效
 * （`tree[i] += x` 会当场报 `Object is possibly 'undefined'`），所以循环里那些
 * `?? 0` 是**必需**的，不是啰嗦。代价是"下标算错了"会悄悄变成"读到一个 0"，
 * 所以索引本身算得对不对，靠 `fenwick.test.ts` 的交叉校验守，而不是靠这里
 * 少写几个 `?? 0`。
 */

/** 高度索引。所有下标以**块**为单位，`[0, size)`。 */
export interface FenwickTree {
  /** 项数（块数）。 */
  readonly size: number;
  /** 第 `index` 项当前的值（高度）。O(1)。 */
  get(index: number): number;
  /**
   * 把第 `index` 项设为 `value`（**覆盖**，不是累加）。O(log n)。
   *
   * 传负数 / 非有限值当场抛 —— 见头注的值域守卫。
   */
  set(index: number, value: number): void;
  /** 前 `count` 项之和，即 `[0, count)`。`count` 取 `[0, size]`。O(log n)。 */
  prefix(count: number): number;
  /** 全部之和。O(1)。 */
  total(): number;
  /**
   * 满足 `prefix(i) <= offset` 的**最大** `i`，取值 `[0, size]`。
   *
   * 也就是"偏移量 `offset` 落在第几块的区间里"—— 落在末项之后时返回 `size`
   * （一个合法的哨兵：表示"已经没有块了"）。O(log n)。
   *
   * 高度全为非负数，所以 `prefix` 单调不减，最大 `i` 才有意义。高度为 0 的块
   * 会让 `prefix` 出现平台期，此时返回平台期的**右端** —— 定义如此，别处依赖它
   * （含 0 高度等价于"这块不占位，下一块接上"）。
   */
  indexAt(offset: number): number;
}

/** 下标 / 高度不合法。名字与 `BlockRegistryError` 同族：配置性错误当场抛。 */
export class HeightIndexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HeightIndexError';
  }
}

/** 高度必须是有限的非负数。 */
function requireHeight(value: number, index: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new HeightIndexError(
      `第 ${index} 项 的高度必须是有限的非负数，拿到 ${String(value)}。` +
        `（NaN 会一路污染整棵高度索引，把滚动位置弄乱且不报错 —— 所以挡在入口。）`,
    );
  }
  return value;
}

/** 索引必须是 `[0, size)` 内的整数。 */
function requireIndex(index: number, size: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= size) {
    throw new HeightIndexError(`高度索引的下标越界：${String(index)}，合法范围是 [0, ${size})。`);
  }
  return index;
}

/**
 * 建一棵高度索引。
 *
 * 构造是 **O(n)** 而不是 n 次 `set`（那是 O(n log n)）：直接按树状数组的定义
 * 自底向上累一遍。第一屏进来就要建索引，这个常数是用户能感觉到的。
 *
 * 参数取 `ArrayLike<number>` 而不是 `readonly number[]`：高度模型的估算值是
 * `Float64Array`，而它**不是**数组（没有 `concat` / `flatMap` 那些方法），
 * 声明成 `readonly number[]` 会在调用处报类型错 —— 而正确的修法是让这个签名
 * 只要求它真正用到的东西（`length` + 按下标读），不是把 `Float64Array`
 * 转成普通数组（那等于白扔一次分配，且丢了这个类型存在的理由）。
 */
export function createFenwick(heights: ArrayLike<number>): FenwickTree {
  const values = new Float64Array(heights.length);
  for (let i = 0; i < values.length; i += 1) {
    values[i] = requireHeight(heights[i] ?? 0, i);
  }
  return buildIndex(values);
}

/** @internal Caller provides a private layout. Only set() may modify it. */
export function indexLayout(values: Float64Array): FenwickTree {
  for (let i = 0; i < values.length; i++) requireHeight(values[i] ?? 0, i);
  return buildIndex(values);
}

function buildIndex(values: Float64Array): FenwickTree {
  const size = values.length;
  const tree = new Float64Array(size + 1);
  // 自底向上：每个节点把自己的值并进"下一个父亲"，父亲是最小的大于 i 的
  // 覆盖者（i + lowbit(i)）。
  for (let index = 1; index <= size; index += 1) {
    tree[index] = (tree[index] ?? 0) + (values[index - 1] ?? 0);
    const parent = index + (index & -index);
    if (parent <= size) {
      tree[parent] = (tree[parent] ?? 0) + (tree[index] ?? 0);
    }
  }

  // Binary lifting always starts at the same power of two for this tree.
  let initialStep = 1;
  while (initialStep * 2 <= size) initialStep *= 2;

  const prefix = (count: number): number => {
    if (!Number.isInteger(count) || count < 0 || count > size) {
      throw new HeightIndexError(`高度索引的前缀范围越界：${String(count)}，合法范围是 [0, ${size}]。`);
    }
    let sum = 0;
    let position = count;
    while (position > 0) {
      sum += tree[position] ?? 0;
      position -= position & -position;
    }
    return sum;
  };

  // Keep the same summation order as prefix(size), once per batch of changes.
  let total: number | undefined;
  return {
    size,

    get(index) {
      return values[requireIndex(index, size)] ?? 0;
    },

    set(index, value) {
      requireIndex(index, size);
      const next = requireHeight(value, index);
      const previous = values[index] ?? 0;
      if (next === previous) {
        return;
      }
      const delta = next - previous;
      values[index] = next;
      total = undefined;
      for (let position = index + 1; position <= size; position += position & -position) {
        tree[position] = (tree[position] ?? 0) + delta;
      }
    },

    prefix,

    total() {
      return total ??= prefix(size);
    },

    indexAt(offset) {
      if (!Number.isFinite(offset)) {
        throw new HeightIndexError(
          `indexAt 的偏移量必须是有限数，拿到 ${String(offset)}。` +
            `（调用方本该在入口把非法滚动位置夹到 0 —— 走到这里说明那道守卫被绕过了。）`,
        );
      }
      if (offset < 0) {
        return 0;
      }

      // 二进制提升：从不超过 size 的最大 2 的幂开始往下试。
      let step = initialStep;

      let position = 0;
      let accumulated = 0;
      while (step > 0) {
        const candidate = position + step;
        // `accumulated` 始终等于 `prefix(position)`。吃掉这一步之后若仍不超过
        // offset，说明答案还在更右边 —— 整段吃掉，不再回头。
        if (candidate <= size && accumulated + (tree[candidate] ?? 0) <= offset) {
          position = candidate;
          accumulated += tree[candidate] ?? 0;
        }
        step >>= 1;
      }

      return position;
    },
  };
}
