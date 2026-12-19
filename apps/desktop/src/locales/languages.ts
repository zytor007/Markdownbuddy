/**
 * **语言的身份证**：有哪几门、当前默认哪门、认不出来的字符串怎么办。
 *
 * ## 为什么单独一个文件
 *
 * 这一层里没有一张语言表，也没有一处界面 —— 于是它可以被任何一层 import 而不绕圈：
 * 两张表要用它（表声明成 `Record<LanguageChoice, ...>`）、`i18n.ts` 要用它
 * （当前语言）、`app/preferences.ts` 要用它（语言是一份**偏好**，要落盘），
 * 而 `tools/check-locale-keys.mjs` 也要用它（门禁要知道"一共该有几张表"）。
 *
 * ## 取值为什么是 BCP 47 的原样写法
 *
 * `zh-CN` / `en-US` 而不是 `zh` / `en`：落到 `<html lang>` 上、进会话文件、
 * 进 localStorage，都是这个串。取短名的话，"中文"到底指简体还是繁体就没有位置写了
 * —— T12d2 的决策是 `zh*` 一律当简体（见 `detectLanguage` 的注释）。
 */

/** 支持的语言。**顺序即设置面板里的顺序**。 */
export const LANGUAGES = ['zh-CN', 'en-US'] as const;

/** 其中一门。 */
export type LanguageChoice = (typeof LANGUAGES)[number];

/**
 * 一门语言自己叫自己什么。
 *
 * ⚠️ **这一格故意不进语言表**：语言名按惯例写它自己的语言（简体中文 / English），
 * 在两份表里是同一个串。进了表就会出现"用英文界面时中文那一项叫 Chinese"
 * 这种自相矛盾的写法 —— 而用户正是要靠这几个字找到自己的语言。
 * 它也**不是**文档内容（§8.4 那条禁令管的是用户文档里的字），是一条界面上的固定写法。
 */
export const LANGUAGE_ENDONYMS: Readonly<Record<LanguageChoice, string>> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
};

/** 一门都没有时的默认语言（产品的母语：中文优先，`docs/02`）。 */
export const DEFAULT_LANGUAGE: LanguageChoice = 'zh-CN';

/**
 * 把一个来路不明的值收窄成一门语言；**认不出来交回 `null`**。
 *
 * ⚠️ 交回 `null` 而**不是**默认语言，是这一对函数的全部要点（与 `normalizeViewMode`
 * 同一条坑）：调用方要能区分"会话里写着 `en-US`"与"会话里没有这一项 / 写着一段垃圾"。
 * 老会话（T12d2 之前写下的、没有 `language` 这一项）必须走**检测**，
 * 而不是被编一个默认值 —— 否则用户的英文界面会悄悄变回中文。
 */
export function normalizeLanguage(input: unknown): LanguageChoice | null {
  return LANGUAGES.find((language) => language === input) ?? null;
}

/**
 * 按浏览器/系统的语言标签挑一门。
 *
 * 口径（T12d2 开工前与用户确认的第 4 条）：**前缀匹配，`zh*` 一律当简体**。
 * 于是 `zh-CN` / `zh` / `zh-TW` / `zh-HK` 都落到 `zh-CN`：繁体用户看到简体，
 * 而不是英文 —— 简体比英文离他们近。`fr-FR` 之类一律落到 `en-US`。
 *
 * ⚠️ 认不出来时交回 `DEFAULT_LANGUAGE`（中文），不是 `null`：这一条与
 * `normalizeLanguage` 的位置不同 —— 那里问的是"**会话**说了什么"，这里问的是
 * "**谁都没说**时用什么"。谁都没说时总得有一门，产品的默认就是中文。
 *
 * 参数是显式传进来的（不是在这里读 `navigator`）：这样它是纯函数，裸 Node 可测。
 */
export function detectLanguage(tag: string | null | undefined): LanguageChoice {
  if (typeof tag !== 'string' || tag === '') {
    return DEFAULT_LANGUAGE;
  }
  return tag.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

const publicationCodes = { 'zh-CN': 'zh', 'en-US': 'en' } as const satisfies Record<LanguageChoice, string>;
export function publicationLanguage(tag: unknown) {
  return publicationCodes[normalizeLanguage(tag) ?? DEFAULT_LANGUAGE];
}
