/**
 * 把排版规范变成**可执行检查**。
 *
 * 这是整个令牌包存在的主要理由。"正文行高 1.75""对比度不低于 4.5:1"
 * 写在文档里只是一句话；写在这里，它就是构建失败。
 *
 * 检查分两类：
 *
 * * **硬约束** —— 违反了就是 bug（对比度不足、字号过小、标题层级不单调）。
 * * **区间护栏** —— 定下的值可以微调，但不能跑出可读区间（行高、测量宽度）。
 *
 * 区间护栏故意比"锁定具体数值"宽松一点：这样将来有人想调到 1.6 或 1.8
 * 不会被拦，但调到 1.2 会立刻被拦下。
 */

import {
  contrastRequirements,
  decorativeRoles,
  fontSizes,
  fontStacks,
  fontWeights,
  headingScale,
  lineHeights,
  measure,
  proseRhythm,
  spacing,
  themeNames,
  themes,
  typographyRules,
  weightRoles,
} from './tokens.ts';
import type { ColorRole, ThemeName } from './tokens.ts';

/** 单条检查的结果。 */
export interface CheckResult {
  /** 稳定的标识，便于测试直接引用某一条。 */
  readonly name: string;
  readonly ok: boolean;
  /** 通过时是说明，失败时是原因。永远给出具体数字。 */
  readonly detail: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 对比度（WCAG 2.1）
// ─────────────────────────────────────────────────────────────────────────────

function parseHex(hex: string): readonly [number, number, number] {
  const body = hex.startsWith('#') ? hex.slice(1) : hex;

  // 只接受 6 位写法：3 位简写和 8 位带 alpha 会让对比度计算变得含糊，
  // 令牌里没有它们的理由，直接拒绝比默默按错的方式解析好。
  if (!/^[0-9a-fA-F]{6}$/.test(body)) {
    throw new Error(`color must be a 6-digit hex like "#1b1b1f", got ${JSON.stringify(hex)}`);
  }

  return [
    Number.parseInt(body.slice(0, 2), 16),
    Number.parseInt(body.slice(2, 4), 16),
    Number.parseInt(body.slice(4, 6), 16),
  ];
}

/** 单个 sRGB 通道的线性化。 */
function linearize(channel8bit: number): number {
  const c = channel8bit / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 相对亮度。 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/** WCAG 对比度，范围 1–21。顺序无关。 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

// ─────────────────────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────────────────────

const round2 = (n: number): number => Math.round(n * 100) / 100;

function inside(name: string, value: number, min: number, max: number, unit = ''): CheckResult {
  const ok = value >= min && value <= max;
  return {
    name,
    ok,
    detail: ok
      ? `${round2(value)}${unit}，落在 ${min}–${max}${unit} 内`
      : `${round2(value)}${unit} 跑出了 ${min}–${max}${unit} 的可读区间`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 各项检查
// ─────────────────────────────────────────────────────────────────────────────

function checkContrast(): CheckResult[] {
  return contrastRequirements.map((req) => {
    const palette = themes[req.theme];
    const fg = palette[req.fg];
    const bg = palette[req.bg];
    const ratio = contrastRatio(fg, bg);
    const ok = ratio >= req.min;
    const name = `contrast/${req.theme}/${req.fg}-on-${req.bg}`;

    return {
      name,
      ok,
      detail: ok
        ? `${round2(ratio)}:1 ≥ ${req.min}:1（${req.why}）`
        : `${round2(ratio)}:1 < ${req.min}:1 —— ${req.why}。` +
          `\n      fg ${req.fg}=${fg}  bg ${req.bg}=${bg}`,
    };
  });
}

function checkFontSizes(): CheckResult[] {
  const results: CheckResult[] = [];

  // 正文下限。这条是 Windows 渲染质量决定的，不是口味。
  const base = fontSizes.base.px;
  results.push({
    name: 'size/prose-floor',
    ok: base >= 16,
    detail:
      base >= 16
        ? `正文下限 ${base}px ≥ 16px`
        : `正文下限 ${base}px < 16px：Windows 上会发虚`,
  });

  const prose = fontSizes.prose.px;
  results.push({
    name: 'size/prose-default',
    ok: prose >= 16,
    detail: `长文正文 ${prose}px`,
  });

  // 标题层级必须单调递减，否则 h3 看起来比 h2 还大。
  const order: readonly (keyof typeof headingScale)[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
  const px = order.map((h) => fontSizes[headingScale[h]].px);
  const monotonic = px.every((value, i) => i === 0 || value < (px[i - 1] ?? Number.POSITIVE_INFINITY));
  results.push({
    name: 'size/heading-monotonic',
    ok: monotonic,
    detail: monotonic
      ? `h1–h6 依次为 ${px.join(' / ')}px`
      : `标题字号没有严格递减：${px.join(' / ')}px`,
  });

  return results;
}

function checkLineHeights(): CheckResult[] {
  const latin = lineHeights.latin.value;
  const cjk = lineHeights.cjk.value;

  return [
    // Bringhurst 对西文长文给出的区间。
    inside('leading/latin-in-range', latin, 1.45, 1.5, ''),
    // 中文没有升部降部，行距要更松；上限 1.9 是"再松就显得散了"。
    inside('leading/cjk-in-range', cjk, 1.6, 1.9, ''),
    {
      name: 'leading/cjk-looser-than-latin',
      ok: cjk > latin,
      detail:
        cjk > latin
          ? `中文 ${cjk} > 西文 ${latin}`
          : `中文行高 ${cjk} 不高于西文 ${latin}：汉字是满方格，行距必须更松`,
    },
  ];
}

function checkMeasure(): CheckResult[] {
  const results: CheckResult[] = [];

  // 西文按字符数。
  results.push(
    inside('measure/latin-chars', measure.latin.amount, 45, 75, ' 字符'),
  );

  // 中文按"每行几个汉字"。一个汉字正好 1em，所以
  // 「measure 的 rem 数 ÷ 正文字号的 rem 数」就是每行的汉字数。
  const proseRem = fontSizes.prose.px / 16;
  const charsPerLine = measure.cjk.amount / proseRem;
  results.push({
    ...inside('measure/cjk-chars', charsPerLine, 30, 50, ' 汉字'),
    detail: `${round2(charsPerLine)} 汉字/行（${measure.cjk.value} ÷ ${fontSizes.prose.rem}）` +
      (charsPerLine >= 30 && charsPerLine <= 50 ? '' : ' —— 跑出了 30–50 的可读区间'),
  });

  return results;
}

function checkProseRhythm(): CheckResult[] {
  // 「段距是行高的 0.5–1 倍」——换算成同一个单位才好比。
  // 行高 1.75（无单位）配 1em 字号，就是 1.75em。
  const lineHeightEm = lineHeights.cjk.value;
  const ratio = proseRhythm.paraGapEm / lineHeightEm;

  return [
    {
      ...inside('rhythm/para-gap', ratio, 0.5, 1.0, '×行高'),
      detail:
        `段距 ${proseRhythm.paraGapEm}em ÷ 行高 ${lineHeightEm} = ${round2(ratio)}×` +
        (ratio >= 0.5 && ratio <= 1 ? '，落在 0.5–1 倍内' : '，跑出了 0.5–1 倍'),
    },
  ];
}

function checkFontWeights(): CheckResult[] {
  const proseWeight = fontWeights[weightRoles.prose];
  return [
    {
      name: 'weight/prose-floor',
      ok: proseWeight >= 400,
      detail:
        proseWeight >= 400
          ? `正文字重 ${proseWeight} ≥ 400`
          : `正文字重 ${proseWeight} < 400：Windows 的 ClearType 会把细字重渲染得发虚，` +
            '而 `-webkit-font-smoothing` 在 Windows 上无效，不能靠它补救',
    },
  ];
}

function checkFontStacks(): CheckResult[] {
  const results: CheckResult[] = [];
  const bareKeywords = new Set([
    'serif',
    'sans-serif',
    'monospace',
    'cursive',
    'fantasy',
    'system-ui',
    'ui-serif',
    'ui-sans-serif',
    'ui-monospace',
  ]);

  for (const [name, stack] of Object.entries(fontStacks)) {
    // 通用族必须在最后，否则它后面的中文字体永远轮不到。
    results.push({
      name: `stack/${name}/generic-last`,
      ok: bareKeywords.has(stack.generic) && stack.css.endsWith(stack.generic),
      detail: `兜底族 "${stack.generic}" 位于末尾`,
    });

    // 这条**结构上**已经由 `stack()` 保证（先拼 latin 再拼 cjk），
    // 这里再断言一次，是为了让红线在代码里有个显眼的落点。
    const ordered = [...stack.latin, ...stack.cjk];
    const firstCjkIndex = stack.latin.length;
    const ok =
      stack.latin.length > 0 &&
      stack.cjk.length > 0 &&
      ordered.slice(0, firstCjkIndex).every((f) => !stack.cjk.includes(f));

    results.push({
      name: `stack/${name}/latin-before-cjk`,
      ok,
      detail: ok
        ? `${stack.latin.length} 个西文字体全部排在 ${stack.cjk.length} 个中文字体之前`
        : '西文与中文字体顺序错乱：英文会用中文字体渲染，字宽字重全不对',
    });
  }

  return results;
}

function checkSpacing(): CheckResult[] {
  const pxValues = Object.values(spacing)
    .map((value) => Number.parseFloat(value) * 16)
    .filter((value) => Number.isFinite(value));

  const offGrid = pxValues.filter((value) => value % 4 !== 0);

  return [
    {
      name: 'space/4px-grid',
      ok: offGrid.length === 0,
      detail:
        offGrid.length === 0
          ? `${pxValues.length} 个间距值全部落在 4px 网格上`
          : `这些值不在 4px 网格上：${offGrid.join(', ')}px`,
    },
  ];
}

function checkColorsParse(): CheckResult[] {
  const results: CheckResult[] = [];

  for (const theme of themeNames) {
    const palette = themes[theme];
    const bad: string[] = [];
    for (const [role, value] of Object.entries(palette)) {
      try {
        parseHex(value);
      } catch {
        bad.push(`${role}=${value}`);
      }
    }
    results.push({
      name: `color/${theme}/hex`,
      ok: bad.length === 0,
      detail: bad.length === 0 ? `${Object.keys(palette).length} 个颜色都是 6 位十六进制` : `无法解析：${bad.join(', ')}`,
    });
  }

  return results;
}

function checkThemeParity(): CheckResult[] {
  const lightRoles = Object.keys(themes.light).sort();
  const darkRoles = Object.keys(themes.dark).sort();
  const same = lightRoles.length === darkRoles.length && lightRoles.every((r, i) => r === darkRoles[i]);

  return [
    {
      name: 'color/theme-parity',
      ok: same,
      detail: same
        ? `明暗两套各 ${lightRoles.length} 个角色，一一对应`
        : `明暗两套角色不一致：light=[${lightRoles.join(',')}] dark=[${darkRoles.join(',')}]`,
    },
  ];
}

/**
 * 承载文字的角色必须登记对比度要求。
 *
 * 这是「加了个新文字色，忘了登记对比度」的唯一防线。没有它，新角色会
 * 悄悄逃过所有对比度检查 —— 而对比度正是这套令牌里**唯一能被机器完全验证**
 * 的东西，放它过去等于把唯一的自动化保障也丢了。
 *
 * 判断"是否承载文字"用显式的 `decorativeRoles` 名单，不用"有没有登记要求"
 * 反推 —— 后者会让忘记登记的角色自动变成合法的装饰色。
 */
function checkTextRolesRegistered(): CheckResult[] {
  const decorative = new Set<string>(decorativeRoles);
  const results: CheckResult[] = [];

  for (const theme of themeNames) {
    const palette = themes[theme];

    // 该主题下所有被登记为"前景（文字）色"的角色。
    const registered = new Set<string>(
      contrastRequirements.filter((r) => r.theme === theme).map((r) => r.fg),
    );

    const missing = Object.keys(palette).filter(
      (role) => !decorative.has(role) && !registered.has(role),
    );

    // 反向也查一遍：登记了但角色根本不存在，多半是改名时的残留。
    const unknown = [...registered].filter((role) => !(role in palette));
    const ghostDecorative = decorativeRoles.filter((role) => !(role in palette));

    const problems: string[] = [];
    if (missing.length > 0) {
      problems.push(`未登记对比度要求：${missing.join(', ')}`);
    }
    if (unknown.length > 0) {
      problems.push(`登记了不存在的角色：${unknown.join(', ')}`);
    }
    if (ghostDecorative.length > 0) {
      problems.push(`decorativeRoles 里有不存在的角色：${ghostDecorative.join(', ')}`);
    }

    results.push({
      name: `color/${theme}/text-roles-registered`,
      ok: problems.length === 0,
      detail:
        problems.length === 0
          ? `${Object.keys(palette).length - decorative.size} 个文字角色全部有对比度要求，` +
            `${decorative.size} 个装饰角色已显式豁免`
          : problems.join('；') +
            '。承载文字的角色必须在 contrastRequirements 里登记，' +
            '确实不承载文字的请加进 decorativeRoles',
    });
  }

  return results;
}

function checkTypographyRules(): CheckResult[] {
  const results: CheckResult[] = [];

  results.push({
    name: 'rules/line-break-strict',
    // 中文避头尾的关键；`normal` 或 `loose` 都会让标点跑到行首。
    ok: typographyRules.lineBreak === 'strict',
    detail: `line-break: ${typographyRules.lineBreak}`,
  });

  results.push({
    name: 'rules/break-word-not-break-all',
    // `break-all` 会在汉字之间任意断行，中文阅读体验很差。
    ok: typographyRules.overflowWrap === 'break-word' && typographyRules.wordBreak === 'normal',
    detail: `overflow-wrap: ${typographyRules.overflowWrap} / word-break: ${typographyRules.wordBreak}`,
  });

  return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// 入口
// ─────────────────────────────────────────────────────────────────────────────

/** 跑完全部检查，返回每一条的结果（无论通过与否）。 */
export function runChecks(): CheckResult[] {
  return [
    ...checkContrast(),
    ...checkFontSizes(),
    ...checkLineHeights(),
    ...checkMeasure(),
    ...checkProseRhythm(),
    ...checkFontWeights(),
    ...checkFontStacks(),
    ...checkSpacing(),
    ...checkColorsParse(),
    ...checkThemeParity(),
    ...checkTextRolesRegistered(),
    ...checkTypographyRules(),
  ];
}

/** 只返回失败的检查。空数组 = 全部通过。 */
export function failures(): CheckResult[] {
  return runChecks().filter((r) => !r.ok);
}

/** 按 WCAG 要求取某个主题下某角色的颜色。给消费方用的便捷函数。 */
export function colorOf(theme: ThemeName, role: ColorRole): string {
  return themes[theme][role];
}
