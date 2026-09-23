/**
 * 应用唯一的块注册表 —— 谁负责"重块"（块级公式 / 图片块 …）的挂载。
 *
 * ## 为什么只建一份
 *
 * 注册表是**有状态**的（插件表、解析顺序、`estimateHeight` 用的排版尺寸），每次
 * 挂载都新建一份等于反复重建同一张表；而虚拟化的每一帧都要问它两件事
 * （这一块估多高、它有没有 `mounter`），建在模块级常量上是零分配的那条路。
 *
 * ⚠️ 但**拼装**那一步是 `makeBlocks(clipboard)`（下面那个工厂）—— 模块级那份
 * 只是它绑上 `CLIPBOARD`。这样测试能拿到一份"与应用逐字相同、只是剪贴板是它
 * 自己那只"的注册表，而不必另拼一份影子表。
 *
 * 与 `math.ts` 的 `MATH` 是同一个理由，只是那份是"公式渲染器注册表"、这份是
 * "块插件注册表"。
 *
 * `lightbox` 传的是**注入项**（`LIGHTBOX` = 工厂 + 放大按钮文案），不是实例：
 * 这个常量在 import 时就被求值，而那时候还不该碰 `document.body`
 * （见 `lightbox.ts` 的头注）。工厂让"一个文档一个遮罩"那件事推迟到真正挂载时；
 * 文案是 T12c 加的放大按钮的可见文字（键盘用户打开灯箱的唯一入口），
 * 与工厂**绑在一起给**，理由见 `md-render` 的 `ImageLightbox` 头注。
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
  type ClipboardWriter,
} from '@markdownbuddy/md-render';

import { LIGHTBOX } from './lightbox.ts';
import { t } from '../locales/zh-CN.ts';
import { CLIPBOARD } from './clipboard.ts';
import { GRAPH } from './graph.ts';
import { HIGHLIGHT } from './highlight.ts';
import { MATH } from './math.ts';

/**
 * 造一份块注册表。**应用与测试共用这一份**（`BLOCKS` 就是它绑上 `CLIPBOARD`）。
 *
 * 为什么把 `clipboard` 留成参数而不是直接读 `CLIPBOARD`：测试环境里
 * `navigator.clipboard` **不存在**（`clipboard.ts` 头注第 3 条），于是 `CLIPBOARD`
 * 是 `undefined` ⇒ 一颗复制按钮都不建 —— 而"复制之后不落盘"这条门禁恰恰需要
 * 那几颗按钮真的存在。让调用方给，测试就能给出自己那一只写手，而**其余部分
 * 仍然是应用那条真路**（同一个 `MATH` / `HIGHLIGHT` / `GRAPH`、同一份尺寸）。
 *
 * 写成工厂而不是"测试自己再拼一遍 `makeBuiltinPlugins`"：那样拼的是一份**影子
 * 注册表**，两处迟早分叉（比如将来 `graph` 多注入一项），而分叉的症状是
 * "测试里的表格和应用里的表格不是同一张"。
 */
export function makeBlocks(clipboard: ClipboardWriter | undefined): BlockRegistry {
  return createRegistry(
    makeBuiltinPlugins(DEFAULT_BLOCK_METRICS, {
      math: MATH,
      lightbox: LIGHTBOX,
      highlight: HIGHLIGHT,
      graph: GRAPH,
      // 文案查表器（T12d）：渲染核心只出 `{ key, params }`，字在 `locales/zh-CN.ts`。
      // ⚠️ **无条件注入**（不像 `clipboard` 那样条件展开）：它没有"宿主给不给"这一说，
      // 缺席只可能是装配漏了 —— 那种情况下装具会点名报错，而不是画一颗没字的按钮。
      translate: t,
      ...(clipboard === undefined ? {} : { clipboard }),
    }),
  );
}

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
 * 时候），而且没有它不该让挂载失败 —— 只是**不出复制按钮**。条件展开那一条
 * 由 `makeBlocks` 负责（`exactOptionalPropertyTypes` 之下，"没有这个属性"与
 * "属性是 undefined"是两种状态，而 `md-render` 只认前者 —— 与
 * `makeBuiltinPlugins` 里 `mount` 那两处同款）。
 */
export const BLOCKS: BlockRegistry = makeBlocks(CLIPBOARD);
