/**
 * 图块渲染结果的缓存键。**纯数据**。
 *
 * ## 为什么是"结构化键"而不是 `hash(…)`
 *
 * 实施方案 §4.5 写的是 `key = hash(源码 + 主题 + 宽高 + 引擎版本)`。这里**故意**
 * 没有做哈希，而是把四个维度按固定顺序拼成一个字符串。理由只有一条：
 *
 * **哈希会碰撞，而碰撞在这里是静默故障。** 两块不同的图撞上同一个键，用户看到的
 * 是"这块图显示的是那一块的内容"——两个引擎的产物都是合法 SVG，界面上完全正常，
 * 只有肉眼比对才能发现。32 位哈希在一篇几百张图的文档里碰撞概率已经不可忽略，
 * 而缓存的价值只是省一次渲染。
 *
 * 拼接**不会**碰撞：字段顺序固定、分隔符是 `\u0000`（不可能出现在引擎名 / 版本 /
 * 主题 / 数字里），而唯一可能含 `\u0000` 的 `source` 前面**先放了它的长度** ——
 * 于是"最后一个字段"的起点永远无歧义。这个映射是单射的，有断言钉住。
 *
 * 代价：键里带着源码全文。可以接受 —— 它缓存的那张 SVG 本来就比源码大得多，
 * 且生命周期只有一次解析（`docs/04` 的"结果缓存"从来不是跨会话缓存）。
 *
 * ## 四个维度缺一不可（每一条都对应一种"不报错但界面错"）
 *
 * | 缺了 | 症状 |
 * |---|---|
 * | 源码 | 改一行图不变 —— 缓存键根本没反映内容 |
 * | 主题 | 换主题后还是旧配色（mermaid 把颜色**内联**在 SVG 里，换 CSS 无效，见 §4.5） |
 * | 宽高 | 不同宽度复用同一张图，排版错位（`useMaxWidth: false` 或换行重排时尤其明显） |
 * | 引擎版本 | 升级引擎后用户看到的还是旧图，而"为什么没生效"要查到缓存才想得到 |
 *
 * ⚠️ **版本号必须从注入的适配器拿**（`createMermaidAdapter({ render, version })`），
 * 不许在这里手写常量：手写的那个数字在升级引擎时**没有人会想起去改**，
 * 于是"引擎版本"这一维事实上恒为常数、等于没做。
 *
 * ## 非有限宽高：**抛**，不是夹取
 *
 * 与 `registry.estimateHeight`（非有限 → 兜底成默认高度）**刻意相反**，理由是两个
 * 数的来源不同：
 *
 * * 高度估算吃的是**用户文档**，文档里什么都有可能，只能兜底；
 * * 宽高只有一个来源 —— 调用方自己量出来的容器尺寸。非有限**只可能**是调用方
 *   把 `undefined` / `NaN` 当 number 传了进来，属于程序错误。
 *
 * 而这里的错误不能兜底：把所有坏宽高夹成同一个值 = 它们**共用一个键** =
 * 不同宽度的图互相串台。这与"值域守卫抛"（`virtual/fenwick.ts` 的 `HeightIndexError`）
 * 是同一条口径。抛在开发期当场暴露，比上线后看图串台便宜得多。
 *
 * ## 宽高取整：杀掉亚像素抖动，不做分桶
 *
 * `getBoundingClientRect().width` 给的是小数（`800.5`），而同一套布局反复量出来的
 * 值可能差最后几位（`800.4999999999999`）—— 那会让缓存**永远不命中**，且没人看得出
 * 为什么。所以取整到整像素。
 *
 * **不做更粗的分桶**（比如按 64px 一档）：那正是上面"缺宽高"那一行的病 ——
 * 不同宽度复用同一张图。缓存命中率不够是 T12 拿实测数据说话的事，
 * 现在先把正确性钉死。
 */

import { type GraphEngine } from './kind.ts';

/**
 * 渲染时用的主题。
 *
 * ⚠️ 与 `@markdownbuddy/md-tokens` 的 `ThemeName` 是**同一个概念、两个文件**
 * （`md-render` 不引 `md-tokens`：渲染核心零运行时依赖，连 workspace 依赖也不加）。
 * "两个文件里的同一份口径"正是本项目最常出静默故障的形态，所以由一条**跨文件门禁**
 * 钉住（`apps/desktop/src/styles/app.test.ts` 里那条比对两个类型取值的用例）。
 *
 * 用**枚举名**而不是原始色值：色值随设计令牌改版而变，写进键里等于每次调色
 * 都把整篇文档的图重渲染一遍，而"为什么换主题这么慢"没人查得到。
 */
export type GraphTheme = 'dark' | 'light';

/** 缓存键的输入。四维 + 引擎身份，缺一不可（见文件头那张表）。 */
export interface GraphCacheKeyInput {
  /** 哪个引擎渲染的。 */
  readonly engine: GraphEngine;
  /**
   * 引擎版本号。**由适配器给**（见文件头），不许调用方手写。
   * 空串是合法的（测试替身），但那时键里会留一个空字段 —— 不会与别的版本撞。
   */
  readonly engineVersion: string;
  /** 图块源码原文（围栏里的内容）。 */
  readonly source: string;
  /** 主题。 */
  readonly theme: GraphTheme;
  /** 容器宽度（px）。 */
  readonly width: number;
  /** 容器高度（px）。 */
  readonly height: number;
}

/** 缓存键算不出来。只可能是调用方把非有限的宽高传了进来。 */
export class GraphCacheKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphCacheKeyError';
  }
}

/**
 * 字段分隔符。
 *
 * `\u0000`（NUL）：它不可能出现在引擎名 / 版本号 / 主题 / 数字里，而唯一可能含它的
 * `source` 前面先放了长度（见文件头）。换成一个"不太可能出现"的可见字符
 * （`|` / `\x1f`）就只是**不太可能**，而这里的判据要的是**不可能**。
 */
export const GRAPH_CACHE_KEY_SEPARATOR = '\u0000';

/** 非有限 / 负数的宽高 → 抛。见文件头"非有限宽高：抛，不是夹取"。 */
function requireExtent(value: number, name: string): number {
  if (!Number.isFinite(value)) {
    throw new GraphCacheKeyError(
      `图块缓存键的 ${name} 必须是有限数，拿到 ${String(value)}。` +
        `（它来自调用方量的容器尺寸；非有限 = 把 undefined / NaN 当 number 传了。` +
        `这里不许夹取 —— 夹取会让所有坏值共用同一个键，不同宽度的图互相串台。）`,
    );
  }
  if (value < 0) {
    throw new GraphCacheKeyError(`图块缓存键的 ${name} 不能是负数，拿到 ${String(value)}。`);
  }
  // 取整杀掉亚像素抖动（见文件头）。
  return Math.round(value);
}

/**
 * 算缓存键。
 *
 * **同一个四元组永远给同一个字符串；任何一个维度变了，字符串必变。**
 * 这两条都有断言（`cache-key.test.ts`），第二条尤其重要 ——
 * "换了主题键没变"就是"换主题后还是旧配色"的成因。
 */
export function graphCacheKey(input: GraphCacheKeyInput): string {
  const width = requireExtent(input.width, 'width');
  const height = requireExtent(input.height, 'height');

  return [
    input.engine,
    input.engineVersion,
    input.theme,
    String(width),
    String(height),
    // 长度放在源码**之前**：`source` 是唯一可能含分隔符的字段，先给出长度，
    // "最后一个字段"的起点就无歧义了（见文件头）。
    String(input.source.length),
    input.source,
  ].join(GRAPH_CACHE_KEY_SEPARATOR);
}
