/**
 * 行边界。纯数据。**块级装饰的归一化全靠它**。
 *
 * ## 为什么需要"归一化到整行"
 *
 * 块级装饰（`Decoration.replace({ block: true })`）会**替掉整行** —— 它拿走的
 * 不只是那段文字，还包括行内的换行。于是语法树直接给出来的区间不能直接用：
 *
 * | 构造 | 语法树给的 `from` | 那一行的行首 | 直接用会怎样 |
 * |---|---|---|---|
 * | 缩进代码块 `CodeBlock` | 缩进**之后**（实测 `[29,58)`，行首是 `25`） | `25` | 前四个空格留在块外，渲染出来多一段空白 |
 * | 围栏代码块写在列表项里 | 同样在缩进之后 | 行首 | 同上 |
 *
 * 反过来说，**归一化是必须的而不是美化**：块级装饰一旦从行中间开始，
 * 那半行既不在装饰里也不属于下一个块，视觉上就是"被吃掉了一截"。
 *
 * ⚠️ 归一化**只对块级做**。行内装饰从行中间开始是常态（`**粗体**` 就在行中），
 * 对它归一化会把整行都替换掉 —— 那是灾难。
 *
 * ## 为什么不用 `source.split('\n')` 建一张行表
 *
 * 行表看起来更直观，但它要**每次改动重建整张表**，而编辑是逐键发生的
 * （§4.3 第 3 步"窄失效，编辑成本 O(变更)"）。这两个函数都是
 * `lastIndexOf` / `indexOf`，在 V8 里是原生扫描 —— 单次成本与"离目标多远"成正比，
 * 而装饰计划只对**视口内**的节点调它们。建表反而是 O(全文)。
 */

/**
 * `pos` 所在行的**行首**偏移。
 *
 * `pos` 落在行首时返回 `pos` 自己（`source[pos-1]` 是换行）。
 * `pos` 为 `0` 时返回 `0`（`lastIndexOf` 找不到会返回 `-1`，加一正好是 `0`）。
 *
 * ⚠️ **不把 `\r\n` 单独处理**：`\r` 是行内字符，行首仍然是 `\n` 之后那一位。
 * 这与 CodeMirror 的行口径一致（它按 `\n` 切行）。真要按 `\r\n` 切，
 * 行数会在 CRLF 文档上与 CM 分叉，而分叉的症状是"块级装饰错一行"—— 不报错。
 */
export function lineStartAt(source: string, pos: number): number {
  return source.lastIndexOf('\n', pos - 1) + 1;
}

/**
 * `pos` 所在行的**行尾**偏移（即那个换行的位置，或文件长度）。
 *
 * 返回的是**不含换行**的位置：`source.slice(start, end)` 恰好是这一行的正文。
 * 块级装饰的 `to` 就取它 —— 换行留给下一个块，这样"两个相邻块"的区间不会重叠，
 * 合并规则也就不会把它们粘成一条。
 *
 * ⚠️ `pos` **正好落在换行上**时返回 `pos` 自己（不是下一行）。
 * 这条容易写反，而写反的症状是"每个块级装饰都多含一个换行"—— 两个相邻的
 * 同类块（比如两个紧挨的引用）会被合并成一条，中间那行的角色就丢了。
 */
export function lineEndAt(source: string, pos: number): number {
  const index = source.indexOf('\n', pos);
  return index === -1 ? source.length : index;
}

/**
 * 把一个区间**撑到覆盖整行**（`from` 退到行首、`to` 进到行尾）。
 *
 * 幂等：已经对齐的区间原样返回（同值新对象，判等用字段比较）。
 */
export function normalizeToLines(
  source: string,
  range: { readonly from: number; readonly to: number },
): { readonly from: number; readonly to: number } {
  return {
    from: lineStartAt(source, range.from),
    to: lineEndAt(source, range.to),
  };
}

/**
 * 区间是否**覆盖整行**（`from` 在行首，`to` 在行尾或文件尾）。
 *
 * 这是块级装饰的合法性判据，`invariants.ts` 的 `block-not-line-aligned`
 * 用的就是它。**单独抽出来是为了让"归一化"与"校验"用同一个判据** ——
 * 两处各写一遍的话，归一化写错时校验会跟着一起错，于是双双静默。
 */
export function isLineAligned(
  source: string,
  range: { readonly from: number; readonly to: number },
): boolean {
  const atLineStart = range.from === 0 || source[range.from - 1] === '\n';
  const atLineEnd = range.to === source.length || source[range.to] === '\n';
  return atLineStart && atLineEnd;
}

/**
 * 一个区间覆盖到的**每一行的行首偏移**。
 *
 * ## 为什么需要它
 *
 * `Decoration.line({ class })` 一次只作用于**一行**，而计划里的一条块级装饰是
 * **一整段**：一个三行的引用是一条 `blockquote[from, to)`。接线层要把它拆成
 * "每行一条 line 装饰"，这个拆分是纯算术，所以放在这里 —— 放接线层的话
 * 它就只能靠真 DOM 验（而"少挂了一行的类"在真机上是"某一行看起来不像引用"，
 * 很难注意到）。
 *
 * ## 口径
 *
 * * 前提是区间**已经覆盖整行**（`isLineAligned`）。没对齐时返回的第一项仍然是
 *   行首，但那不是调用方想要的 —— 所以调用方要先过 `checkPlan`。
 * * 末尾那个**幻影空行**（以 `\n` 结尾的文档，`lineRanges` 会多给一行）
 *   **不算在内**：`[0,3)` 在 `"# h\n"` 上只给一行，不是两行。
 * * 空区间给空数组。
 */
export function lineStartsIn(
  source: string,
  range: { readonly from: number; readonly to: number },
): number[] {
  if (range.from >= range.to) {
    return []; // 空区间**不给**它所在的那一行 —— 那会凭空多挂一个类
  }
  const starts: number[] = [];
  let start = lineStartAt(source, range.from);
  while (start < range.to) {
    starts.push(start);
    const end = lineEndAt(source, start);
    if (end >= source.length) {
      break; // 最后一行没有换行，再往后就是幻影空行了
    }
    start = end + 1;
  }
  return starts;
}
