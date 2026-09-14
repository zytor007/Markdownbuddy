/**
 * 公式渲染的**应用层接线** —— 把 KaTeX 接到渲染器的注入点上。
 *
 * ## 为什么 `katex` 是**运行时依赖**，而 `md-render` 里只是 devDependency
 *
 * `md-render` 不认识 KaTeX（`KatexLike` 是结构类型，包里没有 `import 'katex'`）。
 * 依赖方向是单向的：**谁决定用哪个 TeX 引擎，谁装它**。这里就是那个决定的地方。
 * md-render 侧装 KaTeX 只给测试用 —— 要喂真库才能发现"上游行为变了"。
 *
 * ## 为什么是静态 `import`，不是"遇到公式再动态加载"
 *
 * `MathRegistry.render()` 是**同步**的：它在 `createNode` 的建树路径上被调用，
 * 而 DOM 建树没法 `await`。动态 `import()` 返回 Promise，插不进这条同步路径 ——
 * 要么在启动时先 `await` 一次（那还不如静态 import 简单），要么把渲染改成异步
 * （会牵连整棵树、虚拟化与 `mount()` 契约）。
 *
 * 静态 import 的代价是启动时多解析一个约 270 KB 的包。**桌面端从磁盘加载、
 * 不走网络**，这点解析时间远小于一次 IPC；而公式是 Markdown 阅读器的核心能力，
 * 不值得为"没打开公式的用户"省它。
 *
 * 若将来首屏预算吃紧，改法是：打开文档时先扫一遍渲染树有没有 `data-math`，
 * 有才 `await import('katex')`、再把注册表换成"已就绪"那一份 —— 代价是渲染前
 * 要多等一次 Promise，且"注册表可能还没就绪"这个状态会渗进调用链。
 *
 * ## 单例是刻意的，而且失败要**在启动时**炸
 *
 * 注册表只建一次：`createMathRegistry` 每次调用都新建一个 `Map`，而 `renderInto`
 * 每次文档变化都会跑 —— 挂在模块级常量上，渲染路径上零分配。
 *
 * 更值一提的是 `createKatexRenderer(katex)` 会**当场**校验 `renderToString` 是函数
 * （而不是等第一个公式来了才发现）。所以这份接线写错（KaTeX 没装好、拿到了模块
 * 命名空间而不是默认导出）会在应用启动时立刻报出来，而不是"所有公式都变成源码、
 * 没人知道为什么"。
 */

import {
  createKatexRenderer,
  createMathRegistry,
  KATEX_RENDERER_NAME,
  MATHJAX_RENDERER_NAME,
  type MathRegistry,
  type MountOptions,
} from '@markdownbuddy/md-render';
import katex from 'katex';

import { MATHJAX_RENDERER } from './mathjax.ts';

/**
 * 应用唯一的公式注册表。
 *
 * 名字用 `KATEX_RENDERER_NAME` / `MATHJAX_RENDERER_NAME` 而不是字面量：这些名字会进
 * `MathResult.renderer`（排查时说得出"是谁渲染的"），也进失败原因的键 ——
 * 两边用同一个常量才不会漂。
 *
 * **顺序即优先级**：KaTeX 在前（快、产物小、可访问性结构完整），MathJax 只在
 * KaTeX 抛错时接住（覆盖 mhchem / physics 那类 KaTeX 不认的写法）。
 * 「失败自动降级」是产品决策（方案 §3.7），链的机制在 `md-render` 的 `math/tex.ts`。
 */
export const MATH: MathRegistry = createMathRegistry([
  [KATEX_RENDERER_NAME, createKatexRenderer(katex)],
  [MATHJAX_RENDERER_NAME, MATHJAX_RENDERER],
]);

/**
 * 传给 `renderInto`（以及将来虚拟化路径上的 `createNode`）的挂载选项。
 *
 * 刻意做成一个常量对象而不是每次 `{ math: MATH }`：`renderInto` 的 effect 依赖
 * 数组里如果放的是一个每次都新建的字面量，React 会认为它变了、反复重建正文。
 */
export const MOUNT_OPTIONS: MountOptions = { math: MATH };
