/**
 * 编辑态测试的**夹具工厂**：真 `EditorState` + 真语法树 + widget 端口桩。
 *
 * ⚠️ 本文件**不是测试**（`pnpm test` 的 glob 是 `src/` 下所有 `*.test.ts`，
 * 它不匹配），它是给 `mapping.test.ts` 与 `livePreview.test.ts` 共用的那一小撮构造。
 * 与 `reading/test-globals.ts` 同一个立场：**只能有一份真源**（工作约定 7）——
 * 两个测试文件各搭一份 `EditorState`，代价不是"多几行"，是
 * "一个改了、另一个没改"，而症状是**两组用例在测两种不同的环境**。
 *
 * ## 为什么夹具必须是真的 `EditorState`
 *
 * 与 `md-editor` 那边"夹具必须用真语法树"同一个理由（工作约定 14）：
 *
 * 1. `fromEditorState` 是**两套世界之间那一道缝**（CM 的 Lezer 树 → 中性形状）。
 *    手搭一棵假树来测它，等于自问自答 —— 缝错了假树也跟着错，永远绿。
 * 2. 装饰的**形态**（`Decoration.line` 落在哪个偏移、`replace` 带不带 widget）
 *    只有真 `Decoration` 对象能回答。手搭一个 `{from, to, kind}` 只能测
 *    `md-editor` 已经测过的那一层。
 *
 * `new EditorView` 造不出来（`document is not defined`），但 `EditorState` /
 * `syntaxTree` / `Decoration.set` / `map(tr.changes)` 全都能 —— 本文件与两个
 * 测试文件都只用到这一层。
 *
 * ## ⚠️ 解析器必须显式带 GFM
 *
 * `markdown()` 的**默认是 CommonMark**（实测）：表格、任务列表、删除线
 * **一个都不解析**。所以生产那边写死了 `markdown({ base: markdownLanguage })`，
 * 而 `markdownLanguage` = GFM + Subscript + Superscript + Emoji。
 *
 * 少写 `base` 的症状极其隐蔽：那三种构造在编辑态**静默不装饰**
 * （照旧显示源码），而所有断言都还是绿的 —— 因为没有任何用例会去问它们。
 * 所以这里统一在工厂里定死，不让调用方有机会忘。
 *
 * ## ⚠️ 本文件**曾经有一份手写的扩展表**（已删）
 *
 * 原先这里有一行 `[markdown({ base: markdownLanguage }), livePreviewStateField]`，
 * 长得完全像生产代码 —— 于是"编辑态该带哪些扩展"这个问题有了**两个答案**，
 * 而测试问的是夹具这一份。生产那边改了（比如加个 `history()`）、夹具没改，
 * 用例照样全绿，两组用例其实在测两种不同的环境（工作约定 7）。
 *
 * 现在改成调生产的 `initialStateFor(createEditorSession(…), …)`。夹具只负责
 * "配一份端口桩"，不再对"该带什么"有意见 —— 那是 `editorExtensions.ts`
 * 与 `session.ts` 的事。
 *
 * ⚠️ 注意走的是 `session.ts`（不是直接拼 `editorBaseExtensions()` + 档）。
 * 两个理由：
 *
 * 1. 拼法只有一份，就在 `initialStateFor` 里。这里再拼一次就是**第三份口径**
 *    （`editorExtensions.ts` 头注里数过：曾经是 `App.tsx` / `livePreview.ts` /
 *    `test-doc.ts` 三处，本文件是那个"长得像生产代码"的一处）。
 * 2. 夹具交回的 state 必须是**编辑态**的 —— 而"编辑态"在这里就是
 *    `mode: 'edit'` 这一个字面量，不是"我记得要把 field 塞进去"。
 */

import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';

import { type SourceRange, type SyntaxNode } from '@markdownbuddy/md-editor';

import { fromEditorState, type WidgetPort } from './livePreview.ts';
import { createEditorSession, initialStateFor } from './session.ts';

/**
 * 建一个**编辑态** `EditorState`。
 *
 * 单独包一层是为了把 `EditorState.create` 的调用点收在一个地方 ——
 * 将来若要加 `selection` / `tabSize` 之类的默认值，只改这里。
 *
 * ⚠️ 端口是**一次性**的桩（`stubPort()`）：调用方要检查端口调用记录时，
 * 自己传一个进来用 `decorationsFor` / `stepLivePreview`，别指望从这里拿回去。
 * 本函数交回的 state 只保证"扩展齐了、语法树是真的"。
 */
export function docState(source: string, extra: readonly Extension[] = []): EditorState {
  return initialStateFor(createEditorSession({ port: stubPort(), extra }), {
    text: source,
    mode: 'edit',
  });
}

/** 拿一份源码的中性语法树（走 `fromEditorState` 这条真路径）。 */
export function treeOf(source: string): SyntaxNode {
  const state = docState(source);
  // 初始解析只分到一个时间片。无 DOM 的夹具没有后台解析器，需要主动取到文末。
  if (ensureSyntaxTree(state, state.doc.length, 1000) === null) {
    throw new Error('测试文档未完成语法解析');
  }
  return fromEditorState(state.update({}).state);
}

/** 覆盖整篇的视口 —— "什么都看得见"。 */
export function fullViewport(source: string): SourceRange[] {
  return [{ from: 0, to: source.length }];
}

/**
 * 找全部指定名字的节点，按**前序**（父在子前）。
 *
 * 用途很具体：把"为什么某条判据长这样"钉进断言里。比如
 * `> # hi` 里 `ATXHeading1` 的 `from` 是 `2` 而不是行首 `0` ——
 * 那一条前提如果哪天变了，依赖它的判据就该被重新想一遍，
 * 而断言前提是唯一能听见这件事的方式。
 */
export function findNodes(root: SyntaxNode, name: string): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) {
      continue;
    }
    if (node.name === name) {
      found.push(node);
    }
    // 倒着压栈，弹出时才是正序
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }
  return found;
}

/**
 * 空视口 —— **什么都不在视口里**。
 *
 * ⚠️ 与 `fullViewport` 不是一回事，而且容易写反：`visibleRanges: []` 的语义是
 * "没有可见区域"（于是**什么装饰都不产出**），不是"全都可见"。
 * `md-editor` 的 `plan.test.ts` 里有一条专门守这个（配全量视口作对照）。
 */
export const NO_VIEWPORT: readonly SourceRange[] = [];

// ---------------------------------------------------------------------------
// widget 端口桩
// ---------------------------------------------------------------------------

/** 端口被调用一次留下的记录。 */
export interface PortCall {
  readonly kind: string;
  readonly text: string;
  readonly showsSource: boolean;
}

/** 端口桩的句柄。 */
export interface PortStub extends WidgetPort {
  /** 每一次 `create` 的入参，按调用顺序。 */
  readonly calls: readonly PortCall[];
  /**
   * `__cancel` 被调了几次。
   *
   * 记它是因为 `MarkdownWidget.destroy()` 的**全部职责**就是调它 ——
   * 而"没调"在真机上的症状是"引擎的活回来时往一个已经脱离文档的节点上写东西"
   * （内存泄漏），**不报错**。所以只有把次数断言出来，`destroy` 才不是空实现。
   */
  readonly cancelCount: number;
}

/**
 * 给 `WidgetPort` 打桩。
 *
 * 交回的 DOM 是**一个普通对象**（裸 Node 里没有 `HTMLElement`），上面挂一个
 * `__cancel`。生产代码只要求它是个 `HTMLElement`，而 `toDOM` 的返回值在这一层
 * 只被当作不透明的 DOM 传递 —— 所以替身够用。
 *
 * ⚠️ `__cancel` **每个 widget 都挂**：如果只给某几种挂，"哪一种忘了挂"
 * 这件事就无从断言（`destroy` 在那些种类上会退化成空实现而不出声）。
 */
export function stubPort(): PortStub {
  const calls: PortCall[] = [];
  let cancelCount = 0;

  return {
    calls,
    get cancelCount(): number {
      return cancelCount;
    },
    create(input: PortCall): HTMLElement {
      calls.push(input);
      const dom: Record<string, unknown> = { kind: input.kind, text: input.text };
      dom.__cancel = (): void => {
        cancelCount += 1;
      };
      return dom as unknown as HTMLElement;
    },
  };
}
