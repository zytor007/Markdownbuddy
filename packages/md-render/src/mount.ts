/**
 * 渲染树 → 真实 DOM。
 *
 * 这是这个包里**唯一**碰 DOM 的模块，也刻意做得很薄：只有"建元素、设属性、
 * 追加子节点"三件事。所有关于"该渲染成什么"的决定都已经在 [`./render.ts`]
 * 里做完了，所以这一层不需要、也不应该有测试之外的逻辑 —— M2 的虚拟化会
 * 反复调用它，任何多余的工作都会乘上块的数量。
 *
 * 文本节点一律走 `createTextNode`，因此**不需要**手工做 HTML 实体转义：
 * 转义在字符串拼 HTML 时才必要，这里是结构化地建节点，转义层根本不存在，
 * 也就没有"忘了转义"这一类 bug。
 */

import { type RenderNode } from './node.ts';

/**
 * 把一个渲染节点造成真实的 DOM 节点。
 *
 * `doc` 可传入，是为了让测试能用自己的文档实现（见 `mount.test.ts` 里那个
 * 录制式替身）—— 替身不需要浏览器，也不需要往依赖里加 jsdom。
 */
export function createNode(node: RenderNode, doc: Document = document): Node {
  if (node.kind === 'text') {
    return doc.createTextNode(node.text);
  }

  const element = doc.createElement(node.tag);

  for (const [name, value] of Object.entries(node.attrs)) {
    element.setAttribute(name, value);
  }

  for (const child of node.children) {
    element.append(createNode(child, doc));
  }

  return element;
}

/**
 * 用一批渲染节点替换容器里的内容。
 *
 * 先攒进 `DocumentFragment` 再一次性替换：直接往容器里逐个 append 会让浏览器
 * 反复重排，块一多就是肉眼可见的卡顿。碎片只有一次插入。
 */
export function renderInto(
  container: Element,
  nodes: readonly RenderNode[],
  doc: Document = document,
): void {
  const fragment = doc.createDocumentFragment();

  for (const node of nodes) {
    fragment.append(createNode(node, doc));
  }

  container.replaceChildren(fragment);
}
