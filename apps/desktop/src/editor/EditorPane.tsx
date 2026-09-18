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
 * 2. **初始文档不能关进 `[]` 依赖的闭包。** 依赖数组是 `[]`（view 只建一次），
 *    所以那个闭包捕获的是**第一次渲染**的 `text` / `mode`。用 ref 转一手拿
 *    当前值 —— 否则"打开文件时正好是编辑态"会拿到上一份文档的正文。
 *    （今天挂载即首次渲染，两者恰好相同；但那是**巧合**，而它会在
 *    "先读一份、再换一份"时变成真的 bug。）
 * 3. **外部换文档走事务，不重建 view。** 重建会连带丢掉撤销历史、滚动位置、
 *    装饰状态、输入法组合态 —— 而"换了一份文档"一条事务就能表达。
 *    判据（含"内容没变就不许派"）在 `replaceDocumentFor` 里。
 *
 * ## ⚠️ 本批**刻意不做**的两件事
 *
 * * **滚动位置**。阅读态的阅读位置由会话持久化，编辑态没有。切档时两边各自
 *   从头开始 —— 这是可见的，不是静默的，所以不着急。
 * * **字号 / 主题的编辑器侧接线**。`EditorView` 的行高与字号走 CSS（`app.css`），
 *   用户调字号靠 `--app-doc-scale` 那个自定义属性，不需要 React 参与。
 *
 * ## `onChange` 的落点（T9b 已接上）
 *
 * 本组件只保证"正文变了就如实上报"；落点在 `store.ts` 的 `setDocumentText`
 * —— 它立刻写进 `document.text`、去抖重解析渲染树，而**不写盘**。
 * 写盘是 `Mod+S` 那一条独立的路（`store.ts` 的 `saveDocument`）。
 *
 * ⚠️ 这个组件**进出编辑态会被卸载重建**（`App.tsx` 按 `mode` 切面板），
 * 所以撤销历史在"编辑 → 阅读 → 编辑"之后是空的。正文本身不会丢
 *（它是 store 里的 `document.text`），丢的只是撤销栈。见 `docs/04` §2.3。
 *
 * ## 焦点（`autoFocus`）
 *
 * 由 `store.focusEditor` 驱动，值只来自 `setMode` —— 也就是**用户主动切档**。
 * 启动时会话说"上次在编辑态"那一路碰不到它，所以不会抢焦点。
 *
 * ⚠️ 依赖数组是 `[autoFocus, mode]` 而不是只有 `autoFocus`：从编辑态切到源码态
 * 时组件**不重建**（切档走 `Compartment` 重配），但用户刚点完工具栏按钮，
 * 焦点在按钮上 —— 不补一次的话他敲字什么都不会发生。而 `text` 不在依赖里：
 * 正文变化不该把焦点从别处抢回来。
 */

import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';

import { type EditorMode } from './modes.ts';
import { createEditorPort } from './port.ts';
import {
  createEditorSession,
  documentSyncExtension,
  initialStateFor,
  reconfigureFor,
  replaceDocumentFor,
  type EditorSession,
} from './session.ts';

export interface EditorPaneProps {
  /** 当前正文。外部换文档时从这里来（走 `replaceDocumentFor` 的判据）。 */
  readonly text: string;
  /**
   * 哪一档。**只收两档** —— 阅读态不挂编辑器，所以它到不了这里
   * （`App.tsx` 用 `isEditorMode` 收窄）。
   */
  readonly mode: EditorMode;
  /**
   * 正文变了。**只在 `docChanged` 时被调用**（判据在
   * `session.ts` 的 `documentSyncExtension`）—— 光标移动、选区变化都不报。
   */
  readonly onChange: (text: string) => void;
  /**
   * 进入 / 切换编辑面板时把焦点交给编辑器。
   *
   * 由 `store.focusEditor` 来，而它只被 `setMode` 写 —— 也就是**用户主动切档**。
   * 启动时会话说"上次在编辑态"那一路碰不到它。判据见文件头注。
   */
  readonly autoFocus: boolean;
}

export function EditorPane({ text, mode, onChange, autoFocus }: EditorPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const sessionRef = useRef<EditorSession | null>(null);

  /**
   * 回调与"当前值"都过一手 ref。
   *
   * `onChange` 每次渲染都是新函数（store 的 action 是稳定的，但包装它的箭头
   * 函数不是），进依赖数组会把编辑器反复拆了重建。而 `text` / `mode` 要给
   * **只跑一次**的挂载 effect 读，所以也要一个不受闭包捕获影响的口子。
   *
   * 与 `reading/DocumentBody.tsx` 里那几个 `*Ref` 是同一个手法。
   */
  const onChangeRef = useRef(onChange);
  const textRef = useRef(text);
  const modeRef = useRef(mode);
  onChangeRef.current = onChange;
  textRef.current = text;
  modeRef.current = mode;

  /**
   * **我们上一次上报出去的**正文。
   *
   * 它是 `replaceDocumentFor` 的第二个判据：父组件把我们的值绕一圈送回来、
   * 但送的是**去抖前**的那一版时，不许替换（否则等于把用户刚打的字回滚掉）。
   */
  const reportedRef = useRef<string | null>(null);

  // ── 1. 建 view（**只建一次**） ────────────────────────────────────────
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }

    const session = createEditorSession({
      // 端口用**宿主自己的文档**（不是全局 `document`）：一个窗口里将来可能
      // 有多个文档视图（T9d 的多标签），各自属于不同的 `Document` 时
      // 全局那个会造出"不属于这棵树"的节点。
      port: createEditorPort(host.ownerDocument),
      // 文档同步是**接线**，不是某一档的特性 ⇒ 走 `extra`（在 `Compartment` 之外）。
      // 两档都要它，否则切到源码态之后打字就不上报了。
      extra: documentSyncExtension((next) => {
        // ⚠️ 顺序要紧：先记下"我们报了什么"，再通知出去。
        // 反过来的话，父组件同步写 store、同步重渲染、同步跑到 effect 3 时，
        // `reportedRef` 还是旧的 —— 那一帧的判据就用错了数。
        reportedRef.current = next;
        onChangeRef.current(next);
      }),
    });

    const view = new EditorView({
      state: initialStateFor(session, { text: textRef.current, mode: modeRef.current }),
      parent: host,
    });

    sessionRef.current = session;
    viewRef.current = view;

    return () => {
      // ⚠️ 见文件头注第 1 条：StrictMode 下这个 cleanup 一定会被跑一次。
      // `destroy()` 把 view 的 DOM 从 `host` 摘掉；引用也要清空，
      // 否则下面两个 effect 会对着一个已经销毁的 view 派事务。
      view.destroy();
      viewRef.current = null;
      sessionRef.current = null;
      reportedRef.current = null;
    };
  }, []);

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
    if (!autoFocus) {
      return;
    }

    viewRef.current?.focus();
  }, [autoFocus, mode]);

  return <div className="app-editor" ref={hostRef} />;
}
