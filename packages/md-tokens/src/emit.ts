/**
 * 把令牌树扁平化成 CSS 自定义属性与 JSON。
 *
 * 生成物落在 `dist/`，**不要手改** —— 源头永远是 `tokens.ts`。
 *
 * ## 主题块的顺序是有讲究的
 *
 * 目标：显式指定的主题要能压过"跟随系统偏好"。CSS 里这靠**选择器权重 + 源码顺序**
 * 共同决定，很容易写错，所以这里的选择器是刻意设计的：
 *
 * ```text
 * :root                          ← 与主题无关的令牌（字体、字号、间距…）
 * :root                          ← 默认亮色
 * @media (prefers-color-scheme)  ← 系统偏好暗色且**未显式指定**主题时用暗色
 *   :root:where(:not([data-mb-theme]))
 * [data-mb-theme=light]          ← 显式亮色，压过上一条
 * [data-mb-theme=dark]           ← 显式暗色，压过上一条
 * ```
 *
 * 注意"默认亮色"只出现在 `:root` 一个地方。早先的版本把
 * `[data-mb-theme='light']` 也挂在同一个选择器列表里，等于把整套亮色调色板
 * 写了两遍 —— 两份同样的值放在两个地方，早晚有人只改其中一份。
 * 显式亮色由媒体查询之后那个块独家承担。
 *
 * 关键是媒体查询里用了 `:where()`：它把整条选择器的权重降到只剩 `:root`
 * （0,1,0），于是后面两个显式主题块（同为 0,1,0）能靠**源码顺序**赢。
 * 不写 `:where()` 的话媒体查询那条会变成 (0,2,0)，**用户手动切到亮色也会被
 * 系统暗色偏好覆盖** —— 这个 bug 只会出现在"系统暗色 + 手动切亮色"的机器上，
 * 极难被发现。
 */

import {
  fontFeatures,
  fontSizes,
  fontStacks,
  fontWeights,
  headingScale,
  lineHeights,
  measure,
  motion,
  proseRhythm,
  radii,
  spacing,
  themeNames,
  themes,
  typographyRules,
  weightRoles,
} from './tokens.ts';
import type { ThemeName } from './tokens.ts';

const BANNER = [
  '/* 由 packages/md-tokens/src/emit.ts 生成，请勿手改。',
  ' * 源：packages/md-tokens/src/tokens.ts',
  ' * 重新生成：pnpm tokens',
  ' */',
].join('\n');

const camelToKebab = (name: string): string =>
  name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function declarations(entries: readonly (readonly [string, string])[]): string {
  const width = Math.max(...entries.map(([key]) => key.length));
  return entries
    .map(([key, value]) => `  ${`${key}:`.padEnd(width + 1)} ${value};`)
    .join('\n');
}

/** 与主题无关的令牌。 */
function baseDeclarations(): string {
  const fonts = Object.entries(fontStacks).map(
    ([name, stack]) => [`--mb-font-${camelToKebab(name)}`, stack.css] as const,
  );

  const sizes = Object.entries(fontSizes).map(
    ([name, token]) => [`--mb-text-${name}`, token.rem] as const,
  );

  // 标题走一层别名，把"哪个标题用哪个字号"这层映射留在 CSS 里可见。
  const headings = Object.entries(headingScale).map(
    ([heading, sizeName]) => [`--mb-text-${heading}`, `var(--mb-text-${sizeName})`] as const,
  );

  const leadings = Object.entries(lineHeights).map(
    ([name, token]) => [`--mb-leading-${camelToKebab(name)}`, String(token.value)] as const,
  );

  const weights = [
    ...Object.entries(fontWeights).map(
      ([name, value]) => [`--mb-weight-${camelToKebab(name)}`, String(value)] as const,
    ),
    ...Object.entries(weightRoles).map(
      ([role, weightName]) => [`--mb-weight-${camelToKebab(role)}`, `var(--mb-weight-${weightName})`] as const,
    ),
  ];

  const measures = Object.entries(measure).map(
    ([name, token]) => [`--mb-measure-${camelToKebab(name)}`, token.value] as const,
  );

  const rhythm = [
    ['--mb-prose-para-gap', `${proseRhythm.paraGapEm}em`],
    ['--mb-prose-item-gap', `${proseRhythm.itemGapEm}em`],
    ['--mb-prose-block-gap', `${proseRhythm.blockGapEm}em`],
  ] as const;

  const features = Object.entries(fontFeatures).map(
    ([name, value]) => [`--mb-font-features-${camelToKebab(name)}`, value] as const,
  );

  const rules = [
    ['--mb-line-break', typographyRules.lineBreak],
    ['--mb-overflow-wrap', typographyRules.overflowWrap],
    ['--mb-word-break', typographyRules.wordBreak],
    ['--mb-text-wrap-heading', typographyRules.textWrapHeading],
    ['--mb-text-wrap-prose', typographyRules.textWrapProse],
  ] as const;

  const spaces = Object.entries(spacing).map(
    ([step, value]) => [`--mb-space-${step}`, value] as const,
  );

  const radius = Object.entries(radii).map(
    ([name, value]) => [`--mb-radius-${camelToKebab(name)}`, value] as const,
  );

  const animation = Object.entries(motion).map(
    ([name, value]) => [`--mb-motion-${camelToKebab(name)}`, value] as const,
  );

  return declarations([
    ...fonts,
    ...sizes,
    ...headings,
    ...leadings,
    ...weights,
    ...measures,
    ...rhythm,
    ...features,
    ...rules,
    ...spaces,
    ...radius,
    ...animation,
  ]);
}

/** 某个主题的调色板声明。 */
function paletteDeclarations(theme: ThemeName): string {
  const palette = themes[theme];
  const entries = Object.entries(palette).map(
    ([role, value]) => [`--mb-color-${camelToKebab(role)}`, value] as const,
  );
  // `color-scheme` 让滚动条、表单控件这些原生部件也跟着切换明暗。
  return declarations([['color-scheme', theme], ...entries]);
}

/** 生成 `tokens.css` 全文。 */
export function emitCss(): string {
  const light = paletteDeclarations('light');
  const dark = paletteDeclarations('dark');

  return `${BANNER}

/* ── 与主题无关的令牌 ───────────────────────────────────────────── */
:root {
${baseDeclarations()}
}

/* ── 默认亮色 ─────────────────────────────────────────────────────
 * 只用 :root 承载默认值（权重 0,1,0）。**不要**在这里再挂一个
 * [data-mb-theme='light'] —— 那会和下面的显式主题块重复一整套调色板，
 * 而两份同样的值放在两个地方，迟早会有人只改其中一份。
 * 显式亮色的职责由下面媒体查询之后的那个块独家承担。
 */
:root {
${light}
}

/* ── 跟随系统偏好（仅在未显式指定主题时生效）──────────────────────
 * :where() 把选择器权重压到 0，好让下面两个显式主题块能靠源码顺序覆盖它。
 * 去掉那里的 :where() 会导致「系统暗色 + 手动切亮色」被系统偏好压回去，
 * 而且只在深色系统的机器上复现。
 */
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-mb-theme])) {
${dark
  .split('\n')
  .map((line) => `  ${line}`)
  .join('\n')}
  }
}

/* ── 显式主题（优先级高于系统偏好，必须排在媒体查询之后）───────── */
[data-mb-theme='light'] {
${light}
}

[data-mb-theme='dark'] {
${dark}
}
`;
}

/** 生成 `tokens.json` 全文。给需要在 JS 里读数值的消费方用。 */
export function emitJson(): string {
  const payload = {
    $comment:
      '由 packages/md-tokens/src/emit.ts 生成，请勿手改。源：packages/md-tokens/src/tokens.ts',
    fontStacks,
    fontSizes,
    headingScale,
    fontWeights,
    weightRoles,
    lineHeights,
    measure,
    proseRhythm,
    typographyRules,
    fontFeatures,
    spacing,
    radii,
    motion,
    themes,
    themeNames,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}
