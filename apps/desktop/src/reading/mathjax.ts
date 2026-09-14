/**
 * MathJax 引擎的**应用层接线** —— 把 MathJax 接到渲染器的注入点上。
 *
 * 它是注册表链上的第二个渲染器（「KaTeX 默认 + 失败自动降级 MathJax」，方案 §3.7）。
 * 与 `katex` 一样是**应用层**的运行时依赖：依赖方向单向 —— **谁决定用哪个 TeX 引擎，
 * 谁装它**；`md-render` 里只有结构类型（`MathJaxModules`），包里没有
 * `import 'mathjax-full'`。
 *
 * ## 为什么是 **v3**（`mathjax-full`）而不是 v4（`@mathjax/src`）
 *
 * 这一条是实测出来的，别再重走（完整对照表在 `md-render/src/math/mathjax.ts` 文件头）：
 *
 * - v4 为浏览器**重新设计了动态字体加载**：模块 API 下 `\mathbb` 这类字母表会抛
 *   `MathJax retry -- an asynchronous action is required`，要消掉就必须在启动时
 *   把 **10 MB** 的字体变体全部预加载（40 个 `dynamic/` 分块）。
 * - v3 的 SVG 字体是 **eager** 的（1.0 MB），开箱同步可用。
 *
 * 而我们的渲染契约是**同步**的（架构红线：行内公式必须在建树时同步渲染，否则整段
 * 文字会先短后长地重排）—— 用 v4 就是跟库的设计方向对着干。代价：v3 已被标记
 * deprecated（安装时会打一条 warning），将来若把公式路径改成异步再迁。
 *
 * ## 静态 import，理由与 KaTeX 那边一样
 *
 * `MathRegistry.render()` 是同步的，它在建树路径上被调用，而 DOM 建树没法 `await`。
 * 另外 MathJax 的拼装（转 adaptor、建 document）在**模块加载时**就完成了 ——
 * 配错了会在启动时立刻炸，而不是"所有公式变成源码、没人知道为什么"。
 *
 * ## 包清单：库的清单 − 排除项 + 两个补丁
 *
 * `AllPackages` 是**库自己的**列表，所以清单不是手抄的（手抄本迟早过期）。
 * 两处偏离都在明处：
 *
 * 1. **减去** `MATHJAX_EXCLUDED_PACKAGES`（逐条理由见下）；
 * 2. **加上** `physics` 与 `colorv2` —— 它们的配置被 `AllPackages.js` require 进来了，
 *    但**名字不在那个数组里**（实测），不加就等于白装。
 */

import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
// ⚠️ 这个 import 有**副作用**：它 `require` 了全部 TeX 配置模块（把包名注册进表里）。
// 删掉它不会报错，只会让所有扩展宏悄悄失效 —— 下面那条逐包探针门禁就是防这个的。
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { SVG } from 'mathjax-full/js/output/svg.js';

import { createMathJaxRenderer, type MathRenderer } from '@markdownbuddy/md-render';

/**
 * 从库的默认清单里**去掉**的包。每一条都是决策，理由都在下面这张表里 ——
 * 不是"我们没来得及看"，也不是"抄别人抄漏了"。
 */
export const MATHJAX_EXCLUDED_PACKAGES: ReadonlySet<string> = new Set([
  // ⚠️ 名字很误导：它让**未知命令**渲染成红字，而不再报错。那正好把适配器
  // "错误框 ⇒ 失败 ⇒ 降级成可读源码"这条判据吃掉 —— 用户会看到一段红色的
  // `\notacommand`，而不是可读的源码，且没有任何失败迹象。
  // （实测证据：v1 版探针里 `\pu{…}` 与 `\notacommand{…}` 都因为它在而"看着成功"。）
  'noundefined',
  // 目的就是让 TeX 错误不显现、继续排版。与"失败要可见"直接相反。
  'noerrors',
  // 提供 `\href` / `\class` / `\cssId` / `\style` —— 也就是让**文档**决定注入进
  // `innerHTML` 的 URL 与属性。与给 KaTeX 设 `trust: false` 是同一条理由
  // （实测 KaTeX 那边 `\href`/`\url` 产出的 HTML 里一个 `href=` 都没有）。
  // 排除后实测：`\href{javascript:alert(1)}{x}` 变成错误框、产物里没有任何 `<a>`。
  'html',
  // 需要动态加载等宽字体（`monospace`），liteAdaptor 下直接抛错（实测）。
  // 公式里的 `\verb` 本来就罕见，不值得为它引入字体加载路径。
  'verb',
  // 需要**真实 DOM 事件**（`\toggle` / `\mathtip` 要实现交互），liteAdaptor 下抛错。
  'action',
  // 只作用于 LaTeX 表格环境（`\cellcolor` 在表格外就是错误框，实测）。
  // 阅读器场景不做数学表格（GFM 表格有自己的实现）。
  'colortbl',
  // 配置类：让**文档**改引擎配置 / 预定义宏 / 打标签格式。
  // 阅读器不需要，而且"文档能改引擎行为"本身不是个该有的能力 ——
  // 它会让同一份公式在不同文档里渲染成不同的东西。
  'configmacros',
  'tagformat',
  // ⚠️ 这一条与上面八条**不同**：`setoptions` 不在 v3 的 `AllPackages` 里
  // （实测它只有 30 项；`md-render` 那边有一条断言把这件事钉住了）。
  // 所以下面的 `filter` 对它**没作用** —— 它不生效靠的是"没被列进 packages 就不会启用"，
  // 而不是"被减掉了"。留着是**防御性**的：上游哪天把它并进默认清单，
  // 我们这边不需要再发现一次。
  'setoptions',
]);

/**
 * 启用（并按序传给 MathJax）的包名。
 *
 * `AllPackages` 没有 `physics` 与 `colorv2`（实测），所以显式补上 ——
 * `physics`（`\dv` / `\abs` 这类）是 KaTeX 明确不支持的常见写法，
 * 正是"降级"要覆盖的对象。
 */
export const MATHJAX_PACKAGES: readonly string[] = [
  ...AllPackages.filter((name) => !MATHJAX_EXCLUDED_PACKAGES.has(name)),
  'physics',
  'colorv2',
];

/**
 * 应用唯一的 MathJax 渲染器。
 *
 * 与 `MATH`（公式注册表）同理：拼装只在模块加载时做一次 —— `render` 每次文档
 * 变化都会被调用，而"建 adaptor + 建 document"不是渲染该承担的开销。
 *
 * 这里只做 `new`（库的领域）；**配方**（启用哪些包、`fontCache` 用什么）
 * 由 `md-render` 的适配器给 —— 那是"怎么正确驱动这个库"的知识。
 */
export const MATHJAX_RENDERER: MathRenderer = createMathJaxRenderer({
  mathjax,
  liteAdaptor,
  createInputJax: (options) => new TeX({ ...options, packages: [...options.packages] }),
  createOutputJax: (options) => new SVG({ ...options }),
  registerHandler: RegisterHTMLHandler,
  packages: MATHJAX_PACKAGES,
});
