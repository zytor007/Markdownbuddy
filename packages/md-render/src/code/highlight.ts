/**
 * 代码高亮的契约层。**纯数据**，能在裸 Node 里跑，也能原样跨 Worker 边界。
 *
 * ## 这个模块唯一真正重要的性质：高亮**不许改动一个字符**
 *
 * Prism / Shiki 这一层做的事情是"把一串字符切成带语义的片段"，但它同时
 * 极易犯一类错：把转义、实体、`<span>` 的尖括号、尾换行、CRLF 弄丢或弄重。
 * 后果不是"高亮不好看"，而是**用户复制出去的代码是坏的** —— 而且他在
 * 编辑器里看到的还是对的（因为渲染层重新转义了），于是这个错误能一路
 * 活到用户粘贴进 IDE 的那一刻。
 *
 * 所以本模块把这件事做成**可执行的不变量**：
 *
 * ```text
 * tokens.map(t => t.text).join('') === source      ← 逐字符相等，不是"长度相等"
 * ```
 *
 * `highlight()` 在**唯一出口**处校验它。校验不过 → **降级为单条纯文本 token**，
 * 而不是把切坏的结果渲染出去（`degraded: true` 让上层可以上报）。
 *
 * 这与 `md-fs` 的往返字节校验是同一类设计：**宁可退化成不好看，不可静默损坏内容。**
 *
 * ## 为什么不在这里直接依赖 Prism
 *
 * 与 `blocks.ts` 的 `BlockMetrics` 同一理由：依赖方向单向，也为了能单测。
 * 这里定义契约 + 一个纯文本实现 + 一张可插 tokenizer 的注册表；
 * 真正的 Prism 适配器由应用层注入（也可以在 Worker 里注入同一份）。
 * 于是"契约对不对"可以在裸 Node 里验，"Prism 接得对不对"另有其测试。
 */

import { normalizeLanguage, PLAIN_TEXT } from './language.ts';

/**
 * 高亮后的一段。
 *
 * 刻意**不是** HTML 字符串：一是跨 Worker 边界要结构化克隆，二是
 * 让"字符没丢"这件事可以在数据层直接断言（HTML 里夹杂了标签，没法直接比）。
 */
export interface CodeToken {
  /** 这一段的原文。**所有片段按序拼接必须逐字符等于输入。** */
  readonly text: string;
  /** 语义作用域（`keyword` / `string` / `comment` …）。纯文本片段是 `null`。 */
  readonly scope: string | null;
}

/**
 * 一个语言的词法分析器。
 *
 * **必须是纯函数**：同样的输入必须给出同样的输出，且不许读 DOM / 全局状态 ——
 * 否则"Worker 里跑"与"主线程降级跑"会得到两份不同的结果，
 * 而用户只是刷新了一下页面就换了套高亮。
 */
export type Tokenizer = (source: string) => readonly CodeToken[];

/** 高亮结果。可序列化。 */
export interface HighlightResult {
  /**
   * 归一化后的语言 id。**未知语言原样保留**（只做小写）——
   * 它是要显示给用户看的标签，不是"降级后的名字"。见 `language.ts` 头注。
   */
  readonly language: string;
  /** 是否降级为纯文本（没有 tokenizer / tokenizer 抛错 / 覆盖校验不过）。 */
  readonly degraded: boolean;
  /** 降级的原因，便于上报与测试；没降级时是 `null`。 */
  readonly degradedReason: string | null;
  readonly tokens: readonly CodeToken[];
}

/** 把整段源码包成一条纯文本 token。这是**永远安全**的兜底。 */
export function plainTokens(source: string): readonly CodeToken[] {
  return [{ text: source, scope: null }];
}

/** 没高亮的纯文本结果。 */
export function plainResult(
  language: string,
  source: string,
  reason: string | null = 'plain-text',
): HighlightResult {
  return {
    language: normalizeLanguage(language),
    degraded: true,
    degradedReason: reason,
    tokens: plainTokens(source),
  };
}

/** 覆盖校验的结论。 */
export interface CoverageCheck {
  readonly ok: boolean;
  /** 复拼出来的文本。不相等时用来定位丢/重在哪。 */
  readonly joined: string;
  readonly reason: string | null;
}

/**
 * 校验 token 序列是否**逐字符**还原了源码。
 *
 * 单独导出，供三处用：`highlight()` 的出口、tokenizer 作者自测、
 * 以及测试里对"故意切坏"的探针。
 */
export function checkCoverage(source: string, tokens: readonly CodeToken[]): CoverageCheck {
  if (!Array.isArray(tokens)) {
    return { ok: false, joined: '', reason: 'tokenizer 没有返回数组' };
  }

  let joined = '';
  for (const token of tokens) {
    if (token === null || typeof token !== 'object' || typeof token.text !== 'string') {
      return { ok: false, joined, reason: '有 token 不是 { text: string, scope } 形状' };
    }
    joined += token.text;
  }

  if (joined !== source) {
    // 报出"差在哪"比只报"不相等"有用得多：丢一个换行和丢一整段，
    // 修法完全不同，而它们在这里长得一样。
    const where = firstDifference(source, joined);
    return {
      ok: false,
      joined,
      reason: `拼回来与源码不一致（首个差异在第 ${where} 个字符；源码 ${String(source.length)} 字符，拼回 ${String(joined.length)} 字符）`,
    };
  }

  return { ok: true, joined, reason: null };
}

/** 第一个不同的下标；完全相同则返回较短者的长度。 */
function firstDifference(expected: string, actual: string): number {
  const limit = Math.min(expected.length, actual.length);
  for (let index = 0; index < limit; index += 1) {
    if (expected[index] !== actual[index]) {
      return index;
    }
  }
  return limit;
}

/** 高亮注册表。 */
export interface HighlightRegistry {
  /** 登记一个语言的 tokenizer。同一个语言重复登记会**当场抛**（静默覆盖查不出来）。 */
  register(language: string, tokenizer: Tokenizer): void;
  has(language: string): boolean;
  /** 已登记的语言 id，排序后。 */
  languages(): readonly string[];
  /**
   * 高亮。**永不抛错**。
   * 没有 tokenizer / tokenizer 抛错 / 覆盖校验不过 → 降级为纯文本。
   */
  highlight(source: string, language: string): HighlightResult;
}

/** 注册表配置错误。 */
export class HighlightRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HighlightRegistryError';
  }
}

/**
 * 建一张高亮注册表。
 *
 * 注册时的键会被 `normalizeLanguage()` 归一 —— 于是 `register('rs', …)` 与
 * `register('rust', …)` 会撞车并被**拒绝**，而不是留下两个只有大小写不同的条目
 * （那会让"查得到 / 查不到"取决于调用方写的是哪个别名）。
 */
export function createHighlightRegistry(entries?: Iterable<readonly [string, Tokenizer]>): HighlightRegistry {
  const tokenizers = new Map<string, Tokenizer>();

  const registry: HighlightRegistry = {
    register(language, tokenizer) {
      const key = normalizeLanguage(language);
      if (key === PLAIN_TEXT) {
        // 纯文本不该有 tokenizer：那会让"降级"和"正常"走同一条路，
        // 于是"降级发生过"这件事再也没法从结果里看出来。
        throw new HighlightRegistryError(`不能给 ${PLAIN_TEXT} 登记 tokenizer：它就是降级目的地。`);
      }
      if (tokenizers.has(key)) {
        throw new HighlightRegistryError(`语言 ${key} 已经登记过 tokenizer（重复登记会让后者静默覆盖前者）。`);
      }
      if (typeof tokenizer !== 'function') {
        throw new HighlightRegistryError(`语言 ${key} 的 tokenizer 不是函数。`);
      }
      tokenizers.set(key, tokenizer);
    },
    has(language) {
      return tokenizers.has(normalizeLanguage(language));
    },
    languages() {
      return [...tokenizers.keys()].sort();
    },
    highlight(source, language) {
      const key = normalizeLanguage(language);
      const tokenizer = tokenizers.get(key);

      if (tokenizer === undefined) {
        // 未知语言不是错误，是**预期内**的降级路径。注意 language 仍是原语言原文，
        // 只有 tokens 退化成纯文本。
        return plainResult(key, source, key === PLAIN_TEXT ? 'plain-text' : 'no-tokenizer');
      }

      let produced: readonly CodeToken[];
      try {
        produced = tokenizer(source);
      } catch (error) {
        // tokenizer 抛错**不许**冒泡：一个语言的语法没写完，不该让整个文档白屏。
        const message = error instanceof Error ? error.message : String(error);
        return plainResult(key, source, `tokenizer-threw: ${message}`);
      }

      const coverage = checkCoverage(source, produced);
      if (!coverage.ok) {
        // 最要紧的一支：切坏了就**不要用**。这里如果图省事直接返回 produced，
        // 用户复制的代码就是坏的了。
        return plainResult(key, source, `coverage-failed: ${String(coverage.reason)}`);
      }

      return { language: key, degraded: false, degradedReason: null, tokens: produced };
    },
  };

  for (const [language, tokenizer] of entries ?? []) {
    registry.register(language, tokenizer);
  }

  return registry;
}
