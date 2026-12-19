/**
 * 语言表的**公共零件**：占位符语法、替换，以及"按表查词"。
 *
 * ## 为什么单独一个文件
 *
 * 这一层里没有一样东西与"哪门语言"有关 —— 两份语言表、两个查表器都走它。
 * 塞进 `zh-CN.ts` 的话，`en-US.ts` 就得反过来 import 中文表（"英文表依赖中文表"），
 * 而 `i18n.ts` 又要同时 import 两份表，三份文件绕成一个圈。分开就没有圈。
 *
 * ## 三条口径（T12d 定下，T12d2 继续用）
 *
 * 1. **占位符写法只有一种**：`{名字}`，名字只允许 `[a-zA-Z0-9_]`。不许嵌套、
 *    也没有默认值语法 —— 这两样都会把"翻译"变成"写一个小模板引擎"，
 *    而这里要的只是替换。
 * 2. **查不到键就交回键本身**（不是空串、也不抛错）：屏幕上出现 `code.fold.more`
 *    这样的串，一眼看得出漏翻、还能直接 grep；空串在界面上是"这里本来就没字"，
 *    抛错会把一次漏翻升级成一次崩溃。
 * 3. **占位符查不到参数时原样留着**：`{count}` 就显示成 `{count}` —— 同上，
 *    宁可露出一个没替换的占位符，也不要静默变成一个空字符串。
 */

import type { Message } from '@markdownbuddy/md-render';

/**
 * 占位符。`global` 是必须的：同一个占位符出现两次也要全换掉。
 *
 * ⚠️ **导出它**：`tools/check-locale-keys.mjs` 要拿同一个正则去抽两张表的占位符名集合
 * —— 各写一份的话，"门禁认为合法的占位符"与"真正会被替换的占位符"
 * 迟早会分叉，而分叉的症状恰恰是"门禁全绿、屏幕上却露着 `{count}`"。
 */
export const PLACEHOLDER_PATTERN = /\{([a-zA-Z0-9_]+)\}/g;

/**
 * 把模板里的 `{名字}` 换成参数值。
 *
 * ⚠️ 替换串里 `$` 有特殊含义（`$&` / `$1` 是反向引用），所以这里用**函数形式**
 * 的替换而不是字符串形式 —— 参数值里带 `$&` 时字符串形式会把它当模式替换，
 * 屏幕上就会莫名其妙地冒出一段模板原文（`locales.test.ts` 有一条钉着它）。
 */
export function formatMessage(
  template: string,
  params: Readonly<Record<string, string>>,
): string {
  return template.replace(PLACEHOLDER_PATTERN, (whole, name: string) => params[name] ?? whole);
}

/**
 * 按一张表查一条词。
 *
 * 表是泛型的（`K extends string`）而不是 `Record<string, ...>`：表本身声明成
 * `Record<MessageKey | GraphNoteKey, string>`，那样一张**没有下标签名**的表
 * 直接传不进来，每个调用方都得写一次 `as`（T12d 那版就是这么写的）。
 * 泛型把那次转型收进函数里，只留一处。
 *
 * 按字符串查是必须的：`Message.key` 在类型上就是 `string`（第三方键也进得来），
 * 查不到就走"交回键本身"那条路。
 */
export function translateWith<K extends string>(
  table: Readonly<Record<K, string>>,
  message: Message,
): string {
  const template = (table as Readonly<Record<string, string | undefined>>)[message.key];
  if (!Object.hasOwn(table, message.key) || typeof template !== 'string') {
    return message.key;
  }
  return formatMessage(template, message.params);
}
