/**
 * 图表围栏的配置解析。**纯数据**，能在裸 Node 里跑。
 *
 * ## 只认**严格 JSON**，这是安全决策不是风格偏好
 *
 * `docs/02` §4.5 把 Vega-Lite 列为"**默认禁用**（需执行表达式，安全面大）"。
 * 那条判断同样适用于任何"配置里能写函数"的引擎 —— Chart.js 的 `formatter`、
 * ECharts 的 `label.formatter` / `tooltip.formatter` 都收函数，而支持它们的唯一
 * 途径是 `new Function(...)` 或 `eval`，也就是**把用户文档变成可执行代码**。
 *
 * 一份 Markdown 会从任何地方来（clone 下来的仓库、别人发来的附件、网页复制）。
 * 一个能被 `new Function` 执行配置的阅读器，等于把"打开一篇文档"变成"运行一段
 * 陌生代码" —— 而这条红线一旦打开，后面所有"这个配置项要不要支持函数"的讨论
 * 都失去了前提。
 *
 * 所以这里**只调 `JSON.parse`**：它没有表达式、没有函数、没有原型链访问，
 * 它甚至连注释和尾逗号都不认。副作用是"能表达的东西少一些" —— 那是**代价**，
 * 不是缺口，并且这个代价换来了一条可断言的边界（见下）。
 *
 * ## 边界要**有断言**，不能只写在注释里
 *
 * "JSON 挡住函数"这件事听起来显然，但它有两个方向的坏法：
 *
 * * 有人为了"支持 formatter"把 `JSON.parse` 换成 `JSON.parse` 加一个 fallback 的
 *   `new Function` —— 那时**没有任何用例会红**；
 * * 有人把 `JSON.parse` 换成 `JSON5` / `eval` 想支持注释 —— 同样不会红。
 *
 * 所以 `config.test.ts` 里有一组**反向用例**：函数字面量、箭头函数、模板串、
 * `new Date()`、注释、尾逗号、单引号键 —— 逐个断言**被判失败**。它们不是为了
 * 证明"我们支持 JSON"，而是为了证明"我们不支持别的"。
 *
 * ## 空对象也算读不出来
 *
 * `{}` 是合法 JSON，但 ECharts 拿它渲染出来是一张**空白画布**（一个 `fill="none"`
 * 的 `rect`），而 §4.5 明令"绝不显示红色报错框或**空白**"。用户写了
 * ` ```echarts\n{}\n``` ` 时，他看到源码块加一行小字，比看到一块什么都没画的白框
 * 要好得多 —— 后者看起来像渲染器坏了。
 *
 * 所以判据是"**至少有一个键**"，不是"是合法 JSON"就够。这与
 * `graph/mermaid.ts` 把"空串产物"判成 `empty-output` 是同一条立场：
 * 引擎没报错 ≠ 用户看到了东西。
 */

/** 解析结果。判别联合 —— `ok` 为 `true` 时 `config` 已被收窄。 */
export type GraphConfigResult =
  | { readonly ok: true; readonly config: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly detail: string };

/**
 * 把围栏源码解析成一份图表配置。
 *
 * @param source 围栏里的源码原文。**不 trim 之后再交给 `JSON.parse`** ——
 *   前后空白 JSON 本来就允许，让 `JSON.parse` 自己去处理，本函数只在
 *   "整段都是空白"这个**更早**的判据上用一次 `trim()`。
 */
export function parseGraphConfig(source: string): GraphConfigResult {
  // 先挡"整段空白"。不挡的话 `JSON.parse('')` 抛出的消息是
  // "Unexpected end of JSON input" —— 那句话把"用户写了个空围栏"说成了
  // "JSON 语法错"，排查方向会被带偏。
  if (source.trim() === '') {
    return { ok: false, detail: '围栏里没有内容' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    // 原样带出 `JSON.parse` 的消息：它是排查线索（"第几行第几个字符"），
    // 不是界面文案（文案由 `fallback.ts` 的文案键给）。
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `JSON 解析失败：${message}` };
  }

  // `null` 要单独判：`typeof null === 'object'`，漏了这一句它会一路走到
  // `Object.keys(null)` 上炸掉（那是一个**在异步回调里**的抛，没人接得住）。
  if (parsed === null) {
    return { ok: false, detail: 'JSON 的顶层是 null（要一个对象）' };
  }
  if (Array.isArray(parsed)) {
    // 顶层数组是"看起来像但语义不对"的典型：ECharts 的 option 是对象，
    // 而数组会被它当成一份没有键的配置、安静地画出空白。
    return { ok: false, detail: 'JSON 的顶层是数组（要一个对象）' };
  }
  if (typeof parsed !== 'object') {
    return { ok: false, detail: `JSON 的顶层是 ${typeof parsed}（要一个对象）` };
  }

  const config = parsed as Record<string, unknown>;
  if (Object.keys(config).length === 0) {
    // 见文件头"空对象也算读不出来"。
    return { ok: false, detail: 'JSON 的顶层是空对象（画出来是空白）' };
  }

  return { ok: true, config };
}
