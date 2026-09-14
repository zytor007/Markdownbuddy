/**
 * 块级挂载 —— 把"不能靠建树完成"的块挂上去。
 *
 * ## 为什么需要这一步（一个真实缺口）
 *
 * `renderInto` 走的是 `createNode`，而 `createNode` 只同步渲染**行内**公式
 * （理由见 `mount.ts` 的 `MountOptions.math`：行内公式夹在文本流里，延迟会让整段
 * 重排）。**块级**公式是 `isHeavy` 的块 —— 树里只有源码 + 兜底文本，真正的渲染
 * 由 `registry.mount()` 负责。
 *
 * 但注册表的 `mount()` 是个 API，**没有人会替你调用它**。少了这一步，症状是
 * "行内公式都渲染了，块级公式全都还是 `$$…$$` 源码" —— 而没有任何报错。
 *
 * 这也是 M2 块级虚拟化的入口形态：将来由它决定"哪一块、什么时候"挂载
 * （`IntersectionObserver` + 视口优先）。今天先做**最笨但正确**的版本：
 * 一次全挂上，同时把 handle 收好、卸载时逐个 destroy。
 *
 * ## 今天与 M2 的差别，写在明处
 *
 * - **没有延迟**：所有块立刻挂载。M2 改成"接近视口才挂"，`mountBlocks` 就是那个
 *   被替换掉的接缝 —— 而不是散在组件里的若干处判断。
 * - **估算高度用默认值**：`DEFAULT_BLOCK_METRICS` 只在"摆 spacer"时才有意义，
 *   而今天不摆。M2 接虚拟化时必须改成从 `md-tokens` 算出来的真值（依赖方向是
 *   单向的：md-render 不能反过来依赖 md-tokens，所以只能由应用层注入）。
 */

import {
  createRegistry,
  DEFAULT_BLOCK_METRICS,
  makeBuiltinPlugins,
  renderInto,
  splitBlocks,
  type BlockHandle,
  type BlockRegistry,
  type RenderNode,
} from '@markdownbuddy/md-render';

import { MATH, MOUNT_OPTIONS } from './math.ts';

/**
 * 应用唯一的块注册表。
 *
 * 单例的理由与 `MATH` 相同：注册表是有状态的（插件表、解析顺序），每次挂载都
 * 新建一份等于反复重建同一张表。
 */
export const BLOCKS: BlockRegistry = createRegistry(
  makeBuiltinPlugins(DEFAULT_BLOCK_METRICS, { math: MATH }),
);

/**
 * 把 `host` 里需要挂载的块挂上，返回它们的手柄（卸载时逐个 `destroy()`）。
 *
 * ⚠️ **块与元素必须一一对应**。`renderInto` 把渲染树的顶层节点逐个建出来，
 * 所以 `host.children` 与 `nodes`（以及 `splitBlocks(nodes)`）是同序同长的。
 * 这条对应关系**当场断言**：哪天有人在正文外面包一层容器，错位挂载会把公式画到
 * 别人的元素上 —— 那种症状是"内容串了"，比报错难查得多。
 */
export function mountBlocks(host: Element, nodes: readonly RenderNode[]): BlockHandle[] {
  const blocks = splitBlocks(nodes);
  const elements = Array.from(host.children);

  if (elements.length !== blocks.length) {
    throw new Error(
      `正文的块与元素对不上：块 ${blocks.length} 个、元素 ${elements.length} 个。` +
        '挂载靠的是"第 i 个块配第 i 个元素"，错位会把内容渲染到别的块上。',
    );
  }

  const handles: BlockHandle[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const element = elements[index];
    if (block === undefined || element === undefined) {
      continue;
    }

    // 判据是"这个插件**有没有** mounter"，不是"它重不重"：
    // 今天 `chart` 也是 `isHeavy` 却没有生产者（契约先落），拿 `isHeavy` 筛
    // 会让 `mount()` 当场抛错 —— 而且抛的是"还没有 mounter"，看起来像 bug。
    // 用 `mount !== undefined` 筛，将来谁补上 mounter 就自动生效。
    if (BLOCKS.resolve(block).mount === undefined) {
      continue;
    }

    handles.push(BLOCKS.mount(block, element as HTMLElement));
  }

  return handles;
}

/**
 * 把一篇渲染树挂进容器：**先建树、再挂重块**。返回需要保管的手柄。
 *
 * 两步分开是架构决定的（行内公式必须建树时同步完成，块级公式要留给虚拟化决定
 * 时机），但对调用方来说它们是同一件事 —— "把这篇文档显示出来"。所以合成一个
 * 函数，组件那边就只剩生命周期管理：挂载时调它、卸载时把交回的手柄逐个 destroy。
 *
 * 合起来还有个实际好处：**"两步都做了"因此可测**。如果让组件自己去调两次，
 * 漏掉任何一处都只表现为"某些公式显示成源码"，而测试碰不到组件
 * （没有 jsdom，React 组件在这套测试里是盲区）。
 */
export function mountDocument(
  host: Element,
  nodes: readonly RenderNode[],
  doc: Document = document,
): BlockHandle[] {
  renderInto(host, nodes, doc, MOUNT_OPTIONS);
  return mountBlocks(host, nodes);
}
