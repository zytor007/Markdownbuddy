/**
 * `adapt.ts` 的用例。**这条转换在生产的每一帧上跑**，所以两件事都要验：
 *
 * 1. **形状对不对**（`firstChild` / `nextSibling` 兄弟链折成数组、顺序不变）；
 * 2. **走的是哪条路**——特别是"**不读** `children`"。Lezer 的 `SyntaxNode.children`
 *    是带具名/匿名标记的数组，口径与兄弟链不同；写错了不报错，只是偶尔多一层
 *    或少一层节点，然后某种构造静默不装饰。
 *
 * ⚠️ 手搭的树是**故意的**：这里验的是"转换的规则"，而"节点名对不对"由
 * `kinds.test.ts` 拿真语法树守着。两件事分开，红了才知道该改哪边。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fromLezerTree, type TreeLikeNode } from './adapt.ts';
import { type SyntaxNode } from './syntax.ts';
import { parseMarkdown } from './test-syntax.ts';

/** 可变的树节点：手搭时要把兄弟链一条条接起来。 */
interface MutableNode {
  name: string;
  from: number;
  to: number;
  firstChild: MutableNode | null;
  nextSibling: MutableNode | null;
}

/** 把"子节点数组"折成 Lezer 的"首子 + 兄弟链"表示。 */
function build(
  name: string,
  from: number,
  to: number,
  children: readonly MutableNode[] = [],
): MutableNode {
  const result: MutableNode = { name, from, to, firstChild: null, nextSibling: null };
  let previous: MutableNode | null = null;
  for (const child of children) {
    if (previous === null) {
      result.firstChild = child;
    } else {
      previous.nextSibling = child;
    }
    previous = child;
  }
  return result;
}

/** 收集整棵树里出现过的节点名（顺序无关，只用于"在不在"）。 */
function collectNames(root: SyntaxNode): string[] {
  const names: string[] = [];
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) {
      continue;
    }
    names.push(node.name);
    stack.push(...node.children);
  }
  return names;
}

describe('fromLezerTree：结构等价转换', () => {
  it('没有子节点 → `children` 是空数组（不是 null / undefined）', () => {
    assert.deepEqual(fromLezerTree(build('Document', 0, 5)), {
      name: 'Document',
      from: 0,
      to: 5,
      children: [],
    });
  });

  it('兄弟链折成数组，**顺序不变**', () => {
    const tree = build('Doc', 0, 9, [
      build('A', 0, 3),
      build('B', 4, 6),
      build('C', 7, 9),
    ]);
    assert.deepEqual(
      fromLezerTree(tree).children.map((child) => child.name),
      ['A', 'B', 'C'],
    );
  });

  it('嵌套：递归走层级、`while` 走兄弟', () => {
    const tree = build('Doc', 0, 10, [
      build('Outer', 0, 10, [build('Inner1', 0, 5), build('Inner2', 5, 10)]),
    ]);
    assert.deepEqual(fromLezerTree(tree), {
      name: 'Doc',
      from: 0,
      to: 10,
      children: [
        {
          name: 'Outer',
          from: 0,
          to: 10,
          children: [
            { name: 'Inner1', from: 0, to: 5, children: [] },
            { name: 'Inner2', from: 5, to: 10, children: [] },
          ],
        },
      ],
    });
  });

  it('**不读** `children` 字段（只认 firstChild / nextSibling）', () => {
    // Lezer 的 `children` 是带具名/匿名标记的数组，口径不同。混用不报错，
    // 只是节点数不对，然后某种构造静默不装饰。
    const decoy = {
      name: 'Doc',
      from: 0,
      to: 4,
      firstChild: null,
      nextSibling: null,
      children: [{ name: 'Ghost', from: 0, to: 4, children: [] }],
    };
    const converted = fromLezerTree(decoy as unknown as TreeLikeNode);
    assert.deepEqual(converted.children, [], '转换读了 `children`');
  });

  it('长兄弟链不爆栈（两万个子节点）', () => {
    // 若有人把它写成"沿 nextSibling 递归"，两万条兄弟链会当场爆栈。
    const children: MutableNode[] = [];
    for (let index = 0; index < 20000; index += 1) {
      children.push(build('Leaf', index, index + 1));
    }
    const converted = fromLezerTree(build('Doc', 0, 20000, children));
    assert.equal(converted.children.length, 20000);
    assert.equal(converted.children[19999]?.from, 19999);
  });

  it('刻意**没有** `parent`：`JSON.stringify` 不会因环而爆', () => {
    const { root } = parseMarkdown('# h\n\npara *em*\n');
    assert.doesNotThrow(() => JSON.stringify(root));
    assert.deepEqual(Object.keys(root).sort(), ['children', 'from', 'name', 'to']);
    const first = root.children[0];
    assert.ok(first !== undefined, '夹具里 Document 要有子节点');
    assert.deepEqual(Object.keys(first).sort(), ['children', 'from', 'name', 'to']);
  });

  it('真语法树：Document 覆盖整篇，标题与强调都在（生产路径要调的就是它）', () => {
    const source = '# h\n\npara *em*\n';
    const { root } = parseMarkdown(source);
    assert.equal(root.name, 'Document');
    assert.equal(root.from, 0);
    assert.equal(root.to, source.length);

    const names = collectNames(root);
    assert.ok(names.includes('ATXHeading1'), names.join(','));
    assert.ok(names.includes('HeaderMark'), names.join(','));
    assert.ok(names.includes('Emphasis'), names.join(','));
    assert.ok(names.includes('EmphasisMark'), names.join(','));
  });

  it('真语法树的区间与源码一致（切出来的就是那一段文本）', () => {
    const source = '# h\n\npara *em*\n';
    const { root } = parseMarkdown(source);
    const heading = root.children.find((child) => child.name === 'ATXHeading1');
    assert.ok(heading !== undefined, 'Document 之下要有 ATXHeading1');
    assert.equal(source.slice(heading.from, heading.to), '# h');
  });
});
