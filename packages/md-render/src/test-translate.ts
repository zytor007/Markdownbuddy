/**
 * 测试用的查表器（T12d）—— 与 `test-timers.ts` / `test-clipboard.ts` 同一类：
 * 一个**共用夹具**，不叫 `.test.`，于是不会被当成一个测试文件去跑。
 *
 * ## 为什么渲染核心的测试只能断言"键 + 参数"
 *
 * 渲染核心不出字符串（见 `i18n.ts` 的头注）：它只问 `{ key, params }`。于是这一层
 * 能断言的也就只有**问的是哪条键、带了什么参数**。那些键对应的中文钉在应用层
 * （`apps/desktop/src/locales/locales.test.ts`）—— 两处各司其职：
 *
 * * 这里：渲染时问的键与参数对不对（"这一列的标签带上了列名吗"）；
 * * 那边：那条键是什么字、有没有漏翻、占位符替换对不对。
 *
 * ## 形状
 *
 * 不带参数就是键本身；带参数写成 `key[a=1,b=2]` —— 参数名与值都看得见，
 * 于是"带的是哪一列"这种判据写得出来（只交回键名的话，`显示 名` 与 `显示 备注`
 * 分不开，而那正是某条用例要验的东西）。
 *
 * ⚠️ 分隔符那条**单独渲染成 ` · `**：它是"把三段连起来"这件事的可见形状，
 * 渲染成键名的话摘要那条断言会变成一串读不出结构的字符。
 * ⚠️ 这份夹具**不是**一份语言表（它一个中文词都没有）：谁想在这里写中文，
 * 先想清楚那句话该不该由应用层的那张表来钉。
 */

import { MESSAGE_KEYS, type Translator } from './i18n.ts';

/** 见文件头。 */
export const TEST_TRANSLATE: Translator = (message) => {
  if (message.key === MESSAGE_KEYS.tableSummarySeparator) {
    return ' · ';
  }
  const pairs = Object.entries(message.params);
  if (pairs.length === 0) {
    return message.key;
  }
  return `${message.key}[${pairs.map(([name, value]) => `${name}=${value}`).join(',')}]`;
};