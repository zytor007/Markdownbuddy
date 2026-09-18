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
 * 光标（源码偏移）落在**哪张表**里 —— `Table` 节点，或者 `null`。
 *
 * 用它的地方是 Tab 导航：拿到的偏移要先翻成"在哪张表里"，才谈得上"在哪一格"。
 * 调用方拿到的 `Table` 节点直接喂 `readTableCells` 就行。
 *
 * ## 为什么这里**不用** `walkSyntax`
 *
 * `walkSyntax` 的访问函数返回 `false` 只剪掉**当前子树**，剪不掉"同一层的
 * 兄弟"—— 而本函数要的是"找到就整个停下来"。用显式栈可以 `return`，
 * 且顺带能做一条 `node.from > offset` 的剪枝（那一支的 `from` 只会更大）。
 *
 * ## 判据里那个 `from` 一侧真的不判吗
 *
 * 判的是 `node.from > offset ⇒ 跳过这一支`，命中条件是 `offset < node.to`。
 * 看起来少了 `offset >= node.from` —— 但根节点 `from === 0`、负偏移时
 * `node.from > offset` 立刻剪掉整棵树，于是负偏移**自然**落空，不必另写一道
 * （与 `cellAtOffset` 里"不写 `offset < 0`"同一个理由：多写一条就是一条等价的
 * 防御，突变验证会把它记成白名单，下一个人以为这里有两道闸）。
 *
 * ## 表格不嵌套，所以"第一个命中的"没有歧义
 *
 * GFM 的表格不能套表格（内层会被当成内容），所以前序遇到的第一个包含 `offset`
 * 的 `Table` 就是唯一的那个。⚠️ 这一条是**前提**，`table.test.ts` 里那条
 * "同行里的竖线全是单字符"风格的守卫守着它 —— 哪天上游允许嵌套了，
 * 那条用例先红。
 */
export function tableAt(root: SyntaxNode, offset: number): SyntaxNode | null {
  if (!Number.isInteger(offset)) {
    return null;
  }

  // 显式栈 + 倒着压子节点 ⇒ 弹出顺序是**前序**（与 `walkSyntax` 同口径）。
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) {
      continue;
    }
    // 这一支整体在光标之后 —— 子节点的 `from` 只会更大，整支跳过。
    if (node.from > offset) {
      continue;
    }
    if (node.name === 'Table' && offset < node.to) {
      return node;
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }

  return null;
}

/**
 * 找到**起点落在 `line` 这一行里**的那张顶层表。
 *
 * T9c 第六批：阅读态 → 编辑态那条定位通道的第一跳。
 *
 * ## ⚠️ 为什么**不能**直接 `tableAt(root, 行首偏移)`（实测，别改回去）
 *
 * `RenderedDocument.tableStarts` 给的是 markdown-it `token.map[0]` 那一行的
 * **行首**，而 lezer 的 `Table.from` 落在**缩进之后**。于是只要顶层表缩进
 * 1–3 个空格（GFM 合法），就有 `行首 < Table.from` ⇒ `tableAt` 交回 `null`
 * ⇒ **点了阅读态的表格、切到编辑态什么都不发生**，且没有任何报错。
 *
 * 探针实测 7 条语料（`/tmp/t9c-probes/probe-table-start-indent.ts`）：
 *
 * | 语料 | `Table.from` | 行首 | `tableAt(行首)` |
 * |---|---|---|---|
 * | 无缩进 | 0 | 0 | ✅ |
 * | 1 / 2 / 3 空格缩进 | 1 / 2 / 3 | 0 | ❌ |
 * | 前有段落 + 2 空格缩进 | 8 | 6 | ❌ |
 * | 引用块内 / 列表项内的表 | —— | —— | 顶层表 0 张（本就不该被找到） |
 *
 * 所以判据放宽到**整行**：表的起点落在这一行里就算命中。这比"起点正好等于
 * 行首"多容忍**一整行**的偏差，代价只是前提更弱 —— 从"两套解析器对**同一个
 * 字符**达成一致"降成"对**同一行**达成一致"。
 *
 * ## 只收顶层表，与 `tableStarts` 的口径一字不差
 *
 * 嵌套在引用块 / 列表项里的表不是顶层块，`tableStarts` 里没有它们 ——
 * 这里要是收进来，"第 i 张表"当场错位（症状：光标跳到**另一张表**上）。
 * 所以判据是 `root.children` 的直接子节点，不做递归。
 *
 * ## `line` 由调用方给，本模块零正文
 *
 * "这一行的范围"要从正文算，而本包一个正文都不持有。调用方（`apps/desktop`
 * 的编辑接线）用 CM 的 `state.doc.lineAt(offset)` 拿 —— 那是 `Text`，不必在
 * 这里再实现一份行切分（两份口径迟早只改一处，工作约定 7）。
 *
 * ⚠️ 空行（`line.from === line.to`）**不需要**另写一道守卫：`from >= line.from
 * && from < line.to` 在空区间上本来就恒假。写上去会是一条运行时不可达的
 * 分支，突变验证只会把它记成白名单。
 */
export function tableOnLine(root: SyntaxNode, line: SourceRange): SyntaxNode | null {
  for (const child of root.children) {
    if (child.name === 'Table' && child.from >= line.from && child.from < line.to) {
      return child;
    }
  }

  return null;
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

/**
 * 光标（源码偏移）落在哪一行。表头 → `0`，表体第 `i` 项 → `i + 1`。
 *
 * ⚠️ 行的判据是**半开** `[from, to)`，与 `SourceRange` 全线一致。后果只有一处、
 * 但要知道：行的右边界落在**行尾**（见文件头第 1 条上游脾气），所以
 * `| a | b |\n` 里 `offset === row.to` 就是那个 `\n` 的位置 ⇒ **不属于任何行**。
 * 换句话说"光标停在本行最后一个字符之后、换行之前"这一位交回 `null`。
 * 改成闭区间会把下一行的行首也吃进来（症状：Tab 从某行最后一格跳到**它自己**）。
 *
 * 分隔行不用特意跳过：它根本不是 `header` / `body` 里的成员（文件头第 2 条），
 * 于是它的偏移自然落空。
 */
function rowAt(
  cells: TableCells,
  offset: number,
): { readonly row: TableRowCells; readonly index: number } | null {
  if (offset >= cells.header.range.from && offset < cells.header.range.to) {
    return { row: cells.header, index: 0 };
  }

  for (let index = 0; index < cells.body.length; index += 1) {
    const row = cells.body[index];
    if (row !== undefined && offset >= row.range.from && offset < row.range.to) {
      return { row, index: index + 1 };
    }
  }

  return null;
}

/**
 * 反向映射：**光标在哪一格** —— `cellAt` 的逆运算。
 * 两条路径的**对账判据**在 `table.test.ts` 那条"表内每一个偏移的归属"逐字节扫描里。
 *
 * 行号是 `CellRef.row` 的口径（`TableRow.index`：表头 0、表体从 1 起），
 * **不是** `body` 的数组下标 —— 与 `cellAt` 同一条红线。
 *
 * ## 被点名的三个边界，答案在这里（都有用例钉着）
 *
 * | 光标在哪 | 结果 | 为什么 |
 * |---|---|---|
 * | 某一格的**内容**里 | 那一格 | 唯一真值，没有第二种答法 |
 * | **竖线上 / 填充空格里** | 左边那一格 | 归属统一为"**归左**"：视觉上光标还在左边那格里。行首那根竖线左边没有格 ⇒ 归第 0 格（不这样的话，"光标在首格里往左按两下"Tab 就失灵了） |
 * | **行尾留白**（`\| a \| b \|␣␣␣`） | 最后一格 | 留白**不是**一格（它是上一批修掉的那个幽灵格 bug），但光标在那儿时用户在**最后一格**里 |
 * | **分隔行上** | `null` | 它在 `Table` 底下、不在任何行里 |
 * | **行尾 `\n`（`offset === row.to`）** | `null` | 行的判据是半开（见 `rowAt`） |
 * | 表外 / **别的表**的区间 | `null` | 行查找落空 |
 *
 * ## 为什么交回 `CellRef | null` 而不是判别联合
 *
 * `cellAt` 用判别联合，是因为"这一行比表头窄"与"这一格是空的"在界面上**要说不同的话**。
 * 这里三种 `null`（非法输入 / 不在格内 / 不在本表）对调用方**是同一件事**：Tab 退回默认行为。
 * 硬拆成三种就是三个没有读者的分支。将来哪天真要说不同的话，再拆 —— 那时有理由。
 *
 * ⚠️ 刻意**不**写 `offset < 0` 那道守卫：行的 `from` 都 `>= 0`，负值在 `rowAt`
 * 那一步自然落空。多写一条就是一条**等价**的防御（突变验证会把它记成白名单，
 * 然后下一个人以为这里有两道闸）。
 *
 * 复杂度 O(行数)：按一次键扫一遍表体。表格行数上千时也不过几千次比较 ——
 * 真要优化（二分 / 从当前行往上找）时**先量**，别凭"看起来能更快"改。
 */
export function cellAtOffset(cells: TableCells, offset: number): CellRef | null {
  // ⚠️ 值域守卫：非整数一律交回 `null`。与 `cellAt` 里那道 `Number.isInteger` 同一个靶子 ——
  // `Infinity` 会让"最后一格"那个比较**成立**（于是光标偏移量成了"最后一格"），
  // `0.5` 会静默落进第 0 格。坐标将来会从 CM 的位置（那是 `number`）来，
  // 但换来源（`data-row` 那类字符串、IPC）时这道闸就是唯一的一道。
  if (!Number.isInteger(offset)) {
    return null;
  }

  const found = rowAt(cells, offset);
  if (found === null) {
    return null;
  }

  // 行内归属：取 `from <= offset` 的**最后一格**。
  //
  // 第 0 格是**默认值**，不是"扫到第 0 格才赋的"：于是光标落在行首竖线与第一格内容
  // 之间（视觉上仍在第一格里）也归第 0 格。⚠️ 循环因此**从 1 起** —— `index = 0`
  // 那一轮赋值是空操作（`column` 本来就是 0），留着就是一条等价突变。
  let column = 0;
  for (let index = 1; index < found.row.cells.length; index += 1) {
    const cell = found.row.cells[index];
    if (cell !== undefined && cell.from <= offset) {
      column = index;
    }
  }

  // 这一行一个格都没有（解析器不会产出这种行，但 `readTableCells` 只认形状，
  // 于是"`cells: []` 的行"是**类型上可能**的状态）。此时**不能**从中编出第 0 格：
  // 那样 `cellAt` 会说 `no-cell`、而这里说"你在第 0 格"，两条路径的说法打架。
  if (found.row.cells[column] === undefined) {
    return null;
  }

  return { row: found.index, column };
}

// ---------------------------------------------------------------------------
// 下一格 / 上一格（Tab 与 Shift+Tab 要问的那两个问题）
// ---------------------------------------------------------------------------

/**
 * 按 `CellRef.row` 的口径取一行。`null` = **这个行号不存在**。
 *
 * ⚠️ 与 `cells.body[row - 1]` 写两遍的差别不只是省一行：行号口径（表头 0、
 * 表体从 1 起）是这个模块里最容易写错、错了又不报错的一件事（见文件头注末段），
 * 所以它只该有**一处**落点。
 */
function rowOf(cells: TableCells, row: number): TableRowCells | null {
  if (row === 0) {
    return cells.header;
  }
  return cells.body[row - 1] ?? null;
}

/**
 * `ref` 是不是**真的落在某一格上**。
 *
 * 生产路径上这个前提天然成立（`ref` 来自 `cellAtOffset`，它已经保证了
 * `cells[column] !== undefined`），所以这道检查是**给杂散输入准备的**：
 * 非整数、负数、行号越界、列号越界一律交回 `false`。
 *
 * ⚠️ 这里**不夹取**（越界的列号不折成最后一列）—— 与 `cellAt` 的值域守卫
 * 同一个立场：夹取会把"坐标算错了"变成"跳到了另一格"，而那正是本模块
 * 最怕的静默故障。**能通过检查的 `ref` 必定满足 `cellAt(cells, ref).kind === 'cell'`**，
 * 这条等价由 `table.test.ts` 那条逐格扫描守着。
 */
function isRealCell(cells: TableCells, ref: CellRef): boolean {
  if (!Number.isInteger(ref.row) || !Number.isInteger(ref.column) || ref.row < 0 || ref.column < 0) {
    return false;
  }
  const row = rowOf(cells, ref.row);
  if (row === null) {
    return false;
  }
  return ref.column < row.cells.length;
}

/**
 * 下一格的阅读态坐标（Tab 的方向）。`null` = **这一格之后没有格了**。
 *
 * ## 顺序是"行内从左到右、行自上而下"，一格不多一格不少
 *
 * 表头 → 表体第 1 行 → …… 与阅读态看到的顺序一致。
 *
 * ## ⚠️ 一行的格数取**这一行自己的** `cells.length`，不是表头的列数
 *
 * 这是本函数唯一一处真正的**产品决策**，理由在红线 2 那一侧：
 * 参差行（表体比表头窄，`| 1 |` 在 3 列的表里）在**阅读态**被 markdown-it 补成了
 * 3 格，但在**源码**里只有 1 格。`cellAt` 的立场是**不替 markdown-it 补齐**
 * （见文件头注 §1），于是那一格根本没有源码位置 —— 把光标放过去只能是幻觉：
 * 光标会停在竖线上，用户一打字就改到了**隔壁那一格**。
 *
 * 所以：**只在源码里真的有位置的地方之间跳**。参差行的后果是"Tab 从这一行
 * 最后一格直接跨到下一行第一格"，而不是"停在不存在的一格上"。
 * 反方向（表体比表头宽）同理：那些格在阅读态看不见，但它们**有源码位置**，
 * 于是照样跳得到 —— 这是刻意的（能编辑才该能跳）。
 *
 * ## 空行（`cells: []`）被跳过
 *
 * 只可能出现在手造的树里（`readTableCells` 只认形状）。跳过它而不是"返回某一格"，
 * 是为了守住上面那条等价：**交回的 `ref` 一定能通过 `isRealCell`**。
 */
export function nextCell(cells: TableCells, ref: CellRef): CellRef | null {
  if (!isRealCell(cells, ref)) {
    return null;
  }

  // 表头是第 0 行，所以"最大的行号"是 `cells.body.length`（含两端）。
  for (let row = ref.row; row <= cells.body.length; row += 1) {
    const current = rowOf(cells, row);
    if (current === null) {
      continue;
    }
    // 起点那一行从 `ref.column + 1` 起（**不含**自己在内），之后的行都从 0 起。
    const column = row === ref.row ? ref.column + 1 : 0;
    if (column < current.cells.length) {
      return { row, column };
    }
  }

  return null;
}

/**
 * 上一格的阅读态坐标（Shift+Tab 的方向）。`null` = **这一格之前没有格了**。
 *
 * 与 `nextCell` 镜像：起点那一行从 `ref.column - 1` 起，走到行首之后落到
 * **上一行的最后一格**（注意是"上一行自己的最后一格"，不是表头的列数 ——
 * 参差行上这两个数不一样）。
 */
export function prevCell(cells: TableCells, ref: CellRef): CellRef | null {
  if (!isRealCell(cells, ref)) {
    return null;
  }

  for (let row = ref.row; row >= 0; row -= 1) {
    const current = rowOf(cells, row);
    if (current === null) {
      continue;
    }
    // ⚠️ 起点那一行是 `ref.column - 1`（此时它必定 `< cells.length`，
    // 因为上面已经验过 `ref.column` 在范围内）；**之后的**行取"最后一格"。
    const column = row === ref.row ? ref.column - 1 : current.cells.length - 1;
    // `column >= 0` 一并盖住了"这一行一个格都没有"（空行 ⇒ `-1`）。
    if (column >= 0) {
      return { row, column };
    }
  }

  return null;
}
