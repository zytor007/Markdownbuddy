/**
 * `plan.ts` 的用例。**四步各自钉住 + 一条把"③ 必须在 ④ 之前"钉死的用例**。
 *
 * ## 为什么断言尽量用"真语法树里的节点区间"而不是手算偏移
 *
 * 手算偏移的用例在"数值算错"与"实现错"之间**分不出来** —— `lines.test.ts`
 * 初版就是这么红的（4 条，全是我的期望值错）。所以这里的口径是：
 *
 * * 需要"某个节点被装饰了吗"时，先 `requireNode` 拿到它的真实区间，再断言
 *   `plan.decorations` 里有这么一条；
 * * 需要"某个区间**不是**语法树给的那个"时（归一化那几条），**同时断言两边**，
 *   这样"上游改了行为"会让用例红，而不是让它静默变成空操作。
 *
 * ## 为什么"③ 在 ④ 之前"要专门一条用例
 *
 * 它是四步里**唯一**一个"顺序写反了也不报错、只是偶尔少一条装饰"的地方。
 * 反过来的症状是：光标压住第一个链接，第二个链接的渲染也一起消失 ——
 * 用户看到的是"点了一下，旁边那段突然变成源码"，而且**只在两个链接紧挨着时**出现。
 * 这种 bug 靠真机很难复现，所以必须在这里钉住。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type DecorationKind } from './kinds.ts';
import { lineEndAt, lineStartAt } from './lines.ts';
import {
  EMPTY_PLAN,
  compareSpecs,
  mergeDecorations,
  planDecorations,
  type DecorationPlan,
  type DecorationSpec,
  type PlanInput,
} from './plan.ts';
import { type SourceRange, type SyntaxNode } from './syntax.ts';
import {
  NODE_NAME_FIXTURE,
  findAllNodes,
  findNode,
  parseFixture,
  parseMarkdown,
} from './test-syntax.ts';

/** 全量视口。等价于"不做视口优化"，用于与剪枝用例做对照。 */
function allOf(source: string): SourceRange[] {
  return [{ from: 0, to: source.length }];
}

/**
 * 取节点，取不到就当场红。
 *
 * 用 `assert.ok` 而不是 `assert.notEqual` 是为了让 TS 收窄类型 ——
 * 于是下面不用写 `node!`，也就不会有"忘了写 `!` 就崩在运行时"的可能。
 */
function requireNode(root: SyntaxNode, name: string): SyntaxNode {
  const node = findNode(root, name);
  assert.ok(node !== null, `夹具里没有 ${name} 节点 —— 这条用例就退化了`);
  return node;
}

interface PlanOptions {
  readonly selection?: SourceRange | null;
  readonly visibleRanges?: readonly SourceRange[];
  readonly classifyFence?: (info: string) => DecorationKind;
}

/** 真解析一份源码再算计划。**所有用例都走这里**，没有手搭的假树。 */
function planFor(source: string, options: PlanOptions = {}): DecorationPlan {
  const { root } = parseMarkdown(source);
  const input: PlanInput = {
    source,
    root,
    visibleRanges: options.visibleRanges ?? allOf(source),
    selection: options.selection ?? null,
  };
  if (options.classifyFence === undefined) {
    return planDecorations(input);
  }
  return planDecorations({ ...input, classifyFence: options.classifyFence });
}

/** 计划的可读形式，只用在断言消息里。 */
function show(specs: readonly DecorationSpec[]): string {
  return specs.map((spec) => `${spec.kind}[${spec.from},${spec.to})`).join(' ');
}

/** 计划里有没有**恰好**这一条。 */
function has(
  specs: readonly DecorationSpec[],
  kind: DecorationKind,
  from: number,
  to: number,
): boolean {
  return specs.some(
    (spec) => spec.kind === kind && spec.from === from && spec.to === to,
  );
}

/** 按种类取。用于"有几条"。 */
function kindsOf(
  specs: readonly DecorationSpec[],
  kind: DecorationKind,
): DecorationSpec[] {
  return specs.filter((spec) => spec.kind === kind);
}

describe('EMPTY_PLAN 与"什么都没有"的语义', () => {
  it('两个字段都是空数组', () => {
    assert.deepEqual(EMPTY_PLAN, { decorations: [], skipped: [] });
  });

  it('`visibleRanges: []` 是"什么都不在视口里" → 空计划（**不是**"全都可见"）', () => {
    // 写反的症状：大文档一打开就把全文都装饰了一遍，视口优化整个失效，且不报错。
    const { source, root } = parseMarkdown('# h\n\npara\n');
    const pruned = planDecorations({
      source,
      root,
      visibleRanges: [],
      selection: null,
    });
    assert.deepEqual(pruned, EMPTY_PLAN);

    // 对照：全量视口必须有装饰 —— 否则上面那条是空操作。
    const full = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.ok(full.decorations.length > 0, show(full.decorations));
  });

  it('每条装饰只有 from / to / kind 三个字段（§4.3 约束①"永不修改文档"的形状判据）', () => {
    // 这条守的是"将来有人往 DecorationSpec 里加一个 text 字段"：
    // 一旦能带文本，"装饰"就具备了改写文档的能力，而它本不该有。
    const plan = planFor('# h\n\n**bold**\n');
    assert.ok(plan.decorations.length > 0, show(plan.decorations));
    for (const spec of plan.decorations) {
      assert.deepEqual(Object.keys(spec).sort(), ['from', 'kind', 'to']);
    }
  });

  it('计划器**无状态**：同一份输入两次调用 → 逐项相同、但不是同一个对象', () => {
    const { source, root } = parseMarkdown(NODE_NAME_FIXTURE);
    const input: PlanInput = {
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    };
    const first = planDecorations(input);
    const second = planDecorations(input);
    assert.notStrictEqual(first, second, '返回新对象，调用方才能随便持有');
    assert.deepEqual(first, second);
  });
});

describe('① 收集候选：只走视口内的子树', () => {
  const source = '# heading\n\npara\n';

  it('视口切在标题行**中间** → 标题装饰在、HeaderMark 不在', () => {
    // 剪枝是"可靠"的：子节点区间一定被父节点包含，所以父节点不可见时子节点一定不可见。
    const { root } = parseMarkdown(source);
    const heading = requireNode(root, 'ATXHeading1');
    const mark = requireNode(root, 'HeaderMark');
    assert.ok(mark.to < 5, '夹具要保证 HeaderMark 真的落在视口外');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: [{ from: 5, to: 6 }],
      selection: null,
    });
    assert.deepEqual(plan.decorations.map((spec) => spec.kind), ['heading']);
    assert.ok(has(plan.decorations, 'heading', heading.from, heading.to));
  });

  it('视口只覆盖最后一段 → 一条装饰都没有（Paragraph 不在表里）', () => {
    const { root } = parseMarkdown(source);
    const plan = planDecorations({
      source,
      root,
      visibleRanges: [{ from: 11, to: 15 }],
      selection: null,
    });
    assert.deepEqual(plan.decorations, []);
  });

  it('跨视口的大节点仍然装饰（`isVisible` 判的是**相交**，不是**被包含**）', () => {
    // 写反的症状：视口顶部那半行不装饰，滚动时顶部的行"半截渲染过、半截是源码"。
    const source = '```\na\nb\nc\nd\ne\n```\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');
    assert.ok(fence.from < 6 && fence.to > 7, '视口要真的落在节点内部');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: [{ from: 6, to: 7 }],
      selection: null,
    });
    assert.ok(has(plan.decorations, 'code-fence', fence.from, fence.to), show(plan.decorations));
  });

  it('整篇夹具：视口只覆盖末尾 → 装饰条数**变少**，且没有一条落在视口外', () => {
    const { source, root } = parseFixture();
    const tail: SourceRange = { from: source.length - 40, to: source.length };
    const full = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const pruned = planDecorations({
      source,
      root,
      visibleRanges: [tail],
      selection: null,
    });

    assert.ok(pruned.decorations.length > 0, '末尾那一段本身是有装饰的');
    assert.ok(
      pruned.decorations.length < full.decorations.length,
      `剪枝没生效：全量 ${full.decorations.length} 条，末尾视口 ${pruned.decorations.length} 条`,
    );
    for (const spec of pruned.decorations) {
      assert.ok(
        spec.from < tail.to && spec.to > tail.from,
        `视口外出现了装饰：${spec.kind}[${spec.from},${spec.to})`,
      );
    }
  });
});

describe('② 归一化：块级撑到整行，行内**不**归一化', () => {
  it('缩进代码块：装饰从**行首**开始（语法树给的 from 在缩进之后）', () => {
    const source = 'para\n\n    indented\n';
    const { root } = parseMarkdown(source);
    const block = requireNode(root, 'CodeBlock');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const fence = kindsOf(plan.decorations, 'code-fence')[0];
    assert.ok(fence !== undefined, show(plan.decorations));
    assert.equal(fence.to, block.to);
    assert.equal(fence.from, lineStartAt(source, block.from));
    assert.notEqual(
      block.from,
      lineStartAt(source, block.from),
      '上游一旦把 CodeBlock 的 from 改到行首，这条用例就失去意义 —— 那时要重新想归一化还有没有必要',
    );
  });

  it('已经对齐的块级区间：归一化是**幂等**的（六种构造逐个验）', () => {
    const source =
      '# h\n\n> q\n\n- a\n\n| a |\n| --- |\n| 1 |\n\n***\n\n<div>x</div>\n';
    const { root } = parseMarkdown(source);
    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });

    const expected: readonly (readonly [string, DecorationKind])[] = [
      ['ATXHeading1', 'heading'],
      ['Blockquote', 'blockquote'],
      ['BulletList', 'list'],
      ['Table', 'table'],
      ['HorizontalRule', 'thematic-break'],
      ['HTMLBlock', 'html-block'],
    ];
    for (const [name, kind] of expected) {
      const node = requireNode(root, name);
      assert.ok(
        has(plan.decorations, kind, node.from, node.to),
        `${name} → ${kind} 丢了：${show(plan.decorations)}`,
      );
    }
  });

  it('行内装饰**不**归一化：`**bold**` 的区间就是它自己，不是整行', () => {
    // 对行内归一化会把整行都替换掉 —— 那是灾难。
    const source = 'x **bold** y\n';
    const { root } = parseMarkdown(source);
    const strong = requireNode(root, 'StrongEmphasis');
    assert.notEqual(strong.from, lineStartAt(source, strong.from), '夹具要在行中');
    assert.notEqual(strong.to, lineEndAt(source, strong.to), '夹具不能在行尾');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const found = kindsOf(plan.decorations, 'strong');
    assert.equal(found.length, 1, show(plan.decorations));
    assert.deepEqual(found[0], {
      from: strong.from,
      to: strong.to,
      kind: 'strong',
    });
  });
});

describe('③ 光标过滤：行内与整块替换跳过、版式类永不跳过', () => {
  it('没有选区 → 什么都不跳过', () => {
    const plan = planFor('# heading\n\n**bold**\n', { selection: null });
    assert.equal(plan.skipped.length, 0, show(plan.skipped));
    assert.ok(plan.decorations.length > 0);
  });

  it('光标在 `**bold**` 里 → strong **与两个 EmphasisMark** 都进 skipped', () => {
    // 只跳过 strong 的话，用户看到的是"粗体渲染着、但光标进不去中间那两个字"。
    const source = '**bold**\n';
    const { root } = parseMarkdown(source);
    const strong = requireNode(root, 'StrongEmphasis');
    const marks = findAllNodes(root, 'EmphasisMark');
    assert.equal(marks.length, 2, '夹具里 EmphasisMark 不是两个');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 4, to: 4 },
    });

    assert.equal(plan.decorations.length, 0, show(plan.decorations));
    assert.ok(has(plan.skipped, 'strong', strong.from, strong.to));
    for (const mark of marks) {
      assert.ok(
        has(plan.skipped, 'hide-mark', mark.from, mark.to),
        `偏移 ${mark.from} 那个标记没被跳过 —— 光标进不去：${show(plan.skipped)}`,
      );
    }
  });

  it('光标正好停在装饰**末尾**（偏移 == to）也算压住（**闭区间**）', () => {
    // 半开区间的话这里标记会突然藏回去 —— 用户看到一次闪烁。
    const source = '**bold**\n';
    const { root } = parseMarkdown(source);
    const strong = requireNode(root, 'StrongEmphasis');

    const onEnd = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: strong.to, to: strong.to },
    });
    assert.ok(has(onEnd.skipped, 'strong', strong.from, strong.to), show(onEnd.skipped));

    // 对照：再往后一格（下一行行首）就不该跳过 —— 否则上面那条是恒真的。
    const nextLine = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: strong.to + 1, to: strong.to + 1 },
    });
    assert.equal(nextLine.skipped.length, 0, show(nextLine.skipped));
  });

  it('光标在**普通段落**里 → 同一行的行内装饰照旧（段落没有块级装饰，不会整行放开）', () => {
    const source = 'plain *em* text\n';
    const { root } = parseMarkdown(source);
    const emphasis = requireNode(root, 'Emphasis');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 2, to: 2 },
    });
    assert.ok(has(plan.decorations, 'emphasis', emphasis.from, emphasis.to), show(plan.decorations));
    assert.equal(plan.skipped.length, 0, show(plan.skipped));
  });

  it('光标在标题里 → heading **留在 decorations**，`#` 进 skipped', () => {
    // 块级一旦被跳过，光标点进去的瞬间整行塌回普通段落 = 版式跳动（CLS ≠ 0）。
    const source = '# heading\n';
    const { root } = parseMarkdown(source);
    const heading = requireNode(root, 'ATXHeading1');
    const mark = requireNode(root, 'HeaderMark');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 3, to: 3 },
    });
    assert.ok(has(plan.decorations, 'heading', heading.from, heading.to), show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'heading').length, 1);
    assert.ok(has(plan.skipped, 'hide-mark', mark.from, mark.to), show(plan.skipped));
  });

  it('光标在引用里 → blockquote 留着，`>` 进 skipped', () => {
    const source = '> quoted\n';
    const { root } = parseMarkdown(source);
    const quote = requireNode(root, 'Blockquote');
    const mark = requireNode(root, 'QuoteMark');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 4, to: 4 },
    });
    assert.ok(has(plan.decorations, 'blockquote', quote.from, quote.to), show(plan.decorations));
    assert.ok(has(plan.skipped, 'hide-mark', mark.from, mark.to), show(plan.skipped));
  });

  it('光标在任务项里 → list 留着，`-` 与 `[ ]` 都进 skipped', () => {
    const source = '- [ ] todo\n';
    const { root } = parseMarkdown(source);
    const list = requireNode(root, 'BulletList');
    const marker = requireNode(root, 'TaskMarker');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 7, to: 7 },
    });
    assert.ok(has(plan.decorations, 'list', list.from, list.to), show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'task').length, 0, show(plan.decorations));
    assert.ok(has(plan.skipped, 'task', marker.from, marker.to), show(plan.skipped));
  });

  it('光标在围栏**内容**里 → 整块替换**也**进 skipped（露源码才改得了）', () => {
    // 这是"整块替换类"与"版式类"行为**相反**的那一处：
    // 版式类永不跳过（跳了版式会跳），整块替换类必须跳过（不跳就改不了源码）。
    const source = '```js\nconst a = 1;\n```\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');
    const marks = findAllNodes(root, 'CodeMark');
    assert.equal(marks.length, 2, '夹具里 CodeMark 不是两个');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 8, to: 8 },
    });
    assert.equal(plan.decorations.length, 0, show(plan.decorations));
    assert.ok(has(plan.skipped, 'code-fence', fence.from, fence.to), show(plan.skipped));
    for (const mark of marks) {
      assert.ok(
        has(plan.skipped, 'hide-mark', mark.from, mark.to),
        `偏移 ${mark.from} 那个围栏标记没被跳过：${show(plan.skipped)}`,
      );
    }
  });

  it('光标在围栏**外** → 整块替换留在 decorations（这一对才说明上面那条不是恒真）', () => {
    const source = '```js\nconst a = 1;\n```\n\npara\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: source.length - 2, to: source.length - 2 },
    });
    assert.ok(has(plan.decorations, 'code-fence', fence.from, fence.to), show(plan.decorations));
    assert.equal(kindsOf(plan.skipped, 'code-fence').length, 0);
  });

  it('⚠️ 光标在**引用行**上时，引用里嵌的围栏**不**塌成源码（`block-replace` 不走规则 2 / 3）', () => {
    // 这是 `shouldSkip` 里那个 `block-replace` 早返回的**唯一**理由：
    // 光标停在引用正文上时，引用（`block-layout`）会被算成"光标所在的块"，
    // 而围栏**落在引用里面** ⇒ 若 `block-replace` 也走规则 2 / 3，
    // 整个围栏会莫名其妙塌回源码 —— 用户只是把光标放在引用的一行上。
    //
    // ⚠️ 反过来，规则 2 / 3 对 `inline` 是**必须**的（否则光标进不去 `**粗体**` 中间），
    // 所以那两条规则不能删，只能在 `block-replace` 上早返回。
    const source = '> 引用行\n> ```js\n> x\n> ```\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');
    const quote = requireNode(root, 'Blockquote');
    // 前提：围栏**确实**嵌在引用里面（否则这条用例什么也没验）。
    assert.ok(
      fence.from > quote.from && fence.to <= quote.to,
      `夹具变了：围栏 ${fence.from}-${fence.to} 不在引用 ${quote.from}-${quote.to} 里面`,
    );
    // ⚠️ 装饰的区间**已经归一化到行首**（`plan.ts` 第 ② 步），而语法树给的 `from`
    // 在 `> ` 之后 —— 拿 `fence.from` 去比会永远不命中。这一条自己踩过一次。
    const fenceRange = { from: lineStartAt(source, fence.from), to: fence.to };
    assert.notEqual(fenceRange.from, fence.from, '前提变了：这个围栏的 from 已经在行首');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: 2, to: 2 }, // 引用正文上，**不在**围栏里
    });
    assert.ok(has(plan.decorations, 'blockquote', quote.from, quote.to), show(plan.decorations));
    assert.ok(
      has(plan.decorations, 'code-fence', fenceRange.from, fenceRange.to),
      show(plan.decorations),
    );
    assert.equal(kindsOf(plan.skipped, 'code-fence').length, 0, show(plan.skipped));

    // 对照：光标真的进到围栏**内容**里时，它**必须**进 skipped（不然改不了）。
    const inside = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: fence.from + 4, to: fence.from + 4 },
    });
    assert.equal(kindsOf(inside.decorations, 'code-fence').length, 0, show(inside.decorations));
    assert.ok(
      has(inside.skipped, 'code-fence', fenceRange.from, fenceRange.to),
      show(inside.skipped),
    );
  });

  it('⚠️ 选区**跨出**块边界时不露标记：规则 3 判的是"完全落在块里"，与规则 1 的"相交"是两个口径', () => {
    // 两条规则各自的口径**刻意不同**，和 `syntax.ts` 里"半开 vs 闭"是同一类取舍：
    //
    // * 规则 1（`selectionHits`，**闭区间相交**）管的是"这条装饰自己压在光标底下吗" ——
    //   光标停在 `**粗体**` 的紧后面也该露标记（要接着打字），所以用相交。
    // * 规则 3（`rangeContains`，**完全包含**）管的是"光标点进这个块了吗" ——
    //   选区**跨出**块边界时，用户并没有"进到块里"，所以不露标记。
    //
    // 症状级后果：把 `# a` 的 `#` 一起选进去（选区从 `#` 里开始）会露标记，
    // 而选区从标题**末尾之后**开始、往后拖到下一段时**不**露 —— 后者是对的，
    // 那一选区根本没碰标题的内容。
    const source = '# a\n\n正文\n';
    const { root } = parseMarkdown(source);
    const heading = requireNode(root, 'ATXHeading1');
    const mark = requireNode(root, 'HeaderMark');
    assert.equal(heading.to, 3, '前提变了：`# a` 的标题区间不再是 [0,3)');

    const caret = (from: number, to: number) =>
      planDecorations({ source, root, visibleRanges: allOf(source), selection: { from, to } });

    // ① 光标在标题末尾（紧后面）—— 规则 3 的"包含"成立（零宽区间）⇒ 露标记。
    assert.ok(
      has(caret(3, 3).skipped, 'hide-mark', mark.from, mark.to),
      '零宽选区落在标题末尾时该露 `#`',
    );
    // ② 选区从 `#` 里开始 —— 规则 1 的"相交"成立 ⇒ 露标记。
    assert.ok(
      has(caret(1, 3).skipped, 'hide-mark', mark.from, mark.to),
      '选区压住 `#` 时该露',
    );
    // ③ 选区从标题**之后**开始、往后拖 —— 两个口径都不成立 ⇒ **不**露标记。
    const straddling = caret(heading.to, heading.to + 3);
    assert.ok(
      has(straddling.decorations, 'hide-mark', mark.from, mark.to),
      `选区跨出块边界时不该露标记：${show(straddling.decorations)}`,
    );
    // ④ 而版式类**永远**留在 decorations —— 上面三条都不该把它挪走。
    assert.ok(has(straddling.decorations, 'heading', heading.from, heading.to));
  });
});

describe('③ 必须在 ④ 之前：先合并的话，只压住一半也会整条跳过', () => {
  const source = '[a](b)[c](d)\n';

  it('没有选区时两个相接的 Link 确实被合并成一条（否则下一条是空操作）', () => {
    const { root } = parseMarkdown(source);
    const links = findAllNodes(root, 'Link');
    assert.equal(links.length, 2, '夹具要真的有两个链接');
    const first = links[0];
    const second = links[1];
    assert.ok(first !== undefined && second !== undefined);
    assert.equal(first.to, second.from, '两个 Link 必须**相接**，否则合并不发生');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const merged = kindsOf(plan.decorations, 'link');
    assert.equal(merged.length, 1, show(plan.decorations));
    assert.deepEqual(merged[0], { from: first.from, to: second.to, kind: 'link' });
  });

  it('光标压住第一个链接 → 第二个链接的 link **必须**留在 decorations 里', () => {
    // 合并先做的话，两个 Link 会被合成 [0,12)，然后被一起跳过 —— 用户看到
    // "点了一下，旁边那段突然变成源码"，而且只在两个链接紧挨着时出现。
    const { root } = parseMarkdown(source);
    const links = findAllNodes(root, 'Link');
    const first = links[0];
    const second = links[1];
    assert.ok(first !== undefined && second !== undefined);

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: { from: first.from + 1, to: first.from + 1 },
    });

    const kept = kindsOf(plan.decorations, 'link');
    assert.equal(kept.length, 1, `合并先做的话这里会是 0 条：${show(plan.decorations)}`);
    assert.deepEqual(kept[0], { from: second.from, to: second.to, kind: 'link' });
    assert.ok(has(plan.skipped, 'link', first.from, first.to), show(plan.skipped));
  });
});

describe('④ 合并规则', () => {
  it('同 kind **重叠** → 收成一条（列表：BulletList / ListItem 都映到 list）', () => {
    const source = '- a\n- b\n';
    const { root } = parseMarkdown(source);
    const list = requireNode(root, 'BulletList');
    const items = findAllNodes(root, 'ListItem');
    assert.equal(items.length, 2, '夹具要是只有一个列表项，这条用例就验不到重叠');

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    const merged = kindsOf(plan.decorations, 'list');
    assert.equal(merged.length, 1, show(plan.decorations));
    assert.deepEqual(merged[0], { from: list.from, to: list.to, kind: 'list' });
  });

  it('不同 kind **重叠** → 不合并（`**a *b* c**` 的 strong 与 emphasis 都在）', () => {
    // 合成一条就把"里面还有一层强调"这件事丢了。
    const source = '**a *b* c**\n';
    const { root } = parseMarkdown(source);
    const strong = requireNode(root, 'StrongEmphasis');
    const emphasis = requireNode(root, 'Emphasis');
    assert.ok(
      emphasis.from > strong.from && emphasis.to < strong.to,
      '夹具必须是嵌套的，否则这条用例验不到"重叠"',
    );

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.ok(has(plan.decorations, 'strong', strong.from, strong.to), show(plan.decorations));
    assert.ok(has(plan.decorations, 'emphasis', emphasis.from, emphasis.to), show(plan.decorations));
  });

  it('同 kind 有**间隙** → 不合并（`**a** **b**` 是两条）', () => {
    const source = '**a** **b**\n';
    const { root } = parseMarkdown(source);
    assert.equal(findAllNodes(root, 'StrongEmphasis').length, 2);

    const plan = planDecorations({
      source,
      root,
      visibleRanges: allOf(source),
      selection: null,
    });
    assert.equal(kindsOf(plan.decorations, 'strong').length, 2, show(plan.decorations));
  });
});

describe('mergeDecorations：按 kind 分组扫，不是"排序后一次扫描"', () => {
  const spec = (from: number, to: number, kind: DecorationKind): DecorationSpec => ({
    from,
    to,
    kind,
  });

  it('具名反例：`X[0,10)` / `Y[2,3)` / `X[5,20)` → 两条 X 必须合并', () => {
    // 一次扫描时 X 被 Y 隔开，于是两条 X 都不合并 —— 结果里留着两条重叠的同 kind
    // 装饰，而"同 kind 不重叠"是下游会检查的不变量。
    const merged = mergeDecorations([
      spec(0, 10, 'strong'),
      spec(2, 3, 'emphasis'),
      spec(5, 20, 'strong'),
    ]);
    assert.deepEqual(merged, [spec(0, 20, 'strong'), spec(2, 3, 'emphasis')]);
  });

  it('**相接**也合并（中间没有空隙，留两条会多画一个接缝）', () => {
    assert.deepEqual(mergeDecorations([spec(0, 5, 'link'), spec(5, 10, 'link')]), [
      spec(0, 10, 'link'),
    ]);
  });

  it('只差一格就**不**合并', () => {
    assert.deepEqual(
      mergeDecorations([spec(0, 5, 'link'), spec(6, 10, 'link')]),
      [spec(0, 5, 'link'), spec(6, 10, 'link')],
    );
  });

  it('包含关系收成外层', () => {
    assert.deepEqual(mergeDecorations([spec(0, 10, 'list'), spec(2, 4, 'list')]), [
      spec(0, 10, 'list'),
    ]);
  });

  it('空输入 → 空输出', () => {
    assert.deepEqual(mergeDecorations([]), []);
  });

  it('不修改入参（纯函数：排序是在自己造的数组上做的）', () => {
    const input = [spec(5, 10, 'link'), spec(0, 5, 'link')];
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    mergeDecorations(input);
    assert.deepEqual(input, snapshot, 'mergeDecorations 把调用方的数组排了序');
  });

  it('结果按 `compareSpecs` 排序', () => {
    const merged = mergeDecorations([
      spec(9, 10, 'link'),
      spec(0, 1, 'strong'),
      spec(0, 5, 'link'),
    ]);
    for (let index = 1; index < merged.length; index += 1) {
      const previous = merged[index - 1];
      const current = merged[index];
      assert.ok(previous !== undefined && current !== undefined);
      assert.ok(
        compareSpecs(previous, current) <= 0,
        `第 ${index} 条没排好：${show(merged)}`,
      );
    }
  });
});

describe('compareSpecs：排序口径写死', () => {
  const spec = (from: number, to: number, kind: DecorationKind): DecorationSpec => ({
    from,
    to,
    kind,
  });

  it('先比 from（**数值**序，不是默认的字符串序）', () => {
    assert.ok(compareSpecs(spec(2, 3, 'strong'), spec(10, 11, 'strong')) < 0);
    // 默认的 `sort()` 会把 10 排在 2 前面 —— 这条就是防那个。
    assert.deepEqual([spec(10, 11, 'strong'), spec(2, 3, 'strong')].sort(compareSpecs), [
      spec(2, 3, 'strong'),
      spec(10, 11, 'strong'),
    ]);
  });

  it('from 相同 → 比 to', () => {
    assert.ok(compareSpecs(spec(0, 3, 'strong'), spec(0, 8, 'strong')) < 0);
  });

  it('from / to 都相同 → 比 kind（字典序）', () => {
    assert.ok(compareSpecs(spec(0, 1, 'blockquote'), spec(0, 1, 'heading')) < 0);
    assert.ok(compareSpecs(spec(0, 1, 'strong'), spec(0, 1, 'emphasis')) > 0);
  });

  it('三项全同 → 0', () => {
    assert.equal(compareSpecs(spec(0, 1, 'strong'), spec(0, 1, 'strong')), 0);
  });
});

describe('classifyFence：应用层注入，不注入就诚实降级', () => {
  const source = '```mermaid\ngraph TD;\n```\n';

  it('不注入 → ` ```mermaid ` 是 code-fence（源码可读的降级，不是缺口）', () => {
    // 猜成图、渲染失败、再降级回源码，比直接显示成一段代码要多一次闪烁。
    const plan = planFor(source);
    assert.equal(kindsOf(plan.decorations, 'code-fence').length, 1, show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'graph-fence').length, 0);
  });

  it('注入 → 同一个围栏变成 graph-fence', () => {
    const plan = planFor(source, {
      classifyFence: (info) => (info === 'mermaid' ? 'graph-fence' : 'code-fence'),
    });
    assert.equal(kindsOf(plan.decorations, 'graph-fence').length, 1, show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'code-fence').length, 0);
  });

  it('注入函数拿到的是**信息串**（`mermaid`），不是整行也不是节点名', () => {
    const seen: string[] = [];
    planFor(source, {
      classifyFence: (info) => {
        seen.push(info);
        return 'code-fence';
      },
    });
    assert.deepEqual(seen, ['mermaid']);
  });

  it('缩进代码块**没有**信息串 → 注入函数不被调用，仍是 code-fence', () => {
    const seen: string[] = [];
    const plan = planFor('    indented\n', {
      classifyFence: (info) => {
        seen.push(info);
        return 'graph-fence';
      },
    });
    assert.deepEqual(seen, [], '缩进代码块没有 CodeInfo 子节点，不该问注入函数');
    assert.equal(kindsOf(plan.decorations, 'code-fence').length, 1, show(plan.decorations));
  });

  it('注入函数返回 code-fence → 不变（"不认识的围栏"走的就是这条）', () => {
    const plan = planFor('```rust\nfn main() {}\n```\n', {
      classifyFence: () => 'code-fence',
    });
    assert.equal(kindsOf(plan.decorations, 'code-fence').length, 1, show(plan.decorations));
  });
});
