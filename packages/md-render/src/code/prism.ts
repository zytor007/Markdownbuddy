/**
 * Prism 适配器：把 Prism 的嵌套 token 流接到 [`./highlight.ts`] 的契约上。
 *
 * ## 为什么不 `import 'prismjs'`
 *
 * 与 `blocks.ts` 的 `BlockMetrics`、`highlight.ts` 的 tokenizer 同一理由：
 * 依赖方向单向。`md-render` 的核心是纯数据层，Prism 由**应用层注入**
 * （`PrismLike` 是结构类型，不 import 它的类型）。好处有三个：
 *
 * 1. `md-render` 的运行时依赖仍然只有 `markdown-it`；
 * 2. 适配器的**全部逻辑**能在裸 Node 里测（测试自己 require 真的 Prism）；
 * 3. 主线程与 Worker 注入同一份实现，不会出现两份高亮结果。
 *
 * ## 装载顺序不是"优化"，不按顺序会**崩**
 *
 * `prism-cpp.js` 内部是 `Prism.languages.extend('c', {…})`。只加载 `cpp` 不加载 `c`，
 * 会在**模块加载期**抛 `TypeError: Cannot set properties of undefined` ——
 * 一个手写的组件清单漏掉 `c`（`cpp` 的隐藏依赖）就能让整个应用起不来。
 * 所以这里把 `components.json` 的依赖关系照抄成数据，并且：
 *
 * * `resolveComponentLoadOrder()` 做拓扑排序，**依赖在前**，且对环 / 未知依赖**当场抛**；
 * * `prism.test.ts` 里有一条**一致性门禁**：这张表必须与真的
 *   `prismjs/components.json` 逐条相等 —— 上游改了依赖关系，那条会红。
 *
 * ## token 类型的形态（实测得出，别凭想象写）
 *
 * * `tokenize()` 返回 `(string | Token)[]`，`Token.content` **可以是数组**。
 *   python 的 f-string 就是 `string-interpolation` 套 `interpolation`。
 * * 类型的正式写法可以**含空格**（`Prism.Token` 原样保留，例如自定义语法的
 *   `'foo bar'`）。实测 12 个内置语法今天都不产生这种类型，但数据层**不许**
 *   假设它没有空格 —— 所以 `scope` 原样保留，拆成 CSS class 是渲染层的事。
 * * 数字字面量的 `content` 是**字符串**（`"1"` 而不是 `1`）。仍然对非字符串
 *   做 `String()` 兜底：Prism 的 `Token` 容得下数字，别处的手写语法就可能塞。
 */

import {
  type CodeToken,
  createHighlightRegistry,
  type HighlightRegistry,
  type Tokenizer,
} from './highlight.ts';
import { canonicalLanguages, LANGUAGE_ALIASES, PLAIN_TEXT } from './language.ts';

// ---------------------------------------------------------------------------
// Prism 的结构类型（不 import prismjs）
// ---------------------------------------------------------------------------

/** Prism 的 `Token`。只描述我们用得到的字段。 */
export interface PrismTokenLike {
  readonly type: string;
  /**
   * ⚠️ 这里刻意留了 `PrismTokenLike` 这一支：`Prism.Token` 允许把单个 token 当
   * content（`new Prism.Token(type, anotherToken)`）。只写"字符串或数组"的话，
   * 那一支就成了类型上的不可能，展平代码里对它的处理会被当成死代码删掉。
   */
  readonly content: string | number | PrismTokenLike | readonly (string | PrismTokenLike)[];
}

/** `Prism.tokenize()` 的返回。 */
export type PrismTokenStream = readonly (string | PrismTokenLike)[];

/** 我们用到的那一小部分 Prism。 */
export interface PrismLike {
  readonly languages: Readonly<Record<string, unknown>>;
  tokenize(text: string, grammar: unknown): PrismTokenStream;
}

// ---------------------------------------------------------------------------
// 组件与依赖
// ---------------------------------------------------------------------------

/**
 * 要装载的 Prism 组件 → 它依赖的组件。
 *
 * **照抄 `prismjs/components.json`**（这里取的是闭包，含 `c` / `clike` / `css` /
 * `markup` 这些不直接对应用户围栏、但被别的语法 `extend` 的基础语法）。
 * 别手改：`prism.test.ts` 有一条门禁逐条比对上游。
 *
 * | 组件 | 依赖 | 为什么不能省 |
 * |---|---|---|
 * | `cpp` | `c` | `extend('c', …)`；不先加载 `c` 会**在加载期抛错** |
 * | `c` | `clike` | 同上 |
 * | `javascript` / `csharp` | `clike` | 同上 |
 * | `typescript` | `javascript` | |
 * | `jsx` | `javascript` `markup` | |
 * | `tsx` | `jsx` `typescript` | |
 * | `json5` | `json` | |
 * | `markdown` | `markup` | |
 * | `scss` / `less` | `css` | |
 * | `shell-session` | `bash` | |
 */
export const PRISM_COMPONENT_REQUIRES: Readonly<Record<string, readonly string[]>> = {
  bash: [],
  c: ['clike'],
  clike: [],
  cpp: ['c'],
  csharp: ['clike'],
  css: [],
  diff: [],
  graphql: [],
  ini: [],
  javascript: ['clike'],
  json: [],
  json5: ['json'],
  jsx: ['javascript', 'markup'],
  latex: [],
  less: ['css'],
  markdown: ['markup'],
  markup: [],
  mermaid: [],
  python: [],
  regex: [],
  rust: [],
  scss: ['css'],
  'shell-session': ['bash'],
  sql: [],
  toml: [],
  tsx: ['jsx', 'typescript'],
  typescript: ['javascript'],
  yaml: [],
};

/**
 * 规范语言 id → **装载用的组件名**。只列两者不一致的那几个。
 *
 * `html` 是唯一一处：Prism 的语法键与组件名都叫 `markup`，`html` 只是挂在它
 * 身上的别名（实测 `Prism.languages.html === Prism.languages.markup`）。
 * 所以**查表**用 `html` 没问题（别名同一个对象），**装载**必须用 `markup`。
 *
 * 顺带记一条突变验证的结论：把 `createPrismTokenizer()` 里的这层映射去掉，
 * 测试**不红** —— 因为今天的每一处不一致都恰好被 Prism 自己注册成了别名。
 * 也就是说这张映射真正承重的地方是**装载那一步**。留着它是因为"两个地方用同一个键"
 * 才是稳的：将来出现一个"组件名与语言键不同、且没有别名"的语言时，只映射一处的写法会当场裂开。
 */
export const PRISM_COMPONENT_FOR_LANGUAGE: Readonly<Record<string, string>> = {
  html: 'markup',
};

/**
 * 我们认得、但**今天没有**对应 Prism 语法的规范语言。
 *
 * 显式列出而不是"查不到就跳过"，理由与 `raw-html` / `chart` 一致：
 * 静默跳过会让"标签显示了、代码却永远不高亮"变成一个没人发现的状态。
 * 有了这张表，`createPrismHighlightRegistry()` 碰到表外的缺失语法会**当场抛**。
 *
 * `typst`：prismjs 1.29 没有它（核对了 `components.json` 的 298 个语言）。
 * 它是 T11（Markdown → Typst 导出）会用到的高亮，届时要自己写 tokenizer 或换高亮器。
 *
 * `chartjs` / `echarts`（T8 加的）：这两个名字进别名表是为了让图块围栏在
 * **图块插件缺席**时能降级成一个代码块（见 `graph/kind.ts` 头注）。而 prismjs
 * 1.29 的 298 个语言里**一个 `chart` / `echart` 开头的都没有**（实测
 * `components.json`：`chart*` / `echart*` 均为空）—— 于是它们会走到这里。
 *
 * ⚠️ 注意 `mermaid` **不在这张表里**：prismjs 有 `prism-mermaid.js`，
 * 所以 ```mermaid 在图块插件缺席时是一个**带高亮**的代码块。这不是巧合，
 * 是"降级也要好看"这条要求的兑现方式。
 */
export const PRISM_LANGUAGES_WITHOUT_GRAMMAR: readonly string[] = ['chartjs', 'echarts', 'typst'];

/** 默认要注册的语言：别名表里的规范名，去掉纯文本与"没有语法"的那些。 */
export function defaultPrismLanguages(): readonly string[] {
  const withoutGrammar = new Set(PRISM_LANGUAGES_WITHOUT_GRAMMAR);
  return canonicalLanguages().filter((language) => language !== PLAIN_TEXT && !withoutGrammar.has(language));
}

/**
 * 拓扑排序出装载顺序：**依赖一定排在依赖者前面**。
 *
 * 确定性（同一输入永远同一输出）是刻意的：加载顺序影响了 `Prism.languages` 的
 * 注册顺序，不确定的顺序会让"换个 import 顺序高亮就变了"这类问题无法复现。
 * 同层按字典序。
 *
 * @throws 遇到环、或依赖了一个不在表里的组件时抛错。**不跳过** ——
 *   漏一个依赖的后果是加载期崩溃，宁可在这里就带着名字炸。
 */
export function resolveComponentLoadOrder(
  requires: Readonly<Record<string, readonly string[]>> = PRISM_COMPONENT_REQUIRES,
): readonly string[] {
  const names = Object.keys(requires).sort();
  const known = new Set(names);

  for (const name of names) {
    for (const dependency of requires[name] ?? []) {
      if (!known.has(dependency)) {
        throw new Error(
          `Prism 组件 ${name} 依赖 ${dependency}，但后者不在清单里。` +
            `（漏依赖的后果是 prism-${dependency}.js 没加载，而加载 ${name} 时会直接抛错。）`,
        );
      }
    }
  }

  const ordered: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();

  const visit = (name: string): void => {
    const current = state.get(name);
    if (current === 'done') {
      return;
    }
    if (current === 'visiting') {
      throw new Error(`Prism 组件依赖成环：${name} 又绕回了自己。`);
    }
    state.set(name, 'visiting');
    // `requires[name]` 里已排过序，遍历顺序因而确定。
    for (const dependency of [...(requires[name] ?? [])].sort()) {
      visit(dependency);
    }
    state.set(name, 'done');
    ordered.push(name);
  };

  for (const name of names) {
    visit(name);
  }

  return ordered;
}

// ---------------------------------------------------------------------------
// 展平：嵌套 token 流 → 扁平 CodeToken[]
// ---------------------------------------------------------------------------

/**
 * 把 Prism 的嵌套 token 流展平成一维的 `CodeToken[]`。
 *
 * **纯函数，且保证逐字符覆盖**（出口有 `checkCoverage` 复核，测试也直接断言）。
 *
 * 作用域继承规则：**没有自己类型的叶子文本继承最近一层祖先的类型**。
 * 例：python 的 f-string 是 `string-interpolation` 套 `interpolation` 套文字，
 * 那对反引号里的字面文本应当算 `string-interpolation` 而不是"无作用域"。
 * 有自己类型的 token 一律用自己的类型（更具体，覆盖祖先）。
 */
export function flattenPrismTokens(stream: PrismTokenStream): readonly CodeToken[] {
  const flat: CodeToken[] = [];
  collect(stream, null, flat);
  return mergeAdjacent(flat);
}

function collect(
  stream: PrismTokenStream | readonly PrismTokenLike[],
  inherited: string | null,
  out: CodeToken[],
): void {
  for (const entry of stream) {
    if (typeof entry === 'string') {
      push(out, entry, inherited);
      continue;
    }
    if (entry === null || typeof entry !== 'object') {
      // Prism 不会产出这种东西；真出现了也当普通文本，免得整块降级。
      push(out, String(entry), inherited);
      continue;
    }

    const { type, content } = entry;
    if (typeof content === 'string') {
      push(out, content, type);
      continue;
    }
    if (typeof content === 'number') {
      push(out, String(content), type);
      continue;
    }
    if (Array.isArray(content)) {
      collect(content as readonly (string | PrismTokenLike)[], type, out);
      continue;
    }
    if (content !== null && typeof content === 'object') {
      // 单个嵌套 Token（Prism.Token 允许这么构造）。
      collect([content as PrismTokenLike], type, out);
      continue;
    }
    // undefined / boolean 之类：按文本处理。
    push(out, String(content), type);
  }
}

/** 只推非空片段。空串对文本没有贡献，留着只会多一个 DOM 节点。 */
function push(out: CodeToken[], text: string, scope: string | null): void {
  if (text === '') {
    return;
  }
  out.push({ text, scope });
}

/**
 * 合并相邻的**同作用域**片段。
 *
 * Prism 经常把同类型的文本切成好几段（一个字符串里多个转义序列）。合并之后
 * DOM 节点数明显下降，而**文本一字不动** —— 合并只在 `scope` 相同时发生，
 * 因此不可能改变渲染结果。
 */
export function mergeAdjacent(tokens: readonly CodeToken[]): readonly CodeToken[] {
  const merged: CodeToken[] = [];
  for (const token of tokens) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.scope === token.scope) {
      merged[merged.length - 1] = { text: last.text + token.text, scope: last.scope };
      continue;
    }
    merged.push(token);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 造一个走 Prism 的 tokenizer。
 *
 * 找不到语法时**抛错**，而不是返回纯文本：注册表只该给真的有语法的语言登记
 * tokenizer，走不到这条路；真走到了说明配置错了，而 `registry.highlight()`
 * 会把异常接住降级（理由会写成 `tokenizer-threw`，便于定位）。
 */
export function createPrismTokenizer(Prism: PrismLike, language: string): Tokenizer {
  const key = PRISM_COMPONENT_FOR_LANGUAGE[language] ?? language;
  const grammar = Prism.languages[key];
  if (grammar === undefined) {
    throw new Error(`Prism 里没有语言 ${language}（查的是 ${key}）的语法 —— 先确认组件加载过。`);
  }
  return (source: string) => flattenPrismTokens(Prism.tokenize(source, grammar));
}

/**
 * 建一张由 Prism 驱动的高亮注册表。
 *
 * @param languages 要注册的规范语言 id。默认取别名表里的全部规范名（去掉纯文本）。
 * @throws 某个语言在 Prism 里没有语法、又不在 `PRISM_LANGUAGES_WITHOUT_GRAMMAR` 里时抛错 ——
 *   这正是"标签显示了但永远不高亮"的入口，必须当场发现而不是等用户来报。
 */
export function createPrismHighlightRegistry(
  Prism: PrismLike,
  options: { languages?: readonly string[] } = {},
): HighlightRegistry {
  const languages = options.languages ?? defaultPrismLanguages();
  const withoutGrammar = new Set(PRISM_LANGUAGES_WITHOUT_GRAMMAR);

  const entries: (readonly [string, Tokenizer])[] = [];
  const missing: string[] = [];

  for (const language of [...languages].sort()) {
    const key = PRISM_COMPONENT_FOR_LANGUAGE[language] ?? language;
    if (Prism.languages[key] === undefined) {
      if (!withoutGrammar.has(language)) {
        missing.push(language);
      }
      continue;
    }
    entries.push([language, createPrismTokenizer(Prism, language)]);
  }

  if (missing.length > 0) {
    throw new Error(
      `这些语言在 Prism 里没有语法，会静默变成"标签在、高亮不在"：${missing.join('、')}。` +
        `确实没有语法的请显式登记到 PRISM_LANGUAGES_WITHOUT_GRAMMAR；` +
        `有语法的说明组件没加载（检查 PRISM_COMPONENT_REQUIRES）。`,
    );
  }

  return createHighlightRegistry(entries);
}

/** 别名表里的规范名（便于应用层核对注册结果）。 */
export function knownCanonicalLanguages(): readonly string[] {
  return [...new Set(Object.values(LANGUAGE_ALIASES))].sort();
}
