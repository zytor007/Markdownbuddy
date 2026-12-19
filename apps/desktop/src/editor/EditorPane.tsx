import { editorSource, rememberSource } from './textMirror.ts';
/**
 * 编辑面板 —— 把 `EditorView` 接进 React。
 *
 * ## 这个组件只剩三件事
 *
 * 建 view / 派事务 / 清理。所有**判断**都搬走了，因为它们在这里验不了：
 *
 * | 判断 | 住在哪 |
 * |---|---|
 * | 初始 state 装哪些扩展 | `session.ts` 的 `initialStateFor` |
 * | 切档重配哪一段 | `session.ts` 的 `reconfigureFor` |
 * | 外部换文档怎么改 | `session.ts` 的 `replaceDocumentFor` |
 * | 一段源码变成什么 DOM | `port.ts` 的 `widgetPlan` / `createEditorPort` |
 * | 阅读态点出来的那一格落到哪一段 | `tableReveal.ts` 的 `resolveReveal`（T9c 第六批） |
 *
 * 本仓没有 `.test.tsx`、也没有 jsdom，所以留在组件里的每一行判断都只能靠真机上
 * "点一下看对不对"来验 —— 而上面那四件事里有三件**点一下看不出来**（见
 * `session.ts` 头注那张表）。这就是它们全都不在这里的原因。
 *
 * ## ⚠️ 三个静默故障
 *
 * 1. **StrictMode 下 effect 双跑。** `main.tsx` 开着 `StrictMode`，开发模式下
 *    挂载 effect 会跑两遍。少了 cleanup（或 cleanup 里不 `destroy()`），
 *    同一个容器里会叠出**两个编辑器** —— 两个都收键盘、两个都显示文档。
 *    `EditorView.destroy()` 会把自己的 DOM 从容器里摘掉，所以"销毁"这一步
 *    就够了；但**引用也必须清空**，否则第二个 effect 拿到的还是第一个 view。
 * 2. **首次编辑使用当下的正文和档位。** 用户可能先在阅读态恢复草稿或换文件。
 *    view 第一次可见时，从 ref 读取当前正文、语言和档位。
 * 3. **外部换文档走事务，不重建 view。** 重建会连带丢掉撤销历史、滚动位置、
 *    装饰状态、输入法组合态 —— 而"换了一份文档"一条事务就能表达。
 *    判据（含"内容没变就不许派"）在 `replaceDocumentFor` 里。
 *
 * ## 编辑器的可见性
 *
 * `App.tsx` 在文档就绪后只创建一个 `EditorPane`。阅读态显示 `DocumentBody`，
 * 首次进入编辑或源码态时才创建 CodeMirror。随后在阅读态用 `data-visible="false"`
 * 隐藏容器，因此 CodeMirror 的撤销历史、
 * 选区和滚动容器都跨越阅读 ⇄ 编辑切换保留下来。隐藏期间切到源码态扩展，避免
 * 实时预览协调者在不可见 DOM 上继续工作。
 *
 * ## 仍然不由本组件负责的事
 *
 * * **字号 / 主题的编辑器侧接线**。`EditorView` 的行高与字号走 CSS（`app.css`），
 *   用户调字号靠 `--app-doc-scale` 那个自定义属性，不需要 React 参与。
 *
 * ## `onChange` 的落点（T9b 已接上）
 *
 * 本组件只保证"正文变了就如实上报"；落点在 `store.ts` 的 `setDocumentText`
 * —— 它立刻写进 `document.text`、去抖重解析渲染树，而**不写盘**。
 * 写盘是 `Mod+S` 那一条独立的路（`store.ts` 的 `saveDocument`）。
 *
 * ## 焦点（`autoFocus`）
 *
 * 由 `store.focusEditor` 驱动，值只来自 `setMode` —— 也就是**用户主动切档**。
 * 启动时会话说"上次在编辑态"那一路碰不到它，所以不会抢焦点。
 *
 * 重复选择同一模式时由 `focusRequest` 触发。切换编辑与源码模式
 * 时组件**不重建**（切档走 `Compartment` 重配），但用户刚点完工具栏按钮，
 * 焦点在按钮上 —— 不补一次的话他敲字什么都不会发生。而 `text` 不在依赖里：
 * 正文变化不该把焦点从别处抢回来。
 *
 * ## 定位（`revealTo`，T9c 第六批）
 *
 * 用户在**阅读态**点了表格里的一格，`store.pendingSelection` 记下它的源码坐标；
 * 切到编辑态时可见性变为 true，第 5 个 effect 把光标选中到那一格的内容上。
 *
 * 隐藏时不消费 `pendingSelection`，所以依赖数组还要带 `visible`。决策在
 * `tableReveal.ts`，这里只有五行。
 *
 * 失败时**要说一句**（T9c 第八批）：结论交给 `onRevealSettled`，由状态栏显示。
 * 四种 `miss` 里只有 `no-cell` 查得到文案 —— 理由是它**点得出来**（见 props
 * 里 `onRevealSettled` 那条注），而"点了没反应"在那一种上会被读成"功能坏了"。
 *
 * ## 行内批注（`annotateRequest`，T11e 的接线批）
 *
 * 用户在编辑态选中一段文字、按 `Mod+Shift+R`：`store` 把请求排成一个**序号**，
 * 第 6 个 effect 消费它 —— 落点判据（含"批注不许落在代码里"那道闸）在
 * `annotation-placement.ts` 的 `planAnnotationRun` 里，这里只派一次事务。
 *
 * 它与上面那条定位**是同一种接线**（store 排一个待办 → 组件握着 view 去消费），
 * 两处都遵守同三条纪律：**一次性消费**、**成功与失败都上报**、**换文档必清**。
 * 差别只有一条：批注的失败理由里有一条（`read-mode`）**在阅读态也该说**，
 * 所以状态栏显示它时不按当前档过滤（见 `store.annotateMiss` 那条注）。
 */

import type { DocumentSession } from '../app/documentSession.ts';
import { getSearchQuery, setSearchQuery, closeSearchPanel, openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { historyField } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type CellSelection } from '../app/table-selection.ts';
import { type LanguageChoice } from '../locales/languages.ts';
import {
  planAnnotationRun,
  type AnnotationMiss,
} from './annotation-placement.ts';
import { fromEditorState } from './livePreview.ts';
import { type EditorMode } from './modes.ts';
import { createEditorPort } from './port.ts';
import { searchPhrasesFor } from './editorExtensions.ts';
import {
  createEditorSession,
  documentSyncExtension,
  initialStateFor,
  reconfigureFor,
  replaceDocumentFor,
  reconfigurePhrasesFor,
  type EditorSession,
} from './session.ts';
import { revealInDocument, revealOutcome, type RevealMiss } from './tableReveal.ts';
import { EditorToolbar } from '../shell/EditorToolbar.tsx';
import { editorActions, formatKeys, runEditorCommand } from './actions.ts';
import { type MarkdownFormat, type MarkdownEditorCommand } from './formatting.ts';

export interface EditorPaneProps {
  readonly memory: DocumentSession;
  readonly findRequest: number;
  /** 当前正文。外部换文档时从这里来（走 `replaceDocumentFor` 的判据）。 */
  readonly text: string;
  /**
   * 哪一档。**只收两档** —— `App.tsx` 通过 `mountedEditorMode` 把隐藏的阅读态
   * 映射到源码态。
   */
  readonly mode: EditorMode;
  /** 当前界面语言，供 CodeMirror 搜索面板使用。 */
  readonly language: LanguageChoice;
  /**
   * 把源码里的图片路径换成能加载的 URL（`assetUrl(src, 文档所在目录)`）。
   *
   * ## 为什么它是 prop，而不是在这里直接调 `assetUrl`
   *
   * "文档在哪个目录"这件事**只有 store 知道**（`document.directory`），
   * 而本组件一个 store 字段都不读（它只收 props）—— 这是这张表能成立的
   * 前提：所有判断都搬去了别处，留在组件里的每一行都只能靠真机上看。
   *
   * ## ⚠️ 它走了 ref，**不**进那个挂载 effect 的依赖
   *
   * view 只建一次，而 `assetUrl` 的第二个入参是**当前文档的目录**，换一个文件就变。
   * 直接捕获的话症状是"打开第二个文件时，编辑器里的图还按第一个文件的目录找"
   * —— 不报错，只是一堆破图。
   *
   * 所以端口拿到的是一层**转发**（`(src) => resolveImageRef.current(src)`），
   * 它读的永远是**最新的**那个函数。与 `textRef` / `modeRef` 同一个手法，
   * 也和 `reading/DocumentBody.tsx` 里那几个 `*Ref` 同源。
   */
  readonly resolveImage: (src: string) => string;
  /** 是否把编辑器容器交给用户。隐藏时仍保留同一个 `EditorView`。 */
  readonly visible: boolean;
  /**
   * 正文变了。**只在 `docChanged` 时被调用**（判据在
   * `session.ts` 的 `documentSyncExtension`）—— 光标移动、选区变化都不报。
   */
  readonly onChange: (text: string, changes?: import('@codemirror/state').ChangeSet) => void;
  /**
   * 进入 / 切换编辑面板时把焦点交给编辑器。
   *
   * 由 `store.focusEditor` 来，而它只被 `setMode` 写 —— 也就是**用户主动切档**。
   * 启动时会话说"上次在编辑态"那一路碰不到它。判据见文件头注。
   */
  readonly autoFocus: boolean;
  readonly focusRequest: number;
  /**
   * 阅读态点出来的那一格（T9c 第六批）。`null` = 没有待定位的东西。
   *
   * 由 `store.pendingSelection` 来 —— 正文组件在阅读态点一格时写进去。
   * 消费一次后由父级清空（见 `onRevealSettled`）。
   */
  readonly revealTo: CellSelection | null;
  /**
   * 定位**了结**了 —— 无论成功还是失败都要调，并把结论交出去
   * （`null` = 成功；否则是失败的那一种，`store` 会记下来给状态栏）。
   *
   * 失败也消费，理由与 `pendingScrollRestore` 一样：留着不清的话，用户
   * "点一格 → 切编辑态（已经定位过）→ 切回阅读 → 再切回来"会在第二次
   * 又跳一次，而他这次什么都没点。
   *
   * ⚠️ 结论**必须**交出去（T9c 第八批）。`no-cell` 那一种失败是用户**点得出来**的
   * （他点的是一个看得见的格子，因为 markdown-it 会把比表头窄的行补齐 —— 实测
   * 见 `tableReveal.ts` 头注），所以"什么都不说"会被读成"功能坏了"。
   * 这里只管**如实上报**：该不该显示、显示什么，由 `revealMissCopy` 查表说了算。
   */
  readonly onRevealSettled: (miss: RevealMiss | null) => void;
  /**
   * "给当前选区插一条批注"这个请求的**序号**（T11e 的接线批）。`0` = 还没请求过。
   *
   * ⚠️ 是序号不是布尔值：见 `store.annotateRequest` 那条注（同一件事再来一次
   * 在状态里必须留下痕迹，否则 React 不会重跑）。
   */
  readonly annotateRequest: number;
  /**
   * 插进去之后**被选中**、等用户打字替换掉的占位内容（`批注` / `note`）。
   *
   * 由 `App.tsx` 按当前语言查表给它 —— 这一层不碰 `t`（它一个 store 字段都不读，
   * 见文件头注）。⚠️ 它会被**写进用户的文档**，所以那串字必须非空白、且不含
   * `-->`；两条都由 `md-editor` 的 `buildAnnotation` 当场拒（非法时**抛**，
   * 那是编程错误，不是运行时状况）。
   */
  readonly annotationPlaceholder: string;
  /**
   * 批注请求**了结**了 —— 插进去了就交 `null`，没插成交那一种理由。
   *
   * 与 `onRevealSettled` **同一条纪律**：成功与失败都要上报。失败那五种里
   * 每一种都是用户**按得出来**的（他按了键、什么都没出现），所以"什么都不说"
   * 会被读成"功能坏了"（`annotation-placement.ts` 的 `AnnotationMiss` 那张表
   * 有每一条的文案）。
   */
  readonly onAnnotationSettled: (miss: AnnotationMiss | null) => void;
}

export function EditorPane({
  memory,
  findRequest,
  text,
  mode,
  language,
  visible,
  onChange,
  autoFocus,
  focusRequest,
  revealTo,
  onRevealSettled,
  annotateRequest,
  annotationPlaceholder,
  onAnnotationSettled,
  resolveImage,
}: EditorPaneProps) {
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const sessionRef = useRef<EditorSession | null>(null);
  const [history, setHistory] = useState({ inTable: false, canUndo: false, canRedo: false, active: [] as MarkdownFormat[] });
  function onFormat(command: MarkdownEditorCommand) {
    if (visible && viewRef.current) runEditorCommand(viewRef.current, command);
  }

  const onChangeRef = useRef(onChange);
  const textRef = useRef(text);
  const modeRef = useRef(mode);
  const languageRef = useRef(language);
  const settledRef = useRef(onRevealSettled);
  const resolveImageRef = useRef(resolveImage);
  const annotateSettledRef = useRef(onAnnotationSettled);
  const placeholderRef = useRef(annotationPlaceholder);
  onChangeRef.current = onChange;
  textRef.current = text;
  modeRef.current = mode;
  languageRef.current = language;
  settledRef.current = onRevealSettled;
  resolveImageRef.current = resolveImage;
  annotateSettledRef.current = onAnnotationSettled;
  placeholderRef.current = annotationPlaceholder;

  /**
   * **已经处理到第几号批注请求**。
   *
   * ⚠️ 初值就是**当前**的 `annotateRequest`（不是 `0`）。这一手是必需的：
   * 没有文档时按 `Mod+Shift+R` 会把序号推上去，而那时本组件根本没挂载 ——
   * 初值写 `0` 的话，用户随后打开一份文档，新挂上的组件会看到"有一件没处理的
   * 事"而**立刻往刚打开的文档里插一条批注**。用当前值初始化，那几次按键被
   * 如实丢掉（"没有文档可批注"本来就该什么都不发生）。
   */
  const handledFindRef = useRef(findRequest);
  const handledAnnotateRef = useRef(annotateRequest);

  /**
   * **我们上一次上报出去的**正文。
   *
   * 它是 `replaceDocumentFor` 的第二个判据：父组件把我们的值绕一圈送回来、
   * 但送的是**去抖前**的那一版时，不许替换（否则等于把用户刚打的字回滚掉）。
   */
  const reportedRef = useRef<string | null>(null);

  // 首次进入编辑或源码态时创建。阅读态的初始首屏无需建立第二份文档。
  useEffect(() => {
    const host = hostRef.current;
    if (!visible || host === null || viewRef.current !== null) {
      return;
    }

    let mirror = textRef.current;
    const session = createEditorSession({
      // 端口用**宿主自己的文档**（不是全局 `document`）：一个窗口里将来可能
      // 有多个文档视图（T9d 的多标签），各自属于不同的 `Document` 时
      // 全局那个会造出"不属于这棵树"的节点。
      //
      // 第三个入参是**转发**（不是 `resolveImage` 本身）—— 理由见 props 里
      // `resolveImage` 那条注：闭包只该记它的**名字**，不该记它**当时的值**。
      // 中间那个 `undefined` 是"块注册表用默认那份 `BLOCKS`"。
      port: createEditorPort(host.ownerDocument, undefined, (src) =>
        resolveImageRef.current(src),
      ),
      phrases: searchPhrasesFor(languageRef.current),
      // 文档同步是**接线**，不是某一档的特性 ⇒ 走 `extra`（在 `Compartment` 之外）。
      // 两档都要它，否则切到源码态之后打字就不上报了。
      extra: [
        formatKeys,
        // A simple edit in a very large document need not enter both the
        // native contenteditable undo stack and CodeMirror history. Leave
        // composition, corrections, paste, multiple ranges and mobile input
        // with the normal DOM change reader.
        EditorView.domEventHandlers({
          beforeinput(event, view) {
            const { state } = view;
            if (state.doc.length < 512 * 1024 || state.readOnly || !state.facet(EditorView.editable) ||
                !event.isTrusted || !event.cancelable || view.composing || event.isComposing ||
                event.inputType !== 'insertText' || !event.data || !/^[ -~]$/.test(event.data) ||
                state.selection.ranges.length !== 1 || typeof event.getTargetRanges !== 'function') return false;
            const ranges = event.getTargetRanges();
            const target = ranges[0];
            if (ranges.length !== 1 || !target || !view.contentDOM.contains(target.startContainer) ||
                !view.contentDOM.contains(target.endContainer)) return false;
            const { from, to } = state.selection.main;
            if (view.posAtDOM(target.startContainer, target.startOffset) !== from ||
                view.posAtDOM(target.endContainer, target.endOffset) !== to) return false;
            event.preventDefault();
            view.dispatch({ ...state.replaceSelection(event.data), scrollIntoView: true, userEvent: 'input.type' });
            return true;
          },
        }),
        EditorView.contentAttributes.of({ 'aria-labelledby': 'mb:current-file' }),
        EditorView.updateListener.of(({ state, docChanged, selectionSet }) => {
          if ((docChanged || selectionSet) && visibleRef.current) memory.editPosition = state.selection.main.head;
          if (docChanged || selectionSet) setHistory(editorActions(state));
        }),
        documentSyncExtension((next, changes) => {
          // ⚠️ 顺序要紧：先记下"我们报了什么"，再通知出去。
          // 反过来的话，父组件同步写 store、同步重渲染、同步跑到 effect 3 时，
          // `reportedRef` 还是旧的 —— 那一帧的判据就用错了数。
          mirror = next;
          reportedRef.current = next;
          onChangeRef.current(next, changes);
        }, () => mirror),
      ],
    });

    const view = new EditorView({
      state: initialStateFor(session, { text: textRef.current, mode: modeRef.current, memory: memory.editor }),
      parent: host,
    });

    rememberSource(view, mirror);
    sessionRef.current = session;
    viewRef.current = view;
    const saved = memory.editor;
    if (saved && saved.doc === view.state.doc) {
      setHistory(editorActions(view.state));
      view.dispatch({ effects: setSearchQuery.of(saved.query) });
      if (saved.searchOpen) openSearchPanel(view);
      view.scrollDOM.scrollTop = saved.top;
      view.scrollDOM.scrollLeft = saved.left;
    } else {
      setHistory(editorActions(view.state));
    }
    delete memory.editor;
  }, [visible, memory]);

  // Capture before React detaches the scroll container. Keep immutable state only.
  useLayoutEffect(() => () => {
    const view = viewRef.current;
    if (view) {
      const { state, scrollDOM } = view;
      memory.editor = {
        doc: state.doc, history: state.field(historyField), selection: state.selection,
        query: getSearchQuery(state), searchOpen: searchPanelOpen(state),
        top: scrollDOM.scrollTop, left: scrollDOM.scrollLeft,
      };
      // Native editing/selection queues can outlive the contenteditable tree.
      // After preserving the tab state, release the parser, callbacks and Text
      // from the detached view. Never dispatch a synthetic edit to the store.
      if (state.doc.length >= 512 * 1024) view.setState(EditorState.create());
      view.destroy();
    }
    viewRef.current = null;
    sessionRef.current = null;
    reportedRef.current = null;
  }, [memory]);

  useEffect(() => {
    const view = viewRef.current;
    if (!visible || !view || memory.enterEditor === undefined) return;
    const anchor = Math.min(memory.enterEditor, view.state.doc.length);
    delete memory.enterEditor;
    if (revealTo) return;
    const old = view.state.selection.main;
    const same = view.state.doc.lineAt(anchor).number === view.state.doc.lineAt(old.head).number;
    view.dispatch({
      ...(same ? {} : { selection: { anchor } }),
      effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: 16 }),
    });
    delete memory.editPosition;
  }, [visible, memory, revealTo]);

  const previousLanguage = useRef(language);
  // 搜索面板是 CodeMirror 自己挂载的 DOM。语言切换时只重配短语并关闭当前面板，
  // 这样下一次打开会使用新语言，同时保留正文、撤销历史和编辑滚动位置。
  useEffect(() => {
    const view = viewRef.current;
    const session = sessionRef.current;
    if (view === null || session === null) {
      return;
    }
    if (language === previousLanguage.current) return;
    previousLanguage.current = language;
    if (searchPanelOpen(view.state)) {
      closeSearchPanel(view);
    }
    view.dispatch(reconfigurePhrasesFor(session, searchPhrasesFor(language)));
  }, [language]);

  // ── 2. 切档（重配那一段扩展） ────────────────────────────────────────
  useEffect(() => {
    const view = viewRef.current;
    const session = sessionRef.current;
    if (view === null || session === null) {
      return;
    }

    // `null` = 已经在那一档了。**不派**是判据，不是优化：重复重配会把已经
    // 算好的装饰全丢掉（`reconfigureFor` 的头注解释了为什么）。
    const spec = reconfigureFor(view.state, session, mode);
    if (spec !== null) {
      view.dispatch(spec);
    }
  }, [mode]);

  // ── 3. 外部换文档 ────────────────────────────────────────────────────
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) {
      return;
    }

    const spec = replaceDocumentFor(view.state, text, reportedRef.current);
    if (spec !== null) {
      view.dispatch(spec);
    }
  }, [text]);

  // ── 4. 用户主动切档时把焦点交给编辑器 ────────────────────────────────
  //
  // ⚠️ 依赖里必须有 `mode`：编辑 ⇄ 源码**不重建 view**（切档走 `Compartment`
  // 重配），但用户刚点完工具栏上那个按钮，焦点在按钮上 —— 只盯着 `autoFocus`
  // 的话这一路永远不补焦点，而他敲字什么都不会发生。
  //
  // `text` 刻意**不在**依赖里：正文变化不该把焦点从别处抢回来
  //（用户可能正在工具栏上调字号）。
  useEffect(() => {
    if (!autoFocus || !visible) {
      return;
    }

    viewRef.current?.focus();
  }, [autoFocus, mode, visible, focusRequest]);

  // `display: none` 期间 CodeMirror 没有可测量的视口。切回编辑态后主动排一次
  // measure，保证 `.cm-scroller` 立刻按真实窗口高度恢复虚拟行与滚动条；ResizeObserver
  // 通常也会触发这件事，但这里把可见性切换本身作为明确的生命周期边界。
  useEffect(() => {
    if (visible) {
      viewRef.current?.requestMeasure();
    }
  }, [visible]);

  // ── 5. 阅读态点出来的那一格（T9c 第六批） ────────────────────────────
  //
  // 仅在编辑器可见时消费阅读态的选区。首次定位可能远在编辑器已解析的视口之外。
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || revealTo === null || !visible) {
      return;
    }

    const target = revealInDocument(view.state.doc, revealTo);

    if (target.kind === 'cell') {
      // 选中整格内容（不是把光标放到格首）—— 理由见 `resolveReveal` 头注。
      // `scrollIntoView` 是必需的：格子可能在窗口外，而 CM 只在有它时才滚。
      view.dispatch({
        selection: { anchor: target.range.from, head: target.range.to },
        scrollIntoView: true,
      });
    }

    // ⚠️ 成功与失败**都要**上报（`null` = 成功）。四种 `miss` 里只有 `no-cell`
    // 会被用户点到（见 props 那条注），而它必须说一句 —— 但"说什么"不在这一层，
    // 在 `revealMissCopy` 那张表里（状态栏查）。这里只负责把结论**如实**交出去，
    // 包括那三种查不到文案的：状态里记的应该是真的发生了什么。
    settledRef.current(revealOutcome(target));
  }, [revealTo, visible]);

  // ── 6. 给选区插一条批注（T11e 的接线批） ──────────────────────────────
  //
  // 决策全在 `planAnnotationRun` 里（裸 Node 可测，含"批注不许落在代码里"那道闸）。
  // 这里只剩四行：问一次、要么派一次插入事务、要么把理由交出去。
  //
  // ## 三个刻意的选择
  //
  // * **`editable: visible`** —— 阅读态如实说"要切到编辑态"，而不是猜一个偏移。
  //   猜错的症状是批注挂在另一段文字上（理由见 `AnnotationRunInput.editable` 的注）。
  // * **一次事务** —— 插入与"选中占位内容"必须在**同一批**里。分成两次派发的话，
  //   中间那一帧光标停在 `-->` 之后，用户正好在这一帧打字就会把定界符拆了。
  // * **`scrollIntoView`** —— 落点可能被挪到行尾，而那一处可能不在视口里。
  //   不滚的话用户看到的是"按了键，屏幕上什么都没变"（批注插在了看不见的地方）。
  //
  // ## ⚠️ 依赖里**没有** `mode`
  //
  // 与第 5 个 effect 同一条理由：阅读 → 编辑只改变 `visible`，编辑 ⇄ 源码走
  // `Compartment` 重配。`annotateRequest` 是唯一的触发源，`visible` 只是
  // 那个时刻的**输入**（它变了不该重新插一次 —— `handledAnnotateRef` 也挡着）。
  useEffect(() => {
    if (findRequest === handledFindRef.current) return;
    handledFindRef.current = findRequest;
    if (visible && viewRef.current) openSearchPanel(viewRef.current);
  }, [findRequest, visible]);

  useEffect(() => {
    const view = viewRef.current;
    if (annotateRequest === handledAnnotateRef.current) {
      return;
    }
    handledAnnotateRef.current = annotateRequest;

    // 阅读态同样消费本次按键，避免首次进入编辑器后才把批注写进文档。
    if (!visible || view === null) {
      annotateSettledRef.current('read-mode');
      return;
    }

    const selection = view.state.selection.main;
    const run = planAnnotationRun({
      // ⚠️ 语法树走**编辑器自己那份**（`fromEditorState`，增量解析的结果），
      // 而不是重新解析一遍源码 —— 那是 `livePreview.ts` 的既有口径。
      source: editorSource(view),
      root: fromEditorState(view.state),
      selection: { from: selection.from, to: selection.to },
      content: placeholderRef.current,
      editable: visible,
    });

    if (run.kind === 'miss') {
      annotateSettledRef.current(run.miss);
      return;
    }

    view.dispatch({
      changes: { from: run.edit.from, insert: run.edit.insert },
      // 选中**占位内容**（不是整条注释）：用户一打字就把它替换掉，
      // 而两个定界符留在原地 —— 这就是"就地打字，不新开面板"的全部机制。
      selection: { anchor: run.edit.content.from, head: run.edit.content.to },
      scrollIntoView: true,
    });
    // 插进去了 ⇒ 清掉上一条结论（可能是"这一行上放不下批注"之类的旧话）。
    annotateSettledRef.current(null);
  }, [annotateRequest, visible]);

  return (
    <>
      {visible ? <EditorToolbar editor={viewRef} {...history} onCommand={onFormat} /> : null}
      <div
        className="app-editor"
        data-visible={visible ? 'true' : 'false'}
        aria-hidden={visible ? undefined : true}
        ref={hostRef}
      />
    </>
  );
}
