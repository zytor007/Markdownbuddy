/**
 * 编辑器的**生命周期决策** —— 纯数据，零 React、零 view。
 *
 * ⚠️ 这里的 "session" 是 **CodeMirror 的**编辑器会话，与 Rust 侧那个
 * `session.json`（跨启动的会话持久化，见 `ipc/session.ts`）**不是一回事**。
 *
 * ## 为什么这些判断不写在 `EditorPane.tsx` 里
 *
 * 因为 `EditorPane` 是 React 组件，而本仓**没有** React 组件的用例
 * （全仓 `.test.tsx` 零个，没有 jsdom）。所以组件里写下的每一个判断，
 * 都只能靠真机上"点一下看对不对"来验 —— 而下面这三件事里有两件
 * **点一下看不出来**：
 *
 * | 判断 | 错了长什么样 |
 * |---|---|
 * | 初始 state 装哪些扩展 | 两档都挂实时预览 ⇒ 源码态看到的还是渲染后的样子（**不报错**） |
 * | 切档重配哪一段 | 重配把底座一起换掉 ⇒ 每切一次档**撤销历史清空**（按 `Mod+Z` 退不回去，不报错） |
 * | 外部换文档怎么改 | 无条件整篇替换 ⇒ 光标被弹回文首、撤销历史被污染（**看得见，但没人会怀疑是这里**） |
 *
 * 所以三件事都搬到这里，`EditorPane` 只剩"建 view / 派事务 / 清理"。
 * 这与 `mapping.ts` 把"某个种类渲染成什么"从 `livePreview.ts` 里抽出来是同一个动作
 * （`docs/02` §4.3：判据先纯数据、后接线）。
 *
 * ## 三条判据都能在裸 Node 里跑
 *
 * `EditorState` / `Compartment` / `undoDepth` 全都不需要 DOM，所以：
 *
 * * `initialStateFor` → 问 `state.field(livePreviewStateField, false)` 在不在；
 * * `reconfigureFor` → 把 effect 派进 state，**再数一遍 `undoDepth`**；
 * * `replaceDocumentFor` → 交回的是 `TransactionSpec | null`，内容没变时**必须**是 `null`。
 */

import {
  Compartment,
  EditorState,
  type ChangeSet,
  type Text,
  type Extension,
  type StateEffect,
  type TransactionSpec,
} from '@codemirror/state';
import type { EditorMemory } from '../app/documentSession.ts';
import { historyField } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';

import {
  editorBaseExtensions,
  modeExtensionsFor,
  type EditorExtensionOptions,
} from './editorExtensions.ts';
import { livePreviewStateField } from './livePreview.ts';
import { type EditorMode } from './modes.ts';

/**
 * 一个编辑器实例的会话。
 *
 * `mode` 那个 `Compartment` 是**身份**，不能跨实例共用 —— 所以它由
 * `createEditorSession` 现场 `new`，而不是模块级常量。多标签（T9d）时
 * 每个标签各有一份。
 */
export interface EditorSession {
  /**
   * 承载"与档有关的那一段扩展"。**内容只有 `modeExtensionsFor` 的结果** ——
   * 底座不进这里（理由见 `editorExtensions.ts` 的头注那张表）。
   */
  readonly mode: Compartment;
  /** 搜索面板语言，单独重配以保留撤销历史与搜索状态。 */
  readonly phrases: Compartment;
  readonly options: EditorExtensionOptions;
}

/** 建一份会话。`options.port` 是渲染端口，必需。 */
export function createEditorSession(options: EditorExtensionOptions): EditorSession {
  return { mode: new Compartment(), phrases: new Compartment(), options };
}

/**
 * 建初始 state。
 *
 * ⚠️ 三段的顺序与归属都是刻意的：
 *
 * 1. **底座**在最前、**在 `Compartment` 之外** —— 它永远不被重配；
 * 2. `session.mode.of(...)` 只有"与档有关的那一段"，它是切档时唯一会变的东西；
 * 3. `extra` 在最后、也在 `Compartment` 之外 —— 它是"两档都要的接线"
 *    （文档同步的 `updateListener`），不是某一档的特性。
 */
export function initialStateFor(
  session: EditorSession,
  input: { readonly text: string; readonly mode: EditorMode; memory?: EditorMemory | undefined },
): EditorState {
  const saved = input.memory && matchesText(input.memory.doc, input.text) ? input.memory : undefined;
  return EditorState.create({
    doc: saved?.doc ?? input.text,
    ...(saved ? { selection: saved.selection } : {}),
    extensions: [
      ...editorBaseExtensions(),
      ...(saved ? [historyField.init(() => saved.history)] : []),
      session.phrases.of(EditorState.phrases.of(session.options.phrases ?? {})),
      session.mode.of(modeExtensionsFor(input.mode, session.options)),
      ...(session.options.extra ?? []),
    ],
  });
}

/** 语言变化只重配搜索面板短语，不重建编辑器。 */
export function reconfigurePhrasesFor(
  session: EditorSession,
  phrases: Readonly<Record<string, string>>,
): TransactionSpec {
  return { effects: session.phrases.reconfigure(EditorState.phrases.of(phrases)) };
}

/**
 * 从 state **反推**当前是哪一档。
 *
 * 判据是"实时预览那个 field 在不在" —— 而它正是编辑态那一段里**唯一**
 * 可以这样反推的成员（`modeExtensionsFor` 保证了那一段是编辑态三条 / 源码态零条；
 * 表格导航那两条键位**认不出来**，所以判据只能落在 field 上）。
 * 于是这个函数不需要第二处状态来记"现在哪一档"，也就不会与真相不一致。
 *
 * ⚠️ 只在**编辑器内部**的两档之间成立。`ViewMode` 的第三档（阅读）根本不挂
 * 编辑器，所以它到不了这里 —— 参数类型就是 `EditorMode`。
 */
export function modeOf(state: EditorState): EditorMode {
  return state.field(livePreviewStateField, false) === undefined ? 'source' : 'edit';
}

/**
 * 切档要派发的事务规格。**档没变时交回 `null`。**
 *
 * ## 为什么"没变就不派"不是优化，是防一个静默故障
 *
 * `Compartment.reconfigure` 会把这一段扩展**整个换掉**：`livePreviewStateField`
 * 离开配置再回来，值就归零了。所以在同一个档上重复重配一次，代价是
 * **把已经算好的装饰全丢掉**。
 *
 * 今天这件事只会发生在"挂载时那个 `[mode]` effect 多跑一次"上（无害，
 * 那时还没有装饰）。但如果哪天 `EditorPane` 的依赖数组写漏了，重配就会跟着
 * **每一次按键**跑一遍 —— 症状是"打字时整篇的渲染一闪一闪退回源码"，
 * 而每一处判据都是绿的。所以这里直接把"没变"挡在入口。
 */
export function reconfigureFor(
  state: EditorState,
  session: EditorSession,
  mode: EditorMode,
): TransactionSpec | null {
  if (modeOf(state) === mode) {
    return null;
  }
  const effect: StateEffect<unknown> = session.mode.reconfigure(
    modeExtensionsFor(mode, session.options),
  );
  return { effects: effect };
}

/**
 * 外部来的正文要不要**整篇替换**。内容没变时交回 `null`。
 *
 * ## 两条判据各挡一种坏法
 *
 * * `text === state.doc.toString()` ⇒ `null`。**这是最要紧的一条**：
 *   父组件每次重渲染都会把 `text` 传下来（改字号、切主题都会触发重渲染），
 *   无条件替换的话，光标会被弹回文首、撤销历史被塞进一条"整篇替换"——
 *   而用户只是按了一下放大字号。
 * * `text === reported` ⇒ `null`。`reported` 是编辑器**上一次上报出去**的正文。
 *   挡的是"父组件把我们的值绕一圈送回来、但送的是**去抖前**的那一版"：
 *   那时 `text` 与当前正文不同（用户已经又打了一个字），替换就等于
 *   **把用户刚打的字回滚掉**。今天父组件是同步写 store 的，所以这一条
 *   不会触发；它挡的是将来给 `onChange` 加去抖 —— 那个改动看起来无害，
 *   而症状是"打字打一半突然退回"。
 *
 * ## 为什么整篇替换而不是重建 view
 *
 * 重建 `EditorView` 会连带丢掉：撤销历史、滚动位置、装饰状态、输入法组合态。
 * 而"换了一份文档"这件事，`EditorState` 一条事务就能表达
 * （`changes: {from: 0, to: len, insert: text}`）—— 换完还是同一个 view。
 *
 * `selection: {anchor: 0}` 是**刻意**的：换文档之后光标留在原来那个偏移上
 * 是没意义的（那份文档已经没了）。落到文首，CM 也会顺势把视口滚回顶部
 * —— "打开新文件后停在半中间"就是这么来的。
 *
 * ## ⚠️ 前提：`text` 与 `state.doc` 都是 `\n` 结尾口径
 *
 * 直接比字符串之所以成立，是因为**两侧的行尾规则一致**（实测 8 个输入，0 处不符）：
 * `crates/md-fs/src/eol.rs::normalize_newlines` 交给前端的正文已经是 `\n`，
 * 而 CodeMirror 的 `Text.of` 也把 `\r\n` / `\r` 归成 `\n`。
 *
 * 少了这条前提，"比字符串"就会退化成"永远不等" —— 症状是**每渲染一次就整篇替换一次**：
 * 光标弹回文首、撤销历史里堆满空事务。所以这条前提有断言守着
 * （`session.test.ts` 里那条"只有行尾被归成 `\n`"的用例），不是只写在注释里。
 *
 * 反过来，**不要在 TS 里再写一份规整规则**：`md-fs` 那边记的是"每个换行对应的
 * 原始行尾"（`LineEndingMap`），写回时逐行还原；TS 这边多一份规整只会让
 * "谁该为行尾负责"变成两个答案。
 */
export function replaceDocumentFor(
  state: EditorState,
  text: string,
  reported: string | null = null,
): TransactionSpec | null {
  // Most updates are our own onChange echo. Avoid rebuilding the entire
  // CodeMirror text a second time on every keystroke.
  if (reported !== null && text === reported) {
    return null;
  }
  if (matchesText(state.doc, text)) {
    return null;
  }
  return {
    changes: { from: 0, to: state.doc.length, insert: text },
    selection: { anchor: 0 },
  };
}

/**
 * 把编辑器的正文同步出去。
 *
 * ⚠️ 这一条**在裸 Node 里验不了**（`updateListener` 要有 view 才会被调用），
 * 所以它只有"构造得出来"这一半是可测的。它唯一的行为约定写在下面：
 * **只在 `docChanged` 时回调** —— 不加这个判断的话，光标每动一下都会
 * 上报一次全文，而"上报"在下游是写 store（进而可能触发落盘）。
 *
 * 不上报也没关系的那种情况（纯选区变化）本来就不该产生正文变更。
 */
export function documentSyncExtension(onChange: (text: string, changes: ChangeSet) => void,
  current?: () => string): Extension[] {
  return [
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const previous = current?.();
        const next = previous === undefined || previous.length !== update.startState.doc.length
          ? update.state.doc.toString() : spliceText(previous, update.changes);
        onChange(next, update.changes);
      }
    }),
  ];
}


// Compare slices without creating an extra, contiguous copy of a multi-MiB tab.
export function matchesText(doc: Text, text: string): boolean {
  if (doc.length !== text.length) return false;
  let offset = 0;
  for (const part of doc) {
    if (!text.startsWith(part, offset)) return false;
    offset += part.length;
  }
  return offset === text.length;
}

// Keep the store synchronous. Only visit the changed ranges, in old coordinates.
export function spliceText(text: string, changes: ChangeSet): string {
  let next = '', offset = 0;
  changes.iterChanges((from, to, _a, _b, insert) => {
    next += text.slice(offset, from) + insert.toString();
    offset = to;
  });
  return next + text.slice(offset);
}
