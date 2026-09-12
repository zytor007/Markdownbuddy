/**
 * `@markdownbuddy/md-render` —— Markdown 静态渲染器。
 *
 * 三层，依赖方向单向：
 *
 * ```text
 * slug.ts   锚点生成（纯函数 + 计数器）
 * node.ts   渲染树的数据结构
 * render.ts markdown-it token → 渲染树      ← 核心，零 DOM 依赖
 * mount.ts  渲染树 → DOM                    ← 唯一的平台适配层
 * ```
 *
 * 核心（`slug` / `node` / `render`）不引用任何 DOM 或框架 API，因此能在裸 Node
 * 里直接测试、能原样跨 Worker 边界传递。桌面端只用到 `mount.ts` 这一句适配，
 * React 前端再用它包一个容器组件。
 */

export {
  element,
  findAll,
  flattenText,
  isElement,
  isText,
  text,
} from './node.ts';
export type { ElementNode, RenderNode, TextNode } from './node.ts';

export { renderDocument } from './render.ts';
export type { RenderedDocument, RenderOptions } from './render.ts';

export { slugify, Slugger } from './slug.ts';
export type { Heading } from './slug.ts';

export { createNode, renderInto } from './mount.ts';
