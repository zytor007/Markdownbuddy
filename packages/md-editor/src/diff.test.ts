/**
 * `diff.ts` 的用例。三个问题各一组：
 *
 * 1. `planDistance` —— §4.3 第 3 步"窄失效"的判据。**必须配一条反向用例**，
 *    否则"距离很小"这件事可能只是因为两份计划本来就一样。
 * 2. `planGate` —— §4.3 第 4 条约束"鼠标冻结守卫"。三条规则每条都对应一种
 *    真实坏法，所以每条都要有一条会红的用例。
 * 3. `widgetKey` —— §4.3 第 5 条约束（`WidgetType.eq()`）在纯数据侧的那一半。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  diffPlans,
  initialGateState,
  planDistance,
  planGate,
  plansEqual,
  specKey,
  widgetKey,
} from './diff.ts';
import { DECORATION_SCOPES, type DecorationKind } from './kinds.ts';
import {
  EMPTY_PLAN,
  planDecorations,
  type DecorationPlan,
  type DecorationSpec,
} from './plan.ts';
import { type SourceRange } from './syntax.ts';
import { parseMarkdown } from './test-syntax.ts';

function spec(from: number, to: number, kind: DecorationKind): DecorationSpec {
  return { from, to, kind };
}

function plan(
  decorations: readonly DecorationSpec[],
  skipped: readonly DecorationSpec[] = [],
): DecorationPlan {
  return { decorations, skipped };
}

function allOf(source: string): SourceRange[] {
  return [{ from: 0, to: source.length }];
}

describe('specKey：结构化拼接，不是哈希', () => {
  it('三个维度任何一个不同 → 键不同', () => {
    assert.notEqual(specKey(spec(0, 1, 'strong')), specKey(spec(0, 2, 'strong')));
    assert.notEqual(specKey(spec(0, 2, 'strong')), specKey(spec(1, 2, 'strong')));
    assert.notEqual(specKey(spec(0, 2, 'strong')), specKey(spec(0, 2, 'emphasis')));
  });

  it('三项全同 → 键相同（差分才认得出"这一条还在"）', () => {
    assert.equal(specKey(spec(0, 8, 'strong')), specKey(spec(0, 8, 'strong')));
  });

  it('**朴素拼接会碰撞、带分隔符不会**（`1|23` vs `12|3`）', () => {
    // 碰撞在这里是静默故障：两条不同的装饰撞上同一个键，差分就会认为"没变"，
    // 于是那一条装饰**永远不更新**。
    assert.notEqual(specKey(spec(1, 23, 'strong')), specKey(spec(12, 3, 'strong')));
    assert.equal(
      `1${23}strong`,
      `12${3}strong`,
      '这条说明朴素拼接真的会撞 —— 上面那条断言不是空操作',
    );
  });

  it('每个 kind 都不含分隔符（拼接才有唯一解）', () => {
    for (const kind of Object.keys(DECORATION_SCOPES)) {
      assert.ok(!kind.includes('\u0000'), `种类名里有分隔符：${kind}`);
    }
  });
});

describe('plansEqual：逐项相同（含 skipped）', () => {
  it('逐项相同 → true', () => {
    assert.equal(
      plansEqual(plan([spec(0, 1, 'strong')]), plan([spec(0, 1, 'strong')])),
      true,
    );
  });

  it('条数不同 → false', () => {
    assert.equal(
      plansEqual(plan([spec(0, 1, 'strong')]), plan([spec(0, 1, 'strong'), spec(2, 3, 'link')])),
      false,
    );
  });

  it('只有 `skipped` 不同 → false（它是**产物**，不是调试信息）', () => {
    assert.equal(
      plansEqual(
        plan([spec(0, 1, 'strong')], [spec(2, 3, 'link')]),
        plan([spec(0, 1, 'strong')], []),
      ),
      false,
    );
  });

  it('顺序不同 → false（顺序由计划器保证）', () => {
    assert.equal(
      plansEqual(plan([spec(0, 1, 'strong'), spec(4, 5, 'link')]), plan([spec(4, 5, 'link'), spec(0, 1, 'strong')])),
      false,
    );
  });

  it('两个空计划 → true', () => {
    assert.equal(plansEqual(EMPTY_PLAN, plan([])), true);
  });
});

describe('diffPlans：新增与删除各归各位', () => {
  it('一边多出来的进 added，一边少掉的进 removed', () => {
    const diff = diffPlans(
      plan([spec(0, 1, 'strong'), spec(4, 5, 'link')]),
      plan([spec(0, 1, 'strong'), spec(8, 9, 'heading')]),
    );
    assert.deepEqual(diff.added, [spec(8, 9, 'heading')]);
    assert.deepEqual(diff.removed, [spec(4, 5, 'link')]);
  });

  it('同一份计划 → 两边都空', () => {
    const one = plan([spec(0, 1, 'strong')]);
    assert.deepEqual(diffPlans(one, one), { added: [], removed: [] });
  });

  it('只比 `decorations`，不比 `skipped`（差分是给"要画什么"用的）', () => {
    assert.deepEqual(
      diffPlans(plan([], [spec(0, 1, 'strong')]), plan([], [])),
      { added: [], removed: [] },
    );
  });
});

describe('planDistance：窄失效的判据', () => {
  it('同一份输入两次 → 0', () => {
    const { source, root } = parseMarkdown('# h\n\n**b**\n');
    const at = (): DecorationPlan =>
      planDecorations({ source, root, visibleRanges: allOf(source), selection: null });
    assert.equal(planDistance(at(), at()), 0);
  });

  it('两百个标题的文档里在**末尾**追加一节 → 距离是常数级，远小于总装饰数', () => {
    // "窄失效"的判据：改一处，距离只与那一处有关，不与总装饰数同量级。
    const lines: string[] = [];
    for (let index = 0; index < 200; index += 1) {
      lines.push(`# h ${index}`, '');
    }
    const before = lines.join('\n');
    const after = `${before}# tail\n`;

    const planOf = (source: string): DecorationPlan => {
      const { root } = parseMarkdown(source);
      return planDecorations({ source, root, visibleRanges: allOf(source), selection: null });
    };
    const previous = planOf(before);
    const next = planOf(after);
    const total = previous.decorations.length + next.decorations.length;
    const distance = planDistance(previous, next);

    assert.ok(total > 100, `夹具太短，验不到"不是全文级"：${total}`);
    assert.ok(
      distance <= 4,
      `距离 ${distance} 与总装饰数 ${total} 同量级了 —— 像是整篇重算`,
    );
    assert.ok(distance < total / 10, `距离 ${distance} 不够"窄"（总数 ${total}）`);
  });

  it('反向用例：两份**完全不同**的计划 → 距离是全文级（上面那条不是恒真）', () => {
    const left = plan([spec(0, 1, 'strong'), spec(2, 3, 'link')]);
    const right = plan([spec(8, 9, 'heading'), spec(10, 11, 'list')]);
    assert.equal(planDistance(left, right), 4);
  });

  it('空计划之间 → 0', () => {
    assert.equal(planDistance(EMPTY_PLAN, plan([])), 0);
  });
});

describe('planGate：鼠标冻结守卫', () => {
  const p1 = plan([spec(0, 5, 'strong')]);
  const p2 = plan([spec(0, 6, 'strong')]);
  const p3 = plan([spec(0, 7, 'strong')]);

  it('初值：空计划、没有挂起，而且是**新造的**（共享的话两个编辑器会互相污染）', () => {
    assert.deepEqual(initialGateState(), { applied: EMPTY_PLAN, pending: null });
    assert.notStrictEqual(initialGateState(), initialGateState());
  });

  it('规则 1：**按着鼠标** + 计划变了 → 不应用，挂起', () => {
    // 应用会让光标底下的文字重排，而用户正按着鼠标选它 ——
    // 表现是"拖选到一半，选区的另一端跳了"。
    const state = planGate(initialGateState(), p1, true);
    assert.equal(state.applied, EMPTY_PLAN);
    assert.equal(state.pending, p1);
  });

  it('规则 2：**没按鼠标** + 计划变了 → 立刻应用', () => {
    const state = planGate(initialGateState(), p1, false);
    assert.equal(state.applied, p1);
    assert.equal(state.pending, null);
  });

  it('规则 3：松开鼠标 → 应用挂起的那份（**不是**再算一遍）', () => {
    // 挂起的那份是最后一次真实输入算出来的；重算反而可能引入新的输入。
    const held = planGate(initialGateState(), p1, true);
    assert.equal(held.pending, p1);

    const released = planGate(held, held.pending ?? EMPTY_PLAN, false);
    assert.equal(released.applied, p1);
    assert.equal(released.pending, null);
  });

  it('规则 4：新计划与**已应用**的一致 → 把挂起的丢掉', () => {
    // 漏了的症状：挂起的那份永远在等，鼠标松开后先应用一份**过期**的，
    // 再被下一帧纠正 —— 用户看到一次闪烁。
    const state = planGate({ applied: p1, pending: p2 }, p1, false);
    assert.equal(state.applied, p1);
    assert.equal(state.pending, null, '挂起的那份过期了，必须丢掉');
  });

  it('按着鼠标时连算三次 → 只留**最后一份**（不是队列）', () => {
    let state = initialGateState();
    state = planGate(state, p1, true);
    state = planGate(state, p2, true);
    state = planGate(state, p3, true);
    assert.equal(state.pending, p3, '队列会让松手时回放一串过期的中间态');
    assert.equal(state.applied, EMPTY_PLAN, '按着鼠标期间一次都没应用');
  });

  it('没有变化也没有挂起 → **原样返回**（不造新对象，下游才不会白重建一次）', () => {
    const state = { applied: p1, pending: null };
    assert.equal(planGate(state, p1, false), state);
    assert.equal(planGate(state, p1, true), state);
  });

  it('按着鼠标但计划没变 → 不会凭空造出一个 pending', () => {
    const state = { applied: p1, pending: null };
    assert.equal(planGate(state, p1, true).pending, null);
  });

  it('真计划走一遍：拖动时装饰不换、松手换成最后一次', () => {
    const source = '# h\n\n**bold**\n';
    const { root } = parseMarkdown(source);
    const at = (position: number): DecorationPlan =>
      planDecorations({
        source,
        root,
        visibleRanges: allOf(source),
        selection: { from: position, to: position },
      });

    const first = at(0); // 光标在 `#` 上
    const second = at(5); // 光标在 `b` 上
    assert.notEqual(planDistance(first, second), 0, '两个位置要真的算出不同的计划');

    let state = planGate(initialGateState(), first, false);
    assert.equal(state.applied, first);

    state = planGate(state, second, true); // 按着鼠标，光标动了
    assert.equal(state.applied, first, '按着鼠标时不该应用新装饰');
    assert.equal(state.pending, second);

    state = planGate(state, second, false); // 松手
    assert.equal(state.applied, second);
    assert.equal(state.pending, null);
  });
});

describe('widgetKey：`WidgetType.eq()` 的比较对象', () => {
  it('`showsSource` 这一维**必须**在键里', () => {
    // 漏了它：光标进出时 eq() 返回 true，CM 认为"可以复用"，于是**界面不更新** ——
    // 用户看到光标进了那一段、里面还是渲染好的样子，光标进不去。**不报错**。
    assert.notEqual(
      widgetKey({ kind: 'strong', text: 'x', showsSource: false }),
      widgetKey({ kind: 'strong', text: 'x', showsSource: true }),
    );
  });

  it('`text` 不同 → 键不同（等长替换时只有它能区分）', () => {
    assert.notEqual(
      widgetKey({ kind: 'strong', text: 'ab', showsSource: false }),
      widgetKey({ kind: 'strong', text: 'ba', showsSource: false }),
    );
  });

  it('`kind` 不同 → 键不同', () => {
    assert.notEqual(
      widgetKey({ kind: 'strong', text: 'x', showsSource: false }),
      widgetKey({ kind: 'emphasis', text: 'x', showsSource: false }),
    );
  });

  it('三元组两两不同 → 键两两不同（采样全组合，查碰撞）', () => {
    const kinds: readonly DecorationKind[] = ['strong', 'emphasis', 'hide-mark'];
    const texts = ['', 'a', 'ab', 'b\u0000c'];
    const keys = new Set<string>();
    let count = 0;
    for (const kind of kinds) {
      for (const text of texts) {
        for (const showsSource of [true, false]) {
          keys.add(widgetKey({ kind, text, showsSource }));
          count += 1;
        }
      }
    }
    assert.equal(keys.size, count, '有碰撞 —— 碰撞会让某个 widget 永远不更新');
  });

  it('`text` 里带分隔符也不会与别的组合撞（长度前缀自定界）', () => {
    assert.notEqual(
      widgetKey({ kind: 'strong', text: 'b', showsSource: false }),
      widgetKey({ kind: 'strong', text: 'b\u00001', showsSource: false }),
    );
  });

  it('格式写死：`kind` / 标志位 / **text 长度** / text', () => {
    // 长度前缀是"自定界"的依据：这个键将来可能被拼进更大的键里。
    assert.equal(
      widgetKey({ kind: 'strong', text: 'abc', showsSource: true }),
      'strong\u00001\u00003\u0000abc',
    );
    assert.equal(
      widgetKey({ kind: 'link', text: '', showsSource: false }),
      'link\u00000\u00000\u0000',
    );
  });
});
