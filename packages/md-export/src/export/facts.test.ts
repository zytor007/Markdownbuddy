/**
 * `typst-facts.json` 的对账。
 *
 * ## 这一套解决什么问题
 *
 * `escape.ts` / `math.ts` 里的表、`typst.ts` 产出的形状，全都是**从知识里写出来
 * 的规则**。这类规则的错法极其安静：映射出一个 Typst 不存在的名字（`cap` → `sect`），
 * 或者写一个看着像但含义不同的形状（分隔线写成 `---`，Typst 渲染成破折号），
 * **都是编译通过、产物不对**。所以每一条都得拿真二进制跑一遍（工作约定 14），
 * `typst-facts.json` 就是那一遍的结果，而这里是"代码与那份结果没有分叉"的判据。
 *
 * ## 为什么不是"跑一遍探针就算数"
 *
 * 探针只在有人手动跑的时候才跑。而这里跑在 `pnpm test` 里 —— 谁改了表却忘了重跑
 * 探针，`facts.json` 还是旧的，本文件当场红。**改表 → 重跑探针 → facts 变 → 这里
 * 要么绿要么红**，这条链子把"手动跑过"变成"每次都被检查"。
 *
 * ## 覆盖面刻意做成"对称"的
 *
 * 每一类都查两个方向：
 *
 * * 代码里有的值，facts 里必须有（漏跑探针 = 红）；
 * * facts 里有的名字，代码里必须还认得（删了形状却留着一格 = 红）。
 *
 * 再补一条"语料与 facts 的名单互相对齐"——加一条 fixtures 语料却忘了重跑探针，
 * 症状会是"那篇语料从来没被编译过"，而它不会有任何报错。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MATH_ANNOTATED,
  MATH_BINARY,
  MATH_BLACKBOARD,
  MATH_PHANTOM,
  MATH_SPACING,
  MATH_SYMBOLS,
  MATH_UNARY,
} from './math.ts';
import { TYPST_HARMLESS, TYPST_MUST_ESCAPE } from './escape.ts';
import { FIGURE_CAPTION_ATTR } from './figure.ts';
import { LAYOUT_IDS } from './layout.ts';
import { TEMPLATE_TIERS } from './template.ts';

const here = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

interface Facts {
  readonly typstVersion: string;
  readonly escape: {
    readonly mustEscape: readonly string[];
    readonly harmless: readonly string[];
    readonly escapedRenders: boolean;
  };
  readonly math: { readonly ok: readonly string[]; readonly bad: readonly unknown[] };
  readonly markup: { readonly ok: readonly string[]; readonly bad: readonly unknown[] };
  readonly documents: { readonly ok: readonly string[]; readonly bad: readonly unknown[] };
  readonly templates: { readonly ok: readonly string[]; readonly bad: readonly unknown[] };
}

const facts: Facts = JSON.parse(readFileSync(here('typst-facts.json'), 'utf8'));
const fixtures: Record<string, string> = JSON.parse(readFileSync(here('fixtures.json'), 'utf8'));

/** 语料名（`fixtures.json` 里 `_` 开头的是注释键）。 */
const fixtureNames = Object.keys(fixtures).filter((name) => !name.startsWith('_'));

// ────────────────────────────────────────────────────────────────────────────
// 版本与元信息
// ────────────────────────────────────────────────────────────────────────────

test('facts 里记着产生它的 Typst 版本', () => {
  // 版本是这份事实的**适用范围**。换版本要重跑探针 —— 转义表与形状都可能变，
  // 而"变了"这件事只在这里看得见。
  assert.equal(typeof facts.typstVersion, 'string');
  assert.equal(facts.typstVersion.startsWith('typst '), true, facts.typstVersion);
});

test('三份清单里没有 `undefined` 字样（那是"算错了"的痕迹，不是内容）', () => {
  // 这条来自一条踩过的坑：拿"没找到"当"空"会把 `noundefined` 这类词写进清单，
  // 而它看起来像一条正常的条目。
  for (const list of [facts.math.ok, facts.markup.ok, facts.documents.ok]) {
    for (const entry of list) {
      assert.equal(entry.includes('undefined'), false, `清单里有 ${JSON.stringify(entry)}`);
    }
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 转义表
// ────────────────────────────────────────────────────────────────────────────

test('转义名单与探针结果**逐字逐序**一致（两份名单都是）', () => {
  // 顺序也断言：探针的候选顺序是固定的，表跟着它写，对不齐说明有人手改过其中一份。
  assert.deepEqual(facts.escape.mustEscape, TYPST_MUST_ESCAPE);
  assert.deepEqual(facts.escape.harmless, TYPST_HARMLESS);
  assert.equal(facts.escape.escapedRenders, true);
});

// ────────────────────────────────────────────────────────────────────────────
// 数学表
// ────────────────────────────────────────────────────────────────────────────

test('`MATH_SYMBOLS` 的每个值都在探针跑通的清单里', () => {
  const probes = new Set(facts.math.ok);
  for (const value of new Set(Object.values(MATH_SYMBOLS))) {
    assert.equal(probes.has(`符号 ${value}`), true, `符号 ${value} 没被探针跑过（或跑不通）`);
  }
});

test('间距 / 一元 / 二元 / 注记 / 折叠 / 空心 六张表的值都在清单里', () => {
  const probes = new Set(facts.math.ok);
  const expect = (
    label: string,
    values: readonly string[],
  ): void => {
    for (const value of new Set(values)) {
      assert.equal(probes.has(`${label} ${value}`), true, `${label} ${value} 没被探针跑过`);
    }
  };

  expect('间距', Object.values(MATH_SPACING));
  expect('一元', Object.values(MATH_UNARY));
  expect('二元', Object.values(MATH_BINARY));
  expect('注记', [...MATH_ANNOTATED]);
  expect('折叠', [MATH_PHANTOM]);
  expect('空心', Object.values(MATH_BLACKBOARD));
});

test('空心字母的**兜底路径**也被跑过（`bb(A)` 与 `bb("AB")`）', () => {
  const probes = new Set(facts.math.ok);
  // 短名表之外的字母全落在兜底上，所以兜底必须有一格。
  assert.equal(probes.has('空心兜底 bb(A)'), true);
  // 多字母那一格是**必须**的：`bb(AB)` 实测是 `unknown variable: AB`，
  // 只有多字母才会暴露 —— 单字母那格恰好过得去。
  assert.equal(probes.has('空心兜底 bb("AB")'), true);
});

test('两处字符串字面量实参也在清单里（`\\text{}` 与 `\\operatorname{}`）', () => {
  const probes = new Set(facts.math.ok);
  assert.equal(probes.has('文本实参 "abc"'), true);
  assert.equal(probes.has('算符 op("argmax")'), true);
});

test('数学清单没有漏网的失败项', () => {
  assert.deepEqual(facts.math.bad, []);
});

// ────────────────────────────────────────────────────────────────────────────
// 产物形态
// ────────────────────────────────────────────────────────────────────────────

test('产物形态：31 格全部编译通过、且渲染出预期的字', () => {
  assert.deepEqual(facts.markup.bad, []);
  assert.equal(facts.markup.ok.length, 31);
});

test('几格**关键的**形态必须在清单里（删掉它们等于这条判据没了）', () => {
  const labels = new Set(facts.markup.ok);
  for (const label of [
    // 分隔线的正确写法；以及"`---` 会变成破折号"这条陷阱留证
    '分隔线',
    '分隔线陷阱（--- 是破折号）',
    // figure 的内外两个 `#` 的取舍，两侧都有留证
    '图与图注',
    '图与图注与链接',
    '图与图注与链接（内层漏 # 会变成字面量）',
    // 行内代码的反引号规则（N=2 那一格是实测例外）
    '行内代码带反引号',
    // 两处可见降级：转不了的公式与 HTML 必须在产物里留痕
    '可见降级块',
    '可见行内降级',
    // 表格 / 提示框：结构最复杂的两格
    '表格',
    '提示框',
  ]) {
    assert.equal(labels.has(label), true, `形态清单里少了「${label}」`);
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 语料端到端
// ────────────────────────────────────────────────────────────────────────────

test('每一条语料都真的走完了管线、产物都编译通过', () => {
  assert.deepEqual(facts.documents.bad, []);
});

test('`fixtures.json` 与 facts 的语料名单**互相**对齐', () => {
  // 只查一个方向不够：加了语料没重跑探针 ⇒ 那篇从来没被编译过（而它不报错）；
  // 删了语料没重跑 ⇒ facts 里留着一条早就消失的名字。
  assert.deepEqual([...facts.documents.ok].sort(), [...fixtureNames].sort());
});

// ────────────────────────────────────────────────────────────────────────────
// 语料本身的完整性
// ────────────────────────────────────────────────────────────────────────────

test('语料里有几篇**必须在**的难例子', () => {
  // 这些不是"随便凑的语料"，每一条都钉着一类会静默出错的写法：
  for (const name of [
    'escapeAll', // 31 个候选字符全塞进正文
    'table', // 单元格里有 `]` 与 `_`（转义错了会把块切坏）
    'figure', // 图注来自 `title`
    'figureLinked', // 图注 + 链接
    'mathDegraded', // 认不出的公式 ⇒ 可见降级
    'mathUnknownCmd', // 行内降级
    'footnote', // 定义搬到引用处
    'footnoteOrphan', // 没人引用的定义不能消失
    'rawHtml', // 原始 HTML ⇒ 可见降级
    'thematicBreak', // 分隔线（`---` 那个坑）
    'looseListItemParagraphs', // 松散列表项多段（第二段并段那个坑）
    'empty', // 空文档
  ]) {
    assert.equal(fixtureNames.includes(name), true, `语料里少了 ${name}`);
  }
});

test('图块那两篇语料指向同一张真实存在的图（探针目录里有 `dot.png`）', () => {
  // 图画不出来时 Typst 是**报错**的，而报错会掩盖这一格真正要测的东西
  // （图注、链接、`#` 的取舍）。所以探针在现场放了一张 1×1 的 PNG，
  // 语料必须引用它，引错了会在重跑探针时以"编译不过"的形式暴露。
  assert.equal(fixtures.figure?.includes('dot.png'), true);
  assert.equal(fixtures.figureLinked?.includes('dot.png'), true);
});

test('`FIGURE_CAPTION_ATTR` 是图片块判据读的那个属性', () => {
  assert.equal(FIGURE_CAPTION_ATTR, 'title');
});

// ────────────────────────────────────────────────────────────────────────────
// 模板与版式（T11c）
// ────────────────────────────────────────────────────────────────────────────
//
// 这一段的形状与上面几段**刻意一致**：探针跑真二进制拿到事实，这里断言"代码与
// 事实没有分叉"。区别在于模板那一层走的是 **PDF**（HTML 产物里没有页眉页脚页码，
// 也不发射 `font-family`，验不了分页与字体）。

test('模板那一层：全部格通过、且数量没被悄悄改小', () => {
  assert.deepEqual(facts.templates.bad, []);
  // 数量写死是有意的：删掉一格（比如"不封会被切开"那个对照）会让**别的**断言
  // 照样绿，而那条判据其实已经没了。改数量必须是一次显式的动作。
  assert.equal(facts.templates.ok.length, 35);
});

test('几格**关键的**模板事实必须在清单里（删掉它们等于那几条判据没了）', () => {
  const labels = new Set(facts.templates.ok);
  for (const label of [
    // 表格行三格缺一不可：不封会被切开（对照，证明探针抓得到）、封了不切
    // （`TABLE_ROW_GUARD` 就是靠这一格才敢写）、整表封会溢出（陷阱，别照做）。
    '表格行 · 不封（对照：证明这个探针抓得到）',
    '表格行 · #show table.cell 封一层 ⇒ 不再被切开',
    '表格行 · 整表包 #block(breakable: false)（陷阱：内容溢出被裁）',
    // 页码：裸 counter 出的是字面量，这个坑在 `template.ts` 的注释里引用了。
    '页码 · 裸 `#counter(page)` 渲染成**字面量**（不是数字）',
    '页码 · `context { … .display() }` 才渲染成数字',
    // 封面与页眉：精档的四条判据全靠这两格。
    '封面 · #page(header: none, …) 让封面那页没有页眉',
    '封面 · 正文页码从 1 重新数（封面那页没有页码）',
    '页眉 · 陷阱：自动页脚（`numbering`）与手动 `counter` 有偏移 ⇒ 页眉里别放页码',
    // 字体：缺字体是静默回退，"抽到中文"证明不了字体对 —— 这两格是唯一能守的点。
    '字体 · 字体名不存在时只有 warning、退出码仍是 0、文本照抽（静默回退）',
    '字体 · 随包字体真的被嵌入（判据是 PDF 里的 /BaseFont，不是「抽到了中文」）',
    // 行距：`layout.ts` 里存 leading 而不是"倍数"的理由就在这一格。
    '行距 · 实测 `行距 = 自然行高 + leading`',
    // 段距：`template.ts` 的 `parSpacingEm` 写成 `leading + 段距` 的理由就在这两格
    // （T11f 实测：论文档原先发射 `spacing: 0em`，相邻两段叠成一行）。
    '段距 · 陷阱：`spacing: 0em` 让相邻两段**叠在一起**（段间比行间还近）',
    '段距 · `spacing` 取代 leading：`spacing = leading` 时段间与行间同距',
    // 列表段距：`typst.ts` 的 `renderListItem` 给后续段落空行分隔的理由就在这三格
    // （T11g 实测：单换行把第二段并进第一段那一行；缩进省不得，省了列表断成两截）。
    '列表 · 陷阱：单换行把第二段并进第一段那一行（不是新段落）',
    '列表 · 空行 + 缩进到内容列 ⇒ 项内新段落（段距与顶级段落一致）',
    '列表 · 陷阱：空行不缩进 ⇒ 段落逃出列表项（有序列表断成两截重新编号）',
    // 列表缩进：`template.ts` 的 LIST_INDENT_GUARD 用 #show list.item 豁免首行缩进，
    // 与 CSS 出口 li > p 同口径（T11h 实测：续段不缩、正文仍缩）。
    '列表缩进 · #show list.item 豁免首行缩进（续段不缩、正文仍缩）',
    // 代码块分页：`template.ts` 的 CODE_BLOCK_GUARD 用 #show raw.where(block: true)
    // 封 breakable: false（T11i 实测：默认 #raw(block: true) 会跨页，封了整块不切）。
    '代码块 · 陷阱：#raw(block: true) 默认可跨页（首行与末行落在两页）',
    '代码块 · #show raw.where(block: true) 封 breakable: false ⇒ 整块不跨页',
  ]) {
    assert.equal(labels.has(label), true, `模板事实里少了「${label}」`);
  }
});

test('真产物的八格与「档位 × 版式」**双向**对齐', () => {
  // 只查一个方向不够：加了一档版式/档位没重跑探针 ⇒ 那一组**从来没被编译过**
  // （而它不报错）；删了一组没重跑 ⇒ facts 里留着一条早就消失的名字。
  const expected = TEMPLATE_TIERS.flatMap((tier) =>
    LAYOUT_IDS.map((id) => `真产物 · ${tier}/${id}`),
  );
  const actual = facts.templates.ok.filter((label) => label.startsWith('真产物 · '));
  assert.deepEqual([...actual].sort(), [...expected].sort());
});

test('版式令牌那五类开关都有格（加了新令牌忘了补探针 ⇒ 红）', () => {
  const labels = [...facts.templates.ok];
  for (const prefix of ['底色 ·', '等宽数字 ·', '段首缩进 ·', '目录 ·', '标题编号 ·']) {
    assert.equal(
      labels.some((label) => label.startsWith(prefix)),
      true,
      `模板事实里少了「${prefix}」那一类`,
    );
  }
});
