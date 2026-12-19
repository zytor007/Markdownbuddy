import { editorSource } from './textMirror.ts';
/**
 * 编辑态实时渲染的 **CodeMirror 接线层**。`docs/02` §4.3 的两级结构在这里落地。
 *
 * ## 红线 1（本批第一条，违反会崩）
 *
 * > ⚠️ **块级装饰不得由 ViewPlugin 提供**，否则抛
 * > `RangeError: Block decorations may not be specified via plugins`。
 *
 * 判据在 `@codemirror/view` 的实现里是这一句（6.43.12 实测）：
 *
 * ```js
 * let allDeco = this.view.state.facet(decorations).map(d => {
 *     let dynamic = this.dynamicDecorationMap[i++] = typeof d == "function";
 *     return dynamic ? d(this.view) : d;
 * });
 * ```
 *
 * 也就是说判据是"这个 facet 输入**解析出来是不是函数**"（CM 文档原话：装饰可以
 * "directly, or via a function that takes an editor view"，而**只有直接给的那些**
 * 才允许影响竖直版式）。两种来源的实测结果（6.43.12，见 `livePreview.test.ts`
 * 里那三条"红线 1 的机制"用例）：
 *
 * | 装饰来源 | facet 里的值 | dynamic | 块级装饰 |
 * |---|---|---|---|
 * | `StateField` + `provide: (f) => EditorView.decorations.from(f)` | `DecorationSet` | 否 | **合法** |
 * | `EditorView.decorations.compute([f], …)` | `DecorationSet` | 否 | 合法 |
 * | `ViewPlugin` 的 `spec.decorations`（内部走 `decorations.of(view => …)`） | **函数** | **是** | ❌ 抛 `RangeError` |
 * | `EditorView.decorations.of(view => …)` | **函数** | **是** | ❌ 抛 `RangeError` |
 *
 * ⚠️ **`compute` 不是被禁的那条路** —— 这条曾经在本文件里写错过。`Facet.from(field)`
 * 的实现**就是** `compute([field], state => state.field(field))`（`@codemirror/state`
 * 的 `Facet.from`，6.7.5 实测），两者解析出来都是 `DecorationSet`。真正被禁的是
 * `decorations.of(view => …)` 那一条，而 `ViewPlugin` 的 `spec.decorations` 恰好
 * 就是它。写错这个理由的代价很具体：下一个人会以为"不能用 `compute`"，
 * 而那个结论是错的（他会去绕一条本来没问题的路，同时**漏掉真正危险的那条**）。
 *
 * 所以本文件是两级：
 *
 * ```
 * livePreviewStateField     StateField      ← 真正承载 DecorationSet（含块级）
 *         ▲
 *         │ EditorView.decorations.from(field)
 *         │
 * livePreviewCoordinator    ViewPlugin      ← 只算差量、只派发
 * ```
 *
 * **派发必须异步**：在 `ViewPlugin.update` 里同步 `dispatch` 会立刻触发下一轮
 * `update` ⇒ 循环。这里用 `queueMicrotask`（同帧内落地，比 rAF 少一帧延迟）。
 *
 * ## 三条"能在裸 Node 里断言"的边界
 *
 * `new EditorView` 在裸 Node 里造不出来（`document is not defined`），但
 * `EditorState` / `StateField` / `StateEffect` / `Decoration.set` / `map(tr.changes)`
 * **全都能**（本轮实测）。所以本文件刻意切成三块：
 *
 * | 导出 | 能不能裸 Node 测 | 测什么 |
 * |---|---|---|
 * | `decorationsFor` | ✅ | 计划 → `DecorationSet` 的**映射**（每种形态落在哪种装饰上） |
 * | `MarkdownWidget` | ✅ | `eq()` 的五个维度 + `destroy()` 真的取消异步活 |
 * | `stepLivePreview` | ✅ | **决策**：要不要重算、要不要派发、门控状态怎么变 |
 * | `livePreviewStateField` | ✅ | StateEffect 进、DecorationSet 出；文档改动时 `map` |
 * | `livePreviewCoordinator` | ❌ 真 DOM | 只剩"从 view 取数 + 听指针 + 异步派发"这一层壳 |
 *
 * 这条切法是 `docs/02` §4.3 那条纪律的落点：**判据先纯数据、后接线**。
 * 而"壳"那一层也有它自己的静默故障 —— 见 `createLivePreviewCoordinator` 的注
 * （鼠标冻结守卫第一版就是"判据全绿但没人填 `pointerDown`"）。
 */

import {
  type DecorationKind,
  type DecorationPlan,
  type DecorationSpec,
  type GateState,
  type SourceRange,
  type SyntaxNode,
  decorationScopeOf,
  fromLezerTree,
  initialGateState,
  lineStartsIn,
  planDecorations,
  planGate,
  plansEqual,
  widgetKey,
  type TreeLikeNode,
} from '@markdownbuddy/md-editor';
import { syntaxTree } from '@codemirror/language';
import {
  type EditorState,
  type Extension,
  type Range,
  RangeSet,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

import { classOf, lineAttributesFor, renderModeOf } from './mapping.ts';
import { PLAN_INJECTIONS } from './plan-injections.ts';

/**
 * `EditorState` → 中性语法树。**唯一**需要 `@codemirror/language` 的地方。
 *
 * 拆出来是因为它是"两套世界之间那一道缝"：CM 的 Lezer 树与 `md-editor` 的中性形状。
 * 这道缝只有一次遍历（`md-editor` 的 `fromLezerTree`），而它的正确性由
 * 那个包的 `adapt.test.ts` 用**真语法树**守着（含"**不读** `children`"那条）。
 */
export function fromEditorState(state: EditorState): SyntaxNode {
  return fromLezerTree(syntaxTree(state).topNode as unknown as TreeLikeNode);
}

// ---------------------------------------------------------------------------
// widget
// ---------------------------------------------------------------------------

/**
 * 一个 widget 的 DOM 构造器。**注入**，与 `md-render` 的适配器同一个立场：
 * 这一层不认识 mermaid / Prism / 文件系统，它只要"给我 DOM"。
 */
export interface WidgetPort {
  /**
   * 造 DOM。**必须同步、且不许做异步活**（异步的活由 widget 自己在
   * `toDOM` 之后起，并在 `destroy` 里取消 —— 见 `MarkdownWidget`）。
   */
  create(input: {
    readonly kind: DecorationKind;
    readonly text: string;
    readonly showsSource: boolean;
  }): HTMLElement;
}

/**
 * 编辑态的 widget。
 *
 * ## `eq()` —— 这个类的**全部**意义
 *
 * `WidgetType.eq()` 的默认实现**返回 `false`**（实测，不是 `this === other`）。
 * 两个方向各有一种坏法，而且**方向相反**：
 *
 * * **不 override** ⇒ 每次都重画。看得见（卡顿），不静默。
 * * **override 写错** ⇒ 该重画时不重画 ⇒ **界面静默不更新**。
 *   最典型的是漏了"要不要显源码"这一维：光标进出时 `eq()` 返回 `true`，
 *   CM 认为"可以复用"，于是那一段永远停在旧样子。
 *
 * 所以这里**不自己比字段**，而是比 `md-editor` 的 `widgetKey(...)` ——
 * 那个函数在纯数据层，有它自己的用例（含"三元组两两不同 → 键两两不同"的碰撞扫描）。
 * 两个地方各写一份"什么算相等"的话，两边会一起错。
 *
 * ## `destroy()` —— **不是空实现**
 *
 * 它有一个具体职责：**取消 `toDOM` 里起的异步活**。今天两个 widget 都是同步造 DOM，
 * 所以 `cancel` 是 `null`；但"引擎没接上时先显示源码、接上之后换掉"这条路
 * （图围栏）一定会用到它，而 `destroy` 留空的话，那个引擎的活会在 widget
 * 已经被移除之后才回来，往一个脱离文档的节点上写东西 —— 那是内存泄漏，
 * 而且**不报错**。
 *
 * 工作约定 21 那条（"先问 `destroy` 是不是空实现"）问的就是这个：
 * 空实现等于没实现，但它看起来像实现了。
 */
export class MarkdownWidget extends WidgetType {
  readonly kind: DecorationKind;
  readonly text: string;
  readonly showsSource: boolean;
  readonly port: WidgetPort;
  /** 预先算好：`eq()` 每次都被调，别在里面拼字符串。 */
  readonly key: string;
  private cancel: (() => void) | null = null;

  constructor(input: {
    readonly kind: DecorationKind;
    readonly text: string;
    readonly showsSource: boolean;
    readonly port: WidgetPort;
  }) {
    super();
    this.kind = input.kind;
    this.text = input.text;
    this.showsSource = input.showsSource;
    this.port = input.port;
    this.key = widgetKey({
      kind: input.kind,
      text: input.text,
      showsSource: input.showsSource,
    });
  }

  override eq(other: MarkdownWidget): boolean {
    // `port` 也要比：同一个键、不同的渲染端口时**必须**重画，
    // 否则换了引擎界面不动（又是同一个静默故障）。
    return this.key === other.key && this.port === other.port;
  }

  override toDOM(): HTMLElement {
    const dom = this.port.create({
      kind: this.kind,
      text: this.text,
      showsSource: this.showsSource,
    });
    // 端口可以往 `dom` 上挂一个取消函数（异步活的句柄）。挂了就由 `destroy` 负责调。
    const cancel = (dom as { __cancel?: () => void }).__cancel;
    if (typeof cancel === 'function') {
      this.cancel = cancel;
    }
    return dom;
  }

  override destroy(): void {
    this.cancel?.();
    this.cancel = null;
  }
}

// ---------------------------------------------------------------------------
// 计划 → DecorationSet
// ---------------------------------------------------------------------------

/** 取区间里的原文。widget 要它（`widgetKey` 的 `text` 维度靠它区分等长替换）。 */
function textOf(source: string, spec: DecorationSpec): string {
  return source.slice(spec.from, spec.to);
}

export interface DecorationInput {
  readonly source: string;
  readonly root: SyntaxNode;
  readonly specs: readonly DecorationSpec[];
  readonly port: WidgetPort;
}

/**
 * 把装饰计划翻成 `DecorationSet`。**这一步是纯算术 + CM 的装饰构造，没有 view。**
 *
 * ## 四种形态各自落到哪个 CM 装饰上（表在 `mapping.ts`）
 *
 * * `line` → `Decoration.line({ class, attributes }).range(行首)` ——
 *   ⚠️ **一条计划里的块级装饰是一整段**（一个三行的引用是一条 `blockquote[from,to)`），
 *   而 `Decoration.line` 一次只作用于一行 ⇒ 用 `lineStartsIn` 拆成每行一条。
 *   拆分的判据在 `md-editor` 的 `lines.test.ts` 里（含"不含末尾幻影空行"）。
 * * `mark` → `Decoration.mark({ class }).range(from, to)`
 * * `hide` → `Decoration.replace({}).range(from, to)`（无 widget，只藏）
 * * `widget` → `Decoration.replace({ widget, block }).range(from, to)`；
 *   `block` 由**作用域**决定（`block-replace` ⇒ `block: true`），不由种类决定 ——
 *   这样将来把某个种类在两类之间搬家时，不用同时改两处。
 *
 * ## ⚠️ `sort: true` 是必须的，不是保险
 *
 * `Decoration.set` 的第二个参数是"帮我排一下"。**必须传 `true`**：CM 要求的顺序是
 * `from` + `startSide`，而 `md-editor` 的 `compareSpecs` 是 `from`/`to`/`kind` ——
 * **不是同一个口径**。不传的话，同 `from` 的两条装饰（标题：`line[0]` 与
 * `hide-mark[0,1)`）会当场抛
 * `Ranges must be added sorted by from position and startSide`。
 */
export function decorationsFor(input: DecorationInput): DecorationSet {
  const { source, root, specs, port } = input;
  const ranges: Range<Decoration>[] = [];

  for (const spec of specs) {
    const mode = renderModeOf(spec.kind);

    if (mode === 'line') {
      const attributes = lineAttributesFor(spec.kind, root, source, spec.from);
      // ⚠️ `attributes` 要作为**字段**传，不能展开成顶层键。
      // `LineDecorationSpec` 有 `[other: string]: any` 索引签名（实测 6.43.12）——
      // 展开的话 `{'data-md-level': '1'}` 会变成一个 CM **不认识也**不报错的额外键，
      // 于是六档标题全长一样，而 `tsc` 与运行时都不出声。
      const lineSpec = {
        class: attributes.class,
        ...(Object.keys(attributes.attributes).length > 0
          ? { attributes: attributes.attributes }
          : {}),
      };
      for (const start of lineStartsIn(source, spec)) {
        ranges.push(Decoration.line(lineSpec).range(start));
      }
      continue;
    }

    if (mode === 'hide') {
      ranges.push(Decoration.replace({}).range(spec.from, spec.to));
      continue;
    }

    if (mode === 'mark') {
      const className = classOf(spec.kind);
      if (className === null) {
        throw new Error(`${spec.kind} 是 mark 形态却没有类 —— 两张表分叉了`);
      }
      ranges.push(Decoration.mark({ class: className }).range(spec.from, spec.to));
      continue;
    }

    // widget
    const block = decorationScopeOf(spec.kind) === 'block-replace';
    ranges.push(
      Decoration.replace({
        ...(block ? { block: true } : {}),
        widget: new MarkdownWidget({
          kind: spec.kind,
          text: textOf(source, spec),
          // T9a 恒为 `false`：光标进到 widget 覆盖的区间里时，那条装饰会被
          // **跳过**（见 `md-editor` 的 `plan.ts`），根本不会建 widget。
          // T9c 的表格 widget 是这一维的**第一个真生产者**（光标在单元格里时
          // 它渲染可编辑形态，而不是被跳过）—— 到那时它才取 `true`。
          showsSource: false,
          port,
        }),
      }).range(spec.from, spec.to),
    );
  }

  return Decoration.set(ranges, true);
}

// ---------------------------------------------------------------------------
// 决策（裸 Node 可测）
// ---------------------------------------------------------------------------

export interface LivePreviewStepInput {
  readonly source: string;
  readonly root: SyntaxNode;
  readonly visibleRanges: readonly SourceRange[];
  readonly selection: SourceRange | null;
  /** 鼠标是否按着（§4.3 约束④ 的鼠标冻结守卫）。 */
  readonly pointerDown: boolean;
  /** Current field after a document edit mapped (or removed) previous decorations. */
  readonly mappedDecorations?: DecorationSet;
}

export interface LivePreviewStep {
  /** 新的门控状态。调用方要**存回去**（它是唯一的状态）。 */
  readonly gate: GateState;
  /**
   * 要派发的那份 `DecorationSet`。`null` = **这一帧什么都不用做**。
   *
   * §4.3 约束③：区间计划和当前文档的装饰都没变就不派发，
   * 于是 CM 连一次 `viewState` 重建都不会做。判据用 `plansEqual`（逐项比较），
   * 不用"条数相等" —— 后者会把"改了一处、条数没变"误判成没变。
   */
  readonly dispatch: DecorationSet | null;
  /** 这一帧算出来的计划。测试要看它（比如"光标移动时计划变了但没派发"）。 */
  readonly plan: DecorationPlan;
}

/**
 * 一帧的决策：算计划 → 过门控 → 决定要不要派发。
 *
 * **纯函数**（除了 `Decoration.set` 这个纯构造）。把它从 `ViewPlugin` 里抽出来，
 * "鼠标按着时不派发"这类判据才能在裸 Node 里断言 —— 否则它只能靠真机拖选来验。
 */
export function stepLivePreview(
  gate: GateState,
  input: LivePreviewStepInput,
  port: WidgetPort,
): LivePreviewStep {
  const plan = planDecorations({
    source: input.source,
    root: input.root,
    visibleRanges: input.visibleRanges,
    selection: input.selection,
    // 注入面**只有一份真源**（`plan-injections.ts`）。审计那一侧
    // （`audit/observe.ts`）用的是**同一个常量** —— 两处各写一份的话，
    // 矩阵（以及 `docs/07`）说的编辑态行为与真机上的不是一回事，而两边都会绿。
    ...PLAN_INJECTIONS,
  });

  const next = planGate(gate, plan, input.pointerDown);
  const applied = next.applied;

  // Equal source ranges can contain new text after a same-length replacement.
  if (input.pointerDown || (!input.mappedDecorations && plansEqual(gate.applied, applied))) {
    return { gate: next, dispatch: null, plan };
  }
  const decorations = decorationsFor({
    source: input.source, root: input.root, specs: applied.decorations, port,
  });
  const unchanged = input.mappedDecorations && RangeSet.eq([input.mappedDecorations], [decorations]);
  return { gate: next, dispatch: unchanged ? null : decorations, plan };
}

// ---------------------------------------------------------------------------
// StateField / StateEffect（裸 Node 可测）
// ---------------------------------------------------------------------------

/**
 * 把一份 `DecorationSet` 放进 field。**唯一**的写入路径。
 *
 * 载荷直接是 `DecorationSet` 而不是"计划 + 源码 + 树"：field 只该是个容器，
 * 让它自己去算装饰等于把决策塞回 StateField，而那部分就测不了了。
 */
export const setLivePreviewDecorations = StateEffect.define<DecorationSet>();

/**
 * 承载装饰集的 StateField。
 *
 * 没有 effect 时走 `value.map(tr.changes)` —— 文档改动会让已应用的装饰区间
 * **跟着挪**（CM 的 `RangeSet.map` 负责）。这一步不能省：省了的话，
 * 在 coordinator 重算之前（异步，至少一个 microtask）所有装饰都停在旧偏移上，
 * 那**一帧**里光标底下的装饰是错的。
 */
export const livePreviewStateField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setLivePreviewDecorations)) {
        return effect.value;
      }
    }
    return value.map(tr.changes);
  },
  // ⚠️ 这一行是红线 1 的落点：`from(field)` 的值是**一个 DecorationSet**，
  // 不是函数 ⇒ CM 不会把它当 dynamic ⇒ 块级装饰合法。
  // 真正会抛的是 `EditorView.decorations.of(view => …)`（`ViewPlugin` 的
  // `spec.decorations` 走的就是它）—— **不是** `compute(...)`，见文件头注那张表。
  provide: (field) => EditorView.decorations.from(field),
});

/** 读当前装饰集。测试与协调者都用它。 */
export function decorationsOf(state: EditorState): DecorationSet {
  return state.field(livePreviewStateField, false) ?? Decoration.none;
}

/** CM excludes replacement widgets from visibleRanges. Keep their source in
 * the plan while they are on screen, preserving gaps for folds and long lines. */
export function previewSourceRanges(
  visible: readonly SourceRange[],
  viewport: SourceRange,
  applied: DecorationSet,
): readonly SourceRange[] {
  const replacements: SourceRange[] = [];
  applied.between(viewport.from, viewport.to, (from, to, decoration) => {
    const start = Math.max(from, viewport.from);
    const end = Math.min(to, viewport.to);
    if (decoration.point && start < end) replacements.push({ from: start, to: end });
  });
  if (replacements.length === 0) return visible;

  const merged: SourceRange[] = [];
  for (const range of [...visible, ...replacements].sort((a, b) => a.from - b.from)) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) {
      merged[merged.length - 1] = { from: last.from, to: Math.max(last.to, range.to) };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// 协调者（ViewPlugin —— 唯一需要真 DOM 的一层）
// ---------------------------------------------------------------------------

/**
 * 协调者。**只做三件事**：从 view 取数、调 `stepLivePreview`、异步派发。
 *
 * 它**不**算装饰、**不**做决策 —— 那两件都在上面那两个可测函数里。
 * 这样这一层剩下的是"什么时候触发"，而"什么时候触发"错了的症状是
 * "偶尔晚一帧"（看得见、可复现），不是"某个区间算错了"（静默）。
 *
 * ## 鼠标冻结守卫的状态由**它自己**跟踪
 *
 * ⚠️ 第一版把"鼠标是否按着"写成读 `view.dom` 上一个 `cm-md-pointer-down` 类，
 * 指望别人去加。**那个类没有任何地方加** —— 于是守卫永远不会生效，而
 * `planGate` 的纯数据用例全绿（它们直接传 `pointerDown`，不经过这条路）。
 * 这正是"判据全绿但功能没接上"的典型：`planGate` 测的是**决策**，
 * 而"谁把 `pointerDown` 填对"是接线的事，没人测。
 *
 * 所以改成协调者自己听事件。三个细节都不是可选的：
 *
 * * `pointerup` / `pointercancel` 挂在 **`window`** 上（`capture: true`）：
 *   指针常常在编辑器**外面**松开（拖选到边缘、拖出窗口），
 *   挂在 `view.dom` 上会收不到 —— 症状是"鼠标早就松了，装饰还冻着，
 *   直到下一次点击才刷新"。
 * * 松手时要 **`schedule()` 一次**：如果这一按一松没有产生任何 `update`
 *   （按着不动就松开），`update` 不会来，挂起的那份计划就永远等在那儿。
 * * `destroy` 里要**摘掉监听**：ViewPlugin 会被重建（换文档、重配扩展），
 *   不摘就是每重建一次多一组监听 —— 内存泄漏，且**不报错**。
 */
export function createLivePreviewCoordinator(options: {
  readonly port: WidgetPort;
  /**
   * 鼠标是否按着。**留了口子**是为了替换/检查这一路 —— 默认实现（`undefined`）
   * 用协调者自己听来的状态，见上面那段。
   */
  readonly isPointerDown?: (view: EditorView) => boolean;
}): Extension {
  const probePointer = options.isPointerDown ?? null;

  return ViewPlugin.fromClass(
    class {
      private gate: GateState = initialGateState();
      private scheduled = false;
      private destroyed = false;
      private documentChanged = false;
      /** 自己听来的"鼠标是否按着"。 */
      private pointerDown = false;
      /**
       * ⚠️ 写成显式字段赋值，**不用参数属性**（`constructor(readonly view: EditorView)`）。
       * 参数属性不是"类型语法"，它带运行时语义（生成 `this.view = view`），
       * 所以 Node 的 strip-only TS 会当场拒绝：
       * `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`。本包的 `tsconfig` 开了
       * `erasableSyntaxOnly`，同一个约束在编译期也成立 —— 两处口径一致，
       * 所以这里怎么写都能被拦住，但**测试是先跑的那道**（`node --test` 不编译）。
       */
      readonly view: EditorView;

      private readonly onPointerDown = (): void => {
        this.pointerDown = true;
      };

      private readonly onPointerUp = (): void => {
        if (!this.pointerDown) {
          return;
        }
        this.pointerDown = false;
        // 松手可能没带来任何 update（按着不动就松开）—— 挂起的那份要在这里落地。
        this.schedule();
      };

      constructor(view: EditorView) {
        this.view = view;
        view.dom.addEventListener('pointerdown', this.onPointerDown, true);
        window.addEventListener('pointerup', this.onPointerUp, true);
        window.addEventListener('pointercancel', this.onPointerUp, true);
        // A mode change constructs this plugin inside an EditorView update.
        // Dispatch the first decoration set after that transaction finishes.
        this.schedule();
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) this.documentChanged = true;
        if (
          !update.docChanged &&
          !update.viewportChanged &&
          !update.selectionSet &&
          !update.focusChanged
        ) {
          return;
        }
        this.schedule();
      }

      /**
       * 异步派发。**同步派发会循环**：`dispatch` ⇒ 立刻一次 `update` ⇒ 再 `dispatch`。
       *
       * 同一帧里连来多个 update 时只排一次（`scheduled` 那个闸）——
       * 一帧里算三遍计划是白烧 CPU，而结果只跟**最后一份**输入有关。
       */
      private schedule(): void {
        if (this.scheduled || this.destroyed) {
          return;
        }
        this.scheduled = true;
        queueMicrotask(() => {
          this.scheduled = false;
          if (!this.destroyed) {
            this.apply();
          }
        });
      }

      private apply(): void {
        const pointerDown =
          probePointer === null ? this.pointerDown : probePointer(this.view);
        const main = this.view.state.selection.main;
        const current = decorationsOf(this.view.state);
        const step = stepLivePreview(
          this.gate,
          {
            source: editorSource(this.view),
            // ⚠️ `syntaxTree(state)` 拿到的是 Lezer 树，`md-editor` 不认识它 ——
            // 转换在 `adapt.ts` 的 `fromLezerTree` 里（只走 firstChild/nextSibling）。
            root: fromEditorState(this.view.state),
            visibleRanges: previewSourceRanges(
              this.view.visibleRanges, this.view.viewport, current,
            ),
            selection: { from: main.from, to: main.to },
            pointerDown,
            ...(this.documentChanged ? { mappedDecorations: current } : {}),
          },
          options.port,
        );
        this.gate = step.gate;
        if (!pointerDown) this.documentChanged = false;
        if (step.dispatch !== null) {
          this.view.dispatch({ effects: setLivePreviewDecorations.of(step.dispatch) });
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.view.dom.removeEventListener('pointerdown', this.onPointerDown, true);
        window.removeEventListener('pointerup', this.onPointerUp, true);
        window.removeEventListener('pointercancel', this.onPointerUp, true);
      }
    },
  );
}

