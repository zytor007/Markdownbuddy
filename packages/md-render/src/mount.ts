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

import { isInlineMath, paintMath } from './math/paint.ts';
import { type MathRegistry } from './math/tex.ts';
import { type RenderNode } from './node.ts';

/** 建树时的可选能力。不传就是"只用不到外部渲染器的那部分能力"。 */
export interface MountOptions {
  /**
   * 公式渲染器链。注入了 → **行内**公式在建树时**同步**画上去。
   *
   * ## 为什么行内公式不走"重组件延迟挂载"
   *
   * §4.2 / §4.6 把 KaTeX 列进 `isHeavy` 那一类（等 `IntersectionObserver` 报
   * "接近视口"才初始化）。那条规则针对的是**块级**公式：它独占一行，延迟前后
   * 的高度差可以靠 spacer 兜住。
   *
   * 行内公式不在文本流之外 —— 它就夹在一句话中间（`当 $x > 0$ 时`）。
   * 延迟渲染会让这一行的宽度先短后长，同一个段落里所有行跟着重排，
   * 用户看到的是**整段文字跳一下**。所以行内公式必须同步。
   *
   * 这也是"公式"与"图表 / 代码高亮"的**唯一**区别：后两者永远是独立的块。
   */
  readonly math?: MathRegistry;
}

/**
 * 把一个渲染节点造成真实的 DOM 节点。
 *
 * `doc` 可传入，是为了让测试能用自己的文档实现（见 `mount.test.ts` 里那个
 * 录制式替身）—— 替身不需要浏览器，也不需要往依赖里加 jsdom。
 */
export function createNode(
  node: RenderNode,
  doc: Document = document,
  options: MountOptions = {},
): Node {
  if (node.kind === 'text') {
    return doc.createTextNode(node.text);
  }

  const element = doc.createElement(node.tag);

  for (const [name, value] of Object.entries(node.attrs)) {
    element.setAttribute(name, value);
  }

  // 行内公式：画上去（见 `MountOptions.math` 的理由），然后**不再挂子节点** ——
  // 属性已设好，子节点（那段 `$…$` 的兜底源码文本）正是要换掉的东西。
  //
  // 判据走 `isInlineMath`，与"块级公式不在这里渲染"这件事**成对**：
  // 块级公式由 `registry.mount()` 延迟挂载，`blocks.ts` 的 math 插件负责。
  const math = options.math;
  if (math !== undefined && isInlineMath(node)) {
    paintMath(element, node, math);
    return element;
  }

  for (const child of node.children) {
    element.append(createNode(child, doc, options));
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
  options: MountOptions = {},
): void {
  const fragment = doc.createDocumentFragment();

  for (const node of nodes) {
    fragment.append(createNode(node, doc, options));
  }

  container.replaceChildren(fragment);
}
