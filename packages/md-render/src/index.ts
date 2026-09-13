/**
 * `@markdownbuddy/md-render` —— Markdown 静态渲染器。
 *
 * 六层 + 一个适配层，依赖方向单向：
 *
 * ```text
 * slug.ts     锚点生成（纯函数 + 计数器）
 * node.ts     渲染树的数据结构
 * render.ts   markdown-it token → 渲染树      ← 核心，零 DOM 依赖
 * html.ts     渲染树 → HTML 字符串             ← 与 cmark 逐字节对齐
 * block.ts    渲染树 → 块（顶层节点 + 身份）
 * registry.ts 块插件注册表（判定 / 估算 / 调度）← 纯数据
 * blocks.ts   内置块插件表（估算公式在这）      ← 纯数据
 * mount.ts    渲染树 → DOM                     ← 唯一的平台适配层
 * ```
 *
 * 核心（`slug` / `node` / `render` / `html` / `block` / `registry` / `blocks`）不引用
 * 任何 DOM 或框架 API，因此能在裸 Node 里直接测试、能原样跨 Worker 边界传递。
 * 桌面端只用到 `mount.ts` 这一句适配，React 前端再用它包一个容器组件。
 *
 * `html.ts` 除了"导出 HTML"之外还有个作用：有了它才能拿 CommonMark 官方 spec
 * 做精确比对（见 `spec.test.ts`）—— 正确性因此是可验证的，而不是靠信心。
 *
 * `registry.ts` / `blocks.ts` 的纯度是**有断言守着的**：`registry.test.ts` 里的
 * "DOM 哨兵"把 `document` 换成抛异常的 getter，再走一遍全部公开 API。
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

export { renderHtml, serializeHtml } from './html.ts';

export { slugify, Slugger } from './slug.ts';
export type { Heading } from './slug.ts';

export { blockTag, blockText, isElementBlock, splitBlocks, visualWidth } from './block.ts';
export type { Block } from './block.ts';

export {
  BlockRegistryError,
  createRegistry,
  DEFAULT_BLOCK_HEIGHT,
  FALLBACK_BLOCK_NAME,
  MIN_BLOCK_HEIGHT,
} from './registry.ts';
export type { BlockHandle, BlockMountContext, BlockPlugin, BlockRegistry } from './registry.ts';

export { BUILTIN_PLUGINS, DEFAULT_BLOCK_METRICS, makeBuiltinPlugins } from './blocks.ts';
export type { BlockMetrics } from './blocks.ts';

export { createNode, renderInto } from './mount.ts';
