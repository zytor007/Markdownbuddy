/**
 * 代码块装具 / 表格（T3c）/ 图块与 Viewer（T8c）的**样式契约**。
 *
 * ## 为什么这几条值得单独写用例
 *
 * 这一层守的不是"看起来好不好看"（那要人眼），而是几条**改坏了不报错、
 * 只是界面不对**的跨文件约定：
 *
 * 1. **折叠阈值有两个 30**：一个在 `md-render` 的 `fold.ts`（决定 `visibleLines`、
 *    也就是估算与账本），一个在 `app.css`（决定真的裁掉几行）。两边分叉的症状是
 *    "spacer 按 30 行算、屏幕上是 20 行" —— 滚动条长度与内容对不上，没有任何报错。
 * 2. **裁剪落在谁身上**：落在 `pre` 上会把折叠条一起裁掉，用户点不到"展开"，
 *    那部分内容就再也拿不回来了。
 * 3. **`code` 的盒子形态**：`max-height` / `overflow` 对**行内**盒不生效 ——
 *    `code` 默认就是行内。少了 `display: block`，折叠态看起来就是"样式没写"。
 * 4. **属性名的两侧**：属性名是 `chrome.ts` / `table/paint.ts` / `graph/paint.ts` /
 *    `graph/viewer.ts` / `reading/virtual.ts` 导出的常量（生产代码用它们建节点），
 *    CSS 按字面量选。谁把常量改了名，样式会**静默全部失效** —— 那块代码照样能跑，
 *    只是没有标签、没有按钮样式、没有折叠、没有 sticky、图不居中。
 * 5. **sticky 表头的四件事缺一不可**（`position/top`、不透明底色、跟盒子的下边线、
 *    盖住正文的层叠）：任何一条少掉，症状都是"表头没粘住"或"表头滑起来缺一条线"，
 *    而它们**全都不报错**。
 * 6. **表头按钮的 reset 与高度估算绑定**：`blocks.ts` 的表格估算只数行数，
 *    没有为装具单列一项。按钮带上默认字号 / 行高 / 内边距，表头行就比估算高，
 *    spacer 与真实内容错位 —— 滚过去露白。
 * 7. **卡片降级必须有守卫**：无条件 `display: none` 掉表头，会把"没有表头的表"
 *    变成一堆没有名字的值（那种表降级不出卡片）。
 * 8. **Viewer 的坐标约定**（`transform-origin: 0 0` 挂在**产物**上、舞台不许有
 *    `transform` / `padding`）：这条耦合的另一半在 `graph/zoom.ts` 的纯数学里，
 *    分叉的症状是"适应窗口越点越大""围绕光标缩放会偏"—— 而倍率读数全是对的。
 * 9. **骨架高度不许写死在 CSS 里**：那个数只有 `estimateHeight` 知道，
 *    硬编一个会与估算分叉，而分叉的表现是**滚动时跳**。
 *
 * ## 这里的做法：读 CSS 当文本
 *
 * 没有浏览器、也没有布局引擎，`app.css` 在这一层**只能当文本读**。所以每条断言都
 * 盯一个"错了会出事"的声明，而不是把整段 CSS 快照下来 —— 后者会在任何无害的
 * 排版调整时变红，最后被人删掉。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// P1-06：导出报告那一节要拿**纯数据层真的产出什么**与 CSS 的取值对拍 ——
// 只比"两侧都有 `data-severity` 这个词"的话，取值写错了照样全绿。
import { exportReportGroups } from '../export/report.ts';

import {
  ALIGN_ATTR,
  ARIA_SORT_ATTR,
  CODE_COPY_ATTR,
  CODE_FOLD_ATTR,
  CODE_FOLD_BAR_ATTR,
  CODE_HEAD_ATTR,
  CODE_LABEL_ATTR,
  CODE_TOGGLE_ATTR,
  COPY_DONE,
  COPY_FAILED,
  FOLD_COLLAPSED,
  FOLD_THRESHOLD,
  GRAPH_NOTE_ATTR,
  GRAPH_OPEN_ATTR,
  GRAPH_STATE_ATTR,
  GRAPH_STATE_DEGRADED,
  GRAPH_STATE_RENDERED,
  GRAPH_VIEWER_ACTION_ATTR,
  GRAPH_VIEWER_ATTR,
  GRAPH_VIEWER_BAR_ATTR,
  GRAPH_VIEWER_OPEN,
  GRAPH_VIEWER_REDUCED_MOTION_ATTR,
  GRAPH_VIEWER_STAGE_ATTR,
  HIDDEN_ATTR,
  IMAGE_ZOOM_ATTR,
  IMAGE_ZOOM_OPEN,
  MATH_BLOCK_ATTR,
  MATH_BLOCK_VALUE,
  MATH_STATE_DEGRADED,
  SORT_ASCENDING,
  SORT_DESCENDING,
  TABLE_COPY_ATTR,
  TABLE_COPY_FORMAT_ATTR,
  TABLE_COPY_GROUP_ATTR,
  TABLE_LABEL_ATTR,
  TABLE_MENU_ATTR,
  TABLE_MENU_COLUMN_ATTR,
  TABLE_MENU_TOGGLE_ATTR,
  TABLE_SORT_ATTR,
  TABLE_SUMMARY_ATTR,
  TABLE_TOOLBAR_ATTR,
  TABLE_VISIBLE_ATTR,
} from '@markdownbuddy/md-render';

import { SKELETON_ATTR } from '../reading/virtual.ts';
import { FIND_CURRENT_ATTR, FIND_HIGHLIGHT_NAME } from '../reading/find-paint.ts';
import { DIFF_ROW_KINDS, SKIP_KIND } from '../shell/diff.ts';
import { CLASSES, CLASSES_WITHOUT_STYLE, IMAGE_WIDGET_CLASS, MATH_WIDGET_CLASS, RENDER_MODES } from '../editor/mapping.ts';
import { VIEW_MODE_CHOICES } from '../app/preferences.ts';
import { DECORATION_SCOPES, type DecorationKind } from '@markdownbuddy/md-editor';
import { contrastRequirements, themes } from '@markdownbuddy/md-tokens';

/**
 * 读 `app.css` 的原文，并**去掉注释**。
 *
 * ⚠️ 路径必须过 `fileURLToPath(import.meta.url)`：仓库所在路径可能含有非 ASCII 字符
 * （例如 `示例/…`），`new URL(...).pathname` 给出的会是百分号转义过的路径，
 * 于是这里读不到文件 —— 而那看起来像"CSS 文件不见了"，不是"路径拼错了"。
 *
 * 去注释不是洁癖：这个文件里的注释是**成段的散文**（它们在解释每一条取舍），
 * 里面出现 `;` 与 `data-*` 名字再正常不过。留着它们，下面按 `;` 切分声明的解析
 * 就会把注释里的内容当成声明 —— 而那种错会伪装成"某条断言没有牙"。
 */
function readAppCss(): string {
  const raw = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'app.css'), 'utf8');
  return raw.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * 读一份源码当**文本**。
 *
 * 用在"另一半在别的文件里"的那类约定上（`App.tsx` 写属性、CSS 按属性选）。
 * 本仓没有 `.test.tsx`、也没有 jsdom，所以这是能给的最强判据 —— 它不检查
 * 行为，只检查**两处说的是同一件事**。断言写成松匹配（不锚定具体变量名之外的
 * 排版），免得无害的格式调整把它弄红。
 */
function readSource(relative: string): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), relative), 'utf8');
}

/**
 * 取某条规则的声明块（`选择器 { … }` 里的那一段）。
 *
 * 退出条件写成 `assert`：找不到规则时**当场炸**。返回空串的话，下面所有
 * "某声明应该长这样"的断言都会变成"空串里没有它" → 红；但"声明**不该**存在"那条
 * 会变成假绿 —— 那正是最需要防的一类。
 */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `前置自检：app.css 里找不到规则 ${selector}`);

  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  assert.ok(close > open, `前置自检：规则 ${selector} 没有收尾的 }`);
  return css.slice(open + 1, close);
}

/**
 * 取一条声明（`名字: 值;`）的值。没有这条声明时返回 `null`。
 *
 * 按 `;` 切分而不是写正则：声明名里有 `-`（`--mb-…`、`max-height`），
 * 拼进正则要转义、还容易被"上一个声明之后没有分号"这类排版差异绊倒。
 */
function declared(body: string, name: string): string | null {
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) {
      continue;
    }
    if (chunk.slice(0, at).trim() === name) {
      return chunk.slice(at + 1).trim();
    }
  }
  return null;
}

/** 一条规则：选择器、声明块，以及它外面那层 `@media`（没有就是 `null`）。 */
interface CssRule {
  readonly selector: string;
  readonly body: string;
  readonly atRule: string | null;
}

/**
 * 把 CSS 拆成一条条规则。
 *
 * ⚠️ 为什么不能只用 `ruleBody()`：那个按**子串**找（`css.indexOf('选择器 {')`），
 * 于是**组合选择器**会骗过它 —— `app.css` 里同时有
 *
 * ```css
 * .app-outline,
 * .app-doc-scroll { … }      ← 这里也含 `.app-doc-scroll {`
 * ```
 *
 * 于是"取 `.app-doc-scroll` 那条规则"会静默取到**滚动条配色**那一条，
 * 而下面那些"不该出现 `overflow-x: auto`"的断言就变成了在别人的声明块里找东西
 * —— **看起来有判据，其实看错了地方**（工作约定的老毛病）。
 *
 * 按**括号深度**扫一遍就没有这个问题：选择器取"上一个 `{` 或 `}` 之后的那一段"，
 * 组合选择器因此是**一整条**（含换行），要做精确匹配就精确匹配它。
 */
function allRules(css: string): readonly CssRule[] {
  const rules: CssRule[] = [];
  const open: { selector: string; bodyStart: number; atRule: string | null }[] = [];
  let boundary = 0;

  for (let i = 0; i < css.length; i += 1) {
    const char = css[i];
    if (char === '{') {
      const selector = css.slice(boundary, i).trim();
      open.push({
        selector,
        bodyStart: i + 1,
        // 最外层那一条如果是 `@media …`，它就是里面所有规则的 `atRule`。
        atRule:
          open.length === 0
            ? selector.startsWith('@')
              ? selector
              : null
            : (open[0]?.atRule ?? null),
      });
      boundary = i + 1;
    } else if (char === '}') {
      const frame = open.pop();
      if (frame !== undefined && !frame.selector.startsWith('@')) {
        rules.push({
          selector: frame.selector,
          body: css.slice(frame.bodyStart, i),
          atRule: frame.atRule,
        });
      }
      boundary = i + 1;
    }
  }

  assert.ok(rules.length > 200, `前置自检：只拆出 ${rules.length} 条规则，扫描器坏了`);
  return rules;
}

/** `--mb-color-fg-muted` → `fgMuted`（`md-tokens/src/emit.ts` 的 `camelToKebab` 反着走）。 */
function roleOfColorVar(name: string): string | null {
  const matched = /^--mb-color-([a-z0-9-]+)$/.exec(name);
  const body = matched?.[1];
  if (body === undefined) {
    return null;
  }
  return body.replace(/-([a-z0-9])/g, (_all, char: string) => char.toUpperCase());
}

const FOLD_SELECTOR = `.app-prose pre[${CODE_FOLD_ATTR}='${FOLD_COLLAPSED}'] > code`;
const CODE_SELECTOR = '.app-prose pre code';

test('折叠裁剪的行数必须等于 FOLD_THRESHOLD（两个 30 不许分叉）', () => {
  // 契约值另写死一次：这条 `assert` 与下面那条一起，把"阈值是 30"钉在测试里，
  // 而不是让它跟着常量一起动 —— 与常量一起动的断言怎么改都是绿的。
  assert.equal(FOLD_THRESHOLD, 30, '接口契约：>30 行折叠（docs/04 的 T2 验收条款）');

  const clip = declared(ruleBody(readAppCss(), FOLD_SELECTOR), 'max-height');
  assert.ok(clip !== null, '折叠态必须给 code 一个 max-height');

  // 整个表达式都要对上，不只那个数字：写成 `450px` 也会"看起来对"，
  // 而它在字号倍数（`--app-doc-scale`）或版式行高变化时就错位了。
  assert.equal(
    clip,
    `calc(${String(FOLD_THRESHOLD)} * 1em * var(--mb-leading-latin))`,
    '裁剪高度必须由阈值 × 1em × 行高算出来',
  );
});

test('裁剪落在 code 上，不落在 pre 上（裁错地方就点不到"展开"）', () => {
  const css = readAppCss();

  // 折叠态选择器**只许有一条**，而且它必须直接选中 `code`。多出来的任何一条
  // （比如顺手又给 `pre` 加一条 max-height）都会把折叠条一起裁掉 ——
  // 而折叠条是 `code` 的**兄弟**、就排在它后面。
  const marker = `[${CODE_FOLD_ATTR}='${FOLD_COLLAPSED}']`;
  const count = css.split(marker).length - 1;
  assert.equal(count, 1, `折叠态选择器只许有一条，实得 ${count} 条`);
  assert.ok(css.includes(`${FOLD_SELECTOR} {`), `唯一的折叠态规则必须直接选中 code：${FOLD_SELECTOR}`);

  assert.equal(
    declared(ruleBody(css, '.app-prose pre'), 'max-height'),
    null,
    'pre 自己不许有 max-height —— 那会把折叠条一起裁掉',
  );
});

test('折叠要生效，code 得先是块级盒（行内盒不认 max-height / overflow）', () => {
  // `code` 的默认 `display` 是 `inline`，而 `max-height` 与 `overflow` 对行内盒
  // **不生效**。少了这一条，折叠态就是"样式写了但什么都没发生"，不报错。
  const body = ruleBody(readAppCss(), CODE_SELECTOR);

  assert.equal(declared(body, 'display'), 'block', 'code 必须是块级盒，否则裁不动');

  // 而一旦它能被裁，`overflow: hidden` 就是**两个方向一起**裁的：块级 `code`
  // 默认宽度填满 `pre`，长行在它内部横向溢出 —— 被裁掉之后用户再也看不到右侧。
  // 让 `code` 自己有最长行的宽度，横向溢出就留在 `pre` 上（那是 `overflow-x: auto`）。
  assert.equal(
    declared(body, 'min-width'),
    'max-content',
    'code 不许在内部横向溢出（否则 overflow: hidden 会把右侧一起裁掉）',
  );
});

test('装具的样式挂在 chrome.ts 导出的属性名上（改名不许静默失效）', () => {
  const css = readAppCss();

  // 属性名是**跨文件的契约**：生产代码（`chrome.ts`）用它建节点，这里用它选元素。
  // 任何人改了一侧，样式会全部失效而**没有任何报错** —— 代码块看起来只是"朴素"。
  for (const attr of [
    CODE_FOLD_ATTR,
    CODE_HEAD_ATTR,
    CODE_LABEL_ATTR,
    CODE_COPY_ATTR,
    CODE_FOLD_BAR_ATTR,
    CODE_TOGGLE_ATTR,
  ]) {
    assert.ok(css.includes(`[${attr}`), `app.css 里没有任何规则选中 [${attr}]`);
  }

  // 复制反馈的两个状态是**属性值**，同样来自 `chrome.ts`。
  for (const state of [COPY_DONE, COPY_FAILED]) {
    assert.ok(css.includes(`[${CODE_COPY_ATTR}='${state}']`), `缺少 ${state} 态的样式`);
  }
});

// ---------------------------------------------------------------------------
// 表格（T3c：sticky 表头 + 表头排序 + 窄屏卡片降级）
// ---------------------------------------------------------------------------

const TABLE_HEAD_SELECTOR = '.app-prose thead th';
const TABLE_SORT_SELECTOR = `.app-prose thead th > [${TABLE_SORT_ATTR}]`;

test('sticky 表头的四件事必须同时在：粘住、不透明底色、跟盒子的下边线、盖住正文', () => {
  const body = ruleBody(readAppCss(), TABLE_HEAD_SELECTOR);

  assert.equal(declared(body, 'position'), 'sticky', '不 sticky 就等于没做这件事');
  assert.equal(
    declared(body, 'top'),
    '0',
    '`top` 相对最近的滚动祖先（`.app-doc-scroll`）算，0 = 贴在阅读区顶部',
  );

  // 背景必须不透明，**且等于阅读底色**（`.app-main` 用的就是 `--mb-color-bg`）：
  // 表头滑过正文时正文是从它下面穿过去的。写 `transparent` / 半透明 / 顺手用
  // `bg-subtle` 都会露出内容或一条错色的横带。
  assert.equal(
    declared(body, 'background'),
    'var(--mb-color-bg)',
    '底色要与 .app-main 一致，否则表头处会出现一条错色的横带',
  );

  // 下边线必须是 `box-shadow` 而不是 `border-bottom`：`border-collapse: collapse`
  // 之下边框由**表格**画、不是单元格画，表头滑上去之后线会留在原地 ——
  // 症状是"表头一滑起来就没有下边框了"。所以 `border-bottom: 0` 也是必须的，
  // 否则两条线叠成双线。
  assert.equal(declared(body, 'border-bottom'), '0', 'border-bottom 会与 box-shadow 叠成双线');
  assert.equal(
    declared(body, 'box-shadow'),
    'inset 0 -1px 0 var(--mb-color-border-strong)',
    '下边线要跟着盒子走（box-shadow），不然一滑起来就没了',
  );

  // 没有 z-index 的话，后面那些带背景的块（代码块、卡片）会盖在表头上面。
  assert.notEqual(declared(body, 'z-index'), null, '表头必须能盖住正文');
});

test('表头按钮 reset 到与表头文字同一个盒子（否则高度估算失真）', () => {
  const body = ruleBody(readAppCss(), TABLE_SORT_SELECTOR);

  // ⚠️ 这两条是**契约**：`blocks.ts` 的表高度估算只数行数，没有为装具单列一项
  // （见 table 插件的 `estimateHeight`）。按钮若带上浏览器给的默认字号 / 行高 /
  // 内边距，表头行就比估算高一点 —— 一张 40 行的表差出几十像素，spacer 与真实
  // 内容对不上，滚过去露白，而**没有任何报错**。
  assert.equal(declared(body, 'font'), 'inherit', '字号 / 行高 / 字体族都不许自带');
  assert.equal(declared(body, 'padding'), '0', '内边距会撑高表头行');

  // 点击区要铺满整格，否则只有文字那一小段可点（§6.3 要求排序可键盘完成，
  // 而鼠标用户也不该被一个"文字大小的靶子"难住）。
  assert.equal(declared(body, 'width'), '100%');

  // 文字对齐跟随 `th` 的 `data-align` —— 数字列的表头要跟数据一起右对齐。
  assert.equal(declared(body, 'text-align'), 'inherit');
});

test('窄屏卡片降级：表头只在**拿得到列标签**时才隐藏', () => {
  const css = readAppCss();

  // 无条件 `display: none` 掉表头，会把"没有表头的表"变成一堆没有名字的值 ——
  // 那种表根本降级不出卡片（`paint.ts` 只在有表头文字时才写列标签）。
  const hideThead = /([^{}]*thead[^{}]*)\{\s*display:\s*none;?\s*\}/g;
  const selectors = [...css.matchAll(hideThead)].map((match) => (match[1] ?? '').trim());
  assert.equal(selectors.length, 1, `隐藏表头的规则应当只有一条，实得 ${selectors.length} 条`);
  assert.ok(
    (selectors[0] ?? '').includes(`:has(td[${TABLE_LABEL_ATTR}])`),
    `唯一那条必须带 :has(td[${TABLE_LABEL_ATTR}]) 守卫，实得「${selectors[0] ?? ''}」`,
  );

  // 列名用 `content: attr(…)` 取，取的就是 `paint.ts` 写在数据格上的那个属性。
  assert.ok(
    css.includes(`content: attr(${TABLE_LABEL_ATTR})`),
    `列名要用 content: attr(${TABLE_LABEL_ATTR}) 取 —— 写在别的属性上就取不到`,
  );
  // 反向：生成列名的规则只许挂**有标签的**格子，否则表头是空的那一列会凭空多出
  // 一行空白（`paintColumns()` 故意不写那个属性）。
  assert.ok(
    css.includes(`td[${TABLE_LABEL_ATTR}]::before`),
    `生成列名的规则要挂在 td[${TABLE_LABEL_ATTR}] 上，不是所有 td 上`,
  );
});

test('表格样式的属性名与 table/paint.ts 导出的一致（改名不许静默失效）', () => {
  const css = readAppCss();

  // 与代码块那条同一个理由：属性名是跨文件契约，一侧改了名字，样式会**整体**
  // 静默失效 —— 表格还能看，只是没有 sticky、没有排序指示、卡片里没有列名。
  for (const attr of [ALIGN_ATTR, TABLE_LABEL_ATTR, TABLE_SORT_ATTR, ARIA_SORT_ATTR]) {
    assert.ok(css.includes(`[${attr}`), `app.css 里没有任何规则选中 [${attr}]`);
  }

  // 排序指示的两态取自 `aria-sort` 的**值**（`paint.ts` 写的，屏幕阅读器也读的
  // 是同一个属性 —— 不再另造一个类名）。
  for (const state of [SORT_ASCENDING, SORT_DESCENDING]) {
    assert.ok(css.includes(`[${ARIA_SORT_ATTR}='${state}']`), `缺少 ${state} 态的样式`);
  }
});

// ---------------------------------------------------------------------------
// 表格交互条（T10b：筛选 + 列显隐）
// ---------------------------------------------------------------------------

/** 交互条自己的选择器 —— `table/paint.ts` 把它建在表格的 `<caption>` 上。 */
const TOOLBAR_SELECTOR = `.app-prose caption[${TABLE_TOOLBAR_ATTR}]`;
/** 展开 / 收起的那块面板。 */
const MENU_SELECTOR = `.app-prose [${TABLE_MENU_ATTR}]`;
/** 面板的收起态：作者写了 `display` ⇒ 必须自带 `[hidden]` 覆盖（见下条用例）。 */
const MENU_HIDDEN_SELECTOR = `${MENU_SELECTOR}[${HIDDEN_ATTR}]`;
/** 只剩一列的禁用态：第二支选的是**整个 label**（复选框 + 它的文字）。 */
const VISIBLE_DISABLED_SELECTOR = `.app-prose label:has(> [${TABLE_VISIBLE_ATTR}]:disabled)`;

test('交互条样式的属性名与 table/paint.ts 导出的一致（改名不许静默失效）', () => {
  const css = readAppCss();

  // 与代码块 / 表格 / 图块那几条同一个立场：属性名是跨文件契约。改了名字之后
  // 交互条**照样能用**（节点还在、监听还在、筛选也生效），只是没有边框、没有
  // 面板背景、复选框没有强调色 —— 看起来像"这一块样式没写完"，没人会去查属性名。
  for (const attr of [
    TABLE_TOOLBAR_ATTR,
    TABLE_MENU_TOGGLE_ATTR,
    TABLE_SUMMARY_ATTR,
    TABLE_MENU_ATTR,
    TABLE_MENU_COLUMN_ATTR,
    TABLE_VISIBLE_ATTR,
    TABLE_COPY_GROUP_ATTR,
    TABLE_COPY_ATTR,
  ]) {
    assert.ok(
      css.includes(`[${attr}`),
      `app.css 里没有任何规则选中 [${attr}] —— 属性名分叉了，样式会整体静默失效`,
    );
  }
});

test('⚠️ `data-table-copy-format` **故意**不进 CSS —— 它是坐标，不是样式', () => {
  const css = readAppCss();

  // 这一条把"没写样式"与"忘了写样式"分开。格式属性写在一颗按钮上，值只有
  // tsv / csv / markdown 三种，三颗按钮的**外观完全一样**（字不同而已）——
  // 按格式分样式正是"把同一件事做三遍"。
  //
  // 与 `editor/mapping.ts` 的 `CLASSES_WITHOUT_STYLE` 同一个手法：想给它写样式
  // 的人**必须**先来改这条用例，而那一步会逼他把理由写下来。
  assert.ok(
    !css.includes(`[${TABLE_COPY_FORMAT_ATTR}`),
    `${TABLE_COPY_FORMAT_ATTR} 是给测试与排查用的坐标，不该按它分样式；` +
      '确实需要的话，请先把它从这份"故意不写"的名单里挪走并说明理由',
  );
});

test('交互条必须钉在表格**上方**、且左对齐', () => {
  const body = ruleBody(readAppCss(), TOOLBAR_SELECTOR);

  // 两条都得显式写出来，因为它们的默认值**恰好**是一半对：`caption` 默认
  // `caption-side: top`（对），但默认 `text-align: center`（错）。
  //
  // `top` 写出来是把"这一行在表头**上面**"当契约：表头 `sticky` 滑上来时，交互条
  // 早已随文档滚走；反过来（`bottom`）则出现"想筛一张长表得先滚到表尾"。
  assert.equal(declared(body, 'caption-side'), 'top', '交互条必须在表格上方');
  assert.equal(declared(body, 'text-align'), 'start', '`caption` 默认居中，必须显式左对齐');
});

test('⚠️ 面板的收起靠自带 `[hidden]` 覆盖，不能只靠 UA 样式', () => {
  const css = readAppCss();

  // 前置：作者给面板写了 `display`。
  const display = declared(ruleBody(css, MENU_SELECTOR), 'display');
  assert.ok(display !== null, `前置：${MENU_SELECTOR} 应当声明 display（实得 ${String(display)}）`);

  // 载荷判据：作者样式优先于 UA 样式 ⇒ UA 那条 `[hidden] { display: none }` 会被
  // 上面那句盖掉。"收起"于是**静默**失效：面板一直摊着，屏幕上不像 bug、只像
  // "这个工具条设计得啰嗦"，而 `aria-expanded` 还理直气壮地说着 `false`。
  assert.equal(
    declared(ruleBody(css, MENU_HIDDEN_SELECTOR), 'display'),
    'none',
    `${MENU_HIDDEN_SELECTOR} 必须把 display 压回 none`,
  );

  // 反向：覆盖规则的选择器必须**同时**带上属性与 `hidden` —— 只写 `[hidden]`
  // 那种通用规则（比如 `.app-prose [hidden]`）在这个面板上会被 `display: grid`
  // 盖掉，看起来一样是"写了但没生效"。
  assert.ok(
    MENU_HIDDEN_SELECTOR.includes(`[${HIDDEN_ATTR}]`),
    '覆盖规则必须锚在面板自己的属性上',
  );
});

test('摘要条不许写死 `display` —— 它靠 `hidden` 属性消失', () => {
  const body = ruleBody(readAppCss(), `.app-prose [${TABLE_SUMMARY_ATTR}]`);

  // 反向断言：`paint.ts` 的 `paintMenu()` 用 `hidden` 属性开合摘要条，而 `hidden`
  // 的效果来自 UA 的 `display: none`。这里一旦写了 `display`，就会出现与面板同样的
  // 静默失效（"什么都没改时也顶着一行空字"）。真要加强调，就在旁边补一条
  // `[data-table-summary][hidden]`，别指望 UA 那条能赢过作者样式。
  assert.equal(declared(body, 'display'), null, '摘要条不许声明 display（要靠 hidden 消失）');
});

test('展开按钮的 reset 与高度估算绑定（`font: inherit` + 无内边距）', () => {
  const body = ruleBody(readAppCss(), `.app-prose [${TABLE_MENU_TOGGLE_ATTR}]`);

  // `blocks.ts` 的表格估算里只有 `tableMenuHeight` **一项**，没有为按钮单独留余量。
  // 按钮带上浏览器默认的字号（13.3px）/ 行高 / 内边距，这一行就比估算高 ——
  // 分叉的表现是"滚动过去露白"，与代码块那条 reset 是同一件事。
  assert.equal(declared(body, 'font'), 'inherit', '按钮的字号 / 行高必须随正文');
  assert.equal(declared(body, 'padding'), '0', '按钮不许带内边距（估算里没有这一项）');
});

test('只剩一列时那颗复选框要说清"按不动"，且规则真的选得中东西', () => {
  const css = readAppCss();

  // 判据在 `visibility.ts`（"至少留一列"）：那一下会被视图**拒绝**。没有视觉反馈时，
  // "按了没反应"与"界面坏了"是同一种观感 —— 用户会反复点。
  const body = ruleBody(css, VISIBLE_DISABLED_SELECTOR);
  assert.equal(declared(body, 'cursor'), 'not-allowed');
  assert.notEqual(declared(body, 'opacity'), null, '禁用态要有可见的减弱');

  // ⚠️ 反向：不许用"复选框的相邻兄弟"那种写法。`paint.ts` 往 label 里 append 的是
  // **文本节点**，而 `+ *` 只匹配**元素** ⇒ 那条规则一条都选不中，是**死规则**。
  // 死规则比没有规则更坏：它看起来像已经处理过了。
  assert.ok(
    !css.includes(`[${TABLE_VISIBLE_ATTR}]:disabled +`),
    '不许用相邻兄弟选择器去选"复选框旁边的文字" —— 文本节点不是元素，选不中',
  );
});

test('面板里的输入框 / 下拉框随正文字号，且不许写死宽度', () => {
  const body = ruleBody(readAppCss(), `.app-prose [${TABLE_MENU_ATTR}] :is(input, select)`);

  // 与展开按钮同一条：不写 `font: inherit` 时输入框用浏览器默认的 13.3px 与系统
  // 字体，和周围的小字号正文对不上 —— "差一点点"没人会去查代码。
  assert.equal(declared(body, 'font'), 'inherit');

  // 反向：不许写 `width: 100%`。面板按列排（`[data-table-menu-column]` 是 flex 行），
  // 写死宽度会让每一列的输入框各撑满一行 —— 两列的表变成四行控件，而"控件变多了"
  // 看起来像渲染重复，不像样式写错。
  assert.equal(declared(body, 'width'), null, '不许写死宽度，交给 flex 分配');
});

// ---------------------------------------------------------------------------
// 复制那一组（T10b）
// ---------------------------------------------------------------------------

const COPY_GROUP_SELECTOR = `.app-prose [${TABLE_COPY_GROUP_ATTR}]`;
const COPY_SELECTOR = `.app-prose [${TABLE_COPY_ATTR}]`;
/** 反馈态：选择器**只看状态属性**，不另造类名（两侧同一个真源）。 */
const COPY_DONE_SELECTOR = `.app-prose [${TABLE_COPY_ATTR}='${COPY_DONE}']`;
const COPY_FAILED_SELECTOR = `.app-prose [${TABLE_COPY_ATTR}='${COPY_FAILED}']`;

test('复制按钮要"看起来像按钮"，且字号随正文', () => {
  const body = ruleBody(readAppCss(), COPY_SELECTOR);

  // ⚠️ 与展开按钮**成对照**：展开按钮被 reset 成 `padding: 0` + 无边框（它的高度
  // 就在 `tableMenuHeight` 那一项里），复制按钮则住在**展开后**的面板里 ——
  // 面板那一段高度本来就不在估算里（T10b 的已知偏离：靠 `onHeightChange` 重量）。
  // 所以它**该有**内边距与边框：那是"这是个能点的东西"的全部来源。
  assert.notEqual(declared(body, 'padding'), null, '复制按钮要有内边距（面板高度不在估算里）');
  assert.notEqual(declared(body, 'padding'), '0', '这里不许照抄展开按钮的 reset');
  assert.notEqual(declared(body, 'border'), null, '要有边框，否则三颗按钮连成一片');
  assert.equal(declared(body, 'font'), 'inherit', '与同面板的输入框同一个字号');

  // 反向：三颗按钮排成一行（同一个动作、只是格式不同）。少了 flex，它们会按
  // 行内盒挤在一行里 —— 看起来像"复制 TSV复制 CSV复制 Markdown"一句话。
  assert.equal(declared(ruleBody(readAppCss(), COPY_GROUP_SELECTOR), 'display'), 'flex');
});

test('⚠️ 两个反馈态各有规则，且状态取值与 md-render 导出的一致', () => {
  const css = readAppCss();

  // 前置：`COPY_DONE` / `COPY_FAILED` 是从 `@markdownbuddy/md-render` 里 import 的
  // （`copy.ts` 的真源），所以这一条同时钉住了"两侧的字面值不许分叉"。
  assert.equal(COPY_DONE, 'done', '前置自检：状态取值');
  assert.equal(COPY_FAILED, 'failed', '前置自检：状态取值');

  for (const [selector, state] of [
    [COPY_DONE_SELECTOR, COPY_DONE],
    [COPY_FAILED_SELECTOR, COPY_FAILED],
  ] as const) {
    const body = ruleBody(css, selector);
    // 只写一半（比如只给了 `done`）的症状是：失败那一下颜色不变 —— 而"点了没反应"
    // 与"复制失败了"在屏幕上是同一件事。
    assert.notEqual(
      declared(body, 'color'),
      null,
      `${selector} 没有规则 —— 状态 ${state} 在界面上没有任何反馈`,
    );
  }

  // 反向：反馈的**文字**属于 `copy.ts`（`COPY_TEXT`），CSS 一个字都不许写。
  // 写成 `content: '已复制'` 的话，改文案时两处会分叉，而分叉只表现为"某处还是旧话"。
  assert.ok(!css.includes('已复制'), '反馈文字在 copy.ts 里，CSS 不许再写一份');
  assert.ok(!css.includes('复制失败'), '反馈文字在 copy.ts 里，CSS 不许再写一份');
});

test('⚠️ 反馈色用 `md-tokens` 里**做过对比度校验**的那几对，不许自己凑', () => {
  const css = readAppCss();

  // 这两对是 `tokens.ts` 的对比度清单里逐条量过的：
  // `{fg:'accent', bg:'bg'}`（"强调色会当文字用"）与
  // `{fg:'danger', bg:'dangerBg'}`（"「已阻止自动保存」提示条"）。
  // 自己拿两个 token 拼一对，深色主题下很容易变成"看得见但读不清" ——
  // 而那种事**只有人眼能发现**，任何自动化都抓不到。
  assert.equal(declared(ruleBody(css, COPY_DONE_SELECTOR), 'color'), 'var(--mb-color-accent)');
  assert.equal(declared(ruleBody(css, COPY_FAILED_SELECTOR), 'color'), 'var(--mb-color-danger)');
  assert.equal(
    declared(ruleBody(css, COPY_FAILED_SELECTOR), 'background'),
    'var(--mb-color-danger-bg)',
    '失败态要用 dangerBg 打底（`danger` 只在那块底上量过对比度）',
  );
});

// ---------------------------------------------------------------------------
// 图块 / 骨架 / 图形 Viewer（T8c 尾巴）
// ---------------------------------------------------------------------------

const STAGE_SELECTOR = `[${GRAPH_VIEWER_STAGE_ATTR}='true']`;
const VIEWER_SELECTOR = `[${GRAPH_VIEWER_ATTR}='${GRAPH_VIEWER_OPEN}']`;
/** 被变换的那个元素：Viewer 舞台里的**产物**。 */
const VIEWER_ARTWORK = `${STAGE_SELECTOR} > svg`;

test('图块样式的属性名与 graph/paint.ts 导出的一致（改名不许静默失效）', () => {
  const css = readAppCss();

  // 与代码块、表格那两条同一个立场。图块这条尤其安静：属性名改了之后，
  // 图**照样显示**（它是 `<svg>`，浏览器不认属性也画得出来），只是不再居中、
  // 降级时那一行小字也不再有颜色 —— 看起来像"样式没写完"。
  for (const attr of [GRAPH_STATE_ATTR, GRAPH_NOTE_ATTR, GRAPH_OPEN_ATTR]) {
    assert.ok(css.includes(`[${attr}`), `app.css 里没有任何规则选中 [${attr}]`);
  }

  // 两个状态是**属性值**，同样来自 `paint.ts`。`rendered` 那条是载荷性的：
  // 居中的规则只许挂在它上面（见下一条用例）。
  for (const state of [GRAPH_STATE_RENDERED, GRAPH_STATE_DEGRADED]) {
    assert.ok(
      css.includes(`[${GRAPH_STATE_ATTR}='${state}']`),
      `缺少 ${state} 态的样式 —— 两个状态的外观是分开的`,
    );
  }
});

test('居中的规则只挂在 `rendered` 上（降级态的源码必须左对齐）', () => {
  const css = readAppCss();

  // 无条件给整个 `figure` 居中，会把降级态里的**源码块**（`pre > code`）也居中：
  // 一行一段歪在中间，代码完全读不下去 —— 而它不报错，看起来像"排版没调好"。
  //
  // 这里不能用 `ruleBody`：那条路径要求"规则存在"，而本用例要防的恰好是
  // "**任何**一条选中图块的规则都在居中"。所以按选择器扫一遍。
  const centered = /([^{}]*\[data-block='graph'\][^{}]*)\{\s*[^}]*text-align:\s*center[^}]*\}/g;
  const selectors = [...css.matchAll(centered)].map((match) => (match[1] ?? '').trim());

  assert.equal(selectors.length, 1, `居中图块的规则应当只有一条，实得 ${selectors.length} 条`);
  assert.ok(
    (selectors[0] ?? '').includes(`[${GRAPH_STATE_ATTR}='${GRAPH_STATE_RENDERED}']`),
    `唯一那条必须带 rendered 守卫，实得「${selectors[0] ?? ''}」`,
  );
});

test('骨架样式的属性名与 reading/virtual.ts 导出的一致', () => {
  // 骨架标记只在"被推迟挂载的重块"上出现，而且挂上之后会被**摘掉**。
  // 属性名分叉的症状是"骨架看起来跟普通块一样"—— 而那正好也是
  // "视口优先没生效"的样子，两件事混在一起没法分。
  assert.ok(
    readAppCss().includes(`[${SKELETON_ATTR}]`),
    `app.css 里没有任何规则选中 [${SKELETON_ATTR}]`,
  );
});

test('骨架高度不许写死在 CSS 里（那个数只有估算函数知道）', () => {
  // ⚠️ 反向断言。骨架的高度是 `estimateHeight` 的产物，由 `virtual.ts` 写在行内
  // `min-height` 上。CSS 在这里硬编一个（比如 `min-height: 360px`）会与估算**分叉**，
  // 而分叉的表现正是 `docs/05` 点名的"滚动时跳"—— 不报错、只在滚动时看得出来。
  const body = ruleBody(readAppCss(), `.app-prose [${SKELETON_ATTR}]`);
  for (const name of ['height', 'min-height', 'max-height']) {
    assert.equal(declared(body, name), null, `骨架的高度只许来自估算函数，CSS 里不许写 ${name}`);
  }
});

test('Viewer 样式的属性名与 graph/viewer.ts 导出的一致', () => {
  const css = readAppCss();

  // 遮罩 / 舞台 / 控制条 / 动作按钮 / 减少动态效果，五个都是跨文件契约。
  // 少了任何一个，Viewer 都还能打开 —— 只是不铺满、不居中、按钮没样式，
  // 而"能打开"会让人以为它是好的。
  for (const attr of [
    GRAPH_VIEWER_ATTR,
    GRAPH_VIEWER_STAGE_ATTR,
    GRAPH_VIEWER_BAR_ATTR,
    GRAPH_VIEWER_ACTION_ATTR,
    GRAPH_VIEWER_REDUCED_MOTION_ATTR,
  ]) {
    assert.ok(css.includes(`[${attr}`), `app.css 里没有任何规则选中 [${attr}]`);
  }

  assert.ok(css.includes(VIEWER_SELECTOR), `遮罩的规则要按值选：${VIEWER_SELECTOR}`);
});

test('舞台不许有 transform，`transform-origin: 0 0` 必须挂在**产物**上', () => {
  const css = readAppCss();

  // ⚠️ 这一条钉的是 `graph/zoom.ts` 的**坐标约定**（那个文件里点名说
  // "那条耦合落在 app.css，由一条跨文件门禁钉住"）：
  //
  // * `graphTransform` 给出 `translate(x, y) scale(s)`，而"内容在屏幕上的位置 =
  //   容器原点 + (x, y)"只在 `transform-origin` 是左上角时成立。默认值 `50% 50%`
  //   会让缩放中心跑到图中心 —— 锚点算法、拖拽手感、"适应窗口"全都错，
  //   而控制条上显示的倍率仍然是对的。
  // * 舞台**同时**是"量可见区尺寸"与"量手势原点"的对象，而
  //   `getBoundingClientRect()` 返回的是**变换之后**的矩形。给舞台写 transform，
  //   `scale(2)` 之后"容器"也变成 2 倍 ⇒ `fitGraphView` 拿放大后的容器再算比例 ⇒
  //   每点一次"适应窗口"就再放大一档（正反馈，直到顶到 8× 上限）。
  assert.equal(
    declared(ruleBody(css, STAGE_SELECTOR), 'transform'),
    null,
    '舞台被变换了 —— 它同时是量容器尺寸的对象，两者必须分开',
  );
  assert.equal(
    declared(ruleBody(css, VIEWER_ARTWORK), 'transform-origin'),
    '0 0',
    `transform-origin 必须钉在产物上（${VIEWER_ARTWORK}），且是左上角`,
  );
});

test('舞台不许有 padding（它的矩形就是坐标原点）', () => {
  // `graph/zoom.ts` 的坐标原点是"容器左上角"，而产物靠 `top: 0; left: 0` 钉在
  // 舞台的 **padding 盒**原点、`getBoundingClientRect()` 给的却是舞台的**边框盒**
  // 位置。舞台一旦有内边距，两者就差那一段 —— 缩放与拖拽整体偏一个固定量，
  // 而没有任何报错。
  assert.equal(
    declared(ruleBody(readAppCss(), STAGE_SELECTOR), 'padding'),
    null,
    '舞台的内边距会让坐标原点与产物原点差一截',
  );
});

// ---------------------------------------------------------------------------
// 编辑态（T9a：实时预览装饰）
// ---------------------------------------------------------------------------

const EDITOR_SCOPE = '.cm-editor';

/** 全部装饰种类。取自 `DECORATION_SCOPES` —— 它才是"种类有哪些"的真源。 */
const KINDS = Object.keys(DECORATION_SCOPES) as DecorationKind[];

/** 选择器：编辑态作用域下某个种类的类。 */
function editorSelector(kind: DecorationKind): string {
  return `${EDITOR_SCOPE} .${String(CLASSES[kind])}`;
}

/** 把一段字面量当正则用（选择器里有 `.`，是正则的元字符）。 */
function escapeForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `css` 里有没有**这一条选择器自己**的规则 —— 而不是"某条以它开头的规则"。
 *
 * ⚠️ 不能写成 `css.includes(selector)`：那是**子串**判定，而本文件里真出现过
 * 这种前缀吞噬 —— `css.includes('.cm-md-image')` 在 `.cm-md-image-widget`
 * 上**照样成立**（`cm-md-image-widget` 由 `IMAGE_WIDGET_CLASS` 生产）。于是
 * "某一类忘了写规则"会静默变绿：类名挂上去了、规则不存在，症状只是那一处没有样式。
 *
 * 判据用 `(?![\w-])` 而**不是** `\b`：`\b` 把 `-` 当词边界，指不住这件事
 * （工作约定 29）。
 */
function hasSelector(css: string, selector: string): boolean {
  return new RegExp(`${escapeForRegex(selector)}(?![\\w-])`).test(css);
}

test('编辑态的每个类都在 app.css 里有规则，或者被显式记进"本批无视觉差异"', () => {
  const css = readAppCss();

  // ⚠️ 这条用例守的是**两种"没有规则"分不开**这件事：
  // 漏了 ⇒ 那一处的样式永远不生效（看起来像"样式没写完"）；
  // 有意 ⇒ 本批确实不该有视觉差异，缺口记在 `docs/04` §2.3。
  // 不写出来时两种情况在代码里长得一模一样。
  const missing: string[] = [];
  for (const kind of KINDS) {
    const className = CLASSES[kind];
    if (className === null) {
      continue;
    }
    if (CLASSES_WITHOUT_STYLE.includes(kind)) {
      // 反向：记进名单的种类**不许**偷偷有规则 —— 那会让名单变成谎话。
      assert.equal(
        hasSelector(css, `.${className}`),
        false,
        `${kind} 记在 CLASSES_WITHOUT_STYLE 里，但 app.css 有 .${className} 的规则`,
      );
      continue;
    }
    if (!hasSelector(css, `.${className}`)) {
      missing.push(`${kind} → .${className}`);
    }
  }
  assert.deepEqual(missing, [], `这些类在 app.css 里没有任何规则：${missing.join(', ')}`);
});

test('编辑态的类名与 `mapping.ts` 的表一一对上（改名不许静默失效）', () => {
  const css = readAppCss();
  // 与代码块 / 表格 / 图块那三条同一个立场：类名是跨文件契约，
  // 一侧改名，样式整体失效而**没有报错** —— 那块照样能编辑，只是没有样式。
  const styled = KINDS.filter(
    (kind) => CLASSES[kind] !== null && !CLASSES_WITHOUT_STYLE.includes(kind),
  );
  assert.ok(styled.length >= 10, `该有样式的种类太少了（实得 ${styled.length} 个）`);
  for (const kind of styled) {
    assert.ok(
      hasSelector(css, editorSelector(kind)),
      `app.css 里没有 ${editorSelector(kind)}`,
    );
  }
});

test('⚠️ 行内图片 widget 的类名两侧一致，且尺寸有上限（两处都可静默失效）', () => {
  const css = readAppCss();

  // widget 的元素是 `port.ts` 造的、类名写在**渲染树节点**上（不是 `CLASSES`
  // 那张表 —— 理由见 `IMAGE_WIDGET_CLASS` 的注），而规则在这一侧。
  // 两半任何一半改了名都不会报错：图照旧画出来，只是 `max-height` 与
  // `vertical-align` 一起失效 —— 症状是一张 3000px 高的大图把编辑器撑爆，
  // 而没人会想到是这里少了一个字符。
  assert.ok(
    css.includes(`.${IMAGE_WIDGET_CLASS} {`),
    `app.css 里没有 .${IMAGE_WIDGET_CLASS} 的规则`,
  );

  // ⚠️ 光"规则存在"不够：**尺寸上限**才是那条规则里唯一载荷性的声明。
  // 删掉 `max-height` 的症状是"一张 3000px 高的竖幅图把编辑器撑成一屏一张图"，
  // 上下文全被推出视口 —— 而界面上**没有任何地方报错**，看起来像"文档本来就长"。
  // （`max-width: 100%` 同理：不设的话一张大图会让 `.cm-line` 横向溢出。）
  const body = ruleBody(css, `.cm-editor .${IMAGE_WIDGET_CLASS}`);
  const maxWidth = declared(body, 'max-width');
  const maxHeight = declared(body, 'max-height');
  assert.notEqual(maxWidth, null, '行内图没有宽度上限 —— 一张大图会横向撑出编辑区');
  assert.notEqual(maxHeight, null, '行内图没有高度上限 —— 一张竖幅大图会撑爆视口');
  assert.notEqual(maxHeight, 'none', '高度上限写成了 `none`，等于没写');

  // ⚠️ 反面：`image` 是 `mark` 形态时用的那个类名（`cm-md-image`）**不许**
  // 还留在 CSS 里。它现在没有任何生产者 ⇒ 那是一条永远不生效的规则，
  // 而它看起来像"图片的样式就在这儿"。
  //
  // 判据用 `(?![\w-])` 而**不是** `\b`：`\b` 把 `-` 当边界，于是
  // `/\.cm-md-image\b/` 在 `.cm-md-image-widget` 上照样成立 —— 那条断言
  // 会永远红（或者反过来，永远绿）。`\w` 不含 `-`，所以必须显式排掉它。
  assert.equal(
    /\.cm-md-image(?![\w-])/.test(css),
    false,
    '`cm-md-image` 已经没有任何生产者（它随 `image` 变 widget 一起退休了）—— ' +
      '留着那条规则看起来像"图片的样式在这里"，实际上是死代码',
  );

  // 自检（工作约定 4）：上面那条反面断言的**前提**是"`.cm-md-image-widget` 在，
  // 而 `.cm-md-image` 不在"。少了这一步，`hasSelector` 一旦被前缀吞掉，
  // 那条断言会变成**恒真**的假绿 —— 而它正是这一节唯一的反面判据。
  assert.ok(hasSelector(css, `.${IMAGE_WIDGET_CLASS}`), '自检：widget 那条规则该在 CSS 里');
  assert.equal(
    hasSelector(css, '.cm-md-image'),
    false,
    '自检：`hasSelector` 被前缀吞了（`.cm-md-image` 匹配到了 `.cm-md-image-widget`）',
  );
});

test('⚠️ 行内公式 widget：编辑态那两条规则真的在，且载荷性声明没被删（失败会静默）', () => {
  const css = readAppCss();

  // 公式的样式在阅读态挂在 `.app-prose [data-math=…]` 下（见 app.css 的"公式"一节），
  // 而编辑态的作用域是 `.cm-editor` —— **那边一条都吃不到**。所以编辑态必须有
  // 自己的一份，而它需要一个只属于编辑态的钩子（`MATH_WIDGET_CLASS`）。
  //
  // 两条规则各自的载荷：
  //
  // 1. `font-size` —— KaTeX 默认 `1.21em` 是给"独立显示"定的，夹在中文正文里
  //    明显偏大。删掉它**只是看着别扭**，不算静默故障，但它是这条规则存在的理由。
  // 2. 降级态的外观 —— 这一条**是**载荷：渲染失败时元素里是**源码**，
  //    没有警示色时"没渲染出来"与"文档本来就这样"在编辑态**分不开**。
  //    阅读态那份拦得住阅读视图，拦不住编辑视图。
  const katexBody = ruleBody(css, `.cm-editor .${MATH_WIDGET_CLASS} .katex`);
  assert.notEqual(
    declared(katexBody, 'font-size'),
    null,
    `app.css 里 .cm-editor .${MATH_WIDGET_CLASS} .katex 没有 font-size —— ` +
      '行内公式会比正文大一号（KaTeX 默认 1.21em 是给独立显示定的）',
  );

  const degradedSelector = `.cm-editor .${MATH_WIDGET_CLASS}[data-math-state='${MATH_STATE_DEGRADED}']`;
  const degradedBody = ruleBody(css, degradedSelector);
  assert.notEqual(
    declared(degradedBody, 'color'),
    null,
    `${degradedSelector} 没有 color —— 公式渲染失败在编辑态**没有任何痕迹**`,
  );
  assert.notEqual(
    declared(degradedBody, 'background'),
    null,
    `${degradedSelector} 没有 background —— 只有字色时那段源码与正文分不开`,
  );

  // ⚠️ 自检（工作约定 4）：降级态的取值来自 `md-render` 的 `MATH_STATE_DEGRADED`，
  // 而 CSS 里是**字面量**。两边写错一个字母就静默失效 —— 所以两向都钉一次：
  // 常量本身没变，且 CSS 里**所有** `data-math-state` 选择器都只用这一个取值
  // （阅读态那条也在这个集合里）。写错值的规则选不中任何东西，而外观上
  // 只是"降级态没有样式"—— 与"这一段本来就长这样"分不开。
  assert.equal(MATH_STATE_DEGRADED, 'degraded', '常量改名了 —— CSS 里那个字面量要跟着改');
  const stateValues = [...css.matchAll(/\[data-math-state='([^']*)'\]/g)].map(
    (hit) => hit[1] ?? '',
  );
  assert.ok(
    stateValues.length >= 2,
    `CSS 里 data-math-state 的选择器少于两条（实得 ${stateValues.length}）—— 两个作用域各该有一条`,
  );
  assert.deepEqual(
    [...new Set(stateValues)].sort(),
    [MATH_STATE_DEGRADED],
    'CSS 里出现了 `data-math-state` 的**别的**取值 —— 那条规则选不中任何东西',
  );
});

test('⚠️ 块级公式 widget：编辑态版式与降级态都在，钩子是 `data-block`（不是那个类）', () => {
  const css = readAppCss();

  // ## 为什么这一条**不**查 `MATH_WIDGET_CLASS`
  //
  // 块级公式与行内公式在端口那边是**两档**（`port.ts` 里 `math-block` 走
  // `block` 那一支、`math-inline` 走 `math` 那一支）。块级那一支的 DOM 是
  // `md-render` 建出来的 `div[data-block="math"]`，端口**没往上挂类** ——
  // 所以查 `.cm-md-math-widget` 会永远红，而红的原因与本条想守的事情
  // （"编辑态有没有这两条规则"）毫无关系。钩子取 `data-block`，也就是
  // 块注册表认领它用的**同一个键**。
  const blockSelector = `.cm-editor [${MATH_BLOCK_ATTR}='${MATH_BLOCK_VALUE}']`;

  // ① 版式。阅读态那一条挂在 `.app-prose [data-block='math']` 下，编辑态
  //    一条都吃不到 ⇒ 同一段公式两种模式里一个居中一个贴左、长公式一个能横滚
  //    一个把整份文档撑开。**载荷性最强的是 `overflow-x`**：丢了它的症状是
  //    "编辑器的横滚条跟着长公式出现"，而光标位置与眼睛看到的位置会对不上。
  const blockBody = ruleBody(css, blockSelector);
  assert.notEqual(
    declared(blockBody, 'text-align'),
    null,
    `${blockSelector} 没有 text-align —— 编辑态的显示公式会贴左，与阅读态不一致`,
  );
  assert.notEqual(
    declared(blockBody, 'overflow-x'),
    null,
    `${blockSelector} 没有 overflow-x —— 一条长公式会把整份文档横向撑开`,
  );

  // ② 降级态。**这一条才是载荷**：两端渲染器全失败时元素里是**源码**
  //    （`math/paint.ts` 的降级分支 + `data-math-state`），没有警示色时
  //    "没渲染出来"与"文档本来就这样"在编辑态**分不开**。
  //    阅读态那份拦得住阅读视图，拦不住编辑视图 —— 与行内公式那条同款。
  const degradedSelector = `${blockSelector}[data-math-state='${MATH_STATE_DEGRADED}']`;
  const degradedBody = ruleBody(css, degradedSelector);
  assert.notEqual(
    declared(degradedBody, 'color'),
    null,
    `${degradedSelector} 没有 color —— 块级公式渲染失败在编辑态**没有任何痕迹**`,
  );
  assert.notEqual(
    declared(degradedBody, 'background'),
    null,
    `${degradedSelector} 没有 background —— 只有字色时那段源码与正文分不开`,
  );

  // ⚠️ 自检（工作约定 4）：上面两条断言的**前提**是"这两个选择器真的在 CSS 里"。
  // `ruleBody` 本身会抛，所以前提是有的；这里补的是**两向**那一半 ——
  // 属性名必须来自 `md-render`，写错一个字母时这条会以"CSS 里没有 `data-block`
  // 的规则"的形式红，而不是安静地少两条判据。
  assert.equal(MATH_BLOCK_ATTR, 'data-block', '常量改名了 —— CSS 里那个字面量要跟着改');
  assert.equal(MATH_BLOCK_VALUE, 'math', '常量改名了 —— CSS 里那个字面量要跟着改');
  assert.ok(
    /\[data-block='math'\]/.test(css),
    'CSS 里找不到按 `data-block` 选公式块的规则 —— 上面那两条断言在空转',
  );
});

// ---------------------------------------------------------------------------
// 编辑态的图片解析（P1-01 第二批）—— 三处接线必须同口径
// ---------------------------------------------------------------------------
//
// 这段源码升成 `<img>` 之后，"图能不能显示"就完全取决于**路径解析**：
// 相对路径 `figure.png` 在磁盘上找不到自己，得先按**文档所在目录**拼成能加载的
// 地址。阅读态早就这么做了（`store.ts` 的 `renderOf`）；本批给编辑态接的这根线
// 出错的每一种写法**都不报错**：
//
// | 写错的地方 | 症状 |
// |---|---|
// | `App.tsx` 少递 `resolveImage` | 编辑态根本没有解析器 ⇒ 图**如实降级成源码**（能编辑，但不是 widget） |
// | 目录递成工作目录 / 空串 | 图**画出来了**，只是全是破图 |
// | `EditorPane` 直接捕获函数（不走 ref） | 打开第二个文件后，图还按**第一个文件的目录**找 |
//
// 前两条本机判不出来（要真机看图加载，属 L3）；第三条更麻烦 —— 它只在"换文档"
// 之后才现形，单开一个文件永远看不到。所以这里给的是**读源码当文本**的判据
//（本仓没有 `.test.tsx`，这是能给的最强），同上面 `data-mode` / `autoFocus` 那两条。

test('⚠️ 编辑态的图片解析与阅读态同口径（各写一份 = 同一张图一边显示一边是破图）', () => {
  const app = codeOnly(readSource('../app/App.tsx'));
  const editor = codeOnly(readSource('../editor/EditorPane.tsx'));
  const store = codeOnly(readSource('../app/renderedDocument.ts'));

  // ⓪ 前置自检：阅读态那一半是老代码，在这里只当**对照物** —— 它要是没了，
  //    下面"两处同口径"就失去了可比的一方，整套断言会变成空对空。
  assert.match(
    store,
    /resolveImage: \(src\) => assetUrl\(src, snapshot\.directory\)/,
    '前置自检：renderedDocument.ts 里阅读态那条解析不见了 —— 下面的"同口径"没有对照物',
  );

  // ① 目录取自**当前文档**（`document.directory`），不是工作目录、也不是空串。
  //    `[^{}]*` 而不是写死 `(src) =>`：允许参数改名与换行，但不允许中间夹别的块。
  assert.match(
    app,
    /resolveImage=\{[^{}]*assetUrl\(src, document\.directory\)[^{}]*\}/,
    'App.tsx 没把当前文档的目录交给编辑态 —— 图要么全是破图，要么解析到别的目录去',
  );

  // ② 那个 `assetUrl` 必须来自 `ipc/`（与 `store.ts` 同一份实现）。换个 import 源、
  //    或在 `App.tsx` 里就地实现一份，两处规则会**悄悄分叉**（一条支持 `..` 折叠、
  //    另一条不支持，症状是"某些相对路径的图只有阅读态能显示"）。
  assert.match(
    app,
    /import \{[^}]*\bassetUrl\b[^}]*\} from '\.\.\/ipc\/index\.ts';/,
    'App.tsx 的 assetUrl 不是从 ../ipc/index.ts 来的 —— 两处解析规则会分叉',
  );

  // ③ ⚠️ 它必须**走 ref**，不能进那个 `[]` 依赖的挂载 effect 的闭包。
  //    view 只建一次 ⇒ 闭包记的是**第一次渲染**的那个函数 ⇒ 换文档之后
  //    "编辑器里的图还按旧目录找"（不报错，只是一堆破图）。三条缺一不可：
  //    建 ref / 每渲染刷新 / 端口拿到的是转发闭包。
  assert.match(
    editor,
    /const resolveImageRef = useRef\(resolveImage\);/,
    'EditorPane 没给 resolveImage 留 ref —— 它会被挂载 effect 的闭包定住',
  );
  assert.match(
    editor,
    /resolveImageRef\.current = resolveImage;/,
    '那个 ref 从来没被刷新过 —— 它永远停在第一次渲染的那个函数上',
  );
  assert.match(
    editor,
    /createEditorPort\(\s*host\.ownerDocument,\s*undefined,\s*\(src\) =>\s*resolveImageRef\.current\(src\)/,
    '端口拿到的不是转发闭包 —— 换文档之后图还是按旧目录找',
  );

  // ④ 反面：不许把 `resolveImage` **本身**当第三个入参递进去。那正是 ③ 那个症状，
  //    而它能让 ③ 里"建 ref / 刷新 ref"两条**照样绿**（只要那两行还留着）——
  //    所以单独钉一条，免得"ref 写了但没人用"这种半成品混过去。
  assert.equal(
    /createEditorPort\(\s*host\.ownerDocument,\s*undefined,\s*resolveImage\s*[,)]/.test(editor),
    false,
    'resolveImage 被直接捕获进了只跑一次的挂载 effect —— 换文档后图会解析到旧目录',
  );
});

test('⚠️ `line` 形态的类上不许写 padding / text-indent / border（会让选区矩形整体偏移）', () => {
  const css = readAppCss();

  // CM 用 `content.querySelector('.cm-line')` 取**第一行**的 `paddingLeft` /
  // `paddingRight` / `textIndent` 来算选区矩形的横向基准（实测 6.43.12 的
  // `rectanglesForRange`）。给某一类行单独加内边距或左边框，会让**所有**行的
  // 选区矩形横向偏移那一段 —— 不报错，只是选区边缘与文字差一两个像素。
  //
  // ⚠️ 约束**只对 `line` 形态成立**：那几种的类挂在 `.cm-line` 上。
  // `mark` 形态的类挂在行内 `<span>` 上（`.cm-md-inline-code` 的 padding 是正常的，
  // 它只影响那一段文字的盒子，不参与 `.cm-line` 的基准）。
  const lineKinds = KINDS.filter(
    (kind) =>
      RENDER_MODES[kind] === 'line' &&
      CLASSES[kind] !== null &&
      // 名单里的种类本来就没有规则，`ruleBody` 找不到它 —— 跳掉。
      // 它们的"没有规则"由上面那条用例正向守着。
      !CLASSES_WITHOUT_STYLE.includes(kind),
  );
  assert.ok(lineKinds.length >= 5, `line 形态里该有规则的种类太少了（实得 ${lineKinds.length} 个）`);

  const banned = [
    'padding',
    'padding-left',
    'padding-right',
    'padding-inline',
    'padding-inline-start',
    'padding-inline-end',
    'text-indent',
    'border',
    'border-left',
    'border-right',
    'border-inline',
    'border-inline-start',
    'border-inline-end',
  ];
  const offenders: string[] = [];
  for (const kind of lineKinds) {
    const body = ruleBody(css, editorSelector(kind));
    for (const name of banned) {
      if (declared(body, name) !== null) {
        offenders.push(`${editorSelector(kind)} { ${name} }`);
      }
    }
  }
  assert.deepEqual(offenders, [], `这些规则会挪动选区基准：${offenders.join(' | ')}`);
});

test('标题六档都有字号规则（少一档就是"那一档没变大"）', () => {
  const css = readAppCss();
  // 档位来自 `mapping.ts` 写在行元素上的 `data-md-level`。
  for (const level of ['1', '2', '3', '4', '5', '6']) {
    const selector = `${EDITOR_SCOPE} .cm-md-heading[data-md-level='${level}']`;
    assert.ok(css.includes(`${selector} {`), `缺少第 ${level} 档标题的规则`);
    assert.notEqual(declared(ruleBody(css, selector), 'font-size'), null, `第 ${level} 档没有字号`);
  }
  // 档位属性的名字是 `mapping.ts` 写的，改名之后六档标题会全长一样。
  assert.ok(css.includes('[data-md-level='), 'app.css 里没有任何规则选中 data-md-level');
});

// ---------------------------------------------------------------------------
// 三态（T9b）：编辑态藏掉大纲侧栏
// ---------------------------------------------------------------------------
//
// 这一条守的是一件**跨文件、改坏了不报错**的事：`App.tsx` 把当前档写进
// `data-mode`，CSS 按它藏掉大纲。两半任何一半丢了，症状都是
// "编辑态下大纲还在，点它什么都不发生" —— 因为编辑态的正文里没有标题锚点，
// 而定位器随 `DocumentBody` 一起卸载了（`Toolbar.tsx` 头注里有完整推导）。

test('⚠️ `data-mode` 的选择器取值必须是合法的三态取值 —— 写错一个字母就静默失效', () => {
  // 属性选择器写错值时**不报错、也不匹配**：症状是"这条规则从来没生效过"。
  // 而它守的功能（藏大纲）坏掉之后，用户看到的是一个点不动的侧栏 ——
  // 他会去怀疑大纲本身，而不是这里少了一个字母。
  const used = [...readAppCss().matchAll(/\[data-mode='([^']*)'\]/g)]
    .map((match) => match[1])
    .filter((value): value is string => value !== undefined);
  assert.ok(used.length > 0, '前置：app.css 里应当有按 data-mode 选的规则');

  for (const value of used) {
    assert.ok(
      (VIEW_MODE_CHOICES as readonly string[]).includes(value),
      `app.css 里写了 data-mode='${value}'，它不是三态取值之一 —— 这条规则永远不会生效`,
    );
  }
});

test('⚠️ 编辑态与源码态各有一条藏大纲的规则，且 App.tsx 真的写了 data-mode', () => {
  const css = readAppCss();

  // 两档都要藏。只藏 `edit` 的话源码态会露出一个点不动的侧栏。
  for (const mode of ['edit', 'source']) {
    const body = ruleBody(css, `.app[data-mode='${mode}'] .app-outline`);
    assert.match(body, /display:\s*none/, `${mode} 档没有把大纲藏掉`);
  }

  // 另一半在 `App.tsx`：属性不写上去，上面两条规则一条都不生效。
  // 这是本仓没有 `.test.tsx` 时能给出的最强判据（同 `app.css` 里的
  // "属性名两侧"那几条 —— 读源码当文本）。
  assert.match(
    readSource('../app/App.tsx'),
    /data-mode=\{mode\}/,
    'App.tsx 没有把当前档写到 data-mode 上 —— 上面两条 CSS 规则全部失效，且不报错',
  );
});

test('藏大纲只动侧栏，不动正文容器（正文要在两档里都占满剩下的宽度）', () => {
  // `.app-outline` 是 `flex: 0 0 16.5rem`。藏掉它之后 `.app-main`（`flex: 1`）
  // 自然接满 —— 这一条钉的是"别顺手给 `.app-main` 也加一条 display 规则"，
  // 那会让正文在编辑态直接消失（而侧栏本来就不在了）。
  //
  // ⚠️ 这里**不能**用 `ruleBody`：它的前置自检是"规则必须存在"，用它来断言
  // "某条规则不存在"会当场炸在自己身上。
  const css = readAppCss();
  assert.equal(
    css.includes(".app[data-mode='edit'] .app-main"),
    false,
    '编辑态不该对正文容器写规则',
  );
});

// ---------------------------------------------------------------------------
// 编辑面板的焦点（T9b）
// ---------------------------------------------------------------------------
//
// 焦点这件事有两半，各自都能自证清白，而中间那根线断了**没人知道**：
// 决策在 `store.ts` 的 `focusEditor`（只被 `setMode` 写 = 用户主动切档），
// 传递在 `App.tsx` 递给 `EditorPane` 的那一个属性上。
//
// 两处写错的症状都是静默的：递成 `false` = 点进编辑态敲字毫无反应
//（用户会以为是输入法或快捷键坏了）；递成 `true` = 启动时"上次在编辑态"
// 那一路也会抢走键盘焦点。本仓没有 `.test.tsx`，所以这里给的判据是
// 读源码当文本 —— 同上面 `data-mode` 那一条。

test('⚠️ 编辑面板的 autoFocus 必须来自 store.focusEditor（写死 true / false 都是静默故障）', () => {
  const app = readSource('../app/App.tsx');

  assert.match(
    app,
    /autoFocus=\{focusEditor\}/,
    'App.tsx 没把 focusEditor 递给编辑面板 —— 症状是"点进编辑态、敲字什么都没发生"',
  );
  // 光看上面那条还不够：`focusEditor` 要是没从 store 里取（比如漏了那行
  // selector），这个标识符在 TS 里根本编译不过 —— 但**先把名字对上**能让
  // 失败信息指出是哪一半坏了，而不是让人再去猜。
  assert.match(
    app,
    /const focusEditor = useAppStore\(\(state\) => state\.focusEditor\);/,
    'App.tsx 里没有从 store 取 focusEditor 的那一行 —— 上面那条断言的前提不成立',
  );

  // 反向：不许写成字面量。`false` / `true` 两种写法的症状见本节头注，
  // 而它们**都能让上面两条通过**（只要顺手把标识符也留着）—— 所以要有这一条。
  assert.equal(
    /autoFocus=\{(?:true|false)\}/.test(app),
    false,
    'autoFocus 被写成了字面量 —— 焦点不再由 store 决定',
  );
});

test('⚠️ 编辑器在阅读态常驻但隐藏，避免切档销毁撤销历史与编辑滚动位置', () => {
  const app = codeOnly(readSource('../app/App.tsx'));
  const editor = readSource('../editor/EditorPane.tsx');
  const css = readAppCss();

  assert.match(app, /<EditorPane[\s\S]*mode=\{mountedEditorMode\(mode\)\}/);
  assert.match(app, /visible=\{isEditorMode\(mode\)\}/);
  assert.match(app, /mode === 'read' \? \([\s\S]*<DocumentBody/);
  assert.match(editor, /data-visible=\{visible \? 'true' : 'false'\}/);
  assert.match(editor, /revealTo === null \|\| !visible/);
  assert.match(css, /\.app-editor\[data-visible='false'\] \{[\s\S]*display: none;/);
});

// ---------------------------------------------------------------------------
// 命令面板（T9d 第一批）
// ---------------------------------------------------------------------------
//
// 这一节的几条都是**跨文件、改坏了不报错**的约定：类名两侧（CSS 与组件）、
// 遮罩的层级、列表能不能滚，以及三处接线。后两条是"读源码当文本" ——
// 本仓没有 `.test.tsx`，这是能给的最强判据（同上面 `data-mode` 那两条）。

const PALETTE_BACKDROP = '.app-palette-backdrop';
const PALETTE_LIST = '.app-palette-list';
const PALETTE_ITEM = '.app-palette-item';

/** 从一份源码里抠出全部某个前缀的类名。 */
function prefixedNames(source: string, prefix: string): Set<string> {
  // 尾随的连字符要丢掉：组件里有 `'app-palette-item-'` / `'app-find-item-'`
  // 这种 id **前缀**，它们不是类名，留着会让两侧的集合对不上。
  return new Set(source.match(new RegExp(`${prefix}[a-z]*(?:-[a-z]+)*`, 'g')) ?? []);
}

/** 面板的类名。 */
function paletteNames(source: string): Set<string> {
  return prefixedNames(source, 'app-palette');
}

/**
 * 只留**代码行**，去掉注释行。
 *
 * ⚠️ 这不是洁癖：本仓的注释是成段的散文，而散文里会提到**我们正在断言的那些
 * 字符串**（比如"写死 `⌘K` 的症状是 Windows 用户看到 macOS 的键位"）。
 * 拿整份源码做**反向**断言时，那句话会把用例弄红 —— 红得没错，只是红在了注释上。
 * `readAppCss()` 去掉 CSS 注释是同一个理由（那边的注释更凶，还会出现 `;`）。
 *
 * 按**行首**判（`//` / `*` / `/*`）而不是逐行剥：本仓的块注释每行都以 ` * ` 起头，
 * 而这个做法不会碰到字符串里的 `//`（URL 那种）。
 */
/**
 * 从源码里取出**所有** `className="..."` 里的类名。
 *
 * ⚠️ 为什么不是一个 `className="name"` 正则：那个写法有两处会误判 ——
 *
 * 1. `className="a b"`（多个类名并列）会被当成"没写"
 * 2. `\bname\b` 在 `app-textarea-x` 上**也匹配** `app-textarea`，
 *    因为 `-` 是词边界 ⇒ 改错一个字母照样绿（这条是突变验证逼出来的）
 *
 * 拆成集合之后两处都没了：类名要么整体在集合里，要么不在。
 */
function classNamesInSource(source: string): Set<string> {
  const names = new Set<string>();
  for (const match of source.matchAll(/className="([^"]*)"/g)) {
    for (const name of (match[1] ?? '').split(/\s+/)) {
      if (name !== '') {
        names.add(name);
      }
    }
  }
  return names;
}

/** 从 CSS 里取出所有类选择器的名字（同样按"整体"比，不用 `\b`）。 */
function classNamesInCss(css: string): Set<string> {
  const names = new Set<string>();
  for (const match of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
    if (match[1] !== undefined) {
      names.add(match[1]);
    }
  }
  return names;
}

function codeOnly(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

test('⚠️ 面板的类名两侧一致：CSS 里有的组件里必须有，组件里用的 CSS 里必须有', () => {
  const inCss = paletteNames(readAppCss());
  const inTsx = paletteNames(readSource('../shell/CommandPalette.tsx'));

  // ① CSS 写了规则而组件里没有这个类 ⇒ 死规则（那条样式从来没生效过）。
  const dead = [...inCss].filter((name) => !inTsx.has(name));
  assert.deepEqual(dead, [], `app.css 里有这些类，但 CommandPalette.tsx 里没有：${dead.join(', ')}`);

  // ② 组件里用了而 CSS 里没有 ⇒ 那一处没有样式。**两个方向都要**：
  //    只验一个方向的话，改名时另一边怎么改都能过。
  const unstyled = [...inTsx].filter((name) => !inCss.has(name));
  assert.deepEqual(
    unstyled,
    [],
    `CommandPalette.tsx 里用了这些类，但 app.css 里没有规则：${unstyled.join(', ')}`,
  );

  // 哨兵：两个集合都非空，否则上面两条是空对空（夹具自检）。
  assert.ok(inCss.size >= 8, `app.css 里解析出的面板类太少了（实得 ${String(inCss.size)} 个）`);
  assert.equal(inTsx.size, inCss.size);
});

test('⚠️ 遮罩必须铺满视口，且盖在图形 Viewer（110）之上', () => {
  const body = ruleBody(readAppCss(), PALETTE_BACKDROP);

  assert.equal(declared(body, 'position'), 'fixed', '不是 fixed 就铺不满视口');
  assert.equal(declared(body, 'inset'), '0', '`inset: 0` 一处漏写就露出一条缝');

  const raw = declared(body, 'z-index');
  const z = Number(raw);
  assert.ok(Number.isFinite(z), `z-index 解析不出数字（实得 ${String(raw)}）`);
  // ⚠️ 这一条钉的是**相对位置**而不是具体数字：面板是用户最后按下的那一下，
  // 被压在别的遮罩下面等于"按了 `Mod+K` 什么都没出现"——不报错，只是没反应。
  assert.ok(z > 110, `面板必须盖在图形 Viewer（110）之上，实得 ${String(z)}`);
  // 反面：也不该高得离谱 —— 层级阶梯上还有别的浮层（设置 20 / 灯箱 100 / Viewer 110）。
  assert.ok(z <= 200, `面板的层级高得离谱了（实得 ${String(z)}），先看一眼层级阶梯`);
});

test('⚠️ 列表要能滚：`overflow-y: auto` 与 `min-height: 0` 缺一不可', () => {
  const css = readAppCss();
  const list = ruleBody(css, PALETTE_LIST);

  assert.equal(declared(list, 'overflow-y'), 'auto', '列表不能滚的话，命令一多就看不到下面的');

  // ⚠️ `min-height: 0` 是**载荷**，不是顺手抄的：flex 子项的默认 `min-height: auto`
  // 不允许它缩到内容高度以下 —— 少了这一条，列表会把面板撑破（面板的
  // `max-height` 形同虚设），于是 `overflow-y: auto` 永远不触发，**而没有任何报错**。
  assert.equal(declared(list, 'min-height'), '0', '少了它，overflow-y: auto 永远不会生效');

  // 列表要有"可滚的余量"：面板自己必须有 max-height，且相对视口算（不是写死的 px）。
  const panel = ruleBody(css, '.app-palette');
  assert.match(
    String(declared(panel, 'max-height')),
    /vh$/,
    '面板的高度上限要相对视口算 —— 写死 px 在窄窗口上会顶出屏幕',
  );
});

test('⚠️ 选中态只由 `aria-selected` 表达（两侧都验）', () => {
  const css = readAppCss();

  // CSS 侧：选中态的规则必须带属性，而不是一个修饰类名。
  assert.ok(
    css.includes(`${PALETTE_ITEM}[aria-selected='true']`),
    '选中态的规则要按 `aria-selected` 选（`app.css` 里没有这条）',
  );

  // 组件侧：那个属性必须真的写上去 —— 不写的话上面那条规则一条都不生效，
  // 而"列表看起来没有高亮"会被当成"样式没写完"。
  const tsx = readSource('../shell/CommandPalette.tsx');
  assert.match(
    tsx,
    /aria-selected=\{index === active\}/,
    'CommandPalette.tsx 没有把选中态写到 aria-selected 上 —— 上面那条 CSS 规则全部失效',
  );

  // 反向：不许另造一个"当前项"的类名 —— 那会让类名与无障碍说的是两件事，
  // 而两者各自看着都对（与三态切换器只用 `aria-pressed` 同一条纪律）。
  assert.equal(
    /app-palette-item--?(active|selected|current)/.test(tsx + css),
    false,
    '选中态另造了一个类名 —— 类名与无障碍会说两件事',
  );
});

test('⚠️ 命令面板的接线三处（本仓没有 `.test.tsx`，这是能给的最强判据）', () => {
  // ⚠️ 一律只看**代码行**：本文件里的断言拿的是源码文本，而注释里会提到
  // 被断言的那些字符串（`codeOnly` 的头注写了这件事）。
  const app = codeOnly(readSource('../app/App.tsx'));

  // ① 面板执行命令与键盘必须走**同一个**函数。各写一份的症状是
  //    "面板里能存、快捷键存不了"（或反过来），而两边都不报错。
  assert.match(app, /runCommand\(command\)/, 'App.tsx 的 onRun 没有走 runCommand');
  assert.match(app, /runCommand\(shortcut\)/, 'App.tsx 的键盘处理器没有走 runCommand');

  // ② 面板开着时全局快捷键要让路 —— 不然用户在搜索框里按 `Mod+S` 会把文档存盘。
  assert.match(
    app,
    /shortcutWhilePaletteOpen\(shortcut\)/,
    'App.tsx 没有让路那道闸 —— 面板里按 Mod+S / Mod+O 会真的生效',
  );

  // ③ 键位提示必须从 `SHORTCUTS` 派生。写死 macOS 键位的症状是 Windows 用户
  //    看到 `⌘K`，而那串字按下去什么都不会发生。
  const toolbar = codeOnly(readSource('../shell/Toolbar.tsx'));
  assert.match(
    toolbar,
    /resolveAccelerator\(currentPlatform\(\), SHORTCUTS\.openPalette\)/,
    'Toolbar.tsx 的提示没有从 SHORTCUTS 派生',
  );
  assert.equal(
    /⌘K|Ctrl\+K/.test(toolbar),
    false,
    'Toolbar.tsx 里出现了写死的键位提示 —— 它在另一个平台上就是错的',
  );
});

// ---------------------------------------------------------------------------
// 查找栏（T9d 第二批）
// ---------------------------------------------------------------------------
//
// 与上一节同一个形状：类名两侧、层级阶梯、列表能不能滚，以及几处接线。
// 这一节的层级那一条**两头都要钉**（在表头之上、在设置面板之下）—— 只钉一头
// 的话，一个 `z-index: 9999` 的改动照样能过。

const FIND_BAR = '.app-find';
const FIND_LIST = '.app-find-list';
const FIND_ITEM = '.app-find-item';

/** 查找栏的类名。 */
function findNames(source: string): Set<string> {
  return prefixedNames(source, 'app-find');
}

test('⚠️ 查找栏的类名两侧一致：CSS 里有的组件里必须有，组件里用的 CSS 里必须有', () => {
  const inCss = findNames(readAppCss());
  const inTsx = findNames(readSource('../shell/FindBar.tsx'));

  const dead = [...inCss].filter((name) => !inTsx.has(name));
  assert.deepEqual(dead, [], `app.css 里有这些类，但 FindBar.tsx 里没有：${dead.join(', ')}`);

  const unstyled = [...inTsx].filter((name) => !inCss.has(name));
  assert.deepEqual(
    unstyled,
    [],
    `FindBar.tsx 里用了这些类，但 app.css 里没有规则：${unstyled.join(', ')}`,
  );

  // 哨兵：两个集合都非空，否则上面两条是空对空（夹具自检）。
  assert.ok(inCss.size >= 8, `app.css 里解析出的查找栏类太少了（实得 ${String(inCss.size)} 个）`);
  assert.equal(inTsx.size, inCss.size);
});

test('⚠️ 查找栏浮在正文之上、浮层之下（层级阶梯那一档，两头都要钉）', () => {
  const body = ruleBody(readAppCss(), FIND_BAR);

  assert.equal(declared(body, 'position'), 'absolute', '不是绝对定位就不会浮在正文之上');
  // `right` 定位 + 固定宽度在窄窗口上会把左边挤出屏幕 —— 宽度必须相对可用宽度算。
  assert.match(
    String(declared(body, 'width')),
    /^min\(/,
    '宽度要写成 `min(…, 相对可用宽度)`，写死 px 在窄窗口上会把输入框挤出屏幕',
  );

  const raw = declared(body, 'z-index');
  const z = Number(raw);
  assert.ok(Number.isFinite(z), `z-index 解析不出数字（实得 ${String(raw)}）`);
  // ⚠️ 下限那一头不是形式主义：表头 sticky 是 1，少了它滚动时表头会盖住查找栏。
  assert.ok(z > 1, `查找栏必须在 sticky 表头（1）之上，实得 ${String(z)}`);
  // 上限：设置面板 20 / 灯箱 100 / Viewer 110 / 命令面板 120 —— 它不该盖住任何一个。
  assert.ok(z < 20, `查找栏不该盖住设置面板（20），实得 ${String(z)}`);
});

test('⚠️ 结果列表要能滚：`overflow-y: auto` 与 `min-height: 0` 缺一不可', () => {
  const css = readAppCss();
  const list = ruleBody(css, FIND_LIST);

  assert.equal(declared(list, 'overflow-y'), 'auto', '列表不能滚的话，第 201 处之后就看不到了');
  // ⚠️ 与命令面板同一条：flex 子项的默认 `min-height: auto` 不允许它缩到内容
  // 高度以下 —— 少了它，`overflow-y: auto` 永远不触发，而没有任何报错。
  assert.equal(declared(list, 'min-height'), '0', '少了它，overflow-y: auto 永远不会生效');

  const bar = ruleBody(css, FIND_BAR);
  assert.match(
    String(declared(bar, 'max-height')),
    /vh$/,
    '面板的高度上限要相对视口算 —— 写死 px 在窄窗口上会顶出屏幕',
  );
});

test('⚠️ 查找栏的选中态只由 `aria-selected` 表达（两侧都验）', () => {
  const css = readAppCss();

  assert.ok(
    css.includes(`${FIND_ITEM}[aria-selected='true']`),
    '选中态的规则要按 `aria-selected` 选（`app.css` 里没有这条）',
  );

  const tsx = readSource('../shell/FindBar.tsx');
  assert.match(
    tsx,
    /aria-selected=\{index === active\}/,
    'FindBar.tsx 没有把选中态写到 aria-selected 上 —— 上面那条 CSS 规则全部失效',
  );

  assert.equal(
    /app-find-item--?(active|selected|current)/.test(tsx + css),
    false,
    '选中态另造了一个类名 —— 类名与无障碍会说两件事',
  );
});

test('⚠️ 查找栏的接线四处（本仓没有 `.test.tsx`，这是能给的最强判据）', () => {
  const app = codeOnly(readSource('../app/App.tsx'));

  // ① 栏只在**阅读态**挂载。少了这道门，编辑态也会挂上一个跳"第几块"的栏，
  //    而编辑态没有正文容器、也没有"块"这个概念。
  assert.match(
    app,
    /\{ready && mode === 'read' \? <FindBar \/> : null\}/,
    'App.tsx 没有按阅读态给查找栏设门',
  );

  // ② 键位走的是与命令面板**同一条** `runCommand`（各写一份的症状是
  //    "面板里能开、快捷键开不了"，而两边都不报错）。
  assert.match(app, /case 'findInDocument':/, 'runCommand 里没有 findInDocument 分支');
  assert.match(app, /openFind\(\);/, 'runCommand 的 findInDocument 分支没有调 openFind');

  // ③ 跳转目标必须递给正文组件，且消费回调必须接上 —— 少任何一半，查找就
  //    只剩"列个表"：点了结果正文不会动，而且**没有任何报错**。
  assert.match(app, /findTarget=\{pendingFindTarget\}/, 'App.tsx 没把跳转目标递给正文');
  assert.match(app, /onFindConsumed=\{consumeFindTarget\}/, 'App.tsx 没接上消费回调');

  // ④ 匹配口径只有一份：组件里不许自己找一遍，也不许自己拼计数文案。
  const bar = codeOnly(readSource('../shell/FindBar.tsx'));
  assert.match(bar, /findResultsOf\(findQuery, blockTexts\)/, 'FindBar 没从 store 的入口取结果');
  assert.match(bar, /findCountLabel\(findQuery, active, results\)/, '计数文案没走纯数据那一份');
  assert.equal(
    /findInBlocks|indexOf\(|new RegExp/.test(bar),
    false,
    'FindBar.tsx 里自己找了一遍 —— 匹配口径只能有一份（在 shell/find.ts）',
  );
});

// ---------------------------------------------------------------------------
// 标签栏（T9d 第三批）
// ---------------------------------------------------------------------------
//
// 与上两节同一个形状：类名两侧、几条"改坏了不报错"的声明、选中态一处表达，
// 以及几处接线。这一节里最值得写的是**横向溢出**那一条 —— 它错了的症状是
// 标签栏自己上下抖，而那看起来像"某个平台上的渲染怪癖"。

const TAB_STRIP = '.app-tabstrip';
const TAB = '.app-tab';
const TAB_LABEL = '.app-tab-label';

/** 标签栏的类名。 */
function tabNames(source: string): Set<string> {
  return prefixedNames(source, 'app-tab');
}

test('⚠️ 标签栏的类名两侧一致：CSS 里有的组件里必须有，组件里用的 CSS 里必须有', () => {
  const inCss = tabNames(readAppCss());
  // ⚠️ 组件这一侧要走 `codeOnly`：`TabStrip.tsx` 的头注里**提到了** `.app-tab-label`
  // （它在解释"视觉上的标签盒子是谁"）。留着头注的话，两个集合会在注释上对上账，
  // 而注释里多写一个不存在的类名就会把用例弄红 —— 红得没错，只是红在了注释上。
  // 上面面板 / 查找栏那两节的组件头注恰好没提自己的类名，所以它们直接读了原文。
  const inTsx = tabNames(codeOnly(readSource('../shell/TabStrip.tsx')));

  const dead = [...inCss].filter((name) => !inTsx.has(name));
  assert.deepEqual(dead, [], `app.css 里有这些类，但 TabStrip.tsx 里没有：${dead.join(', ')}`);

  const unstyled = [...inTsx].filter((name) => !inCss.has(name));
  assert.deepEqual(
    unstyled,
    [],
    `TabStrip.tsx 里用了这些类，但 app.css 里没有规则：${unstyled.join(', ')}`,
  );

  // 哨兵：两个集合都非空，否则上面两条是空对空（夹具自检）。
  assert.ok(inCss.size >= 7, `app.css 里解析出的标签栏类太少了（实得 ${String(inCss.size)} 个）`);
  assert.equal(inTsx.size, inCss.size);
});

test('⚠️ 横向溢出能滚、纵向不滚，且标签不许被压扁', () => {
  const css = readAppCss();
  const strip = ruleBody(css, TAB_STRIP);

  // 十二个标签（`MAX_TABS`）的总宽会超过窗口 —— 不能滚就有一半文件点不到。
  assert.equal(declared(strip, 'overflow-x'), 'auto', '标签排到窗口外之后够不到，而没有任何报错');
  // ⚠️ 纵向那条不是形式主义：按规范一个方向不是 `visible` 时，另一个方向的
  // `visible` 会被算成 `auto`。少了它，那条 1px 下边线在某些字号下会撑出一条
  // **纵向**滚动条 —— 整条标签栏跟着上下动，看起来像渲染怪癖。
  assert.equal(declared(strip, 'overflow-y'), 'hidden', '少了它，标签栏会长出一条纵向滚动条');

  // ⚠️ 高度必须由 `min-height` 兜底而不是 `height` 定死：系统字号变大时
  // 标签文字会长高，写死高度的症状是文字被裁掉半截，而**没有任何报错**。
  assert.equal(declared(strip, 'height'), null, '标签栏的高度不许写死 —— 系统字号变大时文字会被裁掉');
  assert.match(String(declared(strip, 'min-height')), /rem$/, '标签栏要有 `min-height` 兜底');

  // ⚠️ 默认的 `flex-shrink: 1` 会把十二个标签压成十二条"…"，而它们**看起来
  // 仍然是对的**（每条都有边框、都截断了），用户却认不出任何一个文件名。
  const tab = ruleBody(css, TAB);
  assert.match(
    String(declared(tab, 'flex')),
    /^0 0/,
    '标签必须 `flex: 0 0 auto`（不许被压缩）—— 压扁之后每条都是一个省略号',
  );
  // 压缩的那一半：`max-width` 是"能有多宽"的上限，与上面那条一起才构成
  // "宽度随文件名长、但不超过一个上限"。
  assert.match(String(declared(tab, 'max-width')), /rem$/, '标签要有一个宽度上限');
});

test('⚠️ 标签的选中态只由 `aria-selected` 表达（两侧都验）', () => {
  const css = readAppCss();

  // CSS 侧：选中态的规则必须带属性，而不是一个修饰类名。⚠️ 它挂在 **label**
  // 上而不是包裹元素上 —— 视觉上的标签盒子就是那个 label（关闭按钮是它的
  // 兄弟，绝对定位浮在它右端），所以包裹元素根本不需要知道谁选中。
  assert.ok(
    css.includes(`${TAB_LABEL}[aria-selected='true']`),
    '选中态的规则要按 `aria-selected` 选（`app.css` 里没有这条）',
  );

  const tsx = codeOnly(readSource('../shell/TabStrip.tsx'));
  assert.match(
    tsx,
    /aria-selected=\{active\}/,
    'TabStrip.tsx 没有把选中态写到 aria-selected 上 —— 上面那条 CSS 规则全部失效',
  );

  // 反向：不许另造一个"当前标签"的类名。
  assert.equal(
    /app-tab[a-z-]*--?(active|selected|current)/.test(tsx + css),
    false,
    '选中态另造了一个类名 —— 类名与无障碍会说两件事',
  );

  // 反向：也不许在包裹元素上另写一个"选中"的 `data-*` 属性。它与
  // `aria-selected` 是**同一个事实的两个说法**，改一个忘一个的症状是
  // "样式说选中、无障碍说没选中"，而两边各自看着都对。
  const secondTruth = css.match(/\.app-tab[a-z-]*\[data-[a-z-]+/g) ?? [];
  assert.deepEqual(
    secondTruth,
    [],
    `标签的选中态用了 data-* 属性：${secondTruth.join(', ')} —— 选中只能由 aria-selected 一处表达`,
  );
  assert.equal(
    /data-active/.test(tsx),
    false,
    'TabStrip.tsx 在包裹元素上写了 data-active —— 那是选中态的第二个事实',
  );
});

test('⚠️ 标签栏的接线（本仓没有 `.test.tsx`，这是能给的最强判据）', () => {
  const app = codeOnly(readSource('../app/App.tsx'));
  const tsx = codeOnly(readSource('../shell/TabStrip.tsx'));

  // ① 挂在工具栏**下面**、`.app-body` **外面**。放进 `.app-body` 的话它会成为
  //    大纲侧栏的邻居（那一行是 `flex-direction: row`），标签栏就跑到大纲右边
  //    去了 —— 而它看起来仍然"在顶部附近"，不容易发现。
  assert.match(app, /<TabStrip \/>/, 'App.tsx 没有挂标签栏');
  const stripAt = app.indexOf('<TabStrip />');
  const bodyAt = app.indexOf('<div className="app-body">');
  assert.ok(stripAt >= 0 && bodyAt >= 0, '前置自检：App.tsx 里找不到挂载点');
  assert.ok(stripAt < bodyAt, '标签栏挂进了 `.app-body` —— 它必须在外壳那一层');

  // ② 该不该出现由纯数据判（`shell/tabs.ts`，有用例）。组件里自己数一遍的话，
  //    那条规则就成了一条没有机器判据的规则 —— 本仓没有 `.test.tsx`。
  assert.match(tsx, /tabStripVisible\(tabs\)/, 'TabStrip 没有走纯数据那道判据');
  assert.equal(
    /tabs\.length\s*[<>]/.test(tsx),
    false,
    'TabStrip.tsx 里自己数了标签数 —— 判据只能有一份（在 shell/tabs.ts）',
  );

  // ③ 键位提示从 `SHORTCUTS` 派生。写死 `⌘T` 的症状是 Windows 用户看到 macOS
  //    的键位，而那串字按下去什么都不会发生、也不报错（与工具栏、三态切换器同一条）。
  assert.match(
    tsx,
    /resolveAccelerator\(platform, SHORTCUTS\.newTab\)/,
    '新建标签的提示没有从 SHORTCUTS 派生',
  );
  assert.match(
    tsx,
    /resolveAccelerator\(platform, SHORTCUTS\.closeTab\)/,
    '关闭标签的提示没有从 SHORTCUTS 派生',
  );
  assert.equal(/[⌘⌥⇧]/.test(tsx), false, 'TabStrip.tsx 里出现了写死的修饰键符号');

  // ④ 新建走**同一个** store 动作（与工具栏那个按钮同一条）。两处各写一遍
  //    `openViaDialog` 的症状是"工具栏能开、标签栏开不了"，而两边都不报错。
  assert.match(tsx, /openInNewTab\(\)/, '标签栏的新建按钮没走 store 的 openInNewTab');

  // ⑤ 关闭按钮**不因为脏而禁用**。禁用会让用户以为"这个标签关不掉"，而正确的
  //    行为是"能按，按下去告诉你为什么没关"（`store.closeTab` 发一条 `notice`）。
  const closeAt = tsx.indexOf('className="app-tab-close"');
  const newAt = tsx.indexOf('className="app-tab-new"');
  assert.ok(closeAt >= 0 && newAt > closeAt, '前置自检：TabStrip.tsx 里找不到关闭按钮那段');
  assert.equal(
    /disabled/.test(tsx.slice(closeAt, newAt)),
    false,
    '关闭按钮被禁用了 —— 它必须能按（按下去给一句"先保存"的提示）',
  );

  // ⑥ 脏点与脏标记都从纯数据派生（活动标签现算、非活动看自己的字段）。
  assert.match(tsx, /tabDirtyOf\(tab, activePath, activeDirty\)/, '脏标记没走纯数据那一份');
  assert.match(tsx, /isDirty\(document, savedText\)/, '活动标签的脏没有现算');
  assert.match(
    tsx,
    /aria-label=\{tab\.fileName \+ ' — ' \+ tab\.path/,
    '同名文件的标签无障碍名称必须带路径，读屏用户才能区分',
  );
  assert.match(
    tsx,
    /MESSAGE_KEYS\.tabClose, \{ name: tab\.fileName \+ ' — ' \+ tab\.path/,
    '同名文件的关闭按钮无障碍名称必须带路径',
  );
});

// ---------------------------------------------------------------------------
// 查找的当前命中（T9d 第三批）
// ---------------------------------------------------------------------------
//
// 这一节钉的是**跨文件字面量**：属性名与 `::highlight()` 的注册名都在
// `reading/find-paint.ts` 里导出（生产代码用它们建属性 / 注册高亮），而 CSS
// 这一侧只能按字面量写。谁把常量改了名，样式会静默全部失效 —— 高亮照样
// "算得出来"、`CSS.highlights` 里也照样有条目，只是屏幕上什么都不亮。
//
// 与表头属性名（`ALIGN_ATTR` 那一节）、代码块装具属性名同一条纪律。

test('⚠️ 当前命中的两个名字两侧字面一致（改名不许静默失效）', () => {
  const css = readAppCss();

  // ① 整块降级：属性名。
  assert.ok(
    css.includes(`[${FIND_CURRENT_ATTR}]`),
    `app.css 里没有任何规则选中 [${FIND_CURRENT_ATTR}] —— 整块降级会静默失效`,
  );

  // ② 逐字高亮：注册名。CSS 侧写的是 `::highlight(<名字>)`。
  const declared = [...css.matchAll(/::highlight\(([^)]+)\)/g)].map((match) => match[1]);
  assert.ok(
    declared.length > 0,
    `app.css 里没有 ::highlight() 规则 —— 逐字高亮会静默失效（要写 ::highlight(${FIND_HIGHLIGHT_NAME})）`,
  );
  assert.deepEqual(
    [...new Set(declared)],
    [FIND_HIGHLIGHT_NAME],
    `app.css 里的 ::highlight 名字与 find-paint.ts 的 FIND_HIGHLIGHT_NAME 对不上：实得 ${declared.join(', ')}`,
  );
});

test('⚠️ 整块降级的选择器不许带值（值是降级原因，五种里写了四种就没样式）', () => {
  const css = readAppCss();

  // ⚠️ `data-find-current` 的**值**是降级的**原因**（`HighlightFallback` 有五种：
  // `no-api` / `empty` / `missing` / `ambiguous` / `range-miss`）。写死一个值等于
  // 让另外四种降级静默没有样式 —— 而那正是这个属性存在的意义（"为什么这一处
  // 只是整块亮了一下"要在 devtools 里一眼可见）。
  assert.equal(
    new RegExp(`${FIND_CURRENT_ATTR}=`).test(css),
    false,
    '整块高亮的选择器带了值 —— 它的值是降级原因，写死一个值会让另外几种降级没有样式',
  );

  // 逐字那一处只许用 `background-color`：按规范 `::highlight()` 只接受一小撮
  // 属性，`background` 简写不在其中，会被**静默丢掉**。
  const highlight = ruleBody(css, `::highlight(${FIND_HIGHLIGHT_NAME})`);
  assert.ok(declared(highlight, 'background-color') !== null, '逐字高亮必须有 background-color');
  assert.equal(declared(highlight, 'background'), null, '::highlight() 不认 background 简写，会被静默丢掉');
});

// ---------------------------------------------------------------------------
// 差异视图（T9e）
// ---------------------------------------------------------------------------
//
// 与上几节同一个形状：类名两侧、几条"改坏了不报错"的声明、层级阶梯，以及
// 几处接线。这一节里最值得写的是 **`data-kind` 的取值** 那一条 —— 它错了的症状
// 是"加号/减号那一列不出现"，而屏幕上那几行**照样是对的**（内容都在），
// 只是分不出哪行是加的、哪行是删的。

const DIFF_BACKDROP = '.app-diff-backdrop';
const DIFF_BODY = '.app-diff-body';
const DIFF_LINE = '.app-diff-line';

/** 差异视图的类名。 */
function diffNames(source: string): Set<string> {
  return prefixedNames(source, 'app-diff');
}

test('⚠️ 差异视图的类名两侧一致：CSS 里有的组件里必须有，组件里用的 CSS 里必须有', () => {
  const inCss = diffNames(readAppCss());
  // 组件这一侧走 `codeOnly`：头注里会提到 `app.css` 这个文件名（那不是类名，
  // 但它恰好以 `app-` 起头 —— 与标签栏那一节同一条理由）。
  const inTsx = diffNames(codeOnly(readSource('../shell/DiffView.tsx')));

  const dead = [...inCss].filter((name) => !inTsx.has(name));
  assert.deepEqual(dead, [], `app.css 里有这些类，但 DiffView.tsx 里没有：${dead.join(', ')}`);

  const unstyled = [...inTsx].filter((name) => !inCss.has(name));
  assert.deepEqual(
    unstyled,
    [],
    `DiffView.tsx 里用了这些类，但 app.css 里没有规则：${unstyled.join(', ')}`,
  );

  // 哨兵：两个集合都非空，否则上面两条是空对空（夹具自检）。
  assert.ok(inCss.size >= 8, `app.css 里解析出的差异视图类太少了（实得 ${String(inCss.size)} 个）`);
  assert.equal(inTsx.size, inCss.size);
});

test('⚠️ `data-kind` 的取值只许来自 `DIFF_ROW_KINDS`，该有规则的三类都要有', () => {
  const css = readAppCss();

  // ① 三类必须各有自己的规则。少一个 ⇒ 那一类行没有记号也没有底色 ——
  //    而它**照样显示**（内容还在），所以看起来只是"样式没写完"。
  //
  // ⚠️ `equal` **刻意不在这份清单里**：它是"什么都不特殊"的那一档，样式就是
  // 基础规则（`.app-diff-line::before` 的空记号 + 不铺底色）。给它补一条空规则
  // 只会让这份清单看起来更整齐，而那条规则里没有一个字是有用的 —— 与
  // `CLASSES_WITHOUT_STYLE` 那条"两种'没有规则'要分开写清"同一条纪律。
  const MARKED_KINDS = ['add', 'del', SKIP_KIND];
  for (const kind of MARKED_KINDS) {
    assert.ok(
      css.includes(`[data-kind='${kind}']`),
      `app.css 里没有 [data-kind='${kind}'] 的规则 —— 那一类行没有记号`,
    );
  }
  // 清单要跟着 `DIFF_ROW_KINDS` 一起改：加了第五种行而没在这里说清"它怎么画"，
  // 症状是那一类行**长得和上下文一模一样**。
  assert.deepEqual(
    [...DIFF_ROW_KINDS].filter((kind) => !MARKED_KINDS.includes(kind)),
    ['equal'],
    '`DIFF_ROW_KINDS` 变了 —— 这份"哪几类要有自己的规则"的清单要跟着改',
  );

  // ② 反向：CSS 里写的值必须都是合法取值。写错一个字母**不报错、也不匹配**，
  //    症状是"这条规则从来没生效过"（与 `data-mode` 那一条同一条纪律）。
  const used = [...css.matchAll(/\[data-kind='([^']*)'\]/g)]
    .map((match) => match[1])
    .filter((value): value is string => value !== undefined);
  assert.ok(used.length > 0, '前置：app.css 里应当有按 data-kind 选的规则');
  for (const value of used) {
    assert.ok(
      (DIFF_ROW_KINDS as readonly string[]).includes(value),
      `app.css 里写了 data-kind='${value}'，它不是 DIFF_ROW_KINDS 里的取值 —— 这条规则永远不会生效`,
    );
  }

  // ③ 另一半在组件里：属性不写上去，上面那些规则一条都不生效。
  assert.match(
    codeOnly(readSource('../shell/DiffView.tsx')),
    /data-kind=\{row\.kind\}/,
    'DiffView.tsx 没有把行种类写到 data-kind 上 —— 上面那些 CSS 规则全部失效',
  );
});

test('⚠️ 加减号那一列是伪元素，不是字符（从差异里复制出来不该带一堆 +/-）', () => {
  const css = readAppCss();

  // ⚠️ 记号必须由 `::before` 的 `content` 给。渲染成一个真字符的话，
  // 用户从差异里复制一段粘到编辑器里会带上那些 `+` / `-` —— 而那正好是
  // 他最可能做的事（"把 AI 改的那一段抄过来"）。
  assert.match(
    ruleBody(css, `${DIFF_LINE}::before`),
    /content:/,
    '记号必须由 ::before 的 content 给，不能渲染成字符',
  );

  const marks: readonly (readonly [string, string])[] = [
    ['add', '+'],
    ['del', '−'],
  ];
  for (const [kind, mark] of marks) {
    const body = ruleBody(css, `${DIFF_LINE}[data-kind='${kind}']::before`);
    assert.ok(body.includes(`content: '${mark}'`), `${kind} 那一类的记号应当是 ${mark}`);
  }
});

test('⚠️ 遮罩必须铺满视口，且卡在 Viewer（110）与命令面板（120）之间', () => {
  const body = ruleBody(readAppCss(), DIFF_BACKDROP);

  assert.equal(declared(body, 'position'), 'fixed', '不是 fixed 就铺不满视口');
  assert.equal(declared(body, 'inset'), '0', '`inset: 0` 一处漏写就露出一条缝');

  const raw = declared(body, 'z-index');
  const z = Number(raw);
  assert.ok(Number.isFinite(z), `z-index 解析不出数字（实得 ${String(raw)}）`);
  // 下限：它是外壳级的模态浮层，要盖住整个应用（含图形 Viewer 110）。
  assert.ok(z > 110, `差异视图必须盖住图形 Viewer（110），实得 ${String(z)}`);
  // 上限：命令面板是用户**最后**按下的那一下，必须压得住它 ——
  // 压在面板下面等于"按了 `Mod+K`，面板被一个差异视图挡住了"。
  assert.ok(z < 120, `差异视图不该盖住命令面板（120），实得 ${String(z)}`);
});

test('⚠️ 正文区要能滚：`overflow: auto` 与 `min-height: 0` 缺一不可', () => {
  const css = readAppCss();
  const body = ruleBody(css, DIFF_BODY);

  assert.equal(declared(body, 'overflow'), 'auto', '正文区不能滚的话，改动一多就看不到下面的');
  // ⚠️ 与命令面板 / 查找栏同一条：flex 子项的默认 `min-height: auto` 不允许它
  // 缩到内容高度以下 —— 少了它，`overflow: auto` 永远不触发，而没有任何报错。
  assert.equal(declared(body, 'min-height'), '0', '少了它，overflow: auto 永远不会生效');

  const panel = ruleBody(css, '.app-diff-dialog');
  assert.match(
    String(declared(panel, 'max-height')),
    /vh$/,
    '面板的高度上限要相对视口算 —— 写死 px 在窄窗口上会顶出屏幕',
  );
});

test('⚠️ 行要能折行（Markdown 的长行不许把面板撑破）', () => {
  const body = ruleBody(readAppCss(), DIFF_LINE);

  // `pre` 会让长行横向溢出；而横向滚动在 diff 里特别难用（每看一行都要来回拖）。
  assert.equal(declared(body, 'white-space'), 'pre-wrap', '行必须折行');
  // ⚠️ 光有 `pre-wrap` 不够：一段没有任何空格的长串（URL / base64）在 `pre-wrap`
  // 下**仍然**不会折，它会把面板撑破。要的是 `overflow-wrap`。
  assert.notEqual(declared(body, 'overflow-wrap'), null, '没有任何空格的长串会撑破面板');
});

test('⚠️ 差异视图的接线（本仓没有 `.test.tsx`，这是能给的最强判据）', () => {
  const app = codeOnly(readSource('../app/App.tsx'));

  // ① 接线上去了。不挂的话整个差异视图不存在，而"点了查看差异没反应"。
  assert.match(app, /<DiffView \/>/, 'App.tsx 没有挂差异视图');

  // ② App 负责按 `diffOpen` 条件挂载；组件仍按 store 判路径和外部快照是否可用。
  //    这两层各守一条边界，避免启动时创建隐藏的原生 dialog。
  const tsx = codeOnly(readSource('../shell/DiffView.tsx'));
  assert.match(tsx, /external\.diffOpen/, 'DiffView 没有读 store 的展开状态');
  assert.match(tsx, /document\.path !== external\.path/, 'DiffView 没有按路径核对');

  // ③ 三件事都走 store 的动作，组件里不许自己算。
  assert.match(tsx, /acceptExternal/, '没有接上接受');
  assert.match(tsx, /dismissExternal/, '没有接上拒绝');
  assert.match(tsx, /toggleDiff/, '没有接上收起');

  // ④ 「丢弃本地改动」那个按钮**只**由纯数据那一份决定。
  //    组件自己判的话，那条决策就多了一处没有守卫的落点。
  assert.match(tsx, /prompt\?\.forceAccept/, 'DiffView 没有走 promptFor 交回的那一位');
  // T12d2：那一份文案从 `FORCE_ACCEPT_LABEL` 常量改成了 `forceAcceptLabel()` 函数
  //（模块级常量会在 import 那一刻冻住语言，切语言时它永远不会变）。
  // 判据跟着搬（§二十四），盯的还是同一件事：**组件里不许写死那句文案**。
  assert.match(tsx, /forceAcceptLabel\(\)/, 'DiffView 里的按钮文案没有走那一份共享文案');
  assert.equal(
    /丢弃本地改动/.test(tsx),
    false,
    'DiffView.tsx 里写死了那句文案 —— 它必须来自 forceAcceptLabel()（两处措辞迟早分叉）',
  );

  // ⑤ ⚠️ 方向**只有一个**：`before` 是手上这份、`after` 是磁盘那份。
  //
  // 反过来写的话屏幕上每个加减号的含义都翻过来，而两边都"看起来像一份 diff" ——
  // 用户照着一份读反的对照去按按钮。这一条与 `diff.ts` 的 `DIRECTION_NOTE` 是
  // 同一件事的两半：那一半（记号绑在哪一边）在 `diff.test.ts` 里。
  assert.match(
    tsx,
    /diffLines\(document\.text, external\.snapshot\.text\)/,
    'DiffView 的差异方向反了 —— before 必须是手上这份',
  );
});

test('⚠️ 磁盘变更横幅：按钮由 `promptFor` 决定，组件不许自己判', () => {
  const banners = codeOnly(readSource('../shell/Banners.tsx'));

  // ① 判定走纯数据那一份。
  assert.match(banners, /externalPromptOf\(external\)/, 'Banners 没有走 promptFor 那张表');

  // ② ⚠️ 本批最要紧的一条：**有未保存改动时横幅上不能有接受按钮**。
  //    组件必须真的按 `acceptLabel` 是否为空来渲染，而不是无条件渲染一个
  //    （或渲染一个 `disabled` 的 —— 那会让人去猜"为什么点不动"）。
  assert.match(
    banners,
    /change\.acceptLabel === null \? null/,
    'Banners 没有按 acceptLabel 决定要不要渲染接受按钮',
  );

  // ③ 反向：组件里**不许**出现 `verdict`。它一旦读了这个词，就意味着它在自己
  //    判"这一档该给什么"，而那正是要防的那件事（与选中态只由一处表达同一条纪律）。
  assert.equal(
    /\.verdict/.test(banners),
    false,
    'Banners.tsx 读了 verdict —— 决策必须只住在 promptFor 里',
  );
});

test('⚠️ 横幅的四个色调两侧一致（写错一个取值就静默回到默认底色）', () => {
  const css = readAppCss();
  const banners = codeOnly(readSource('../shell/Banners.tsx'));

  // 属性选择器写错值**不报错、也不匹配** —— 症状是那条横幅没有底色、图标没有
  // 颜色，看起来像"样式没写完"（与 `data-mode` 那条同一条纪律）。
  const inCss = new Set(
    [...css.matchAll(/\.app-banner\[data-tone='([^']*)'\]/g)].map((match) => match[1]),
  );
  const inTsx = new Set([...banners.matchAll(/data-tone="([^"]*)"/g)].map((match) => match[1]));

  const dead = [...inCss].filter((tone) => !inTsx.has(tone));
  assert.deepEqual(dead, [], `app.css 里有这些色调，但 Banners.tsx 里没有：${dead.join(', ')}`);

  const unstyled = [...inTsx].filter((tone) => !inCss.has(tone));
  assert.deepEqual(
    unstyled,
    [],
    `Banners.tsx 里用了这些色调，但 app.css 里没有规则：${unstyled.join(', ')}`,
  );

  assert.ok(inCss.size >= 4, `app.css 里解析出的色调太少了（实得 ${String(inCss.size)} 个）`);
  assert.equal(inTsx.size, inCss.size);
});

test('⚠️ 外部变更横幅的接线：两条通路都汇到 `refreshExternal`', () => {
  const app = codeOnly(readSource('../app/App.tsx'));

  // ① 订阅建起来了，而且事件载荷是**一批路径**（去抖窗口内可能攒了好几个）。
  assert.match(app, /onDocumentChanged\(/, 'App.tsx 没有订阅文件变更事件');
  assert.match(app, /for \(const path of paths\)/, '事件载荷是一批路径，必须遍历');

  // ② 监听事件那条通路。
  assert.match(app, /void refreshExternal\(path\)/, '订阅回调没有调 refreshExternal');

  // ③ ⚠️ 第二条通路在 store 里（保存被并发闸门拦下）。两条都走同一个函数 ——
  //    少了它，用户在"拒绝"过一次之后按保存只会得到一句"文件被别的程序改过了"，
  //    而没有任何入口能再看一眼磁盘那一版。
  const store = codeOnly(readSource('../app/store.ts'));
  assert.match(store, /CHANGED_ON_DISK_CODE/, 'store 没有认出闸门那个码');
  assert.match(
    store,
    /await get\(\)\.refreshExternal\(path\)/,
    '保存被闸门拦下之后没有去读一遍磁盘',
  );

  // ④ 那个码的**唯一出处**（文案表与 store 共用它，两处各写一遍字面量会分叉）。
  const save = codeOnly(readSource('../app/save.ts'));
  assert.match(save, /export const CHANGED_ON_DISK_CODE/, '那个码必须是一个导出的常量');
  assert.equal(
    /^\s*file_changed_on_disk:/m.test(save),
    false,
    'save.ts 里还有一处裸字面量当表键 —— 它必须用那个常量',
  );

  // ⑤ ⚠️ 订阅**只建一次**：依赖数组里只能有那个稳定的 store 动作。
  //
  // 多一个会变的值（比如 `document`）就会在每次换文档时重订阅，而 React 在开发
  // 模式下把 effect 跑两遍 —— 叠出来的监听会让同一份变化报两次、横幅闪两下。
  // 这是一条**文本判据**（本仓没有 `.test.tsx`）：它挡的是"顺手把用到的状态都
  // 塞进依赖里"这个习惯，而那个习惯在这里恰好是错的。
  assert.match(app, /\[refreshExternal\],/, '订阅的依赖数组里只能有 refreshExternal 这一项');
});

// ═══════════════════════════════════════════════════════════════════════════
// T12c · 无障碍六项（§6.4）—— 能在 CSS 文本上判定的那几条
//
// §6.4 有六条，其中三条**只能靠真机**（观感 / 400% 缩放的实机确认），
// 在 `docs/04` §2.3 里如实挂着。这里守的是另外几条的机器侧那一半：
//
// | 条目 | 这里守什么 |
// |---|---|
// | 对比度 ≥ 4.5:1 | 令牌层的 20 条相对比在 `pnpm tokens`；**这里**守"CSS 里真的只用登记过的文字色" |
// | 400% 缩放无横滚 | 固定 px 宽度的显式白名单 + 正文容器不许横滚 |
// | 焦点可见 | `outline: none` 的白名单（每条带理由）+ 全局焦点环必须真画出来 |
// | reduced-motion | 那条 `@media` 必须覆盖得住**所有**过渡与动画（含"逃逸口"） |
// | 图表/图片的入口 | 放大按钮的属性名两侧一致，且**不许被藏起来** |
// ═══════════════════════════════════════════════════════════════════════════

test('⚠️ 放大按钮的样式挂在 md-render 导出的属性名上，而且**不许藏起来**', () => {
  // 这颗按钮是键盘用户打开灯箱的**唯一**入口（T12c）。属性名两侧不一致的症状是
  // "样式整条不生效" —— 按钮会以 UA 默认长相出现（读起来像没写完）；
  // 而"藏起来"（hover 才现、或 opacity: 0）的症状更隐蔽：鼠标用户一切正常，
  // 键盘用户 Tab 到一个屏幕上看不见的东西。§6.4 的"焦点可见"那一半就死在这儿。
  const css = readAppCss();
  const selector = `.app-prose figure > [${IMAGE_ZOOM_ATTR}='${IMAGE_ZOOM_OPEN}']`;
  const body = ruleBody(css, selector);

  assert.equal(declared(body, 'opacity'), null, '不许用 `opacity: 0` 把它藏起来');
  assert.equal(declared(body, 'visibility'), null, '不许用 `visibility: hidden` 把它藏起来');
  assert.notEqual(declared(body, 'display'), 'none', '不许 `display: none` 把它藏起来');

  // 悬停反馈：至少要改一样**看得见**的东西。
  //
  // ⚠️ 这里**不能**写成 `body.includes('color:')` —— 突变验证实测出来的：
  // `border-color: …` 里就含子串 `color:`，于是把 `color:` 整条删掉那条断言照样绿。
  // 判据要问"哪条声明"，不是"这个串在不在这儿"（工作约定 6 的同款）。
  const hover = ruleBody(css, `${selector}:hover`);
  const feedback = ['color', 'background', 'border-color', 'text-decoration'].filter(
    (property) => declared(hover, property) !== null,
  );
  assert.ok(feedback.length > 0, '悬停时要有反馈（否则用户不知道它可点）');
});

test('⚠️ CSS 里当**文字色**用的，必须是 md-tokens 里登记过对比度的角色', () => {
  // 对比度那一项在令牌层已经钉死了（`pnpm tokens` 的 20 条 `contrast/*`），但那
  // 只说明"令牌两两相对过得了"。**真正决定屏幕上是什么**的是这里：CSS 把哪个
  // 角色用在了 `color` 上。把 `--mb-color-border`（装饰线，从没做过对比度校验）
  // 当文字色用，令牌层一条都不会红 —— 而字会看不清。
  const css = readAppCss();
  const textRoles = new Set<string>(contrastRequirements.map((req) => req.fg));
  const knownRoles = new Set<string>(Object.keys(themes.light));
  const problems: string[] = [];
  let checked = 0;

  for (const rule of allRules(css)) {
    const value = declared(rule.body, 'color');
    if (value === null) {
      continue;
    }
    for (const matched of value.matchAll(/var\((--mb-color-[a-z0-9-]+)\)/g)) {
      checked += 1;
      const name = matched[1] ?? '';
      const role = roleOfColorVar(name);
      if (role === null || !knownRoles.has(role)) {
        // 拼错的令牌名**不报错**：`var()` 解析不出来 ⇒ 这条声明被丢掉 ⇒ 颜色继承。
        problems.push(`${rule.selector} 用了不存在的令牌 ${name}`);
        continue;
      }
      if (!textRoles.has(role)) {
        problems.push(`${rule.selector} 把装饰角色 ${role} 当文字色用（它没有对比度要求）`);
      }
    }
  }

  assert.equal(problems.length, 0, `文字色必须来自登记过的角色：\n  ${problems.join('\n  ')}`);
  // 夹具自检：扫描器坏掉（比如正则写错）时上面那条会**恒绿**。
  assert.ok(checked >= 20, `前置自检：只扫到 ${checked} 处 color: var(--mb-color-…)，扫描器坏了`);
});

/**
 * 固定 px 宽度的**显式白名单** —— 每一条都要写清理由。
 *
 * 「400% 缩放到 320px 宽没有横向滚动」的根因就是这类声明：版心一旦按 px 钉死，
 * 窗口比它窄时除了横滚没有别的出路。加一条新的固定宽度必须**在这里过一次手**，
 * 而那次过手就是"想清楚它会不会把窄窗口撑破"的唯一时机。
 */
const FIXED_WIDTH_WHITELIST: readonly {
  readonly selector: string;
  readonly property: string;
  readonly value: string;
  readonly why: string;
}[] = [
  {
    selector: ".app-prose mjx-container[jax='SVG'] > svg",
    property: 'min-width',
    value: '1px',
    why: '公式 SVG 的下限：MathJax 的产物在极窄容器里会被算成 0 宽而整个消失。1px 是"别塌成 0"，不是版心宽度。',
  },
];

test('⚠️ 固定 px 宽度必须逐条登记（「320px 宽无横滚」的根因就在这里）', () => {
  const css = readAppCss();
  const problems: string[] = [];
  const used = new Set<string>();
  const keyOf = (selector: string, property: string, value: string): string =>
    `${selector}|${property}|${value}`;

  for (const rule of allRules(css)) {
    for (const property of ['width', 'min-width', 'max-width', 'flex-basis']) {
      const value = declared(rule.body, property);
      // 只盯**固定 px**：`0` / `100%` / `max-content` / `min(…)` 都会跟着容器走。
      // `max(0px, calc(...))` 同样是流式尺寸；里面的 0px 是非负下限，不是版心宽度。
      if (value === null || !/[0-9]+px/.test(value) || /\b(?:calc|min|max|clamp)\(/.test(value)) {
        continue;
      }
      const allowed = FIXED_WIDTH_WHITELIST.some(
        (entry) =>
          entry.selector === rule.selector &&
          entry.property === property &&
          entry.value === value.trim(),
      );
      if (allowed) {
        used.add(keyOf(rule.selector, property, value.trim()));
        continue;
      }
      problems.push(`${rule.selector} { ${property}: ${value} }`);
    }
  }

  assert.equal(
    problems.length,
    0,
    `这些固定 px 宽度没登记过 —— 窄窗口（400% 缩放 ≈ 320px 宽）会横滚：\n  ${problems.join('\n  ')}`,
  );
  // ⚠️ 反向：白名单里过期的条目要自己消失（工作约定 24：手工维护的名单会静默过期）。
  for (const entry of FIXED_WIDTH_WHITELIST) {
    assert.ok(
      used.has(keyOf(entry.selector, entry.property, entry.value)),
      `白名单里这条已经不存在了，删掉它：${entry.selector} { ${entry.property}: ${entry.value} }`,
    );
  }
});

test('⚠️ 正文容器不许横滚、也不许有固定宽度（那是 400% 缩放的兜底）', () => {
  // ⚠️ 选择器要**精确匹配**那一条：`app.css` 里另有一条组合选择器
  // `.app-outline,\n.app-doc-scroll`（滚动条配色），用 `ruleBody` 会先撞上它。
  const scrollers = allRules(readAppCss()).filter((rule) => rule.selector === '.app-doc-scroll');
  assert.equal(scrollers.length, 1, '前置自检：`.app-doc-scroll` 的规则应当只有一条');

  const body = scrollers[0]?.body ?? '';
  const overflowX = declared(body, 'overflow-x');
  assert.ok(overflowX !== null, '前置自检：`.app-doc-scroll` 应当显式写 `overflow-x`');
  assert.equal(
    /^(auto|scroll)$/.test(overflowX ?? ''),
    false,
    `正文容器一旦能横滚，"400% 缩放无横滚"就没了兜底（现在写的是 ${overflowX}）`,
  );
  assert.equal(declared(body, 'width'), null, '正文容器不许写死宽度');
  assert.equal(declared(body, 'min-width'), null, '正文容器不许写死最小宽度');
});

/**
 * `outline: none` 的**显式白名单** —— 每条都要写清"抹掉之后用户靠什么知道焦点在哪"。
 *
 * 一刀切地禁止 `outline: none` 是错的（那两处遮罩确实不该描一圈焦点环），
 * 而放它随便出现更错。所以这里是名单 + 理由：**新加一处就必须在这里过一次手**。
 */
const OUTLINE_NONE_WHITELIST: readonly { readonly selector: string; readonly why: string }[] = [
  {
    selector: "[data-lightbox='open']",
    why: '灯箱遮罩：它是**被程序聚焦**的（`tabindex="-1"`），给整个视口描一圈焦点框只会更乱。',
  },
  {
    selector: "[data-graph-viewer='open']",
    why: 'Viewer 遮罩：同上。',
  },
  {
    selector: '.app-palette-input:focus',
    why: '命令面板输入框：换成一条强调色底边线 —— "焦点在哪"仍然看得见，只是不描外圈。',
  },
  {
    selector: '.app-find-input:focus',
    why: '查找栏输入框：同上，与命令面板同一条口径。',
  },
];

test('⚠️ `outline: none` 只许出现在白名单里，且全局焦点环必须真的画出来', () => {
  const css = readAppCss();
  const found = allRules(css)
    .filter((rule) => /outline\s*:\s*none/.test(rule.body))
    .map((rule) => rule.selector)
    .sort();

  assert.deepEqual(
    found,
    OUTLINE_NONE_WHITELIST.map((entry) => entry.selector).sort(),
    '多一处少一处都要在这里过一次手（§6.4「焦点可见」）',
  );

  // 全局焦点环：它是所有控件的兜底，所以它自己必须是**画出来**的。
  const focusRules = allRules(css).filter((rule) => rule.selector === ':focus-visible');
  assert.equal(focusRules.length, 1, '前置自检：全局 `:focus-visible` 应当只有一条');
  const outline = declared(focusRules[0]?.body ?? '', 'outline');
  assert.ok(outline !== null, '全局 `:focus-visible` 必须写 `outline`');
  assert.notEqual(outline, 'none', '全局焦点环被抹掉了 —— 所有控件的兜底就没了');
  assert.notEqual(declared(focusRules[0]?.body ?? '', 'outline-offset'), null, '焦点环要留出偏移');

  // 抹掉 outline 的两处输入框，必须给了**替代的可见反馈**（不是"抹掉就完事"）。
  for (const selector of ['.app-palette-input:focus', '.app-find-input:focus']) {
    const body = ruleBody(css, selector);
    assert.notEqual(
      declared(body, 'border-bottom-color'),
      null,
      `${selector} 抹了 outline 却没给替代反馈 —— 键盘用户看不出焦点在不在这儿`,
    );
  }
});

test('⚠️ 减少动态效果那条 `@media` 覆盖得住**所有**过渡与动画（含逃逸口）', () => {
  const css = readAppCss();
  const rules = allRules(css);
  const reduced = rules.filter(
    (rule) => rule.atRule !== null && rule.atRule.includes('prefers-reduced-motion: reduce'),
  );
  assert.equal(reduced.length, 1, '前置自检：`prefers-reduced-motion: reduce` 那条应当只有一处');

  const block = reduced[0];
  // 通用选择器：**新加的**过渡会自动落进覆盖面里。写成一串具体选择器的话，
  // 下一个人加一条过渡就漏在外面 —— 而那正是这条判据要防的形态（静默失效）。
  assert.equal(
    (block?.selector ?? '').replace(/\s+/g, ' '),
    '*, *::before, *::after',
    '减少动态效果那条必须用通用选择器，否则新加的过渡会漏在覆盖面外',
  );
  assert.match(declared(block?.body ?? '', 'transition-duration') ?? '', /^0s\s*!important$/, '减少动态效果时占位高度必须同步生效');
  assert.match(declared(block?.body ?? '', 'animation-duration') ?? '', /!important/, '动画时长必须被 `!important` 压住');
  assert.match(
    declared(block?.body ?? '', 'animation-iteration-count') ?? '',
    /!important/,
    '无限循环的动画（骨架屏）必须被压成一次 —— 只改时长的话它照样一直在闪',
  );

  // 逃逸口：`!important` 的过渡/动画只许出现在下面这一处（它本身就是"减少动态效果"
  // 的第二道保险，见 app.css 里那条注）。别处再冒一个出来，就绕过了上面那条 `@media`。
  const ESCAPES_WHITELIST: readonly { readonly selector: string; readonly why: string }[] = [
    {
      selector:
        "[data-graph-viewer='open'][data-graph-reduced-motion='true'], " +
        "[data-graph-viewer='open'][data-graph-reduced-motion='true'] *",
      why: 'Viewer 自己的减少动态效果（由 `graph/viewer.ts` 写在属性上）：与系统偏好是两个触发源，故冗余一份。',
    },
  ];
  const escapes = rules
    .filter(
      (rule) => rule.atRule === null && /(transition|animation)[^;]*!important/.test(rule.body),
    )
    .map((rule) => rule.selector.replace(/\s+/g, ' '))
    .sort();
  assert.deepEqual(
    escapes,
    ESCAPES_WHITELIST.map((entry) => entry.selector).sort(),
    '`!important` 的过渡/动画是绕过 `@media` 的逃逸口，只许留在白名单那一处',
  );
});

// ---------------------------------------------------------------------------
// T12e：环境探测的接线（Linux 中文字体 + 网盘目录轮询降级）
//
// §6.4 那几条之外，本批新增的三处界面：缺字体的横幅、状态栏的轮询项、
// 设置项里的字体状态与同步目录清单。
//
// 本仓没有 `.test.tsx`（见 §1 的说明），所以这一组和上面那几组同款：
// **纯函数那一半在 `shell/environment.test.ts` 里逐条钉死**，这里钉的是
// "组件真的接上了那个纯函数"与"类名两侧一致"——这是能给的最强判据。
// ---------------------------------------------------------------------------

test('⚠️ 字体横幅：显不显示由 `fontNotice` 决定，组件不许自己判 verdict', () => {
  const banners = codeOnly(readSource('../shell/Banners.tsx'));

  // 决策必须在 `shell/environment.ts` 里。组件自己去看 `verdict` 的话，
  // "unknown 不弹横幅"那条反例就只在纯函数那一侧成立 ——
  // 而真正决定用户看见什么的，是这个组件。
  assert.match(banners, /fontNotice\(font\)/, 'Banners.tsx 必须走 fontNotice 决策');
  assert.match(banners, /fontNoticeDismissed/, 'Banners.tsx 必须尊重"关掉"');
  assert.match(banners, /dismissFontNotice/, 'Banners.tsx 必须接上关闭动作');

  assert.equal(
    /\.verdict/.test(banners),
    false,
    'Banners.tsx 不许自己读 verdict —— 那是 fontNotice 的事',
  );
  assert.equal(
    /remedies\.length\s*===\s*0\s*\?\s*null\s*:\s*fontNotice/.test(banners),
    false,
    'Banners.tsx 不许自己编"有没有命令"的另一套判断',
  );

  // ⚠️ **决策算出来了，还得真的画出去**。少了这一条，一个把 `fontNotice`
  // 的结果算出来又永远不渲染的实现也全绿 —— 而用户什么都看不到，
  // 那正是"静默降级"最彻底的长相。（突变验证 M34 逃逸逼出来的。）
  assert.match(
    banners,
    /\{fontBanner === null \? null : \(/,
    '横幅必须挂在 fontBanner 上：改成恒真/恒假都会让它永远显示或永远不显示',
  );
  assert.match(
    banners,
    /data-testid="font-banner"/,
    '横幅要有一个真的画出来的位置',
  );
});

test('⚠️ 字体横幅的安装命令必须真的画出来（不是只把数据传进组件）', () => {
  const banners = codeOnly(readSource('../shell/Banners.tsx'));

  // 少了这一条，一个把 `remedies` 读进来又丢掉的实现也全绿 ——
  // 而用户看到的会是一条"你缺中文字体"却不说怎么装的横幅。
  assert.match(banners, /fontBanner\.remedies\.map\(/, '命令清单要逐条渲染');
  assert.match(banners, /remedy\.manager/, '要画出包管理器名');
  assert.match(banners, /remedy\.command/, '要画出命令行');
  assert.match(banners, /MESSAGE_KEYS\.bannerFontInstallHint/, '要有"照着抄"的那句引导');
  assert.match(banners, /className="app-banner-command"/, '命令要用 .app-banner-command 渲染');
});

test('⚠️ 轮询状态项：类名两侧一致 + 决策函数三处都接上', () => {
  const statusbar = codeOnly(readSource('../shell/StatusBar.tsx'));

  // 三个决策函数各司其职：标签、说明、以及"内置识别被关掉了"那一句。
  assert.match(statusbar, /pollingLabel\(plan\)/, 'StatusBar 要走 pollingLabel');
  assert.match(statusbar, /pollingHint\(plan\)/, 'StatusBar 要走 pollingHint');
  assert.match(statusbar, /builtinOffNote\(plan\)/, 'StatusBar 要走 builtinOffNote');

  // ⚠️ 两处 `return`（有文档 / 没文档）都要画它。抽成组件之后这件事是
  // **结构上**成立的；内联两份的话，改了一处忘了另一处不会有任何症状。
  const mounts = [...statusbar.matchAll(/<PollingItem plan=\{watchPlan\} \/>/g)].length;
  assert.equal(mounts, 2, `PollingItem 该在两处 return 里各挂一次，实际 ${mounts} 次`);

  // 没有降级路径时那一项不出现 —— 判的是 `label`，不是 `plan !== null`。
  // `watchSet` 每次标签变化都会被调用，一个"只要调过就亮"的实现会让状态栏
  // 永远挂着一句"轮询 0"。
  assert.match(statusbar, /if \(label === null \|\| hint === null\)/, '没有降级时该整项不出现');
});

test('⚠️ 设置项：新增的三个类名两侧一致', () => {
  const css = readAppCss();
  const settings = codeOnly(readSource('../shell/Settings.tsx'));

  const inCss = classNamesInCss(css);
  const inTsx = classNamesInSource(settings);

  for (const name of ['app-settings-status', 'app-textarea', 'app-field-hint']) {
    assert.ok(inCss.has(name), `app.css 缺 .${name}`);
    // ⚠️ 按**整体**比，不用 `\b`：`\bapp-textarea\b` 在 `app-textarea-x`
    // 上也成立 ⇒ 改错一个字母照样绿。这一条是突变验证（M38/M39）逼出来的。
    assert.ok(inTsx.has(name), `Settings.tsx 缺 ${name}`);
  }

  // 反方向：设置项里用到的、属于本批新增的那几个类名，CSS 里都得有规则。
  // 少了这一半，一个只在组件里拼个类名、样式压根没写的实现也全绿。
  assert.equal(
    /className="app-textarea-v2"/.test(settings),
    false,
    'Settings.tsx 里不许出现没有样式归宿的新类名',
  );
});

test('⚠️ 浮层视口尺寸不能在 WebView 初始化时变成负数', () => {
  const css = readAppCss();
  const settings = ruleBody(css, '.app-settings');
  const settingsPanel = ruleBody(css, '.app-settings-panel');
  const exportDialog = ruleBody(css, '.app-export-dialog');
  const findBar = ruleBody(css, '.app-find');

  // WKWebView 在窗口初始化或 occluded 过渡时可能短暂报告 0×0 视口。
  // 未夹取的 `calc(100vw/vh - 2rem)` 会把原生浮层送进负几何，随后整个 WebView
  // 被隐藏；这条门禁要把每个常驻浮层的尺寸都钉在非负值上。
  assert.equal(
    declared(settings, 'width'),
    'min(32rem, max(0px, calc(100vw - 2rem)))',
    '设置面板宽度必须夹到 0px 以上',
  );
  const allowedHeights = new Set([
    'max(0px, calc(100vh - 2rem))',
    'min(42rem, max(0px, calc(100vh - 2rem)))',
  ]);
  for (const [name, body] of [
    ['设置面板', settings],
    ['设置面板内容', settingsPanel],
    ['导出面板', exportDialog],
  ] as const) {
    const height = declared(body, 'max-height');
    assert.ok(height !== null && allowedHeights.has(height), `${name}的 max-height 必须夹到 0px 以上`);
  }
  assert.equal(
    declared(settings, 'max-width'),
    'max(0px, calc(100vw - 2rem))',
    '设置面板 max-width 必须夹到 0px 以上',
  );
  assert.equal(
    declared(findBar, 'width'),
    'min(22rem, max(0px, calc(100% - var(--mb-space-3) * 2)))',
    '查找栏宽度必须夹到 0px 以上',
  );

  const dynamicViewportClamps = css.match(/max-height: max\(0px, calc\(100dvh - 2rem\)\)/g) ?? [];
  assert.equal(dynamicViewportClamps.length, 2, '100dvh 的两个设置面板高度都必须夹到 0px 以上');
});

test('⚠️ 原生 modal 只在打开时挂载，避免启动时创建隐藏 top-layer 节点', () => {
  const app = codeOnly(readSource('../app/App.tsx'));
  assert.match(app, /settingsOpen \? \([\s\S]*<Settings open=\{true\}/, '设置 dialog 必须只在打开时挂载');
  assert.match(app, /exportOpen && document !== null \? \([\s\S]*<ExportDialog open=\{true\}/, '导出 dialog 必须只在打开且有文档时挂载');
  assert.match(app, /diffOpen \? <DiffView \/> : null/, '差异 dialog 必须只在打开时挂载');

  for (const [name, source, key] of [
    ['Settings', '../shell/Settings.tsx', 'settings'],
    ['ExportDialog', '../shell/ExportDialog.tsx', 'export'],
    ['DiffView', '../shell/DiffView.tsx', 'diff'],
  ] as const) {
    const tsx = codeOnly(readSource(source));
    assert.match(tsx, new RegExp(`focusStack\\.dismiss\\('${key}'\\)`), `${name} 卸载时必须清理焦点栈`);
  }
});

test('⚠️ 字体状态那一行真的渲染出来了（不是只把 state 读进来）', () => {
  const settings = codeOnly(readSource('../shell/Settings.tsx'));

  // 与 §1 里那条"状态要**可见**"对应：判据不能只盯 store 里那个布尔。
  assert.match(settings, /fontStatusMessage\(font\)/, '设置项要走 fontStatusMessage');
  assert.match(settings, /data-testid="font-status"/, '要有一个真的画出来的位置');
  assert.match(settings, /probeFonts/, '要有"重新检测"的入口');
  assert.match(settings, /setSyncDirs\(/, '同步目录输入框要接上 setSyncDirs');
  assert.match(settings, /MAX_SYNC_DIRS/, '输入框要带上限（与 Rust 侧同一个数）');
});

test('⚠️ 环境探测的接线：设置项 → store → watchSet → 会话', () => {
  const store = codeOnly(readSource('../app/store.ts'));

  // 1. 自定义同步目录**每一次**都要跟着 `watch_set` 下去。少了它，
  //    用户在设置里加的目录对 Rust 侧完全不可见 —— 那个目录会走回
  //    会漏事件的 watcher，而界面上看不出任何异样。
  assert.match(codeOnly(readSource('../app/tabSessions.ts')), /watchSet\(paths, syncDirs\)/, 'watchSet 必须带上 syncDirs');
  assert.match(store, /get\(\)\.preferences\.syncDirs/g, '每个调用点都要传当前清单');

  // 2. 它也要落盘：重启之后还得算同一件事。
  assert.match(codeOnly(readSource('../app/viewPersistence.ts')), /syncDirs: state\.preferences\.syncDirs/, 'viewUpdateOf 要带上它');
  assert.match(store, /normalizeSyncDirs\(session\.view\.syncDirs\)/, '会话里读回来要过一遍规范化');

  // 3. 字体探测的结论进 store，且**不**写成 error（那是一条"出事了"的横幅，
  //    而"没探成"不是出事）。
  assert.match(store, /probeFonts as probeFontsIpc/, 'store 要调 probe_fonts');
  assert.match(store, /void get\(\)\.probeFonts\(\)/, 'bootstrap 要探一次');
});

test('⚠️ 环境探测的三个类名：CSS 里有的组件里必须有，反之亦然', () => {
  const css = readAppCss();
  const banners = codeOnly(readSource('../shell/Banners.tsx'));
  const settings = codeOnly(readSource('../shell/Settings.tsx'));

  const pairs: readonly (readonly [string, string])[] = [
    ['app-banner-commands', banners],
    ['app-banner-manager', banners],
    ['app-banner-command', banners],
    ['app-settings-status', settings],
    ['app-textarea', settings],
    ['app-field-hint', settings],
  ];

  const cssNames = classNamesInCss(css);

  for (const [name, source] of pairs) {
    const inCss = cssNames.has(name);
    const inTsx = classNamesInSource(source).has(name);
    assert.equal(inCss, inTsx, `.${name}：CSS=${String(inCss)} 组件=${String(inTsx)}（两侧必须同时有）`);
  }
});

test('⚠️ 导出面板的交互类名与接线两侧一致', () => {
  const css = readAppCss();
  const dialog = codeOnly(readSource('../shell/ExportDialog.tsx'));
  const toolbar = codeOnly(readSource('../shell/Toolbar.tsx'));
  const app = codeOnly(readSource('../app/App.tsx'));
  const cssNames = classNamesInCss(css);

  for (const name of [
    'app-export-backdrop',
    'app-export-dialog',
    'app-export-head',
    'app-export-options',
    'app-export-progress',
    'app-export-result',
    'app-export-details',
    // P1-06：报告那一层的七个类名。
    'app-export-count',
    'app-export-report',
    'app-export-item',
    'app-export-item-head',
    'app-export-chip',
    'app-export-line',
    'app-export-tech',
    'app-export-footer',
  ]) {
    assert.ok(cssNames.has(name), `app.css 缺 .${name}`);
    assert.ok(classNamesInSource(dialog).has(name), `ExportDialog.tsx 缺 ${name}`);
  }

  assert.match(toolbar, /onExport/, '工具栏必须提供导出入口');
  assert.match(toolbar, /MESSAGE_KEYS\.toolbarExport/, '导出入口必须走本地化文案');
  assert.match(app, /<ExportDialog/, 'App 必须挂载导出面板');
});

test('⚠️ 报告的三档严重度：纯数据层产出什么，CSS 的 `data-severity` 就得有什么', () => {
  // 属性选择器写错一个取值**不报错、也不匹配**（与 `data-tone` / `data-mode` 同款）。
  // 只钉"两侧都出现过 `data-severity` 这个词"是不够的 —— 取值集合对不上时，
  // 那一档会静默退回"跳过"的样子（左边那条竖线是中性灰），看起来像样式没写完。
  const css = readAppCss();
  const dialog = codeOnly(readSource('../shell/ExportDialog.tsx'));

  const inCss = new Set(
    [...css.matchAll(/\.app-export-item\[data-severity='([^']*)'\]/g)].map((match) => match[1] ?? ''),
  );
  // 另一侧**不是**手抄的名单，而是那条纯函数真的产出的严重度集合。
  const produced = exportReportGroups(
    [{ kind: 'math', detail: '这一处' }],
    [
      { src: 'assets/a.png', where: 'body', reason: 'not-found' },
      { src: 'assets/b.woff', where: 'css', reason: 'not-data-uri' },
    ],
  );
  const inData = new Set(produced.map((group) => group.severity));

  // 夹具自检：只有三档都造出来了，下面那条对拍才有意义（否则它只是在比两个小集合）。
  assert.equal(inData.size, 3, `前置自检：夹具只产出了 ${String(inData.size)} 档`);
  assert.deepEqual(
    [...inCss].sort(),
    [...inData].sort(),
    'CSS 的 data-severity 取值与 report.ts 产出的严重度必须一模一样（多一个、少一个都算）',
  );

  // 还要钉住"组件确实把这个值写到了属性上"：少了这一句，CSS 与纯数据层对得再齐，
  // 那个属性也可能压根没被渲染出来。
  assert.match(dialog, /data-severity=\{group\.severity\}/, 'ExportDialog.tsx 要把严重度写进 data-severity');
});
