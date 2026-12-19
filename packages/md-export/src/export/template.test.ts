/**
 * 模板 preamble 的用例。
 *
 * ## 判据的形状
 *
 * preamble 是**文本**，所以最容易写成"把生成器的输出抄一遍当期望值"。这里刻意
 * 换三条更有牙的路子：
 *
 * * **关键构造必须逐字在**：`TABLE_ROW_GUARD` 那一行是"表格行不跨页"的唯一保证
 *   （实测：不加它，20 行的表会被从中间切开）。这条判据不能写成"包含 `#show`"
 *   这种模糊匹配 —— 断言的必须是那一行本身。
 * * **两档的差异要能互相排除**：精档有的（封面 / 页眉 / 目录 / 编号）好档必须
 *   **没有**，反过来也一样。只查"精档有封面"会让"好档也有封面"悄悄通过。
 * * **版式令牌要真的进产物**：四档的字号 / 行距 / 版心 / 缩进 / 底色各自有可观测
 *   的痕迹（`first-line-indent` / `features: ("tnum",)` / `fill: rgb(…)` /
 *   由版心推出来的 `x: …mm`）。断言这些痕迹，而不是断言"函数被调用过"。
 *
 * 最后还有一组**注入**用例：封面标题是用户输入，里面出现 `]` 或 `#` 会把
 * content block 提前结束掉 —— 那是"编译报错"还是"静默截断"取决于后续内容，
 * 两种都不能接受。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LAYOUTS, LAYOUT_IDS } from './layout.ts';
import {
  CODE_BLOCK_GUARD,
  DEFAULT_TIER,
  LIST_INDENT_GUARD,
  TABLE_ROW_GUARD,
  TEMPLATE_TIERS,
  buildPreamble,
  parSpacingEm,
} from './template.ts';

/** 好档与精档的产物（技术文档版式，无元信息）。 */
const good = (): string => buildPreamble('good', LAYOUTS.technical);
const fine = (): string => buildPreamble('fine', LAYOUTS.technical);

// ────────────────────────────────────────────────────────────────────────────
// 两档共有的最低保证
// ────────────────────────────────────────────────────────────────────────────

test('默认档是「好」', () => {
  // `docs/02` §4.7 把"好"写成"默认推荐"。
  assert.equal(DEFAULT_TIER, 'good');
});

test('「快」档不在 TEMPLATE_TIERS 里 —— 它没有 preamble，探针矩阵不为它建格', () => {
  // `docs/02` §4.7 是三档，但 Typst 只实现了两档。快档走浏览器打印（外壳
  // route.ts），没有模板前导；TEMPLATE_TIERS 若混进 fast，facts.test.ts 的
  // 2 × 4 探针格就会多出一个没有产物的格子。
  assert.deepEqual([...TEMPLATE_TIERS], ['good', 'fine']);
});

test('⚠️ Typst 入口只收 TypstTier —— 放宽回 TemplateTier 会让 fast 静默落到好档', () => {
  // 类型保证是快档那批的核心：fast 在编译期就到不了 Typst。若有人把参数放宽
  // 回 TemplateTier，`tier === 'fine'` 对 fast 取 false，会**静默**产出好档
  // preamble 而不报任何错 —— 运行时用例抓不到这种放宽，只有读源码能钉住。
  const template = readFileSync(new URL('./template.ts', import.meta.url), 'utf8');
  assert.match(
    template,
    /export function buildPreamble\(\s*tier: TypstTier,/,
    'buildPreamble 的参数被放宽了',
  );
  const typst = readFileSync(new URL('./typst.ts', import.meta.url), 'utf8');
  assert.match(typst, /readonly tier\?: TypstTier;/, 'ExportOptions.tier 被放宽了');
});

test('**两档都必须有**表格行封块那一行（这是"表格行不跨页"的唯一保证）', () => {
  // 实测：Typst 默认**不**保证这件事 —— 单元格里含独立盒子时行会被拦腰切开。
  // 所以这条不是"精档的锦上添花"，是好档的最低保证。缺了它，
  // `docs/02` §4.7 那句"分页正确（表格行不跨页）"就是假的。
  for (const tier of TEMPLATE_TIERS) {
    assert.equal(
      buildPreamble(tier, LAYOUTS.technical).includes(TABLE_ROW_GUARD),
      true,
      `${tier} 档少了表格行封块`,
    );
  }
  // 顺带钉住那一行本身没被写歪（show rule 的箭头与参数位置都不能变）。
  assert.equal(TABLE_ROW_GUARD, '#show table.cell: it => block(breakable: false, it)');
});

test('**两档四种版式都必须有**代码块封块（这是"代码块不被截断"的唯一保证）', () => {
  // 实测：`#raw(block: true)` 默认**可跨页** —— 30 行代码推到页边界附近，首行留在
  // 上一页、其余掉到下一页。所以这条与表格行封块同理，是好档的最低保证，不是精档
  // 的锦上添花；且与版式无关（四种版式都要）。缺了它，`docs/02`"代码块不被截断"就是假的。
  for (const id of LAYOUT_IDS) {
    for (const tier of TEMPLATE_TIERS) {
      assert.equal(
        buildPreamble(tier, LAYOUTS[id]).includes(CODE_BLOCK_GUARD),
        true,
        `${tier}/${id} 少了代码块封块`,
      );
    }
  }
  // 钉住常量本身（show rule 的 where 筛选与参数都不能写歪）。
  assert.equal(CODE_BLOCK_GUARD, '#show raw.where(block: true): it => block(breakable: false, it)');
});

test('论文档两档都有列表项不缩进封块（与 CSS 出口 li > p 同口径）', () => {
  // 论文档的 first-line-indent (all: true) 会落到列表项续段上（T11g 把第二段修成
  // 真段落后才显形）。CSS 出口给 li > p 设了 text-indent: 0，Typst 出口用这条对齐。
  for (const tier of TEMPLATE_TIERS) {
    assert.equal(
      buildPreamble(tier, LAYOUTS.paper).includes(LIST_INDENT_GUARD),
      true,
      `${tier} 档论文少了列表项不缩进封块`,
    );
  }
  // 钉住常量本身（show rule 的目标与参数不能写歪）。
  assert.equal(LIST_INDENT_GUARD, '#show list.item: it => { set par(first-line-indent: 0em); it }');
});

test('没有首行缩进的档位不加列表项封块（没有缩进可豁免）', () => {
  for (const id of LAYOUT_IDS) {
    if (LAYOUTS[id].textIndentEm > 0) continue;
    for (const tier of TEMPLATE_TIERS) {
      assert.equal(
        buildPreamble(tier, LAYOUTS[id]).includes(LIST_INDENT_GUARD),
        false,
        `${tier}/${id} 不该有列表项封块`,
      );
    }
  }
});

test('两档都设了纸张、页边距、字体、字号、行距与页码', () => {
  for (const tier of TEMPLATE_TIERS) {
    const src = buildPreamble(tier, LAYOUTS.technical);
    for (const fragment of [
      '#set page(',
      'paper: "a4"',
      'margin: (x: 26mm, top: 28mm, bottom: 26mm)',
      'numbering: "1"',
      '#set text(font: (',
      'size: 11pt',
      'lang: "zh"',
      '#set par(',
      'leading: 0.75em',
    ]) {
      assert.equal(src.includes(fragment), true, `${tier} 档少了 ${fragment}`);
    }
  }
});

test('**不允许**整表包 `#block(breakable: false)`（那会让放不下的内容溢出被裁）', () => {
  // 实测：20 行的表整张包一层会塌成 1 页，编译退出码 0、内容却丢了。
  // 这是最坏的一类错法，所以专门留一条反向断言。
  for (const tier of TEMPLATE_TIERS) {
    assert.equal(buildPreamble(tier, LAYOUTS.technical).includes('#block(breakable: false)['), false);
  }
});

test('产物以空行收尾（拼接正文时不必再补分隔）', () => {
  for (const tier of TEMPLATE_TIERS) {
    const src = buildPreamble(tier, LAYOUTS.technical);
    assert.equal(src.endsWith('\n\n'), true, `${tier} 档的结尾是 ${JSON.stringify(src.slice(-4))}`);
  }
});

test('第一行是注释：说明这份产物是哪一档哪一版式', () => {
  const src = buildPreamble('fine', LAYOUTS.paper);
  assert.equal(src.startsWith('// MarkdownBuddy 导出 · 模板「精」· 版式「论文」'), true, src.slice(0, 60));
});

// ────────────────────────────────────────────────────────────────────────────
// 两档的差异（互相排除）
// ────────────────────────────────────────────────────────────────────────────

test('精档有封面、页眉、目录、标题编号', () => {
  const src = fine();
  for (const fragment of [
    '#page(header: none, footer: none, numbering: none',
    '#set page(header: context {',
    '#set heading(numbering: "1.1")',
    '#counter(page).update(1)',
    '#outline(title: [目录], indent: auto)',
  ]) {
    assert.equal(src.includes(fragment), true, `精档少了 ${fragment}`);
  }
});

test('好档**没有**封面、页眉、目录、标题编号', () => {
  const src = good();
  for (const fragment of [
    '#page(header: none',
    'header: context',
    '#set heading(',
    '#outline(',
    '#counter(page).update',
  ]) {
    assert.equal(src.includes(fragment), false, `好档不该有 ${fragment}`);
  }
});

test('`outline: false` 时精档不插目录（其余照旧）', () => {
  const withOutline = buildPreamble('fine', LAYOUTS.technical);
  const without = buildPreamble('fine', LAYOUTS.technical, { outline: false });
  assert.equal(withOutline.includes('#outline('), true);
  assert.equal(without.includes('#outline('), false);
  // 关掉目录不该顺手把封面也关掉。
  assert.equal(without.includes('#page(header: none'), true);
});

test('页眉文字缺省时取标题；给了 `headerText` 就听它的', () => {
  const byTitle = buildPreamble('fine', LAYOUTS.technical, { title: '季度报告' });
  assert.equal(byTitle.includes('    [季度报告]'), true);
  const byHeader = buildPreamble('fine', LAYOUTS.technical, {
    title: '季度报告',
    headerText: '内部资料',
  });
  assert.equal(byHeader.includes('    [内部资料]'), true);
  assert.equal(byHeader.includes('    [季度报告]'), false, '页眉该用 headerText');
});

test('页眉的"封面不显示"判据是**物理页号 > 1**（放宽成 > 0 封面就会带上页眉）', () => {
  // ⚠️ 页眉里那个 `counter(page)` 取的是**物理页号**（封面就是第 1 页），而自动页脚
  // 那个计数器在封面之后被 `#counter(page).update(1)` 重置过 —— 两个值不是同一个
  // （实测 眉=2 / 脚=1）。所以这条判断只能写成 `> 1`：写成 `> 0` 封面也会显示页眉，
  // 写成 `> 2` 正文第一页就没了。
  //
  // 这条用例是**突变验证抓出来的**（T11c）：把 `> 1` 改成 `> 0` 时全部 185 条断言
  // 依然全绿 —— 因为原来只有"页眉那一行在不在"的断言，没有人盯着**那个数**。
  const out = fine();
  assert.equal(
    out.includes('if counter(page).get().first() > 1 {'),
    true,
    '页眉里那条判断必须逐字是 `> 1` —— 它比较的是物理页号，封面就是第 1 页',
  );
  assert.equal(
    /counter\(page\)\.get\(\)\.first\(\) > 0/.test(out),
    false,
    '放宽成 `> 0` 之后封面也会带上页眉，而这条错误没有任何别的判据会响',
  );
});

test('封面缺标题时用兜底文字，而不是留一个空 content block', () => {
  const src = buildPreamble('fine', LAYOUTS.technical);
  assert.equal(src.includes('[未命名文档]'), true);
  assert.equal(src.includes('[]'), false, '不该出现空的 content block');
});

test('没给日期就**不写**日期那一行（不替用户编一个）', () => {
  const withDate = buildPreamble('fine', LAYOUTS.technical, { date: '2026-09-20' });
  // ⚠️ 日期里的连字符会被转义成 `\-` —— `escape.ts` 对 `-` 是"一律转义"（它只在
  // 行首危险，但位置判定要跨节点维持状态，而多转义的代价实测为零）。
  // 所以这里断言的必须是转义后的形式，不是原样。
  assert.equal(withDate.includes('[2026\\-09\\-20]'), true);
  assert.equal(fine().includes('2026'), false, '没给日期时产物里不该有任何年份');
});

test('元信息给了空串等同于没给（`.trim()` 之后判空）', () => {
  const src = buildPreamble('fine', LAYOUTS.technical, { subtitle: '   ', author: '' });
  assert.equal(src.includes('luma(45%)'), false, '空副标题不该生成那一行');
  assert.equal(src.split('\n').filter((l) => l.includes('#align(center)')).length, 1);
});

// ────────────────────────────────────────────────────────────────────────────
// 版式令牌真的进产物
// ────────────────────────────────────────────────────────────────────────────

test('四档的字号 / 行距 / 版心各自进产物，且由版心推出左右页边距', () => {
  const expected: Record<string, { x: string; leading: string }> = {
    technical: { x: '26mm', leading: '0.75em' },
    report: { x: '20mm', leading: '0.7em' },
    paper: { x: '36mm', leading: '0.8em' },
    letter: { x: '40mm', leading: '0.7em' },
  };
  for (const id of LAYOUT_IDS) {
    const src = buildPreamble('good', LAYOUTS[id]);
    assert.equal(src.includes(`x: ${expected[id]!.x},`), true, `${id} 的页边距不对`);
    assert.equal(src.includes(`leading: ${expected[id]!.leading}`), true, `${id} 的行距不对`);
    assert.equal(src.includes(`size: ${LAYOUTS[id].fontSizePt}pt`), true, `${id} 的字号不对`);
  }
});

test('字体角色决定字体栈的第一位（随包字体优先）', () => {
  // 栈里第一位必须是随包字体 —— 后面的系统字体只是"兜底"，兜底生效意味着
  // 我们随包的字体没被用上，而这件事**没有**任何报错（见 template.ts 的 FONT_STACKS）。
  assert.equal(good().includes('font: ("Noto Sans SC"'), true);
  assert.equal(buildPreamble('good', LAYOUTS.paper).includes('font: ("Noto Serif SC"'), true);
});

test('论文的段首缩进写全了 `all: true`（否则段首那一段不缩进）', () => {
  const src = buildPreamble('good', LAYOUTS.paper);
  assert.equal(src.includes('first-line-indent: (amount: 2em, all: true)'), true);
  // 段距为零 ⇒ 段间与行间**同距**（spacing = leading），而不是 `spacing: 0em` ——
  // 后者让相邻两段叠成一行，见下一条。
  assert.equal(src.includes('leading: 0.8em, spacing: 0.8em'), true, '论文靠缩进分段，段间与行间同距');
});

test('⚠️ 任何一档都**不许**发射 `spacing: 0em`（相邻两段会叠在一起）', () => {
  // 实测 Typst 0.15.1：`par.spacing` 在段落边界上**取代** leading。
  // `spacing: 0em` 时下一段首行压在上一段末行上 —— 编译、分页、导出全绿，只有
  // 打开 PDF 才看得见。论文档曾经就是这样出货的。
  for (const tier of TEMPLATE_TIERS) {
    for (const id of LAYOUT_IDS) {
      assert.equal(buildPreamble(tier, LAYOUTS[id]).includes('spacing: 0em'), false, `${tier}/${id}`);
    }
  }
});

test('段距 → `par.spacing` 的换算是 `leading + 段距`（四档逐档钉住）', () => {
  const expected: Record<string, number> = { technical: 1.65, report: 1.5, paper: 0.8, letter: 1.3 };
  for (const id of LAYOUT_IDS) {
    const tokens = LAYOUTS[id];
    assert.equal(Number(parSpacingEm(tokens).toFixed(4)), expected[id], id);
    // 产物里写的是两位小数去尾零（`1.3em` 不是 `1.2999999999999998em`）。
    assert.equal(
      buildPreamble('good', tokens).includes(`spacing: ${String(expected[id])}em`),
      true,
      `${id} 的产物里没有 spacing: ${String(expected[id])}em`,
    );
    // 不变量：段间**不会比行间近**（等于是"靠缩进分段"，大于是"靠空行分段"）。
    assert.equal(parSpacingEm(tokens) >= tokens.leadingEm, true, `${id} 的段间比行间还近`);
  }
});

test('不缩进的档位**不出现** `first-line-indent`', () => {
  for (const id of ['technical', 'report', 'letter'] as const) {
    assert.equal(buildPreamble('good', LAYOUTS[id]).includes('first-line-indent'), false, id);
  }
});

test('研报的等宽数字写成 `features: ("tnum",)`，且只有它写', () => {
  assert.equal(buildPreamble('good', LAYOUTS.report).includes('features: ("tnum",)'), true);
  for (const id of ['technical', 'paper', 'letter'] as const) {
    assert.equal(buildPreamble('good', LAYOUTS[id]).includes('features:'), false, id);
  }
});

test('信纸的暖底色进产物，且只有它进', () => {
  assert.equal(buildPreamble('good', LAYOUTS.letter).includes('#set page(fill: rgb("#f7f3ea"))'), true);
  for (const id of ['technical', 'report', 'paper'] as const) {
    assert.equal(buildPreamble('good', LAYOUTS[id]).includes('#set page(fill:'), false, id);
  }
});

test('信纸**不**两端对齐（`justify: false` 要真的写出来）', () => {
  assert.equal(buildPreamble('good', LAYOUTS.letter).includes('justify: false'), true);
  assert.equal(good().includes('justify: true'), true);
});

test('8 个组合（2 档 × 4 版式）两两不同', () => {
  // 防的是"版式没被模板吃进去"：如果 buildPreamble 忽略了 tokens，
  // 四个版式会产出同一段文本，而上面那些逐条断言会因为只查了技术文档而全绿。
  const seen = new Map<string, string>();
  for (const tier of TEMPLATE_TIERS) {
    for (const id of LAYOUT_IDS) {
      const key = buildPreamble(tier, LAYOUTS[id]);
      const other = seen.get(key);
      assert.equal(other, undefined, `${tier}/${id} 与 ${other} 产出了同一段 preamble`);
      seen.set(key, `${tier}/${id}`);
    }
  }
  assert.equal(seen.size, TEMPLATE_TIERS.length * LAYOUT_IDS.length);
});

// ────────────────────────────────────────────────────────────────────────────
// 注入：封面标题是用户输入
// ────────────────────────────────────────────────────────────────────────────

test('标题里的 `]` `[` `#` 被转义，不会提前结束 content block', () => {
  const src = buildPreamble('fine', LAYOUTS.technical, { title: '报告] #set text(size: 99pt) [' });
  // 转义后的形式必须在。⚠️ `(` `)` 实测裸用无害（见 `escape.ts` 那张表），
  // 所以它们**不**带反斜杠 —— 断言写成 `\\(` 会红。
  assert.equal(src.includes('报告\\] \\#set text(size: 99pt) \\['), true, src);
  // 裸的形式必须不在 —— 否则 `]` 会把封面那一块提前结束，后面的 `#set` 就成了正文的一部分。
  assert.equal(src.includes('报告]'), false);
  assert.equal(src.includes('99pt) ['), false);
});

test('页眉文字同样被转义（它也在 content block 里）', () => {
  const src = buildPreamble('fine', LAYOUTS.technical, { headerText: 'A]B' });
  assert.equal(src.includes('[A\\]B]'), true);
  assert.equal(src.includes('[A]B]'), false);
});

test('副标题、作者、日期三处也都走转义', () => {
  const src = buildPreamble('fine', LAYOUTS.technical, {
    subtitle: 'S]1',
    author: 'A]2',
    date: 'D]3',
  });
  for (const escaped of ['[S\\]1]', '[A\\]2]', '[D\\]3]']) {
    assert.equal(src.includes(escaped), true, `少了 ${escaped}`);
  }
  // ⚠️ 负向后顾是必须的：转义后的 `\]1]` 里也有 `]1]` 这一段子串，
  // 不加 `(?<!\\)` 会把"已经转义好了"误判成"有裸的 `]`"。
  assert.equal(/(?<!\\)\]\d\]/.test(src), false, '有未转义的 `]` 混进了 content block');
});

test('字体名里的双引号被转义（否则字符串会提前闭合）', () => {
  // 字体名来自代码里的常量，但这条判据是给"将来把字体名做成可配置"留的：
  // 一旦它来自用户，未转义的 `"` 会把 `#set text(font: (…))` 切坏。
  const src = buildPreamble('good', LAYOUTS.technical);
  // 栈里每一项都是成对的引号，数一遍就知道有没有落单。
  const stack = /#set text\(font: \((.*?)\), size/.exec(src)?.[1] ?? '';
  assert.equal(stack.split('"').length % 2, 1, `字体栈的引号不成对：${stack}`);
});

test('中英混排正文分开西文和汉字字形，保留所选字族和语言', () => {
  for (const [layout, name] of [[LAYOUTS.technical, 'Noto Sans SC'], [LAYOUTS.paper, 'Noto Serif SC']] as const) {
    for (const tier of ['good', 'fine'] as const) {
      const zh = buildPreamble(tier, layout, {language: 'zh'});
      assert.ok(zh.includes('#show par: set text(font: ("Libertinus Serif", "' + name + '"'));
      assert.ok(zh.includes('lang: "zh"'));
      const en = buildPreamble(tier, layout, {language: 'en'});
      assert.ok(en.includes('#set text(font: ("Libertinus Serif", "' + name + '"'));
      assert.ok(en.includes('lang: "en"'));
      assert.ok(!en.includes('#show par:'));
    }
  }
});
