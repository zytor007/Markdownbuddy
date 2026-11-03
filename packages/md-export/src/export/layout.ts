/**
 * 四种文档版式（`docs/02` §5.3）的**语义令牌**。
 *
 * ## 这一层是什么
 *
 * 一张纯数据表：每种版式给出一组**与出口无关**的排版意图 —— 正文用衬线还是
 * 无衬线、版心多宽、段落之间靠"段距"还是靠"段首缩进"分开。出口各自把它翻译成
 * 自己的单位：导出侧翻译成 Typst 参数（`template.ts`），将来的阅读态版式翻译成
 * CSS 变量（`docs/02` §11.2 那张表是同一组语义的另一个出口）。
 *
 * ## 为什么这一层现在在 md-export 里，而不是 md-tokens
 *
 * `docs/02` §11.2 把版式令牌记在 `md-tokens`（`layoutTokens`）。本批**没有**搬过去，
 * 理由是今天只有一个消费者：阅读态的版式切换还没排期，而 `md-tokens` 是"有运行时
 * 消费者"的包（它 build 出 CSS / JSON 给界面吃）。现在把一份没人读的真源放进
 * `md-tokens`，换来的只是"两处定义要手工对齐"。等阅读态版式那批真的落地时再搬 ——
 * 那时才有两个消费者，也才需要交叉断言。
 *
 * ⚠️ 别把 §11.2 那份当成"漏搬的同一份数据"：它是 **CSS 出口**（键带 `--` 前缀、
 * 单位是 rem、管的是**屏幕阅读栏宽**），本文件管的是 **A4 版心**。同一个名字
 * （`measure`）在两处指的**不是同一个量**，见下面 `measureMm` 的注释。
 *
 * ## 为什么字段存"语义"而不是"CSS 单位"
 *
 * §5.3 的"行高 1.8"是 CSS 语义（`line-height` 倍数）。Typst 的对应物是
 * `par.leading`，它是**行间额外间距**、不是倍数，两者的关系实测为
 * `行距 = 自然行高 + leading`，而**自然行高随字体变**（Hiragino Sans GB 实测
 * 0.766 × 字号，见 `typst-facts.json` 的 `templates.leading`）。
 * 所以这里存 `leadingEm` 本身：换字体不用改数字，而"视觉上是不是接近目标倍数"
 * 由探针量出来守着，不靠一个写死的换算系数。
 *
 * ## 版式 × 模板是两个正交维度
 *
 * 本文件只管**版式**（4 档）。模板档位（好 / 精）在 `template.ts`。两者**不合并**
 * 成一维枚举 —— 那样是 4 × 2 个名字，下一批加一档就变成 4 × 3、再下一批 4 × 4。
 * 组合由调用方按需给出（`ExportOptions.layout` 与 `.tier` 各填一个）。
 */

/** 字体角色。**不写具体字体名** —— 那件事由模板决定（随包字体 / 系统字体）。 */
export type FontRole = 'sans' | 'serif';

/** 四种版式的标识。 */
export type LayoutId = 'technical' | 'report' | 'paper' | 'letter';

/** 版式令牌。全部是"意图"，不是任何一种出口的单位。 */
export interface LayoutTokens {
  /** 给人看的中文名。界面上的版式选择器直接用它，不另建一份映射。 */
  readonly label: string;
  /** 正文走哪一路字体。 */
  readonly fontRole: FontRole;
  /** 正文基准字号（pt）。 */
  readonly fontSizePt: number;
  /**
   * Typst `par.leading` 的值（em）。
   *
   * ⚠️ **不是** CSS 的 `line-height` 倍数，两者差一个"自然行高"（随字体变）。
   * 存这个量而不是存倍数，是为了换字体时不必改数字 —— 见文件头。
   */
  readonly leadingEm: number;
  /**
   * 版心宽度（mm）。
   *
   * 左右页边距由它推出来：`(A4_WIDTH_MM - measureMm) / 2`。
   *
   * ⚠️ 与 `docs/02` §11.2 里那个 `--measure: 46rem` **不是同一个量**：那个是
   * 屏幕上阅读栏的宽度（46rem ≈ 736px），这里是 A4 纸上的版心。屏幕上的 46rem
   * 换成毫米是 194.7mm，比 A4 的 210mm 只窄 15mm —— 照搬到纸上会得到一个
   * 左右各 7.6mm 的边距，那不是排版、那是没边距。所以这一列是按 A4 重新定的，
   * 与 §5.3 那句"略宽 / 窄 measure"的**相对关系**一致（技术文档 158 < 研报 170，
   * 论文 138 与信纸 130 明显更窄），绝对值另立。
   */
  readonly measureMm: number;
  /**
   * 段间距（em）：段与段之间比行与行之间**多出来**的那部分。0 表示段间与行间
   * 同距 —— 那种版式靠段首缩进分段。
   *
   * ⚠️ 不是 Typst 的 `par.spacing`：那个量在段落边界上**取代** leading，直接填 0
   * 会让相邻两段叠在一起。换算在 `template.ts` 的 `parSpacingEm`。
   */
  readonly paragraphSpacingEm: number;
  /** 段首缩进（em）。0 表示不缩进。 */
  readonly textIndentEm: number;
  /** 两端对齐。 */
  readonly justify: boolean;
  /**
   * 等宽数字（Typst 的 `tnum` 特性）。
   *
   * 研报里表格多、数字要能上下对齐，所以那一档开；其余不开。
   * 这是一个**可观测的差异**（preamble 里会出现 `features: ("tnum",)`），
   * 不是"填个字段好看"。
   */
  readonly tabularFigures: boolean;
  /**
   * 整页底色（`#rrggbb`）。只有信纸用。
   *
   * ⚠️ 底色会印满整张纸。信纸档的意义就是"看着像信纸"，所以留着；
   * 但它是**唯一**一个会让打印机多耗墨的令牌，别往别的档上加。
   */
  readonly background?: string;
}

/** A4 的尺寸（mm）。模板据此把 `measureMm` 推成左右页边距。 */
export const A4_WIDTH_MM = 210;
export const A4_HEIGHT_MM = 297;

/** 上下页边距（mm）。四档共用 —— §5.3 只对"版心宽度"分了档。 */
export const MARGIN_TOP_MM = 28;
export const MARGIN_BOTTOM_MM = 26;

/**
 * 四档版式。键与 `LayoutId` 一一对应。
 *
 * `technical` 是默认档（`docs/02` §5.3 表格里写的就是"技术文档（默认）"）。
 */
export const LAYOUTS: Readonly<Record<LayoutId, LayoutTokens>> = {
  technical: {
    label: '技术文档',
    fontRole: 'sans',
    fontSizePt: 11,
    leadingEm: 0.75,
    measureMm: 158,
    paragraphSpacingEm: 0.9,
    textIndentEm: 0,
    justify: true,
    tabularFigures: false,
  },
  report: {
    label: '研报',
    fontRole: 'sans',
    fontSizePt: 11,
    leadingEm: 0.7,
    measureMm: 170,
    paragraphSpacingEm: 0.8,
    textIndentEm: 0,
    justify: true,
    tabularFigures: true,
  },
  paper: {
    label: '论文',
    fontRole: 'serif',
    fontSizePt: 11,
    leadingEm: 0.8,
    measureMm: 138,
    // 论文用段首缩进分段，段间**不加空** —— 加了空就成了另一回事。
    paragraphSpacingEm: 0,
    textIndentEm: 2,
    justify: true,
    tabularFigures: false,
  },
  letter: {
    label: '信纸',
    fontRole: 'serif',
    fontSizePt: 11,
    leadingEm: 0.7,
    measureMm: 130,
    paragraphSpacingEm: 0.6,
    textIndentEm: 0,
    // 信纸是"手写信"的口吻，两端对齐会把字距拉得很难看。
    justify: false,
    tabularFigures: false,
    background: '#f7f3ea',
  },
};

/** 默认版式。 */
export const DEFAULT_LAYOUT: LayoutId = 'technical';

/** 四档的标识，顺序与 `LAYOUTS` 的书写顺序一致（界面上的选择器按它排）。 */
export const LAYOUT_IDS: readonly LayoutId[] = ['technical', 'report', 'paper', 'letter'];
