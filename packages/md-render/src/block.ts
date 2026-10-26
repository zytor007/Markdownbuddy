/**
 * 块：渲染树里的一个**顶层**节点，外加它在文档里的位置。
 *
 * ## 为什么要有这一层，而不是直接拿 `RenderNode` 当块
 *
 * 块注册表（[`./registry.ts`]）的 `match(block)` 需要回答"这块归谁处理"，
 * 而虚拟化（M2）需要回答"这块现在该不该挂载""它占多高"。这两件事都需要
 * **比渲染树节点多一点信息**：至少要有稳定的身份和文档顺序。
 *
 * ## 刻意**没有**的字段
 *
 * 实施方案 §4.1 给块画的是 `{ id, type, range, hash, node }`。这里**四个**
 * （2026-10-26 起 `range` 落地了），另外两个仍然是**有意留白**的：
 *
 * * **`type`（块类型）** —— 由注册表 `resolve(block)` 解析得出。写进 `Block`
 *   就成了第二份真源：注册表换了插件、`Block.type` 还是旧值，两边会悄悄分叉。
 *   要类型就现算：`registry.resolve(block).name`。
 * * **`hash`** —— 属于 M2 的增量解析（§4.1 那张管线图）。它要等"变更检测"
 *   真的存在才有意义：今天没有任何东西会读它，加进来只会得到一个永远填不对的值。
 *
 * 判据：**加字段要连着加它的守卫。** 加不出来的，先别加。
 *
 * ## `range` 为什么可能为 `null`
 *
 * 区间**不是块自己算出来的**，它来自 `render.ts` 的 `renderDocumentParts`
 * （markdown-it 的 `token.map` → 字符偏移）。所以 `splitBlocks` 要调用方把
 * 那一列传进来；**不传就全是 `null`**。
 *
 * `null` 的语义是"**不知道**"，不是"从 0 开始"，也不是"空区间"。三种状态必须
 * 分得开：
 *
 * * `null` —— 这次切块没拿到区间（调用方没传，或那一步本来就给不出，例如脚注区）
 * * `{ from: 0, to: 0 }` —— 一个真实的零长区间（今天产不出来，但类型上允许）
 * * `{ from, to }` —— 可信的区间
 *
 * 把 `null` 当成 0 的症状是"点这个块、跳到文档开头"，**不报错**。
 */

import { type RenderNode, flattenText, isElement } from './node.ts';

/**
 * 一个顶层块的源码区间（半开：`to` 指向块之后那一行的行首）。
 *
 * 定义放在这里而不是 `render.ts`：它是**块的**属性，而 `render.ts` 只是
 * 生产它的那一侧。反过来让 `block.ts` 去 import `render.ts`，等于让最底层的
 * 数据形状依赖最上层的管线 —— 那种反向依赖迟早会绕成环。
 */
export interface BlockRange {
  readonly from: number;
  readonly to: number;
}

/** 渲染树里的一个顶层节点。 */
export interface Block {
  /**
   * 稳定标识。当前按**位置**生成（`b0` / `b1` / …）。
   *
   * ⚠️ 只在"同一份文档的同一次解析"内稳定。M2 做增量解析时要换成由内容派生的
   * 形式，否则在文档中间插入一段会让后面所有块的 id 平移 —— 而 id 正是
   * 高度缓存（Fenwick 树）和外层 `key` 的索引，平移等于把缓存全冲掉。
   */
  readonly id: string;
  /** 在文档里的序号，从 0 开始。 */
  readonly index: number;
  /** 这一块的渲染树节点。 */
  readonly node: RenderNode;
  /**
   * 这一块在源码里的区间；`null` = **不知道**（见文件头"为什么可能为 null"）。
   *
   * ⚠️ 今天**只有两条生产路径**会把它填上：`apps/desktop` 的 `renderOf`
   * （阅读态）与 `port.ts` 的块级端口（编辑态装饰）。它们都从**同一次**
   * `renderDocument` 的 `blockRanges` 取，所以区间与节点不会错位。
   * 其余调用方（虚拟化控制器、各块插件的判据）传的是裸 `nodes`，这里就是 `null`
   * —— 它们不需要区间，而"假装有一个"比 `null` 坏得多。
   */
  readonly range: BlockRange | null;
}

/**
 * 把渲染树的顶层节点切成块。
 *
 * **每一个顶层节点都成为一个块** —— 包括裸的文本节点。原因：顶层的文本节点
 * 在当前解析器下几乎不会出现（段落总会被包成 `<p>`），但"几乎不会"不等于
 * "不会"。丢掉它等于**内容凭空消失**，而这正是这个项目最看重的一类事故
 * （`render.ts` 头注：宁可表格丑，也不能让内容不见）。
 * 裸文本由兜底块接住 —— 于是那条兜底路径是**可达的**，不是一句空话。
 *
 * ## 第二个参数为什么是**可选**的
 *
 * `ranges` 来自 `renderDocument` 的 `blockRanges`（与 `nodes` 等长、同一次解析）。
 * 可选是因为大多数调用方只要"块"、不要"位置"：虚拟化按块挂载、插件按块解析，
 * 一个偏移都用不上。要求所有人多传一个数组，只会让那 30 处多一行噪音，
 * 还多一次"传错了也没人发现"的机会。
 *
 * ⚠️ **传了就必须与 `nodes` 等长**。短了：多出来的块是 `null`（宁可没有）；
 * 长了：多出来的那几项被**忽略**。两种都不错位 —— 错位的症状是"点这个块、
 * 跳到那个块"，不报错。
 */
export function splitBlocks(
  nodes: readonly RenderNode[],
  ranges?: readonly (BlockRange | null)[],
): Block[] {
  return nodes.map((node, index) => ({
    id: `b${index}`,
    index,
    node,
    range: ranges?.[index] ?? null,
  }));
}

/**
 * 块里**可见文字**的拼接。
 *
 * 估算高度用它，而不是用源码字节 —— 源码里的 `**` `|` `#` 不占版面宽度。
 */
export function blockText(block: Block): string {
  return flattenText([block.node]);
}

/** 是不是元素块。非元素的（裸文本）由兜底插件接。 */
export function isElementBlock(block: Block): boolean {
  return isElement(block.node);
}

/** 取块的标签名；裸文本块返回 `undefined`。 */
export function blockTag(block: Block): string | undefined {
  return isElement(block.node) ? block.node.tag : undefined;
}

/**
 * 一段文本占几行。
 *
 * **结尾换行不算一行。** 围栏代码块的正文总是以 `\n` 结尾（`render.ts` 会补齐，
 * 见 `codeLiteral`），若按"有几个 `\n` 就是几行"算，每个代码块都会凭空多一行 ——
 * 高度估算偏高，一堆代码块下来 spacer 就偏出一屏。
 *
 * **空文本算 1 行，不算 0 行**：一个零行的块会让"折叠"判定和高度估算同时退化。
 *
 * 这个函数是**行数的单一真源**：高度估算（`blocks.ts`）与折叠判定（`code/fold.ts`）
 * 都从这里取数。两处各写一套"减尾换行、至少一行"的口径，迟早会分叉，
 * 而分叉的症状是"估算说 31 行、折叠说 30 行"—— 折叠按钮的阈值看起来是对的，
 * 但阈值两侧的行为不一致。
 */
export function lineCount(text: string): number {
  return Math.max(1, text.replace(/\n$/, '').split('\n').length);
}

/**
 * 一个字在版面上一行里占几个"全宽字符"。
 *
 * 中日韩文字是全宽，拉丁字母与数字大约半宽。混排文档里这个区别是**两倍**，
 * 段落高度估算若按"一个字符就是一份宽"算，中英混排的段落会普遍估高约一倍，
 * 于是 spacer 偏高、滚动条乱跳 —— 而这正是虚拟化最刺眼的一类毛病。
 *
 * 用码位范围判而不是正则的 `\p{Script=Han}`：后者的 `u` 标志在目标环境里
 * 支持面更窄，而这里只需要一个粗判。
 */
export function visualWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += isWideCodePoint(char.codePointAt(0) ?? 0) ? 1 : 0.5;
  }
  return width;
}

/** 全宽码位。范围取常见的 CJK / 全角标点 / 韩文 / 假名。 */
function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) || // 谚文字母
    (code >= 0x2e80 && code <= 0x303e) || // CJK 部首 + 中日韩符号与标点
    (code >= 0x3041 && code <= 0x33ff) || // 假名 + CJK 兼容
    (code >= 0x3400 && code <= 0x4dbf) || // CJK 扩展 A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK 基本区
    (code >= 0xa000 && code <= 0xa4cf) || // 彝文
    (code >= 0xac00 && code <= 0xd7a3) || // 谚文音节
    (code >= 0xf900 && code <= 0xfaff) || // CJK 兼容表意文字
    (code >= 0xfe30 && code <= 0xfe4f) || // CJK 兼容形式
    (code >= 0xff00 && code <= 0xff60) || // 全角形式
    (code >= 0xffe0 && code <= 0xffe6) || // 全角符号
    (code >= 0x20000 && code <= 0x3fffd) // CJK 扩展 B 及以上
  );
}
