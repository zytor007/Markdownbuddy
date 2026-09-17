/**
 * `invariants.ts` 的用例。**两类判据、两种验法**：
 *
 * * `checkPlan` —— 用**手写的坏计划**逐个触发六种违规。手写是关键：拿计划器
 *   自己的输出喂它等于自问自答（"归一化写错了"这件事会被一起带偏）。
 * * `lineRoleProfile` / `sameLineRoles` —— 这是"编辑态 CLS = 0"在纯数据侧
 *   能给出的**最强**判据，所以它必须配一条**会变红**的用例（拿掉一条块级装饰，
 *   角色当场变），否则"装饰根本没生效"也能让它全绿。
 *
 * ⚠️ 它**不**证明高度真的没变（字重、字号的量度在真 DOM 里）。这条判据只能与
 * 真机 CLS 一起看 —— 真机那条进 `docs/04` §2.3。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  checkPlan,
  lineRanges,
  lineRoleProfile,
  sameLineRoles,
  type PlanViolation,
} from './invariants.ts';
import { type DecorationKind } from './kinds.ts';
import { planDecorations, type DecorationSpec } from './plan.ts';
import { type SourceRange } from './syntax.ts';
import { parseFixture, parseMarkdown } from './test-syntax.ts';

function allOf(source: string): SourceRange[] {
  return [{ from: 0, to: source.length }];
}

function spec(from: number, to: number, kind: DecorationKind): DecorationSpec {
  return { from, to, kind };
}

/** 只取违规的**种类**，让断言读起来是"报了哪几种"。 */
function kindsOfViolations(violations: readonly PlanViolation[]): string[] {
  return violations.map((violation) => violation.kind);
}

function show(specs: readonly DecorationSpec[]): string {
  return specs.map((item) => `${item.kind}[${item.from},${item.to})`).join(' ');
}

describe('checkPlan：真计划必须 0 违规', () => {
  it('整篇夹具：计划器出来的计划一条违规都没有（这条把四步串起来验）', () => {
    const { source, root } = parseFixture();
    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.ok(
      plan.decorations.length > 50,
      `计划太短的话这条用例没验到什么：${plan.decorations.length}`,
    );
    assert.deepEqual(checkPlan(source, plan.decorations), []);
  });

  it('光标走遍**每一个**偏移，计划都合法（块级永不跳过 + 块级归一化）', () => {
    // 这条是"光标进到任何地方都不会把某一行搞坏"的机器判据。它同时覆盖了
    // 规则 3（光标所在块里的行内标记露出来）会不会意外漏掉某一条块级装饰。
    const { source, root } = parseFixture();
    for (let position = 0; position <= source.length; position += 1) {
      const plan = planDecorations({
        source,
        root,
        visibleRanges: allOf(source),
        selection: { from: position, to: position },
      });
      const violations = checkPlan(source, plan.decorations);
      assert.deepEqual(
        violations,
        [],
        `光标在 ${position} 时计划违规：${JSON.stringify(kindsOfViolations(violations))}`,
      );
    }
  });

  it('选一段范围（不是零宽光标）也合法', () => {
    const { source, root } = parseFixture();
    for (let from = 0; from <= source.length; from += 7) {
      for (let to = from; to <= source.length; to += 11) {
        const plan = planDecorations({
          source,
          root,
          visibleRanges: allOf(source),
          selection: { from, to },
        });
        assert.deepEqual(
          checkPlan(source, plan.decorations),
          [],
          `选区 [${from},${to}) 时计划违规`,
        );
      }
    }
  });
});

describe('checkPlan：六种违规逐个用手写的坏计划触发', () => {
  // 行边界：0..3 / 4..7 / 8..11 / 12..12
  const source = 'aaa\nbbb\nccc\n';

  it('out-of-range：越出源码（`DecorationSet` 应用时会抛，或更糟，静默夹取）', () => {
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(0, source.length + 1, 'heading')])),
      ['out-of-range'],
    );
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(-1, 3, 'strong')])),
      ['out-of-range'],
    );
  });

  it('empty-range：空区间（什么都不替换，白占一次 diff）', () => {
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(5, 5, 'strong')])),
      ['empty-range'],
    );
    // 反向：只差一格就是合法的。
    assert.deepEqual(checkPlan(source, [spec(5, 6, 'strong')]), []);
  });

  it('inline-crosses-line：行内装饰跨了换行（**会把换行也替掉 ⇒ 行数变了**）', () => {
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(2, 6, 'strong')])),
      ['inline-crosses-line'],
    );
    // 反向：正好到行尾不算跨行。
    assert.deepEqual(checkPlan(source, [spec(0, 3, 'strong')]), []);
  });

  it('block-not-line-aligned：块级没覆盖整行（从行中间替掉，那半行被吃掉一截）', () => {
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(1, 3, 'heading')])),
      ['block-not-line-aligned'],
    );
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(0, 2, 'heading')])),
      ['block-not-line-aligned'],
    );
    // 反向：行首到行尾、跨多行、一直到文件尾 —— 都合法。
    assert.deepEqual(checkPlan(source, [spec(0, 3, 'heading')]), []);
    assert.deepEqual(checkPlan(source, [spec(0, 11, 'heading')]), []);
    assert.deepEqual(checkPlan(source, [spec(8, 11, 'list')]), []);
    // **两类块级都要守**：整块替换类（`block-replace`）同样必须覆盖整行，
    // 否则那半行既不在替换范围里也不属于下一个块，视觉上"被吃掉一截"。
    assert.deepEqual(
      kindsOfViolations(checkPlan(source, [spec(1, 3, 'code-fence')])),
      ['block-not-line-aligned'],
    );
    assert.deepEqual(checkPlan(source, [spec(0, 3, 'code-fence')]), []);
    assert.deepEqual(checkPlan(source, [spec(4, 7, 'graph-fence')]), []);
  });

  it('overlapping-same-kind：同 kind 重叠（渲染层画两遍）', () => {
    assert.deepEqual(
      kindsOfViolations(
        checkPlan(source, [spec(0, 3, 'strong'), spec(1, 3, 'strong')]),
      ),
      ['overlapping-same-kind'],
    );
    // 反向：**不同** kind 重叠是合法的（嵌套强调），相接也是合法的。
    assert.deepEqual(checkPlan(source, [spec(0, 3, 'strong'), spec(1, 3, 'emphasis')]), []);
    assert.deepEqual(checkPlan(source, [spec(0, 2, 'strong'), spec(2, 3, 'strong')]), []);
  });

  it('unsorted：没排序（下游按"相邻即合并"做的优化都会漏）', () => {
    assert.deepEqual(
      kindsOfViolations(
        checkPlan(source, [spec(4, 7, 'strong'), spec(0, 3, 'strong')]),
      ),
      ['unsorted'],
    );
    // 反向：排好序就没事。
    assert.deepEqual(checkPlan(source, [spec(0, 3, 'strong'), spec(4, 7, 'strong')]), []);
  });

  it('一次报**全部**违规，不是只报第一个', () => {
    // 只报第一个会让人"修一处、跑一次"，而这类错误的成因往往是一处的。
    const violations = checkPlan(source, [
      spec(0, source.length + 5, 'heading'),
      spec(5, 5, 'strong'),
    ]);
    assert.equal(violations.length, 2);
  });

  it('空计划 → 没有违规（也是初值）', () => {
    assert.deepEqual(checkPlan(source, []), []);
    assert.deepEqual(checkPlan('', []), []);
  });
});

describe('lineRanges：按 `\\n` 切行', () => {
  it('行区间**不含**换行', () => {
    assert.deepEqual(lineRanges('a\nb'), [
      { from: 0, to: 1 },
      { from: 2, to: 3 },
    ]);
  });

  it('以换行结尾 → **多出一个空行**（与 CM 的 `doc.lines` 一致）', () => {
    // 少算一行的话，"剖面逐项相等"这条断言会在文档末尾那一行上与 CM 分叉。
    assert.deepEqual(lineRanges('a\nb\n'), [
      { from: 0, to: 1 },
      { from: 2, to: 3 },
      { from: 4, to: 4 },
    ]);
  });

  it('空源码 → 一行（不是零行）', () => {
    assert.deepEqual(lineRanges(''), [{ from: 0, to: 0 }]);
  });

  it('只有一个换行 → 两行', () => {
    assert.deepEqual(lineRanges('\n'), [
      { from: 0, to: 0 },
      { from: 1, to: 1 },
    ]);
  });

  it('行数 = 换行数 + 1（与 `split` 口径一致）', () => {
    const source = 'a\nb\nc\n';
    assert.equal(lineRanges(source).length, 4);
    assert.equal(source.split('\n').length, 4);
  });
});

describe('lineRoleProfile：每行的版式角色', () => {
  it('标题行是 heading、空行是 blank、普通段落是 text', () => {
    const source = '# h\n\npara\n';
    const { root } = parseMarkdown(source);
    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.deepEqual(lineRoleProfile(source, plan.decorations), [
      'heading',
      'blank',
      'text',
      'blank',
    ]);
  });

  it('行内装饰**不**影响行角色（只认块级 —— 行内不该影响行高）', () => {
    const source = '**bold**\n';
    const { root } = parseMarkdown(source);
    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.ok(plan.decorations.length >= 3, show(plan.decorations));
    assert.deepEqual(lineRoleProfile(source, plan.decorations), ['text', 'blank']);
  });

  it('块级装饰要**覆盖整行**才算盖住这一行（`> - item` 的角色来自 blockquote）', () => {
    const source = '> - item\n';
    const { root } = parseMarkdown(source);
    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    // 这一行上确实有两条块级装饰（引用与列表）……
    assert.ok(
      plan.decorations.some((item) => item.kind === 'blockquote'),
      show(plan.decorations),
    );
    assert.ok(plan.decorations.some((item) => item.kind === 'list'), show(plan.decorations));
    // ……但 `list[2,8)` 的 from 在行中（`> ` 之后），**不**覆盖整行，
    // 所以角色取的是 blockquote。这条口径与 `invariants.ts` 里那个 `from > line.from` 判据一致。
    assert.deepEqual(lineRoleProfile(source, plan.decorations), ['blockquote', 'blank']);
  });

  it('一行被**多条**块级装饰同时盖住 → 取最内层（区间最小）', () => {
    // ⚠️ 这条用**手写**的装饰：真 Markdown 里两条不同 kind 的块级装饰同时
    // "覆盖整行"极难造出来（内层块的标记总在行首占位，或与同 kind 的外层合并）。
    // 但"取哪条"这件事必须**确定性** —— 只要它只依赖 `(源码, 计划)`，
    // "与光标位置无关"才成立，所以这条分支仍然要有判据。
    const source = 'para\npara2\n'; // 行：[0,4) / [5,10) / [11,11)
    const roles = lineRoleProfile(source, [
      spec(0, 10, 'blockquote'), // 外层：盖住前两行
      spec(0, 4, 'heading'), // 内层：只盖第一行
    ]);
    assert.equal(roles[0], 'heading', '第一行取区间更小的那条');
    assert.equal(roles[1], 'blockquote', '第二行只有外层盖住');
    assert.equal(roles[2], 'blank');
  });

  it('两条块级装饰**同长** → 按 kind 字典序（确定性，不依赖入参顺序）', () => {
    const source = 'para\n';
    const left = lineRoleProfile(source, [
      spec(0, 4, 'blockquote'),
      spec(0, 4, 'heading'),
    ]);
    const right = lineRoleProfile(source, [
      spec(0, 4, 'heading'),
      spec(0, 4, 'blockquote'),
    ]);
    assert.deepEqual(left, right, '换了入参顺序结果就变 —— 那"与光标位置无关"就不成立了');
    assert.equal(left[0], 'blockquote', "'blockquote' < 'heading'");
  });

  it('空源码 → 一行 blank', () => {
    assert.deepEqual(lineRoleProfile('', []), ['blank']);
  });
});

describe('sameLineRoles：编辑态 CLS = 0 在纯数据侧的判据', () => {
  const source = '# h\n\n**b**\n\n> q\n\npara\n';

  it('光标从 0 走到末尾：每一行的版式角色都不变', () => {
    const { root } = parseMarkdown(source);
    const base = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    for (let position = 0; position <= source.length; position += 1) {
      const moved = planDecorations({
        source,
        root,
        visibleRanges: allOf(source),
        selection: { from: position, to: position },
      });
      assert.ok(
        sameLineRoles(source, base.decorations, moved.decorations),
        `光标在 ${position} 时行角色变了：${JSON.stringify(lineRoleProfile(source, moved.decorations))}`,
      );
    }
  });

  it('这条判据**不是空操作**：拿掉一条块级装饰，角色当场变', () => {
    // 没有这条，"装饰根本没生效"也能让上面那条全绿。
    const { root } = parseMarkdown(source);
    const base = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const withoutHeading = base.decorations.filter((item) => item.kind !== 'heading');
    assert.ok(withoutHeading.length < base.decorations.length, '夹具里要真的有 heading');
    assert.equal(sameLineRoles(source, base.decorations, withoutHeading), false);
  });

  it('只改**行内**装饰 → 角色不变（行内不该影响行高）', () => {
    const inline = '**b**\n';
    const { root } = parseMarkdown(inline);
    const withInline = planDecorations({
      source: inline,
      root,
      visibleRanges: allOf(inline),
      selection: null,
    }).decorations;
    const withoutInline = withInline.filter(
      (item) => item.kind !== 'strong' && item.kind !== 'hide-mark',
    );
    assert.ok(withInline.length > withoutInline.length, '夹具里要真的有行内装饰');
    assert.equal(sameLineRoles(inline, withInline, withoutInline), true);
  });

  it('`block-replace` **不**算进行角色 —— 否则"光标移动 ⇒ 剖面必变"会恒真', () => {
    // 光标进出代码围栏时，那一块的高度**本来就会变**（渲染好的代码块与源码不等高）。
    // 那是**用户自己点进去**造成的，不是意外位移。把 `block-replace` 算进剖面，
    // 只会让这条判据变成恒真 —— 那样它就守不住任何东西了。
    const source = '```js\nconst a = 1;\n```\n\npara\n';
    const { root } = parseMarkdown(source);
    const outside = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: source.length - 2, to: source.length - 2 },
    });
    const inside = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 8, to: 8 },
    });

    // 两份计划确实不同（不是空操作）：光标在里面时那条 code-fence 被跳过了。
    assert.equal(
      outside.decorations.filter((item) => item.kind === 'code-fence').length,
      1,
    );
    assert.equal(
      inside.decorations.filter((item) => item.kind === 'code-fence').length,
      0,
    );

    // 但版式类的角色逐项相同。
    assert.equal(sameLineRoles(source, outside.decorations, inside.decorations), true);

    // 而且围栏那几行的角色是 `text`（不是 `code-fence`）—— 这是"排除在外"的直接证据。
    const roles = lineRoleProfile(source, outside.decorations);
    assert.equal(roles[0], 'text');
    assert.equal(roles.includes('code-fence'), false);
  });
});
