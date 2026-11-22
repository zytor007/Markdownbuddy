/**
 * 编辑态接线层的测试 —— 守的是"**决策与映射**"，不是"CodeMirror 能不能画"。
 *
 * `new EditorView` 在裸 Node 里造不出来（`document is not defined`），但本文件
 * 要验的三件事**全都不要 view**：
 *
 * | 被测 | 判据 |
 * |---|---|
 * | `decorationsFor` | 计划 → `DecorationSet` 的**形态映射**（每种形态落在哪种 CM 装饰上） |
 * | `MarkdownWidget` | `eq()` 的五个维度 + `destroy()` 真的取消异步活 |
 * | `stepLivePreview` | 门控：什么时候重算、什么时候派发 |
 * | `livePreviewStateField` | effect 进、set 出；文档改动时 `map` |
 *
 * 剩下的只有 `livePreviewCoordinator`（`ViewPlugin`），它做的是"从 view 取数 +
 * 异步派发"—— 那两件在真机上验，而它们错了的症状是"偶尔晚一帧"（看得见），
 * 不是"某个区间算错了"（静默）。
 *
 * ## 四组用例各自的静默故障
 *
 * | 这一组 | 漏了它会长什么样 |
 * |---|---|
 * | `decorationsFor` | 某种形态落到错误的 CM 装饰上：`mark` 写成 `replace` ⇒ 内层装饰被吞、`*b*` 显示成字面量 |
 * | `MarkdownWidget` | `eq()` 漏一维 ⇒ 光标进出时 widget **不重画**（界面静默停在旧样子）；`destroy` 空实现 ⇒ 异步活回来时写一个已脱离文档的节点（内存泄漏，不报错） |
 * | `stepLivePreview` | 鼠标按着时照样重建 ⇒ 拖选到一半选区另一端跳；或者反过来：**永远不派发** ⇒ 装饰一次都不更新（而"没派发"与"派发了但没变"在症状上一样） |
 * | `livePreviewStateField` | 省掉 `map` ⇒ 文档改动后装饰停在旧偏移上**整整一帧**（那帧里光标底下的装饰是错的） |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EditorState, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';

import {
  DECORATION_SCOPES,
  initialGateState,
  planDecorations,
  type DecorationKind,
  type GateState,
  type SourceRange,
} from '@markdownbuddy/md-editor';

import {
  MarkdownWidget,
  createLivePreviewCoordinator,
  decorationsFor,
  decorationsOf,
  livePreviewStateField,
  previewSourceRanges,
  setLivePreviewDecorations,
  stepLivePreview,
  type LivePreviewStepInput,
  type WidgetPort,
} from './livePreview.ts';
import { docState, fullViewport, stubPort, treeOf } from './test-doc.ts';

test('visible live replacements retain their source without reopening unrelated viewport gaps', () => {
  const decorations = Decoration.set([
    Decoration.replace({ block: true }).range(0, 30),
    Decoration.mark({ class: 'emphasis' }).range(32, 90),
    Decoration.replace({}).range(80, 120),
  ], true);
  const visible = [{ from: 30, to: 50 }, { from: 67, to: 80 }];
  const viewport = { from: 10, to: 100 };
  assert.deepEqual(previewSourceRanges(visible, viewport, decorations), [
    { from: 10, to: 50 }, { from: 67, to: 100 },
  ]);
  assert.equal(previewSourceRanges(visible, viewport, Decoration.none), visible);
});

/** 读一份 `DecorationSet` 里的全部区间（含 `spec`），按 `from` 排序。 */
interface CollectedRange {
  readonly from: number;
  readonly to: number;
  readonly spec: Record<string, unknown>;
}

function rangesOf(set: DecorationSet, length: number): CollectedRange[] {
  const out: CollectedRange[] = [];
  set.between(0, length, (from, to, value) => {
    out.push({ from, to, spec: value.spec as Record<string, unknown> });
  });
  // `between` 不保证顺序（CM 文档原话），排序让断言确定。
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}

/**
 * 从区间里读 `class`。
 *
 * 收 `undefined` 是刻意的：用例里 `const [range] = rangesOf(...)` 拿到的可能是
 * `undefined`（一条装饰都没有），而那种情况下断言会**立刻**报
 * "expected 'cm-md-heading', actual undefined" —— 比"取属性时崩"清楚得多。
 */
function classAt(range: CollectedRange | undefined): string | undefined {
  const value = range?.spec.class;
  return typeof value === 'string' ? value : undefined;
}

/** 一次 `decorationsFor` 的便捷调用。 */
function build(
  source: string,
  specs: readonly { from: number; to: number; kind: DecorationKind }[],
  port: WidgetPort,
): DecorationSet {
  return decorationsFor({ source, root: treeOf(source), specs, port });
}

// ---------------------------------------------------------------------------
// decorationsFor —— 四种形态
// ---------------------------------------------------------------------------

test('line 形态：一条跨两行的块级装饰拆成每行一条零长 line 装饰', () => {
  const source = '> a\n> b\n';
  const port = stubPort();
  // 计划里的引用是一整段 `[0,7)`（归一化到第二行的行尾，不含换行）。
  const set = build(source, [{ from: 0, to: 7, kind: 'blockquote' }], port);

  const ranges = rangesOf(set, source.length);
  assert.equal(set.size, 2, '两行引用要两条 line 装饰，不是一条');
  assert.deepEqual(ranges.map((range) => range.from), [0, 4]);
  for (const range of ranges) {
    assert.equal(range.from, range.to, 'line 装饰是零长区间');
    assert.equal(classAt(range), 'cm-md-blockquote');
  }
});

test('line 形态：三行引用拆成三条（不是两条）', () => {
  const source = '> a\n> b\n> c\n';
  const set = build(source, [{ from: 0, to: 11, kind: 'blockquote' }], stubPort());
  assert.deepEqual(
    rangesOf(set, source.length).map((range) => range.from),
    [0, 4, 8],
  );
});

test('line 形态：标题带上 data-md-level（作为 attributes 字段，不是顶层键）', () => {
  const source = '## a\n';
  const set = build(source, [{ from: 0, to: 4, kind: 'heading' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.equal(classAt(range), 'cm-md-heading');
  // ⚠️ 这一条是"attributes 要作为字段"的机器判据。展开成顶层键的话
  // `data-md-level` 会变成一个 CM 不认识也不报错的额外键 ⇒ 六档标题一样大。
  assert.deepEqual(range?.spec.attributes, { 'data-md-level': '2' });
  assert.equal(range?.spec['data-md-level'], undefined, '不该有顶层键');
});

test('line 形态：非标题的种类不带 attributes 字段', () => {
  const source = '- a\n';
  const set = build(source, [{ from: 0, to: 3, kind: 'list' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.equal(classAt(range), 'cm-md-list');
  assert.equal(range?.spec.attributes, undefined);
});

test('mark 形态：只加类，区间与计划一致', () => {
  const source = '**bold**\n';
  const set = build(source, [{ from: 0, to: 8, kind: 'strong' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.equal(set.size, 1);
  assert.equal(range?.from, 0);
  assert.equal(range?.to, 8);
  assert.equal(classAt(range), 'cm-md-strong');
  assert.equal(range?.spec.widget, undefined, 'mark 形态不该有 widget');
  assert.equal(range?.spec.block, undefined);
});

test('hide 形态：无 widget 的 replace（只藏，不换）', () => {
  const source = '# hi\n';
  const set = build(source, [{ from: 0, to: 1, kind: 'hide-mark' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.equal(range?.from, 0);
  assert.equal(range?.to, 1);
  assert.equal(range?.spec.widget, undefined);
  assert.equal(classAt(range), undefined, 'hide 形态不用类');
});

test('widget 形态（block-replace）：replace 带 widget 且 block: true', () => {
  const source = '```js\nconst a = 1;\n```\n';
  const end = source.indexOf('```', 5);
  const set = build(source, [{ from: 0, to: end, kind: 'code-fence' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.ok(range?.spec.widget instanceof MarkdownWidget, '要有一个真的 widget');
  assert.equal(range?.spec.block, true, '整块替换类必须带 block');
  assert.equal((range.spec.widget as MarkdownWidget).text, source.slice(0, end));
});

test('widget 形态（行内 task）：不带 block', () => {
  const source = '- [ ] a\n';
  const set = build(source, [{ from: 2, to: 5, kind: 'task' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.ok(range?.spec.widget instanceof MarkdownWidget);
  assert.equal(range?.spec.block, undefined, '行内 widget 不是块级');
});

test('block 由**作用域**决定，不由种类决定', () => {
  const source = 'x';
  const port = stubPort();
  for (const kind of Object.keys(DECORATION_SCOPES) as DecorationKind[]) {
    // ⚠️ 这是一份**取样清单**，不是"widget 种类"的真源（真源是 `mapping.ts` 的
    // `RENDER_MODES`，由 `port.test.ts` 的穷尽性用例钉住）。这里挑的是
    // **作用域各不相同**的三个代表：行内（`task`）与两个块级（其中一个
    // 是 2026-10-09 加入的块级公式）—— 少了任一种，这条用例就只剩一半。
    if (kind !== 'task' && kind !== 'code-fence' && kind !== 'math-block') {
      continue;
    }
    const set = build(source, [{ from: 0, to: 1, kind }], port);
    const [range] = rangesOf(set, source.length);
    const expected = DECORATION_SCOPES[kind] === 'block-replace';
    assert.equal(range?.spec.block === true, expected, kind);
  }
});

test('空计划给空集（不抛）', () => {
  const set = build('x', [], stubPort());
  assert.equal(set.size, 0);
});

test('widget 的 text 是区间里的原文（等长替换时靠它区分）', () => {
  const source = '- [x] a\n';
  const set = build(source, [{ from: 2, to: 5, kind: 'task' }], stubPort());
  const [range] = rangesOf(set, source.length);
  assert.equal((range?.spec.widget as MarkdownWidget).text, '[x]');
});

test('真计划喂进来不抛（归一化 + 拆行 + 排序都对得上）', () => {
  // 端到端一次：把整篇夹具的计划全量翻成 DecorationSet。
  // 这一条的价值在于它同时压到了"块级归一化""拆成每行一条""同 from 多条"三件事，
  // 而它们各自的错误都只在真机上才看得见。
  const source = [
    '# 标题',
    '',
    '> 引用一',
    '> 引用二',
    '',
    '- [ ] 待办',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '| a | b |',
    '| --- | --- |',
    '',
  ].join('\n');
  const plan = planDecorations({
    source,
    root: treeOf(source),
    visibleRanges: fullViewport(source),
    selection: null,
  });
  assert.equal(plan.decorations.length, 11, '夹具该产出 11 条装饰');

  const root = treeOf(source);
  const port = stubPort();
  const set = decorationsFor({ source, root, specs: plan.decorations, port });

  // 11 条里有 4 条是 line 形态（标题 1 行、引用 2 行、列表 1 行、表格 2 行）
  // ⇒ 那 4 条拆成 6 条 ⇒ 11 - 4 + 6 = 13。
  assert.equal(set.size, 13, '拆行之后条数会变多，别把 line 形态当成一条');
  assert.equal(port.calls.length, 0, '⚠️ 端口**不会**在这一步被调用 —— 见下一条');
  // 两类标记刻意不藏（见 `md-editor` 的 `kinds.ts`）：列表标记与表格竖线。
  // 它们出现即说明有人"顺手"加回了 `hide-mark` 映射 —— 而那会让表格整行塌掉。
  for (const text of ['-', '|', '| --- | --- |']) {
    assert.equal(
      plan.decorations.some((spec) => source.slice(spec.from, spec.to) === text),
      false,
      `${text} 不该产生装饰（刻意不藏）`,
    );
  }
});

test('⚠️ widget 的 DOM 是懒造的：`decorationsFor` 不碰端口，`toDOM` 才碰', () => {
  // 这是 CM 的设计（`WidgetType` 的文档原话："delay creating of the DOM structure
  // for a widget until it is needed"）。它有两个后果，都是好的：
  // * 视口外、或者这一帧没被画到的 widget **根本不会造 DOM**；
  // * 于是"端口有没有被调用"**不能**用来断言"计划里有没有 widget" ——
  //   要断言 widget 得看装饰对象本身。
  const source = '```js\nconst a = 1;\n```\n';
  const plan = planDecorations({
    source,
    root: treeOf(source),
    visibleRanges: fullViewport(source),
    selection: null,
  });
  const port = stubPort();
  const set = decorationsFor({ source, root: treeOf(source), specs: plan.decorations, port });
  assert.equal(port.calls.length, 0);

  const widgets = rangesOf(set, source.length)
    .map((range) => range.spec.widget)
    .filter((widget): widget is MarkdownWidget => widget instanceof MarkdownWidget);
  assert.ok(
    widgets.some((widget) => widget.kind === 'code-fence'),
    '围栏该有一个 widget',
  );
  assert.equal(widgets.length, 1, '围栏的标记（```）是 hide，不是 widget');

  // 真去画它时端口才被调用，而且拿到的就是那条装饰里的原文。
  const fence = widgets[0];
  assert.notEqual(fence, undefined);
  fence?.toDOM();
  assert.equal(port.calls.length, 1);
  assert.equal(port.calls[0]?.kind, 'code-fence');
  assert.match(port.calls[0]?.text ?? '', /^```js\nconst a = 1;\n```$/);
  assert.equal(port.calls[0]?.showsSource, false, 'T9a 恒为 false，见 livePreview.ts 的注');
});

// ---------------------------------------------------------------------------
// ⚠️ sort: true 不是保险
// ---------------------------------------------------------------------------

test('⚠️ CM 的排序口径是 from + startSide：同 from 时 line 在前、mark 在后', () => {
  // 实测 6.43.12：line.startSide = -2e8，hide = 499999999，mark = 5e8。
  // 也就是说 `from` 相同的两条装饰，谁在前**由 startSide 决定**，
  // 而 `md-editor` 的 `compareSpecs` 是 `from`/`to`/`kind` —— **不是同一个口径**。
  const line = Decoration.line({ class: 'x' }).range(0);
  const mark = Decoration.mark({ class: 'y' }).range(0, 2);
  const hide = Decoration.replace({}).range(0, 1);

  // 顺序对的：不抛
  assert.equal(Decoration.set([line, mark]).size, 2);
  assert.equal(Decoration.set([line, hide]).size, 2);

  // 顺序反的：**当场抛**。这就是"不传 sort: true"会撞上的东西。
  assert.throws(
    () => Decoration.set([mark, line]),
    /sorted by `from` position and `startSide`/,
  );
  assert.throws(
    () => Decoration.set([hide, line]),
    /sorted by `from` position and `startSide`/,
  );

  // 传了 true 就没事 —— 这也是 `decorationsFor` 里那一句的理由。
  assert.equal(Decoration.set([mark, line], true).size, 2);
  assert.equal(Decoration.set([hide, line], true).size, 2);
});

// ---------------------------------------------------------------------------
// MarkdownWidget
// ---------------------------------------------------------------------------

function makeWidget(input: {
  readonly kind: DecorationKind;
  readonly text: string;
  readonly showsSource: boolean;
  readonly port: WidgetPort;
}): MarkdownWidget {
  return new MarkdownWidget(input);
}

test('eq：键相同且端口相同 → true', () => {
  const port = stubPort();
  const a = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port });
  const b = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port });
  assert.notEqual(a, b, '是两个不同对象');
  assert.equal(a.eq(b), true);
});

test('eq：原文不同 → false（等长替换只有它分得开）', () => {
  const port = stubPort();
  const a = makeWidget({ kind: 'code-fence', text: 'ab', showsSource: false, port });
  const b = makeWidget({ kind: 'code-fence', text: 'cd', showsSource: false, port });
  assert.equal(a.eq(b), false);
});

test('eq：⚠️ showsSource 不同 → false（漏了这一维就是"界面静默不更新"）', () => {
  const port = stubPort();
  const a = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port });
  const b = makeWidget({ kind: 'code-fence', text: 'x', showsSource: true, port });
  assert.equal(a.eq(b), false);
});

test('eq：kind 不同 → false', () => {
  const port = stubPort();
  const a = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port });
  const b = makeWidget({ kind: 'graph-fence', text: 'x', showsSource: false, port });
  assert.equal(a.eq(b), false);
});

test('eq：端口不同 → false（换了渲染引擎必须重画）', () => {
  const a = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port: stubPort() });
  const b = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port: stubPort() });
  assert.equal(a.eq(b), false);
});

test('⚠️ WidgetType.eq 的默认实现返回 false（连同一个对象都不是 true）', () => {
  // 这一条是"为什么必须 override"的机器判据。默认实现**不是** `this === other` ——
  // 所以"忘了 override"的后果是每次都重画（看得见、可复现），而不是静默复用。
  class Plain extends WidgetType {
    override toDOM(): HTMLElement {
      return {} as HTMLElement;
    }
  }
  const plain = new Plain();
  assert.equal(plain.eq(plain), false);
});

test('toDOM 把活交给端口，destroy 取消它', () => {
  const port = stubPort();
  const widget = makeWidget({ kind: 'graph-fence', text: 'graph TD', showsSource: false, port });

  const dom = widget.toDOM();
  assert.equal(port.calls.length, 1);
  assert.deepEqual(port.calls[0], { kind: 'graph-fence', text: 'graph TD', showsSource: false });
  assert.equal((dom as unknown as { kind: string }).kind, 'graph-fence');

  assert.equal(port.cancelCount, 0, '还没销毁，不该取消');
  widget.destroy();
  assert.equal(port.cancelCount, 1, 'destroy 的全部职责就是取消它');
});

test('destroy 调两次只取消一次（幂等）', () => {
  const port = stubPort();
  const widget = makeWidget({ kind: 'code-fence', text: 'x', showsSource: false, port });
  widget.toDOM();
  widget.destroy();
  widget.destroy();
  assert.equal(port.cancelCount, 1);
});

test('端口没挂取消函数时 destroy 不抛', () => {
  const bare: WidgetPort = { create: () => ({}) as unknown as HTMLElement };
  const widget = makeWidget({ kind: 'task', text: '[ ]', showsSource: false, port: bare });
  widget.toDOM();
  assert.doesNotThrow(() => {
    widget.destroy();
  });
});

test('没调 toDOM 就 destroy 也不抛（widget 可能从未被画过）', () => {
  const widget = makeWidget({
    kind: 'task',
    text: '[ ]',
    showsSource: false,
    port: stubPort(),
  });
  assert.doesNotThrow(() => {
    widget.destroy();
  });
});

// ---------------------------------------------------------------------------
// stepLivePreview —— 门控
// ---------------------------------------------------------------------------

const SOURCE = '# 标题\n\n正文\n';

function stepInput(overrides: Partial<LivePreviewStepInput> = {}): LivePreviewStepInput {
  return {
    source: SOURCE,
    root: treeOf(SOURCE),
    visibleRanges: fullViewport(SOURCE),
    selection: null,
    pointerDown: false,
    ...overrides,
  };
}

test('第一次：计划变了 → 派发', () => {
  const port = stubPort();
  const step = stepLivePreview(initialGateState(), stepInput(), port);
  assert.notEqual(step.dispatch, null);
  assert.ok(step.plan.decorations.length > 0);
  assert.deepEqual(step.gate.applied, step.plan);
  assert.equal(step.gate.pending, null);
});

test('same-length disk edits rebuild changed widgets and keep identical mapped decorations', () => {
  const port = stubPort();
  const input = (n: number) => {
    const source = `\`\`\`js\nconst n = ${n};\n\`\`\`\n`;
    return stepInput({ source, root: treeOf(source), visibleRanges: fullViewport(source) });
  };
  const initial = stepLivePreview(initialGateState(), input(42), port);
  assert.ok(initial.dispatch);
  const changed = { ...input(73), mappedDecorations: initial.dispatch };
  const held = stepLivePreview(initial.gate, { ...changed, pointerDown: true }, port);
  assert.equal(held.dispatch, null);
  const refreshed = stepLivePreview(held.gate, changed, port);
  assert.ok(refreshed.dispatch);
  assert.match(refreshed.dispatch.iter().value?.spec.widget.text, /const n = 73/);
  assert.equal(stepLivePreview(refreshed.gate, {
    ...changed, mappedDecorations: refreshed.dispatch,
  }, port).dispatch, null);
});

test('第二次同样的输入 → 不派发（窄失效在接线层的落点）', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const second = stepLivePreview(first.gate, stepInput(), port);
  assert.equal(second.dispatch, null, '算出来一模一样，不该重建 viewState');
  assert.ok(second.plan.decorations.length > 0, '但计划本身照常算出来（测试要看它）');
});

test('光标移进标题 → 计划变了 → 派发', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const second = stepLivePreview(
    first.gate,
    stepInput({ selection: { from: 1, to: 1 } }),
    port,
  );
  assert.notEqual(second.dispatch, null);
});

test('⚠️ 鼠标按着时计划变了也不派发，挂起', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const second = stepLivePreview(
    first.gate,
    stepInput({ selection: { from: 1, to: 1 }, pointerDown: true }),
    port,
  );
  assert.equal(second.dispatch, null, '按着鼠标时重建会让选区的另一端跳');
  assert.notEqual(second.gate.pending, null, '挂起的那份要留着');
  assert.deepEqual(second.gate.applied, first.gate.applied, '已应用的那份不动');
});

test('松手 → 应用挂起的那份并派发', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const held = stepLivePreview(
    first.gate,
    stepInput({ selection: { from: 1, to: 1 }, pointerDown: true }),
    port,
  );
  const released = stepLivePreview(
    held.gate,
    stepInput({ selection: { from: 1, to: 1 } }),
    port,
  );
  assert.notEqual(released.dispatch, null);
  assert.equal(released.gate.pending, null);
  assert.deepEqual(released.gate.applied, released.plan);
});

test('⚠️ 按着鼠标期间计划又变回已应用的那份 → 挂起的被丢掉', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const held = stepLivePreview(
    first.gate,
    stepInput({ selection: { from: 1, to: 1 }, pointerDown: true }),
    port,
  );
  assert.notEqual(held.gate.pending, null);
  // 计划变回去了（文档改回去 / 光标移回来）—— 挂起的那份已经过期。
  const back = stepLivePreview(held.gate, stepInput({ pointerDown: true }), port);
  assert.equal(back.gate.pending, null, '不丢掉的话，松手时会先闪一次过期的样子');
  assert.equal(back.dispatch, null);
});

test('返回的 plan 恒为这一帧算出来的那份（即使没派发）', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const second = stepLivePreview(
    first.gate,
    stepInput({ selection: { from: 1, to: 1 }, pointerDown: true }),
    port,
  );
  assert.equal(second.dispatch, null);
  assert.deepEqual(second.plan, planDecorations({
    source: SOURCE,
    root: treeOf(SOURCE),
    visibleRanges: fullViewport(SOURCE),
    selection: { from: 1, to: 1 },
  }));
});

test('不修改传进来的门控状态（纯函数）', () => {
  const port = stubPort();
  const gate: GateState = initialGateState();
  const snapshot = JSON.stringify(gate);
  stepLivePreview(gate, stepInput(), port);
  assert.equal(JSON.stringify(gate), snapshot);
});

test('视口为空 → 计划为空 → 第一次也不派发', () => {
  // `visibleRanges: []` 是"什么都不在视口里"。此时计划是空集，
  // 而门控的初值 `applied` 也是空集 ⇒ 没什么可派的。
  const port = stubPort();
  const step = stepLivePreview(initialGateState(), stepInput({ visibleRanges: [] }), port);
  assert.equal(step.plan.decorations.length, 0);
  assert.equal(step.dispatch, null);
});

test('视口为空 → 视口恢复：会派发（空集不会把已有装饰"卡住"）', () => {
  const port = stubPort();
  const first = stepLivePreview(initialGateState(), stepInput(), port);
  const empty = stepLivePreview(first.gate, stepInput({ visibleRanges: [] }), port);
  assert.notEqual(empty.dispatch, null, '切到空视口也要派发（把装饰清掉）');
  const restored = stepLivePreview(empty.gate, stepInput(), port);
  assert.notEqual(restored.dispatch, null, '恢复视口要再派一次');
});

// ---------------------------------------------------------------------------
// livePreviewStateField
// ---------------------------------------------------------------------------

test('field 的初值是空集', () => {
  assert.equal(decorationsOf(docState('x')).size, 0);
});

test('state 里没有这个 field 时读装饰得到空集（不是抛）', () => {
  // 比如在别处临时造一个不带编辑态扩展的 state。抛的话，
  // "在哪种 state 上能读"就成了一条隐式契约。
  const bare = EditorState.create({ doc: 'x' });
  assert.equal(decorationsOf(bare).size, 0);
});

test('派发 effect → field 的值就是那份 set', () => {
  const source = '# hi\n';
  const set = build(source, [{ from: 0, to: 4, kind: 'heading' }], stubPort());
  const state = docState(source);
  const next = state.update({ effects: setLivePreviewDecorations.of(set) }).state;
  assert.equal(decorationsOf(next).size, set.size);
  assert.deepEqual(
    rangesOf(decorationsOf(next), source.length).map((range) => classAt(range)),
    ['cm-md-heading'],
  );
});

test('effect 覆盖旧值（不是叠加）', () => {
  const source = '# hi\n';
  const state = docState(source);
  const first = state.update({
    effects: setLivePreviewDecorations.of(
      build(source, [{ from: 0, to: 4, kind: 'heading' }], stubPort()),
    ),
  }).state;
  assert.equal(decorationsOf(first).size, 1);
  const second = first.update({
    effects: setLivePreviewDecorations.of(
      build(source, [{ from: 5, to: 6, kind: 'hide-mark' }], stubPort()),
    ),
  }).state;
  assert.equal(decorationsOf(second).size, 1, '上一份要整个换掉');
  assert.equal(classAt(rangesOf(decorationsOf(second), source.length)[0] ?? { from: 0, to: 0, spec: {} }), undefined);
});

test('⚠️ 没有 effect 的改动会让装饰跟着 map（不会停在旧偏移上）', () => {
  const source = '# a\n\n> b\n';
  const set = build(
    source,
    [
      { from: 0, to: 3, kind: 'heading' },
      { from: 0, to: 1, kind: 'hide-mark' },
      { from: 5, to: 8, kind: 'blockquote' },
      { from: 5, to: 6, kind: 'hide-mark' },
    ],
    stubPort(),
  );
  const applied = docState(source).update({
    effects: setLivePreviewDecorations.of(set),
  }).state;
  const before = rangesOf(decorationsOf(applied), source.length);
  assert.deepEqual(before.map((range) => range.from), [0, 0, 5, 5]);

  // 在**装饰之前**插入一个字符：行装饰贴住行首（不动），行内装饰右移一位。
  const inserted = applied.update({ changes: { from: 0, insert: 'X' } }).state;
  const after = rangesOf(decorationsOf(inserted), source.length + 1);
  assert.equal(after.length, before.length, '一条都不该丢');
  assert.deepEqual(after.map((range) => range.from), [0, 1, 6, 6]);
  assert.deepEqual(after.map((range) => range.to), [0, 2, 6, 7]);
});

test('在装饰**之后**改动，装饰一个都不动', () => {
  const source = '# a\n';
  const set = build(source, [{ from: 0, to: 3, kind: 'heading' }], stubPort());
  const applied = docState(source).update({
    effects: setLivePreviewDecorations.of(set),
  }).state;
  const appended = applied.update({ changes: { from: source.length, insert: 'ZZ' } }).state;
  assert.deepEqual(
    rangesOf(decorationsOf(appended), source.length + 2).map((range) => range.from),
    [0],
  );
});

test('装饰覆盖的区间被删掉时那条装饰消失，别的还在', () => {
  const source = '# a\n\n> b\n';
  const set = build(
    source,
    [
      { from: 5, to: 8, kind: 'blockquote' },
      { from: 5, to: 6, kind: 'hide-mark' },
    ],
    stubPort(),
  );
  const applied = docState(source).update({
    effects: setLivePreviewDecorations.of(set),
  }).state;
  assert.equal(decorationsOf(applied).size, 2);
  const deleted = applied.update({ changes: { from: 5, to: 6 } }).state;
  const left = rangesOf(decorationsOf(deleted), source.length - 1);
  assert.equal(left.length, 1);
  assert.equal(classAt(left[0] ?? { from: 0, to: 0, spec: {} }), 'cm-md-blockquote');
});

test('field 可以作为扩展直接给出去（`provide` 已接上）', () => {
  // 这一条只断言"扩展能装进 state"这一半。另一半（红线 1：装饰来源必须是
  // **直接给**的 DecorationSet，不能是函数）在下面"红线 1 的机制"那一节里 ——
  // 它**也能在裸 Node 里断言**，判据是 `state.facet(EditorView.decorations)`。
  const state = EditorState.create({
    doc: 'x',
    extensions: [livePreviewStateField],
  });
  assert.equal(decorationsOf(state).size, 0);
});

// ---------------------------------------------------------------------------
// ⚠️ 红线 1 的机制（裸 Node 可断言）
// ---------------------------------------------------------------------------

/**
 * 读一份 state 里每个装饰来源**解析出来的类型**。
 *
 * `'dynamic'` = 那一项是函数 —— CM 的 `updateDeco` 用 `typeof d == "function"`
 * 判 dynamic，而 dynamic 来源**不许**给块级装饰（抛
 * `Block decorations may not be specified via plugins`）。
 */
function decorationSourceKinds(extensions: readonly Extension[]): string[] {
  const state = EditorState.create({ doc: 'x', extensions: [...extensions] });
  return state.facet(EditorView.decorations).map((value) =>
    typeof value === 'function' ? 'dynamic' : 'set',
  );
}

test('夹具自检：`of(view => …)` 的值是函数，`from` / `compute` 的不是', () => {
  // 没有这一条，下面两条"本项目的来源不是函数"会因为**错误的原因**通过 ——
  // 比如 `decorationSourceKinds` 写错、或者 facet 读出来恒为空数组。
  const viaFrom = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update: (value) => value,
    provide: (field) => EditorView.decorations.from(field),
  });
  const viaCompute = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update: (value) => value,
    provide: (field) =>
      EditorView.decorations.compute([field], (state) => state.field(field)),
  });

  assert.deepEqual(decorationSourceKinds([viaFrom]), ['set']);
  assert.deepEqual(decorationSourceKinds([viaCompute]), ['set']);
  assert.deepEqual(
    decorationSourceKinds([EditorView.decorations.of(() => Decoration.none)]),
    ['dynamic'],
  );
  // `ViewPlugin` 的 `spec.decorations` 内部走的就是 `decorations.of(view => …)`
  // —— 这才是红线 1 的**触发点**，不是 `compute`。
  assert.deepEqual(
    decorationSourceKinds([
      ViewPlugin.fromClass(
        class {
          get decorations(): DecorationSet {
            return Decoration.none;
          }
        },
        { decorations: (value) => value.decorations },
      ),
    ]),
    ['dynamic'],
  );
});

test('⚠️ 红线 1：承载装饰的 field 给出来的是 DecorationSet，不是函数', () => {
  const state = EditorState.create({
    doc: 'x',
    extensions: [livePreviewStateField],
  });
  const values = state.facet(EditorView.decorations);
  assert.equal(values.length, 1, 'field 该贡献恰好一个装饰来源');
  assert.equal(
    typeof values[0],
    'object',
    '装饰来源成了函数 ⇒ 块级装饰（代码围栏的 widget）会被 RangeError 拒掉',
  );
});

test('⚠️ 红线 1：协调者一个装饰来源都不贡献（它只派发 StateEffect）', () => {
  const state = EditorState.create({
    doc: 'x',
    extensions: [createLivePreviewCoordinator({ port: stubPort() })],
  });
  assert.equal(
    state.facet(EditorView.decorations).length,
    0,
    'ViewPlugin 一旦自己给装饰就落在 spec.decorations 那条路上 ⇒ 块级装饰会被拒',
  );
});

// ---------------------------------------------------------------------------
// 视口裁剪（接线层不要把它绕过去）
// ---------------------------------------------------------------------------

test('视口外的构造不产出装饰（剪枝在接线层仍然生效）', () => {
  const source = '# a\n\n\n\n\n\n\n\n\n\n# b\n';
  const port = stubPort();
  const visible: SourceRange[] = [{ from: 0, to: 3 }];
  const step = stepLivePreview(
    initialGateState(),
    stepInput({ source, root: treeOf(source), visibleRanges: visible }),
    port,
  );
  const plan = planDecorations({
    source,
    root: treeOf(source),
    visibleRanges: visible,
    selection: null,
  });
  assert.deepEqual(step.plan, plan);
  // 视口里只有第一个标题 —— 第二个标题的 `#` 不该出现。
  assert.equal(plan.decorations.some((spec) => spec.from > 3), false);
});
