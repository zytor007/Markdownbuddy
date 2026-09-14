/**
 * 录制式 DOM 替身 —— 渲染树落地层（`mount.ts` / `math/paint.ts`）的测试共用夹具。
 *
 * ## 为什么要抽成一个模块
 *
 * 两个测试文件用的是同一套替身：`mount.test.ts`（建树 + 行内公式）与
 * `math/paint.test.ts`（公式画上去）。各写一份的话，两边会慢慢分叉 ——
 * 而替身一旦分叉，"两处验的是同一个 DOM 契约"这件事就没人保证了。
 * 这是项目里"测试替身只能有一份真源"的一贯做法。
 *
 * ## 它不是 mock
 *
 * 它实现的是 `mount.ts` / `math/paint.ts` 真正用到的那几个 DOM API，语义按
 * DOM 规范来，`mount.ts` 一行都不用改，也拿不到"这是测试"的信号。
 *
 * | API | 替身怎么做 |
 * |---|---|
 * | `createElement` / `createTextNode` | 建节点（文本节点逐字符记原文） |
 * | `setAttribute` | **断言值必须是 `string`**（见下） |
 * | `append` / `replaceChildren` | 展开 `DocumentFragment` —— 漏展开等于内容不显示 |
 * | `innerHTML = s` | **清空子节点**，并记下 `s`；**不解析**（见下） |
 * | `textContent = s` | **清空子节点**，放一个文本节点 `s`（真 DOM 的语义） |
 *
 * 两条硬断言（不是记录，是直接抛）：
 *
 * * `setAttribute` 的值必须是 `string`。`render.ts` 的 `attr()` 刻意做了强制
 *   转换（markdown-it 会给有序列表塞数字型的 `start`），这条让它在**整份语料**
 *   上被验证，而不是只测一个样例。
 * * `DocumentFragment` 漏进树里要炸 —— 浏览器不会渲染碎片的内容。
 *
 * ## `innerHTML` 为什么**不解析**
 *
 * 解析 HTML 等于在这里再写一个 HTML 解析器，那份实现的正确性没人守得住。
 * 替身要验的是"**我们调了哪个 API、参数是什么、什么顺序**"，不是"浏览器怎么
 * 解析"—— 后者是 DOM 规范保证的，不属于我们该测的东西。
 *
 * 代价是：设过 `innerHTML` 的元素已经不是渲染树的形状，没法走
 * "两条落地路径产出同一棵树"的对账。所以 `toRenderTree` 对它**报错**，
 * 而不是静默给出一个空子树 —— 见那里的注释。
 */

import { createNode, type MountOptions } from './mount.ts';
import { type RenderNode } from './node.ts';

/** 替身文本节点。 */
export interface FakeText {
  readonly kind: 'text';
  readonly text: string;
}

/** 替身文档碎片。它**不允许**出现在最终的树里（见 `toRenderTree`）。 */
export interface FakeFragment {
  readonly kind: 'fragment';
  readonly children: FakeNode[];
  append(...nodes: FakeNode[]): void;
}

/** 替身元素。 */
export interface FakeElement {
  readonly kind: 'element';
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: FakeNode[];
  /** 最后一次 `innerHTML = …` 写进来的值；从没设过是 `null`。 */
  innerHTML: string | null;
  /** 最后一次 `textContent = …` 写进来的值；从没设过是 `null`。 */
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
}

/** 替身节点。 */
export type FakeNode = FakeFragment | FakeElement | FakeText;

/** 一次替身 DOM 会话：掏出一个 `Document` 替身和一份调用日志。 */
export interface FakeDom {
  readonly document: Document;
  readonly log: string[];
}

/**
 * 造一次替身会话。
 *
 * `log` 是**调用流水**（不是状态快照）：顺序敏感的断言（"容器只被碰一次"、
 * "画完公式就不再挂子节点"）都靠它。
 */
export function createFakeDom(): FakeDom {
  const log: string[] = [];

  /** `append` / `replaceChildren` 的共有语义：碎片要被展开，不能整体塞进去。 */
  const expand = (target: FakeNode[], nodes: readonly FakeNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'fragment') {
        target.push(...node.children);
      } else {
        target.push(node);
      }
    }
  };

  const makeElement = (tag: string): FakeElement => {
    // 两个写入型属性都存在闭包里，因为要把**每一次写入**都记进 log ——
    // 而对象字面量里的 getter / setter 正好能同时做到"留痕"和"存值"。
    let innerHTML: string | null = null;
    let textContent: string | null = null;

    const element = {
      kind: 'element' as const,
      tag,
      attrs: {} as Record<string, string>,
      children: [] as FakeNode[],

      get innerHTML(): string | null {
        return innerHTML;
      },

      set innerHTML(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.innerHTML 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`innerHTML ← <${tag}> ${value.length} 字符`);
        innerHTML = value;
        // 真 DOM：设 innerHTML 会**替换**全部子节点。替身不解析字符串，
        // 但必须如实清空 —— 否则"渲染成功"之后旧的兜底文本还挂在树上。
        element.children.length = 0;
      },

      get textContent(): string | null {
        return textContent;
      },

      set textContent(value: string) {
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}>.textContent 收到的不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`textContent ← <${tag}> ${JSON.stringify(value)}`);
        textContent = value;
        element.children.length = 0;
        if (value !== '') {
          element.children.push({ kind: 'text', text: value });
        }
      },

      setAttribute(name: string, value: string) {
        // 见文件头：这不是记录，是断言。
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}> 的 ${name} 属性不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`setAttribute <${tag}> ${name}=${JSON.stringify(value)}`);
        element.attrs[name] = value;
      },

      append(...nodes: FakeNode[]) {
        log.push(`append → <${tag}>`);
        expand(element.children, nodes);
      },

      replaceChildren(...nodes: FakeNode[]) {
        log.push(`replaceChildren → <${tag}>`);
        element.children.length = 0;
        expand(element.children, nodes);
      },
    };

    return element;
  };

  const doc = {
    createTextNode(text: string): FakeText {
      log.push(`createTextNode ${JSON.stringify(text)}`);
      return { kind: 'text', text };
    },

    createElement: makeElement,

    createDocumentFragment(): FakeFragment {
      log.push('createDocumentFragment');
      const children: FakeNode[] = [];
      return {
        kind: 'fragment',
        children,
        append(...nodes: FakeNode[]) {
          expand(children, nodes);
        },
      };
    },
  };

  // 这个 cast 是**类型形式**，不是"绕过检查"：替身实现的就是落地层用到的那几个
  // 方法，其余 Document 成员从不触碰（真碰了就是这里报 undefined，而不是静默通过）。
  return { document: doc as unknown as Document, log };
}

/** 直接造一个替身元素（绕过 `createElement`，用于"容器"这类不记 log 的场景）。 */
export function fakeElement(fake: FakeDom, tag: string): FakeElement {
  return (fake.document.createElement as (tag: string) => FakeElement)(tag);
}

/**
 * 替身攒出的树 → 渲染树。碎片出现即为缺陷。
 *
 * 设过 `innerHTML` 的元素**报错**：它的子树已经不是渲染树的形状了，
 * 继续走等于拿一棵空树去对账，会得出"一致"这种假结论。
 */
export function toRenderTree(nodes: readonly FakeNode[]): RenderNode[] {
  return nodes.map((node): RenderNode => {
    if (node.kind === 'text') {
      return { kind: 'text', text: node.text };
    }
    if (node.kind === 'fragment') {
      throw new Error('DocumentFragment 漏进了树里 —— 它的内容不会被渲染出来');
    }
    if (node.innerHTML !== null) {
      throw new Error(
        `替身 <${node.tag}> 的子树被 innerHTML 换掉了（${node.innerHTML.length} 字符）—— ` +
          '它不再是渲染树的形状，无法参与"两条落地路径产出同一棵树"的对账。' +
          '（对账路径上不该注入公式渲染器：行内公式会被画成 KaTeX 的 HTML。）',
      );
    }
    return {
      kind: 'element',
      tag: node.tag,
      attrs: { ...node.attrs },
      children: toRenderTree(node.children),
    };
  });
}

/**
 * 把一批渲染节点挂进替身文档，并收窄回替身类型。
 *
 * `createNode` 的签名返回 DOM 标准的 `Node`，而我们明知替身给的是 `FakeNode`。
 * 这个 cast 是唯一的形式谎言，并且有运行时兜底：真拿到不是替身的对象，
 * `toRenderTree` 立刻会炸，而不是静默放过。
 */
export function mountAll(
  nodes: readonly RenderNode[],
  doc: Document,
  options: MountOptions = {},
): FakeNode[] {
  return nodes.map((node) => createNode(node, doc, options) as unknown as FakeNode);
}
