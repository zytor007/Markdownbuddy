/**
 * T9c 第六批 · **坐标通道 ③**：`{ 表起点, 格坐标 }` → 源码里那一段。
 *
 * 这是"点了阅读态表格里的一格，切到编辑态光标落到那一格"这条路的最后一段，
 * 也是**唯一**一处做决策的地方。它的上一层（`EditorPane` 里那个 effect）只剩
 * 五行"问它要什么、把结论派发出去"。
 *
 * ## 为什么决策在这里而不是在组件里
 *
 * 本仓没有 `.test.tsx`、也没有 jsdom，所以写在组件里的判断只能靠真机上点一下
 * 看对不对 —— 而这条路**错了不报错**：错一格的症状是"光标停在另一格上"，
 * 错一张表是"光标跳到另一张表上"，两种看起来都像"功能生效了"。
 *
 * 于是判据全在这里：入参是中性语法树（`fromEditorState` 的产物）+ 一行的范围 +
 * 一格坐标，交回判别联合。裸 Node 可测（与 `tableNavigation.ts` 的 `resolveTab`
 * 同一个路子 —— 那是本项目第一处 `keymap` 的决策层）。
 *
 * ## ⚠️ 为什么入参是"**一行**"而不是"表起点那个偏移"
 *
 * 因为 `tableAt(root, tableStart)` **实测不成立**：表格的块区间从行首开始，
 * 而 lezer 的 `Table.from` 在缩进**之后**，所以顶层表缩进 1–3 个空格时
 * `tableAt` 交回 `null` ⇒ 点了什么都不发生。实测数据与理由在
 * `md-editor/table.ts` 的 `tableOnLine` 头注里（7 条语料，4 条中招）。
 *
 * 调用方拿 `state.doc.lineAt(offset)` 把偏移换成行范围 —— 那是 CM 的 `Text`，
 * 本层零正文，不必再实现一份行切分（两份口径迟早只改一处，工作约定 7）。
 *
 * ## ⚠️ 四种"没有区间"是**四件事**
 *
 * | reason | 什么情况 | 今天用户看到 |
 * |---|---|---|
 * | `no-table` | 这一行上没有顶层表（坐标过期了，或那一格在引用块 / 列表项里的表里） | 什么都不发生 |
 * | `no-cells` | 找到了 `Table` 节点但读不出格（形状异常） | 什么都不发生 |
 * | `no-cell` | 阅读态有这一格、源码里没有位置（**表体比表头窄**，那几列是补空出来的）。⚠️ 列号**太大**也落这里 —— `cellAt` 只认源码一侧，它拿不到"阅读态这一行有多宽"（那是 markdown-it 的补空结论） | 什么都不发生 |
 * | `out-of-range` | **行**号 / 列号本身不成立（行越界、负数、非整数） | 什么都不发生 |
 *
 * 今天四种都是**静默**的（`EditorPane` 什么都不做）—— 这是刻意的：一次点击
 * 定位失败不值得弹一条横幅，而"点了没反应"至少不会把用户带到**错的地方**。
 * 判别联合留在这儿，是为了将来真要写文案时不必重新推导一遍这四种的区别
 * （`md-editor` 的 `CellLookup` 出于同一个理由也是判别联合）。
 *
 * ## ⚠️ 第八批把 `no-cell` 那一格的话补上了（2026-09-18）
 *
 * 上一段那个"静默是刻意的"**只对三种成立**。`no-cell` 是例外，理由是本批**实测**
 * 出来的：markdown-it 在**解析阶段**（token 流）就把比表头窄的行补齐了
 * （`| 1 |` 在三列表里，`td_open` 就是三个、后两个 inline 内容为空串）——
 * 于是 `paint.ts` 会给这些**补出来的格**写 `data-row` / `data-column`，
 * 于是用户点的是**一个看得见的格子**，切到编辑态之后**光标没动**。
 *
 * "点了没反应"在这三种上无所谓（用户点的是空白处），在 `no-cell` 上会被读成
 * "**这个功能坏了**" —— 尤其因为这条通道在阅读态本来就**零反馈**
 * （`pendingSelection` 是内部状态，点了没有任何视觉变化）。
 *
 * 所以：**横幅仍然不要**（一次点击配不上，这条立场不变），但那句话要给，
 * 位置在状态栏 —— 它跟着"上一次定位的结论"这个状态走，而不是弹一下就没。
 * 文案键在下面的 `REVEAL_MISS_KEYS` 里（按 `reason` 查键，字在语言表）。
 */

import { markdownLanguage } from '@codemirror/lang-markdown';
import type { Text } from '@codemirror/state';
import type { CellSelection } from '../app/table-selection.ts';

import { MESSAGE_KEYS, type MessageKey } from '@markdownbuddy/md-render';

import {
  cellAt,
  readTableCells,
  tableOnLine,
  fromLezerTree,
  type CellRef,
  type SourceRange,
  type SyntaxNode,
} from '@markdownbuddy/md-editor';

import { t } from '../locales/i18n.ts';

/** 定位失败的四种原因。见文件头那张表。 */
export type RevealMiss = 'no-table' | 'no-cells' | 'no-cell' | 'out-of-range';

/**
 * 一次定位请求的结论。
 *
 * 判别联合而不是 `SourceRange | null`：只有一种情况要"选中一段"，
 * 另外四种各自对应不同的坏法（见文件头）。这与 `tableNavigation.ts` 的
 * `TabTarget` 是同一条标准 —— 判据是"调用方是不是真的要说不同的话"。
 */
export type RevealTarget =
  /** 选中这一格的**内容**（`cellAt` 交回的区间已经去过首尾空格）。 */
  | { readonly kind: 'cell'; readonly range: SourceRange }
  /** 没得选。`reason` 只用于断言与将来的文案。 */
  | { readonly kind: 'miss'; readonly reason: RevealMiss };

export interface RevealInput {
  /** 中性语法树（`fromEditorState` 的产物 —— 与协调者吃的是同一棵）。 */
  readonly root: SyntaxNode;
  /** 表第一行在源码里的范围（`state.doc.lineAt(tableStart)`）。 */
  readonly line: SourceRange;
  readonly ref: CellRef;
}

/**
 * **决策**：`{ 行, 格坐标 }` → 该选中哪一段。纯函数，裸 Node 可测。
 *
 * 步骤与每一步失败时的立场：
 *
 * 1. 这一行上没有顶层表 ⇒ `no-table`（**不**退而求其次去 `tableAt`：那正是
 *    实测会落空的那条路，而且它落空时**看起来**像"坐标算错了"，会把人引错方向）。
 * 2. 读不出格 ⇒ `no-cells`（形状异常，`readTableCells` 的守卫）。
 * 3. 坐标不成立 / 这一列是补空出来的 ⇒ 原样透传 `CellLookup` 的那两个 kind。
 * 4. 其余 ⇒ 交回那一格的区间。
 *
 * ## 选中整格内容，而不是把光标放到格首
 *
 * 与 `Tab` 导航（`resolveTab`）同一个选择：`cellAt` 交回的区间已经去过首尾空格，
 * 所以"选中它"就是"选中用户看得见的那段内容"。接着打字直接**替换**该格 ——
 * 这是表格里最常见的动作；而零宽的格（`| a || c |` 的中间那格）自然退化成
 * "把光标停在那儿"，不需要为它写分支。
 */
export function resolveReveal(input: RevealInput): RevealTarget {
  const table = tableOnLine(input.root, input.line);
  if (table === null) {
    return { kind: 'miss', reason: 'no-table' };
  }

  // 形状上不可达（`tableOnLine` 只交回 `Table`），但类型上要收窄 —— 与
  // `tableNavigation.ts` 里那些"理论不可达"的收窄同一个立场：不硬转，给个出口。
  const cells = readTableCells(table);
  if (cells === null) {
    return { kind: 'miss', reason: 'no-cells' };
  }

  const lookup = cellAt(cells, input.ref);
  return lookup.kind === 'cell'
    ? { kind: 'cell', range: lookup.range }
    : { kind: 'miss', reason: lookup.kind };
}

/**
 * 首次创建编辑器时，CodeMirror 的后台语法树可能只覆盖文首。阅读器已经给出了
 * 所点顶层表的完整区间，直接用编辑器的 GFM 语法解析这张表即可取得格子的绝对偏移。
 */
export function revealInDocument(doc: Text, selection: CellSelection): RevealTarget {
  const { from, to } = selection.table;
  if (from < 0 || from >= to || to > doc.length || doc.lineAt(from).from !== from) {
    return { kind: 'miss', reason: 'no-table' };
  }

  const source = doc.sliceString(from, to);
  const root = fromLezerTree(markdownLanguage.parser.parse(source).topNode);
  const target = resolveReveal({
    root,
    line: { from: 0, to: doc.lineAt(from).to - from },
    ref: selection.ref,
  });
  if (target.kind === 'miss') return target;
  return { kind: 'cell', range: { from: from + target.range.from, to: from + target.range.to } };
}

/**
 * 这次定位的**结论**，投影成"要不要说、说哪一种"：`null` = 成功。
 *
 * 为什么单开一个函数而不是在组件里写一行三元：本仓没有 `.test.tsx`，写在组件
 * 里的判断只能靠真机上点一下看 —— 而这一行**恰好是接线的全部内容**
 * （`EditorPane` 里现在只剩 `settledRef.current(revealOutcome(target))`，零判断）。
 * 抽出来之后"成功交 `null`、失败交那一种 `reason`"就有了机器判据。
 *
 * ⚠️ 它**不查表**（不知道有没有文案）—— 那是 `revealMissCopy` 的事。
 * 分开的理由：状态里要记的是**事实**（哪种失败），不是"要不要显示"。
 */
export function revealOutcome(target: RevealTarget): RevealMiss | null {
  return target.kind === 'cell' ? null : target.reason;
}

/**
 * 定位失败时要给用户看的两段字。
 *
 * 分成两段不是排版喜好：状态栏上那一项**宽度是硬约束**（它旁边还挤着编码、
 * 行尾、字节数、进度），而完整解释只能放 `title` —— 这是 `StatusBar` 里
 * 每一项都有的分工，这里只是照办。
 */
export interface RevealMissCopy {
  /** 状态栏上那一小段。**尽量短** —— 它是常驻项，不是弹窗。 */
  readonly label: string;
  /** `title` 里的完整解释。用户看不到的东西（为什么、怎么办）都在这里。 */
  readonly detail: string;
}

/**
 * ⚠️ **只有 `no-cell` 有文案**，另外三种查出来是 `undefined`。
 *
 * 这不是漏了：那三种在构造上就到不了（见文件头那张表 —— 坐标全部来自
 * `paint.ts` 写下的合法整数，点击时只读取顶层表的块区间）。
 * 给一条**不可达**的分支编一句人话，等于把"这里应该什么都不发生"
 * 改写成"这里会显示一句话"，而下一个人会以为它真的会出现。
 *
 * 与 `app/save.ts` 的 `saveFailureMessage` 同一条纪律：**按 code 查表，
 * 表里没有就不渲染**。区别只是那边查的是 `error.code`（跨 IPC 的稳定契约，
 * 所以还要导出 `KNOWN_SAVE_FAILURE_CODES` 去跟 Rust 对账），这边查的是本模块
 * 自己的判别联合 —— 不需要对账，也就不导出键列表（用例直接逐个问）。
 */
/**
 * 定位失败时要给用户看的两段字的**键**（T12d2）。
 *
 * ⚠️ 这里存的是**键**而不是字：模块级取值（`t(...)` 写在常量里）会在 import 那一刻
 * 就把字翻好，切语言时它永远不会变 —— 而 `revealMissCopy` 是**渲染时**被
 * `StatusBar` 调的（`const missCopy = revealMissCopy(revealMiss)`），所以字必须在
 * 那一刻才取。键放这里，"哪一条对应哪一句"仍旧只有一处。
 */
const REVEAL_MISS_KEYS: Partial<
  Record<RevealMiss, { readonly label: MessageKey; readonly detail: MessageKey }>
> = {
  'no-cell': {
    label: MESSAGE_KEYS.revealNoCellLabel,
    detail: MESSAGE_KEYS.revealNoCellDetail,
  },
};

/**
 * 这一次定位失败该说什么；不该说的（或构造上到不了的）交回 `null`。
 *
 * 调用方**必须**把 `null` 当"什么都不显示"，不许兜一句通用文案 ——
 * 那会把"这里缺一条文案"这个可见信号盖住（`Banners.tsx` 头注对
 * `saveFailureMessage` 的 `null` 说的是同一件事）。
 */
export function revealMissCopy(reason: RevealMiss): RevealMissCopy | null {
  const keys = REVEAL_MISS_KEYS[reason];
  if (keys === undefined) {
    return null;
  }
  // ⚠️ **在这里取字**（而不是在表里存好）：调用方是
  // `StatusBar` 的渲染路径，所以每次渲染都会重取一次 —— 切语言就跟着变。
  return { label: t(keys.label), detail: t(keys.detail) };
}
