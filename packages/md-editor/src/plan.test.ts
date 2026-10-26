/**
 * `plan.ts` 的用例。**四步各自钉住 + 一条把"③ 必须在 ④ 之前"钉死的用例**。
 *
 * 末尾另有两节**公式**（行内 `$…$` 与块级 `$$…$$`）：它们是**第二 / 第三个来源**
 * （注入的扫描器 + 语法树的禁区表），不走进 `DECORATION_KINDS` 那张表，所以单独成节。
 * 两节的判据都**刻意不碰 `$` 的边界** —— 边界是 `md-render` 的事，见各节头注。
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
  MATH_BLOCKED_NODES,
  MATH_BLOCK_BLOCKED_NODES,
  compareSpecs,
  mergeDecorations,
  planDecorations,
  type DecorationPlan,
  type DecorationSpec,
  type PlanInput,
} from './plan.ts';
import { rangeContains, rangesIntersect, type SourceRange, type SyntaxNode } from './syntax.ts';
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
 * 扫描器被调用的记录。**窗口切歪了只会在这里露出来**（只看区间结果是看不出的）。
 *
 * 放在模块级而不是某个 `describe` 里：行内与块级两节都要用它，而两处的窗口口径
 * **不一样**（行内按行切、块级原样传）—— 这个差别本身就是判据的一部分。
 */
interface ScanCall {
  readonly source: string;
  readonly window: SourceRange;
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
  readonly mathRanges?: (source: string, range: SourceRange) => readonly SourceRange[];
  readonly mathBlocks?: (source: string, range: SourceRange) => readonly SourceRange[];
}

/**
 * 真解析一份源码再算计划。**所有用例都走这里**，没有手搭的假树。
 *
 * ⚠️ 两个注入点都走**条件展开**而不是 `?? 兜底`：`exactOptionalPropertyTypes`
 * 之下"这个字段不在"与"这个字段是 `undefined`"是两件事，而 `mathRanges` 那一条
 * 的语义正是"**不在** ⇒ 不装饰公式"。（`?? undefined` 会让两者混成一件事，
 * 于是"忘了传"与"传了个 undefined"再也分不出来。）
 */
function planFor(source: string, options: PlanOptions = {}): DecorationPlan {
  const { root } = parseMarkdown(source);
  const input: PlanInput = {
    source,
    root,
    visibleRanges: options.visibleRanges ?? allOf(source),
    selection: options.selection ?? null,
    ...(options.classifyFence === undefined ? {} : { classifyFence: options.classifyFence }),
    ...(options.mathRanges === undefined ? {} : { mathRanges: options.mathRanges }),
    ...(options.mathBlocks === undefined ? {} : { mathBlocks: options.mathBlocks }),
  };
  return planDecorations(input);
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

/**
 * 这一段**被覆盖**了吗（不要求恰好一条）。
 *
 * ④ 合并会把相接的同 kind 收成一条，所以"`[ref]` 被藏了"这件事在计划里
 * 常常表现为 `][ref]` 一整条 —— 用 `has` 逐字比对会红，而那不是 bug。
 * 覆盖判据用的是 `rangeContains`（半开，边界相等算包含）。
 */
function covers(
  specs: readonly DecorationSpec[],
  kind: DecorationKind,
  from: number,
  to: number,
): boolean {
  return specs.some((spec) => spec.kind === kind && rangeContains(spec, { from, to }));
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

describe('行内公式（`$…$`）：注入的扫描器 + 语法树的禁区表', () => {
  /**
   * 扫描器桩。
   *
   * ## 它**不**实现 `$` 的边界规则 —— 那是故意的
   *
   * `$` 的边界（`\$` / `$$` / 空白 / 数字 / 不跨行）是 `md-render` 的
   * `scanInlineMathAt` 的事，判据在那边（`math/syntax.test.ts` 里与 markdown-it
   * 的 token 流逐条对拍）。本包的 `package.json` **没有任何依赖**，既不能也不该
   * import 它 —— 复制一份边界规则过来就是"两个来源说同一件事"，而它们一定会分叉。
   *
   * 所以这一节把扫描器当**黑盒**：递进去一组区间，断言计划器留下哪些、丢掉哪些。
   * 验的是 `collectMathCandidates` 的**两道筛**（可见性 / 禁区）与 `mathWindows`
   * 的**窗口切法**，不是"哪一段算公式"。
   *
   * ## 为什么要按窗口过滤
   *
   * 真实现只认窗口内的定界符（`scanInlineMathAt` 的 `max` 就是窗口右端），越界的
   * 一律不认。桩照这个形状来，"窗口切到半行"才会**真的**变成"公式丢了"，
   * 而不是被桩的"我什么都能给"掩盖过去。
   */
  function stubScanner(calls: ScanCall[], ranges: readonly SourceRange[]) {
    return (source: string, window: SourceRange): readonly SourceRange[] => {
      calls.push({ source, window });
      return ranges.filter((range) => range.from >= window.from && range.to <= window.to);
    };
  }

  /** 夹具里那一段 `$…$` 的区间。用 `indexOf` 找，免得手写偏移写歪了还一路绿。 */
  function dollarRange(source: string): SourceRange {
    const from = source.indexOf('$');
    assert.notEqual(from, -1, '夹具里没有 `$` —— 这条用例就退化了');
    const close = source.indexOf('$', from + 1);
    assert.notEqual(close, -1, '夹具里只有半个定界符');
    return { from, to: close + 1 };
  }

  it('不注入 `mathRanges` → 一段公式都不装饰（照旧显示 LaTeX 源码，可正常编辑）', () => {
    // 与 `classifyFence` 同一条立场：不知道就别猜 —— 猜错的代价比降级大。
    const source = 'x $a+b$ y\n';
    const plan = planFor(source);
    assert.equal(kindsOf(plan.decorations, 'math-inline').length, 0, show(plan.decorations));
    assert.equal(kindsOf(plan.skipped, 'math-inline').length, 0, show(plan.skipped));

    // 对照：同一份源码注入之后**必须**有 —— 否则上面那条是空操作。
    const calls: ScanCall[] = [];
    const injected = planFor(source, { mathRanges: stubScanner(calls, [{ from: 2, to: 7 }]) });
    assert.equal(
      kindsOf(injected.decorations, 'math-inline').length,
      1,
      show(injected.decorations),
    );
  });

  it('装饰区间就是扫描器交回的**那一段原文**（含定界符），且**不**归一化到整行', () => {
    // 归一化到整行是块级的活（"② 归一化"那一节）。公式是 `inline` 作用域，
    // 真归一化了会把整行替换掉 —— 那是灾难。
    const source = 'x $a+b$ y\n';
    const calls: ScanCall[] = [];
    const plan = planFor(source, { mathRanges: stubScanner(calls, [{ from: 2, to: 7 }]) });
    const found = kindsOf(plan.decorations, 'math-inline');
    assert.equal(found.length, 1, show(plan.decorations));
    const spec = found[0];
    assert.ok(spec !== undefined);

    // 断言打在**原文**上而不是手算的偏移上：区间挪了一格时，报出来的是
    // "这里本该是 `$a+b$`"，一眼看得出错在哪。
    assert.equal(source.slice(spec.from, spec.to), '$a+b$');
    assert.notEqual(spec.from, lineStartAt(source, spec.from), '行内不该退到行首');
    assert.notEqual(spec.to, lineEndAt(source, spec.to), '行内不该进到行尾');
  });

  it('`mathWindows` 把可见范围撑到**整行**；交给扫描器的是**整篇源码**而不是窗口切片', () => {
    const source = 'a $x$\nb $y$\n';
    assert.equal(source.slice(0, 5), 'a $x$', '前提变了：第一行的内容不再是 `a $x$`');
    const calls: ScanCall[] = [];
    const plan = planFor(source, {
      visibleRanges: [{ from: 3, to: 4 }], // 只压住第一行里那个 `x`
      mathRanges: stubScanner(calls, [{ from: 2, to: 5 }, { from: 8, to: 11 }]),
    });

    assert.equal(calls.length, 1, '一个可见范围 → 一个窗口');
    const call = calls[0];
    assert.ok(call !== undefined);
    assert.deepEqual(call.window, { from: 0, to: 5 }, '窗口没撑到**整行**');
    assert.equal(
      call.source,
      source,
      'source 必须是整篇 —— 切成窗口会让 `start > 0` 那一半看错前一个字符（`\\$` 会判错）',
    );
    assert.equal(
      kindsOf(plan.decorations, 'math-inline').length,
      1,
      `第二行的公式不该进来（窗口只到第一行）：${show(plan.decorations)}`,
    );
    assert.equal(source.slice(2, 5), '$x$', '装饰的不该是别的什么东西');
  });

  it('⚠️ 窗口是整行，但装饰仍要过**可见性**筛 —— 同一行里视口外的那半行不能漏进来', () => {
    // 扫出来的区间一定落在窗口内，**不一定**在可见范围内（窗口是整行）。
    // 少了这道筛的症状是"视口边缘那一行的公式被装饰了"，而它**不在视口里** ——
    // 代价是给视口外的东西建 widget，且不报错。
    const source = 'a $x$ b\n';
    const calls: ScanCall[] = [];
    const plan = planFor(source, {
      visibleRanges: [{ from: 6, to: 7 }], // 只压住行尾那个 `b`
      mathRanges: stubScanner(calls, [{ from: 2, to: 5 }]),
    });
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call !== undefined);
    assert.deepEqual(call.window, { from: 0, to: 7 }, '窗口该撑到整行（所以才需要这道筛）');
    assert.equal(
      kindsOf(plan.decorations, 'math-inline').length,
      0,
      `公式在可见范围外，不该被装饰：${show(plan.decorations)}`,
    );

    // 对照：可见范围真的压住公式时**必须**有 —— 否则上面那条是空操作。
    const hit = planFor(source, {
      visibleRanges: [{ from: 3, to: 4 }],
      mathRanges: stubScanner([], [{ from: 2, to: 5 }]),
    });
    assert.equal(kindsOf(hit.decorations, 'math-inline').length, 1, show(hit.decorations));
  });

  it('每个可见范围**只调一次**扫描器；可见范围为空时**一次都不调**', () => {
    // 这条钉的是"每帧成本 O(视口)"：扫整篇是 O(文档)，而性能红线是"编辑成本 O(变更)"。
    const source = 'a\nb\nc\n';
    const many: ScanCall[] = [];
    planFor(source, {
      visibleRanges: [{ from: 0, to: 1 }, { from: 2, to: 3 }],
      mathRanges: stubScanner(many, []),
    });
    assert.deepEqual(
      many.map((call) => call.window),
      [{ from: 0, to: 1 }, { from: 2, to: 3 }],
      '两个可见范围各切一个窗口（不是"整篇扫一遍"）',
    );

    const none: ScanCall[] = [];
    const pruned = planFor(source, {
      visibleRanges: [],
      mathRanges: stubScanner(none, [{ from: 0, to: 1 }]),
    });
    assert.equal(none.length, 0, '什么都不在视口里时不该问扫描器');
    assert.deepEqual(pruned, EMPTY_PLAN);
  });

  it('逐行切窗与整篇切窗**结果相同** ——"不跨行"正是能拆成逐行的前提', () => {
    const source = 'a $x$\nb $yy$ c\n';
    const ranges: readonly SourceRange[] = [{ from: 2, to: 5 }, { from: 8, to: 12 }];
    assert.equal(source.slice(8, 12), '$yy$', '前提变了：第二行的公式不再是 `$yy$`');

    const whole = planFor(source, { mathRanges: stubScanner([], ranges) });
    const perLine = planFor(source, {
      visibleRanges: [{ from: 2, to: 5 }, { from: 8, to: 12 }],
      mathRanges: stubScanner([], ranges),
    });
    // 前置自检：整篇那一路**真的**认出两条，否则"两边相同"可能只是两边都是空。
    assert.equal(kindsOf(whole.decorations, 'math-inline').length, 2, show(whole.decorations));
    assert.deepEqual(perLine, whole);
  });

  /**
   * 禁区表：**每个节点名配一段真能产出它的写法**。
   *
   * 三项分别是【节点名, 源码, 那个节点在源码里长什么样】。第三项是**夹具自检**：
   * 断言 `source.slice(node.from, node.to)` 等于它 —— 这样"夹具换了、探针结论
   * 过期了"会当场红，而不是继续绿着骗人。
   *
   * 夹具表与 `MATH_BLOCKED_NODES` **两向对齐**（下面有断言盯着）：
   * 表里多一项 = 那一项从没被验过；夹具多一项 = 表里漏了一行。
   */
  const BLOCKED_FIXTURES: readonly (readonly [string, string, string])[] = [
    ['InlineCode', 'a `$x$` b\n', '`$x$`'],
    ['FencedCode', '```\n$x$\n```\n', '```\n$x$\n```'],
    ['CodeBlock', '    $x$\n', '$x$'],
    ['URL', '[a](b$c$d)\n', 'b$c$d'],
    ['LinkTitle', '[t](u "x $y$ z")\n', '"x $y$ z"'],
    ['Image', '![$x$](a.png)\n', '![$x$](a.png)'],
    ['Comment', 'a <!-- $x$ --> b\n', '<!-- $x$ -->'],
    ['CommentBlock', '<!-- $x$ -->\n', '<!-- $x$ -->'],
  ];

  it('禁区表恰好 8 项，且与夹具表**两向对齐**（表是穷尽表，漏一项在这里就红）', () => {
    // ⚠️ 项数**另写死一次**：直接写 `MATH_BLOCKED_NODES.length` 等于什么也没钉
    // （表改了几项它都跟着变）。见了这条提示就回来核 `plan.ts` 的关系表。
    assert.equal(MATH_BLOCKED_NODES.length, 8, '禁区表的项数变了 —— 回来核那张关系表');
    assert.deepEqual(
      BLOCKED_FIXTURES.map(([name]) => name).sort(),
      [...MATH_BLOCKED_NODES].sort(),
      '夹具表与禁区表没对齐：表里多一项 = 那一项从没被验过；夹具多一项 = 表里漏了一行',
    );
  });

  it('禁区里的 `$…$` 一律不装饰 —— 8 个节点逐个验，每条都先自检夹具', () => {
    for (const [name, source, text] of BLOCKED_FIXTURES) {
      const { root } = parseMarkdown(source);
      const node = requireNode(root, name);
      assert.equal(source.slice(node.from, node.to), text, `${name} 的夹具变了`);

      const dollar = dollarRange(source);
      // ⚠️ 前提：这个 `$…$` **真的**落在禁区节点的区间里。不成立的话这条用例
      // 什么也没验（禁区表删掉这一行它照样绿）。
      assert.ok(
        rangesIntersect(node, dollar),
        `${name}：夹具里的 ${dollar.from}-${dollar.to} 不在节点 ${node.from}-${node.to} 里`,
      );

      const calls: ScanCall[] = [];
      const plan = planFor(source, { mathRanges: stubScanner(calls, [dollar]) });
      assert.equal(calls.length, 1, `${name}：扫描器没被调用 —— 可见范围本该覆盖它`);
      assert.equal(
        kindsOf(plan.decorations, 'math-inline').length,
        0,
        `${name} 里的公式被装饰了，可阅读态那一段不是公式：${show(plan.decorations)}`,
      );
    }
  });

  /**
   * 三条**刻意不挡**的。第二项是"扫描器交回的区间"，第三项是**那一段的原文**
   * （自检：区间写歪了不至于一路绿）。
   */
  const NOT_BLOCKED: readonly (readonly [string, string, SourceRange, string])[] = [
    // M0 引擎以 `html: false` 构造 ⇒ HTML 就是普通文字，`<div>$x$</div>` 在阅读态
    // **照样画出公式**（探针实测）。挡住它才是分叉。
    ['HTMLBlock', '<div>$x$</div>\n', { from: 5, to: 8 }, '$x$'],
    // 只挡目的地（`URL`）：链接**正文**里的公式两边都认。
    ['Link', '[$x$](b)\n', { from: 1, to: 4 }, '$x$'],
    // `Escape` 那一条用的是**真**扫描器的结果（`md-render` `findInlineMath` 实测）：
    // 它按 markdown-it 的转义对把 `\$` 成对消费，所以闭定界符是**最后一个** `$`。
    // 塞进禁区表反而会把 `$a\$$`（公式**内部**有个 `\$`）整条毙掉 ——
    // 第一版表里就有它，探针当场否了。
    ['Escape', '$a\\$$', { from: 0, to: 5 }, '$a\\$$'],
  ];

  it('"刻意不挡的三条"跟着红 —— 挡住它们才是分叉，每条都写清依据', () => {
    for (const [name, source, dollar, text] of NOT_BLOCKED) {
      const { root } = parseMarkdown(source);
      const node = requireNode(root, name);
      assert.equal(source.slice(dollar.from, dollar.to), text, `${name} 的区间自检没过`);
      // 前提：那个"看着很像该挡"的节点**真的**压住了这个 `$…$`。
      assert.ok(
        rangesIntersect(node, dollar),
        `${name}：夹具里的 ${name} [${node.from},${node.to}) 没压住 ${dollar.from}-${dollar.to}`,
      );

      const plan = planFor(source, { mathRanges: stubScanner([], [dollar]) });
      assert.equal(
        kindsOf(plan.decorations, 'math-inline').length,
        1,
        `${name} 不该进禁区表：${show(plan.decorations)}`,
      );
    }
  });

  it('光标压住公式 → 整条进 `skipped`（行内作用域：露源码才改得了 LaTeX）', () => {
    const source = 'x $abc$ y\n';
    assert.equal(source.slice(2, 7), '$abc$', '前提变了：公式不再是 `$abc$`');
    const plan = planFor(source, {
      selection: { from: 4, to: 4 },
      mathRanges: stubScanner([], [{ from: 2, to: 7 }]),
    });
    assert.equal(kindsOf(plan.decorations, 'math-inline').length, 0, show(plan.decorations));
    const skipped = kindsOf(plan.skipped, 'math-inline');
    assert.equal(skipped.length, 1, show(plan.skipped));
    const spec = skipped[0];
    assert.ok(spec !== undefined);
    assert.deepEqual(spec, { from: 2, to: 7, kind: 'math-inline' });

    // 对照：光标停在**行尾之后**就不该跳过 —— 否则上面那条是恒真的。
    const away = planFor(source, {
      selection: { from: 9, to: 9 },
      mathRanges: stubScanner([], [{ from: 2, to: 7 }]),
    });
    assert.equal(kindsOf(away.skipped, 'math-inline').length, 0, show(away.skipped));
    assert.equal(kindsOf(away.decorations, 'math-inline').length, 1, show(away.decorations));
  });

  it('与行内标记混排：`**b** $x$` 两种装饰都在（公式走的是**同一条**管线）', () => {
    const source = '**b** $x$\n';
    const { root } = parseMarkdown(source);
    const strong = requireNode(root, 'StrongEmphasis');
    const plan = planFor(source, { mathRanges: stubScanner([], [dollarRange(source)]) });
    assert.ok(has(plan.decorations, 'strong', strong.from, strong.to), show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'math-inline').length, 1, show(plan.decorations));
  });

  it('公式也过 ④ 合并（同 kind 相接 → 收成一条）', () => {
    // ⚠️ 这是**桩造出来**的形态：真扫描器不会给出相接的两条。这条只问
    // "公式是不是走的同一条合并路径"，不声称 `$a$$b$` 在阅读态会被认成一条。
    const source = '$a$$b$\n';
    const plan = planFor(source, {
      mathRanges: stubScanner([], [{ from: 0, to: 3 }, { from: 3, to: 6 }]),
    });
    const merged = kindsOf(plan.decorations, 'math-inline');
    assert.equal(merged.length, 1, show(plan.decorations));
    assert.deepEqual(merged[0], { from: 0, to: 6, kind: 'math-inline' });
  });

  it('注释的右边界是 `-->`：`<!-- a -->$x$` 两侧都画公式', () => {
    // Lezer 的 `CommentBlock` 吃到**行尾**（实测 [0,13)），而 `md-render` 只摘
    // `-->` 之前那一段。本批之前禁区用的是节点原区间 ⇒ 阅读态画公式、编辑态不画。
    // 现在两处（禁区 + 染色）都过 `comment.ts` 的 `commentRanges`。
    const source = '<!-- a -->$x$\n';
    const { root } = parseMarkdown(source);
    const comment = requireNode(root, 'CommentBlock');
    const dollar = dollarRange(source);
    // 前置自检：`CommentBlock` 仍然**越过**了 `-->` 之后那一段 —— 这是本用例存在的
    // 全部理由。它一旦不成立（上游改了边界），`comment.ts` 那套收窄就该销掉。
    assert.ok(
      comment.to > source.indexOf('-->') + 3 && rangesIntersect(comment, dollar),
      '前提变了：CommentBlock 不再吃到行尾 —— comment.ts 的收窄可以销掉了',
    );

    const plan = planFor(source, { mathRanges: stubScanner([], [dollar]) });
    assert.deepEqual(
      kindsOf(plan.decorations, 'math-inline'),
      [{ from: 10, to: 13, kind: 'math-inline' }],
      show(plan.decorations),
    );
    // 染色也只盖到 `-->`：`$x$` 是**正文**，不该上批注色（那是 `mark`，只是染色，
    // 但染错地方就是在告诉用户"这几个字是批注"）。
    assert.deepEqual(
      kindsOf(plan.decorations, 'comment'),
      [{ from: 0, to: 10, kind: 'comment' }],
      show(plan.decorations),
    );
  });

  it('没有闭合串的 `<!--` **不是注释**：既不染色、也不挡公式', () => {
    // `markdown-it` 的 `html_inline` 要求有闭合，没闭合就退化成字面文字 ⇒
    // `$x$` 在阅读态照样是公式（实测）。把它当成"注释吃到行尾"会少认一颗。
    const source = '<!-- 未闭合 $x$\n';
    const dollar = dollarRange(source);
    const plan = planFor(source, { mathRanges: stubScanner([], [dollar]) });
    assert.equal(kindsOf(plan.decorations, 'comment').length, 0, show(plan.decorations));
    assert.deepEqual(
      kindsOf(plan.decorations, 'math-inline'),
      [{ ...dollar, kind: 'math-inline' }],
      show(plan.decorations),
    );
  });

  it('一个 `CommentBlock` 里的**两条**注释都被染色（不是只染第一条）', () => {
    // `'<!-- a --> <!-- b -->'` 整行在 Lezer 里是**一个** `CommentBlock`。
    // 只取第一条的话第二条会掉色，而它原来是有色的 —— 那是回归，不是"少画一点"。
    const source = '<!-- a --> <!-- b -->\n';
    const plan = planFor(source);
    assert.deepEqual(
      kindsOf(plan.decorations, 'comment'),
      [
        { from: 0, to: 10, kind: 'comment' },
        { from: 11, to: 21, kind: 'comment' },
      ],
      show(plan.decorations),
    );
  });
});

// ---------------------------------------------------------------------------
// 第三节 · **块级**公式 `$$…$$`（第三个来源：注入的块级扫描器）
// ---------------------------------------------------------------------------

describe('块级公式：第三个来源 + 它自己的一张禁区表', () => {
  /**
   * 块级扫描器的桩。**与行内那个桩有一处关键差别**：它**不按窗口裁剪** ——
   * 真实现（`md-render` 的 `findBlockMath`）会往前回溯到上一个空行再扫，
   * 所以交回的区间**可以越过窗口两端**。桩照这个形状来，"窗口落在块中间"
   * 那条用例才会真的验到"计划器不重复做裁剪"。
   */
  function stubBlocks(calls: ScanCall[], ranges: readonly SourceRange[]) {
    return (source: string, window: SourceRange): readonly SourceRange[] => {
      calls.push({ source, window });
      return ranges.filter((range) => range.to > window.from || range.from < window.to);
    };
  }

  /** 行内扫描器的桩（与上一节那个同形，本节自己留一份，免得跨 describe 借）。 */
  function stubScannerInline(calls: ScanCall[], ranges: readonly SourceRange[]) {
    return (source: string, window: SourceRange): readonly SourceRange[] => {
      calls.push({ source, window });
      return ranges.filter((range) => range.from >= window.from && range.to <= window.to);
    };
  }

  it('不注入 `mathBlocks` → 一条块级装饰都没有（照旧显示 `$$…$$` 源码）', () => {
    const source = '$$a+b$$\n';
    const plan = planFor(source);
    assert.equal(kindsOf(plan.decorations, 'math-block').length, 0, show(plan.decorations));
    assert.equal(kindsOf(plan.skipped, 'math-block').length, 0, show(plan.skipped));

    // 对照：同一份源码注入之后**必须**有 —— 否则上面那条是空操作。
    const injected = planFor(source, { mathBlocks: stubBlocks([], [{ from: 0, to: 7 }]) });
    assert.equal(
      kindsOf(injected.decorations, 'math-block').length,
      1,
      show(injected.decorations),
    );
  });

  it('块级装饰是 `block-replace` 作用域 ⇒ **归一化到整行**（与行内那条相反）', () => {
    // 行内公式"从行中间开始"是常态（那一条有专门的用例钉着不归一化）；
    // 块级不一样：`Decoration.replace({ block: true })` 会**替掉整行**，
    // 从行中间开始的话那半行会被切掉，于是行数变了、版式就跳了。
    const source = '  $$a$$\n';
    const plan = planFor(source, { mathBlocks: stubBlocks([], [{ from: 2, to: 7 }]) });
    const found = kindsOf(plan.decorations, 'math-block');
    assert.equal(found.length, 1, show(plan.decorations));
    const spec = found[0];
    assert.ok(spec !== undefined);
    assert.deepEqual(spec, { from: 0, to: 7, kind: 'math-block' }, '没归一化到整行');
  });

  it('窗口**原样**交给扫描器（不切行）：块比视口高时，切了就会丢公式', () => {
    const source = '前\n$$\nA\n$$\n后\n';
    const calls: ScanCall[] = [];
    // 窗口落在块**中间**（`A` 那一行）
    const plan = planFor(source, {
      visibleRanges: [{ from: 5, to: 6 }],
      mathBlocks: stubBlocks(calls, [{ from: 2, to: 8 }]),
    });

    assert.equal(calls.length, 1, '一个可见范围 → 一次调用');
    const call = calls[0];
    assert.ok(call !== undefined);
    assert.deepEqual(
      call.window,
      { from: 5, to: 6 },
      '窗口被"撑到整行"了 —— 那条规则是行内公式的（它不跨行），块级要的是原样传下去',
    );
    assert.equal(call.source, source, 'source 必须是整篇（扫描器要靠它回溯到块首）');
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      1,
      `块与窗口相交，该留下：${show(plan.decorations)}`,
    );
  });

  it('照旧过**可见性**筛 —— 扫描器交回"与窗口相交"的区间，可见范围可能更窄', () => {
    const source = '前\n$$\nA\n$$\n后\n';
    // 窗口与块不相交（只有 `后` 那一行，块在它之前）
    const plan = planFor(source, {
      visibleRanges: [{ from: 10, to: 11 }],
      mathBlocks: stubBlocks([], [{ from: 2, to: 8 }]),
    });
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      0,
      `公式不在可见范围里，不该被装饰：${show(plan.decorations)}`,
    );
  });

  it('禁区表恰好 2 项，且与夹具表**两向对齐**', () => {
    // ⚠️ 项数**另写死一次**（工作约定 18）：写 `MATH_BLOCK_BLOCKED_NODES.length`
    // 等于什么也没钉。见了这条提示就回来核 `plan.ts` 的关系表。
    assert.equal(MATH_BLOCK_BLOCKED_NODES.length, 2, '块级禁区表的项数变了');
    assert.deepEqual([...MATH_BLOCK_BLOCKED_NODES].sort(), ['CodeBlock', 'FencedCode']);
  });

  it('围栏代码块**包住**那段 `$$` → 不装饰（否则整段代码被藏掉）', () => {
    const source = '```\n$$x$$\n```\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');
    const block = { from: source.indexOf('$$'), to: source.lastIndexOf('$$') + 2 };
    assert.equal(source.slice(block.from, block.to), '$$x$$', '夹具自检没过');
    assert.ok(
      rangeContains(fence, block),
      `前提不成立：围栏 [${fence.from},${fence.to}) 没包住 ${block.from}-${block.to}`,
    );

    const plan = planFor(source, { mathBlocks: stubBlocks([], [block]) });
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      0,
      `围栏里的 \`$$\` 不是公式：${show(plan.decorations)}`,
    );
  });

  it('⚠️ 判据是**包含**不是相交：公式区间**里**的围栏不该把整条公式毙掉', () => {
    // 实测：`$$\n```\ncode\n```\n$$` 在阅读态**是一条公式**（`mathBlockRule`
    // 抢在 `fence` 之前）。用"相交"，公式里那个 `FencedCode` 会把它整条毙掉 ⇒
    // 编辑态显示源码而阅读态画公式 —— 白丢一次装饰，且两边都不报错。
    const source = '$$\n```\ncode\n```\n$$\n';
    const { root } = parseMarkdown(source);
    const fence = requireNode(root, 'FencedCode');
    const block = { from: 0, to: source.lastIndexOf('$$') + 2 };
    assert.ok(
      rangesIntersect(fence, block) && !rangeContains(fence, block),
      `前提不成立：围栏 [${fence.from},${fence.to}) 与公式 ${block.from}-${block.to} 的关系变了`,
    );

    const plan = planFor(source, { mathBlocks: stubBlocks([], [block]) });
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      1,
      `公式里的围栏不该毙掉这条公式：${show(plan.decorations)}`,
    );
  });

  it('⚠️ 刻意不挡 `CommentBlock`：`<!--\\n$$x$$\\n-->` 在阅读态**照样画公式**', () => {
    // 实测：`$$` 那一行会**中断**注释那个段落（`math_block` 带 `alt: ['paragraph']`，
    // 于是 `<!--` 与 `-->` 分属两个段落、"整段注释"根本不存在）。
    // 第一版禁区表里想挡它 —— 挡掉等于白丢一次装饰。
    const source = '<!--\n$$x$$\n-->\n';
    const { root } = parseMarkdown(source);
    requireNode(root, 'CommentBlock'); // 自检：夹具里真的有这个节点
    const block = { from: 5, to: 10 };
    assert.equal(source.slice(block.from, block.to), '$$x$$', '夹具自检没过');

    const plan = planFor(source, { mathBlocks: stubBlocks([], [block]) });
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      1,
      `CommentBlock 不该进块级禁区表：${show(plan.decorations)}`,
    );
  });

  it('光标压住块级公式 → 整条进 `skipped`；停在块**外面**就不跳过', () => {
    // `block-replace` 的作用域规则：光标在里面时必须露源码，否则那一块**改不了**。
    const source = '$$\nA = 1\n$$\n';
    const block = { from: 0, to: 11 };
    assert.equal(source.slice(block.from, block.to), '$$\nA = 1\n$$', '夹具自检没过');

    const inside = planFor(source, {
      selection: { from: 5, to: 5 },
      mathBlocks: stubBlocks([], [block]),
    });
    assert.equal(kindsOf(inside.decorations, 'math-block').length, 0, show(inside.decorations));
    const skipped = kindsOf(inside.skipped, 'math-block');
    assert.equal(skipped.length, 1, show(inside.skipped));
    assert.deepEqual(skipped[0], { from: 0, to: 11, kind: 'math-block' });

    // 对照：光标停在这个块**之后** → 不跳过（否则上面那条是恒真的）。
    const outside = planFor(source, {
      selection: { from: 12, to: 12 },
      mathBlocks: stubBlocks([], [block]),
    });
    assert.equal(kindsOf(outside.skipped, 'math-block').length, 0, show(outside.skipped));
    assert.equal(kindsOf(outside.decorations, 'math-block').length, 1, show(outside.decorations));
  });

  it('⚠️ `block-replace` **不走**规则 2 / 3 —— 外层块被压住时它不许塌', () => {
    // `shouldSkip` 里那条"`block-replace` 只按**直接重叠**决定"的落点。
    // 少那一行的话，下面这条会红：公式区间落在引用块**里面**，而光标压在引用的
    // 第一行上 ⇒ 规则 3 会把整条公式连带跳过 ⇒ 用户看到"点一下引用，公式自己塌回源码"。
    //
    // 用的是**懒惰续行**那种写法：`$$` 在行首（扫描器真能认），而 `> 引` 那一行
    // 让它整段落进引用块里（Lezer 的 `Blockquote` 区间包住整个公式）。
    const source = '> 引\n$$\nA\n$$\n';
    const { root } = parseMarkdown(source);
    const quote = requireNode(root, 'Blockquote');
    const block = { from: 4, to: 11 };
    assert.equal(source.slice(block.from, block.to), '$$\nA\n$$', '夹具自检没过');
    assert.ok(
      quote.from <= block.from && quote.to >= block.to,
      `前提不成立：引用块 [${quote.from},${quote.to}) 没包住公式 ${block.from}-${block.to}`,
    );

    const selection = { from: 1, to: 1 }; // 光标在 `引` 上：引用块**里面**、公式**外面**
    assert.ok(
      quote.from <= selection.from && quote.to >= selection.to,
      '前提不成立：光标不在引用块里 —— 那样规则 3 根本轮不到',
    );

    const plan = planFor(source, {
      selection,
      mathBlocks: stubBlocks([], [block]),
    });
    assert.equal(
      kindsOf(plan.decorations, 'math-block').length,
      1,
      `块级公式被"落在被压住的块里"连带跳过了：${show(plan.decorations)}`,
    );
  });

  it('两条来源**并列**：块级与行内各算各的，互不吞', () => {
    const source = '$a$\n\n$$\nb\n$$\n';
    const inline = { from: 0, to: 3 };
    const block = { from: 5, to: 12 };
    assert.equal(source.slice(inline.from, inline.to), '$a$', '夹具自检没过');
    assert.equal(source.slice(block.from, block.to), '$$\nb\n$$', '夹具自检没过');

    const plan = planFor(source, {
      mathRanges: stubScannerInline([], [inline]),
      mathBlocks: stubBlocks([], [block]),
    });
    assert.equal(kindsOf(plan.decorations, 'math-inline').length, 1, show(plan.decorations));
    assert.equal(kindsOf(plan.decorations, 'math-block').length, 1, show(plan.decorations));
  });

  it('块级公式也过 ④ 合并（同 kind 相接才收）', () => {
    const source = '$$\na\n$$\n$$\nb\n$$\n';
    const one = { from: 0, to: 7 };
    const two = { from: 8, to: 15 };
    assert.equal(source.slice(one.from, one.to), '$$\na\n$$', '夹具自检没过');
    assert.equal(source.slice(two.from, two.to), '$$\nb\n$$', '夹具自检没过');
    assert.equal(source.slice(one.to, two.from), '\n', '两条之间只隔一个换行');

    const apart = planFor(source, { mathBlocks: stubBlocks([], [one, two]) });
    assert.equal(
      kindsOf(apart.decorations, 'math-block').length,
      2,
      `两条块级公式不该合并：${show(apart.decorations)}`,
    );

    // 对照：把第二条挪成**相接** → 必须收成一条（否则上面那条可能只是"从没合并过"）。
    const touching = planFor(source, {
      mathBlocks: stubBlocks([], [one, { from: 7, to: 15 }]),
    });
    const merged = kindsOf(touching.decorations, 'math-block');
    assert.equal(merged.length, 1, show(touching.decorations));
    assert.deepEqual(merged[0], { from: 0, to: 15, kind: 'math-block' });
  });
});


/**
 * ⑤ 方括号的**四种含义**：没有目的地的不是链接（2026-10-25）。
 *
 * ## 这一节守的是"内容丢失"，不是"观感"
 *
 * `[TODO]` / `[^1]` / `[!NOTE]` / `[abc][ref]` 在 `@lezer/markdown` 里都是 `Link`，
 * 于是 `link` 给它们上链接色、`LinkMark` 把方括号**藏掉**。屏幕上剩一个蓝色的
 * `TODO` / `^1` / `!NOTE` —— 而**方括号是用户自己写下的字符**，阅读态那边
 * （markdown-it）查不到定义时是原样文字。所以判据是"装饰集合为空"，
 * 不是"颜色好看"。
 *
 * ## 为什么每条都先做前置自检
 *
 * 这一整节的结论都是"**没有**装饰"。而上游哪天不再把 `[…]` 收成 `Link` 时，
 * 这些用例会**照样全绿** —— 绿的原因却不是我们修好了，而是根本没走到那条路上。
 * 所以每条都先断言"树里真的有一个 `Link` / `LinkReference`，且区间正好是那一段"，
 * 再断言"它一条装饰都没产出"（工作约定 4）。
 *
 * ## 定义表是**第二来源**（2026-10-25 后半）
 *
 * `[abc]` 在 `[abc]: http://x` 存在时**是**一个真链接（markdown-it 查得到）。
 * 那一批当时看不见定义表，于是取保守方向（显示源码），代价记在 `docs/07` §5 第 5 条。
 * 现在定义表从**同一棵语法树**里就能拿到（`references.ts` 的 `LinkReference`），
 * 所以那个代价收掉了：查得到定义就照常装饰，查不到才显示源码。
 *
 * ⚠️ 收掉的**只是"有定义却显示源码"这一半**。"`[^1]` 画成上标"与
 * "`[!NOTE]` 画成提示框标题"仍然没有 —— 那要的是**渲染形态**，不是装饰开关。
 */
describe('⑤ 方括号：没有目的地的 `Link` 不装饰（2026-10-25）', () => {
  it('字面方括号 `[abc]`：一条装饰都没有（括号不再被吞掉）', () => {
    const source = '见 [abc] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc]', '前置自检：Link 的区间不是那对方括号');

    const plan = planFor(source);
    assert.deepEqual(plan.decorations, [], `字面方括号被装饰了：${show(plan.decorations)}`);
  });

  it('对照：`[abc](u)` 仍然是链接 —— 规则不是"把所有 Link 一锅端"', () => {
    const source = '见 [abc](https://e.x) 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc](https://e.x)', '前置自检没过');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
    assert.equal(
      kindsOf(plan.decorations, 'hide-mark').length,
      3,
      `真链接的三段标记（[ / ]( / )）必须还在藏：${show(plan.decorations)}`,
    );
  });

  it('引用式 `[abc][ref]`：没有 `URL` 子节点 ⇒ 一条装饰都没有', () => {
    const source = '见 [abc][ref] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc][ref]', '前置自检没过');
    // 前置：它确实**没有** URL 子节点 —— 否则这条用例守的就不是"没有目的地"。
    assert.equal(findNode(link, 'URL'), null, '前置不成立：这个 Link 竟然有 URL');

    const plan = planFor(source);
    assert.deepEqual(plan.decorations, [], show(plan.decorations));
  });

  it('⚠️ 旧代价已收掉：有定义的快捷引用 `[abc]` **照常装饰成链接**', () => {
    const source = '见 [abc] 这一段\n\n[abc]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc]', '前置自检没过');
    // 前置：定义那一行真的在树里（否则"查得到"这个前提没造出来）。
    assert.ok(findNode(root, 'LinkReference') !== null, '前置不成立：定义行不在树里');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
    // 快捷式没有 `LinkLabel`：藏掉的只有那对方括号，`abc` 三个字留着。
    assert.equal(
      kindsOf(plan.decorations, 'hide-mark').length,
      2,
      `快捷引用只该藏两个方括号：${show(plan.decorations)}`,
    );
  });

  it('引用式 `[abc][ref]`：定义查得到 ⇒ 装饰，且 `[ref]` 那一段也要藏掉', () => {
    const source = '见 [abc][ref] 这一段\n\n[ref]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc][ref]', '前置自检没过');
    const label = requireNode(link, 'LinkLabel');
    assert.equal(source.slice(label.from, label.to), '[ref]', '前置自检：LinkLabel 的区间不对');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
    // 三段：`[` / `]` / `[ref]`。⚠️ 少了第三段的话屏幕上会是 `abc[ref]` ——
    // 比不装饰（`[abc][ref]`）**更糟**：它看起来像一个"标签叫 abc[ref] 的链接"。
    //
    // ⚠️ 用**覆盖**判据而不是 `has`：④ 合并会把 `]` 与 `[ref]` 收成一条
    // （实测 `hide-mark[6,12)`），逐字比对会红，而那不是 bug。
    assert.ok(
      covers(plan.decorations, 'hide-mark', label.from, label.to),
      `引用式链接的第二段标签没被藏：${show(plan.decorations)}`,
    );
    assert.ok(
      covers(plan.decorations, 'hide-mark', link.from, link.from + 1) &&
        covers(plan.decorations, 'hide-mark', link.from + 4, link.from + 5),
      `方括号那两段也要藏：${show(plan.decorations)}`,
    );
  });

  it('折叠式 `[abc][]`：空标签退回正文，`[]` 藏掉后只剩 `abc`', () => {
    const source = '见 [abc][] 这一段\n\n[abc]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[abc][]', '前置自检没过');
    const label = requireNode(link, 'LinkLabel');
    assert.equal(source.slice(label.from, label.to), '[]', '前置自检：折叠式的 LinkLabel 应该是 `[]`');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
    assert.ok(
      covers(plan.decorations, 'hide-mark', label.from, label.to),
      `折叠式的那个空标签没被藏：${show(plan.decorations)}`,
    );
  });

  it('标签查表**大小写不敏感**、**空白折叠**（与 markdown-it 同一条归一化）', () => {
    for (const [source, expected] of [
      ['见 [ABC] 这一段\n\n[abc]: https://e.x\n', '[ABC]'],
      ['见 [a  b] 这一段\n\n[a b]: https://e.x\n', '[a  b]'],
      ['见 [a\tb] 这一段\n\n[a b]: https://e.x\n', '[a\tb]'],
    ] as const) {
      const { root } = parseMarkdown(source);
      const link = requireNode(root, 'Link');
      assert.equal(source.slice(link.from, link.to), expected, `前置自检没过：${expected}`);
      const plan = planFor(source);
      assert.ok(
        has(plan.decorations, 'link', link.from, link.to),
        `归一化没对齐（${JSON.stringify(expected)}）：${show(plan.decorations)}`,
      );
    }
  });

  it('带格式的标签 `[**粗**][ref]`：查的是 `ref`，不是标签正文', () => {
    const source = '见 [**粗**][ref] 这一段\n\n[ref]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[**粗**][ref]', '前置自检没过');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
    assert.ok(
      has(plan.decorations, 'strong', link.from + 1, link.from + 6),
      `标签里的加粗该照常装饰：${show(plan.decorations)}`,
    );
  });

  it('定义在**视口外**也照样查得到（定义表不按视口剪枝）', () => {
    const source = '见 [abc] 这一段\n\n[abc]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    // 视口只覆盖第一行 —— 定义行在 `link.to` 之后很远的地方。
    const plan = planFor(source, { visibleRanges: [{ from: 0, to: 10 }] });
    assert.ok(
      plan.decorations.every((spec) => spec.from < 10),
      `视口外不该有装饰：${show(plan.decorations)}`,
    );
    assert.ok(
      has(plan.decorations, 'link', link.from, link.to),
      `视口外的定义没被看见（那会让这一行退回源码）：${show(plan.decorations)}`,
    );
  });

  it('⚠️ 脚注定义**不算**链接定义：`[^1]` 不能被"查得到"重新变成链接', () => {
    const source = '正文[^1]\n\n[^1]: 脚注定义\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[^1]', '前置自检没过');
    // 前置：`[^1]: 脚注定义` 在 Lezer 里**就是** `LinkReference` ——
    // 这正是这条用例存在的理由（不排除的话定义表会把它当成链接定义）。
    const reference = requireNode(root, 'LinkReference');
    assert.equal(
      source.slice(reference.from, reference.to),
      '[^1]: 脚注定义',
      '前置不成立：脚注定义不再是 LinkReference 了？那这条用例要重写',
    );

    const plan = planFor(source);
    assert.deepEqual(plan.decorations, [], `脚注定义被当成了链接定义：${show(plan.decorations)}`);
  });

  it('对照：带空格的脚注标签 `[^a b]` 脚注规则**拒收** ⇒ 它算链接定义', () => {
    // markdown-it 的 `footnote_def` 挡空格，于是 `[^a b]: url` 落回链接定义规则。
    // 编辑态必须跟它一致，否则又是"阅读态是链接、编辑态是源码"。
    const source = '正文[^a b]\n\n[^a b]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[^a b]', '前置自检没过');

    const plan = planFor(source);
    assert.ok(has(plan.decorations, 'link', link.from, link.to), show(plan.decorations));
  });

  it('链接定义行本身仍然一条装饰都没有（回归：冒号不许被藏）', () => {
    const source = '见 [abc] 这一段\n\n[abc]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const reference = requireNode(root, 'LinkReference');
    const plan = planFor(source);
    for (const spec of plan.decorations) {
      assert.ok(
        spec.to <= reference.from || spec.from >= reference.to,
        `定义行上出现了装饰：${spec.kind}[${spec.from},${spec.to})`,
      );
    }
  });

  it('脚注引用 `[^1]`：不再上链接色、方括号也不再被藏', () => {
    const source = '正文[^1]\n\n[^1]: 脚注定义\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[^1]', '前置自检：脚注引用不是 Link 了？');

    const plan = planFor(source);
    assert.deepEqual(plan.decorations, [], show(plan.decorations));
  });

  it('提示框标记 `[!NOTE]`：只剩引用块与 `>` 的隐藏，没有 `link`', () => {
    const source = '> [!NOTE]\n> 提示正文\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(source.slice(link.from, link.to), '[!NOTE]', '前置自检没过');

    const plan = planFor(source);
    assert.equal(kindsOf(plan.decorations, 'link').length, 0, show(plan.decorations));
    // 藏掉的必须**恰好**是那两个 `>`，一条不多一条不少 —— 用 QuoteMark 的区间对拍，
    // 不手算偏移（手算只会在"实现错"与"期望错"之间分不出来）。
    const marks = findAllNodes(root, 'QuoteMark').map((node) => ({ from: node.from, to: node.to }));
    assert.equal(marks.length, 2, '前置自检：夹具应该有两个 `>`');
    assert.deepEqual(
      kindsOf(plan.decorations, 'hide-mark').map((spec) => ({ from: spec.from, to: spec.to })),
      marks,
      `藏掉的不是那两个 \`>\`：${show(plan.decorations)}`,
    );
  });

  it('链接定义行 `[ref]: url`：冒号不再被藏（整行照原样显示）', () => {
    const source = '正文\n\n[ref]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const definition = requireNode(root, 'LinkReference');
    assert.equal(source.slice(definition.from, definition.to), '[ref]: https://e.x', '前置自检没过');

    const plan = planFor(source);
    assert.deepEqual(
      plan.decorations,
      [],
      `定义行被藏了标记（阅读态整行不出现，编辑态要能改）：${show(plan.decorations)}`,
    );
  });

  it('边界：`![alt]`（同样没有目的地）**仍然**产出 `image` —— 本规则只碰 `Link`', () => {
    // 图片那一侧由端口兜着：`widgetPlan` 只接受"恰好一个 `img`"，造不出来就
    // 如实降级成源码（`port.ts`）。所以这里不需要（也不该）再判一次 ——
    // 两处各判一次会让"同一段源码在两种模式下产出不同的树"。
    const source = '![alt]\n';
    const { root } = parseMarkdown(source);
    const image = requireNode(root, 'Image');
    const plan = planFor(source);
    assert.ok(
      has(plan.decorations, 'image', image.from, image.to),
      `图片的 image 装饰被误伤了：${show(plan.decorations)}`,
    );
  });

  it('自动链接 `<…>`：补上 `link`（之前只有括号被藏、没有链接样式）', () => {
    const source = '见 <https://example.com> 这一段\n';
    const { root } = parseMarkdown(source);
    const autolink = requireNode(root, 'Autolink');
    assert.equal(source.slice(autolink.from, autolink.to), '<https://example.com>', '前置自检没过');

    const plan = planFor(source);
    assert.ok(
      has(plan.decorations, 'link', autolink.from, autolink.to),
      `自动链接没有链接样式：${show(plan.decorations)}`,
    );
    const marks = kindsOf(plan.decorations, 'hide-mark');
    assert.equal(marks.length, 2, show(plan.decorations));
    assert.deepEqual(
      marks.map((spec) => source.slice(spec.from, spec.to)),
      ['<', '>'],
      '藏掉的应该是尖括号本身',
    );
  });
});
