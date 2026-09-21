/**
 * 四种版式令牌的用例。
 *
 * ## 判据的形状
 *
 * 一张纯数据表最容易被写成"把表抄一遍当期望值" —— 那种断言只证明"没人改过它"，
 * 不证明"它是对的"。这里换三条更有牙的路子：
 *
 * * **拿 `docs/02` §5.3 的定性描述当独立口径**："论文是衬线""论文段首缩进 2 字符"
 *   "信纸是暖底色""研报略宽" —— 这些是文档里的承诺，代码必须兑现，而判据不必
 *   知道具体数值（改数值不红，改**性质**才红）。
 * * **跑全表的量纲不变量**：版心不能宽到没有页边距、字号不能离谱、段落之间不能
 *   既没有段距也没有缩进。
 * * **反向断言**：四档的"排版意图"必须两两不同 —— 防的是复制粘贴改了 `label`
 *   却忘了改数值（那种错一眼看不出，因为界面上名字是对的）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  A4_WIDTH_MM,
  DEFAULT_LAYOUT,
  LAYOUTS,
  LAYOUT_IDS,
  MARGIN_BOTTOM_MM,
  MARGIN_TOP_MM,
  type LayoutId,
  type LayoutTokens,
} from './layout.ts';

/** 打印机能安全印到的最小页边距（mm）。比这更窄就会被切到正文。 */
const MIN_PRINTABLE_MARGIN_MM = 15;

/** 由版心宽度推出来的左右页边距（mm）。 */
function marginX(tokens: LayoutTokens): number {
  return (A4_WIDTH_MM - tokens.measureMm) / 2;
}

/** 把 `#rrggbb` 拆成三个分量。 */
function rgbOf(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(hex);
  assert.notEqual(m, null, `${hex} 不是 #rrggbb 形式`);
  return {
    r: Number.parseInt(m![1]!, 16),
    g: Number.parseInt(m![2]!, 16),
    b: Number.parseInt(m![3]!, 16),
  };
}

/** 只取"排版意图"那几个字段 —— 用来比较两档是不是真的不同（`label` 不算）。 */
function intentOf(tokens: LayoutTokens): string {
  return JSON.stringify([
    tokens.fontRole,
    tokens.fontSizePt,
    tokens.leadingEm,
    tokens.measureMm,
    tokens.paragraphSpacingEm,
    tokens.textIndentEm,
    tokens.justify,
    tokens.tabularFigures,
    tokens.background ?? null,
  ]);
}

// ────────────────────────────────────────────────────────────────────────────
// 名单与默认值
// ────────────────────────────────────────────────────────────────────────────

test('`LAYOUT_IDS` 与 `LAYOUTS` 的键**双向**对齐', () => {
  // 只查一个方向不够：漏一个 ⇒ 那一档永远不会被遍历到（而它不报错）；
  // 多一个 ⇒ 遍历时会读到 `undefined`，然后在很远的地方炸。
  assert.deepEqual([...LAYOUT_IDS].sort(), Object.keys(LAYOUTS).sort());
});

test('默认档是技术文档', () => {
  // `docs/02` §5.3 表格里写的是"技术文档（默认）"。
  assert.equal(DEFAULT_LAYOUT, 'technical');
  assert.equal(LAYOUTS[DEFAULT_LAYOUT].label, '技术文档');
});

test('四档的 `label` 两两不同、且都非空', () => {
  const labels = LAYOUT_IDS.map((id) => LAYOUTS[id].label);
  assert.deepEqual(new Set(labels).size, labels.length, `label 有重复：${labels.join(' / ')}`);
  for (const label of labels) {
    assert.notEqual(label.trim(), '', '有档位的 label 是空的');
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 量纲不变量（跑全部四档）
// ────────────────────────────────────────────────────────────────────────────

test('每一档的版心都留得下可打印的页边距', () => {
  for (const id of LAYOUT_IDS) {
    const margin = marginX(LAYOUTS[id]);
    assert.equal(
      margin >= MIN_PRINTABLE_MARGIN_MM,
      true,
      `${id} 的左右页边距只有 ${margin.toFixed(1)}mm（版心 ${LAYOUTS[id].measureMm}mm）`,
    );
    assert.equal(
      LAYOUTS[id].measureMm <= A4_WIDTH_MM - 2 * MIN_PRINTABLE_MARGIN_MM,
      true,
      `${id} 的版心 ${LAYOUTS[id].measureMm}mm 超出了 A4 的可排范围`,
    );
  }
});

test('字号与行距都落在可读区间里', () => {
  for (const id of LAYOUT_IDS) {
    const t = LAYOUTS[id];
    assert.equal(t.fontSizePt >= 9 && t.fontSizePt <= 14, true, `${id} 的字号 ${t.fontSizePt}pt`);
    // Typst 的默认 leading 是 0.65em。低于 0.4 会挤成一团，高于 1.4 就成了双倍行距。
    assert.equal(t.leadingEm >= 0.4 && t.leadingEm <= 1.4, true, `${id} 的 leading ${t.leadingEm}em`);
  }
});

test('**段落之间必须有视觉分隔**：段距与段首缩进不能同时为 0', () => {
  // 这是本文件里唯一一条"错了会很难看但没有任何报错"的不变量：
  // 两样都是 0 时，整篇正文会糊成一大块，而编译、分页、导出全都正常。
  for (const id of LAYOUT_IDS) {
    const t = LAYOUTS[id];
    assert.equal(
      t.paragraphSpacingEm > 0 || t.textIndentEm > 0,
      true,
      `${id} 既没有段距也没有段首缩进 —— 段落之间没有分界`,
    );
  }
});

test('段距与缩进都不会是负数', () => {
  for (const id of LAYOUT_IDS) {
    assert.equal(LAYOUTS[id].paragraphSpacingEm >= 0, true, id);
    assert.equal(LAYOUTS[id].textIndentEm >= 0, true, id);
  }
});

test('上下页边距是正数、且上边距不小于下边距', () => {
  // 上边距要留出页眉，所以不会比下边距小。这条钉住的是"别把页眉塞到纸外面去"。
  assert.equal(MARGIN_TOP_MM > 0 && MARGIN_BOTTOM_MM > 0, true);
  assert.equal(MARGIN_TOP_MM >= MARGIN_BOTTOM_MM, true, `上 ${MARGIN_TOP_MM} / 下 ${MARGIN_BOTTOM_MM}`);
});

// ────────────────────────────────────────────────────────────────────────────
// 四档必须真的不同
// ────────────────────────────────────────────────────────────────────────────

test('四档的**排版意图**两两不同（改了 label 没改数值 ⇒ 红）', () => {
  const seen = new Map<string, LayoutId>();
  for (const id of LAYOUT_IDS) {
    const key = intentOf(LAYOUTS[id]);
    const other = seen.get(key);
    assert.equal(other, undefined, `${id} 与 ${other} 的排版意图完全一样（只改了 label？）`);
    seen.set(key, id);
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 拿 `docs/02` §5.3 的定性描述对账
// ────────────────────────────────────────────────────────────────────────────

test('§5.3：论文是**衬线**、段首缩进 2 字符、且段间不加空', () => {
  const paper = LAYOUTS.paper;
  assert.equal(paper.fontRole, 'serif', '论文要用衬线体');
  assert.equal(paper.textIndentEm, 2, '论文的段首缩进是 2 字符');
  assert.equal(
    paper.paragraphSpacingEm,
    0,
    '论文靠缩进分段，段间加空就变成了另一种版式',
  );
});

test('§5.3：信纸是**暖底色** + 衬线 + 窄版心', () => {
  const letter = LAYOUTS.letter;
  assert.equal(letter.fontRole, 'serif');
  assert.notEqual(letter.background, undefined, '信纸必须有底色');

  // "暖"是一个可判的性质：红的成分要高于蓝的。灰底（r≈g≈b）过不了这条。
  const { r, b } = rgbOf(letter.background!);
  assert.equal(r > b, true, `信纸底色 ${letter.background} 不是暖色（r=${r} b=${b}）`);

  // "窄"是相对量：它得是四档里最窄的。
  const narrowest = Math.min(...LAYOUT_IDS.map((id) => LAYOUTS[id].measureMm));
  assert.equal(letter.measureMm, narrowest, '信纸该是四档里版心最窄的');
});

test('§5.3：研报**略宽** —— 它是四档里版心最宽的', () => {
  const widest = Math.max(...LAYOUT_IDS.map((id) => LAYOUTS[id].measureMm));
  assert.equal(LAYOUTS.report.measureMm, widest, '研报该是四档里版心最宽的');
});

test('§5.3：研报的**数字强调**落在"等宽数字"上，且只有它开', () => {
  assert.equal(LAYOUTS.report.tabularFigures, true);
  for (const id of LAYOUT_IDS) {
    if (id !== 'report') {
      assert.equal(LAYOUTS[id].tabularFigures, false, `${id} 不该开等宽数字`);
    }
  }
});

test('§5.3：只有信纸带底色（底色是唯一会让打印机多耗墨的令牌）', () => {
  for (const id of LAYOUT_IDS) {
    if (id !== 'letter') {
      assert.equal(LAYOUTS[id].background, undefined, `${id} 不该有底色`);
    }
  }
});

test('§5.3：技术文档是**无衬线** + 不加段首缩进', () => {
  const technical = LAYOUTS.technical;
  assert.equal(technical.fontRole, 'sans');
  assert.equal(technical.textIndentEm, 0, '技术文档不加段首缩进');
});

test('两种字体角色都有档位在用（否则 `fontRole` 这个字段是死的）', () => {
  // 这条防的是"某一档的字体角色被改错，但没有任何判据看得出来"：
  // 只要四档全变 sans，衬线那一支就再也不会被生成，而测试照样绿。
  const roles = new Set(LAYOUT_IDS.map((id) => LAYOUTS[id].fontRole));
  assert.deepEqual([...roles].sort(), ['sans', 'serif']);
});
