/**
 * 令牌与规范的测试。
 *
 * 跑法：`node --test src/tokens.test.ts`（**不需要任何构建步骤**）。
 *
 * 这里测的不是"函数返回了预期值"，而是**排版规范本身**。所以失败信息写得像
 * 一条评审意见，而不是一句 `expected X to equal Y` —— 将来看到红灯的人
 * 应该立刻明白自己破坏的是哪条可读性规则、为什么那条规则存在。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { emitCss, emitJson } from './emit.ts';
import { emitSpecimen } from './specimen.ts';
import {
  contrastRequirements,
  decorativeRoles,
  fontSizes,
  fontStacks,
  fontWeights,
  headingScale,
  lineHeights,
  measure,
  themeNames,
  themes,
  weightRoles,
} from './tokens.ts';
import { contrastRatio, colorOf, failures, relativeLuminance, runChecks } from './validate.ts';

// ─────────────────────────────────────────────────────────────────────────────
// 对比度算法本身
// ─────────────────────────────────────────────────────────────────────────────

test('contrast: 极值符合 WCAG 定义', () => {
  assert.equal(contrastRatio('#ffffff', '#000000'), 21, '黑白对比度必须是 21:1');
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1, '同色对比度必须是 1:1');
  assert.equal(
    contrastRatio('#1b1b1f', '#ffffff'),
    contrastRatio('#ffffff', '#1b1b1f'),
    '对比度必须与顺序无关',
  );
});

test('contrast: 相对亮度边界正确', () => {
  assert.equal(relativeLuminance('#000000'), 0);
  assert.equal(relativeLuminance('#ffffff'), 1);
});

test('contrast: 复现 WCAG 的经典边界值', () => {
  // #767676 是"在白底上刚好达到 4.5:1 的最浅灰色"——这是无障碍领域流传很广的
  // 参考值。用它来校准实现：如果哪天把 sRGB 线性化写错了，这条会立刻炸。
  assert.ok(
    contrastRatio('#767676', '#ffffff') >= 4.5,
    `#767676 应当刚好达到 4.5:1，实得 ${contrastRatio('#767676', '#ffffff')}`,
  );
  assert.ok(
    contrastRatio('#888888', '#ffffff') < 4.5,
    `#888888 应当达不到 4.5:1，实得 ${contrastRatio('#888888', '#ffffff')}`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 规范检查
// ─────────────────────────────────────────────────────────────────────────────

test('规范: 所有排版检查全部通过', () => {
  const bad = failures();
  const report = bad.map((f) => `  ✗ ${f.name}\n    ${f.detail}`).join('\n');
  assert.equal(bad.length, 0, `以下排版规范未通过：\n${report}`);
});

test('规范: 检查项数量足够，没被误删', () => {
  // 有人删掉一整类检查时，上面那条"全部通过"会变得毫无意义地绿。
  // 这里锁住下限，逼他面对"你确定要删掉这类检查吗"。
  const total = runChecks().length;
  assert.ok(total >= 30, `只剩 ${total} 项检查，应该至少有 30 项`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 红线 5：中英混排西文在前
// ─────────────────────────────────────────────────────────────────────────────

test('红线: 每个字体栈里西文都排在中文之前', () => {
  for (const [name, stack] of Object.entries(fontStacks)) {
    assert.ok(stack.latin.length > 0, `${name}: 必须至少有西文字体`);
    assert.ok(stack.cjk.length > 0, `${name}: 必须至少有中文字体`);

    const firstCjk = stack.css.indexOf(stack.cjk[0] ?? '\u0000');
    for (const face of stack.latin) {
      assert.ok(
        stack.css.indexOf(face) < firstCjk,
        `${name}: "${face}" 排在了中文字体之后 —— 英文会被中文字体渲染，` +
          '字宽、字重、字距全部对不上',
      );
    }

    assert.ok(
      stack.css.endsWith(stack.generic),
      `${name}: 兜底族 "${stack.generic}" 必须在最后，否则它后面的候选永远轮不到`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 红线 7：正文字重不低于 400
// ─────────────────────────────────────────────────────────────────────────────

test('红线: 正文字重不低于 400', () => {
  const prose = fontWeights[weightRoles.prose];
  assert.ok(
    prose >= 400,
    `正文字重是 ${prose}。Windows 的 ClearType 会把细字重渲染得发虚、笔画断裂；` +
      '而 `-webkit-font-smoothing` 在 Windows 上无效，没有补救手段。',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 字号与层级
// ─────────────────────────────────────────────────────────────────────────────

test('字号: 正文下限不低于 16px', () => {
  assert.ok(fontSizes.base.px >= 16, `正文下限是 ${fontSizes.base.px}px`);
  assert.ok(fontSizes.prose.px >= fontSizes.base.px, '长文正文不该小于正文下限');
});

test('字号: h1–h6 严格递减', () => {
  const order = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
  for (let i = 1; i < order.length; i += 1) {
    const prev = fontSizes[headingScale[order[i - 1] ?? 'h1']].px;
    const curr = fontSizes[headingScale[order[i] ?? 'h6']].px;
    assert.ok(curr < prev, `${order[i]} (${curr}px) 必须小于 ${order[i - 1]} (${prev}px)`);
  }
});

test('字号: rem 换算与 px 一致', () => {
  for (const token of Object.values(fontSizes)) {
    assert.equal(
      Number.parseFloat(token.rem) * 16,
      token.px,
      `${token.name}: ${token.rem} 与 ${token.px}px 不一致 —— 有人手改了其中一边`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 行高与测量宽度
// ─────────────────────────────────────────────────────────────────────────────

test('行高: 中文比西文松', () => {
  assert.ok(
    lineHeights.cjk.value > lineHeights.latin.value,
    `中文 ${lineHeights.cjk.value} 不高于西文 ${lineHeights.latin.value}。` +
      '汉字是满方格、没有升部降部，行距必须更松才不会看着挤。',
  );
});

test('测量宽度: 中文口径按"每行几个汉字"算', () => {
  // 一个汉字正好 1em，所以 rem 数除以正文字号的 rem 数就是每行汉字数。
  const perLine = measure.cjk.amount / (fontSizes.prose.px / 16);
  assert.ok(
    perLine >= 30 && perLine <= 50,
    `每行 ${perLine.toFixed(2)} 个汉字，跑出了 30–50 的可读区间`,
  );
});

test('测量宽度: 西文口径按字符数算，且不等于中文口径', () => {
  assert.ok(measure.latin.amount >= 45 && measure.latin.amount <= 75);
  assert.notEqual(measure.latin.unit, measure.cjk.unit, '两种口径的单位不该相同');
});

// ─────────────────────────────────────────────────────────────────────────────
// 主题
// ─────────────────────────────────────────────────────────────────────────────

test('主题: 明暗两套角色一一对应', () => {
  const light = Object.keys(themes.light).sort();
  const dark = Object.keys(themes.dark).sort();
  assert.deepEqual(dark, light, '缺了角色的话，切主题会有一块颜色不跟着变');
});

test('主题: colorOf 按角色取色', () => {
  assert.equal(colorOf('light', 'bg'), themes.light.bg);
  assert.equal(colorOf('dark', 'accent'), themes.dark.accent);
  assert.equal(themeNames.length, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// 生成物
// ─────────────────────────────────────────────────────────────────────────────

test('生成: 同样的输入必须产出同样的字节', () => {
  // 生成物一旦不确定，CI 的"产物是否与源码同步"这类检查就没法做。
  assert.equal(emitCss(), emitCss());
  assert.equal(emitJson(), emitJson());
});

test('生成: CSS 大括号平衡', () => {
  const css = emitCss();
  const open = (css.match(/\{/g) ?? []).length;
  const close = (css.match(/\}/g) ?? []).length;
  assert.equal(open, close, `生成了不平衡的大括号：${open} 个 { vs ${close} 个 }`);
});

test('生成: 所有 var() 引用的变量都有定义', () => {
  const css = emitCss();

  const defined = new Set(
    [...css.matchAll(/^\s*(--mb-[a-z0-9-]+)\s*:/gm)].map((m) => m[1] ?? ''),
  );
  const referenced = [...css.matchAll(/var\((--mb-[a-z0-9-]+)/g)].map((m) => m[1] ?? '');

  const dangling = [...new Set(referenced)].filter((name) => !defined.has(name));

  assert.deepEqual(
    dangling,
    [],
    `这些变量被引用但从未定义：${dangling.join(', ')}。` +
      '（`--mb-text-h1: var(--mb-text-3xl)` 这类标题别名最容易踩到）',
  );
});

test('生成: 媒体查询里用 :where() 压低权重', () => {
  // 这是"系统暗色 + 用户手动切亮色"场景的唯一保障。
  // 去掉 `:where()` 会让媒体查询的选择器变成 (0,2,0)，压过显式主题的 (0,1,0)，
  // 于是用户根本切不回亮色 —— 而且只在暗色系统的机器上能复现。
  const css = emitCss();
  assert.match(
    css,
    /@media \(prefers-color-scheme: dark\) \{\s*:root:where\(:not\(\[data-mb-theme\]\)\)/,
    '跟随系统偏好的那条选择器必须用 :where() 把权重压到与显式主题同级',
  );
});

test('生成: 显式主题块排在媒体查询之后', () => {
  const css = emitCss();
  const media = css.indexOf('@media (prefers-color-scheme: dark)');
  const explicitDark = css.lastIndexOf("[data-mb-theme='dark']");
  assert.ok(media >= 0 && explicitDark > media, '显式暗色块必须排在媒体查询之后才能覆盖它');
});

test('生成: CSS 里带上了关键令牌', () => {
  const css = emitCss();
  for (const needle of [
    '--mb-font-sans:',
    '--mb-text-base:',
    '--mb-leading-cjk:',
    '--mb-measure-cjk:',
    '--mb-prose-para-gap:',
    '--mb-font-features-cjk:',
    '--mb-line-break:',
    '--mb-color-bg:',
  ]) {
    assert.ok(css.includes(needle), `生成的 CSS 里缺少 ${needle}`);
  }

  // `declarations()` 会对齐冒号，所以这里必须容忍多个空格。
  assert.match(css, /color-scheme:\s+light/, '原生部件（滚动条/表单）需要 color-scheme 才会跟着切换');
  assert.match(css, /color-scheme:\s+dark/);

  assert.ok(css.includes('"palt" 1'), '中文标点压缩 (palt) 是中文排版的关键，不能丢');
});

test('生成: JSON 可解析且保留嵌套结构', () => {
  const parsed: unknown = JSON.parse(emitJson());
  assert.equal(typeof parsed, 'object');

  const tokens = parsed as {
    fontStacks: { sans: { latin: string[]; cjk: string[]; generic: string } };
    themes: { light: { bg: string }; dark: { bg: string } };
    fontSizes: { base: { px: number } };
  };

  assert.equal(tokens.themes.light.bg, themes.light.bg);
  assert.equal(tokens.themes.dark.bg, themes.dark.bg);
  assert.equal(tokens.fontSizes.base.px, 16);
  assert.ok(tokens.fontStacks.sans.latin.length > 0);
  assert.ok(tokens.fontStacks.sans.cjk.length > 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// 生成物里不许有"体系外的颜色"
// ─────────────────────────────────────────────────────────────────────────────

test('生成: 产物里不允许出现调色板之外的十六进制色', () => {
  // 这条的来历：样张里曾有一个 `.tag--bad { background: #fee2e2; color: #991b1b }`。
  // 那两个值不在 tokens.ts 里，所以既不随主题切换（暗色下是一片刺眼的浅红），
  // 也不参与任何对比度检查 —— 是令牌体系里的一块飞地。
  //
  // 有了这条检查，任何"顺手写个颜色"的做法都会在 CI 当场红灯。
  // 颜色必须先进 themes，再从 `var(--mb-color-…)` 引用。
  const paletteHexes = new Set(
    themeNames.flatMap((theme) => Object.values(themes[theme])).map((hex) => hex.toLowerCase()),
  );

  const offenders: string[] = [];
  for (const [label, text] of [
    ['tokens.css', emitCss()],
    ['specimen.html', emitSpecimen()],
  ] as const) {
    for (const match of text.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      const hex = match[0].toLowerCase();
      if (!paletteHexes.has(hex)) {
        offenders.push(`${label}: ${hex}`);
      }
    }
  }

  assert.deepEqual(
    [...new Set(offenders)],
    [],
    `这些颜色不在调色板里：${[...new Set(offenders)].join(', ')}。` +
      '把它们加进 tokens.ts 的 themes，然后用 var(--mb-color-…) 引用。',
  );
});

test('生成: 调色板里的颜色全部是 6 位十六进制', () => {
  // 8 位带 alpha 或 3 位简写会让对比度计算变得含糊，而上面那条"体系外颜色"
  // 检查是按字符串精确比对的 —— 两边口径必须一致。
  for (const theme of themeNames) {
    for (const [role, value] of Object.entries(themes[theme])) {
      assert.match(value, /^#[0-9a-f]{6}$/, `${theme}.${role}=${value} 不是 6 位小写十六进制`);
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 主题块的组织方式
// ─────────────────────────────────────────────────────────────────────────────

test('生成: 亮色调色板只写一遍，不重复', () => {
  // 早先的版本是 `:root, [data-mb-theme='light']` 一份、媒体查询之后
  // 又一份 `[data-mb-theme='light']`，同一套值写了两处。
  // 两份同样的值放在两个地方，迟早有人只改其中一份。
  const css = emitCss();

  const lightBlocks = [...css.matchAll(/\[data-mb-theme='light'\]\s*\{/g)].length;
  assert.equal(lightBlocks, 1, `[data-mb-theme='light'] 出现了 ${lightBlocks} 次，应当只有 1 次`);

  const darkBlocks = [...css.matchAll(/\[data-mb-theme='dark'\]\s*\{/g)].length;
  assert.equal(darkBlocks, 1, `[data-mb-theme='dark'] 出现了 ${darkBlocks} 次，应当只有 1 次`);

  // 默认亮色靠无属性的 :root 承载，两个裸 :root 块（基础令牌 + 亮色）。
  const rootBlocks = [...css.matchAll(/^:root\s*\{/gm)].length;
  assert.equal(rootBlocks, 2, `裸 :root 块应当有 2 个（基础令牌 + 默认亮色），实得 ${rootBlocks}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 状态色
// ─────────────────────────────────────────────────────────────────────────────

test('状态色: 明暗两套都齐，且都登记了对比度要求', () => {
  for (const theme of themeNames) {
    for (const role of ['danger', 'dangerBg', 'warning', 'warningBg', 'success', 'successBg']) {
      assert.ok(role in themes[theme], `${theme} 主题缺少状态色 ${role}`);
    }
    for (const role of ['danger', 'warning', 'success']) {
      const requirement = contrastRequirements.find((r) => r.theme === theme && r.fg === role);
      assert.ok(
        requirement !== undefined,
        `${theme}.${role} 没有登记对比度要求 —— 状态提示条是文字，必须过 WCAG AA`,
      );
    }
  }
});

test('状态色: 底色属于装饰角色，文字色不属于', () => {
  // 状态底色的作用是垫在文字下面，它们自己不该被当成文字色登记要求；
  // 反过来，danger/warning/success 是文字色，绝不能进装饰名单 ——
  // 进去就等于豁免了对比度检查。
  for (const bg of ['dangerBg', 'warningBg', 'successBg'] as const) {
    assert.ok(decorativeRoles.includes(bg), `${bg} 应当登记为装饰角色`);
  }
  for (const fg of ['danger', 'warning', 'success'] as const) {
    assert.ok(!decorativeRoles.includes(fg), `${fg} 是文字色，不能进 decorativeRoles`);
  }
});

test('护栏: 每个文字角色都必须在两个主题下登记对比度要求', () => {
  // 与 validate.ts 的 checkTextRolesRegistered 同一个不变量，这里再钉一次：
  // 将来有人加了新颜色又把它塞进 decorativeRoles 来绕过检查，这条会提醒他
  // 那是个需要解释的决定。
  const decorative = new Set<string>(decorativeRoles);
  for (const theme of themeNames) {
    const registered = new Set<string>(
      contrastRequirements.filter((r) => r.theme === theme).map((r) => String(r.fg)),
    );
    const textRoles = Object.keys(themes[theme]).filter((role) => !decorative.has(role));
    const missing = textRoles.filter((role) => !registered.has(role));
    assert.deepEqual(missing, [], `${theme} 下这些文字角色没登记对比度要求：${missing.join(', ')}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 样张
// ─────────────────────────────────────────────────────────────────────────────

test('样张: 数字列表头也右对齐', () => {
  // 通用规则 `th, td { text-align: left }` 会安静地盖住它 —— 只有在真实浏览器里
  // 量过才会发现表头停在列左边、数字停在列右边。这条把修好的状态钉住。
  const html = emitSpecimen();
  assert.match(
    html,
    /th\.num\s*\{[^}]*text-align:\s*right/,
    'th.num 必须右对齐，否则数值列的列名和数字会分居两端',
  );
  assert.match(html, /td\.num\s*\{[^}]*text-align:\s*right/, 'td.num 必须右对齐');
});

test('样张: 是单文件，令牌 CSS 已内联', () => {
  const html = emitSpecimen();
  // 双击就能开、能直接发出去 —— 不该依赖旁边的 dist/tokens.css。
  assert.ok(html.includes('<style>'), '样张必须自带样式');
  assert.ok(!html.includes('<link'), '样张不该外链任何样式表');
  assert.ok(html.includes('--mb-leading-cjk:'), '令牌 CSS 必须内联进样张');
  assert.match(html, /^<!doctype html>/, '样张应以 doctype 开头');
});
