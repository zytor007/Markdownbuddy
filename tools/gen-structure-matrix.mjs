#!/usr/bin/env node
/**
 * 生成 `docs/07-结构对照矩阵.md` —— `docs/06` §P1-03 要的那张矩阵的**可读形态**。
 *
 *     node tools/gen-structure-matrix.mjs --write     # 写文件
 *     node tools/gen-structure-matrix.mjs --check     # 只核对产物是不是最新的
 *
 * ## 为什么是生成器而不是手写的文档
 *
 * 矩阵里的每一格都是一个**可观测的事实**（阅读态产出什么标签、编辑态产什么装饰、
 * 导出时有没有降级账）。手写的话，改了行为之后文档不会响 —— 而"文档说 A、
 * 门禁验 B，两边都绿"正是这类表格最常见的失效方式（工作约定 24：
 * **手工跑的工具产物会静默过期**）。所以文档**与判据同源**：
 * 同一份 `structures.ts`（声明）+ 同一份 `observe.ts`（观测），
 * 文档只是把观测按人读的顺序重排一遍。
 *
 * ## 为什么要有 `--check`
 *
 * 它挡的是"改了代码 / 改了真源表，忘了重新生成文档"。没有它，文档会安静地
 * 停留在某一版，而**没有任何东西**会告诉你它过期了。`--check` 已接进
 * `pnpm test:tools`（经由 `tools/gen-structure-matrix.test.mjs`：那条用例
 * 真的 spawn 一次 CLI，见下）。
 *
 * ## 它不手抄任何数字
 *
 * 条数从 `STRUCTURES.length` 来、族数从 `CORPUS_FAMILIES.length` 来、
 * 跨列不变量的条数**从判据文件里数行首 `test('` 的行**来（逐行明细那 21 条
 * 在循环里拼、缩进过，所以不算 —— 见 `countCrossColumnTests`）、
 * `docs/06` 要求的条数下限从文档原文解析。手抄一个数字进文档，下次就得记着同步它。
 *
 * ## 结构：判据可被 `import` 来测
 *
 * 本文件的**失败路径平时永远跑不到**（文档是好的），而门禁判据写反了的结果
 * 不是"红"而是**永远绿**。所以判据一律**抛 `MatrixError` 而不是 `process.exit`**
 * —— 只会 `exit` 的分支在单测里无从验证，而它正是最该验证的那一条。
 * 退出码由最底下的 `main()` 统一收口，CLI 分派挡在 `invokedDirectly()` 后面：
 * `import` 本模块**不会**触发它、也**不会**写文件。
 *
 * ⚠️ `--write` 是**默认之外**的显式动作（不写参数 = 用法错、退出 2）：
 * 这样单测可以放心地跑"不带参数"那条用例，而不必担心它顺手改写仓库里的文档。
 */

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { observeSource } from '../apps/desktop/src/audit/observe.ts';
import {
  CORPUS_FAMILIES,
  PLAN_SENTENCE_ANCHOR,
  STRUCTURES,
  UNCOVERED_DECORATION_KINDS,
  UNCOVERED_DEGRADED_KINDS,
} from '../apps/desktop/src/audit/structures.ts';
import { DEGRADED_KINDS } from '../packages/md-export/src/index.ts';
import { DECORATION_SCOPES } from '../packages/md-editor/src/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 仓库根。`tools/` 的上一层。 */
export const REPO_ROOT = join(HERE, '..');

/** 产物路径。`--check` 读它，`--write` 覆盖它。 */
export const OUTPUT = join(REPO_ROOT, 'docs', '07-结构对照矩阵.md');

/** 跨列判据所在的文件 —— 条数是**从这里数出来的**，不手抄。 */
export const TEST_FILE = join(REPO_ROOT, 'apps', 'desktop', 'src', 'audit', 'structures.test.ts');

/** 需求原文所在的计划文档。 */
export const PLAN_DOC = join(REPO_ROOT, 'docs', '06-商业化品质审计与后续计划.md');

/** 语料清单 —— 字节语义的唯一真源。 */
export const CORPUS_MANIFEST = join(REPO_ROOT, 'tests', 'roundtrip', 'corpus.json');

/** 门禁自己的错误类型。见头注："判据一律抛异常，不 `process.exit`"。 */
export class MatrixError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MatrixError';
  }
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** Markdown 表格里不能出现裸的 `|`，也不能有换行。 */
function cell(text) {
  return String(text).replaceAll('|', '\\|').replaceAll('\n', '<br>');
}

/** 数组 → 反引号包起来的逗号列表；空数组给一个明确的"无"。 */
function list(values, empty = '—') {
  return values.length === 0 ? empty : values.map((value) => `\`${value}\``).join(', ');
}

/** 行内代码，反引号本身要逃。 */
function code(text) {
  return text.includes('`')
    ? `<code>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</code>`
    : `\`${text}\``;
}

/**
 * 这一行的**真实机证据缺口** —— 按这一行涉及哪几条 DOM 边界推出来。
 *
 * 为什么不给每一行写一句一样的话：那样 22 行会重复 22 遍同一句，
 * 读的人会直接跳过那一列。按行的实际内容推，说的是**这一行**具体缺什么：
 * 有的行缺"公式排版"，有的行缺"图表绘制"，但只要走 HTML 导出，
 * 就都缺那一段 DOM 建树（见 §6 的第一条）。
 */
function l3Gaps(row, seen) {
  const gaps = [];
  if (row.id === 'math' || row.id === 'math-unsupported') {
    gaps.push('公式在真 WebView 里的排版（KaTeX 的 CSS 与字体）');
  }
  if (seen.htmlDegraded.includes('graph')) {
    gaps.push('图表在真机上**真的画出来**（本批只保证源码可见降级）');
  }
  if (seen.readImageSrcs.length > 0) {
    gaps.push('图片块的挂载与灯箱');
  }
  if (row.id === 'table') {
    gaps.push('宽表横滚与 sticky 表头');
  }
  gaps.push('HTML 导出的正文建树与资源内联（`renderHtmlBody` + `inlineHtmlAssets`）');
  return gaps.join('；');
}

function section(title, level = 2) {
  return `${'#'.repeat(level)} ${title}\n`;
}

// ---------------------------------------------------------------------------
// 输入解析（可被单测直接喂字符串）
// ---------------------------------------------------------------------------

/**
 * 把 `docs/06` 那一句拆成"下限"与"点名名单"。
 *
 * 三步都可能失败，每一处都**抛**而不是回落到空值 —— 回落到空值会让
 * "文档改了措辞"表现为"覆盖度 0 / 0"，那看起来完全正常（名单是空的嘛），
 * 而判据会一路绿。宁可炸。
 */
export function parsePlanSentence(sentence) {
  const minCount = Number.parseInt(/至少\s*(\d+)\s*个结构/.exec(sentence)?.[1] ?? '', 10);
  if (!Number.isInteger(minCount)) {
    throw new MatrixError(`那一句里抠不到"至少 N 个结构"：${sentence}`);
  }
  const body = /对照矩阵：([^；]+)；/.exec(sentence)?.[1];
  if (body === undefined) {
    throw new MatrixError(`那一句里抠不到"对照矩阵：…；"的点名名单：${sentence}`);
  }
  const planNames = body.split('、').map((name) => name.trim());
  if (planNames.length === 0 || planNames[0] === '') {
    throw new MatrixError(`点名名单是空的：${sentence}`);
  }
  return { minCount, planNames };
}

/** 从计划文档里找那一句，再交给 `parsePlanSentence`。 */
export function readPlanSpec(docPath = PLAN_DOC) {
  const sentence = readFileSync(docPath, 'utf8')
    .split('\n')
    .find((line) => line.includes(PLAN_SENTENCE_ANCHOR));
  if (sentence === undefined) {
    throw new MatrixError(`在 ${docPath} 里找不到含「${PLAN_SENTENCE_ANCHOR}」的那一句`);
  }
  return parsePlanSentence(sentence);
}

/**
 * 判据文件里有几条**行首**的 `test('…')`。
 *
 * ⚠️ 它数的**不是**"这个文件里一共有几条用例"，而是"有几条**跨列不变量**"
 * —— 逐行明细那 21 条是在 `for (const row of STRUCTURES)` 循环里拼出来的，
 * 缩进过，所以不落进这个数（`^` 只认行首）。
 *
 * 这是一个**代理指标**，而且刻意是脆的：谁在顶层加一条 `test('…')`，
 * 条数立刻 +1、`buildMatrix` 里那道闸就抛，消息里同时点出两个文件。
 * 与其让它安静地漂，不如让它吵。
 */
export function countCrossColumnTests(testFilePath = TEST_FILE) {
  return (readFileSync(testFilePath, 'utf8').match(/^test\('/gm) ?? []).length;
}

// ---------------------------------------------------------------------------
// 跨列不变量清单
// ---------------------------------------------------------------------------

/**
 * 跨列不变量清单。
 *
 * ⚠️ 这份清单是**手写的**（判据的文字没法从断言里抠出来），所以它必须自带一条
 * 与判据文件对账的闸：条数不等就抛。手写完不核对的话，判据加了第 13 条
 * 而这里还写着 12 条 —— 那正是本批要消灭的那类不一致。
 */
export const INVARIANTS = [
  ['每个结构要么看得见、要么有降级账', '某一列上"什么都没留下" —— 静默丢失'],
  ['装饰种类清册两向核对', '有人产出了没人声明的种类 / 声明过期'],
  ['降级种类清册两向核对', '同上（降级那一侧）'],
  ['不产装饰的每一行必须给理由', '矩阵里出现"没人解释过"的一格'],
  ['光标压住整篇时版式类永不跳过', '光标点进标题 ⇒ 整行塌回普通段落（**版式跳**）'],
  ['单文件 HTML 产物零外链', '相对路径没被内联 —— 单文件导出之后它指向的位置不存在'],
  ['同一份输入两次观测相同', '解析器里有跨调用的隐藏状态（锚点计数器那类）'],
  ['编辑态文本模型是 LF-only', '有人拿编辑态文本当**字节**真源'],
  [`${code('graph-fence')} 生产无调用者`, `声明过期（那说明 ${code('classifyFence')} 接线补上了）`],
  ['点名覆盖率 + 条数下限', '文档加了结构、矩阵没跟上'],
  ['语料族两向核对', '语料清单长大 / 引用了不存在的语料'],
  ['语料族非空 + 清单字段自洽', '某一族其实是空话；传统编码被允许自动保存'],
];

// ---------------------------------------------------------------------------
// 正文
// ---------------------------------------------------------------------------

/**
 * 拼出整份文档。**纯读**：不写任何文件，可被单测反复调用（并据此断言确定性）。
 *
 * 确定性是 `--check` 能不能当门禁的前提，所以这里**不依赖任何时间/环境**：
 * 没有日期、没有随机、没有 map 迭代顺序（一律先 `sort()`）。
 */
export function buildMatrix() {
  const { minCount, planNames } = readPlanSpec();
  const crossColumnCount = countCrossColumnTests();

  if (INVARIANTS.length !== crossColumnCount) {
    throw new MatrixError(
      `跨列不变量的条数对不上：本表 ${INVARIANTS.length} 条，` +
        `${TEST_FILE} 里有 ${crossColumnCount} 条（按 ^test(' 计的）—— 补上或删掉一行`,
    );
  }

  const corpusCases = JSON.parse(readFileSync(CORPUS_MANIFEST, 'utf8')).cases;
  const caseByName = new Map(corpusCases.map((item) => [item.name, item]));

  const observations = new Map(STRUCTURES.map((row) => [row.id, observeSource(row.source)]));
  const degradedRoster = [...DEGRADED_KINDS].sort();
  const decorationRoster = Object.keys(DECORATION_SCOPES).sort();

  const out = [];

  out.push(`# 结构对照矩阵

> 本文件由 ${code('tools/gen-structure-matrix.mjs --write')} 生成，**请勿手改**。
> 真源：${code('apps/desktop/src/audit/structures.ts')}（声明）+ ${code('observe.ts')}（观测，跑真实链路）。
> 门禁：${code('apps/desktop/src/audit/structures.test.ts')}（${STRUCTURES.length} 行 × 5 列 + ${crossColumnCount} 条跨列不变量）。
> 重新生成：${code('node tools/gen-structure-matrix.mjs --write')}；核对是否过期：把 ${code('--write')} 换成 ${code('--check')}。

## 0. 怎么读这张表

**它回答什么。** 同一份 Markdown 会经过五条**不同的**路径 —— 阅读态
（${code('markdown-it')}）、编辑态（${code('@lezer/markdown')}）、保存、HTML 导出、Typst 导出。
两套解析器的边界与降级规则此前没有一张逐结构的契约，症状是"同一份文件在阅读态
是表格、在编辑态是普通段落"，而**两边都不报错**。这张表就是那份契约。

**证据等级。** 四列全部是 **L0/L1**（代码存在 + 纯数据/单元判据）。
最后一列"真实 WebView"一律写**未验证** —— 本仓的规矩是**不许把 L1 写成 L3**，
所以宁可留一片空白也不填一个没量过的结论。缺的那一件具体是什么，每行都写了。

**"不静默"是什么意思。** 一个结构在某一列上**要么产出可核对的内容，要么留下一条
降级账**。两者都没有 = 静默丢失 = 门禁红。这条对 HTML 与 Typst 两列各验一遍。

**⚠️ 表格里的 ${code('HTML（降级）')} 与 ${code('Typst（降级）')} 两列的**口径不同**。
典型例子是图表围栏：HTML 侧记账（${code('htmlSourceDegradations')} 给一条 ${code('graph')}），
Typst 侧不记账（源码以 ${code('#raw(…, block: true)')} 形态留在产物里，一字不丢、肉眼可辨）。
**两边都没丢内容，但一边有声、一边无声** —— 这是 ${code('typst.ts')} 头注里写明的有意取舍，不是缺口。

`);

  // ── 1. 语法结构总览 ───────────────────────────────────────────────────────
  out.push(section('1. 语法结构总览'));
  out.push(
    `共 ${STRUCTURES.length} 行。${code('编辑')} 一列里 ⚠️ 表示**没有装饰**（每一条都在 §5 里给了理由与用户文案），其余是产出的装饰种类。\n`,
  );
  out.push('| # | 结构 | 阅读（顶层标签） | 编辑（装饰种类） | 保存 | HTML（降级） | Typst（降级） |');
  out.push('| --- | --- | --- | --- | --- | --- | --- |');
  STRUCTURES.forEach((row, index) => {
    const seen = observations.get(row.id);
    const edit = seen.editKinds.length === 0 ? '⚠️ 无装饰' : list(seen.editKinds);
    out.push(
      `| ${index + 1} | ${cell(row.name)} ${code(row.id)} | ${list(seen.readTopTags)} | ${edit} | ` +
        `${seen.editorVerbatim ? '逐字' : '**不逐字**'} | ${list(seen.htmlDegraded)} | ${list(seen.typstDegraded)} |`,
    );
  });
  out.push('');

  // ── 1.1 逐行明细 ─────────────────────────────────────────────────────────
  out.push(section('1.1 逐行明细', 3));
  out.push(
    `每一格都是**实测**（${code('observeSource')} 跑完真实链路之后的取值）。
声明与实测对不上时，门禁会红在**这一行**上。\n`,
  );
  for (const row of STRUCTURES) {
    const seen = observations.get(row.id);
    out.push(section(`${row.name} · ${code(row.id)}`, 4));
    if (row.docNames.length > 0) {
      out.push(`**\`docs/06\` 点名的词**：${row.docNames.map((n) => `「${n}」`).join('、')}\n`);
    }
    out.push('```markdown');
    out.push(row.source.replace(/\n$/, ''));
    out.push('```\n');
    out.push('| 列 | 实测 | 判据 |');
    out.push('| --- | --- | --- |');
    out.push(
      `| 阅读 | 顶层 ${list(seen.readTopTags)}；出现过的标签 ${list(seen.readAllTags)} | ` +
        `正文里必须能读到 ${list(row.read.keeps, '（无断言）')}${row.read.drops ? `；不许出现 ${list(row.read.drops)}` : ''} |`,
    );
    out.push(
      `| 编辑 | ${seen.editKinds.length === 0 ? '**无装饰**' : list(seen.editKinds)} | ` +
        `种类集合**精确相等**（多一个少一个都红） |`,
    );
    out.push(
      `| 保存 | 编辑态装载后${seen.editorVerbatim ? '**逐字相同**' : '**不逐字**'} | ` +
        '装载前后的文本必须相等（夹具一律 LF，见 §4） |',
    );
    out.push(
      `| HTML | 降级账 ${list(seen.htmlDegraded, '**无**')} | 产物里必须出现 ${list(row.html.keeps)} |`,
    );
    out.push(
      `| Typst | 降级账 ${list(seen.typstDegraded, '**无**')} | 产物里必须出现 ${list(row.typst.keeps)} |`,
    );
    out.push(`| 真实 WebView | **未验证** | ${cell(l3Gaps(row, seen))} |`);
    out.push('');
    const notes = [
      ['阅读', row.read.note],
      ['编辑', row.edit.gap !== undefined ? `**理由与用户文案**：${row.edit.gap}` : row.edit.note],
      ['HTML', row.html.note],
      ['Typst', row.typst.note],
    ].filter(([, text]) => text !== undefined);
    if (notes.length > 0) {
      out.push('说明：\n');
      for (const [column, text] of notes) {
        out.push(`- **${column}**：${text}`);
      }
      out.push('');
    }
  }

  // ── 2. 文件结构 ──────────────────────────────────────────────────────────
  out.push(section('2. 文件结构（字节那一半）'));
  out.push(
    `${CORPUS_FAMILIES.length} 族，认 ${code('tests/roundtrip/corpus.json')} 里的语料 —— 那份清单由
${code('tools/gen-roundtrip-corpus.py')} 生成，是**字节语义的唯一真源**。本节只做**归属**：
判据两向核对（引用了不存在的语料要红；语料里冒出一份不属于任何一族的也要红）。

⚠️ 逐字节"保存后原样还在"的证据在 ${code('crates/md-fs')}（Rust 侧），**不在**这张表里 ——
这里不重新推一遍解码与行尾规则，那会造出第二份（更弱的）真源。

`,
  );
  out.push(
    '| # | 族 | `docs/06` 点名 | 语料 | 编码 | 行尾 | BOM | 混合 | 自动保存 | 考的是什么 |',
  );
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  CORPUS_FAMILIES.forEach((family, index) => {
    const items = family.cases.map((name) => caseByName.get(name));
    const encodings = [...new Set(items.map((item) => item?.encoding ?? '(探测)'))].join(' / ');
    const eols = [...new Set(items.map((item) => item?.eol ?? '?'))].join(' / ');
    const bom = items.some((item) => item?.hasBom) ? '有' : '无';
    const mixed = items.some((item) => item?.mixed) ? '有' : '无';
    const auto = items.every((item) => item?.autoSaveAllowed) ? '开' : '**关**';
    out.push(
      `| ${index + 1} | ${cell(family.name)} ${code(family.id)} | ` +
        `${family.docNames.length > 0 ? family.docNames.map((n) => `「${n}」`).join('、') : '—'} | ` +
        `${items.map((item) => `${code(item?.name ?? '?')}（${item?.bytes ?? '?'} B）`).join('<br>')} | ` +
        `${cell(encodings)} | ${cell(eols)} | ${bom} | ${mixed} | ${auto} | ${cell(family.what)} |`,
    );
  });
  out.push('');

  // ── 3. 覆盖度与清册 ──────────────────────────────────────────────────────
  out.push(section('3. 覆盖度与清册'));
  out.push(
    `\`docs/06\` §P1-03 的原话是"建立**至少 ${minCount} 个结构**的对照矩阵：${planNames.join('、')}。
每个结构记录阅读、编辑、保存和导出结果。"本节把它对账一遍。

| 项 | 值 |
| --- | --- |
| 文档要求的条数下限 | ${minCount} |
| 文档点名的结构 | ${planNames.length} 个 |
| 本表的条数 | ${STRUCTURES.length} 行语法结构 + ${CORPUS_FAMILIES.length} 族文件结构 = **${STRUCTURES.length + CORPUS_FAMILIES.length}** |
| 点名覆盖率 | ${planNames.length - planNames.filter((name) => ![...STRUCTURES, ...CORPUS_FAMILIES].some((item) => item.docNames.includes(name))).length} / ${planNames.length} |

点名名单是**从 ${code('docs/06')} 原文里解析出来的**（不抄进代码）：文档加了第
${planNames.length + 1} 个结构而矩阵没跟上时，判据会红在"覆盖度"那一条上。

### 3.1 降级种类清册

${degradedRoster.length} 个种类，每一个都必须**要么被某个结构产出、要么被声明为"今天没有结构产出它"**。
两向都查：漏一个要红，声明了却真的被产出（= 接线补上了、说明过期了）也要红。

`,
  );
  out.push('| 种类 | 状态 | 说明 |');
  out.push('| --- | --- | --- |');
  for (const kind of degradedRoster) {
    const producedBy = STRUCTURES.filter((row) => {
      const seen = observations.get(row.id);
      return seen.htmlDegraded.includes(kind) || seen.typstDegraded.includes(kind);
    }).map((row) => row.id);
    const declared = UNCOVERED_DEGRADED_KINDS[kind];
    out.push(
      `| ${code(kind)} | ${producedBy.length > 0 ? `有结构产出（${producedBy.map((id) => code(id)).join(', ')}）` : '**今天没有结构产出它**'} | ${cell(declared ?? '—')} |`,
    );
  }
  out.push('');
  out.push('### 3.2 装饰种类清册\n');
  out.push(
    `${decorationRoster.length} 个种类（=${code('DECORATION_SCOPES')} 的键，作用域表是穷尽表，漏一个 ${code('tsc')} 就红）。\n`,
  );
  out.push('| 种类 | 作用域 | 状态 | 说明 |');
  out.push('| --- | --- | --- | --- |');
  for (const kind of decorationRoster) {
    const producedBy = STRUCTURES.filter((row) => observations.get(row.id).editKinds.includes(kind)).map(
      (row) => row.id,
    );
    const declared = UNCOVERED_DECORATION_KINDS[kind];
    out.push(
      `| ${code(kind)} | ${code(DECORATION_SCOPES[kind])} | ${producedBy.length > 0 ? `有结构产出（${producedBy.map((id) => code(id)).join(', ')}）` : '**今天没有结构产出它**'} | ${cell(declared ?? '—')} |`,
    );
  }
  out.push('');

  // ── 4. 跨列不变量 ────────────────────────────────────────────────────────
  out.push(section('4. 跨列不变量'));
  out.push(
    `逐行断言之外，另有 ${crossColumnCount} 条**跨列**判据 —— 它们才是"矩阵"这个形态的价值所在：
单看一列看不出问题，跨列一比就看出来了。每一条都在
${code('apps/desktop/src/audit/structures.test.ts')} 里有对应的用例，**都做过突变验证**
（${code('M1')} 真源改 / ${code('M2')} 生产改 / ${code('M3')} 降级留下原地址 /
${code('M4')} 清册漏项 / ${code('M5')} 语料族漏一份 / ${code('M6')} 文档点名新结构，
六类全部红在正确的断言上）。

| # | 判据 | 它挡的是什么 |
| --- | --- | --- |
${INVARIANTS.map(([what, why], index) => `| ${index + 1} | ${what} | ${why} |`).join('\n')}

**关于第 6 条的诚实边界。** 零外链的**读回器**（${code('md-export')} 的 ${code('externalRefs')}）
刻意不复用重写器的正则，但它**共用** ${code('isResourceAttr')} 那个属性名判定。
所以"改写器不认某个属性"这种故障两边会一起瞎 —— 突变验证里 ${code('M3')}
选的正是**能抓住**的那种形状（认了属性、但值没换掉）。

`);

  // ── 5. 已知缺口 ──────────────────────────────────────────────────────────
  out.push(section('5. 已知缺口与语义分叉（都在判据里钉着）'));
  out.push(`| # | 缺口 | 今天的样子 | 用户看到什么 |`);
  out.push('| --- | --- | --- | --- |');
  const gaps = [
    [
      '块级公式在**两格"相对缩进"**里不装饰（列表项续行 ≥ 4 / 引用后制表符 + 1 空格）',
      '⚠️ **前缀那一族已经修好**（2026-10-25）：`> $$x$$` / `- $$x$$` / `1. $$x$$` / 嵌套 / 引用里多行现在与阅读态一致 —— 做法是让 `md-editor` 的 `prefix.ts` 从**语法树**取"这一行的内容起点"（块起点 / 引用层数），再把它当 `findBlockMath` 的第三个参数传下去。同一个根因的**反方向**（引用里的懒惰续行 `> a\\n$$x$$` 被多认）也在这一批修好了。**剩两格不修，理由不同**：①**列表项里缩进 ≥ 4 的续行** —— 装饰区间会被撑到整行，`- a\\n    $$x$$` 的区间是 `    $$x$$`，而那颗 widget 拿这一段**单独**过 `renderDocument`，4 个空格在顶层是缩进代码块 ⇒ 画出来是一颗代码块，比显示源码更坏；真修要动接线层（让 widget 知道"这段源码在哪个容器里"）。②**`>` 之后制表符再一个空格**（`>\\t $$x$$`）—— 制表符从第 1 列展开到第 4 列、再加 1 个 ⇒ 块解析器算的相对缩进是 3 < 4，所以阅读态是公式；而这里交回去的是 `$$x$$` 的**绝对列** ⇒ 判成缩进代码块。修它得在计划器里重做制表符展开 + `sCount - blkIndent`，那是重写块解析器的一部分，本批刻意不做。⚠️ 实测 `>` 之后 **0–4 个空格两边都认**、5 个起都不是 —— 别把这一族当成本批的代价（头注里曾写成"4 个空格会少认"，是推断错，已改准并由 3/4/5 三条语料钉住）',
      '这两格照旧显示 LaTeX 源码、**可正常编辑**（方向都是"编辑态少认"，不丢内容）；其余前缀形态现在与阅读态一致（`block-math-agreement.test.ts` 逐条对账，含 `>` 之后 3/4/5 个空格与制表符那一族）',
    ],
    [
      '图表围栏在编辑态是代码块',
      '`PlanInput.classifyFence` 是应用层注入的，而生产还没有调用者（判据扫源码盯着）',
      '显示成代码块，**源码可读**',
    ],
    [
      '`HTML block` 在编辑态只显示源码 + 样式',
      '块级替换要注入白名单后的 HTML，而全仓只有一条 `innerHTML` 边界',
      '源码 + 版式样式（不是渲染后的 HTML）',
    ],
    [
      '脚注引用与提示框标记在编辑态**不渲染成它们的渲染形态**',
      '`[^1]` / `[!NOTE]` 在语法树里都是 `Link`，编辑态**不装饰**、照原样显示源码。⚠️ 判据**已经有了**：`md-editor` 的 `references.ts` 现在能查同一棵树里的定义表，`[^1]` 是不是脚注引用问得出来（2026-10-25 后半批）。缺的是**渲染形态** —— 上标要的是 `sup` + 一个**编号**，而编号按"首次引用顺序"排（`md-render` 的 `footnote.ts` 规则 1），那是整篇文档的事；按标签字面显示一个数字会与阅读态分叉，比现在更糟',
      '`[^1]` / `[!NOTE]` 的**源码**，方括号还在、可正常编辑（2026-10-25 之前方括号被当成链接藏掉，屏幕上只剩 `^1` / `!NOTE`）',
    ],
    [
      '未引用的脚注定义**内容真的丢了**',
      '⚠️ **上游**行为：定义被脚注规则收进 env，而那一节只在有引用时才输出 —— 导出侧看不到它',
      '定义在阅读态与两种导出里都不出现（`md-export` 与 `md-render` 各有一条用例钉着这件事）',
    ],
    [
      '行内公式撞上**行尾注释**：阅读态画、编辑态不画',
      '⚠️ 两个来源对"注释吃到哪"口径不同：`@lezer/markdown` 的 `CommentBlock` 吃到**行尾**（实测 `<!-- a -->$x$` 是 `[0,13)`），而 `md-render` 只摘 `-->` **之前**那一段 ⇒ 编辑态把 `$x$` 也当注释挡掉（保守那一侧）',
      '同一个 `<!-- a -->$x$` 在阅读态是排版后的公式、在编辑态是源码；**两边都不丢内容**，`plan.test.ts` 有一条用例钉着这个分叉',
    ],
  ];
  gaps.forEach(([title, why, visible], index) => {
    out.push(`| ${index + 1} | ${cell(title)} | ${cell(why)} | ${cell(visible)} |`);
  });
  out.push('');
  out.push(`**"点得出来的失败不许静默"** —— 上面 **${gaps.length}** 条里每一条都能在表里找到对应的行，
且那一行的 ${code('编辑')} 列要么是精确的种类集合、要么带一段理由（判据第 4 条）。

⚠️ **这个条数由本文件复算**（${code('gaps.length')}），别处不要手抄 —— 手抄下来的那个数
不会跟着这一节长（工作约定 19）。引用它时说"见 ${code('docs/07')} §5"。
`);
  out.push(`## 6. 本表的证据等级与缺口`);
  out.push(
    `| 覆盖到的 | 证据等级 |
| --- | --- |
| 阅读 / 编辑 / 保存 / HTML（纯数据段）/ Typst，逐结构 | **L0/L1**：代码存在 + 纯数据与单元判据，已在 ${code('pnpm test')} 里 |
| 逐字节保存（编码 / 行尾 / BOM） | **L1**：Rust 侧 ${code('cargo test --workspace')}，语料归属见 §2 |
| ${code('renderHtmlBody')} + ${code('inlineHtmlAssets')}（DOM 建树 + 资源内联） | **未验证（L3）**：${code('export/html.ts')} 第一行是 Vite 的 ${code('?inline')} 导入，裸 Node 里 import 不进来；且要一个真 ${code('document')}（${code('outerHTML')} / ${code('querySelectorAll')}），全仓唯一那份替身没有这两项 |
| 真实 WebView 走查（公式排版、图表绘制、灯箱、滚动、IME） | **未验证（L3）** |
| 候选制品 + 干净机器（L4）/ 三平台发布（L5） | **未验证**：见 ${code('release/0.1.0/PRODUCTION_STATUS.md')} |

**这张表能声称什么、不能声称什么。** 它能声称的是"这些结构在纯数据层的
行为是**逐格钉住的**、且降级不静默"；它**不能**声称"用户看到的就是这样" ——
把 DOM 挂载、字体、布局、绘制都算进来之后，中间还隔着一整个真实 WebView。
那一段要等能跑真机的环境（本仓目前起不来 headless 浏览器，见 ${code('docs/04')} §环境坑）。
`,
  );

  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** 见 `gen-gfm-spec.mjs` 里同名的那个 —— 包括"必须过 realpathSync"的理由。 */
export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/**
 * 退出码：`0` 通过 / `1` 检查过了但不新鲜（或产物缺失）/ `2` 用法错。
 *
 * `outputPath` / `build` 是**为单测留的注入口**：真实调用一律用默认值，但
 * "产物过期"与"产物不存在"这两条分支平时**永远跑不到**（仓库里的文档是好的），
 * 而判据写反了的结果不是"红"而是**永远绿**。把落盘路径做成参数之后，
 * 单测就能把这两个分支真的走一遍 —— 同 `fetch-spec.mjs` 拆
 * `fetchCorpus` / `writeCorpus` 的理由。
 */
export function main(argv = process.argv.slice(2), { outputPath = OUTPUT, build = buildMatrix } = {}) {
  const check = argv.includes('--check');
  const write = argv.includes('--write');
  const known = argv.filter((arg) => arg === '--check' || arg === '--write');

  if (known.length !== argv.length || check === write) {
    console.error('用法：node tools/gen-structure-matrix.mjs --check | --write');
    return 2;
  }

  let markdown;
  try {
    markdown = build();
  } catch (error) {
    if (!(error instanceof MatrixError)) throw error;
    console.error(`\x1b[31m✗\x1b[0m ${error.message}`);
    return 1;
  }

  if (write) {
    writeFileSync(outputPath, markdown);
    console.log(`生成 ${outputPath}`);
    console.log(
      `  ${STRUCTURES.length} 行语法结构 · ${CORPUS_FAMILIES.length} 族文件结构 · ${INVARIANTS.length} 条跨列不变量`,
    );
    return 0;
  }

  let current = null;
  try {
    current = readFileSync(outputPath, 'utf8');
  } catch {
    console.error(`\x1b[31m✗\x1b[0m ${outputPath} 不存在 —— 跑 node tools/gen-structure-matrix.mjs --write 生成它`);
    return 1;
  }
  if (current !== markdown) {
    console.error(
      `\x1b[31m✗\x1b[0m ${outputPath} 已过期 —— 跑 node tools/gen-structure-matrix.mjs --write 重新生成并提交`,
    );
    return 1;
  }
  console.log(
    `✅ 结构对照矩阵是最新的（${STRUCTURES.length} 行 + ${CORPUS_FAMILIES.length} 族 + ${INVARIANTS.length} 条跨列不变量）`,
  );
  return 0;
}

if (invokedDirectly()) {
  process.exitCode = main();
}
