/**
 * 图块接线的测试 —— 守的是"**接了，而且真的生效**"。
 *
 * 这一层最容易出的静默故障是"注册表里加了 `graph: GRAPH`，但 `match` 判据分叉，
 * 于是 ```mermaid 照旧被当代码块高亮"。那种状态下**每一道门禁都是绿的**：
 * 代码块本来就能渲染 mermaid 源码，看起来完全正常，只是永远不出图。
 *
 * 所以这里断言的是**解析结果**（谁被选出来），不是"我们传了个对象进去"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { element, text, type RenderNode } from '@markdownbuddy/md-render';

import { BLOCKS } from './blocks.ts';
import { parseSvg } from './graph.ts';

/** 造一个 ```mermaid 围栏产出的块（形状与 `render.ts` 一致）。 */
function mermaidNode(language = 'mermaid'): RenderNode {
  return element('pre', { 'data-block': 'code' }, [
    element('code', { 'data-language': language, class: `language-${language}` }, [
      text('graph TD\n  A --> B\n'),
    ]),
  ]);
}

const blockOf = (node: RenderNode) => ({ id: 'b0', index: 0, node });

// ---------------------------------------------------------------------------
// 接线通了
// ---------------------------------------------------------------------------

test('BLOCKS 里图块插件在，且 ```mermaid 被它认领（不是被当代码块）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode())).name, 'graph');
});

test('```mmd 这个别名也认（归一化只有一份真源）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode('mmd'))).name, 'graph');
});

test('普通代码块仍然归代码块插件（图块插件不越界）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode('js'))).name, 'code');
});

test('图块是 isHeavy —— 这是"延迟挂载"声明（§4.2）', () => {
  assert.equal(BLOCKS.isHeavy(blockOf(mermaidNode())), true);
});

// ---------------------------------------------------------------------------
// parseSvg（第八条边界的真实现）
// ---------------------------------------------------------------------------

/**
 * 给 `DOMParser` 打桩。
 *
 * ⚠️ Node 里**没有**全局 `DOMParser`（它是浏览器 API），所以真机之外只能这样验
 * 判据本身。桩只实现 `parseSvg` 用到的那三个成员。
 */
function stubParser(parsed: unknown): () => void {
  const original = (globalThis as { DOMParser?: unknown }).DOMParser;
  (globalThis as { DOMParser?: unknown }).DOMParser = class {
    parseFromString(): unknown {
      return parsed;
    }
  };
  return () => {
    (globalThis as { DOMParser?: unknown }).DOMParser = original;
  };
}

/** 一个最小的"文档"桩：只实现 `importNode`。 */
const docStub = (imported: unknown) =>
  ({ importNode: () => imported }) as unknown as Document;

test('parseSvg：解析失败（文档里带 parsererror）返回 null', () => {
  // ⚠️ 这是**最重要**的一条：`parseFromString` 解析失败时**不抛异常**，
  // 交回的是一个含 `<parsererror>` 的文档。不判的话它会被当成"渲染结果"挂上去，
  // 用户看到一块空白，而 `data-graph-state` 写着 `rendered` —— 红线 11 同款陷阱。
  const restore = stubParser({
    getElementsByTagName: () => [{}],
    documentElement: { tagName: 'svg' },
  });
  try {
    assert.equal(parseSvg('<svg', docStub('不该被用到')), null);
  } finally {
    restore();
  }
});

test('parseSvg：根节点不是 svg 也返回 null', () => {
  const restore = stubParser({
    getElementsByTagName: () => [],
    documentElement: { tagName: 'html' },
  });
  try {
    assert.equal(parseSvg('<html></html>', docStub('不该被用到')), null);
  } finally {
    restore();
  }
});

test('parseSvg：正常时走 importNode（不是直接 append 别的文档的节点）', () => {
  const root = { tagName: 'svg' };
  const imported = { kind: 'imported' };
  let received: unknown = null;
  const restore = stubParser({ getElementsByTagName: () => [], documentElement: root });
  try {
    const doc = {
      importNode: (node: unknown, deep: unknown) => {
        received = { node, deep };
        return imported;
      },
    } as unknown as Document;

    assert.equal(parseSvg('<svg/>', doc), imported);
    // `importNode(node, true)` 的第二参必须是 `true`（深拷贝）——
    // 浅拷贝的话 SVG 子树是空的，图上什么都没有。
    assert.deepEqual(received, { node: root, deep: true });
  } finally {
    restore();
  }
});
