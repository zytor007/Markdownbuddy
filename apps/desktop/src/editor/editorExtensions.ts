import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { LOCALES } from '../locales/i18n.ts';
/**
 * 三态 → CodeMirror 扩展。**这是"编辑器该带什么"的唯一口径。**
 *
 * 在此之前那条口径散在三个地方：`App.tsx` 里没有（编辑器还没接进去）、
 * `livePreview.ts` 里也没有（它只导出零件）、而 `editor/test-doc.ts` 里
 * **有一份手写的**（`[markdown(...), livePreviewStateField]`）。第三处最危险：
 * 它长得完全像生产代码，所以"编辑态该带哪些扩展"这个问题会有两个答案，
 * 而测试问的是夹具那一份 —— 生产那边改了、夹具没改，用例照样全绿。
 * 现在夹具改成调这里（见 `test-doc.ts` 的注），那份手写的口径没了。
 *
 * ## 三个导出，各管一段
 *
 * | 导出 | 是什么 | 谁用 |
 * |---|---|---|
 * | `editorBaseExtensions()` | 两档**共用**的底座（解析器 + 撤销 + 键位 + 折行） | `session.ts` 的 `initialStateFor` |
 * | `livePreviewExtensions(options)` | **只有编辑态**有的那三条（field + 协调者 + 表格导航） | `modeExtensionsFor` |
 * | `modeExtensionsFor(mode, options)` | **与档有关**的那一段（编辑态 = 上面三条，源码态 = 空） | `session.ts` 的 `initialStateFor` / `reconfigureFor` |
 *
 * ## ⚠️ 为什么底座与"与档有关的那一段"必须分开导出
 *
 * 因为切档要用 `Compartment` 重配，而**重配会把它包住的东西整个换掉**。
 * 实测（`@codemirror/state` 6.7.5 + `@codemirror/commands` 6.11.1）：
 *
 * | 做法 | 撤销历史 |
 * |---|---|
 * | `Compartment` 包住 `history()`，重配成**另一个** `history()` | **保住了**（1 → 1）—— 因为 `history()` 两次交回的是**同一个** `StateField` 实例 |
 * | `Compartment` 包住 `history()`，重配成**空** | **丢了**（1 → 0） |
 * | `history()` 在 `Compartment` **外面**，只重配别的 | 保住了（1 → 1） |
 *
 * 第二行是关键：**字段一旦不在新配置里，它的值就没了**。第一行之所以"保住了"，
 * 靠的是"所有字段都是模块级单例"这个**库内部实现的巧合** —— 哪天上游把
 * `history()` 改成每次新建字段（那是完全合法的实现），第一行就会静默变成第二行，
 * 而症状是"每切一次档，撤销历史清空一次"：用户按 `Mod+Z` 发现退不回去，
 * 但没有任何报错。
 *
 * 所以这里把两段分开：**`Compartment` 只包 `modeExtensionsFor` 的结果**，
 * 底座永远在外面。这样"切档动不到撤销历史"是**结构上**成立的，
 * 不依赖任何库内部实现。判据在 `session.test.ts`（用 `undoDepth` 数）。
 *
 * ## ⚠️ 本批**刻意不放**的两样东西
 *
 * * **语法高亮**（`syntaxHighlighting` / `HighlightStyle`）。看着该有，但
 *   `md-tokens` 里**没有**任何语法角色（全仓 grep 不到），而
 *   `defaultHighlightStyle` 的颜色是给浅色底写死的 —— 暗色主题下对比度不合格，
 *   且它绕过了 token 纪律。要做就得先在 `md-tokens` 里补一组角色 + 对比度要求，
 *   那是独立一批。**不许拿 `defaultHighlightStyle` 顶一下。**
 * * **`drawSelection()`**。它要一组选中色（`md-tokens` 有 `selection` 角色），
 *   属于样式活；本批没有 CSS，接上去只会得到一套没调过的光标。
 * * **`@codemirror/search` 已接入**。它负责编辑 / 源码态的 `Mod+F`、面板状态、
 *   当前命中和替换动作；阅读态仍由外壳的 `FindBar` 负责块级结果与正文高亮。
 *   两者共享快捷键真源，但不共享当前命中状态。面板的外壳样式在
 *   `styles/app.css`，语言短语由 `searchPhrasesFor` 注入。
 */

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { search, searchKeymap } from '@codemirror/search';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import type { LanguageChoice } from '../locales/languages.ts';
import {
  createLivePreviewCoordinator,
  livePreviewStateField,
  type WidgetPort,
} from './livePreview.ts';
import { livePreviewEnabled, type EditorMode } from './modes.ts';
import { tableNavigation } from './tableNavigation.ts';

export interface EditorExtensionOptions {
  /**
   * 渲染端口。**必需**，不是可选：实时预览的全部意义就是"把围栏换成 DOM"，
   * 给个默认值只会让"忘了传端口"变成"编辑器里什么都不渲染"——
   * 那是静默故障（`MarkdownWidget` 的注里已经有同一条教训）。
   */
  readonly port: WidgetPort;
  /** CodeMirror 面板短语。空表回退到它自己的英文短语。 */
  readonly phrases?: Readonly<Record<string, string>>;
  /**
   * 调用方追加的扩展，**排在最后**、且**与档无关**（所以不进 `Compartment`）。
   * 留这个口子是给 `EditorPane` 用的：文档同步的 `updateListener` 是**接线**，
   * 两档都要 —— 它既不属于"编辑器的底座"，也不属于"某一档"。
   */
  readonly extra?: readonly Extension[];
}

// CodeMirror uses its original English phrase as the lookup key. Keep its
// positional dollar placeholders intact until EditorState.phrase is called.
export function searchPhrasesFor(language: LanguageChoice): Readonly<Record<string, string>> {
  const { table } = LOCALES[language];
  return {
    'Find': table[MESSAGE_KEYS.cmFind],
    'Replace': table[MESSAGE_KEYS.cmReplaceLabel],
    'next': table[MESSAGE_KEYS.cmNext],
    'previous': table[MESSAGE_KEYS.cmPrevious],
    'all': table[MESSAGE_KEYS.cmAll],
    'match case': table[MESSAGE_KEYS.cmCase],
    'regexp': table[MESSAGE_KEYS.cmRegexp],
    'by word': table[MESSAGE_KEYS.cmWord],
    'replace': table[MESSAGE_KEYS.cmReplace],
    'replace all': table[MESSAGE_KEYS.cmReplaceAll],
    'close': table[MESSAGE_KEYS.cmClose],
    'current match': table[MESSAGE_KEYS.cmMatch],
    'on line': table[MESSAGE_KEYS.cmLine],
    'replaced $ matches': table[MESSAGE_KEYS.cmReplaced],
    'replaced match on line $': table[MESSAGE_KEYS.cmReplacedLine],
    'Go to line': table[MESSAGE_KEYS.cmGoToLine],
    'go': table[MESSAGE_KEYS.cmGo],
    'Control character': table[MESSAGE_KEYS.cmControl],
  };
}

/**
 * 两档**共用**的底座。
 *
 * 每次调用交回**新数组**（`Extension[]` 不是 `readonly`）：扩展对象本身是
 * 不可变的、可以复用，但"这一批"是调用方的，交给它自己拼。
 *
 * ⚠️ **这一段绝不能进 `Compartment`**（理由见文件头注那张表）。
 */
export function editorBaseExtensions(options: {
  readonly phrases?: Readonly<Record<string, string>>;
} = {}): Extension[] {
  return [
    // ⚠️ `base: markdownLanguage` 不能省。`markdown()` 的默认是 **CommonMark**：
    // 表格、任务列表、删除线**一个都不解析**，而症状是那三种构造在编辑态
    // **静默不装饰**（照旧显示源码），所有断言还是绿的。
    // `markdownLanguage` = GFM + Subscript + Superscript + Emoji。
    markdown({ base: markdownLanguage }),

    // 编辑态与阅读态都需要同一套字面查找行为。面板由 CodeMirror 管理，
    // `phrases` 只负责把它的可见文案接到应用语言。
    search({ top: true, literal: true }),
    keymap.of(searchKeymap),

    ...(options.phrases === undefined ? [] : [EditorState.phrases.of(options.phrases)]),

    // 撤销 / 重做。一个没有 `Mod+Z` 的文本框是坏的，不是"少个功能"。
    EditorState.allowMultipleSelections.of(true),
    history(),

    // ⚠️ `markdown()` **自带** `markdownKeymap`（`addKeymap` 默认为 `true`），
    // 而且它是**带优先级**装进去的（lang-markdown 6.5.2 第 424 行）：
    //
    //     support.push(Prec.high(keymap.of(markdownKeymap)));
    //
    // 所以这里**不能再加一遍**，要调顺序也只能在**优先级**上做文章。
    //
    // ## 为什么顺序要紧
    //
    // `Enter` / `Backspace` 与 `defaultKeymap` 是**重叠**的（默认表也绑了
    // `Enter` → `insertNewlineAndIndent`、`Backspace` → `deleteCharBackward`）。
    // `@codemirror/view` 的做法是**不覆盖、把两个 `run` 都推进同一个数组**
    // （`binding.run.push(command)`，6.43.12 实测），然后按顺序试到第一个返回
    // `true` 的为止 —— 谁在前谁生效。
    //
    // ## ⚠️ `Prec.low` 才是真正决定这件事的那一句，不是保险
    //
    // markdown 那边是 `Prec.high`（1），所以三种写法**今天**都能得到正确结果：
    //
    // | 我们这边 | 结果 |
    // |---|---|
    // | 不包 `Prec`（默认 0） | markdown 在前 ✓ —— 但这是**位置运气**，把这两行调个序就反过来 |
    // | `Prec.high`（1） | 与 markdown **打平**，再按数组顺序决定 ⇒ 又变回位置运气 |
    // | **`Prec.low`（-1）** | **无论写在哪一行，markdown 都在前** ✓ |
    //
    // 只有第三种**不依赖位置**。写成前两种的话，症状是"在列表里按回车不再续行"
    // —— 看得见，但很容易被当成别的问题去查。
    Prec.low(keymap.of([...defaultKeymap, ...historyKeymap])),

    // 长行折行。markdown 文档里一行就是一段，不折行等于每次都要横向拖。
    EditorView.lineWrapping,
  ];
}

/**
 * **只有编辑态**有的那三条。
 *
 * 顺序也是刻意的：field 在前、协调者在后 —— 协调者 `update` 时要用
 * `dispatch` 往 field 里写，field 得先在。表格导航排在最后：它是**两条键位**，
 * 与那两个成员没有任何依赖关系，排哪儿都对，写在这里是为了"编辑态那一段"
 * 只有一个出口（`modeExtensionsFor` 直接返回它的结果）。
 *
 * ## ⚠️ 表格导航为什么在**编辑态**而不是底座
 *
 * `editorBaseExtensions` 那条"两档共用"的线是按**是否需要渲染**划的
 * （解析器 / 撤销 / 键位 / 折行 —— 都不需要 DOM），不是按"是不是编辑功能"。
 * 表格导航看着像后者，其实卡在前者上：它回答的是"阅读态的**哪一格**"，
 * 而**阅读态只存在于编辑档**（源码档里那张表是六个竖线加一堆减号，没有"格"
 * 这个对象）。放进底座的后果具体而隐蔽：源码档里按 Tab 也会跳到"某一格"，
 * 而用户在那儿看到的是一片源码 —— 一个没有任何视觉线索可依的跳转。
 */
export function livePreviewExtensions(options: { readonly port: WidgetPort }): Extension[] {
  return [
    livePreviewStateField,
    createLivePreviewCoordinator({ port: options.port }),
    tableNavigation(),
  ];
}

/**
 * 三态 → **与档有关**的那一段。源码态交回空数组。
 *
 * 这一段是 `Compartment` 的**全部内容**（见文件头注）。于是"两档的差别只有
 * 编辑态那三条"这条命题在这里是**看得见**的：编辑态三条、源码态零条。
 *
 * 交回空数组而不是 `null`：`Compartment.of` / `reconfigure` 收的是扩展，
 * 而 `[]` 正是"这一档什么额外扩展都不加"的唯一写法（`reconfigure([])`
 * 也就是"把这一段清空"）。
 */
export function modeExtensionsFor(
  mode: EditorMode,
  options: { readonly port: WidgetPort },
): Extension[] {
  return livePreviewEnabled(mode) ? livePreviewExtensions(options) : [];
}
