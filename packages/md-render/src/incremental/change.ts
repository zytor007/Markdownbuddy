/**
 * 增量解析的**位置映射** —— T14 ② 的第一块（`docs/05-T14` §1 候选 (a)）。
 *
 * ## 它回答什么
 *
 * 一次编辑之后：**每个旧块的区间挪到哪了**、**哪些旧块的源码字节被碰过**、
 * **有没有"没有一个块看得见"的改动**。三样都是纯位置问题，一个渲染树都不碰。
 *
 * ## 它**不**回答什么 —— 这两句是本文件最要紧的部分
 *
 * 1. **"这块的渲染树变没变"** —— 不知道，而且**不能从"字节没变"推出来**。
 *    `block-isolation.test.ts` 实测：412 个顶层块里有 **22 块**切片重渲染后与全文
 *    不同（全引用式链接），而它们的**源码一个字都没变**。
 * 2. **"哪些跨块产物过期了"** —— 标题锚点 / 脚注编号 / 引用定义集合今天只能整篇
 *    重算（`docs/05-T14` §3 第 3 条那张表就是这条的实测记录）。
 *
 * ⇒ 所以 `touched` 的语义被刻意压到最窄：**"这一块的源码字节被这次编辑碰过"**。
 * 拿它当"只需要重渲染这几块"用是**错的**；它能干的活是"哪些 DOM 要重建"
 * 与"哪些块的锚点要重算"。这一条不写清楚，下一个人一定会拿它当缓存键用，
 * 而症状是"改了正文、别处的链接停在旧地址"，**全程不报错**。
 *
 * ## 三个"看起来没事、其实有事"
 *
 * | 看起来 | 真相 |
 * |---|---|
 * | `touched` 为空 ⇒ 什么都不用做 | **错**。改动可能整个落在**洞**里 —— 段落之间的空行就是洞，而**加一条链接引用定义最常写的地方正是那里**。见下面的 `hole` 与 `change.test.ts` 最后那条实测 |
 * | `delta === 0` ⇒ 什么都没变 | **错**。等长替换（把 `甲` 换成 `乙`）delta 就是 0 |
 * | `range === null` ⇒ 没变 | **错**。`null` 的意思是"**不知道**"（见 `block.ts` 的三态），不是"没变" ⇒ 它进 `unknown`，不进 `touched`，`shifted` 里也还是 `null` |
 *
 * ## 偏移的口径：UTF-16 码元，不是字节
 *
 * `😀` 是 **2**、`甲` 是 **1**。`BlockRange` 本来就是这么算的（`render.ts` 的
 * `lineOffsets` 切的是 JS 字符串），这里跟着它。换成字节的话，前面有一个 emoji
 * 就整体错位 —— 而错位的症状是"点这个块、跳到另一个块"，**不报错**。
 * `md-fs` 的字节保真与这件事无关（`docs/07` 跨列不变量第 ① 条）。
 *
 * ## 为什么零长插入要碰**两侧**
 *
 * 在块边界上插一行，可能把一块**劈成两块**（插 `\n\n`），也可能把两块**并成一块**
 * （插一行续行）。两种情况下**两边的树都可能变**，而这一层判断不了是哪一种 ⇒
 * 闭区间 `[from, to]` 都算碰到。代价是多报几块（保守）；收益是"在边界上把一段
 * 拆开"这类改动不会漏 —— 漏了的症状同样是"树没跟着变"，不报错。
 *
 * ⚠️ 但**在空行上插一条定义**是这条规则**抓不到**的：空行本身不属于任何块
 * （它是洞），所以两侧都不 touched，而下一个段落的链接真的变了。
 * 那件事由 `hole` 负责报警，**不是**由 `touched` 负责。两件事必须分开写，
 * 否则下一个人会以为"touched 覆盖了所有情况"。
 *
 * ## 为什么碰到的块 `shifted` 是 `null` 而不是"原区间"
 *
 * 它的**新长度要等重解析才知道**（把一段话改长改短，块会变长变短）。
 * 给一个猜的区间比给 `null` 坏得多：`null` 的语义是"不知道"，调用方会去查；
 * 猜的值会被当真，然后"点这个块跳到别处"。这是 `block.ts` 三态的同一个道理，
 * 只是换了个地方用。
 */

import type { BlockRange } from '../block.ts';

/** 一次编辑（**调用方翻译好的**；本模块不算 diff）。偏移是 UTF-16 码元。 */
export interface SourceChange {
  /** 旧源码里被替换掉的区间起点（含）。 */
  readonly from: number;
  /** 旧源码里被替换掉的区间终点（**不含**，半开）。纯插入时 `to === from`。 */
  readonly to: number;
  /** 替换进去的新文本长度（纯删除时是 0）。 */
  readonly insertedLength: number;
}

/** 变更的入参不合法。**当场抛**，不静默夹取 —— 夹取会把"上游算错了"压成静默。 */
export class SourceChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceChangeError';
  }
}

/** 一次编辑之后，上一轮的块区间怎么样了。 */
export interface ChangeMap {
  /** 源码总长的变化量：`insertedLength - (to - from)`。可负。 */
  readonly delta: number;
  /**
   * 被这次编辑**碰到**的块序号（升序、无重复）。
   *
   * ⚠️ 语义只有一句：**这一块的源码字节被碰过**。**不是**"它的树变了"，
   * 也**不是**"只有它变了"（见文件头）。
   */
  readonly touched: readonly number[];
  /**
   * 区间**未知**的块序号（`range === null`，例如脚注区）。
   *
   * 不能声明它没变，也不能说它变了 ⇒ 单独一列，**不并进 `touched`**。
   * 两件事并成一列，读的人就只能靠猜（工作记忆 §十八：判据要能"分开报"）。
   */
  readonly unknown: readonly number[];
  /**
   * 位移后的区间，与入参等长。
   *
   * * 没碰到的块：整体平移（`delta === 0` 时**原样返回同一个对象**，不新建）
   * * 碰到的块：`null` —— 新长度要等重解析才知道
   * * 原本就是 `null` 的：还是 `null`
   */
  readonly shifted: readonly (BlockRange | null)[];
  /**
   * 源码变了、但**没有一个区间已知的块**看得见它。
   *
   * 洞 = 不产出节点的块所在的位置：链接引用定义、纯注释段、**段落之间的空行**、
   * 文档首尾的空白。`block-isolation.test.ts` 实测：`[k]: http://e\n\n正文\n`
   * 里第一块的 `from` 是 **15**，前 15 个码元不属于任何块。
   *
   * ⚠️ `hole` 为真**不等于**"没影响" —— 恰恰相反，它常常意味着"有影响，但这一层
   * 看不见"。调用方拿到 `hole === true` 应当按"全局产物全部重算"处理。
   * 真空操作（`from === to` 且 `insertedLength === 0`）的 `hole` 是 **false**：
   * 那才是唯一可以什么都不做的情形。
   *
   * ⚠️ 它说的是"**已知区间**的块都没碰到"。`unknown` 非空时，那些块照样可能被
   * 碰到 —— 所以 `hole === true` 与 `unknown.length > 0` 都得按"重算"处理，
   * 两件事分开报，但结论一样。
   */
  readonly hole: boolean;
}

/** 三个字段都必须是**非负整数**，且 `from <= to`。 */
function requireChange(change: SourceChange): void {
  const fields: readonly (readonly [string, number])[] = [
    ['from', change.from],
    ['to', change.to],
    ['insertedLength', change.insertedLength],
  ];
  for (const [name, value] of fields) {
    if (!Number.isInteger(value) || value < 0) {
      throw new SourceChangeError(
        `变更的 ${name} 必须是非负整数，拿到 ${String(value)} —— ` +
          '偏移是 JS 字符串下标（UTF-16 码元），不是字节',
      );
    }
  }
  if (change.from > change.to) {
    throw new SourceChangeError(
      `变更的 from (${String(change.from)}) 不能大于 to (${String(change.to)}) —— ` +
        '区间是半开的 [from, to)',
    );
  }
}

/** 源码总长的变化量。 */
function deltaOf(change: SourceChange): number {
  return change.insertedLength - (change.to - change.from);
}

/** 这次编辑什么都没改。 */
function isNoop(change: SourceChange): boolean {
  return change.from === change.to && change.insertedLength === 0;
}

/**
 * 把一个**旧**偏移映射到新源码里。
 *
 * 语义是"**跟着原来那个字走**"，不是"光标别动"：
 *
 * * `position < from` —— 没动
 * * `from <= position < to` —— 那个字被替换掉了 ⇒ `null`
 * * `position >= to` —— 整体加 `delta`
 *
 * ⚠️ 纯插入（`from === to`）时 `position === from` 落在**第三行** ⇒
 * 返回 `from + insertedLength`。旧位置 `from` 上原本那个字被推到插入的文本**之后**，
 * 这正是"跟着内容走"该有的答案。想实现"光标在插入点左边就别推它"，
 * 那是**光标**的语义，请调用方自己判 `position < from` —— 别改这里。
 */
export function shiftPosition(position: number, change: SourceChange): number | null {
  requireChange(change);
  if (!Number.isInteger(position) || position < 0) {
    throw new SourceChangeError(
      `位置必须是非负整数，拿到 ${String(position)} —— 偏移是 UTF-16 码元`,
    );
  }
  if (position < change.from) return position;
  if (position < change.to) return null;
  return position + deltaOf(change);
}

/** 块区间与这次编辑有没有交集（零长插入按**闭区间**判，理由见文件头）。 */
function intersects(range: BlockRange, change: SourceChange): boolean {
  if (change.from === change.to) {
    return range.from <= change.from && change.from <= range.to;
  }
  return change.from < range.to && change.to > range.from;
}

/**
 * 把一列块区间（`RenderedDocument.blockRanges` 或 `Block.range` 那一列）过一遍编辑。
 *
 * 只吃区间、不吃块：位置是位置，块是块。这样这个函数在"还没有块"的阶段就能用
 * （例如先算新区间、再决定要不要重新解析），也不会把 `Block` 的其余字段拖进来。
 */
export function mapChange(
  previous: readonly (BlockRange | null)[],
  change: SourceChange,
): ChangeMap {
  requireChange(change);
  const delta = deltaOf(change);
  const noop = isNoop(change);
  const touched: number[] = [];
  const unknown: number[] = [];
  const shifted: (BlockRange | null)[] = [];

  for (let index = 0; index < previous.length; index += 1) {
    const range = previous[index] ?? null;
    if (range === null) {
      unknown.push(index);
      shifted.push(null);
      continue;
    }
    if (noop) {
      shifted.push(range);
      continue;
    }
    if (intersects(range, change)) {
      touched.push(index);
      shifted.push(null);
      continue;
    }
    // 没碰到的块只有两种：整个在变更点**之前**（不动）或**之后**（整体平移）。
    // `delta === 0` 时连对象都不新建 —— 10 万块的一次按键不该有十万次分配。
    if (change.from > range.from || delta === 0) {
      shifted.push(range);
    } else {
      shifted.push({ from: range.from + delta, to: range.to + delta });
    }
  }

  return { delta, touched, unknown, shifted, hole: !noop && touched.length === 0 };
}
