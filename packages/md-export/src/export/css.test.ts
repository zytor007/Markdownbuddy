/**
 * CSS 出口的判据（T11f）。
 *
 * 这一层是**纯字符串**，所以判据全部能在裸 Node 里跑 —— 不需要 DOM、
 * 不需要浏览器。钉的六件事：
 *
 * 1. **四档齐、顺序同**：`CSS_LAYOUT_IDS` 与 `LAYOUT_IDS` 一一对应。
 *    少一档的症状是"面板里能选，导出时 `CSS_LAYOUTS[id]` 是 `undefined`"——
 *    然后 `layoutCssVars` 在 `.fontRole` 上抛，用户看到"导出失败"。
 * 2. **产物的形状**：`:root {` 开头、每条声明以 `;` 结尾、键全带 `--mb-`、
 *    `@page` 的左右边距都在。形状坏了的症状不是报错，是**浏览器整条规则丢掉**。
 * 3. **变量真的被用上**：`layoutCssVars` 定义的每个 `--mb-*` 键，必须在
 *    `EXPORT_BASE_CSS` 里至少出现一次。定义了没人用 = "改了版式，产物没变"，
 *    而它不报错。
 * 4. **四档的值**逐档钉住（含 `docs/02` §11.2 已固化的那几个）。
 * 5. **定性意图与 Typst 出口一致**（六条交叉断言）—— 这是本批的核心：
 *    两组数不必相等，但"哪档衬线 / 哪档缩进 / 哪档带底色 / 栏宽谁比谁宽 /
 *    哪档数字强调 / 哪档段距为零"必须一样。§5.3 原话："两边各有一组断言
 *    钉住定性意图，而不是互相抄数字。"
 * 6. **打印版心与 Typst 共用 `measureMm`**：26 / 20 / 36 / 40mm。
 *    这一处**必须**相等（同一版式在 PDF 与 HTML 打印里版心一样宽），
 *    与第 5 条不矛盾 —— 见 `css.ts` 文件头那张表。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CSS_LAYOUTS,
  CSS_LAYOUT_IDS,
  EXPORT_BASE_CSS,
  EXPORT_FONT_STACKS,
  exportCssFor,
  fontStackCss,
  layoutCssVars,
  pageMarginMm,
} from './css.ts';
import { LAYOUTS, LAYOUT_IDS, MARGIN_BOTTOM_MM, MARGIN_TOP_MM, type LayoutId } from './layout.ts';

/**
 * 从一段 CSS 文本里抽出**定义**的 `--mb-*` 键名（`--mb-x:` 这一侧）。
 *
 * ⚠️ 与 `referencedIn` **必须分开**：一个匹配"定义"，一个匹配 `var(...)`。
 * 合成一个正则的话，"定义了但没人用"与"用了但没人定义"这两条判据会互相掩盖
 * —— 而这两种错法正好相反（一个是版式改了产物没变，一个是整条规则失效）。
 */
function definedIn(css: string): string[] {
  return [...css.matchAll(/(--mb-[a-z-]+)\s*:/g)].map((match) => match[1] as string);
}

/** 从一段 CSS 文本里抽出**引用**的 `--mb-*` 键名（`var(--mb-x)` 这一侧）。 */
function referencedIn(css: string): string[] {
  return [...css.matchAll(/var\((--mb-[a-z-]+)/g)].map((match) => match[1] as string);
}

/** 某个键在产物里的值。找不到交 `null`（与"值是空串"分开）。 */
function valueOf(css: string, key: string): string | null {
  const match = new RegExp(`${key}\\s*:\\s*([^;]+);`).exec(css);
  return match === null ? null : (match[1] as string).trim();
}

/** 把某档令牌里满足条件的键收成一个集合，用来做跨出口的定性比较。 */
function keysWhere<T>(table: Readonly<Record<LayoutId, T>>, keep: (tokens: T) => boolean): string[] {
  return LAYOUT_IDS.filter((id) => keep(table[id])).sort();
}

test('四档齐：`CSS_LAYOUT_IDS` 与 `LAYOUT_IDS` 一一对应，顺序也相同', () => {
  assert.deepEqual([...CSS_LAYOUT_IDS], [...LAYOUT_IDS]);
  assert.deepEqual(Object.keys(CSS_LAYOUTS).sort(), [...LAYOUT_IDS].sort());
});

test('⚠️ 产物的形状：`:root` 开头、每条以 `;` 结尾、键全带 `--mb-`、`@page` 两边都在', () => {
  for (const layout of LAYOUT_IDS) {
    const css = layoutCssVars(layout);
    assert.ok(css.startsWith(':root {'), `${layout} 的第一段不是 :root`);
    assert.ok(css.includes('@page {'), `${layout} 少了 @page`);
    assert.ok(css.includes('margin-left:'), `${layout} 的 @page 少了左边距`);
    assert.ok(css.includes('margin-right:'), `${layout} 的 @page 少了右边距`);
    // 上下两条也要在**同一条** `@page` 里：拆成两条的话，谁覆盖谁取决于
    // 声明顺序，而两份 CSS 拼起来时那个顺序没人保证。
    assert.ok(css.includes('margin-top:'), `${layout} 的 @page 少了上边距`);
    assert.ok(css.includes('margin-bottom:'), `${layout} 的 @page 少了下边距`);

    // 形状坏掉（少一个分号、键名不带前缀）时浏览器**整条规则丢掉**，不报错。
    for (const line of css.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed === '}' || trimmed.startsWith('@page')) {
        continue;
      }
      assert.ok(
        trimmed.startsWith('--mb-') || trimmed === ':root {',
        `${layout} 里这一行不像一条自定义属性声明：${trimmed}`,
      );
      assert.ok(trimmed.endsWith(';') || trimmed === ':root {', `${layout} 这一行没分号：${trimmed}`);
    }
  }
});

test('⚠️ 变量真的被用上：定义的每个 `--mb-*` 键，基础样式里都至少引用一次', () => {
  // 定义了没人用 = "改了版式、产物没变"，而它不报错 —— 这是本批最容易犯的错。
  const referenced = new Set(referencedIn(EXPORT_BASE_CSS));

  for (const layout of LAYOUT_IDS) {
    for (const key of definedIn(layoutCssVars(layout))) {
      // `--mb-font-sans` / `--mb-font-serif` 是基础样式自己定义的字体栈，
      // 由 `--mb-font-body` 间接引用 —— 它们不在变量块里，跳过。
      if (definedIn(EXPORT_BASE_CSS).includes(key)) {
        continue;
      }
      assert.ok(
        referenced.has(key),
        `${layout} 定义了 ${key}，但 EXPORT_BASE_CSS 里没有一处引用它 —— 版式改了产物不会变`,
      );
    }
  }

  // 反向：基础样式里引用的变量，必须在**某处**被定义（否则走兜底或整个失效）。
  const defined = new Set([
    ...definedIn(EXPORT_BASE_CSS),
    ...LAYOUT_IDS.flatMap((layout) => definedIn(layoutCssVars(layout))),
  ]);
  for (const key of referenced) {
    assert.ok(defined.has(key), `EXPORT_BASE_CSS 引用了 ${key}，但没有任何一档定义它`);
  }
});

test('四档的值：`docs/02` §11.2 已固化的那几个逐字钉住', () => {
  const technical = layoutCssVars('technical');
  assert.equal(valueOf(technical, '--mb-fs-base'), '1rem');
  assert.equal(valueOf(technical, '--mb-lh-body'), '1.75', '§5.2 的核心令牌');
  assert.equal(valueOf(technical, '--mb-measure'), '46rem', '§11.2 节选');
  assert.equal(valueOf(technical, '--mb-sp-paragraph'), '0.9em');
  assert.equal(valueOf(technical, '--mb-text-indent'), '0em');

  const paper = layoutCssVars('paper');
  assert.equal(valueOf(paper, '--mb-lh-body'), '1.8', '§5.3：论文行高 1.8');
  assert.equal(valueOf(paper, '--mb-measure'), '38rem', '§11.2 节选');
  assert.equal(valueOf(paper, '--mb-sp-paragraph'), '0em', '段首缩进代替段距');
  assert.equal(valueOf(paper, '--mb-text-indent'), '2em');

  // 数字写法：不许出现 `46.0` / `0.9000000000000001` 这类浮点尾巴。
  for (const layout of LAYOUT_IDS) {
    const css = layoutCssVars(layout);
    assert.ok(!/\d\.0+[a-z]/.test(css), `${layout} 里有带浮点尾巴的数：${css.match(/\d\.0+[a-z]/)?.[0]}`);
  }
});

test('字体角色与数字等宽：按档取，不是全档一样', () => {
  assert.equal(valueOf(layoutCssVars('technical'), '--mb-font-body'), 'var(--mb-font-sans)');
  assert.equal(valueOf(layoutCssVars('paper'), '--mb-font-body'), 'var(--mb-font-serif)');
  assert.equal(valueOf(layoutCssVars('letter'), '--mb-font-body'), 'var(--mb-font-serif)');

  assert.equal(valueOf(layoutCssVars('report'), '--mb-numeric'), 'tabular-nums');
  assert.equal(valueOf(layoutCssVars('technical'), '--mb-numeric'), 'normal');
});

test('⚠️ 底色只在有它的那一档定义（定义成 #fff 会让两档产物差不出一个字）', () => {
  const withBackground = LAYOUT_IDS.filter((id) => valueOf(layoutCssVars(id), '--mb-bg') !== null);
  assert.deepEqual(withBackground, ['letter']);
  assert.equal(valueOf(layoutCssVars('letter'), '--mb-bg'), '#f7f3ea');

  // 其余三档**不定义**这个键，靠 `var(--mb-bg, #fff)` 的兜底。
  assert.ok(EXPORT_BASE_CSS.includes('var(--mb-bg, #fff)'), '兜底值没了，其余三档会没有底色');
});

test('⚠️ 底色挂在 `html` 上（挂在 `body` 上的话，短文档下半截是白的）', () => {
  // `body` 只有内容那么高；铺满画布的是 `html` 的背景。
  const htmlRule = /(?:^|\n)html \{([^}]*)\}/.exec(EXPORT_BASE_CSS)?.[1] ?? '';
  const bodyRule = /(?:^|\n)body \{([^}]*)\}/.exec(EXPORT_BASE_CSS)?.[1] ?? '';
  assert.ok(htmlRule.includes('background: var(--mb-bg, #fff)'), `html 的背景没跟版式走：${htmlRule}`);
  // body 不许再写一层**不透明**背景 —— 写了就把 html 那层盖住，症状与挂错地方一样。
  assert.ok(!bodyRule.includes('background'), `body 自己又写了背景：${bodyRule}`);
});

test('⚠️ 红线 5：两个字体栈都是**西文在前、中文在后**，通用族收尾', () => {
  for (const role of ['sans', 'serif'] as const) {
    const stack = EXPORT_FONT_STACKS[role];
    assert.ok(stack.latin.length > 0, `${role} 没有西文字体`);
    assert.ok(stack.cjk.length > 0, `${role} 没有中文字体 —— 中文落到哪套字体全凭系统`);

    const css = fontStackCss(role);
    const firstCjk = css.indexOf(stack.cjk[0] as string);
    for (const face of stack.latin) {
      const at = css.indexOf(face);
      assert.ok(at >= 0 && at < firstCjk, `${role} 里西文 ${face} 排在了中文之后`);
    }
    assert.ok(css.endsWith(`, ${stack.generic}`), `${role} 不以通用族 ${stack.generic} 收尾`);

    // 两张表里的字体名**不许互相串**：中文字体混进西文那一列，判据就形同虚设。
    for (const face of stack.latin) {
      assert.ok(!/SC"|Song|Sim|YaHei|PingFang|Hiragino/.test(face), `${role} 的西文列里混进了中文字体 ${face}`);
    }
  }

  // 真产物里写的就是这两条栈（而不是另一份手写的）。
  assert.ok(EXPORT_BASE_CSS.includes(`--mb-font-sans: ${fontStackCss('sans')};`));
  assert.ok(EXPORT_BASE_CSS.includes(`--mb-font-serif: ${fontStackCss('serif')};`));
});

test('列表项里的段落不缩进（松散列表与紧凑列表长得一样，与 Typst 出口一致）', () => {
  assert.ok(EXPORT_BASE_CSS.includes('.mb-export li > p { text-indent: 0; }'));
  // 顺序：覆盖那条必须在 `.mb-export p` **之后**（同优先级比先后）。
  assert.ok(
    EXPORT_BASE_CSS.indexOf('.mb-export li > p') > EXPORT_BASE_CSS.indexOf('.mb-export p {'),
    '列表项那条写在了 `.mb-export p` 前面 —— 会被它盖回去',
  );
});

test('⚠️ 打印版心与 Typst 出口**共用同一个数**：26 / 20 / 36 / 40mm', () => {
  // 这一处必须相等（同一版式在 PDF 与 HTML 打印里版心一样宽），
  // 与下面那组"定性意图"判据不矛盾 —— 见 `css.ts` 文件头那张表。
  assert.equal(pageMarginMm('technical'), 26);
  assert.equal(pageMarginMm('report'), 20);
  assert.equal(pageMarginMm('paper'), 36);
  assert.equal(pageMarginMm('letter'), 40);

  // 与 `docs/02` §5.3 那句"左右页边距由版心推出来（26 / 20 / 36 / 40mm）"对账。
  for (const layout of LAYOUT_IDS) {
    assert.equal(
      pageMarginMm(layout),
      (210 - LAYOUTS[layout].measureMm) / 2,
      `${layout} 的边距不是由 measureMm 推出来的`,
    );
    assert.ok(layoutCssVars(layout).includes(`margin-left: ${String(pageMarginMm(layout))}mm;`));
  }

  // 上下边距也是与 Typst 共用的那两个数（四档相同）—— 它们不在 `LayoutTokens`
  // 里，而在 `layout.ts` 的模块级常量上。
  for (const layout of LAYOUT_IDS) {
    const css = layoutCssVars(layout);
    assert.ok(css.includes(`margin-top: ${String(MARGIN_TOP_MM)}mm;`), `${layout} 的上边距不是 28mm`);
    assert.ok(css.includes(`margin-bottom: ${String(MARGIN_BOTTOM_MM)}mm;`), `${layout} 的下边距不是 26mm`);
  }
});

test('⚠️ 定性意图（一）：衬线档集合相同', () => {
  assert.deepEqual(
    keysWhere(LAYOUTS, (tokens) => tokens.fontRole === 'serif'),
    keysWhere(CSS_LAYOUTS, (tokens) => tokens.fontRole === 'serif'),
    '哪几档是衬线，两个出口必须一致 —— 数值不必一致',
  );
});

test('⚠️ 定性意图（二）：段首缩进的档相同，段距为零的档也相同', () => {
  assert.deepEqual(
    keysWhere(LAYOUTS, (tokens) => tokens.textIndentEm > 0),
    keysWhere(CSS_LAYOUTS, (tokens) => tokens.textIndentEm > 0),
    '段首缩进只有论文有',
  );
  assert.deepEqual(
    keysWhere(LAYOUTS, (tokens) => tokens.paragraphSpacingEm === 0),
    keysWhere(CSS_LAYOUTS, (tokens) => tokens.paragraphSpacingEm === 0),
    '"段距为零、靠缩进分段"必须同档 —— 一边为零一边不为零是两套排版',
  );
});

test('⚠️ 定性意图（三）：只有带底色的那一档有底色', () => {
  assert.deepEqual(
    keysWhere(LAYOUTS, (tokens) => tokens.background !== undefined),
    keysWhere(CSS_LAYOUTS, (tokens) => tokens.background !== undefined),
    '底色是"哪一档"的定性特征，不是数值',
  );
});

test('⚠️ 定性意图（四）：数字等宽的档相同', () => {
  assert.deepEqual(
    keysWhere(LAYOUTS, (tokens) => tokens.tabularFigures),
    keysWhere(CSS_LAYOUTS, (tokens) => tokens.tabularFigures),
    '研报要数字上下对齐，其余不要',
  );
});

test('⚠️ 定性意图（五）：栏宽的**大小序**相同（数值各自独立）', () => {
  const order = (values: Readonly<Record<LayoutId, number>>): LayoutId[] =>
    [...LAYOUT_IDS].sort((a, b) => values[a] - values[b]);

  const typstOrder = order(
    Object.fromEntries(LAYOUT_IDS.map((id) => [id, LAYOUTS[id].measureMm])) as Record<LayoutId, number>,
  );
  const cssOrder = order(
    Object.fromEntries(LAYOUT_IDS.map((id) => [id, CSS_LAYOUTS[id].measureRem])) as Record<LayoutId, number>,
  );

  assert.deepEqual(cssOrder, typstOrder, '谁比谁宽必须一致；绝对值不必一致（mm vs rem）');
  assert.deepEqual(cssOrder, ['letter', 'paper', 'technical', 'report'], '四档的宽窄顺序');

  // 反向：两组数**不许相等** —— 相等说明有人把 mm 当 rem 抄了，而那正是
  // `docs/02` §5.3 警告的那件事（46rem ≈ 194.7mm，换到 A4 上只剩 7.6mm 边距）。
  for (const layout of LAYOUT_IDS) {
    assert.notEqual(
      CSS_LAYOUTS[layout].measureRem,
      LAYOUTS[layout].measureMm,
      `${layout} 的两个栏宽数字相等 —— 有人把 mm 当 rem 抄了`,
    );
  }
});

test('⚠️ 打印时屏幕栏宽让开（否则 `@page` 推出来的版心被 rem 栏宽再收一次）', () => {
  // 去掉注释再看：打印块里那段注释本身就提到了 `text-indent: 0`（"别顺手加"）。
  const print = (/@media print \{([\s\S]*?)\n\}/.exec(EXPORT_BASE_CSS)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(print.includes('.mb-export { max-width: none; padding: 0; }'), `打印块里没让开栏宽：${print}`);
  // 反向：打印块**不许**覆盖段首缩进 —— "论文"在纸上与屏幕上必须一致。
  assert.ok(!print.includes('text-indent'), '打印块覆盖了段首缩进');
});

test('快档在屏幕阶段就提供分页边距，切换打印介质时才应用正文样式', () => {
  for (const layout of LAYOUT_IDS) {
    const css = exportCssFor(layout, 'print');
    const page = layoutCssVars(layout).match(/@page \{[^}]+\}/)?.[0];
    assert.ok(page);
    assert.ok(css.startsWith(`${page}\n@media print {\n:root {`), layout);
    assert.equal(css.match(/@page \{/g)?.length, 1);
    assert.ok(css.includes(EXPORT_BASE_CSS));
  }
});

test('`exportCssFor`：变量块在前、基础样式在后，且不同版式给出不同产物', () => {
  const technical = exportCssFor('technical');
  assert.ok(technical.startsWith(':root {'), '变量块不在最前面');
  assert.ok(technical.includes('.mb-export'), '基础样式没了');
  assert.ok(technical.includes('--mb-measure: 46rem;'));

  const paper = exportCssFor('paper');
  assert.notEqual(technical, paper, '两档产物一样 —— 版式没生效');
  assert.ok(paper.includes('--mb-measure: 38rem;'));
  assert.ok(paper.includes('margin-left: 36mm;'));
});

test('GTK 提供纸张边距时保留版式，用同一个原生页面区域分页和绘制', () => {
  for (const layout of LAYOUT_IDS) {
    const css = exportCssFor(layout, 'native-print');
    assert.ok(css.startsWith('@media print {'));
    assert.doesNotMatch(css, /@page\s*\{/);
    assert.equal(css, exportCssFor(layout, 'print').slice(exportCssFor(layout, 'print').indexOf('@media print')));
  }
});

test('all print paths wrap code and table cells, preserve rows and repeat table headers', () => {
  for (const layout of LAYOUT_IDS) for (const media of ['all', 'print', 'native-print'] as const) {
    const print = exportCssFor(layout, media).split('@media print').at(-1) ?? '';
    assert.match(print, /\.mb-export pre[^}]+white-space: pre-wrap/);
    assert.match(print, /\.mb-export table[^}]+display: table/);
    assert.match(print, /\.mb-export thead[^}]+display: table-header-group/);
    assert.match(print, /\.mb-export tr[^}]+break-inside: avoid/);
  }
});
