import { blockText, renderDocument, splitBlocks, type BlockRange, type GlobalInputs, type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { assetUrl } from '../ipc/index.ts';
import type { DocumentSnapshot } from '../ipc/types.ts';
import { carryBlockTexts, type ReuseDecision } from './reparse.ts';

/** 一次解析的产物：正文节点 + 大纲。 */
export interface RenderedDocument {
  /**
   * 产出这份树的**那份源码**（2026-10-27 第七批）。
   *
   * ⚠️ 没有它就算不出"这次编辑改了哪一段" —— `blockRanges` 只知道位置、不知道
   * 字节。而 `reparse.ts` 的 `changeBetween` 要的正是"上一份源码"与"这一份"。
   *
   * 它与 `document.text` **可能不同**：编辑态重解析有 250ms 去抖，窗口里用户
   * 接着打字时，树上挂的是上一次解析时的文本。
   */
  readonly text: string;
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /**
   * 每一块的源码区间（与 `nodes` 等长），**下一轮算增量要用**。
   *
   * 它是 `md-render` 的 `blockRanges` 原样带过来的一列 —— 不派生、不加工。
   */
  readonly ranges: readonly (BlockRange | null)[];
  /**
   * 这一次解析的**全局输入指纹**（跨块状态：引用定义 / 脚注 / 标题锚点）。
   *
   * 下一轮拿它与新的那一份比，就知道"别的块会不会被我改坏"。它是
   * `planReuse` 的第二个输入，与 `ranges` 来自**同一次**解析。
   */
  readonly globals: GlobalInputs;
  /**
   * 这一轮"哪些块的可见文字是沿用上一轮的"（T14 第七批的**第一个生产消费者**）。
   *
   * ⚠️ 它只是**诊断 + 判据**的载荷：最终那一列已经落在 `blockTexts` 里了。
   * 留在这里是为了让"这一次到底复用了几个块"能被断言 —— 否则"一个都没复用"
   * 与"全都复用对了"在结果上无法区分（工作约定 §二十）。
   */
  readonly reuse: Pick<ReuseDecision, 'kind' | 'sources'> & { readonly reused: readonly number[] };
  /**
   * 每一块的**可见文字**（T9d 第二批），下标与块号一致。
   *
   * ⚠️ 它必须与 `nodes` **同一次解析**产出的：切块用的是 `splitBlocks`，
   * 而虚拟化控制器在 `mountVirtualDocument` 里也会切一次。两处同源、同序，
   * 所以"查找命中第 3 块"与"控制器挂的第 3 块"是同一块。
   *
   * 写在这里（而不是让正文组件现算）有两个理由：解析那一次已经遍历过整棵树，
   * 顺手摊平是零额外成本；而**放进这个对象里**意味着它不可能与 `nodes` 分家
   * —— 两个属性永远来自同一次 `renderOf`。
   */
  readonly blockTexts: readonly string[];
}

/**
 * 把一份快照解析成渲染树。**这是"正文变成渲染树"的唯一口径。**
 *
 * 打开文档与编辑态重解析都走这里。各写一遍的症状是"某一处忘了把图片路径
 * 换成 asset 地址"—— 那一路的图片会静默消失（WebView 加载不了本地文件）。
 *
 * ## 第二个参数是"上一份"（2026-10-27 第七批）
 *
 * 给了它就顺手算一次增量：`reparse.ts` 的 `carryBlockTexts` 决定"哪几块的
 * 可见文字还能照搬"。**不给就是全量**（第一次打开、换文档）。
 *
 * ⚠️ 它**不省解析** —— `renderDocument` 仍然是整篇的，理由见 `reparse.ts` 头注
 * （块的渲染树不是它自己源码的函数）。省的是"逐块摊平文字"那一遍。
 * ⚠️ 上一份来自**别的文档**时不需要特别处理：认块靠的是"区间 + 指纹"，
 * 两样都对上才沿用，而那时两边的字节本来就是一回事。
 */
export function renderOf(
  snapshot: DocumentSnapshot,
  previous: RenderedDocument | null = null,
): RenderedDocument {
  const rendered = renderDocument(snapshot.text, {
    resolveImage: (src) => assetUrl(src, snapshot.directory),
  });

  const blocks = splitBlocks(rendered.nodes, rendered.blockRanges);

  const reuse = carryBlockTexts(
    previous === null
      ? null
      : {
          text: previous.text,
          ranges: previous.ranges,
          globals: previous.globals,
          blockTexts: previous.blockTexts,
        },
    {
      text: snapshot.text,
      ranges: rendered.blockRanges,
      globals: rendered.globalInputs,
      blockCount: blocks.length,
    },
  );

  return {
    text: snapshot.text,
    nodes: rendered.nodes,
    headings: rendered.headings,
    ranges: rendered.blockRanges,
    globals: rendered.globalInputs,
    // carried duplicates blockTexts and the planning maps are transient.
    // Only the coordinates are needed for the next navigation or render.
    reuse: { kind: reuse.kind, sources: reuse.sources, reused: reuse.kind === 'fresh' ? [] : reuse.reused },
    // ⚠️ 与 `nodes` 必须用**同一次** `splitBlocks` 的口径（见 `RenderedDocument`
    // 里 `blockTexts` 的注）。沿用的那一格直接用上一轮的字符串，其余现算 ——
    // 两边**同源**是这条增量唯一的前提（`reparse.test.ts` 逐项对账）。
    blockTexts: blocks.map((block, at) => reuse.carried[at] ?? blockText(block)),
  };
}
