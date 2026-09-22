/**
 * 性能压测语料：**确定性生成**，不往仓库里塞一个 1MB 的大文件。
 *
 * ## 为什么不提交一份真文档
 *
 * 1. 1MB 的二进制/文本 blob 进 git，diff 不可读、评审没法看
 * 2. 想调规模（2000 行？20 万行？）就得重新造文件
 * 3. "基准文档"必须是**可复现**的：同一份代码每次都得到同样的字节，
 *    否则前后两次测量的不是同一个东西，数字之间没有可比性
 *
 * ## 规模目标来自 M0 的验收条款
 *
 * 实施方案的 M0 验收写的是"**1MB / 2 万行首屏 < 300ms**"，所以这里刻意让
 * 大档语料**同时**压到这两个量级，而不是只挑一个。只压字节数会漏掉
 * "很多很短的块"（块级虚拟化最怕这个），只压行数会漏掉"长段落换行"。
 *
 * > ⚠️ 段落靠 `unit` **先重复够长再切片**得到。这个仓库已经踩过一次
 * > 反过来的坑：`tools/gen-roundtrip-corpus.py` 的 `long_line()` 写的是
 * > `filler[: n]`，而 `filler` 只有 216 字符 —— 切片被它卡住，
 * > 声明 4000 的行实际只有 222，"超长行"那个场景**静默地不存在**。
 * > 用例见 `corpus.test.mjs` 的 `test_大档语料真的压到_1MB_与_2_万行`。
 */

/** 每节的行数。改这个值就等于改了"2 万行"这个量级，必须同步改断言。 */
export const LINES_PER_SECTION = 20;

/** 大档语料的节数：1000 × 20 行 = 20000 行。 */
export const LARGE_SECTIONS = 1000;

/** M0 验收条款里的两个量级。 */
export const TARGET_BYTES = 1_000_000;
export const TARGET_LINES = LARGE_SECTIONS * LINES_PER_SECTION;

/**
 * 每节正文段落的目标字符数。**调它就能调字节数** —— 这是唯一一个用来配平的旋钮。
 *
 * 342 是配平出来的：1000 节 × 20 行 = 20000 行，而 342 恰好把总量顶到
 * 1,002,143 字节（1 个月节字符 ≈ 3 字节 × 1000 节 = 3000 字节的步进，
 * 所以只能 3000 一档地逼近）。断言给的是一个**区间**而不是这个精确值 ——
 * 精确值只是"当前恰好落在这里"，区间才是"必须压到 1MB 量级"这个要求。
 *
 * 导出它是为了让用例能断言"段落真的这么长"：不导出的话，
 * `paragraph()` 改坏了（比如退回"先切片后重复"那种写法）没人看得见。
 */
export const PARAGRAPH_CHARS = 342;

/** 重复单元。中文 + 少量英文/数字，模拟中英混排的真实文档。 */
const UNIT = '这一节是压测语料，用来撑出接近真实文档的体量与换行行为。inline code 与 ASCII words 混排，让 measure 计算不被单一脚本带偏。';

/**
 * 造一条**长度恰为 `chars`** 的单行段落。
 *
 * 先重复够长再切片 —— 反过来写（切片长度超过源串）会静默得到一个短得多的行。
 */
function paragraph(index, chars = PARAGRAPH_CHARS) {
  const head = `第 ${index} 节。`;
  if (chars <= head.length) {
    throw new Error(`chars=${chars} 装不下前缀「${head}」（${head.length} 字符）`);
  }
  const repeats = Math.ceil((chars - head.length) / UNIT.length);
  const filler = UNIT.repeat(repeats).slice(0, chars - head.length);
  return head + filler;
}

/**
 * 造一节。**行数恰好是 `LINES_PER_SECTION`** —— 空行也算行。
 *
 * 这一节刻意堆了表格 / 嵌套列表 / 围栏代码块 / 引用块：性能问题往往不在
 * "两万个段落"上，而在这些结构反复构造对象的地方。
 */
function section(index) {
  return [
    `## 第 ${index} 节 · 压测语料`,
    '',
    paragraph(index),
    '',
    `- 列表项 A-${index}`,
    `- 列表项 B-${index}`,
    `  - 嵌套项 ${index}`,
    '',
    '| 名称 | 数量 | 说明 |',
    '| --- | ---: | --- |',
    `| 项 ${index} | ${index} | 第 ${index} 项 |`,
    '',
    '```rust',
    `fn section_${index}() {`,
    `    println!("第 ${index} 节");`,
    '}',
    '```',
    '',
    `> 引用第 ${index} 节。`,
    '',
  ];
}

/**
 * 生成一份 `sections` 节的文档。
 *
 * 每节末尾那个空行是**节间分隔**，最后一节的也保留 —— 于是文档**以换行结尾**。
 * 这是刻意的：真实世界里的 Markdown 绝大多数以换行结尾（编辑器默认行为），
 * 压测语料应该长得像真实文档。"结尾没有换行"那种边界由 `tests/roundtrip`
 * 的 `no-trailing-newline.md` 负责，不在这里重复考。
 */
export function makeDocument(sections) {
  if (!Number.isInteger(sections) || sections < 1) {
    throw new Error(`sections 必须是正整数，收到 ${String(sections)}`);
  }
  const lines = [];
  for (let index = 1; index <= sections; index += 1) {
    lines.push(...section(index));
  }
  return lines.join('\n');
}

/**
 * 量一份文档的体量。
 *
 * * `bytes` —— 按 UTF-8 算。"1MB"说的是磁盘上的大小，不是字符数：
 *   中文一个字 3 字节，按字符数配平会低估三倍的体量。
 * * `lines` —— `split('\n').length`，**与编辑器行号同一口径**
 *   （末行即使为空也占一行）。文档以换行结尾，所以它比 `\n` 的个数多 1。
 *   写清楚这一点是因为"这个文档有多少行"确实有两种答案，
 *   混着用会让"2 万行"这个验收条款变得没法核对。
 */
export function describeDocument(markdown) {
  return {
    bytes: Buffer.byteLength(markdown, 'utf8'),
    lines: markdown === '' ? 0 : markdown.split('\n').length,
    chars: markdown.length,
  };
}

/** 大档语料（≈1MB / 2 万行）。基准测试的主体。 */
export function makeLargeDocument() {
  return makeDocument(LARGE_SECTIONS);
}

// ---------------------------------------------------------------------------
// 10MB 档（T12b）
// ---------------------------------------------------------------------------

/**
 * 10MB 档的节数：**恰好是大档的十倍**。
 *
 * 为什么是"十倍"而不是另配一个数：§6.3 有两条 10MB 的条款
 * （`open-10mb` / `scroll-fps-10mb`），而**缩放比**是这两条里唯一机器无关的
 * 硬判据。让 10MB 档与 1MB 档严格成 10 倍关系，那条判据才说得出口
 * —— "十倍输入不许慢过十五倍"（线性实现给 ~10，二次实现给 ~100）。
 * 换成一个不对齐的数（比如 12000 节），这个句子就得改写成一句没人记得住的
 * 换算，而那正是判据开始腐烂的地方。
 *
 * ⚠️ 十倍关系是**断言**，不是注释：`corpus.test.mjs` 里有一条钉住
 * `TEN_MB_SECTIONS === LARGE_SECTIONS * 10`，以及"它真的压到 10MB 量级"。
 */
export const TEN_MB_SECTIONS = LARGE_SECTIONS * 10;

/** 10MB 档的字节量级（与 `TARGET_BYTES` 同款：给的是**区间**，不是精确值）。 */
export const TEN_MB_TARGET_BYTES = TARGET_BYTES * 10;

/** 10MB 档语料（≈10MB / 20 万行 / 6 万块）。 */
export function makeTenMbDocument() {
  return makeDocument(TEN_MB_SECTIONS);
}

// ---------------------------------------------------------------------------
// 表格语料（排序基准用）
// ---------------------------------------------------------------------------

/** 表格基准的默认行数 —— T3 验收条款里写的"1000 行"。 */
export const TABLE_ROWS = 1000;

/** 一次排序要读的列数（名称 / 数量 / 单价 / 备注）。 */
export const TABLE_COLUMNS = 4;

/** 名称列的取值个数。**刻意小于行数** —— 于是有大量并列，稳定性才有东西可测。 */
export const TABLE_DISTINCT_NAMES = 50;

/** 每几行放一个空单元格。空值必须真的出现在语料里，否则"空值排最后"是空测。 */
export const TABLE_BLANK_EVERY = 5;

/**
 * 千分位格式化。
 *
 * 让"数字解析"这条路径在基准里真的被走到：`数量` 列每 3 行就有一个带逗号的写法，
 * 而 `number.ts` 的解析要摘逗号。全用纯数字的话，那条分支在基准里是空的。
 */
function withThousands(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * 造一行表体。
 *
 * 四列各自负责一条真实的代码路径：
 *
 * * `名称` —— 只有 50 个取值 → 大量并列，用来验**稳定**（并列保持文档顺序）
 * * `数量` —— `((index × 271) % 397 + 1) × 37`，范围 **[37, 14689]**：
 *   **非单调**（排序真的会移动行）、**有重复**（397 个取值铺 1000 行）、
 *   **且大部分超过 1000**（所以每 3 行那个千分位写法**真的会带逗号**）。
 *   ⚠️ 上一版写的是 `(index × 37) % 997 + 1`，值域最大 997 ——
 *   `withThousands()` 对四位以下的数**是个空操作**，于是"摘逗号"那条分支
 *   在基准里从来没被走到过。`corpus.test.mjs` 里那条断言就是照这个来的。
 * * `单价` —— 带货币符号，走 `stripCurrency()`
 * * `备注` —— 每 5 行一个空值，用来验**空值永远排最后**
 */
function tableRow(index) {
  const name = `项 ${(index % TABLE_DISTINCT_NAMES) + 1}`;
  const count = (((index * 271) % 397) + 1) * 37;
  const countText = index % 3 === 0 ? withThousands(count) : String(count);
  const price = `¥${((index * 13) % 500) + 0.5}`;
  const note = index % TABLE_BLANK_EVERY === 0 ? '' : `第 ${index} 行`;
  return `| ${name} | ${countText} | ${price} | ${note} |`;
}

/**
 * 生成一张 `rows` 行（不含表头）的 GFM 表格。
 *
 * 表体在第 2 列写 `---:`、第 4 列写 `:---`，于是"显式对齐"与"自动判定"
 * 两条路径都在这份语料里 —— 排序按哪一列都要能走通。
 */
export function makeTable(rows = TABLE_ROWS) {
  if (!Number.isInteger(rows) || rows < 1) {
    throw new Error(`rows 必须是正整数，收到 ${String(rows)}`);
  }

  const lines = ['| 名称 | 数量 | 单价 | 备注 |', '| --- | ---: | ---: | :--- |'];
  for (let index = 1; index <= rows; index += 1) {
    lines.push(tableRow(index));
  }
  return `${lines.join('\n')}\n`;
}
