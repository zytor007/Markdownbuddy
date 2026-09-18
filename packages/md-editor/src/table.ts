/**
 * 表格原地编辑的**纯数据核心**：`(行, 列) → 源文档区间`。
 *
 * ## 为什么这一层是 T9c 的全部难点
 *
 * 红线 2：**编辑 = 改源文档的字节**，不是改渲染树。于是"用户点了第 2 行第 3 格"
 * 必须翻译成"源码里 `[from, to)` 那一段"。翻译错一格，用户就会在**别的地方**
 * 看见改动 —— 而这类错不报错。
 *
 * ## 区间从哪来：语法树，不是自己扫源码
 *
 * T9c 的交接提示词里写的是"在 `md-render/src/table/edit.ts` 写个纯函数"。
 * **实测之后改了**（偏离已记进 `docs/04` §2.3）：
 *
 * * `md-render` 的表格模型是从 **markdown-it 的渲染树**读出来的，而那棵树里
 *   **一个源码位置都没有**（`TableRow.index` 是**逻辑行号**，不是文件字节偏移）。
 *   在那个包里做这件事，只能拿源码文本重新扫一遍 —— 那会是**第三份**表格
 *   切分口径（前两份是 markdown-it 与 lezer），而三份口径迟早分叉。
 * * 而 `@lezer/markdown` 的 GFM 语法**已经给出了 `TableCell` 的精确区间**
 *   （实测，含 `x \| y` 这种带转义的：区间是 `[26,32)`，里面的 `Escape` 是子节点）。
 *
 * 所以区间取自**编辑态自己那棵语法树**（与装饰计划同一棵），本模块只做两件事：
 * 把树上的区间收成一格一格的表，以及把"阅读态列坐标"翻译上去。
 *
 * ⚠️ 另外两条实测出来的上游脾气（细节写在 `readRow` 里，改之前先读那两段注释）：
 *
 * 1. **行节点的右边界在行尾**：`| a | b |␣␣␣` 的 `TableHeader.to` 落在最后那个
 *    空格**之后** ⇒ "这一行到哪儿结束"不能用"最后一个子节点是不是竖线"来推。
 * 2. **整条分隔行是 `Table` 的直接子节点**、与行**平级** —— 它不在任何行的
 *    `children` 里（`| --- | --- |` 是**一个** 13 字符宽的 `TableDelimiter`）。
 *
 * ## ⚠️ 两套解析器在表格上**只差一处**：参差行（全部实测，别凭印象改）
 *
 * | 构造 | 语法树（编辑态） | markdown-it（阅读态） | 一致 |
 * |---|---|---|---|
 * | `\| a \| b \|` / 无首尾竖线 | 2 格 | 2 格 | ✓ |
 * | 转义 `\|`（`x \| y`） | 1 格 | 1 格 | ✓ |
 * | **行内代码里的 `\|`**（`` `x \| y` ``） | **2 格** | **2 格** | ✓ 两边都是"先按竖线切、再解析行内" |
 * | 链接里的 `\|`（`[x \| y](…)`） | 2 格 | 2 格 | ✓ |
 * | 全角 `｜` | 1 格 | 1 格 | ✓（都不切） |
 * | 表头列数 ≠ 分隔行列数 | **整张表不是表**（退化成 `Paragraph`） | 不渲染成表 | ✓ |
 * | **表体比表头窄**（`\| 1 \|` / 表头 3 列） | **1 格** | **3 格**（补空） | ✗ |
 * | **表体比表头宽**（表头 2 列、写了 4 格） | **4 格** | **2 格**（截断） | ✗ |
 * | **空单元格**（`\|  \|  \|`） | **0 个 `TableCell` 节点** | 2 格（空串） | ✗（节点缺席，不是格缺席） |
 *
 * 四条分叉全部落在"参差 / 空格"上。本模块的立场：
 *
 * 1. **不替 markdown-it 补齐。** `cellAt` 只回答"源码里这一格在哪"，
 *    不回答"阅读态的第三格在哪"。
 * 2. **空单元格要能编辑。** 语法树不为空格发节点，但它两侧的 `TableDelimiter`
 *    是有的 ⇒ 这一格的区间由**相邻竖线**推出来（见 `readRow`）。不推的话，
 *    "点进一个空格子想打字"会得到"这一格不存在"，而那是最常见的编辑动作。
 * 3. **推导只在节点缺席时兜底**：有 `TableCell` 节点就用它的精确区间
 *    （lezer 已经去过首尾空格）—— 于是上游哪天开始给空格发节点，这段推导
 *    自动让位，不需要改判据。
 *
 * ## ⚠️ 传进来的行号必须是 `TableRow.index`，不是数组下标
 *
 * `TableRow.index` 是**原始行号**（表头 0、表体从 1 起），排序之后数组顺序会变
 * 而它不变 —— 这正是"排序绝不落盘"那条红线的前提（`table/model.ts` 的注释）。
 * 拿数组下标来查，症状是"排完序点一格，改到了另一行"。
 */

import { type SourceRange, type SyntaxNode } from './syntax.ts';

/** 阅读态的格坐标。`row` 是 `TableRow.index`（0 = 表头），`column` 从 0 起。 */
export interface CellRef {
  readonly row: number;
  readonly column: number;
}

/** 一行在源码里的样子。 */
export interface TableRowCells {
  /** 这一行的区间（**含**首尾竖线）—— 用来核"这一行到底是哪一行"。 */
  readonly range: SourceRange;
  /**
   * 每格的区间，按源码顺序。
   *
   * * 有 `TableCell` 节点的格 ⇒ 节点的精确区间（首尾已去空格：`|  a  |` → `a`）。
   * * 空格的格 ⇒ 相邻竖线之间的那段（可能全是空格，也可能长度 0）。
   */
  readonly cells: readonly SourceRange[];
}

/** 一张表在源码里的样子。 */
export interface TableCells {
  /** `Table` 节点自己的区间。 */
  readonly range: SourceRange;
  /** 表头行。GFM 保证有；手造的树里可能是空的（`cells: []`）。 */
  readonly header: TableRowCells;
  /** 表体各行，**按源码顺序** —— 第 `i` 项对应 `TableRow.index === i + 1`。 */
  readonly body: readonly TableRowCells[];
}

/**
 * 查一格的结果。
 *
 * 判别联合而不是"返回 `null` 完事"：三种"没有区间"是**三件事**，
 * 界面上要说的话也不同（见 `docs/04` §3 T9c）。
 */
export type CellLookup =
  /** 源码里有这一格（可能是空格子）。`range` 就是原地编辑要替换的那一段。 */
  | { readonly kind: 'cell'; readonly range: SourceRange }
  /** 阅读态有这一格（被**补空**出来的），源码里没有它的位置：这一行写得比表头窄。 */
  | { readonly kind: 'no-cell' }
  /** 坐标本身不成立：行不存在（只有表头 / 表体不到那一行）或列是负的。 */
  | { readonly kind: 'out-of-range' };

/** 从一行的子节点里把格区间收出来。 */
function readRow(node: SyntaxNode): TableRowCells {
  const children = node.children;

  // 相邻竖线之间就是"一格的位置"。⚠️ 这不是重新实现 GFM 的切分规则：
  // 切分已经由语法树做完了（`TableCell` 节点），这里只是**在节点缺席时**
  // 把那一格的空位算出来（空格的格没有节点，见文件头注第 2 条）。
  const regions: SourceRange[] = [];
  let cursor = node.from;
  const cells: SourceRange[] = [];

  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child === undefined) {
      continue;
    }

    if (child.name !== 'TableDelimiter') {
      // `TableCell`：它就是这一格的内容（首尾已去空格）。攒起来，等轮到它所属
      // 的那段区间时再用 —— 这样"有节点就用节点"的优先级写在**一处**。
      cells.push({ from: child.from, to: child.to });
      continue;
    }

    // ⚠️ 宽度闸（`<= 1`）的前提是"**行**里只出现单字符的竖线"。实测：整条分隔行
    // （`| --- | --- |`）确实是**一个** `TableDelimiter` 节点，但它挂在 `Table`
    // 底下 —— 与行**平级**，不是任何行的子节点，所以本函数现在收不到它。
    // 这道闸因此是**保险**（不是当下生效的判据）：将来有人把分隔行也喂进来时，
    // 别把 13 个字符宽的它当成"两格之间的竖线"（那会静默吃掉一整段源码）。
    // 前提由 `table.test.ts` 那条"行里的竖线全是单字符"守着 —— 前提一变，
    // 这道闸就从"保险"变成"载荷"，届时那条用例会先红。
    if (child.to - child.from <= 1) {
      regions.push({ from: cursor, to: child.from });
      cursor = child.to;
    }
  }

  // 行尾那段：只有**它里面真的有内容**（有 `TableCell` 节点）才算一格。
  //
  // ⚠️ 不能写成"最后一个子节点是不是竖线" —— lezer 把行节点的右边界放在**行尾**，
  // 于是行尾留白的那一行（`| a | b |␣␣␣`）子节点列表与 `| a | b |` **一模一样**
  // （都以那根竖线收尾），只有 `node.to` 落在空格之后。实测：旧写法会为它多报
  // 一格 `"   "`；单列表 `| a |␣␣` 更明显 —— 表头报出 2 格，而分隔行只定义了 1 列。
  // 那种格在阅读态根本不存在，点进去就开始编辑一段空白：不报错，只是把表写坏。
  //
  // 反向也成立：`| a | b |` 的行尾段**零宽** ⇒ 里面不可能有节点 ⇒ 不多发一格
  // （GFM 的"行尾竖线可省"）；而 `| a | b␣␣`（没有收尾竖线）的行尾段里
  // **有** `b` 的节点 ⇒ 照样算一格，且用节点的精确区间（不含那两格空格）。
  const tail = { from: cursor, to: node.to };
  if (cells.some((cell) => cell.from >= tail.from && cell.to <= tail.to)) {
    regions.push(tail);
  }

  // 行首那段同理：`| a | b |` 的第一个 `|` 之前没有格。
  const first = children[0];
  const startsWithPipe =
    first !== undefined && first.name === 'TableDelimiter' && first.from === node.from && first.to - first.from <= 1;
  const usable = startsWithPipe ? regions.slice(1) : regions;

  const resolved = usable.map((region) => {
    // ⚠️ 配对**必须按包含关系**，不能"第 i 个节点配第 i 段区间"。
    // 反例（实测过）：`| | a |` 的第一格是空的 ⇒ 它的 `TableCell` 节点根本不存在，
    // 于是节点列表比区间列表少一项，按下标配会把 `a` 的**精确区间**错配给前一段，
    // 结果那一格变成 ` a `（带两侧空格）—— 替换它就会写出 `| |x|` 这种形态。
    // 症状不报错，只是"编辑完之后间距和别人写的表格不一样"。
    const cell = cells.find((candidate) => candidate.from >= region.from && candidate.to <= region.to);
    // 节点在 ⇒ 用节点的精确区间（它比 region 窄：region 含两侧空格）。
    // 节点不在 ⇒ 这一格是空的，整段 region 都归它：替换它就能写出 `| x |`。
    return cell ?? region;
  });

  return { range: { from: node.from, to: node.to }, cells: resolved };
}

/**
 * 把 `Table` 节点读成一格一格的源码区间。**不是 `Table` 节点就返回 `null`**。
 *
 * 返回 `null` 而不是硬凑（与 `table/model.ts::readTable` 同一立场）：
 * 调用方只会把 `Table` 节点喂进来，真走到了别处说明上游的判定出了问题。
 */
export function readTableCells(node: SyntaxNode): TableCells | null {
  if (node.name !== 'Table') {
    return null;
  }

  const headerNode = node.children.find((child) => child.name === 'TableHeader') ?? null;
  const bodyNodes = node.children.filter((child) => child.name === 'TableRow');

  return {
    range: { from: node.from, to: node.to },
    header: headerNode === null ? { range: { from: node.from, to: node.from }, cells: [] } : readRow(headerNode),
    // ⚠️ 分隔行**刻意不在**这里：它是**一个**节点（`| --- | --- |` 整条），
    // 在 `DECORATION_KINDS` 里也刻意不藏（藏掉整行会变空，表格就读不出来了）。
    body: bodyNodes.map(readRow),
  };
}

/**
 * 查一格的源码区间。
 *
 * 坐标是**阅读态**的（`TableRow.index` + 列号），不是源码里的第几行 ——
 * 两者的换算就是 `body[row - 1]`，而"分隔行占掉一行"这件事被 `body`
 * 的构造方式吸收掉了。
 */
export function cellAt(cells: TableCells, ref: CellRef): CellLookup {
  if (!Number.isInteger(ref.row) || !Number.isInteger(ref.column) || ref.row < 0 || ref.column < 0) {
    // 值域守卫：非整数 / 负数一律算"坐标不成立"。**不夹取** —— 夹取会把
    // "算错了坐标"变成"编辑了另一格"，而那正是本模块最怕的静默故障。
    return { kind: 'out-of-range' };
  }

  const row = ref.row === 0 ? cells.header : cells.body[ref.row - 1];
  if (row === undefined) {
    return { kind: 'out-of-range' };
  }

  const range = row.cells[ref.column];
  if (range === undefined) {
    return { kind: 'no-cell' };
  }

  return { kind: 'cell', range };
}
