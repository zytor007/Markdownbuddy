/**
 * 图块围栏 → 引擎。**纯数据**，能在裸 Node 里跑。
 *
 * ## 为什么这一层要复用 `code/language.ts`，而不是自己写一遍小写化
 *
 * ```mermaid 这个围栏**同时**是"代码块的语言标识"与"图块的引擎标识"。两处各写一套
 * 归一化（小写 / 去空白 / `{.x}` / `language-` 前缀 / 取第一个词），迟早会分叉 ——
 * 而分叉的症状是"某一种写法被认成图、另一种被认成代码"，**不报错**。
 *
 * 所以这里**只**回答一个问题：`normalizeLanguage()` 的结果**在不在引擎集合里**。
 * 归一化的口径只有一个真源（`code/language.ts`），本模块一行小写化都不写。
 *
 * ## 交叉判据：同一个围栏"既是代码块又是图块"是**故意的**
 *
 * `isKnownLanguage('mermaid')` 是 `true` —— 也就是说 ```mermaid 同时会被
 * `code` 插件匹配到。这不是 bug，是**降级路径的前提**：
 *
 * * 图块插件在（本批之后）→ 注册表按优先级选出图块插件，渲染成图；
 * * 图块插件不在 / 被禁用 → 落到 `code` 插件上，渲染成一个**代码块**
 *   （mermaid 源码可读），而不是落进兜底块变成一坨裸文本。
 *
 * ⚠️ 于是真正要守的不变量在**注册表**里：**图块插件的优先级必须严格高于代码块插件**。
 * 低了 = ```mermaid 被当代码块高亮、永远不渲染成图，**且没有任何报错**。
 * 那条断言落在 `blocks.ts`（T8c 接线时补，那里才有两张表可以比）。
 *
 * 本模块能守的是它的前提条件（见 `kind.test.ts`）：
 * 每个引擎名在 `code/language.ts` 里都必须是**规范名**（自身映射到自己），
 * 否则有人把 `mermaid` 改成指向别的语言时，`graphEngineFor` 会静默返回 `null`。
 *
 * ## 本批范围：Mermaid + 图表围栏
 *
 * `docs/04` §3 T8 的范围决定（已与用户确认）：**D2 与 Vega-Lite 本批不做**。
 * 它们今天**不在这张表里**，于是 ```d2 / ```vega-lite 会走代码块那条路 ——
 * 这是诚实的降级，不是缺口。要加引擎时：这里加一个名字 +
 * `blocks.ts` 加一个适配器，没有别的地方要改。
 */

import { normalizeLanguage } from '../code/language.ts';

/**
 * 本批支持的图形引擎。
 *
 * 取值**同时是**围栏上写的规范标识（`code/language.ts` 的规范名），
 * 所以它们必须是 `LANGUAGE_ALIASES` 里的**值**（不是 key 指向别处的那种别名）。
 */
export type GraphEngine = 'chartjs' | 'echarts' | 'mermaid';

/**
 * 全部引擎，**按字典序**。
 *
 * 排序不是为了好看：这张表会被门禁逐个比对（"每个引擎都必须是规范名"），
 * 而"顺序变了"本身不该影响任何判据 —— 排一次序，顺序就不再是一个变量。
 */
export const GRAPH_ENGINES: readonly GraphEngine[] = ['chartjs', 'echarts', 'mermaid'];

const ENGINE_SET: ReadonlySet<string> = new Set<string>(GRAPH_ENGINES);

/**
 * 围栏标识 → 引擎。**不是图块就返回 `null`**。
 *
 * 接受的形态与 `normalizeLanguage` 完全一致（`MMD` / `{.mermaid}` /
 * `language-mermaid` / `mermaid extra` 都认），因为归一化就是**调它**。
 *
 * 返回 `null` 而不是"兜底到 mermaid"：未知围栏不是图块，它该走代码块那条路。
 * 猜错的代价是"一段普通代码被当图去渲染、然后渲染失败降级回源码块"——
 * 用户看到的是自己的代码块莫名其妙闪了一下。
 *
 * ⚠️ 刻意**没有**配一个 `isGraphEngine(x): x is GraphEngine` 的守卫：
 * 那个函数的入参契约是"已经归一化过的字符串"，与这里的"什么写法都吃"不是
 * 同一个问题，两个入口并排放着迟早有人用错（`mmd` 在前者那儿是 `false`、
 * 在这里是 `mermaid`）。真需要"校验一个来路不明的字符串"的地方
 * （跨 Worker 边界的回包）再加，并连着加它的断言。
 */
export function graphEngineFor(raw: string | undefined | null): GraphEngine | null {
  const canonical = normalizeLanguage(raw);
  return ENGINE_SET.has(canonical) ? (canonical as GraphEngine) : null;
}
