/**
 * 围栏代码块的语言标识归一化。
 *
 * ## 两件事必须分开：**tokenizer 用什么** 与 **UI 显示什么**
 *
 * 直觉上"未知语言 → 降级为纯文本"很容易实现成"未知语言 → 把语言名换成
 * `plaintext`"。那是**错的**：用户写的是 ```brainfuck，界面上就必须还显示
 * `brainfuck`。归一化的产物只用来查 tokenizer，**不是**用来当标签。
 * 抹掉标签属于"内容悄悄变了"那一类事故。
 *
 * 于是这里的约定：
 * - `normalizeLanguage()` 返回**规范化的 id**。已知别名映射到规范名，
 *   未知的**原样返回**（只做小写与去空白），空 / `text` / `plain` 归到 `PLAIN_TEXT`。
 * - 查不到 tokenizer 是 `highlight()` 的事（它降级为单条纯文本 token），
 *   与 `normalizeLanguage()` 无关。
 *
 * ## 归一化必须**幂等**
 *
 * `normalize(normalize(x)) === normalize(x)`。别名表一旦出现环（`rs → rust`，
 * 而 `rust → rs`）或链（`a → b → c` 但只映射了第一步），第二次调用就会
 * 得到不同结果 —— 症状是"缓存住的 id 与现算的 id 不一致"，缓存必然失手。
 */

/** 纯文本的语言 id。没有 tokenizer 时用它。 */
export const PLAIN_TEXT = 'plaintext';

/**
 * 别名 → 规范名。
 *
 * **只收有共识的缩写**（`rs` 之于 `rust`、`js` 之于 `javascript`），
 * 不做"猜"（不把 `go` 猜成 `golang` 之外的东西，也不把 `d` 猜成 `dlang`）。
 * 猜错的代价比不猜大：高亮错了用户一眼能看出，而"语言被换成别的"要难查得多。
 *
 * 表里**每个值都必须是规范名**（自身映射到自己），否则幂等就断了。
 */
export const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  // 无高亮
  text: PLAIN_TEXT,
  txt: PLAIN_TEXT,
  plain: PLAIN_TEXT,
  plaintext: PLAIN_TEXT,
  none: PLAIN_TEXT,
  '-': PLAIN_TEXT,

  // Rust / 系统
  rs: 'rust',
  rust: 'rust',
  toml: 'toml',
  ini: 'ini',

  // JS / TS
  js: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  json: 'json',
  jsonc: 'json',

  // Shell
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  shell: 'bash',
  console: 'bash',
  shellsession: 'bash',

  // Python
  py: 'python',
  python: 'python',
  python3: 'python',
  py3: 'python',

  // 数据 / 配置
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',

  // C 家族
  //
  // ⚠️ `c` 与 `c++` 都是**规范名**，不许把 `c` 映射到 `cpp`：
  // 两者在 Prism 里是两份语法，且 `cpp` 的语法是 `extend('c', …)` 出来的 ——
  // 把 C 的代码按 C++ 高亮会多认出一些关键字，属于"看起来对但错了"。
  c: 'c',
  'c++': 'cpp',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  csharp: 'csharp',

  // Web
  htm: 'html',
  html: 'html',
  xhtml: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',

  // 查询 / 文本格式
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  diff: 'diff',
  patch: 'diff',
  regex: 'regex',
  regexp: 'regex',

  // 图 / 文档
  mermaid: 'mermaid',
  mmd: 'mermaid',
  // 图表引擎（T8）。加在这里而不是只加进 `graph/kind.ts`，是因为**同一个围栏
  // 不可能既不是代码块又不是图块**：图块插件不在 / 被禁用时，```chart 这类围栏
  // 要能落到 `code` 插件上渲染成一个**代码块**（源码可读），而不是落进兜底块
  // 变成一坨裸文本。`graph/kind.ts` 的判据建立在这张表之上（它只调
  // `normalizeLanguage` 再查引擎集合），`graph/kind.test.ts` 有一条断言钉住
  // "每个引擎名在这张表里都必须是规范名"。
  chart: 'chartjs',
  chartjs: 'chartjs',
  echarts: 'echarts',
  tex: 'latex',
  latex: 'latex',
  typst: 'typst',
};

/** `LANGUAGE_ALIASES` 的规范名集合，用来判"这个语言我认得"。 */
const CANONICAL = new Set<string>([PLAIN_TEXT, ...Object.values(LANGUAGE_ALIASES)]);

/**
 * 把 info string / 类名 / 任意用户写法归一成一个规范语言 id。
 *
 * 接受的形态（都出自真实文档）：
 * - ```rust             → `rust`
 * - ```Rust             → `rust`（大小写不敏感）
 * - ```rs               → `rust`（别名）
 * - ```js {1,3-5}       → `javascript`（markdown-it 的 info 后面可以带别的词）
 * - ```{.rust}          → `rust`（Pandoc / kramdown 的 attribute 写法）
 * - ```{.rust .numberLines}` → `rust`（取第一个 class）
 * - ```` ``` ````        → `plaintext`（无语言）
 * - `language-rust`     → `rust`（直接喂 `class` 属性时）
 *
 * 未知语言（```brainfuck）**原样返回** —— 见头注：标签要留给 UI 显示。
 */
export function normalizeLanguage(raw: string | undefined | null): string {
  if (raw === undefined || raw === null) {
    return PLAIN_TEXT;
  }

  let token = raw.trim();
  if (token === '') {
    return PLAIN_TEXT;
  }

  // `language-rust` 这种直接来自 `class` 属性的形态。
  if (token.toLowerCase().startsWith('language-')) {
    token = token.slice('language-'.length).trim();
  }

  // `{.rust .numberLines}` / `{.rust}` —— 取第一个 `.xxx`。
  if (token.startsWith('{')) {
    const braced = /\.([A-Za-z0-9_+#-]+)/.exec(token);
    token = braced?.[1] ?? '';
    if (token === '') {
      return PLAIN_TEXT;
    }
  } else {
    // info string 可以是 ```js extra info，语言取第一个词。
    // （render.ts 也做了一次同样的切分；这里再来一次是为了接受**原始 info string**，
    //  让调用方不必先切。切分是幂等的，重复无害。）
    token = token.split(/\s+/)[0] ?? '';
    if (token === '') {
      return PLAIN_TEXT;
    }
  }

  const lowered = token.toLowerCase();
  return LANGUAGE_ALIASES[lowered] ?? lowered;
}

/**
 * 这个语言有没有 tokenizer 会去认领它。未知语言返回 `false`。
 *
 * **入参先归一**：`isKnownLanguage('rs')` 与 `isKnownLanguage('rust')` 都给 `true`。
 * 不归一的话，两个入口（这里与 `HighlightRegistry.has()`）对同一个用户输入
 * 会给出不同答案 —— 而"认得吗"这个问题只有一个正确答案。
 */
export function isKnownLanguage(language: string): boolean {
  return CANONICAL.has(normalizeLanguage(language));
}

/**
 * 归一化的逆运算（用于测试幂等）：把已知语言再喂回 `normalizeLanguage`。
 *
 * 单独抽出来是为了让"别名表里有环"这件事能被一条断言抓住，而不是靠肉眼看表。
 */
export function canonicalLanguages(): readonly string[] {
  return [...CANONICAL].sort();
}
