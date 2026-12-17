/**
 * 公式渲染的契约层。**纯数据**，能在裸 Node 里跑，也能原样跨 Worker 边界。
 *
 * ## 为什么公式的渲染结果是**一段 HTML 字符串**，而代码高亮不是
 *
 * `code/highlight.ts` 刻意把高亮结果做成**结构化**的 `CodeToken[]` —— 因为那里
 * 有一条可执行的不变量（片段按序拼回来必须**逐字符**等于源码），而 HTML 里夹着
 * 标签，没法直接比。
 *
 * 公式没有这条路可走：KaTeX 与 MathJax **都只提供 `renderToString()` 这一个入口**
 * （KaTeX 另有 `buildTree()`，但它返回 DOM 节点，裸 Node 里拿不到）。
 * 也就是说"TeX → 结构化片段"这一层**在库那边根本不存在**，我们要自己造一个
 * 就等于把 KaTeX 的词法重写一遍 —— 那才是真正会分叉的地方。
 *
 * 所以契约是"**TeX → HTML 字符串**"，配套的出口校验也就只能做**朴素**的那几条：
 * 必须是字符串、不能是空白。真正的形态校验放在适配器里（`katex.ts` 检查输出里
 * 有没有 KaTeX 自己的标记），因为"什么算合法输出"是**那个库**的知识，
 * 摆在这里就成了一份迟早过期的手抄本。
 *
 * ## 失败一律降级成"能读的源码"，不是空白
 *
 * §3 T4 的验收原话：**公式解析失败时降级为可读源码而不是空白**。
 * 本模块的降级结果里 `source` **永远**是那条公式的 TeX 源码 —— 界面拿它当兜底文本。
 * 这条性质不靠调用方记得：`MathResult.source` 与传进来的那个是同一个值，
 * 而 `html === null` 就是"请显示源码"的信号。
 *
 * ## 为什么是**一串渲染器**而不是一个
 *
 * 产品决策是「KaTeX 默认 + 失败自动降级 MathJax」（方案 §3.7）。那个降级
 * 如果做成"调用方自己 try 两次"，就要在每个调用点重复一遍顺序、理由收集和
 * "最后谁渲染的"记账 —— 而漏掉任何一处，症状都是"某个公式莫名其妙没渲染"。
 * 所以注册表本身就是**有序链**：按注册顺序试，第一个成功者胜，
 * 失败原因**全部**留在结果里（`failures`），并把"是谁渲染的"记在 `renderer`。
 * 于是 P2 加 MathJax 只是再 `register` 一次，没有任何架构改动。
 */

/** 渲染一段公式要用的输入。 */
export interface MathRequest {
  /** TeX 源码，**不含定界符**。 */
  readonly source: string;
  /** 是不是**显示模式**（`$$…$$` / ```` ```math ```` 围栏）。行内 `$…$` 是 `false`。 */
  readonly displayMode: boolean;
}

/**
 * 一个公式渲染器：TeX → HTML。
 *
 * **失败要抛错**，不要返回空串或源码 —— 注册表把异常接住并降级，
 * 而"抛错"是唯一能带出**原因**的形态（原因会进 `failures`，便于排查是宏包不支持
 * 还是库换了 API）。返回空串同样会被注册表判为失败（`checkMathHtml`），
 * 但那样就没有原因了。
 */
export type MathRenderer = (request: MathRequest) => string;

/** 一次渲染尝试的失败记录。 */
export interface MathFailure {
  /** 哪个渲染器失败了（注册时给的名字）。 */
  readonly renderer: string;
  /** 为什么。渲染器抛错时是 `renderer-threw: <消息>`。 */
  readonly reason: string;
}

/**
 * 渲染结果。
 *
 * `html === null` 就是"**请显示源码**"。`degraded` 是它的口语化别名
 * （保留它是因为调用方读 `result.degraded` 比读 `result.html === null` 直观），
 * 两者**必须**一致 —— `tex.test.ts` 里有一条断言钉住这个等价，防止它们日后分叉。
 */
export interface MathResult {
  /** 公式源码。降级时界面显示的就是它。 */
  readonly source: string;
  /** 这次请求是不是显示模式。 */
  readonly displayMode: boolean;
  /** 渲染出的 HTML；全链失败时是 `null`。 */
  readonly html: string | null;
  /** 谁渲染的。全链失败时是 `null`。 */
  readonly renderer: string | null;
  /**
   * 每个失败渲染器的原因，按尝试顺序。全链成功时是空数组。
   *
   * ⚠️ **一个渲染器都没注册**时也是空数组 —— 那不是"失败"，是"这条链路还没接"。
   * 靠 `renderer === null && failures.length === 0` 区分这两种情况。
   */
  readonly failures: readonly MathFailure[];
  /** 是否降级（= `html === null`）。 */
  readonly degraded: boolean;
}

/** 出口校验的结论。判别联合，这样调用方拿到 `ok: true` 时 `html` 已被收窄成 `string`。 */
export type MathHtmlCheck =
  | { readonly ok: true; readonly html: string }
  | { readonly ok: false; readonly reason: string };

/**
 * 校验渲染器交回来的东西能不能用。
 *
 * 只看两条**契约级**性质（非字符串 / 空白），不看形态 —— 理由见文件头。
 * 这两条挡的是一类很难注意的失效：渲染器写成 `(req) => { … }` 忘了 `return`，
 * 于是每个公式都渲染成**空白**，而页面上看起来只是"这段公式没显示"。
 */
export function checkMathHtml(produced: unknown): MathHtmlCheck {
  if (typeof produced !== 'string') {
    return { ok: false, reason: `渲染器没返回字符串（拿到 ${typeof produced}）` };
  }
  if (produced.trim() === '') {
    return { ok: false, reason: '渲染器返回了空白字符串' };
  }
  return { ok: true, html: produced };
}

/** 公式注册表。 */
export interface MathRegistry {
  /** Optional local engines can become available after a synchronous first paint. */
  prepareNext?: () => Promise<void> | undefined;
  /**
   * 追加一个渲染器。**按注册顺序**尝试。
   *
   * 名字重复会**当场抛**：静默覆盖会让"用的是哪一个 KaTeX 配置"变成注册顺序的
   * 函数，而症状只是"某些公式的样子和别人不一样"。
   */
  register(name: string, renderer: MathRenderer): void;
  has(name: string): boolean;
  /** 已注册的渲染器名字，**按注册顺序**（顺序即优先级，排序就破坏语义了）。 */
  names(): readonly string[];
  /** 渲染。**永不抛错** —— 全链失败时返回带源码的降级结果。 */
  render(source: string, options?: { readonly displayMode?: boolean }): MathResult;
}

/** 注册表配置错误。 */
export class MathRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathRegistryError';
  }
}

/**
 * 建一张公式注册表。
 *
 * @param entries 初始的 `[名字, 渲染器]`，按给定顺序注册。
 */
export function createMathRegistry(
  entries?: Iterable<readonly [string, MathRenderer]>,
): MathRegistry {
  const renderers = new Map<string, MathRenderer>();

  const registry: MathRegistry = {
    register(name, renderer) {
      if (typeof name !== 'string' || name.trim() === '') {
        throw new MathRegistryError('渲染器名字必须是非空字符串 —— 它会出现在失败原因里。');
      }
      if (typeof renderer !== 'function') {
        throw new MathRegistryError(`渲染器 ${name} 不是函数。`);
      }
      if (renderers.has(name)) {
        throw new MathRegistryError(
          `渲染器 ${name} 已经注册过（重复注册会让后者静默覆盖前者，于是"用的是哪一份配置"取决于调用顺序）。`,
        );
      }
      renderers.set(name, renderer);
    },

    has(name) {
      return renderers.has(name);
    },

    names() {
      return [...renderers.keys()];
    },

    render(source, options = {}) {
      const displayMode = options.displayMode === true;
      const failures: MathFailure[] = [];

      const finish = (html: string | null, renderer: string | null): MathResult => ({
        source,
        displayMode,
        html,
        renderer,
        failures,
        degraded: html === null,
      });

      for (const [name, renderer] of renderers) {
        let produced: unknown;
        try {
          produced = renderer({ source, displayMode });
        } catch (error) {
          // 一个公式的宏包不支持，不该让整篇文档白屏 —— 与高亮那边同理。
          const message = error instanceof Error ? error.message : String(error);
          failures.push({ renderer: name, reason: `renderer-threw: ${message}` });
          continue;
        }

        const checked = checkMathHtml(produced);
        if (!checked.ok) {
          failures.push({ renderer: name, reason: checked.reason });
          continue;
        }

        return finish(checked.html, name);
      }

      // 走到这里有两种情况：一个渲染器都没注册（failures 空），
      // 或者全都失败了（failures 非空）。调用方靠 `failures.length` 区分。
      return finish(null, null);
    },
  };

  for (const [name, renderer] of entries ?? []) {
    registry.register(name, renderer);
  }

  return registry;
}
