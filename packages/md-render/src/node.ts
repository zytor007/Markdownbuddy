/**
 * 渲染树的节点类型。
 *
 * ## 为什么核心产出的是**纯数据**，而不是 DOM 节点，也不是 React 元素
 *
 * 三种都试得起，但只有一种不会在 M2 被推倒重来。
 *
 * **直接产出 DOM 节点**：解析逻辑就绑死在浏览器上了。`node --test` 里连
 * `document` 都没有，于是每个渲染测试都得拖进 jsdom —— 而渲染规则恰恰是
 * 最该被快速、大量覆盖的部分（实施方案 §6.1 把渲染器列为单元测试对象）。
 *
 * **产出 React 元素**：表面上很顺（前端本来就是 React），但它把**文档正文**
 * 交到了 React 的协调器手里。而实施方案 §4.2 给块插件定的契约是
 * `mount(el): { update?, destroy }`，§4.6 的块级虚拟化（Fenwick 高度索引、
 * spacer 占位、视口优先挂载）也要由 `md-render` 自己持有。这两件事都要求
 * 渲染器**自己决定每个块什么时候被挂载、什么时候被销毁**。用 React 元素
 * 描述两万个块，等于把挂载时机让给 React —— 到 M2 做虚拟化时只能整个重写。
 *
 * 所以这里选第三条路：核心只产出**可序列化的普通对象**。
 *
 * * 零依赖 → 能在裸 Node 里跑，`node --test` 直接断言，不需要 jsdom
 * * 可序列化 → 能原样跨 Worker 边界传回来（§4.1 的解析流程跑在 Worker 里）
 * * 挂载时机可控 → M2 的虚拟化只要挑一部分节点交给 `mount.ts` 就行
 *
 * DOM 挂载被隔离在 [`../mount.ts`] 这一层薄适配里，React 前端则用它包一个
 * 容器组件。两边都只依赖这份数据结构，谁换掉都不影响解析核心。
 */

/** 元素节点。 */
export interface ElementNode {
  /** 判别标签。用字符串判别符而不是 `instanceof`，因为节点要能跨 Worker 传。 */
  readonly kind: 'element';
  /** 标签名，小写。例如 `p`、`h2`、`blockquote`。 */
  readonly tag: string;
  /**
   * 属性。值一定是字符串 —— 属性名保持原样（不转 camelCase），
   * 因为它最终要经 `setAttribute` 落到 DOM 上，转一道只会多一层映射。
   */
  readonly attrs: Readonly<Record<string, string>>;
  /** 子节点。空元素（`hr`、`img`）是空数组，不省略 —— 省了每个消费者都要判空。 */
  readonly children: readonly RenderNode[];
}

/** 纯文本节点。 */
export interface TextNode {
  /** 判别标签。 */
  readonly kind: 'text';
  /** 文本内容。**尚未转义** —— 转义发生在写进 DOM / HTML 的那一刻。 */
  readonly text: string;
}

/** 渲染树里的一个节点。 */
export type RenderNode = ElementNode | TextNode;

/** 造一个元素节点。 */
export function element(
  tag: string,
  attrs: Readonly<Record<string, string>> = {},
  children: readonly RenderNode[] = [],
): ElementNode {
  return { kind: 'element', tag, attrs, children };
}

/** 造一个文本节点。 */
export function text(value: string): TextNode {
  return { kind: 'text', text: value };
}

/** 是不是元素节点。 */
export function isElement(node: RenderNode): node is ElementNode {
  return node.kind === 'element';
}

/** 是不是文本节点。 */
export function isText(node: RenderNode): node is TextNode {
  return node.kind === 'text';
}

/**
 * 取出渲染树的**纯文本**。
 *
 * 两个地方要用它：给标题算锚点（`## **加粗**的标题` 的锚点里不该出现星号），
 * 以及测试里断言"源文档里的字一个都没丢"。
 *
 * 注意它**不做**实体转义，也不要拿它当 `textContent` 的替代品去做安全判断 ——
 * 它只是把树里已有的文本拼起来。
 */
export function flattenText(nodes: readonly RenderNode[]): string {
  let out = '';

  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text;
    } else {
      out += flattenText(node.children);
    }
  }

  return out;
}

/**
 * 按标签名收集所有元素（深度优先，保持文档顺序）。
 *
 * 测试与大纲逻辑用它，比手写递归可读。
 */
export function findAll(
  nodes: readonly RenderNode[],
  predicate: (node: ElementNode) => boolean,
): ElementNode[] {
  const found: ElementNode[] = [];

  const visit = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (node.kind === 'text') {
        continue;
      }
      if (predicate(node)) {
        found.push(node);
      }
      visit(node.children);
    }
  };

  visit(nodes);
  return found;
}
