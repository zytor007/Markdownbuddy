/**
 * 计划之间的**增量**与**门控**。纯数据。
 *
 * 这里回答三个问题：
 *
 * 1. **改了一处，变了多少条？**（`planDistance`）—— §4.3 第 3 步"窄失效"的判据。
 * 2. **鼠标按着的时候要不要重建？**（`planGate`）—— §4.3 第 4 条约束"鼠标冻结守卫"。
 * 3. **两个 widget 算不算同一个？**（`widgetKey`）—— §4.3 第 5 条约束的一半，
 *    另一半（`eq()` / `destroy()` 的**调用**）在 CM 侧。
 *
 * ## 为什么这三件事在纯数据层，而不是在 CM 侧顺手做
 *
 * 因为它们是**决策**而不是**机制**：CM 提供 `DecorationSet.map()` 之类的机制，
 * 但"按着鼠标时该不该应用新装饰"是个策略。放在 CM 侧做，判据就只能靠真 DOM；
 * 放在这里，`planGate` 的每条分支都能在裸 Node 里断言。
 */

import {
  EMPTY_PLAN,
  type DecorationPlan,
  type DecorationSpec,
} from './plan.ts';
import { type DecorationKind } from './kinds.ts';

/**
 * 一条装饰的**结构化键**。用于集合运算（差分 / 相等）。
 *
 * ⚠️ 不是哈希：**哈希会碰撞，而碰撞在这里是静默故障** —— 两条不同的装饰撞上
 * 同一个键，差分就会认为"没变"，于是那一条装饰**永远不更新**。
 * 拼接不会碰撞：`kind` 取自固定集合（不含分隔符），两个数字在前、变长的字段在后。
 *
 * 顺序是 `from` / `to` / `kind` 而不是 `kind` 在前 —— 数字在前时前缀是定长的
 * 数字串，分隔符的位置无歧义。与 `graph/cache-key.ts` 是同一条口径。
 */
export function specKey(spec: DecorationSpec): string {
  return `${spec.from}\u0000${spec.to}\u0000${spec.kind}`;
}

/** 两份计划是否**逐项相同**（含 `skipped`）。 */
export function plansEqual(a: DecorationPlan, b: DecorationPlan): boolean {
  return (
    sameSpecs(a.decorations, b.decorations) && sameSpecs(a.skipped, b.skipped)
  );
}

function sameSpecs(
  a: readonly DecorationSpec[],
  b: readonly DecorationSpec[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((spec, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      spec.from === other.from &&
      spec.to === other.to &&
      spec.kind === other.kind
    );
  });
}

/** 两份计划的差。 */
export interface PlanDiff {
  readonly added: readonly DecorationSpec[];
  readonly removed: readonly DecorationSpec[];
}

/**
 * 差分。按 `specKey` 做集合运算，**不考虑顺序**（顺序由计划器保证，
 * 差分只关心"这一条还在不在"）。
 */
export function diffPlans(previous: DecorationPlan, next: DecorationPlan): PlanDiff {
  const before = new Set(previous.decorations.map(specKey));
  const after = new Set(next.decorations.map(specKey));

  return {
    added: next.decorations.filter((spec) => !before.has(specKey(spec))),
    removed: previous.decorations.filter((spec) => !after.has(specKey(spec))),
  };
}

/**
 * 差分规模 = 新增 + 删除的条数。
 *
 * 它是"**窄失效**"的判据：在 500 行的文档里改一个字符，这个数应当是**常数级**
 * （只与那一行的装饰有关），而不是与总装饰数同量级。若某天有人把计划器改成
 * "整篇重算"（比如去掉了视口剪枝），这个数会跳成全文级 —— 而**别的断言都不会红**。
 */
export function planDistance(previous: DecorationPlan, next: DecorationPlan): number {
  const diff = diffPlans(previous, next);
  return diff.added.length + diff.removed.length;
}

/**
 * 门控状态。**只有两个字段**：已经应用的那份，与等着应用的那份。
 *
 * "等着应用"最多一份 —— 鼠标按着时可能算了很多次计划，但只有**最后一份**有意义。
 * 留一个队列会让松开鼠标时按顺序回放一串过期的中间态（用户看到装饰闪几下）。
 */
export interface GateState {
  readonly applied: DecorationPlan;
  readonly pending: DecorationPlan | null;
}

/** 初值。 */
export function initialGateState(): GateState {
  return { applied: EMPTY_PLAN, pending: null };
}

/**
 * 鼠标冻结守卫。**纯函数** —— 给同一组入参，结果永远相同。
 *
 * 三条规则，每条都对应一种真实坏法：
 *
 * 1. **按着鼠标 + 计划变了 → 不应用，挂起。** 应用会让光标底下的文字重排，
 *    而用户正按着鼠标选它 —— 表现是"拖选到一半，选区的另一端跳了"。
 * 2. **松开鼠标 → 应用挂起的那份**（不是"再算一遍"）：挂起的那份是最后一次
 *    真实输入算出来的，重算反而可能引入新的输入。
 * 3. **新计划与已应用的一致 → 把挂起的丢掉。** 这一条容易漏，而漏了的症状是
 *    "挂起的那份永远在等"，于是鼠标松开后先应用一份**过期**的，再被下一帧纠正 ——
 *    用户看到一次闪烁。挂起的那份之所以过期，是因为它算出来之后文档又变回去了。
 */
export function planGate(
  state: GateState,
  next: DecorationPlan,
  pointerDown: boolean,
): GateState {
  if (!plansEqual(state.applied, next)) {
    if (pointerDown) {
      return { applied: state.applied, pending: next };
    }
    return { applied: next, pending: null };
  }
  if (state.pending === null) {
    return state;
  }
  return { applied: state.applied, pending: null };
}

/**
 * 一个 widget 的**身份**。CM 侧 `WidgetType.eq()` 就是比较它。
 *
 * 三个维度，一个都不能少：
 *
 * * `kind` —— 种类不同当然不是同一个 widget；
 * * `showsSource` —— ⚠️ **这一维最容易漏**。同一个区间在"光标在里面"
 *   与"光标在外面"时渲染的是**两种东西**（源码 vs 渲染结果）。漏了它，
 *   光标进出时 `eq()` 返回 `true`，CM 认为"可以复用"，于是**界面不更新** ——
 *   用户看到光标进了公式、公式还是渲染好的样子，光标进不去。**不报错**。
 * * `text` —— 区间里的原文。文档改了而区间没动时（等长替换），只有它能区分。
 *
 * `text` 前面放了它的长度：它是唯一变长的字段，长度前缀让这个键**自定界**
 * （与 `graph/cache-key.ts` 对 `source` 的处理同款）。
 */
export function widgetKey(input: {
  readonly kind: DecorationKind;
  readonly text: string;
  readonly showsSource: boolean;
}): string {
  const flag = input.showsSource ? '1' : '0';
  return `${input.kind}\u0000${flag}\u0000${input.text.length}\u0000${input.text}`;
}
