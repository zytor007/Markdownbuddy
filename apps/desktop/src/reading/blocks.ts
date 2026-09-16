/**
 * 应用唯一的块注册表 —— 谁负责"重块"（块级公式 / 图片块 …）的挂载。
 *
 * ## 为什么只建一份
 *
 * 注册表是**有状态**的（插件表、解析顺序、`estimateHeight` 用的排版尺寸），每次
 * 挂载都新建一份等于反复重建同一张表；而虚拟化的每一帧都要问它两件事
 * （这一块估多高、它有没有 `mounter`），建在模块级常量上是零分配的那条路。
 *
 * 与 `math.ts` 的 `MATH` 是同一个理由，只是那份是"公式渲染器注册表"、这份是
 * "块插件注册表"。
 *
 * `lightbox` 传的是**工厂**（`appLightbox`）而不是实例：这个常量在 import 时就被
 * 求值，而那时候还不该碰 `document.body`（见 `lightbox.ts` 的头注）。工厂让"一个
 * 文档一个遮罩"那件事推迟到真正挂载时。
 *
 * ## 这里曾经还有 `mountDocument` / `mountBlocks`
 *
 * 它们是 M1 阶段的入口："整篇一次全挂上"。当时的注释就写着 `mountBlocks` 是
 * **被虚拟化替换掉的接缝** —— T6b 把 `mountVirtualDocument`（`virtual.ts`）接进
 * `DocumentBody` 之后，这个接缝就没人走了，只剩两个测试文件还在拿它当载体。
 *
 * 留着它的代价不是"多几十行"，而是**测试守的是一条没人走的路**：真正的入口上
 * 同一处漏了（比如忘了收灯箱、判据写成了 `isHeavy`），那些用例照旧全绿。
 * 所以把它删掉，测试改走 `mountVirtualDocument`。原来由它承担的三件事现在各有归属：
 *
 * | 原来在 `mountDocument` / `mountBlocks` 里 | 现在在哪 |
 * |---|---|
 * | `splitBlocks` + 逐块 `createNode` | `virtual.ts` 的 `attachBlocks`（按窗口现建现插） |
 * | `BLOCKS.resolve(block).mount !== undefined` 这道判据 | 同上（**逐字一致**，别在这里重写一份） |
 * | 换文档时 `closeLightbox` | `virtual.ts` 的 `mountVirtualDocument` 开头 |
 */

import {
  createRegistry,
  DEFAULT_BLOCK_METRICS,
  makeBuiltinPlugins,
  type BlockRegistry,
} from '@markdownbuddy/md-render';

import { appLightbox } from './lightbox.ts';
import { CLIPBOARD } from './clipboard.ts';
import { GRAPH } from './graph.ts';
import { HIGHLIGHT } from './highlight.ts';
import { MATH } from './math.ts';

/**
 * 应用唯一的块注册表。
 *
 * `math` 传的是**渲染器注册表**（不是实例化的渲染器）：块插件在 `mount()` 时才去
 * 问它，所以"用哪个 TeX 引擎"这个决定仍然只在 `math.ts` 里做一次。
 *
 * `highlight` 传的是**运行时**（`HIGHLIGHT`）而不是裸客户端：代码块的 mounter
 * 只认识 `HighlightSource` 那个接口，而"这条请求走完要采样一次状态"是应用层的
 * 事（`highlight.ts`）。把它包在注入进来的对象里，块插件就完全不需要知道
 * Worker 池、熔断、状态栏这些东西存在。
 *
 * `clipboard` 与上面三个不同：它是**可能没有**的那一个（宿主不给剪贴板能力的
 * 时候），而且没有它不该让挂载失败 —— 只是**不出复制按钮**。所以这里用条件展开：
 * `exactOptionalPropertyTypes` 之下，"没有这个属性"与"属性是 undefined"是两种
 * 状态，而 `md-render` 只认前者（与 `makeBuiltinPlugins` 里 `mount` 那两处同款）。
 */
export const BLOCKS: BlockRegistry = createRegistry(
  makeBuiltinPlugins(DEFAULT_BLOCK_METRICS, {
    math: MATH,
    lightbox: appLightbox,
    highlight: HIGHLIGHT,
    graph: GRAPH,
    ...(CLIPBOARD === undefined ? {} : { clipboard: CLIPBOARD }),
  }),
);
