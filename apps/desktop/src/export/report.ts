import { formatCount } from '../app/format.ts';
/**
 * 导出报告的**人话层**（P1-06）。
 *
 * ## 它修的是什么
 *
 * 原先 `ExportDialog.tsx` 里有一个 `reportItems()`，把 md-export 交回来的诊断对象
 * 直接拼成字符串给用户看：
 *
 * ```text
 * math: 公式含未支持的 TeX 命令 \foo：E = mc^2
 * /tmp/x/a.woff (css: not-data-uri)
 * ```
 *
 * 屏幕上出现 `body: not-found` / `engine threw` 这种串，用户**没法判断要不要处理**
 * —— 他既不知道那是什么，也不知道自己能做什么（`docs/06` §5 P1-06 的原话）。
 *
 * 拆法是把"给用户的一层"与"给排查的一层"分开：
 *
 * * **给用户**：三行 —— **结果**（发生了什么）、**影响**（你会看到什么）、
 *   **动作**（你能做什么），外加一枚**严重度**徽标；
 * * **给排查**：`kind` / `detail` / `src` / `where` / `reason` 这些字段
 *   **只在** `technicals` 里出现，界面上收进可展开区域。
 *
 * ## 三张表各管一件事，各自由类型逼着穷尽
 *
 * | 查什么 | 表 | 穷尽于 |
 * |---|---|---|
 * | 结果 | `DEGRADED_RESULT` / `MISSING_RESULT` | `DegradedKind` / `MissingAsset['reason']` |
 * | 影响 | `DEGRADED_IMPACT` / `MISSING_WHERE` | `DegradedKind` / `MissingAsset['where']` |
 * | 动作 | `SEVERITY_ACTION` | 三档严重度 |
 *
 * 三张表都是 `Record<…>` 而不是 `Partial`：md-export 那边**新增一个降级种类**时，
 * `tsc` 当场报"少了一个属性"—— 而不是让它在界面上静默地没有文案
 * （那种症状是屏幕上出现 `export.report.degraded.xxx.result` 这样一串键名）。⚠️
 * md-export 的 `DEGRADED_KINDS` 正是为这件事存在的（见那个数组的头注）。
 *
 * ## ⚠️ "缺失资源"**不等于**"出错了"
 *
 * md-export 的 `html.ts` 文件头写着：只带 woff2 的产物里，每个 `@font-face`
 * 都会留下 `where: 'css'` 的 `not-data-uri`（一篇带公式的文档会有 **40 条**），
 * 而**那是对的** —— 产物里确实没有它们。所以严重度里必须有一档 **跳过**：
 * 按 `where` 分，`css` 判 `skipped`、`body` 判 `failed`。把它们一律报成红色，
 * 用户会以为自己搞坏了什么，然后去追一个不存在的问题。
 *
 * ## 为什么**合并**成组，而不是一条一行
 *
 * 一份带公式的文档导出后，`missing` 里那 40 条**结果 / 影响 / 动作一字不差**
 * （只有 `src` 不同）。逐条列出来就是 40 行一模一样的字 —— 那不叫"报告"，
 * 那叫把噪声排版了一遍。同档、同三句话的条目合并成一组，组内 `technicals`
 * 逐条列出（要排查的人展开就看得见）。**合并与否只按"这三句话是不是同一组键"**
 * 判，不看 `detail` 的内容 —— 拿 `detail` 去分组就等于把内部字段又请回了决策路径上。
 *
 * 组与组之间按严重度排序（**先看要紧的**）：`failed` → `degraded` → `skipped`。
 * 同档内保持原顺序（`sort` 自 ES2019 起稳定），于是"先出现的那一组"有确定答案。
 */

import type { DegradedItem, DegradedKind, MissingAsset } from '@markdownbuddy/md-export';
import { MESSAGE_KEYS, message, type Message, type MessageKey } from '@markdownbuddy/md-render';

/**
 * 报告条目的严重度。
 *
 * 值是**判别联合**而不是数字/自由字符串：界面按它选颜色与徽标，
 * 多一档少一档都必须在三张表里同时补 —— 那正是 `SEVERITY_LABEL` /
 * `SEVERITY_ACTION` / `SEVERITY_ORDER` 三张 `Record` 在逼的事。
 */
export type ExportReportSeverity = 'failed' | 'degraded' | 'skipped';

/**
 * 严重度在界面上的**顺序**，也是"越靠前越要紧"这条判断的唯一真源。
 *
 * ⚠️ 顺序键与徽标文案出自同一处（下面两张表都按它取），否则"调了顺序但文案
 * 没跟着"这种分叉没有任何症状。
 */
const SEVERITY_ORDER: readonly ExportReportSeverity[] = ['failed', 'degraded', 'skipped'];

/** 一枚徽标上的字。 */
const SEVERITY_LABEL: Readonly<Record<ExportReportSeverity, MessageKey>> = {
  failed: MESSAGE_KEYS.exportReportSeverityFailed,
  degraded: MESSAGE_KEYS.exportReportSeverityDegraded,
  skipped: MESSAGE_KEYS.exportReportSeveritySkipped,
};

/** 这一档能做什么。 */
const SEVERITY_ACTION: Readonly<Record<ExportReportSeverity, MessageKey>> = {
  failed: MESSAGE_KEYS.exportReportActionFailed,
  degraded: MESSAGE_KEYS.exportReportActionDegraded,
  skipped: MESSAGE_KEYS.exportReportActionSkipped,
};

/** 降级种类的**结果**。 */
const DEGRADED_RESULT: Readonly<Record<DegradedKind, MessageKey>> = {
  math: MESSAGE_KEYS.exportReportDegradedMathResult,
  html: MESSAGE_KEYS.exportReportDegradedHtmlResult,
  graph: MESSAGE_KEYS.exportReportDegradedGraphResult,
  image: MESSAGE_KEYS.exportReportDegradedImageResult,
  footnote: MESSAGE_KEYS.exportReportDegradedFootnoteResult,
  'unreferenced-footnote': MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteResult,
};

/** 降级种类的**影响**。 */
const DEGRADED_IMPACT: Readonly<Record<DegradedKind, MessageKey>> = {
  math: MESSAGE_KEYS.exportReportDegradedMathImpact,
  html: MESSAGE_KEYS.exportReportDegradedHtmlImpact,
  graph: MESSAGE_KEYS.exportReportDegradedGraphImpact,
  image: MESSAGE_KEYS.exportReportDegradedImageImpact,
  footnote: MESSAGE_KEYS.exportReportDegradedFootnoteImpact,
  'unreferenced-footnote': MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteImpact,
};

/** 缺失资源的**结果**，按"为什么没内联上"分。 */
const MISSING_RESULT: Readonly<Record<MissingAsset['reason'], MessageKey>> = {
  'no-resolver': MESSAGE_KEYS.exportReportMissingNoResolverResult,
  'not-found': MESSAGE_KEYS.exportReportMissingNotFoundResult,
  'not-data-uri': MESSAGE_KEYS.exportReportMissingNotDataUriResult,
  import: MESSAGE_KEYS.exportReportMissingImportResult,
};

/**
 * 缺失资源的**影响**与**严重度**，按"在哪儿被引用的"分。
 *
 * 两件事写在一张表里是刻意的：它们都是 `where` 的函数，而"按 `where` 分"这条
 * 口径的出处是 md-export `html.ts` 的文件头。分成两张表的话，将来有人只改其中
 * 一张，"严重度说失败、影响却说不用管"这种自相矛盾不会有任何东西响。
 */
const MISSING_WHERE: Readonly<
  Record<MissingAsset['where'], { readonly severity: ExportReportSeverity; readonly impact: MessageKey }>
> = {
  body: { severity: 'failed', impact: MESSAGE_KEYS.exportReportMissingImpactBody },
  css: { severity: 'skipped', impact: MESSAGE_KEYS.exportReportMissingImpactCss },
};

/** 一组"同一档、同三句话"的报告。 */
export interface ExportReportGroup {
  readonly severity: ExportReportSeverity;
  /** **结果** —— 发生了什么。 */
  readonly result: Message;
  /** **影响** —— 用户会在产物里看到什么。 */
  readonly impact: Message;
  /** **动作** —— 用户能做什么。 */
  readonly action: Message;
  /**
   * 组内每一条的**技术详情**（原样来自 md-export，一个字都不改）。
   *
   * ⚠️ 它是**组有多大**的唯一真源 —— 界面上的"共 N 处"与摘要里的总数都从它数出来。
   * 另存一个 `count` 字段的话，两者迟早会分叉，而分叉的症状是数字与列表对不上。
   */
  readonly technicals: readonly string[];
}

/** 严重度的排序名次（越小越靠前）。 */
function severityRank(severity: ExportReportSeverity): number {
  return SEVERITY_ORDER.indexOf(severity);
}

/**
 * 一档严重度的徽标文案。
 *
 * 交回 `Message` 而不是字符串：界面上的字一律经过查表器，判据也就能在**裸 Node**
 * 里断言"哪一档配哪条键"，不必去读 JSX。
 */
export function severityLabel(severity: ExportReportSeverity): Message {
  return message(SEVERITY_LABEL[severity]);
}

/**
 * "共 N 处"那句话（摘要在用，组头也在用）。
 *
 * 数字进占位符而不是拼进句子：`{count}` 是语言表的一部分（中文写"共 N 处"、
 * 英文写"N places"），拼接会把语序写死在代码里。
 */
export function reportCountMessage(count: number): Message {
  return message(MESSAGE_KEYS.exportReportCount, { count: formatCount(count) });
}

/**
 * 一条降级项的**技术详情**。格式与 P1-06 之前 `reportItems()` 拼的**完全一样**
 * —— 换的只是它出现在哪一层（可展开区域），不是它的内容。
 */
function degradedTechnical(item: DegradedItem): string {
  return `${item.kind}: ${item.detail}`;
}

/** 一条缺失资源的技术详情。同上：格式没变，位置变了。 */
function missingTechnical(asset: MissingAsset): string {
  return `${asset.src} (${asset.where}: ${asset.reason})`;
}

/**
 * 把 md-export 的两份诊断翻成**给用户看的分组报告**。
 *
 * 合并键 = `严重度 + 结果键 + 影响键 + 动作键`。四者全同才合并 ——
 * 少任何一个都会把"结果一样但影响不同"的两类混成一组。
 */
export function exportReportGroups(
  degraded: readonly DegradedItem[],
  missing: readonly MissingAsset[],
): readonly ExportReportGroup[] {
  const groups: {
    severity: ExportReportSeverity;
    result: MessageKey;
    impact: MessageKey;
    technicals: string[];
  }[] = [];
  const index = new Map<string, number>();

  const add = (severity: ExportReportSeverity, result: MessageKey, impact: MessageKey, technical: string): void => {
    const action = SEVERITY_ACTION[severity];
    const key = `${severity}\u0000${result}\u0000${impact}\u0000${action}`;
    const found = index.get(key);
    if (found === undefined) {
      index.set(key, groups.length);
      groups.push({ severity, result, impact, technicals: [technical] });
      return;
    }
    // ⚠️ `noUncheckedIndexedAccess` 让 `groups[found]` 带上 `undefined`；
    // `found` 只可能来自上面刚写进去的 `index`，所以这道判空是**兜底**。
    // 不用 `!` 糊过去：那会把"索引真的错位了"变成一次崩溃，而兜底至少不炸。
    const group = groups[found];
    if (group !== undefined) {
      group.technicals.push(technical);
    }
  };

  for (const item of degraded) {
    add('degraded', DEGRADED_RESULT[item.kind], DEGRADED_IMPACT[item.kind], degradedTechnical(item));
  }
  for (const asset of missing) {
    const where = MISSING_WHERE[asset.where];
    add(where.severity, MISSING_RESULT[asset.reason], where.impact, missingTechnical(asset));
  }

  // `sort` 自 ES2019 起是**稳定**的，所以同档内保持原顺序。稳定性不是"顺便"：
  // 同档里"哪一组先出现"要有确定答案，否则同一份文档两次导出的报告顺序可能不同。
  return groups
    .map((group) => ({
      severity: group.severity,
      result: message(group.result),
      impact: message(group.impact),
      action: message(SEVERITY_ACTION[group.severity]),
      technicals: group.technicals,
    }))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}
