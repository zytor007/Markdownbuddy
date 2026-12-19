/**
 * i18n 的**运行时**：当前是哪门语言、查表器 `t`，以及"语言变了"这个信号。
 *
 * ## 三条边界
 *
 * 1. **这一层不碰 React**：`useT()` 在 `useT.ts`。分开是为了让"当前语言 + 检测 +
 *    切语言"这套逻辑能**裸 Node 断言**（`languages.test.ts` / `i18n.test.ts` 都不装 DOM）。
 * 2. **这一层不碰 localStorage、不碰会话文件**：落盘那三处（Rust 会话 / TS bootstrap /
 *    localStorage 镜像）是 `app/preferences.ts` 与 `app/store.ts` 的事。
 *    这一层只知道"现在用哪张表"。
 * 3. **它是一份全局状态，且只有一处写入**：`setLanguage`。调用方是
 *    `app/preferences.ts` 的 `applyPreferences` —— 那是"把偏好落到全局/DOM 上"的唯一入口。
 *
 * ## 为什么 `t` 是"每次调用现查当前语言"，而不是"绑定某张表"
 *
 * 渲染核心只产出 `{ key, params }`，把 `t` 注入进去之后，**字符串是在 mounter 建节点
 * 那一刻翻好的**。所以切语言时，已经建好的节点不会自己变 —— 这就是 T12d2 决策
 * 第 1 条"切语言 = 整篇重挂"的来由（见 `app/store.ts` 的 `setLanguage`）。
 *
 * 而"每次调用现查"是**必须**的：`t` 被注进渲染核心、被 `store` 的 action 调用、
 * 被 React 组件调用，三处的生命周期都不一样。绑定表的话，切换语言后新建的节点
 * 仍会用旧语言 —— 那是最难查的一种"切了语言有一部分没变"。
 */

import type { GraphNoteKey, Message, MessageKey, Translator } from '@markdownbuddy/md-render';

import { EN_US, translate as translateEn } from './en-US.ts';
import { DEFAULT_LANGUAGE, normalizeLanguage, type LanguageChoice } from './languages.ts';
import { formatMessage } from './message.ts';
import { ZH_CN, translate as translateZh } from './zh-CN.ts';

export {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_ENDONYMS,
  detectLanguage,
  normalizeLanguage,
  type LanguageChoice,
} from './languages.ts';

/** 一张语言表。两份表的类型完全一样 —— 这正是"键集合相同"的第一道保险。 */
export type LocaleTable = Readonly<Record<MessageKey | GraphNoteKey, string>>;

/** 一门语言在应用里的全部东西。 */
export interface Locale {
  /** 这一门语言的**表**。门禁要穷举它。 */
  readonly table: LocaleTable;
  /** 这一门语言自己的查表器（"哪张表"已绑定，用于验表与组装 `t`）。 */
  readonly translate: Translator;
}

/**
 * 登记在册的语言。**新增一门语言 = 在这里加一行**（类型会逼着补齐表，
 * `tools/check-locale-keys.mjs` 会逼着补齐键与占位符）。
 */
export const LOCALES: Readonly<Record<LanguageChoice, Locale>> = {
  'zh-CN': { table: ZH_CN, translate: translateZh },
  'en-US': { table: EN_US, translate: translateEn },
};

let current: LanguageChoice = DEFAULT_LANGUAGE;
const listeners = new Set<() => void>();

/** 当前语言。 */
export function currentLanguage(): LanguageChoice {
  return current;
}

/**
 * 切语言。
 *
 * ⚠️ **它只改这一层与订阅者**：正文的重挂、会话落盘、镜像写入都不在这里 ——
 * 三条各归各的入口（`store.setLanguage` / `saveViewNow` / `cachePreferences`）。
 * 在这里顺手做那些事的话，"切语言"就从一个纯状态变更变成了一次有副作用的瀑布，
 * 而它的调用方（`applyPreferences`）根本不知道自己在启动路径上还是交互路径上。
 *
 * 同值不通知：`applyPreferences` 在启动时会用缓存值调一次，那时还没人订阅，
 * 但"没变就不通知"这条保证了订阅者不会因为一次无关的偏好变更（比如改字号）重渲染。
 */
export function setLanguage(language: LanguageChoice): void {
  if (!normalizeLanguage(language) || language === current) {
    return;
  }
  current = language;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** 订阅"语言变了"。返回退订函数（`useSyncExternalStore` 的形状）。 */
export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 按当前语言查一条词。查不到键 → **交回键本身**（见 `message.ts`）。 */
export function translate(message: Message): string {
  return LOCALES[current].translate(message);
}

/**
 * 应用层的取词入口。
 *
 * 两个形状都能收：`t({ key, params })`（渲染核心与用例走的那条，也是注入进
 * `md-render` 时那个 `Translator` 的形状），以及 `t(MESSAGE_KEYS.xxx, params? )`
 * （界面上 150 多处走的那条 —— 键来自登记表，属性名写错就是**编译错**）。
 *
 * ⚠️ 键**不许**写成裸字符串：`Message.key` 在类型上是 `string`，写 `t('copy.idle')`
 * 编译得过，但拼错一个字母就只剩"屏幕上出现键名"这一种症状。走 `MESSAGE_KEYS`。
 */
export function t(message: Message): string;
export function t(key: MessageKey, params?: Readonly<Record<string, string>>): string;
export function t(
  input: Message | MessageKey,
  params: Readonly<Record<string, string>> = {},
): string {
  return translate(typeof input === 'string' ? { key: input, params } : input);
}

export { formatMessage, normalizeLanguage as narrowLanguage };
