import { formatCount } from '../app/format.ts';
/**
 * `shell/environment.ts` —— 环境探测的**决策层**（T12e）。
 *
 * ## 这一层回答什么
 *
 * 拿 Rust 侧探到的**事实**（有没有中文字体、哪些路径降级成了轮询），
 * 算出**界面上该出现什么**。两件事都不碰 DOM、不读全局，所以能裸 Node 测。
 *
 * | 事实 | 决策函数 | 落在哪 |
 * |---|---|---|
 * | 中文字体三档 | [`fontNotice`] | 一条可关的横幅（只在 `missing` 时） |
 * | 中文字体三档 | [`fontStatusMessage`] | 设置项里的一行状态 |
 * | 轮询降级 | [`pollingLabel`] / [`pollingHint`] | 状态栏一项 |
 * | 内置识别被关 | [`pollingHint`] 的追加句 | 状态栏那一项的 `title` |
 *
 * ## 为什么"说不清"不弹横幅
 *
 * 三档结论里只有 `missing` 会弹横幅。`unknown` 是"**没测成**" ——
 * 对着一个装了字体的用户喊"你缺中文字体"，比什么都不说更糟：他会去装一个
 * 本来就有的东西。但 `unknown` 也不能就这么丢掉，所以它进设置项那一行
 * （用户主动去看的地方，且带原因码）。**这不是静默降级，是分层提示。**
 *
 * ## 与 `shell/external.ts` 同一条纪律
 *
 * 组件不许自己判"要不要显示" —— 那行判断必须是一个能被用例钉住的纯函数。
 * 组件只负责把 [`FontNotice`] 画出来。
 *
 * 这一层产出的都是 `{ key, params }`（`md-render` 的 [`Message`]），
 * 不是拼好的字符串：译文只在 `locales/` 里，`t(...)` 由组件调。
 */

import { MESSAGE_KEYS, type Message } from '@markdownbuddy/md-render';

import type { FontReport, Remedy, WatchPlan } from '../ipc/types.ts';

/** 一条横幅该画成什么样 —— 全是数据，没有 JSX。 */
export interface FontNotice {
  /** 标题。 */
  readonly title: Message;
  /** 正文。 */
  readonly body: Message;
  /**
   * 可照抄的安装命令。
   *
   * ⚠️ 只**展示**，应用永远不代跑、更不提权（T12e 开工前与用户确认过的档位）。
   * 空数组是合法值：结论说"没有"、而命令表恰好是空的时候，
   * 界面该照常弹横幅，只是少一段命令。
   */
  readonly remedies: readonly Remedy[];
}

/**
 * 中文字体这件事该不该弹横幅。
 *
 * 只有 `missing` 返回非 `null`。返回 `null` 的三种输入各自都有用例：
 * `available`（有字体）、`unknown`（说不清）、`null`（还没探过）。
 */
export function fontNotice(report: FontReport | null): FontNotice | null {
  if (report === null || report.verdict !== 'missing') {
    return null;
  }

  return {
    title: { key: MESSAGE_KEYS.bannerFontMissing, params: {} },
    body: { key: MESSAGE_KEYS.bannerFontMissingBody, params: {} },
    remedies: report.remedies,
  };
}

/**
 * 设置项里那一行字体状态。
 *
 * 与 [`fontNotice`] 的分工：横幅只说"要紧的那一档"，这里**四档都说**
 * （含 `notApplicable`）。用户主动打开设置时，他问的是"现在到底什么情况"，
 * 那时候"这个平台不检测"也是一个有用的答案。
 */
export function fontStatusMessage(report: FontReport | null): Message | null {
  if (report === null) {
    return null;
  }

  switch (report.verdict) {
    case 'available':
      return { key: MESSAGE_KEYS.settingsFontAvailable, params: {} };
    case 'missing':
      return { key: MESSAGE_KEYS.settingsFontMissing, params: {} };
    case 'unknown':
      // 原因码原样带出去（`fcListMissing` / `fcListFailed` / `notApplicable`）。
      // 不翻译它：它是诊断标识，不是文案 —— 翻掉之后用户报问题时说的词
      // 就和日志里对不上了。
      return report.reason === 'notApplicable'
        ? { key: MESSAGE_KEYS.settingsFontUnsupported, params: {} }
        : {
            key: MESSAGE_KEYS.settingsFontUnknown,
            params: { reason: report.reason ?? 'unknown' },
          };
  }
}

/**
 * 状态栏那一项的短标签。
 *
 * 只在**真的有路径降级**时返回非 `null`。空列表返回 `null` 是要紧的：
 * `watchSet` 在每次标签变化时都会被调用，一个"只要调过就亮一下"的实现
 * 会让状态栏永远挂着一句没有信息量的"轮询 0"。
 */
export function pollingLabel(plan: WatchPlan | null): Message | null {
  if (plan === null || plan.polled.length === 0) {
    return null;
  }

  return { key: MESSAGE_KEYS.statusPolling, params: { count: formatCount(plan.polled.length) } };
}

/**
 * 状态栏那一项的 `title`：把**哪些**目录在轮询写清楚。
 *
 * 只写"轮询模式"而不写是哪些目录，用户没法自己判断这件事跟他有没有关系 ——
 * 而"状态要可见"的意思正是他能据此做决定。
 */
export function pollingHint(plan: WatchPlan | null): Message | null {
  if (plan === null || plan.polled.length === 0) {
    return null;
  }

  return { key: MESSAGE_KEYS.statusPollingHint, params: { paths: plan.polled.join('\n') } };
}

/**
 * 「内置识别被环境变量关掉了」这一句。
 *
 * 单独一条键、单独一个函数，而不是塞进 [`pollingHint`] 的 `params` 里：
 * 一个 `Message` 只能带 `params: Record<string, string>`，没有"再嵌一条
 * Message"这一格。真把两条键拼进一个字符串，翻译就会被拼坏
 * （英文与中文的语序不一样），而**拼接点也正是最难测的地方**。
 *
 * 组件拿两条 `Message` 各调一次 `t(...)` 再拼，顺序就由组件显式决定。
 */
export function builtinOffNote(plan: WatchPlan | null): Message | null {
  if (plan === null || plan.builtin) {
    return null;
  }

  return { key: MESSAGE_KEYS.statusPollingBuiltinOff, params: {} };
}
