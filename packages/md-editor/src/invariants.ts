/**
 * 计划的两类判据：**合法性**（`checkPlan`）与**行角色剖面**（`lineRoleProfile`）。
 * 纯数据。
 *
 * ## 这两个函数守的是 §4.3 的五条约束里能落成机器判据的那两条
 *
 * | §4.3 的约束 | 在这里怎么落 |
 * |---|---|
 * | ① 装饰**永不修改文档** | 不是靠检查，是靠**形状**：`DecorationSpec` 只有 `from` / `to` / `kind` 三个字段，**没有地方放文本**。`plan.test.ts` 里另有一条"计划里不含源码字符"的用例，守的是"将来有人往这里加 `text` 字段" |
 * | ② **行高恒定**（与光标位置无关） | `lineRoleProfile` + "两份计划的剖面必须逐项相等"。**关键是要配一条会变的用例** —— 否则"装饰根本没生效"也能让"剖面相等"全绿。⚠️ 剖面**只认 `block-layout`**：`block-replace`（代码围栏/图围栏）与光标位置本来就有关，算进来的话这条判据恒真 |
 * | ③ **窄失效** | `diff.ts` 的 `planDistance`（改动一处 → 距离是常数级，不是全文级） |
 * | ④ **鼠标冻结守卫** | `diff.ts` 的 `planGate` |
 * | ⑤ `WidgetType.eq()` / `destroy()` | `diff.ts` 的 `widgetKey`（纯数据侧给出"什么算相等"），`eq` / `destroy` 本身在 CM 侧 |
 *
 * ## 为什么合法性检查要**独立于计划器**
 *
 * 计划器自己"保证"输出合法，等于把判据写在实现里 —— 那么实现改了、
 * 判据跟着改，就没有东西守着了。独立的检查器可以喂**手写的**坏计划
 * （`invariants.test.ts` 就是这么做的），于是"归一化写错了"这件事
 * 在计划器那一侧会被抓住，而不是被一起带偏。
 */

import { decorationScopeOf, type DecorationKind } from './kinds.ts';
import { isLineAligned } from './lines.ts';
import { compareSpecs, type DecorationSpec } from './plan.ts';

/** 违反的四种形态。**每种都有对应的"会用坏它的写法"**。 */
export type PlanViolation =
  /** 区间越出源码。症状：`DecorationSet` 在应用时抛（或更糟，静默夹取）。 */
  | { readonly kind: 'out-of-range'; readonly decoration: DecorationSpec }
  /** 空区间。症状：一条什么都不替换的装饰，白占一次 diff。 */
  | { readonly kind: 'empty-range'; readonly decoration: DecorationSpec }
  /** 行内装饰跨了换行。**症状：把换行也替掉 ⇒ 行数变了 ⇒ 版式跳（CLS ≠ 0）**。 */
  | { readonly kind: 'inline-crosses-line'; readonly decoration: DecorationSpec }
  /** 块级装饰没覆盖整行。症状：从行中间替掉，那半行"被吃掉一截"。 */
  | { readonly kind: 'block-not-line-aligned'; readonly decoration: DecorationSpec }
  /** 同 kind 的两条重叠。症状：渲染层画两遍，且合并规则被认为失效。 */
  | { readonly kind: 'overlapping-same-kind'; readonly a: DecorationSpec; readonly b: DecorationSpec }
  /** 没排序。症状：下游按"相邻即合并"做的任何优化都会漏。 */
  | { readonly kind: 'unsorted'; readonly index: number };

/**
 * 检查一份计划的合法性。返回**全部**违规（不是第一个）——
 * 只报第一个会让人"修一处、跑一次"，而这类错误的成因往往是一处的。
 */
export function checkPlan(
  source: string,
  decorations: readonly DecorationSpec[],
): readonly PlanViolation[] {
  const violations: PlanViolation[] = [];

  for (const decoration of decorations) {
    if (decoration.from < 0 || decoration.to > source.length) {
      violations.push({ kind: 'out-of-range', decoration });
      continue;
    }
    if (decoration.from >= decoration.to) {
      violations.push({ kind: 'empty-range', decoration });
      continue;
    }
    if (decorationScopeOf(decoration.kind) === 'inline') {
      if (source.slice(decoration.from, decoration.to).includes('\n')) {
        violations.push({ kind: 'inline-crosses-line', decoration });
      }
    } else if (!isLineAligned(source, decoration)) {
      violations.push({ kind: 'block-not-line-aligned', decoration });
    }
  }

  for (let index = 1; index < decorations.length; index += 1) {
    const previous = decorations[index - 1];
    const current = decorations[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    if (compareSpecs(previous, current) > 0) {
      violations.push({ kind: 'unsorted', index });
    }
  }

  const byKind = new Map<DecorationKind, DecorationSpec[]>();
  for (const decoration of decorations) {
    const group = byKind.get(decoration.kind);
    if (group === undefined) {
      byKind.set(decoration.kind, [decoration]);
    } else {
      group.push(decoration);
    }
  }
  for (const group of byKind.values()) {
    group.sort(compareSpecs);
    for (let index = 1; index < group.length; index += 1) {
      const a = group[index - 1];
      const b = group[index];
      if (a === undefined || b === undefined) {
        continue;
      }
      if (b.from < a.to) {
        violations.push({ kind: 'overlapping-same-kind', a, b });
      }
    }
  }

  return violations;
}

/**
 * 一行在版式上的**角色**。
 *
 * 它是"这一行长什么样"的**结构指纹** —— 不含量度（那要真 DOM），
 * 但含"是标题还是普通段落"这件决定高度的事。
 */
export type LineRole = DecorationKind | 'text' | 'blank';

/** 一行的区间（不含换行）。 */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

/**
 * 按 `\n` 切行，给出每行的区间。
 *
 * ⚠️ 以 `\n` 结尾的源码会**多出一个空行**（末尾那个）。这是刻意的：
 * CodeMirror 也这么算（`state.doc.lines` 对 `"a\n"` 是 2）。少算一行的话，
 * "剖面逐项相等"这条断言会在文档末尾那一行上与 CM 的真实行数分叉。
 */
export function lineRanges(source: string): readonly LineRange[] {
  const ranges: LineRange[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') {
      ranges.push({ from: start, to: index });
      start = index + 1;
    }
  }
  ranges.push({ from: start, to: source.length });
  return ranges;
}

/**
 * 每行的版式角色。**只认 `block-layout`** —— 行内装饰与整块替换类都不该算进来。
 *
 * * 行内装饰不影响一行的高度（只影响字形），算进来的话"光标压住某处"就会
 *   假装成"版式变了"。
 * * ⚠️ **`block-replace` 也排除在外**，理由不是"它不影响高度"（它影响得很厉害），
 *   而是它**与光标位置有关**：光标进到代码围栏里时那一块要露源码，高度本来就会变。
 *   那是**用户自己点进去**造成的，与 §4.3 约束②要消灭的"点格式化行时的跳动"
 *   不是一回事 —— 后者是光标在**任何**位置都会抖。把 `block-replace` 算进角色剖面，
 *   只会让"光标移动 ⇒ 剖面必变"变成恒真，那条判据就废了。
 *
 * 一行被多条块级装饰盖住时（`> - item` 里引用与列表都在这一行上），取**区间最小**
 * 的那条（最内层），同长度时按 kind 名字典序。选哪条本身不重要，重要的是**确定性**：
 * 只要它只依赖 `(源码, 计划)` 这两个入参，"与光标位置无关"才成立。
 *
 * ⚠️ "盖住"的口径是**完全包含这一行**（`from <= line.from && to >= line.to`）。
 * 于是 `> - item` 这一行的角色是 `blockquote` 而不是 `list` —— 因为
 * `list[2,8)` 的 `from` 在行中（`> ` 之后），它没有覆盖整行。这条口径是对的：
 * 那一行**是**一条引用行。
 */
export function lineRoleProfile(
  source: string,
  decorations: readonly DecorationSpec[],
): readonly LineRole[] {
  const blocks = decorations.filter(
    (decoration) => decorationScopeOf(decoration.kind) === 'block-layout',
  );

  return lineRanges(source).map((line) => {
    let best: DecorationSpec | null = null;
    for (const decoration of blocks) {
      if (decoration.from > line.from || decoration.to < line.to) {
        continue;
      }
      if (best === null) {
        best = decoration;
        continue;
      }
      const bestSpan = best.to - best.from;
      const span = decoration.to - decoration.from;
      if (span < bestSpan || (span === bestSpan && decoration.kind < best.kind)) {
        best = decoration;
      }
    }
    if (best !== null) {
      return best.kind;
    }
    return line.from === line.to ? 'blank' : 'text';
  });
}

/**
 * 两份计划的**行角色剖面是否一致**。
 *
 * 这是"编辑态 CLS = 0"在纯数据侧能给出的最强判据：光标从 A 挪到 B，
 * 只要每一行的版式角色都没变，那一行的**结构高度**就没变。
 *
 * ⚠️ 它**不**证明高度真的没变（字重、字号的量度在真 DOM 里）。
 * 所以这条判据只能与真机 CLS 一起看 —— 真机那条进 `docs/04` §2.3。
 */
export function sameLineRoles(
  source: string,
  a: readonly DecorationSpec[],
  b: readonly DecorationSpec[],
): boolean {
  const left = lineRoleProfile(source, a);
  const right = lineRoleProfile(source, b);
  if (left.length !== right.length) {
    return false;
  }
  return left.every((role, index) => role === right[index]);
}
