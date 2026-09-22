/**
 * 性能压测语料生成器的测试。
 *
 * 跑法：`node --test tests/perf/*.test.mjs`
 *
 * ## 为什么又是个"生成器的测试"
 *
 * 因为**语料本身是压测结论的地基**。若这份文档没有真的压到 1MB / 2 万行，
 * 那 `parse.bench.mjs` 量出来的漂亮数字就一钱不值 —— 而它照样会打印、
 * 照样会绿。这和 `tools/gen-roundtrip-corpus.py` 那个 `long_line()` 是同一类：
 * **声明归声明，实现归实现**。
 *
 * 所以下面每一条都不是"跑一下不报错就行"，而是把语料的**名义**核对成事实：
 * 行数真的是 20000、字节真的在 1MB 量级、段落真的有那么长、
 * §6.2 那几类结构真的在里面、生成真的确定。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  LARGE_SECTIONS,
  LINES_PER_SECTION,
  PARAGRAPH_CHARS,
  TABLE_BLANK_EVERY,
  TABLE_COLUMNS,
  TABLE_DISTINCT_NAMES,
  TABLE_ROWS,
  TARGET_BYTES,
  TARGET_LINES,
  TEN_MB_SECTIONS,
  TEN_MB_TARGET_BYTES,
  describeDocument,
  makeDocument,
  makeLargeDocument,
  makeTable,
  makeTenMbDocument,
} from './corpus.mjs';

/** 目标量级的容差带。语料只需"压到量级"，不必逐字节钉死。 */
const BYTE_TOLERANCE = 0.1;

// ---------------------------------------------------------------------------
// 规模：这是整份语料存在的理由
// ---------------------------------------------------------------------------

test('每节行数恰为 LINES_PER_SECTION', () => {
  for (const sections of [1, 2, 7, 50]) {
    const stats = describeDocument(makeDocument(sections));
    assert.equal(
      stats.lines,
      sections * LINES_PER_SECTION,
      `${sections} 节应当产出 ${sections * LINES_PER_SECTION} 行，实际 ${stats.lines}`,
    );
  }
});

test('大档语料同时压到 1MB 与 2 万行', () => {
  // 这条是本文件的重点。M0 的验收写的是"1MB / 2 万行"，
  // 所以两个量级都要真的到位 —— 只满足一个等于没测到那个场景。
  const stats = describeDocument(makeLargeDocument());

  assert.equal(
    stats.lines,
    TARGET_LINES,
    `大档语料应当 ${TARGET_LINES} 行，实际 ${stats.lines}`,
  );
  assert.ok(
    stats.bytes >= TARGET_BYTES * (1 - BYTE_TOLERANCE) &&
      stats.bytes <= TARGET_BYTES * (1 + BYTE_TOLERANCE),
    `大档语料应当在 ${TARGET_BYTES} 字节上下 ${BYTE_TOLERANCE * 100}%，实际 ${stats.bytes}`,
  );
});

test('LINES_PER_SECTION 乘节数就是 2 万行', () => {
  // 单独钉一次这个乘法：否则有人把 LINES_PER_SECTION 改成 19、
  // 再把 LARGE_SECTIONS 凑成 1053，"2 万行"这个条款就被偷偷绕过去了。
  assert.equal(TARGET_LINES, 20_000, `2 万行这个量级变了：现在算出 ${TARGET_LINES}`);
  assert.equal(LARGE_SECTIONS, 1000, `大档节数变了：现在是 ${LARGE_SECTIONS}`);
});

test('10MB 档语料真的压到 10MB 与 20 万行', () => {
  // §6.3 有两条 10MB 的条款（`open-10mb` / `scroll-fps-10mb`）。
  // 在这条出现之前，那两条的 `blockedBy` 里写着"**且缺 10MB 语料**" ——
  // 语料不到 10MB 的话，任何"10MB 基准"量的都是别的东西。
  const stats = describeDocument(makeTenMbDocument());

  assert.equal(
    stats.lines,
    TARGET_LINES * 10,
    `10MB 档应当 ${TARGET_LINES * 10} 行，实际 ${stats.lines}`,
  );
  assert.ok(
    stats.bytes >= TEN_MB_TARGET_BYTES * (1 - BYTE_TOLERANCE) &&
      stats.bytes <= TEN_MB_TARGET_BYTES * (1 + BYTE_TOLERANCE),
    `10MB 档应当在 ${TEN_MB_TARGET_BYTES} 字节上下 ${BYTE_TOLERANCE * 100}%，实际 ${stats.bytes}`,
  );
});

test('⚠️ 10MB 档恰好是大档的**十倍** —— 缩放判据全靠这个等式', () => {
  // `ten-mb.bench.mjs` 里唯一机器无关的硬判据是"十倍输入不许慢过十五倍"。
  // 这个句子只有在两边**严格成十倍关系**时才成立。有人把 `TEN_MB_SECTIONS`
  // 改成一个不对齐的数（比如 12000），那句话就从"十倍"变成了"十二倍"，
  // 而阈值 15 会**照样绿** —— 判据悄悄失去了意义。所以这里把等式单独钉住。
  assert.equal(
    TEN_MB_SECTIONS,
    LARGE_SECTIONS * 10,
    `10MB 档必须恰好是大档的十倍：${TEN_MB_SECTIONS} vs ${LARGE_SECTIONS}×10`,
  );
  // 工作约定 18：这个值另写死一次，否则断言与常量一起动。
  assert.equal(TEN_MB_SECTIONS, 10_000, `10MB 档节数变了：现在是 ${TEN_MB_SECTIONS}`);
  assert.equal(TEN_MB_TARGET_BYTES, 10_000_000, `10MB 目标字节变了：${TEN_MB_TARGET_BYTES}`);
});

test('规模随节数线性增长（没有额外掺东西）', () => {
  const small = describeDocument(makeDocument(100));
  const double = describeDocument(makeDocument(200));

  assert.equal(double.lines, small.lines * 2);
  // 字节不会**恰好**翻倍（"第 100 节"比"第 1 节"多几个字节），给一点余量。
  const ratio = double.bytes / small.bytes;
  assert.ok(ratio > 1.9 && ratio < 2.1, `字节增长比例异常：${ratio.toFixed(3)}`);
});

// ---------------------------------------------------------------------------
// 段落：一个已经被踩过的坑
// ---------------------------------------------------------------------------

test('段落长度恰为 PARAGRAPH_CHARS（先重复够长再切片）', () => {
  // ⚠️ 这条就是"long_line 截断"那类缺陷的照妖镜。
  // 写法一旦变成"先切片、切片长度又超过源串"，最长行会静默变短、
  // 字节数一起掉下来 —— 而其他断言只要给的是区间，就可能照样绿。
  const lines = makeDocument(3).split('\n');
  const longest = Math.max(...lines.map((line) => line.length));

  assert.equal(
    longest,
    PARAGRAPH_CHARS,
    `最长行应当 ${PARAGRAPH_CHARS} 字符，实际 ${longest} —— 段落是不是被截短了？`,
  );
  // 同时确认"最长行"就是段落，而不是别的什么被意外拼长了的行。
  assert.ok(
    lines.some((line) => line.length === PARAGRAPH_CHARS && line.startsWith('第 ')),
    '最长的那一行不是段落',
  );
});

test('段落以 "第 N 节。" 开头，长度含前缀', () => {
  const lines = makeDocument(1).split('\n');
  const para = lines.find((line) => line.startsWith('第 '));

  assert.ok(para, '找不到段落行');
  assert.equal(para.length, PARAGRAPH_CHARS);
  assert.ok(para.startsWith('第 1 节。'), `段落前缀不对：${para.slice(0, 12)}`);
});

// ---------------------------------------------------------------------------
// 结构：性能问题往往藏在这些块里，不在"两万个段落"上
// ---------------------------------------------------------------------------

test('每节都带上了表格 / 嵌套列表 / 围栏代码块 / 引用块 / 标题', () => {
  // 少了这些，压测就只是"两万个段落" —— 而那测不到表格构造、
  // 高亮切分、块级嵌套这些真正容易慢的地方。
  const section = makeDocument(1);

  assert.match(section, /^## 第 1 节 · 压测语料$/m, '没有二级标题');
  assert.ok(section.includes('| --- | ---: | --- |'), '没有表格分隔行（表格会退化成段落）');
  assert.ok(section.includes('\n  - 嵌套项 1'), '没有嵌套列表');
  assert.ok(section.includes('```rust'), '没有带语言的围栏代码块');
  assert.ok(section.includes('\n> 引用第 1 节。'), '没有引用块');
});

test('围栏代码块是配对的（不会被吃成全文）', () => {
  const section = makeDocument(1);
  const fences = section.split('\n').filter((line) => line.startsWith('```'));

  assert.equal(fences.length, 2, `每节应当恰好一对围栏，实际 ${fences.length}`);
  assert.equal(fences[0], '```rust', '开启围栏应当带语言标注');
  assert.equal(fences[1], '```', '关闭围栏不该带语言标注');
});

test('全篇只有 LF，没有 CR', () => {
  // 行尾语义在这个项目里是头等大事（Windows 是首要平台）。
  // 压测语料必须是干净的 LF，否则基准里混进了一堆与性能无关的差异。
  const large = makeLargeDocument();

  assert.ok(!large.includes('\r'), '压测语料里出现了 CR');
});

test('文档以换行结尾', () => {
  // 这是**刻意的**（见 corpus.mjs 的注释）：真实文档绝大多数如此。
  // 钉住它是因为 `describeDocument` 的 `lines` 口径依赖这一点。
  assert.ok(makeLargeDocument().endsWith('\n'));
});

test('空文档算 0 行（而不是 1 行）', () => {
  // `''.split('\n')` 得到 `['']` —— 长度 1。直接用它会把空文档报成"1 行"，
  // 和 `wc -l` 的口径对不上。这个分支没有别的用例会碰到，
  // 所以单独钉一下（否则那个 `markdown === ''` 判断删掉也没人知道）。
  assert.deepEqual(describeDocument(''), { bytes: 0, lines: 0, chars: 0 });
  // 反过来：只有换行的文档确实是 1 行。
  assert.equal(describeDocument('\n').lines, 2);
});

// ---------------------------------------------------------------------------
// 确定性与入参校验
// ---------------------------------------------------------------------------

test('生成是确定性的', () => {
  // 不确定的语料会让前后两次测量失去可比性 —— 那基准就没有意义了。
  assert.equal(makeDocument(20), makeDocument(20));
  assert.equal(makeLargeDocument(), makeLargeDocument());
});

test('节数非法时抛错，而不是安静地产出空文档', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => makeDocument(bad),
      `sections=${String(bad)} 应当抛错（安静返回空文档会让基准量一个空跑）`,
    );
  }
});

// ---------------------------------------------------------------------------
// 表格语料（排序基准的输入）
// ---------------------------------------------------------------------------

test('表格语料造出 TABLE_ROWS 行表体，而且是一张连续的表', () => {
  const markdown = makeTable();
  const lines = markdown.split('\n');

  assert.equal(lines.length, TABLE_ROWS + 3, `应当 ${TABLE_ROWS} 行表体 + 表头 + 分隔行 + 结尾空行`);
  assert.equal(lines[lines.length - 1], '', '以换行结尾（与 makeDocument 同款）');
  assert.equal(lines[0], '| 名称 | 数量 | 单价 | 备注 |');
  assert.match(lines[1] ?? '', /^\| --- \| ---: \| ---: \| :--- \|$/, '分隔行要带显式对齐');

  const body = lines.slice(2, lines.length - 1);
  assert.equal(body.length, TABLE_ROWS);
  for (const line of body) {
    assert.ok(line.startsWith('| ') && line.endsWith(' |'), `不是表格行：${line}`);
    assert.equal(line.split('|').length - 2, TABLE_COLUMNS, `列数不对：${line}`);
  }

  // 表格中间出现空行会被切成两张表（或退化成段落）—— 那样基准量的就不是一张大表了。
  assert.ok(!markdown.includes('\n\n'), '表格语料里出现了空行');
});

test('表格语料里有大量并列（稳定性才有东西可测）', () => {
  const body = makeTable().split('\n').slice(2, -1);
  const names = new Set(body.map((line) => line.split('|')[1]?.trim()));

  assert.equal(names.size, TABLE_DISTINCT_NAMES, `名称列应当只有 ${TABLE_DISTINCT_NAMES} 个取值`);
  assert.ok(
    body.length >= names.size * 10,
    `并列太少（${body.length} 行 / ${names.size} 个取值）—— "稳定"这条断言会变成空测`,
  );
});

test('数量列非单调、带千分位，而且有重复值', () => {
  const body = makeTable().split('\n').slice(2, -1);
  const counts = body.map((line) => line.split('|')[2]?.trim() ?? '');

  // 单调递增的列排完序几乎不动任何行 —— 那基准就是一个空跑。
  const values = counts.map((text) => Number(text.replace(/,/g, '')));
  assert.ok(
    values.some((value, index) => index > 0 && value < (values[index - 1] ?? 0)),
    '数量列必须非单调，否则排序几乎不移动任何行',
  );
  assert.ok(
    counts.some((text) => text.includes(',')),
    '要有一个以上带千分位的写法，否则解析里的"摘逗号"那条分支在基准里是空的',
  );
  assert.ok(new Set(values).size < values.length, '要有重复值');
  assert.ok(values.every((value) => Number.isInteger(value) && value > 0), '数量列应当全是正整数');
});

test('备注列每 TABLE_BLANK_EVERY 行有一个空值', () => {
  // 空值必须真的出现在语料里，否则"空值永远排最后"在基准里无从验证。
  const body = makeTable().split('\n').slice(2, -1);
  const notes = body.map((line) => line.split('|')[4]?.trim() ?? '');
  const blanks = notes.filter((note) => note === '');

  assert.equal(blanks.length, Math.floor(TABLE_ROWS / TABLE_BLANK_EVERY));
  assert.ok(notes.some((note) => note !== ''), '不能整列都是空');
});

test('单价列带货币符号', () => {
  const body = makeTable().split('\n').slice(2, -1);
  const prices = body.map((line) => line.split('|')[3]?.trim() ?? '');

  assert.ok(prices.every((price) => price.startsWith('¥')), '单价列应当都带货币符号');
});

test('表格语料是确定性的，行数非法时抛错', () => {
  assert.equal(makeTable(20), makeTable(20));
  assert.equal(makeTable(), makeTable(TABLE_ROWS));

  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => makeTable(bad),
      `rows=${String(bad)} 应当抛错（安静返回空表格会让基准量一个空跑）`,
    );
  }
});

test('1000 行这个量级就是验收条款里的那个数', () => {
  assert.equal(TABLE_ROWS, 1000, `T3 验收写的是 1000 行排序，现在算出 ${TABLE_ROWS}`);
});
