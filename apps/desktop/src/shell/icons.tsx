/**
 * 图标。
 *
 * 内联 SVG 而不是图标字体或图标库：
 *
 * * 图标库（lucide / heroicons）会带上几百个用不到的图标，而安装包预算是 15MB
 * * 图标字体在离线应用里没有优势，还多一次字体加载和一次 FOUT
 *
 * 所有图标统一 `stroke="currentColor"`：颜色由 CSS 的 `color` 决定，
 * 于是它们自动跟着主题走，不需要为亮暗两态各写一份。
 *
 * 全部 `aria-hidden`：这些图标旁边都有文字标签，或者按钮自身带 `aria-label`，
 * 让屏幕阅读器把装饰性图形再念一遍只会添乱。
 */

interface IconProps {
  /** 边长，单位 px。默认 16。 */
  readonly size?: number;
}

function svgProps(size: number) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
  };
}

/** 打开文件。 */
export function IconOpen({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h7A1.5 1.5 0 0 1 19 10v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17z" />
    </svg>
  );
}

/** 内置样例。 */
export function IconSample({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 3.5h8l4 4V20H6z" />
      <path d="M14 3.5V8h4M9 12h6M9 15.5h4" />
    </svg>
  );
}

/** 大纲 / 目录。 */
export function IconOutline({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 6h6M4 12h9M4 18h12" />
      <path d="M17 6h3M19 12h1M20 18h0" opacity="0.45" />
    </svg>
  );
}

/** 减小。 */
export function IconMinus({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M5 12h14" />
    </svg>
  );
}

/** 增大。 */
export function IconPlus({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** 设置。 */
export function IconSliders({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 8h10M18 8h2M4 16h4M12 16h8" />
      <circle cx="16" cy="8" r="2" />
      <circle cx="10" cy="16" r="2" />
    </svg>
  );
}

/** 关闭。 */
export function IconClose({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** 警示。 */
export function IconWarning({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M12 4.5 2.5 20h19z" />
      <path d="M12 10v4.5M12 17.5v0" />
    </svg>
  );
}

/** 提示。 */
export function IconInfo({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 8v0" />
    </svg>
  );
}

/** 成功。 */
export function IconCheck({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M4.5 12.5 9.5 17.5 19.5 7" />
    </svg>
  );
}

/** 搜索 / 命令面板。 */
export function IconSearch({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15.2 15.2 20 20" />
    </svg>
  );
}

/**
 * 在新标签中打开（T9d 第三批）。
 *
 * 刻意**不是**一个裸加号：工具栏上 `IconPlus` 已经是"增大字号"，同一个字形
 * 在一条工具栏里出现两次而含义不同，是那种"看图标猜功能"最容易猜错的地方。
 * 页框 + 加号与 `IconOpen`（文件夹）也分得开。
 */
export function IconNewTab({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M12 9.5v5M9.5 12h5" />
    </svg>
  );
}

/** 导出到文件。 */
export function IconExport({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M12 3v11M8 10l4 4 4-4" />
      <path d="M5 15v4h14v-4" />
    </svg>
  );
}

/** 上一处 / 向上（查找栏）。 */
export function IconChevronUp({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 14.5 12 8.5 18 14.5" />
    </svg>
  );
}

/** 下一处 / 向下（查找栏）。 */
export function IconChevronDown({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M6 9.5 12 15.5 18 9.5" />
    </svg>
  );
}

export function IconCommand({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="m7 9 3 3-3 3m6 0h4" />
    </svg>
  );
}

/** 更多操作。 */
export function IconMore({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </svg>
  );
}

export function IconSave({ size = 16 }: IconProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 4h13l3 3v13H4zM8 4v6h8V4M8 20v-6h8v6" />
    </svg>
  );
}

export function IconRead({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="M12 6C9 4 6 4 2.5 5v14Q7 17 12 20q5-3 9.5-1V5Q16 3 12 6Zm0 0v14" /></svg>;
}

export function IconEdit({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="m4 14-1 6 6-1L21 7q1-1-1-3t-3-1L4 14Zm10-8 4 4m-14 4 5 5" /></svg>;
}

export function IconSource({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="m7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16" /></svg>;
}

export function IconGrid({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18m-18 5h18M10 10v10" /></svg>;
}

export function IconBars({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="M4 3v17h16M8 6h8M8 11h12M8 16h5" strokeWidth="2.2" /></svg>;
}

export function IconLocal({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="M12 2 4 5v6q0 6 8 11 8-5 8-11V5Z"/><path d="m8.5 11.5 2.5 2.6 5-5.3" /></svg>;
}

export function IconLaunch({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="M5 19 19 5M6 5h13v13" /></svg>;
}

export function IconRestore({ size = 16 }: IconProps) {
  return <svg {...svgProps(size)}><path d="M4 5v5h5M4 10a8 8 0 1 1 1 7" /></svg>;
}
