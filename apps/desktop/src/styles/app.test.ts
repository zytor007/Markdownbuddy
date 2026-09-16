/**
 * 代码块装具的**样式契约**。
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
 * 4. **属性名的两侧**：属性名是 `chrome.ts` 导出的常量（生产代码用它们建节点），
 *    CSS 按字面量选。谁把常量改了名，样式会**静默全部失效** —— 那块代码照样能跑，
 *    只是没有标签、没有按钮样式、没有折叠。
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

import {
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
} from '@markdownbuddy/md-render';

/**
 * 读 `app.css` 的原文，并**去掉注释**。
 *
 * ⚠️ 路径必须过 `fileURLToPath(import.meta.url)`：本仓库的根目录含非 ASCII 字符
 * （`2026无限玩家/…`），`new URL(...).pathname` 给出的会是百分号转义过的路径，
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
