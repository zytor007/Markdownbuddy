/**
 * MarkdownBuddy 设计令牌 —— 单一真源。
 *
 * ## 为什么要有这个包
 *
 * 排版规范如果散落在各个组件的 CSS 里，它就不是规范，只是一堆巧合。
 * 这里把规范收成**数据**，于是它可以被程序检查 —— 见 `validate.ts`：
 * 对比度不够、正文字号小于 16px、行高跑出区间、西文排到中文后面，
 * 统统在 `pnpm tokens` 这一步**构建失败**，而不是等用户看出来。
 *
 * ## 为什么是 TypeScript 直接运行
 *
 * 这个包**零运行时依赖、零构建依赖**：Node 22 自带类型剥离，`node src/build.ts`
 * 直接就能跑。一个设计令牌包不值得为它拉一整套打包器。
 *
 * 代价是必须只用**可擦除语法**（不能用 `enum` / `namespace` / 参数属性），
 * 这本来就是好习惯 —— 见 `tsconfig.json` 的 `erasableSyntaxOnly`。
 *
 * ## 命名约定
 *
 * 所有 CSS 变量以 `--mb-` 开头；`emit.ts` 负责把这里的结构扁平化成变量名。
 */

// ─────────────────────────────────────────────────────────────────────────────
// 字体
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 一段字体栈，**按语系拆开存放**。
 *
 * > **西文在前、中文在后不是审美偏好，是正确性问题。**
 *
 * 浏览器的字体回退是"按顺序找到第一个装了、且包含该字形的字体"。如果中文字体
 * 排在前面（比如直接写 `"Microsoft YaHei", system-ui, sans-serif`），那么**英文
 * 也会用中文字体渲染** —— 中文字体的西文字形是按全角设计的，宽度、字重、字距
 * 全都对不上，整段英文看起来又宽又糊。
 *
 * 这里把它拆成 `latin` / `cjk` 两段、`css` 时**先 latin 后 cjk** 拼出来，
 * 于是这条规则"结构上不可能违反"。测试还会再断言一次，纯粹为了让这条规则
 * 在代码里有个显眼的落点。
 *
 * ⚠️ `generic` 必须是**最后**一项。放中间会让它后面的中文字体永远轮不到。
 */
export interface FontStack {
  /** 西文候选，按优先级。 */
  readonly latin: readonly string[];
  /** 中文候选，按优先级。 */
  readonly cjk: readonly string[];
  /** 通用兜底族，必须是最后一项。 */
  readonly generic: string;
  /** 拼好的 `font-family` 值。 */
  readonly css: string;
}

function stack(
  latin: readonly string[],
  cjk: readonly string[],
  generic: string,
): FontStack {
  return {
    latin,
    cjk,
    generic,
    // 顺序在这里被固化：latin 全部排在 cjk 之前。
    css: [...latin, ...cjk, generic].join(', '),
  };
}

export const fontStacks = {
  /** 正文与 UI。`ui-sans-serif` / `-apple-system` 让各平台先用自己的系统字体。 */
  sans: stack(
    [
      'ui-sans-serif',
      '-apple-system',
      'BlinkMacSystemFont',
      '"Segoe UI Variable Text"', // Win11
      '"Segoe UI"', // Win10 1809+
      'Inter',
      '"Helvetica Neue"',
      'Arial',
    ],
    [
      '"PingFang SC"', // macOS
      '"Hiragino Sans GB"', // 老 macOS
      '"Microsoft YaHei UI"', // Win 11
      '"Microsoft YaHei"', // Win 10
      '"Source Han Sans SC"', // 思源黑体
      '"Noto Sans CJK SC"', // 思源黑体（Google 命名）
    ],
    'sans-serif',
  ),

  /**
   * 长文阅读用的衬线栈。
   *
   * 屏幕上衬线字体是否更易读有争议，但**中文衬线（宋体系）在低分辨率屏幕上
   * 明显更差**，所以这里把中文衬线放在很后面，让大多数机器落到黑体。
   * 真正想要衬线阅读体验的用户需要自己装思源宋体。
   */
  serif: stack(
    ['ui-serif', 'Georgia', 'Cambria', '"Times New Roman"'],
    [
      '"Source Han Serif SC"',
      '"Noto Serif CJK SC"',
      '"Songti SC"',
      'SimSun',
    ],
    'serif',
  ),

  /**
   * 代码。中文等宽特别重要 —— 混排的代码注释里，中文如果不是等宽，
   * 缩进立刻歪掉。Sarasa Mono（更纱黑体）就是为这个场景做的。
   */
  mono: stack(
    [
      'ui-monospace',
      'SFMono-Regular',
      '"Cascadia Mono"',
      '"JetBrains Mono"',
      'Menlo',
      'Consolas',
    ],
    ['"Sarasa Mono SC"', '"Microsoft YaHei Mono"', '"Noto Sans Mono CJK SC"'],
    'monospace',
  ),
} satisfies Record<string, FontStack>;

export type FontStackName = keyof typeof fontStacks;

// ─────────────────────────────────────────────────────────────────────────────
// 字号 / 字重 / 行高
// ─────────────────────────────────────────────────────────────────────────────

/** 一个字号档位。同时给出 px 与 rem，方便校验和生成。 */
export interface FontSizeToken {
  /** CSS 变量名后缀，也是档位名。 */
  readonly name: string;
  /** 按 16px 根字号换算的像素值。校验用这个值，不用字符串。 */
  readonly px: number;
  /** 换算后的 rem 字面量。 */
  readonly rem: string;
  readonly note: string;
}

/** `px → rem` 统一走这里，避免各处手写 `0.8125rem` 这类魔法数字。 */
function size(name: string, px: number, note: string): FontSizeToken {
  return { name, px, rem: `${px / 16}rem`, note };
}

export const fontSizes = {
  '2xs': size('2xs', 11, '极小角标。**不要用于任何需要阅读的文本。**'),
  xs: size('xs', 13, '脚注、来源标注。'),
  sm: size('sm', 14, 'UI 控件文字。仍然低于正文下限，只用于界面。'),
  base: size('base', 16, '**正文绝对下限。**低于这个值的正文在 Windows 上会发虚。'),
  prose: size('prose', 17, '长文正文默认值。'),
  lg: size('lg', 20, 'h4。'),
  xl: size('xl', 24, 'h3。'),
  '2xl': size('2xl', 28, 'h2。'),
  '3xl': size('3xl', 36, 'h1。'),
} satisfies Record<string, FontSizeToken>;

export type FontSizeName = keyof typeof fontSizes;

/** 标题到字号的映射。单调递减是硬要求（h1 > h2 > … > h6）。 */
export const headingScale = {
  h1: '3xl',
  h2: '2xl',
  h3: 'xl',
  h4: 'lg',
  h5: 'base',
  h6: 'sm',
} satisfies Record<string, FontSizeName>;

export const fontWeights = {
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
} satisfies Record<string, number>;

/**
 * 哪个角色用哪个字重。
 *
 * > **页面正文的字重不得低于 400。** Windows 的 ClearType / DirectWrite 渲染
 * > 细字重时会发虚、笔画断裂；`-webkit-font-smoothing` 在 Windows 上**无效**，
 * > 不能指望用它调优。
 */
export const weightRoles = {
  prose: 'regular',
  heading: 'semibold',
  ui: 'regular',
  strong: 'semibold',
} satisfies Record<string, keyof typeof fontWeights>;

export interface LineHeightToken {
  readonly value: number;
  readonly note: string;
}

export const lineHeights = {
  tight: { value: 1.2, note: '单行数字、标签。' },
  heading: { value: 1.25, note: '标题。多行标题要略松一点。' },
  ui: { value: 1.4, note: 'UI 控件。' },
  /** Bringhurst 的建议区间是 1.45–1.5，取上限。校验会检查这个区间。 */
  latin: { value: 1.5, note: '西文正文。' },
  /** 汉字是满方格、没有上升下降部，所以要更松的行距才好读。校验会检查区间。 */
  cjk: { value: 1.75, note: '中文正文。' },
  relaxed: { value: 1.9, note: '大字号或极长文时的兜底。' },
} satisfies Record<string, LineHeightToken>;

export type LineHeightName = keyof typeof lineHeights;

// ─────────────────────────────────────────────────────────────────────────────
// 排版规则（headless 的值，不是属性集合）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 测量宽度（每行最长多少）。
 *
 * **两种口径不能混用**，因为它们量的是不同的东西：
 *
 * * `latin` 用 `ch` —— `ch` 是数字 `0` 的宽度，落在西文上下文字体上时
 *   约等于一个字符宽，所以 `66ch` 就是"约 66 个西文字符"。
 * * `cjk` 用 `rem` —— 一个汉字正好是 1 `em`（全角）。`46rem` 配合 17px 正文，
 *   就是每行约 `46 / 1.0625 ≈ 43` 个汉字。**不要直接照搬 66 这个数字到中文**，
 *   那会得到一行一百多个字，眼睛回扫时找不到下一行的开头。
 */
export const measure = {
  latin: {
    amount: 66,
    unit: 'ch',
    value: '66ch',
    note: 'Bringhurst 的可读区间是 45–75 字符，66 最佳。',
  },
  cjk: {
    amount: 46,
    unit: 'rem',
    value: '46rem',
    note: '配合 17px 正文约 43 个汉字/行。',
  },
} satisfies Record<string, { amount: number; unit: string; value: string; note: string }>;

/** 段落间距。以 `em` 表达，才随字号自动缩放。 */
export const proseRhythm = {
  /** 段距。约束是"行高的 0.5–1 倍"，校验会换算后检查。 */
  paraGapEm: 1.25,
  /** 列表项之间的间距，比段距紧。 */
  itemGapEm: 0.5,
  /** 列表整体相对上下文的额外留白。 */
  blockGapEm: 0.75,
} satisfies Record<string, number>;

/** 中文排版的避头尾与断行规则。 */
export const typographyRules = {
  /** 严格避头尾：不让 `。` `，` `）` 出现在行首。 */
  lineBreak: 'strict',
  /** 长 URL / 长单词不要在窄栏里撑破布局。 */
  overflowWrap: 'break-word',
  /** 但**不要**用 `break-all`：它会允许在汉字之间任意断行。 */
  wordBreak: 'normal',
  /** 标题防末行孤字。 */
  textWrapHeading: 'balance',
  /** 正文防末行孤字。 */
  textWrapProse: 'pretty',
} satisfies Record<string, string>;

/**
 * OpenType 特性开关。
 *
 * `palt` 是中文排版里最容易被忽略、收益又最大的一项：它把全角标点
 * （`，` `。` `：`）的字宽压到实际墨迹宽度，行首行尾不再出现大段空洞。
 */
export const fontFeatures = {
  /** 西文：字距调整 + 连字。 */
  latin: '"kern" 1, "liga" 1, "calt" 1',
  /** 中文：比例标点宽度。 */
  cjk: '"palt" 1',
  /** 表格数字列：等宽数字 + 等高数字，才能右对齐不跳。 */
  tabular: '"tnum" 1, "lnum" 1',
  /** 明确关闭，用于已经被上层继承污染的场合。 */
  none: 'normal',
} satisfies Record<string, string>;

// ─────────────────────────────────────────────────────────────────────────────
// 间距 / 圆角 / 动效
// ─────────────────────────────────────────────────────────────────────────────

/** 4px 基准间距阶梯。只允许用这些值，避免出现 `13px` 这种随手写的数字。 */
export const spacing = {
  0: '0',
  1: '0.25rem', // 4
  2: '0.5rem', // 8
  3: '0.75rem', // 12
  4: '1rem', // 16
  5: '1.25rem', // 20
  6: '1.5rem', // 24
  8: '2rem', // 32
  10: '2.5rem', // 40
  12: '3rem', // 48
  16: '4rem', // 64
} satisfies Record<number, string>;

export const radii = {
  none: '0',
  sm: '4px',
  md: '6px',
  lg: '10px',
  xl: '14px',
  full: '9999px',
} satisfies Record<string, string>;

/**
 * 动效时长。
 *
 * 上限 280ms 是刻意的：超过这个数，界面就开始"有延迟感"而不是"有回应感"。
 * 另外 `prefers-reduced-motion` 必须由消费方处理 —— 令牌层给不了。
 */
export const motion = {
  durationFast: '120ms',
  durationBase: '180ms',
  durationSlow: '280ms',
  /** 起步快、收尾缓，最像"东西被推了一下"。 */
  easeStandard: 'cubic-bezier(0.2, 0, 0, 1)',
  easeExit: 'cubic-bezier(0.4, 0, 1, 1)',
} satisfies Record<string, string>;

// ─────────────────────────────────────────────────────────────────────────────
// 颜色
// ─────────────────────────────────────────────────────────────────────────────

export type ThemeName = 'light' | 'dark';

export const themeNames: readonly ThemeName[] = ['light', 'dark'];

/**
 * 颜色角色。
 *
 * 用**角色名**而不是颜色名（`fg` 而不是 `gray900`）：换主题时改的是值，
 * 组件引用的名字不动。这也是为什么组件里不该出现任何十六进制颜色。
 */
export interface ThemeColors {
  /** 页面底色。 */
  bg: string;
  /** 次级底：侧边栏、代码块外的面板。 */
  bgSubtle: string;
  /** 抬起层：浮层、弹窗。 */
  bgRaised: string;
  /** 正文色。 */
  fg: string;
  /** 次要文字。 */
  fgMuted: string;
  /** 弱提示、占位符。**不承担阅读功能**，所以对比度要求更低。 */
  fgSubtle: string;
  /** 分隔线。纯装饰，无对比度要求。 */
  border: string;
  /** 需要更明确边界的场合，例如输入框聚焦前的边框。 */
  borderStrong: string;
  /** 强调色。 */
  accent: string;
  /** 压在强调色上的文字（实心按钮）。 */
  onAccent: string;
  /** 写作工作台的深色主题面。 */
  studioInk: string;
  /** 写作工作台深色面上的主文字。 */
  studioPaper: string;
  /** 链接。 */
  link: string;
  /** 行内代码/代码块底色。 */
  codeBg: string;
  /** 选区底色。 */
  selection: string;

  // ── 状态色 ────────────────────────────────────────────────────────────────
  //
  // 这三种不是"顺便加的红黄绿"，而是文件层（`md-fs`）的保存闸门直接需要的：
  //
  // * danger   —— 非法编码，**已阻止**自动保存
  // * warning  —— 保存会改变编码 / 转换有损，需要用户确认
  // * success  —— 已写入并逐字节回读校验一致
  //
  // 没有它们的时候，样张只能用硬编码的 #fee2e2/#991b1b 画一个"不合格"徽章，
  // 那块颜色既不随主题切换（暗色下是一片刺眼的浅红），也不在任何检查范围内。
  // 补上角色比补一个变量的意义大：它让状态色进入对比度校验。

  /** 危险/阻断态的文字色。 */
  danger: string;
  /** 危险态的提示底色。 */
  dangerBg: string;
  /** 警告/需确认态的文字色。 */
  warning: string;
  /** 警告态的提示底色。 */
  warningBg: string;
  /** 成功/已校验态的文字色。 */
  success: string;
  /** 成功态的提示底色。 */
  successBg: string;
}

export const themes = {
  light: {
    bg: '#fbf8f1',
    bgSubtle: '#f1ede4',
    bgRaised: '#fffdf8',
    fg: '#292a23',
    fgMuted: '#625f55',
    fgSubtle: '#696458',
    border: '#e4ddcf',
    borderStrong: '#c9bfad',
    accent: '#98432f',
    onAccent: '#ffffff',
    studioInk: '#292a23',
    studioPaper: '#fbf8f1',
    link: '#85412e',
    codeBg: '#f0ece2',
    selection: '#ead8aa',
    danger: '#b91c1c',
    dangerBg: '#fef2f2',
    warning: '#92400e',
    warningBg: '#fffbeb',
    success: '#166534',
    successBg: '#f0fdf4',
  },
  dark: {
    bg: '#191916',
    bgSubtle: '#22221d',
    bgRaised: '#282720',
    fg: '#ece7db',
    fgMuted: '#b7b0a1',
    fgSubtle: '#a19a8c',
    border: '#38352c',
    borderStrong: '#4b473b',
    accent: '#e09b78',
    onAccent: '#24150f',
    studioInk: '#302d25',
    studioPaper: '#ece7db',
    link: '#f0ad88',
    codeBg: '#22211b',
    selection: '#56422c',
    danger: '#f87171',
    dangerBg: '#2a1416',
    warning: '#fbbf24',
    warningBg: '#2a2113',
    success: '#4ade80',
    successBg: '#12241a',
  },
} satisfies Record<ThemeName, ThemeColors>;

export type ColorRole = keyof ThemeColors;

/**
 * **不承载文字**的角色：纯底色与分隔线。
 *
 * 这个名单是**显式**的，不是"没登记要求就算装饰"。区别很实际：
 * 新增一个文字色却忘了登记对比度要求时，
 * 「隐式推断」会把它悄悄归成装饰色、一路绿灯；「显式名单」会让它在
 * `color/text-roles-have-requirements` 那条检查下直接红灯。
 *
 * 换句话说，这份名单的作用是让"忘记登记"变成构建失败，而不是变成一个
 * 看起来通过的构建。
 */
export const decorativeRoles: readonly ColorRole[] = [
  // 底色：文字压在别的色上，不是它们自己承载文字。
  'bg',
  'bgSubtle',
  'bgRaised',
  // The writing-desk cover is a background surface too.
  'studioInk',
  // 分隔线：1px 的线不承载文字。
  'border',
  'borderStrong',
  // 行内代码底色、选区底色。
  'codeBg',
  'selection',
  // 状态提示的底色：文字色是 danger/warning/success，不是它们。
  'dangerBg',
  'warningBg',
  'successBg',
];

/**
 * 对比度要求。**这是排版规范里唯一能被机器完全验证的部分**，
 * 所以它被写得最细：每一条都说清楚"为什么是这个阈值"。
 *
 * WCAG 2.1 正文阈值 4.5:1；大字号（≥18.66px 粗体或 ≥24px）可降到 3:1，
 * 但这里统一按正文标准要求，宁可严一点。
 */
export interface ContrastRequirement {
  readonly theme: ThemeName;
  readonly fg: ColorRole;
  readonly bg: ColorRole;
  readonly min: number;
  readonly why: string;
}

export const contrastRequirements: readonly ContrastRequirement[] = [
  { theme: 'light', fg: 'fg', bg: 'bg', min: 4.5, why: '正文（WCAG AA）' },
  { theme: 'light', fg: 'fg', bg: 'bgSubtle', min: 4.5, why: '侧边栏里的正文' },
  { theme: 'light', fg: 'fgMuted', bg: 'bg', min: 4.5, why: '次要文字仍是正文，不能放宽' },
  { theme: 'light', fg: 'fgSubtle', bg: 'bg', min: 4.5, why: '小字提示和快捷键满足普通文字对比度' },
  { theme: 'light', fg: 'link', bg: 'bg', min: 4.5, why: '链接是正文的一部分' },
  { theme: 'light', fg: 'accent', bg: 'bg', min: 4.5, why: '强调色会当文字用' },
  { theme: 'light', fg: 'onAccent', bg: 'accent', min: 4.5, why: '实心按钮上的文字' },
  { theme: 'light', fg: 'studioPaper', bg: 'studioInk', min: 4.5, why: '工作台深色封面上的文字' },

  // 状态色相对**自己的底色**，不是相对页面底色 —— 它们总是成对出现在一块提示条里。
  // 浅色主题用深色文字配浅色底，暗色主题反过来，两条路都要过 4.5:1。
  { theme: 'light', fg: 'danger', bg: 'dangerBg', min: 4.5, why: '「已阻止自动保存」提示条' },
  { theme: 'light', fg: 'warning', bg: 'warningBg', min: 4.5, why: '「保存会改变编码」提示条' },
  { theme: 'light', fg: 'success', bg: 'successBg', min: 4.5, why: '「已保存并校验」提示条' },

  { theme: 'dark', fg: 'fg', bg: 'bg', min: 4.5, why: '正文（WCAG AA）' },
  { theme: 'dark', fg: 'fg', bg: 'bgSubtle', min: 4.5, why: '侧边栏里的正文' },
  { theme: 'dark', fg: 'fgMuted', bg: 'bg', min: 4.5, why: '次要文字仍是正文，不能放宽' },
  { theme: 'dark', fg: 'fgSubtle', bg: 'bg', min: 4.5, why: '小字提示和快捷键满足普通文字对比度' },
  { theme: 'dark', fg: 'link', bg: 'bg', min: 4.5, why: '链接是正文的一部分' },
  { theme: 'dark', fg: 'accent', bg: 'bg', min: 4.5, why: '强调色会当文字用' },
  { theme: 'dark', fg: 'onAccent', bg: 'accent', min: 4.5, why: '实心按钮上的文字' },
  { theme: 'dark', fg: 'studioPaper', bg: 'studioInk', min: 4.5, why: '工作台深色封面上的文字' },

  { theme: 'dark', fg: 'danger', bg: 'dangerBg', min: 4.5, why: '「已阻止自动保存」提示条' },
  { theme: 'dark', fg: 'warning', bg: 'warningBg', min: 4.5, why: '「保存会改变编码」提示条' },
  { theme: 'dark', fg: 'success', bg: 'successBg', min: 4.5, why: '「已保存并校验」提示条' },
];
