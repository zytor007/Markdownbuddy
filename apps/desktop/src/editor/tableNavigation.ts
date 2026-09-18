/**
 * T9c 第四批：**单元格导航** —— `Tab` / `Shift+Tab` 在表格里的一跳。
 *
 * 这是本项目**第一处 `keymap`**（此前全仓 `apps/desktop/src` 里一条都没有，
 * 键位只有 `editorBaseExtensions` 里那份"上游两张表 + 顺序"）。
 *
 * ## 三层，判据全在**能裸 Node 跑**的那两层
 *
 * | 层 | 在哪 | 能不能裸 Node 测 |
 * |---|---|---|
 * | "下一格是哪一格" | `md-editor` 的 `nextCell` / `prevCell` | ✅ |
 * | "光标该落到哪儿"（`resolveTab`） | 本文件 | ✅（`EditorState` 造得出来，`EditorView` 造不出来） |
 * | "按键 → 派发" | 本文件的 `tabCommand` | ❌ 真 DOM，只剩五行壳 |
 *
 * 这条切法与 `livePreview.ts` 是同一个路子（`docs/02` §4.3 那条纪律：
 * **判据先纯数据、后接线**）。壳那一层薄到没有决策 —— 它只做
 * "`resolveTab` 说什么就派发什么"，于是"决策错了"这件事不会藏在壳里。
 *
 * ## ⚠️ 产品决策：Tab 落在最后一格算什么
 *
 * 三个候选，结论**取第三个**：
 *
 * | 候选 | 为什么不要 |
 * |---|---|
 * | ① 新建一行（`\|  \|  \|`） | 那是**写操作**，不是导航。它要自己一套"新行长什么样"（列数 / 对齐的冒号 / 两侧空格 / 要不要匀齐），而那正是"把表写坏"的入口。属于独立一批（"表格行增删"），不与本批混 |
 * | ② 什么都不做，交回浏览器默认 | 浏览器默认 = Tab 走到**下一个可聚焦元素** ⇒ 光标**跳出编辑器**。表格里按住 Tab 走几格之后突然跳出编辑器，是那种"用户以为自己按错了"的行为 |
 * | ③ **把光标放到表外**（表后 / 表前） | 光标留在文档里、位置看得见、**一个字节都不写**。用户接着打字就得到一个表后的新段落 |
 *
 * ## ⚠️ 出表那个偏移是 `range.to + 1`，不是 `range.to`（差一位就把表写坏）
 *
 * 实测（`Table [0,33)`，源码长度 34）：**`Table.to` 正好落在最后一行的那个 `\n` 上**。
 * 于是：
 *
 * * 落在 `range.to` ⇒ 光标在 `\n` **之前**，也就是**最后一行的行尾**。
 *   用户接着打字，字符被追加到表格最后一行里 —— 轻则多出一格，重则表格塌掉。
 *   而这**不报错**：用户只是想"在表格下面写一段"。
 * * 落在 `range.to + 1` ⇒ 光标在下一行行首（没有下一行时就是文末）。打字得到新段落。
 *
 * 表前那一侧同理取 `range.from - 1`（上一个 `\n` 的位置 ⇒ 上一行的行尾），
 * 但由于**上一行是一个正常段落**，在那里打字正是用户想要的，所以不取 `- 2`。
 *
 * `+1` 会越界（表格是文末且没有收尾换行时），所以这里**要夹取** ——
 * 见 `clampOffset` 里那段关于"非有限值"的注。
 *
 * ## ⚠️ 只接管"光标真的在某一格里"的时候
 *
 * `cellAtOffset` 交回 `null` 的三种情形（分隔行上 / 行的 `\n` 上 / 不在表里）
 * 一律 `pass` ⇒ `keymap` 的 `run` 返回 `false` ⇒ **交回浏览器**。
 * 也就是说本批**没有改变"光标不在表格里时按 Tab"的行为**（那本来就是浏览器
 * 的移动焦点）—— 这是刻意的：不要顺手替用户决定编辑器外的事。
 */

import {
  cellAt,
  cellAtOffset,
  nextCell,
  prevCell,
  readTableCells,
  tableAt,
  type SourceRange,
  type SyntaxNode,
} from '@markdownbuddy/md-editor';
import { Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { fromEditorState } from './livePreview.ts';

/** 往哪个方向跳。 */
export type TabDirection = 'forward' | 'backward';

/**
 * 一次 Tab 请求的结论。
 *
 * 判别联合而不是 `SourceRange | null`：三种"没有目标格"要**做不同的事**
 * （交回浏览器 / 把光标放到表外），只有一种要**选中一格**。
 * 这与 `CellLookup` 用判别联合、而 `cellAtOffset` 不用，是同一条标准的两个方向
 * —— 判据是"调用方是不是真的要说不同的话"。
 */
export type TabTarget =
  /**
   * 选中这一格的**内容**（`cellAt` 交回的区间已经去过首尾空格）。
   * ⚠️ 零宽的格（`| a || c |` 的中间那格，两根相邻竖线之间）选中范围是**空的**
   * ⇒ 自然退化成"把光标停在那儿"，不需要为它写分支；而"全空格格"（两格空格）
   * 就是选中那两个空格 —— 两者都对。
   */
  | { readonly kind: 'cell'; readonly range: SourceRange }
  /** 表格的这一侧到头了：把光标放到**表外**这个偏移上（不写任何字符）。 */
  | { readonly kind: 'leave'; readonly offset: number }
  /** 不归我们管：交回浏览器默认（光标不在任何一格里的时候）。 */
  | { readonly kind: 'pass' };

const PASS: TabTarget = { kind: 'pass' };

/**
 * 把偏移夹进 `[0, docLength]`。
 *
 * ⚠️ 这里**该**夹取，与 `md-editor` 里"坐标越界一律 `out-of-range`、不夹取"
 * 是**两个方向**，别统一：那边夹取会把"算错了坐标"变成"编辑了另一格"（静默、
 * 且改的是用户的字节）；这边夹取只影响"光标停在哪儿"（不会改任何字节，
 * 且用户的观感是"跳到文末/文首"，是个正常结果）。**只有写操作才配得上"不夹取"。**
 *
 * ## 为什么只守 `docLength`，不守 `offset`
 *
 * * `offset` 是 `cells.range.to + 1` / `cells.range.from - 1` —— 它由语法树的
 *   区间推出，**必然是有限整数**（`md-editor` 的区间算术不产生 `NaN`）。
 *   给它再写一道 `Number.isFinite` 就是一条**运行时不可达**的分支：突变验证
 *   会把它记成"等价"，然后下一个人以为这里有两道闸，而真正能出事的那个口子
 *   反倒没人看。
 * * `docLength` 是**调用方传进来的**（`state.doc.length`），类型上就是个 `number`
 *   —— `NaN` 完全合法地通过编译。⚠️ 而 `Math.min(Math.max(NaN, 0), n)` 还是 `NaN`，
 *   夹取函数对它**无效** ⇒ 必须在入口挡住。这条是本项目的常驻规则
 *   （JS 与 Rust 两侧都过 `is_finite()`）。
 */
function clampOffset(offset: number, docLength: number): number {
  if (!Number.isFinite(docLength)) {
    return 0;
  }
  // `Math.max(0, docLength)` 那一道是给"负长度"的（同样是外来的非法输入）。
  return Math.min(Math.max(offset, 0), Math.max(0, docLength));
}

/** `resolveTab` 的入参。 */
export interface TabInput {
  /** 中性语法树（`fromEditorState` 的产物 —— 与协调者吃的是同一棵）。 */
  readonly root: SyntaxNode;
  /** 光标偏移（`selection.main.head`）。 */
  readonly offset: number;
  readonly direction: TabDirection;
  /** `state.doc.length`。出表那个偏移要拿它夹一下。 */
  readonly docLength: number;
}

/**
 * **决策**：光标 + 方向 → 该落到哪儿。纯函数，裸 Node 可测。
 *
 * 步骤与"每一步失败时的立场"：
 *
 * 1. 光标不在任何一张表里 ⇒ `pass`（连表都找不到时不必谈格）。
 * 2. 光标不在任何一格里（分隔行 / 行的 `\n`）⇒ `pass`。
 * 3. 有下一格 ⇒ 选中它。
 * 4. 没有下一格 ⇒ 把光标放到表外（`leave`）。
 *
 * ## 为什么要先 `tableAt` 再 `cellAtOffset`，不能直接扫全树的 `TableCell`
 *
 * `TableCell` 只覆盖**非空**格的节点（空格格没有节点，见 `table.ts` 文件头注），
 * 于是"直接找包含光标的最内层 `TableCell`"这条更短的路会**漏掉空格的格** ——
 * 而"点进一个空格子想打字"恰恰是最常见的动作。所以必须走到
 * "具体哪张表 + `readTableCells` 的推导"，那条推导在 `table.ts` 里。
 *
 * ⚠️ 每次按键都会把整棵语法树转一遍中性形状（与协调者每帧做的**是同一件事**，
 * 所以这不是本批新增的量级）。真要优化时**先量**：`syntaxTree(state).resolveInner`
 * 能只取光标附近那一支 —— 但它会把 Lezer 的节点形状引回来，而 `readTableCells`
 * 吃的是中性形状。别凭"看起来能更快"改。
 */
export function resolveTab(input: TabInput): TabTarget {
  const table = tableAt(input.root, input.offset);
  if (table === null) {
    return PASS;
  }

  // 形状上不可达（`tableAt` 只交回 `Table`），但类型上要收窄 —— 与
  // `livePreview.ts` 里那些"理论不可达"的收窄同一个立场：不硬转，给个明确的出口。
  const cells = readTableCells(table);
  if (cells === null) {
    return PASS;
  }

  const ref = cellAtOffset(cells, input.offset);
  if (ref === null) {
    return PASS;
  }

  const target = input.direction === 'forward' ? nextCell(cells, ref) : prevCell(cells, ref);
  if (target === null) {
    // 表边界。⚠️ `+1` / `-1` 的理由见文件头注那块"差一位就把表写坏"。
    const raw = input.direction === 'forward' ? cells.range.to + 1 : cells.range.from - 1;
    return { kind: 'leave', offset: clampOffset(raw, input.docLength) };
  }

  // 类型收窄（`CellLookup` 是判别联合）。⚠️ 这一句**不是运行时保险**：
  // `nextCell` / `prevCell` 只交回通过 `isRealCell` 的坐标，所以恒为 `cell`
  // —— 那条等价由 `md-editor` 的 `table.test.ts` 逐格扫描守着。
  // 万一真分叉了，`pass`（交回浏览器）比"猜一格"安全。
  const lookup = cellAt(cells, target);
  return lookup.kind === 'cell' ? { kind: 'cell', range: lookup.range } : PASS;
}

/**
 * 一条 `Tab` / `Shift+Tab` 命令。
 *
 * ## 选中**整格内容**，而不是把光标放到格首
 *
 * `cellAt` 交回的区间已经去过首尾空格，所以"选中它"就等于"选中用户看得见的那段
 * 内容"。好处有两个：接着打字直接**替换**该格（表格里最常见的动作）；
 * 而**零宽**的格（`from === to`）自然退化成光标，不需要为它写一个分支
 * （"全空格格"则真的选中那几个空格 —— 也是对的，见 `TabTarget`）。
 *
 * ## ⚠️ 命令是**模块级单例**，不是每次 `tableNavigation()` 现造一个闭包
 *
 * 两个理由，第一个是判据上的：
 *
 * 1. 写成一个 `tabCommand(direction)` 工厂、每次现造的话，两次
 *    `tableNavigation()` 交回的是**两个不同的函数** —— 于是"编辑态装的
 *    是不是我们这套绑定"这件事在测试里**只能比数量**，而"有两条 Tab"这种断言
 *    别的扩展也能满足。单例之后可以直接比函数身份（`tableNavigation.test.ts`
 *    那条就是）。
 * 2. CM 自己那两张键表（`defaultKeymap` / `markdownKeymap`）里每一条也都是
 *    模块级的具名函数，不是就地造的闭包 —— 跟着上游的形状走，`keymap` facet
 *    的值在两次会话之间才是稳定的。
 */
function tabCommand(direction: TabDirection): (view: EditorView) => boolean {
  return (view: EditorView): boolean => {
    const target = resolveTab({
      root: fromEditorState(view.state),
      offset: view.state.selection.main.head,
      direction,
      docLength: view.state.doc.length,
    });

    if (target.kind === 'pass') {
      return false;
    }
    if (target.kind === 'leave') {
      view.dispatch({ selection: { anchor: target.offset }, scrollIntoView: true });
      return true;
    }
    view.dispatch({
      selection: { anchor: target.range.from, head: target.range.to },
      scrollIntoView: true,
    });
    return true;
  };
}

/** 往右一格 / 往左一格。见到 `tabCommand` 那段注第 1 条为什么要单例。 */
const tabForward = tabCommand('forward');
const tabBackward = tabCommand('backward');

/**
 * 表格导航扩展。装进**编辑态那一段**（`livePreviewExtensions`），源码态不带。
 *
 * ## ⚠️ 为什么是 `Prec.high`，而不是跟旁边那条一样的 `Prec.low`
 *
 * `editorBaseExtensions` 里那份 `[defaultKeymap, historyKeymap]` 用 `Prec.low`
 * 是为了**让**给 markdown 的 `Enter`（列表续行）。这里方向相反：表格里的 Tab
 * 是一条**语义更具体**的绑定，"在这一格里往右走一格"应当压过任何一般性的
 * Tab 语义（缩进 / 缩进列表 —— 那两件事在 markdown 编辑器里迟早会有人加，
 * 而它们在表格里都是错的 affordance）。
 *
 * ⚠️ 实测（本批）：`defaultKeymap` 与 `markdownKeymap` **今天都没有 Tab**
 * （后者只有 `Enter` / `Backspace`），所以 `Prec.high` 与"不包 `Prec`"
 * **当下等价** —— 这是个**前提**，`tableNavigation.test.ts` 里有一条专门钉它。
 * 哪天上游或我们自己往那两张表里加了 Tab，那条前提先红，届时优先级要重新想一遍，
 * 而不是靠"谁写在前面"碰运气。
 *
 * ⚠️ **不许**用 `Prec.highest`：它会把这条绑定抬到 `markdownKeymap` 之上，
 * 而 `Enter` / `Backspace` 的先后是那份 `Prec.low` 的整个理由
 * （`editorExtensions.ts` 文件头那张表）。本扩展只绑两个键，但优先级是**整组**
 * 生效的，用 `highest` 等于顺手改了别人那两条的命运。
 */
export function tableNavigation(): Extension {
  return Prec.high(
    keymap.of([
      { key: 'Tab', run: tabForward },
      { key: 'Shift-Tab', run: tabBackward },
    ]),
  );
}
