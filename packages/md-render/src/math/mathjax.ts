/**
 * MathJax 适配器：把 MathJax 的「TeX → SVG 字符串」接到 [`./tex.ts`] 的契约上。
 *
 * 它是注册表链上的**第二个**渲染器 —— 产品决策是「KaTeX 默认 + 失败自动降级 MathJax」
 * （方案 §3.7）。链的机制（按序试、第一个成功者胜、原因全留）在 `tex.ts` 里，
 * 这里只管"怎么正确驱动 MathJax"以及"它的产物怎么算失败"。
 *
 * ## 为什么接口长得不像 `katex.ts`
 *
 * KaTeX 有一个函数入口 `renderToString(tex, opts)`，所以注入的是**模块本身**。
 * MathJax **没有**这样的单一入口 —— 它要先把几个部件拼起来
 * （adaptor + handler + 输入 + 输出），再 `document.convert()` 拿到**节点**，
 * 最后由 adaptor `outerHTML()` 序列化成字符串。于是这里注入的是**那几个部件**，
 * 而**拼装配方留在这个文件里**：拼装是"怎么正确驱动这个库"的知识，
 * 与 `katex.ts` 那四个选项同类，散到应用层就会变成"每处调用点各抄一遍"。
 *
 * 与 KaTeX 一样**不 `import 'mathjax-full'`**：依赖方向单向，库由应用层注入，
 * 适配器才能在裸 Node 里用真库测（`katex.ts` 的同一套理由）。
 *
 * ## 选 v3 而不是 v4（一次性调研结论，别再重走）
 *
 * v4 是官方主线（`@mathjax/src`），v3（`mathjax-full`）已被标记 deprecated ——
 * 但**这里仍然选 v3**，理由是实测出来的，不是偏好：
 *
 * | | v3 `mathjax-full@3.2.2` | v4 `@mathjax/src@4.1.3` |
 * |---|---|---|
 * | SVG 字体数据 | **1.0 MB，eager**，开箱同步可用 | **10 MB**（40 个 `dynamic/` 变体），要在启动时全部预加载 |
 * | 少预加载一个变体 | 不适用 | `\mathbb` 之类**当场抛** `MathJax retry -- an asynchronous action is required`，并额外抛出一个**未处理的 Promise 拒绝** |
 * | 全套宏包入口 | `AllPackages` 一个 import | 没有；要手写各 `XxxConfiguration.js` 的 import 清单 |
 *
 * 根因是 v4 为浏览器**重新设计了动态字体加载**（`FontData.loadDynamicFile` → `asyncLoad`），
 * 而我们的渲染契约是**同步**的 —— 这是架构红线：行内公式必须在**建树时**同步渲染，
 * 否则整段文字会先短后长地重排（见 `mount.ts` 的 `MountOptions.math`）。
 * 也就是说：用 v4 等于跟库的设计方向对着干，代价是 10 倍字体数据。
 *
 * ⚠️ **将来若要迁 v4**：前提是公式路径变成异步（比如只让块级走降级、行内不降级），
 * 那时的改动集中在本文件的拼装那几行 + 应用层的 import 与应用层那条包清单门禁。
 *
 * ## 最要命的不同：MathJax **不抛错**
 *
 * KaTeX 遇到不认识的命令会抛（配合 `throwOnError: true`）。**MathJax 不抛** ——
 * 它把错误画成一个**红框**，照样返回一段合法 HTML。
 *
 * 于是"注册表靠异常降级"这条机制在 MathJax 上**自动失效**：直接接上它，
 * 写错的公式会显示红框，而 §3 T4 的验收是"降级为**可读源码**"——红框比源码更难读。
 * 所以本文件把**带错误标记的输出判成失败并抛错**，让降级链继续往下走、
 * 最终落到可读源码。位置与理由都和 `katex.ts` 的出口形态守卫一样：
 * "什么算合法输出"是**那个库**的知识。
 *
 * 顺带一个必须记住的推论：**应用层的包清单里不能有 `noundefined`**。
 * 那个包会把未知命令渲染成红字（而不是错误框），正好把上面这条判据吃掉。
 * 同样的还有 `noerrors`（让 TeX 错误不致命、继续排版）。
 * 实测证据：v1 版探针里 `\pu{...}` 与 `\notacommand{...}` 都因为 `noundefined`
 * 而"看着渲染成功"，去掉它才露出错误框。
 *
 * ## 三个输出选项都是决策
 *
 * | 选项 | 值 | 为什么 |
 * |---|---|---|
 * | `fontCache` | `'local'` | **必须**。`'global'` 把字形放进页面级的公共缓存、公式里只留 `<use>` 引用，靠 MathJax 自己插入的样式表才显示得出来 —— 而我们的产物是**一段被 `innerHTML` 注入的字符串**，没有那次插入。`'local'` 让每个公式自带字形路径（代价是每个公式大 2–4 KB，换来**自包含**） |
 * | `packages` | 应用层给 | 装哪些宏包是**产品决策**（覆盖 KaTeX 不支持的写法），不属于适配器 |
 * | 不钉 `em`/`ex`/`containerWidth` | 上游默认 | 前两个决定 em/ex 相对尺寸，`containerWidth` 只在**换行**（`align` 这类环境）时承重 —— 而我们渲染时还不知道容器的真实宽度（建树是同步的，量不到版心）。长公式交给块级容器的横向滚动兜。与 `katex.ts` 不钉 `maxExpand` 同一个立场：上游收紧时我们自动受益 |
 *
 * ## ⚠️ 包名写错的失效形态：**v3 既不抛也不警告**
 *
 * 实测：给 `packages` 一个没注册过的名字，v3 **静默忽略**（没有异常，也没有
 * `console.warn`）。所以"盯控制台"这条判据在 v3 上**没有牙** —— 守护必须是
 * **行为探针**：给每个启用的包配一个代表宏，断言它真的画出来了（不是错误框）。
 * 见 `apps/desktop/src/reading/mathjax.test.ts`。
 * （v4 反而会 warn `Package 'x' not found. Omitted.`，但那是 v4 的事。）
 */

import { type MathRenderer, type MathRequest } from './tex.ts';

// ---------------------------------------------------------------------------
// MathJax 的结构类型（不 import 'mathjax-full'）
// ---------------------------------------------------------------------------

/** `liteAdaptor()` 交回来的东西里我们用到的部分。 */
export interface MathJaxAdaptor {
  /** 把 `convert()` 给的节点序列化成字符串（`liteAdaptor` 的 DOM 序列化）。 */
  outerHTML(node: unknown): string;
}

/** `mathjax.document()` 交回来的东西里我们用到的部分。 */
export interface MathJaxDocument {
  /**
   * 把一段 TeX 转成节点。
   *
   * 参数写成 `unknown` 的理由同 `katex.ts` 的 `KatexOptions`：MathJax 的选项是
   * **interface**，TS 不给 interface 隐式索引签名，写成 `Record<string, unknown>`
   * 会让注入方编译不过，逼人去 `as unknown as` —— 等于把类型检查关掉。
   */
  convert(tex: string, options?: unknown): unknown;
}

/**
 * 应用层注入的那几个 MathJax 部件。
 *
 * 字段名尽量对齐 `mathjax-full/js/...` 的导出名，好让应用层那边
 * "把同一批模块递进来"就行，不需要在脑子里做一次翻译。
 *
 * ⚠️ **两个"建引擎"的成员写成方法（`createInputJax` / `createOutputJax`）而不是
 * 构造签名，也不是偶然**：`strictFunctionTypes` 下构造签名的参数是**逆变**的，
 * 写成 `new (options: unknown) => unknown` 会拒掉 `TeX` 的真实类型
 * （它的参数是具体的 `OptionList`）。方法语法是双变的，于是能直接接收。
 * 写成工厂还有个好处：`new` 留在应用层（库的领域），**配方留在本文件**
 * （装哪些包、`fontCache` 用什么），两边各管各的。
 */
export interface MathJaxModules {
  /** `mathjax-full/js/mathjax.js` 的 `mathjax`。 */
  readonly mathjax: { document(input: string, options: unknown): MathJaxDocument };
  /** `mathjax-full/js/adaptors/liteAdaptor.js` 的 `liteAdaptor`。 */
  readonly liteAdaptor: () => MathJaxAdaptor;
  /** 建输入引擎（`new TeX(...)`）。**包清单由本文件给**。 */
  createInputJax(options: { readonly packages: readonly string[] }): unknown;
  /** 建输出引擎（`new SVG(...)`）。**输出选项由本文件给**。 */
  createOutputJax(options: { readonly fontCache: string }): unknown;
  /** `mathjax-full/js/handlers/html.js` 的 `RegisterHTMLHandler`（全局副作用，见工厂）。 */
  registerHandler(adaptor: unknown): void;
  /**
   * 要启用的 TeX 包名。
   *
   * **前提**：这些名字对应的配置模块已经被 import 过（v3 里 import
   * `input/tex/AllPackages.js` 就会把全部配置 require 进来）。
   * 写错了不会报错、不会警告，只会静默地少一个宏包 —— 所以应用层配了行为探针。
   */
  readonly packages: readonly string[];
}

// ---------------------------------------------------------------------------
// 名字、标记与选项
// ---------------------------------------------------------------------------

/** 注册表里给 MathJax 用的名字（`MathResult.renderer` 会是它）。 */
export const MATHJAX_RENDERER_NAME = 'mathjax';

/**
 * MathJax 产物里必然出现的最外层标签。形态守卫按它判（对应 KaTeX 的 `class="katex"`）。
 *
 * ⚠️ 这是**跨包契约**（应用层也拿它认产物），而测试里全都是引用这个常量 ——
 * 于是"只把常量改成更松的值"是测不到的。所以它的值在 `mathjax.test.ts` 里
 * **被写死过一次**，改这里就会红。
 */
export const MATHJAX_OUTPUT_MARKER = 'mjx-container';

/**
 * 错误输出的标记。实测 v3 与 v4 都同时出现这三个：`data-mjx-error`（带错误原文的属性）、
 * `mjx-error`（样式类）、`merror`（MathML 错误节点名）。
 *
 * 收录三个而不是一个：MathJax 换代时改的可能是其中任一个，而"判据漏了"
 * 的后果是红框被当成渲染成功（= 回到接 MathJax 之前的那个坑）。
 * `data-mjx-error` 里还带着**错误原文**，所以报错信息能直接说清是哪一步错的。
 */
export const MATHJAX_ERROR_MARKERS = ['data-mjx-error', 'mjx-error', 'merror'] as const;

/** 传给 `SVG` 的选项。理由见文件头。 */
export const MATHJAX_SVG_OPTIONS: Readonly<{ fontCache: string }> = {
  fontCache: 'local',
};

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------

/**
 * 这段产物是不是一个**错误框**（而不是公式）。
 *
 * 导出是因为它是"跨包契约"级别的事实：应用层要拿它写门禁（断言"坏公式仍然降级成源码"），
 * 而它的判据必须和适配器里用的**是同一份** —— 各写一遍迟早分叉。
 */
export function hasMathJaxError(html: string): boolean {
  return MATHJAX_ERROR_MARKERS.some((marker) => html.includes(marker));
}

/** 从错误输出里抠出 MathJax 记下的错误原文（`data-mjx-error` 的属性值）。 */
export function mathJaxErrorMessage(html: string): string | null {
  const match = /data-mjx-error="([^"]*)"/.exec(html);
  // `match[1]` 在 `noUncheckedIndexedAccess` 下是 `string | undefined`。
  // 正则里那个捕获组**一定**参与匹配，但类型系统不知道 —— 所以显式收窄，
  // 而不是用非空断言（`noUncheckedIndexedAccess` 的意义就是逼我们把这件事写出来）。
  const raw = match?.[1];
  if (raw === undefined) {
    return null;
  }
  // 属性里是 HTML 转义过的文本，还原一下再进消息（不然是 `\notacommand &lt;a&gt;` 这种）。
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 造一个走 MathJax 的渲染器。
 *
 * 与 `createKatexRenderer` 一样，失败**原样抛出**（降级是注册表的职责）。
 * 区别在于"什么算失败"多了一条：**产物是错误框也算失败** —— 理由见文件头。
 *
 * 拼装在工厂里**立刻**做完（不是等第一次渲染）：配错了要在启动时就炸。
 */
export function createMathJaxRenderer(modules: MathJaxModules): MathRenderer {
  if (typeof modules?.mathjax?.document !== 'function') {
    throw new TypeError(
      '传进来的东西没有 `mathjax.document` —— 这不是 `mathjax-full/js/mathjax.js`（或拿到了模块命名空间而不是具名导出）。',
    );
  }

  const adaptor = modules.liteAdaptor();

  // ⚠️ 这是**全局**副作用：MathJax 按 handler 找 adaptor。注册两次是幂等的，
  // 但"没注册就来 convert"会报一个和真正原因离得很远的错 —— 所以放在工厂里、
  // 在建 document 之前，顺序不可换。
  modules.registerHandler(adaptor);

  const mathDocument = modules.mathjax.document('', {
    InputJax: modules.createInputJax({ packages: [...modules.packages] }),
    OutputJax: modules.createOutputJax({ ...MATHJAX_SVG_OPTIONS }),
  });

  return (request: MathRequest): string => {
    // `display` 是 MathJax 那边的选项名（对应我们的 `displayMode`）。
    const node = mathDocument.convert(request.source, { display: request.displayMode });
    const html = adaptor.outerHTML(node);

    // 正面守卫：产物里必须有最外层标签。与 katex.ts 的 `class="katex"` 同一个位置、
    // 同一个理由 —— 挡"库换了输出形态"这类静默失效。
    if (typeof html !== 'string' || !html.includes(MATHJAX_OUTPUT_MARKER)) {
      throw new Error(
        `MathJax 的输出里没有 ${MATHJAX_OUTPUT_MARKER} —— 库的输出版式变了，或拿到的是别的东西。`,
      );
    }

    // 负面守卫：错误框**不算渲染成功**。这是本文件存在的主要理由（见文件头）：
    // 不判它的话，写错的公式会显示红框而不是可读源码。
    if (hasMathJaxError(html)) {
      const detail = mathJaxErrorMessage(html);
      throw new Error(
        `MathJax 把这个公式画成了错误框${detail === null ? '' : `（${detail}）`} —— ` +
          '当作失败，让降级链继续走到可读源码。',
      );
    }

    return html;
  };
}
