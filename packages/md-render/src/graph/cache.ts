/**
 * 图块渲染结果的**缓存** —— 纯数据，一个 DOM 节点都不碰。
 *
 * ## 它缓存的是 **SVG 字符串**，不是解析好的节点
 *
 * 这条是本文件最重要的决定，理由是一条**静默故障**：DOM 的 `append` 是
 * **移动**语义，不是复制。把同一个 `<svg>` 节点挂进第二处，它会**从第一处消失**。
 * 而图块的产物今天正好有**两个**去处 —— 正文里那块 `figure`，以及 Viewer 的遮罩。
 *
 * 于是"缓存节点、两处共用"的写法在界面上表现为：打开 Viewer 之后**正文里那块图空了**，
 * 关掉 Viewer 之后它**再也没有回来**（节点还挂在遮罩的废件里）。整个过程不报错。
 *
 * 缓存字符串就没有这个可能：每次要挂都从字符串**重新解析**一份自己的节点
 * （解析器由 `graph/paint.ts` 注入，与正文那条路是同一个）。
 * 代价是每次多解析一次 —— 相对于"渲染一张图"可以忽略，而正确性没有第二种做法。
 *
 * ## 上限按**条数**，淘汰按**最久没用过**
 *
 * 一张万节点图的 SVG 可以有几百 KB 到几 MB。没有上限 = 内存随文档里图的数量
 * 无界增长，而"这篇文档有 800 张图"是完全正常的输入。
 *
 * 为什么不做"按总字节数淘汰"：字节数得把每个字符串的长度存下来并维护一个累计值，
 * 而**那个累计值一旦算错，淘汰就永远不触发**（症状是内存慢慢涨，没人看得出来）。
 * 条数上限是 O(1) 可验证的。真要按体积调，调的是那个常数。
 *
 * ## `clear()` **不**重置命中统计
 *
 * 命中/未命中是**诊断数据**，不是缓存的一部分。换主题时缓存整片作废（键里的主题维
 * 变了，旧条目再也命中不了），但"这次会话里命中率是多少"恰恰是那一瞬间最值得看的
 * 数字 —— 把它一起抹掉等于把唯一的证据也清了。
 */

/** 默认最多缓存多少张图。见文件头"上限按条数"。 */
export const DEFAULT_GRAPH_CACHE_LIMIT = 64;

/**
 * 渲染结果缓存。
 *
 * `get` 交回 `null` 表示**没有**（调用方据此去渲染）。注意它刻意**不**用
 * `undefined` 当"没有"：`Map.get` 本来就用 `undefined` 表示缺失，而 SVG 字符串
 * 类型上不含 `undefined` —— 于是"存了一个空串"与"没存过"在实现里必须分得开。
 * 那条区分有断言（空串是合法的缓存值，不是未命中）。
 */
export interface GraphResultCache {
  /** 查。未命中返回 `null`，并记一次未命中。 */
  get(key: string): string | null;
  /** 存。同键覆盖，并把这一条挪成"最近用过"。 */
  set(key: string, value: string): void;
  /** 清空全部条目。**保留**命中统计（见文件头）。 */
  clear(): void;
  /** 当前条目数。 */
  readonly size: number;
  /** 命中次数（诊断）。 */
  readonly hits: number;
  /** 未命中次数（诊断）。 */
  readonly misses: number;
}

/**
 * 建一个缓存。
 *
 * @param limit 最多几条。必须是正整数 —— 见下。
 */
export function createGraphResultCache(limit: number = DEFAULT_GRAPH_CACHE_LIMIT): GraphResultCache {
  // 非正 / 非整数一律**抛**，与 `graph/cache-key.ts` 的"非有限宽高抛"同一条口径：
  // 这个数只有调用方一个来源，坏值只可能是写错了。而它的错法特别安静 ——
  // `limit = 0` 会让缓存**永远存不进东西**（每次 `set` 之后立刻被淘汰），
  // 界面上只是"图每次都重渲染"，看起来像性能问题、不像配置错误。
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(
      `图块缓存上限必须是正整数，拿到 ${String(limit)}。` +
        `（0 会让缓存永远存不住东西 —— 症状是"图每次都重渲染"，不像配置错误。）`,
    );
  }

  /** 插入序即 LRU 序：命中时删了再插，把它挪到末尾。 */
  const entries = new Map<string, string>();
  let hits = 0;
  let misses = 0;

  return {
    get(key) {
      const found = entries.get(key);
      // 判 `undefined` 而不是判空串：空串是**合法的缓存值**（见接口注）。
      if (found === undefined) {
        misses += 1;
        return null;
      }
      hits += 1;
      entries.delete(key);
      entries.set(key, found);
      return found;
    },

    set(key, value) {
      // 先删再插：Map 的 `set` 对已存在的键**不会**改变插入位置，
      // 直接 `set` 会让"覆盖写入"的那一条永远停在老位置上、被优先淘汰。
      entries.delete(key);
      entries.set(key, value);

      while (entries.size > limit) {
        const oldest = entries.keys().next();
        if (oldest.done === true) {
          // 不可能：循环条件已经保证 `size > limit >= 1`。写出来是为了让
          // `noUncheckedIndexedAccess` 之下的收窄成立，顺便挡住"哪天 limit 被改成 0"。
          break;
        }
        entries.delete(oldest.value);
      }
    },

    clear() {
      entries.clear();
      // 有意**不动** `hits` / `misses`（见文件头）。
    },

    get size() {
      return entries.size;
    },
    get hits() {
      return hits;
    },
    get misses() {
      return misses;
    },
  };
}
