/**
 * **结构对照矩阵的门禁** —— `docs/06` §P1-03 那张矩阵的机器判据。
 *
 * ## 它盯的是"不静默丢失内容"
 *
 * 验收标准的原话是：**"支持范围明确；不支持结构有可见降级；保存不改变未编辑区域
 * 字节；渲染与导出不静默丢失内容；每个差异都有理由和用户文案"**。
 * 前四条都能化成会红的断言，第五条（"都有理由和用户文案"）尤其容易被写成一堆
 * 散文放在文档里 —— 本文件把它钉成 `EditExpectation.gap`：**编辑态不产装饰时
 * 必须给理由**，空着就红。
 *
 * ## 两条与"手抄清单"有关的规矩
 *
 * 1. **点名名单从 `docs/06` 的原文里解析**（见 `planSpec`），不抄进代码。
 *    抄进代码的名单在文档加了第 21 个结构时不会有任何东西响。
 * 2. **覆盖度是两向的**。装饰种类 / 降级种类 / 语料清单三处都是：
 *    "有人声明却没被产出"要红，"被产出却没人声明"也要红。
 *    单向的清单（"只查我列出来的那几个"）在本仓是已知的一类静默缺陷。
 *
 * ## 为什么一行一条用例
 *
 * 22 个结构 × 5 列，写成一个大循环的话第一条断言就把整轮打断了，
 * 而"哪几个结构错了"比"第一个错的是谁"有用得多。一行一条用例还有一个好处：
 * 将来某个结构的契约变了，红的是**它自己那条**，名字就是结构名。
 *
 * ## 这个文件也是"矩阵文档"的源头
 *
 * `tools/gen-structure-matrix.mjs` 用同一份 `STRUCTURES` + `observeSource` 生成
 * `docs/07-结构对照矩阵.md`。所以文档上的每一格与这里断言的每一格**同源** ——
 * 两边各跑一遍链路的话，文档说 A、门禁验 B，两边都绿。
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DECORATION_SCOPES } from '@markdownbuddy/md-editor';
import { DEGRADED_KINDS } from '@markdownbuddy/md-export';

import { docState } from '../editor/test-doc.ts';
import { observeSource, type Observation } from './observe.ts';
import {
  CORPUS_FAMILIES,
  PLAN_SENTENCE_ANCHOR,
  STRUCTURES,
  UNCOVERED_DECORATION_KINDS,
  UNCOVERED_DEGRADED_KINDS,
  type StructureRow,
} from './structures.ts';

// ---------------------------------------------------------------------------
// 路径
// ---------------------------------------------------------------------------

/** `apps/desktop/src/audit/` → 仓库根。 */
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PLAN_DOC = join(REPO_ROOT, 'docs', '06-商业化品质审计与后续计划.md');
const CORPUS_MANIFEST = join(REPO_ROOT, 'tests', 'roundtrip', 'corpus.json');

/** 扫"生产里有没有人注入 `classifyFence`"时要看的源码根。 */
const PRODUCTION_SOURCE_ROOTS = [
  join(REPO_ROOT, 'packages', 'md-render', 'src'),
  join(REPO_ROOT, 'packages', 'md-editor', 'src'),
  join(REPO_ROOT, 'packages', 'md-export', 'src'),
  join(REPO_ROOT, 'apps', 'desktop', 'src'),
];

// ---------------------------------------------------------------------------
// `docs/06` 那一句 → 条数下限 + 点名名单
// ---------------------------------------------------------------------------

interface PlanSpec {
  readonly minCount: number;
  readonly names: readonly string[];
  readonly sentence: string;
}

/**
 * 从 `docs/06` 原文里解析出 §P1-03 那一句。
 *
 * 两处刻意写成"抠不到就抛"而不是容错：锚点找不到、条数抠不到、名单空的 ——
 * 三种都让这条判据**当场红**。容错的写法（抠不到就交回空数组）会让
 * 覆盖度检查在"名单是空的"这种情况下**恒真**，也就是一条看起来有牙、
 * 其实什么都没守的门禁（工作约定 4）。
 */
function planSpec(): PlanSpec {
  const document = readFileSync(PLAN_DOC, 'utf8');
  const hits = document
    .split('\n')
    .filter((line) => line.includes(PLAN_SENTENCE_ANCHOR));
  assert.equal(
    hits.length,
    1,
    `前置自检：\`${PLAN_DOC}\` 里含「${PLAN_SENTENCE_ANCHOR}」的行应当**恰好**一条，实际 ${hits.length} 条`,
  );
  const sentence = hits[0];
  assert.ok(sentence !== undefined, '前置自检：hits[0] 不该是 undefined');

  const count = /至少\s*(\d+)\s*个结构/.exec(sentence);
  assert.ok(count?.[1] !== undefined, `前置自检：那一句里没抠到"至少 N 个结构"：${sentence}`);
  const minCount = Number.parseInt(count[1], 10);

  const list = /对照矩阵：([^；]+)；/.exec(sentence);
  assert.ok(list?.[1] !== undefined, `前置自检：那一句里没抠到"对照矩阵：…；"的名单：${sentence}`);
  const names = list[1]
    .split('、')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  assert.ok(names.length > 0, '前置自检：点名的名单解析成了空数组');

  return { minCount, names, sentence };
}

// ---------------------------------------------------------------------------
// 语料清单
// ---------------------------------------------------------------------------

interface CorpusCase {
  readonly name: string;
  readonly encoding: string | null;
  readonly legacy: boolean;
  readonly hasBom: boolean;
  readonly eol: string;
  readonly mixed: boolean;
  readonly lossless: boolean;
  readonly autoSaveAllowed: boolean;
}

function corpusCases(): readonly CorpusCase[] {
  const parsed = JSON.parse(readFileSync(CORPUS_MANIFEST, 'utf8')) as {
    readonly cases: readonly CorpusCase[];
  };
  assert.ok(parsed.cases.length > 0, `${CORPUS_MANIFEST} 里一条语料都没有`);
  return parsed.cases;
}

// ---------------------------------------------------------------------------
// 源码扫描：生产里有没有人注入 `classifyFence`
// ---------------------------------------------------------------------------

/**
 * 把**生产源码**（跳过 `*.test.ts`）读进内存：`路径 → 内容`。
 *
 * ⚠️ 只收 `.ts`：`.mjs` / `.py` 里的证据在**别的**门禁里（`tools/` 那一批），
 * 混进来的话这条判据会在"某个工具脚本里提到了这个字段名"时误报。
 *
 * ⚠️ 也**不**扫测试文件：本层只需要一个"正则真的能命中调用点"的前置见证，
 * 而那个见证指名读一个文件就够（见 `INJECTION_WITNESS`）。全量读测试文件
 * 在 CI 上要多等十几秒（本仓的文件系统是沙箱化的，读一个文件约 60ms ——
 * `tools/check-dom-boundaries.mjs` 扫 149 个文件要 8.5 秒，同一量级）。
 */
function readProductionSources(): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) {
        continue;
      }
      found.set(full, readFileSync(full, 'utf8'));
    }
  };
  for (const root of PRODUCTION_SOURCE_ROOTS) {
    walk(root);
  }
  return found;
}

/**
 * "有人把 `classifyFence` 作为**属性**传进去了"这一条正则。
 *
 * ⚠️ 那条负向后顾 `(?<![.\w`])` 不是装饰：散文里提到这个字段时写的是
 * `` `PlanInput.classifyFence` ``，前面那个字符是 `.` 或反引号 ——
 * 把它们排除掉，"文档里提到字段名"与"真的传了它"才分得开。
 * 不排除的话，本文件与 `structures.ts` 里那几句说明**自己**就会把它扫出来。
 */
const INJECTION = /(?<![.\w`])classifyFence\s*:/;

/**
 * "有人把公式扫描器作为**属性**传进去了"这一条正则（同款负向后顾）。
 *
 * 两个名字一起匹配（`mathRanges` 行内 / `mathBlocks` 块级）而不是各写一条：
 * 它们**同属一个注入面**（`apps/desktop/src/editor/plan-injections.ts`），
 * 判据要回答的是"这一个面是不是只有一份真源" —— 分成两条的话，将来加第三个
 * 注入项时没人会记得再补一条。
 *
 * 与 `classifyFence` 那一条的**期望值相反**：这两个字段今天**必须**有人注入，
 * 而且**恰好各一处** —— 注入口只留一份真源（`plan-injections.ts`），
 * 编辑态（`livePreview.ts`）与审计（`observe.ts`）都展开它。
 * 两个调用点各写一份的话，矩阵（以及 `docs/07`）说的编辑态行为与真机不是一回事，
 * 而两边各自的用例都会绿 —— 那是"文档在撒谎"这一类里最难发现的一种。
 *
 * ⚠️ 命中数写成 **2**（两个字段各一处）而不是"至少一处"：后者放行
 * "行内注入了、块级忘了"这种半接线状态，而它的症状正是"块级公式在编辑态
 * 照旧显示源码"——看起来像本批没做，其实做了。
 */
const MATH_INJECTION = /(?<![.\w`])(?:mathRanges|mathBlocks)\s*:/;

/** 公式注入面该住的文件（相对仓库根）。两条判据都指向它。 */
const INJECTION_HOME = join('apps', 'desktop', 'src', 'editor', 'plan-injections.ts');

/**
 * 前置见证：仓里**已知**有 `classifyFence:` 调用点的那一个文件。
 *
 * 它挡的是"正则写坏了"这一种失效：写坏之后生产侧永远扫不到东西，
 * 于是那条判据变成一句恒真的空话（工作约定 4）。
 * 它**不是**白名单 —— 红了的正确反应是"换一个还有调用点的文件当见证"，
 * 而不是把这条前置删掉。
 */
const INJECTION_WITNESS = join(REPO_ROOT, 'packages', 'md-editor', 'src', 'plan.test.ts');

/** 逐行扫，交回 `相对路径:行号` 的清单。`pattern` 由调用方给（两类注入各一条）。 */
function findInjections(
  sources: ReadonlyMap<string, string>,
  pattern: RegExp,
): string[] {
  const hits: string[] = [];
  for (const [file, content] of sources) {
    content.split('\n').forEach((line, index) => {
      if (pattern.test(line)) {
        hits.push(`${file.slice(REPO_ROOT.length)}:${index + 1}`);
      }
    });
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 夹具自检：每个结构都能被观测到（前置没造出来 = 后面的断言全是空转）
// ---------------------------------------------------------------------------

function observed(row: StructureRow): Observation {
  const seen = observeSource(row.source);
  assert.ok(
    seen.readTopTags.length > 0,
    `前置自检：「${row.name}」的夹具渲染不出任何顶层节点 —— 用例会在空转中变绿`,
  );
  return seen;
}

// ---------------------------------------------------------------------------
// 逐结构：五列对账
// ---------------------------------------------------------------------------

for (const row of STRUCTURES) {
  test(`结构「${row.name}」(${row.id})：五列与真源表逐格一致`, () => {
    const seen = observed(row);

    // ── 阅读 ──
    assert.deepEqual(seen.readTopTags, row.read.topTags, '阅读态：顶层标签序列');
    assert.deepEqual(seen.readAllTags, row.read.allTags, '阅读态：整棵树出现过的标签');
    for (const keep of row.read.keeps) {
      assert.ok(
        seen.readText.includes(keep),
        `阅读态正文里找不到 ${JSON.stringify(keep)}；实际正文是 ${JSON.stringify(seen.readText)}`,
      );
    }
    for (const drop of row.read.drops ?? []) {
      assert.ok(
        !seen.readText.includes(drop),
        `阅读态正文里**不该**出现 ${JSON.stringify(drop)}；实际是 ${JSON.stringify(seen.readText)}`,
      );
    }
    if (row.read.imageSrcs !== undefined) {
      assert.deepEqual(seen.readImageSrcs, row.read.imageSrcs, '阅读态：图片 src');
    }

    // ── 编辑 ──
    assert.deepEqual(seen.editKinds, row.edit.kinds, '编辑态：产出的装饰种类');

    // ── 保存 ──
    assert.equal(
      seen.editorVerbatim,
      true,
      '保存态：编辑态装载后文本应与源码**逐字相同**（夹具一律用 LF，见 `observe.ts`）',
    );

    // ── HTML ──
    for (const keep of row.html.keeps) {
      assert.ok(
        seen.htmlDocument.includes(keep),
        `HTML 产物里找不到 ${JSON.stringify(keep)}`,
      );
    }
    assert.deepEqual(seen.htmlDegraded, row.html.degraded, 'HTML：降级台账');

    // ── Typst ──
    for (const keep of row.typst.keeps) {
      assert.ok(seen.typstBody.includes(keep), `Typst 产物里找不到 ${JSON.stringify(keep)}`);
    }
    assert.deepEqual(seen.typstDegraded, row.typst.degraded, 'Typst：降级台账');
  });
}

// ---------------------------------------------------------------------------
// 跨列不变量
// ---------------------------------------------------------------------------

test('跨列：**每个结构要么在产物里看得见，要么有一条降级账**（导出不静默丢失）', () => {
  const failures: string[] = [];
  for (const row of STRUCTURES) {
    const seen = observed(row);
    for (const [column, product, ledger] of [
      ['HTML', seen.htmlDocument, seen.htmlDegraded],
      ['Typst', seen.typstBody, seen.typstDegraded],
    ] as const) {
      // 声明里写下的"必须看得见"就是这一列的内容保全判据。
      const keeps = column === 'HTML' ? row.html.keeps : row.typst.keeps;
      const visible = keeps.length > 0 && keeps.every((keep) => product.includes(keep));
      if (!visible && ledger.length === 0) {
        failures.push(`${row.id} / ${column}：既没在产物里留下可核对的片段，也没有一条降级账`);
      }
    }
  }
  assert.deepEqual(failures, [], '这些结构在某一列上**静默**了');
});

test('跨列：装饰种类的覆盖度两向核对（不许有没人产出的死种类，也不许声明过期）', () => {
  const roster = Object.keys(DECORATION_SCOPES).sort();
  const observedKinds = new Set<string>();
  for (const row of STRUCTURES) {
    for (const kind of observed(row).editKinds) {
      observedKinds.add(kind);
    }
  }
  const declared = Object.keys(UNCOVERED_DECORATION_KINDS).sort();

  // ① 清册要**恰好**等于作用域表的键：漏一个没人产出的种类 = 这里少一项。
  const union = [...new Set([...observedKinds, ...declared])].sort();
  assert.deepEqual(
    union,
    roster,
    '装饰种类清册与 `DECORATION_SCOPES` 的键对不上 —— 漏项 = 有一个种类既没人产出也没人声明',
  );

  // ② 声明不能过期：声明了"没有结构产出它"，就必须真的没被产出。
  // 红了说明接线补上了 —— 那是好事，请把声明删掉、把矩阵那一格改成实测值。
  for (const kind of declared) {
    assert.equal(
      observedKinds.has(kind),
      false,
      `\`${kind}\` 被声明为"没有任何结构产出它"，但真的产出了 —— 声明过期了：${UNCOVERED_DECORATION_KINDS[kind] ?? ''}`,
    );
  }
});

test('跨列：降级种类的覆盖度两向核对', () => {
  const roster = [...DEGRADED_KINDS].sort();
  const observedKinds = new Set<string>();
  for (const row of STRUCTURES) {
    const seen = observed(row);
    for (const kind of [...seen.htmlDegraded, ...seen.typstDegraded]) {
      observedKinds.add(kind);
    }
  }
  const declared = Object.keys(UNCOVERED_DEGRADED_KINDS).sort();

  const union = [...new Set([...observedKinds, ...declared])].sort();
  assert.deepEqual(
    union,
    roster,
    '降级种类清册与 `DEGRADED_KINDS` 对不上 —— 漏项 = 有一个种类既没人产出也没人声明',
  );

  for (const kind of declared) {
    assert.equal(
      observedKinds.has(kind),
      false,
      `\`${kind}\` 被声明为"没有任何结构产出它"，但真的产出了 —— 声明过期了：${UNCOVERED_DEGRADED_KINDS[kind] ?? ''}`,
    );
  }
});

test('跨列：编辑态不产装饰的每一行**都必须给理由与用户文案**', () => {
  const missing: string[] = [];
  for (const row of STRUCTURES) {
    if (row.edit.kinds.length > 0) {
      continue;
    }
    const gap = row.edit.gap ?? '';
    if (gap.trim() === '') {
      missing.push(row.id);
    }
  }
  assert.deepEqual(
    missing,
    [],
    '这些结构在编辑态一条装饰都没有，却没写 `edit.gap` —— 那一格没人解释过（`docs/06` 要的是"每个差异都有理由和用户文案"）',
  );
});

test('跨列：光标压住整篇时，**版式类块级永不跳过**、行内与整块替换类一律跳过', () => {
  // 规格来自 `DECORATION_SCOPES`（`kinds.ts` 的三分表），实现是 `plan.ts` 的
  // `shouldSkip`。这条判据把**表当规格、计划器当实现**对账 ——
  // 两者一旦分叉，症状是"光标点进标题 ⇒ 整行塌回普通段落"（版式跳），
  // 而它不报错，只是手感坏，坏到没人会想到是这里。
  const failures: string[] = [];
  for (const row of STRUCTURES) {
    const seen = observed(row);
    const shouldStay = row.edit.kinds
      .filter((kind) => DECORATION_SCOPES[kind] === 'block-layout')
      .sort();
    const shouldSkip = row.edit.kinds
      .filter((kind) => DECORATION_SCOPES[kind] !== 'block-layout')
      .sort();
    if (
      JSON.stringify(seen.editHeldKinds) !== JSON.stringify(shouldStay) ||
      JSON.stringify(seen.editSkippedKinds) !== JSON.stringify(shouldSkip)
    ) {
      failures.push(
        `${row.id}：留下 ${JSON.stringify(seen.editHeldKinds)}（应 ${JSON.stringify(shouldStay)}）` +
          ` / 跳过 ${JSON.stringify(seen.editSkippedKinds)}（应 ${JSON.stringify(shouldSkip)}）`,
      );
    }
  }
  assert.deepEqual(failures, []);
});

test('跨列：单文件 HTML 产物**零外链**（相对路径也算外链）', () => {
  const failures: string[] = [];
  for (const row of STRUCTURES) {
    const seen = observed(row);
    if (seen.htmlExternalRefValues.length > 0) {
      failures.push(`${row.id}：${JSON.stringify(seen.htmlExternalRefValues)}`);
    }
  }
  assert.deepEqual(
    failures,
    [],
    '单文件导出的产物里不许有外链 —— 写成"只查 http(s)"会漏掉整整一类相对路径',
  );
});

test('跨列：同一份输入跑两次得到**完全相同**的观测（解析器不许有跨调用的隐藏状态）', () => {
  // 盯的是标题锚点那类计数器：它有状态的话，第二次渲染的 `id` 会变成 `标题一-1`，
  // 而症状是"同一份文档两次打开锚点不一样"—— 不报错，只是链接失效。
  for (const row of STRUCTURES) {
    assert.deepEqual(
      observeSource(row.source),
      observeSource(row.source),
      `「${row.name}」两次观测不同 —— 链路里有跨调用的隐藏状态`,
    );
  }
});

test('保存列：编辑态的文本模型是 **LF-only**，非 LF 行尾只能由 `md-fs` 兜住', () => {
  // 这一条是矩阵"保存"那一列的**边界说明**，不是补充：编辑态装载会把 CRLF / CR
  // 折成 LF，所以"编辑态文本 === 文件字节"这个等式**只对 LF 成立**。
  // 逐字节写回是 `crates/md-fs` 的职责（那条链路的判据在 Rust 侧）——
  // 这里只把"哪一半不在编辑态"钉死，免得有人拿编辑态文本去当字节真源。
  const cases: readonly (readonly [string, string, string])[] = [
    ['LF', '一\n二\n', '一\n二\n'],
    ['CRLF', '一\r\n二\r\n', '一\n二\n'],
    ['CR', '一\r二\r', '一\n二\n'],
    ['混合', '一\r\n二\n三\r', '一\n二\n三\n'],
  ];
  for (const [label, source, expected] of cases) {
    const loaded = docState(source).doc.toString();
    assert.equal(loaded.includes('\r'), false, `${label}：编辑态文本里不该还有 CR`);
    assert.equal(loaded, expected, `${label}：折成 LF 之后的内容`);
  }
});

test('跨列：计划器的注入面只有一份真源（`classifyFence` 没人用、两个公式扫描器各恰好一处）', () => {
  // ## 为什么两类断言在**同一条**用例里
  //
  // 它们共用同一次生产源码扫描，而那次扫描在沙箱化的文件系统上要好几秒
  // （见 `readProductionSources` 的注：读一个文件约 60ms）。再扫一遍的代价是
  // 真金白银的 CI 时间，换来的只是"分成两条更好看"。
  //
  // ## ① `classifyFence` 必须**没有**生产者
  //
  // `UNCOVERED_DECORATION_KINDS` 给 `graph-fence` 的理由是"生产还没人注入
  // `classifyFence`"。注释说的和代码做的不是一件事就是撒谎 ——
  // 这条判据把那句话变成会红的检查。
  //
  // 前置见证先跑：正则坏掉时它会红，而不是让下面那句"生产里没有"静默成真。
  assert.ok(
    INJECTION.test(readFileSync(INJECTION_WITNESS, 'utf8')),
    `前置自检：正则扫不到见证文件里的调用点（${INJECTION_WITNESS}）—— 下面那条判据是空转的`,
  );

  const production = readProductionSources();
  assert.ok(production.size > 20, `前置自检：生产源码只扫到 ${production.size} 个文件`);

  assert.deepEqual(
    findInjections(production, INJECTION),
    [],
    '生产里有文件注入了 `classifyFence` —— 请把 `UNCOVERED_DECORATION_KINDS` 里那条声明删掉，并把矩阵里图表围栏那一格改成实测值',
  );

  // ## ② 两个公式扫描器必须**各恰好一处**，且两个调用点都展开它
  //
  // 期望值与 ① 相反：这两个字段今天**必须**有人注入。判据有三段，缺一不可：
  //
  // * **恰好两处**（`mathRanges` 一处 + `mathBlocks` 一处）—— 多一处就是
  //   "两个来源说同一件事"，分叉时两边各自的用例都绿；少一处是"半接线"
  //   （症状是"块级公式在编辑态照旧显示源码"，看起来像本批没做）；
  // * **都在那个文件里** —— 换个地方定义也行，但矩阵那一侧的说明指名写了它；
  // * **两个调用点都在用** —— 只查"有定义"是查不到"定义了却没人用"的，
  //   而那就等于编辑态与审计各走各的（或者两边都没走）。
  const math = findInjections(production, MATH_INJECTION);
  assert.deepEqual(
    math.length,
    2,
    `生产里注入公式扫描器的地方应当**恰好两处**（\`mathRanges\` 与 \`mathBlocks\` 各一，` +
      `注入口只有一份真源），实际 ${math.length} 处：${math.join('、')}`,
  );
  for (const hit of math) {
    assert.ok(
      hit.includes(INJECTION_HOME),
      `注入面该住在 ${INJECTION_HOME} 里，实际是 ${hit}`,
    );
  }
  // 前置见证（工作约定 4）：换成正则之前先确认它**真的**能在这两个字段上命中。
  // 少了这一句，正则只要写成"永远不匹配"，上面那条 `deepEqual(2)` 会红 ——
  // 但红在"数量不对"上，而不是"正则坏了"，排查方向会跑偏。
  assert.ok(
    MATH_INJECTION.test('  mathRanges: x,'),
    '前置自检：正则扫不到 `mathRanges:`',
  );
  assert.ok(
    MATH_INJECTION.test('  mathBlocks: x,'),
    '前置自检：正则扫不到 `mathBlocks:`',
  );

  for (const relative of [
    join('apps', 'desktop', 'src', 'editor', 'livePreview.ts'),
    join('apps', 'desktop', 'src', 'audit', 'observe.ts'),
  ]) {
    const source = readFileSync(join(REPO_ROOT, relative), 'utf8');
    assert.ok(
      source.includes('...PLAN_INJECTIONS'),
      `${relative} 没有展开 \`PLAN_INJECTIONS\` —— 它算出来的装饰计划会与另一侧分叉，而矩阵是 \`docs/07\` 的唯一数据源`,
    );
  }
});

// ---------------------------------------------------------------------------
// 与 `docs/06` 的对账
// ---------------------------------------------------------------------------

test('覆盖度：`docs/06` §P1-03 点名的每个结构都能在矩阵里找到归属', () => {
  const plan = planSpec();
  const claimed = new Set<string>();
  for (const row of STRUCTURES) {
    for (const name of row.docNames) {
      claimed.add(name);
    }
  }
  for (const family of CORPUS_FAMILIES) {
    for (const name of family.docNames) {
      claimed.add(name);
    }
  }

  const missing = plan.names.filter((name) => !claimed.has(name));
  assert.deepEqual(
    missing,
    [],
    `文档点名了却没进矩阵：${missing.join('、')}（点名名单解析自「${plan.sentence.trim()}」）`,
  );

  const total = STRUCTURES.length + CORPUS_FAMILIES.length;
  assert.ok(
    total >= plan.minCount,
    `文档要求至少 ${plan.minCount} 个结构，矩阵只有 ${total} 条`,
  );
});

test('语料族：**两向**核对（不许引用不存在的语料，也不许有语料不属于任何一族）', () => {
  const names = corpusCases().map((item) => item.name);
  const known = new Set(names);

  const claimed = new Set<string>();
  const phantom: string[] = [];
  for (const family of CORPUS_FAMILIES) {
    for (const name of family.cases) {
      if (!known.has(name)) {
        phantom.push(`${family.id} → ${name}`);
      }
      claimed.add(name);
    }
  }
  assert.deepEqual(phantom, [], '这些族引用了语料清单里不存在的文件');

  const unclaimed = names.filter((name) => !claimed.has(name));
  assert.deepEqual(
    unclaimed,
    [],
    '语料清单里这些文件不属于任何一族 —— 语料长大而矩阵没跟上',
  );
});

test('语料族：`docs/06` 点名的那五族都非空，且覆盖到了非 LF / 非 UTF-8 的那几份', () => {
  const cases = corpusCases();
  const byName = new Map(cases.map((item) => [item.name, item]));

  // ① 每一族都必须**真的**认到语料（空族 = 那一格没有任何证据）。
  const empty = CORPUS_FAMILIES.filter((family) => family.cases.length === 0).map((f) => f.id);
  assert.deepEqual(empty, [], '这些族一份语料都没认');

  // ② 清单里的字段要真的支撑得住那几族的声明。
  const eolVariant = cases.filter((item) => item.eol !== 'LF' || item.mixed).map((item) => item.name);
  assert.ok(eolVariant.length > 0, '语料里没有任何非 LF 行尾的用例 —— 行尾那一族是空话');

  const legacy = cases.filter((item) => item.legacy);
  assert.ok(legacy.length > 0, '语料里没有非 UTF-8 的用例');
  for (const item of legacy) {
    assert.equal(
      item.autoSaveAllowed,
      false,
      `${item.name}：传统编码必须关闭自动保存（写错编码会毁掉整份文件）`,
    );
  }

  const bom = cases.filter((item) => item.hasBom).map((item) => item.name);
  assert.ok(bom.length > 0, '语料里没有带 BOM 的用例');

  // ③ 逐字节无损这一列的证据在 `md-fs`（Rust 侧），清单里这两项是它的输入。
  for (const item of cases) {
    assert.equal(item.lossless, true, `${item.name}：清单声明它不能无损往返`);
  }
  assert.ok(byName.size === cases.length, '语料清单里有重名');
});
