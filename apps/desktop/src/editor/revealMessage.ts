import { MESSAGE_KEYS, type MessageKey } from '@markdownbuddy/md-render';
import { t } from '../locales/i18n.ts';
import type { RevealMiss } from './tableReveal.ts';

/**
 * 定位失败时要给用户看的两段字。
 *
 * 分成两段不是排版喜好：状态栏上那一项**宽度是硬约束**（它旁边还挤着编码、
 * 行尾、字节数、进度），而完整解释只能放 `title` —— 这是 `StatusBar` 里
 * 每一项都有的分工，这里只是照办。
 */
export interface RevealMissCopy {
  /** 状态栏上那一小段。**尽量短** —— 它是常驻项，不是弹窗。 */
  readonly label: string;
  /** `title` 里的完整解释。用户看不到的东西（为什么、怎么办）都在这里。 */
  readonly detail: string;
}

/**
 * ⚠️ **只有 `no-cell` 有文案**，另外三种查出来是 `undefined`。
 *
 * 这不是漏了：那三种在构造上就到不了（见文件头那张表 —— 坐标全部来自
 * `paint.ts` 写下的合法整数，点击时只读取顶层表的块区间）。
 * 给一条**不可达**的分支编一句人话，等于把"这里应该什么都不发生"
 * 改写成"这里会显示一句话"，而下一个人会以为它真的会出现。
 *
 * 与 `app/save.ts` 的 `saveFailureMessage` 同一条纪律：**按 code 查表，
 * 表里没有就不渲染**。区别只是那边查的是 `error.code`（跨 IPC 的稳定契约，
 * 所以还要导出 `KNOWN_SAVE_FAILURE_CODES` 去跟 Rust 对账），这边查的是本模块
 * 自己的判别联合 —— 不需要对账，也就不导出键列表（用例直接逐个问）。
 */
/**
 * 定位失败时要给用户看的两段字的**键**（T12d2）。
 *
 * ⚠️ 这里存的是**键**而不是字：模块级取值（`t(...)` 写在常量里）会在 import 那一刻
 * 就把字翻好，切语言时它永远不会变 —— 而 `revealMissCopy` 是**渲染时**被
 * `StatusBar` 调的（`const missCopy = revealMissCopy(revealMiss)`），所以字必须在
 * 那一刻才取。键放这里，"哪一条对应哪一句"仍旧只有一处。
 */
const REVEAL_MISS_KEYS: Partial<
  Record<RevealMiss, { readonly label: MessageKey; readonly detail: MessageKey }>
> = {
  'no-cell': {
    label: MESSAGE_KEYS.revealNoCellLabel,
    detail: MESSAGE_KEYS.revealNoCellDetail,
  },
};

/**
 * 这一次定位失败该说什么；不该说的（或构造上到不了的）交回 `null`。
 *
 * 调用方**必须**把 `null` 当"什么都不显示"，不许兜一句通用文案 ——
 * 那会把"这里缺一条文案"这个可见信号盖住（`Banners.tsx` 头注对
 * `saveFailureMessage` 的 `null` 说的是同一件事）。
 */
export function revealMissCopy(reason: RevealMiss): RevealMissCopy | null {
  const keys = REVEAL_MISS_KEYS[reason];
  if (keys === undefined) {
    return null;
  }
  // ⚠️ **在这里取字**（而不是在表里存好）：调用方是
  // `StatusBar` 的渲染路径，所以每次渲染都会重取一次 —— 切语言就跟着变。
  return { label: t(keys.label), detail: t(keys.detail) };
}
