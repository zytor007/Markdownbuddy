/**
 * KaTeX 适配器：把 KaTeX 的 `renderToString()` 接到 [`./tex.ts`] 的契约上。
 *
 * ## 为什么不 `import 'katex'`
 *
 * 与 `code/prism.ts`、`blocks.ts` 的 `BlockMetrics` 同一理由：**依赖方向单向**。
 * `md-render` 的运行时依赖仍然只有 `markdown-it`，KaTeX 由**应用层注入**
 * （`KatexLike` 是结构类型，不 import 它的类型）。三个收益也一样：
 * 适配器能在裸 Node 里测（测试自己加载**真的** KaTeX）、主线程与 Worker 注入同一份、
 * 换个 TeX 引擎（MathJax）时本文件不动。
 *
 * ## 四个选项都是决策，不是抄来的默认值
 *
 * | 选项 | 值 | 为什么 |
 * |---|---|---|
 * | `throwOnError` | `true` | 失败要**抛**，注册表才能接住并降级成"可读源码"。用 `false` 的话 KaTeX 会自己把源码染色输出，我们就再也分不清"渲染成功"和"渲染失败"了 |
 * | `strict` | `false` | 默认值 `'warn'` 会往控制台写噪声（用户文档里的 Unicode 差异到处都是）。阅读器不该在用户打开文件时刷一堆警告 |
 * | `trust` | `false` | **安全项，必须保持**。实测：`trust: false` 时 `\href{javascript:alert(1)}{x}` 与 `\url{…}` 产出的 HTML 里**一个 `href=` 都没有**。用户的 `.md` 是本地文件，但文件可能来自任何地方 |
 * | `output` | `'htmlAndMathml'` | **可访问性项**。KaTeX 的默认值，这里显式写出来是因为它决定了屏幕阅读器能不能读公式 —— 是个决策，不该是"碰巧没改" |
 *
 * **不显式钉的是 `maxExpand` / `maxSize`**：它们是上游的安全默认值
 * （`maxExpand: 1000` 挡住宏炸弹，实测 `\def\a{\a}\a` 会抛
 * `Too many expansions`）。跟着上游走比冻结在某个数字上更安全 ——
 * 上游收紧时我们会自动受益。
 *
 * ## 出口的形态守卫：`class="katex"`
 *
 * `tex.ts` 只能做**契约级**校验（非字符串 / 空白）。真正的形态校验在这里：
 * 输出里必须出现 `class="katex"`（实测每个 KaTeX 产物的最外层都带它）。
 * 这条挡的是"**库换了输出形态**"这类静默失效 —— 比如某天 KaTeX 把类名改了，
 * 没有这条守卫时症状是"公式显示得很难看但没人报错"，有了它是**当场降级 + 带原因**。
 */

import { type MathRenderer, type MathRequest } from './tex.ts';

// ---------------------------------------------------------------------------
// KaTeX 的结构类型（不 import katex）
// ---------------------------------------------------------------------------

/**
 * 我们用到的那一小部分 KaTeX。
 *
 * ⚠️ 第二个参数写成 `unknown` 而不是 `Record<string, unknown>`：KaTeX 的
 * `KatexOptions` 是 **interface**，而 TS 只给"类型别名 / 对象字面量类型"隐式索引签名、
 * 不给 interface —— 写成 `Record<string, unknown>` 会让 `const k: KatexLike = katex`
 * 直接编译不过，逼你去 `as unknown as`，等于把类型检查关掉。
 * （`code/prism.ts` 的 `tokenize(text, grammar: unknown)` 是同一个理由。）
 */
export interface KatexLike {
  readonly version?: string;
  renderToString(tex: string, options?: unknown): string;
}

// ---------------------------------------------------------------------------
// 选项与守卫
// ---------------------------------------------------------------------------

/** 注册表里给 KaTeX 用的名字（`MathResult.renderer` 会是它）。 */
export const KATEX_RENDERER_NAME = 'katex';

/**
 * 传给 KaTeX 的选项。理由逐条见文件头。
 *
 * 导出是为了让应用层能**核对**它实际用的是什么（也便于测试断言"我们没改错"），
 * 而不是鼓励调用方改写它 —— `createKatexRenderer` 不提供覆盖入口。
 */
export const KATEX_OPTIONS: Readonly<Record<string, unknown>> = {
  throwOnError: true,
  strict: false,
  trust: false,
  output: 'htmlAndMathml',
};

/** KaTeX 产物里必然出现的类名标记。形态守卫按它判。 */
export const KATEX_OUTPUT_MARKER = 'class="katex"';

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 造一个走 KaTeX 的渲染器。
 *
 * 失败**原样抛出**（不在这里降级）—— 降级是注册表的职责，它还要负责
 * 把原因记进 `failures`、并接着试链上的下一个渲染器。在这里吞掉异常，
 * 就等于把"KaTeX 不支持这个宏包"这件事变成了一个没人知道的空白公式。
 */
export function createKatexRenderer(katex: KatexLike): MathRenderer {
  if (typeof katex?.renderToString !== 'function') {
    throw new TypeError('传进来的东西没有 renderToString —— 这不是 KaTeX（或拿到了模块命名空间而不是默认导出）。');
  }

  return (request: MathRequest): string => {
    const html = katex.renderToString(request.source, {
      ...KATEX_OPTIONS,
      displayMode: request.displayMode,
    });

    // 形态守卫。抛错而不是返回空串：这样原因会以 `renderer-threw:` 的形式
    // 留在 `MathResult.failures` 里，排查时一眼能看到是库变了。
    if (typeof html !== 'string' || !html.includes(KATEX_OUTPUT_MARKER)) {
      throw new Error(
        `KaTeX 的输出里没有 ${KATEX_OUTPUT_MARKER} —— 库的输出版式变了，或拿到的是别的东西。`,
      );
    }

    return html;
  };
}
