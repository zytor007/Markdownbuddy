import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { rangeContains, rangesIntersect, walkSyntax, type SyntaxNode } from './syntax.ts';

/** 手搭一棵树。测试用 —— 中性形状只有四个字段，手写比解析更直白。 */
function node(
  name: string,
  from: number,
  to: number,
  children: SyntaxNode[] = [],
): SyntaxNode {
  return { name, from, to, children };
}

describe('walkSyntax：前序 + 可剪枝', () => {
  const tree = node('Document', 0, 100, [
    node('Paragraph', 0, 20, [node('Emphasis', 0, 5)]),
    node('FencedCode', 30, 60, [node('CodeText', 40, 55)]),
    node('Table', 70, 99),
  ]);

  it('前序：父在子之前', () => {
    const seen: string[] = [];
    walkSyntax(tree, (n) => {
      seen.push(n.name);
    });
    assert.deepEqual(seen, [
      'Document',
      'Paragraph',
      'Emphasis',
      'FencedCode',
      'CodeText',
      'Table',
    ]);
  });

  it('访问函数返回 false ⇒ **整棵子树**不再往下走（视口剪枝靠它）', () => {
    const seen: string[] = [];
    walkSyntax(tree, (n) => {
      seen.push(n.name);
      if (n.name === 'FencedCode') {
        return false;
      }
      return undefined;
    });
    assert.deepEqual(seen, ['Document', 'Paragraph', 'Emphasis', 'FencedCode', 'Table']);
    assert.ok(!seen.includes('CodeText'), 'CodeText 是 FencedCode 的子节点，应当被剪掉');
  });

  it('返回 false 只剪**自己这一支**，兄弟照走', () => {
    const seen: string[] = [];
    walkSyntax(tree, (n) => {
      seen.push(n.name);
      return n.name === 'Paragraph' ? false : undefined;
    });
    assert.ok(!seen.includes('Emphasis'), 'Paragraph 的子节点该被剪掉');
    assert.ok(seen.includes('Table'), 'Table 是 Paragraph 的兄弟，不该被剪掉');
  });

  it('叶子节点：children 为空数组也能走', () => {
    const seen: string[] = [];
    walkSyntax(node('Leaf', 0, 1), (n) => {
      seen.push(n.name);
    });
    assert.deepEqual(seen, ['Leaf']);
  });
});

describe('rangesIntersect：**半开**区间', () => {
  it('重叠 → true', () => {
    assert.equal(rangesIntersect({ from: 0, to: 10 }, { from: 5, to: 15 }), true);
  });

  it('一个包含另一个 → true', () => {
    assert.equal(rangesIntersect({ from: 0, to: 100 }, { from: 10, to: 20 }), true);
  });

  it('紧挨着（前者的 to 等于后者的 from）→ **false**', () => {
    // 这是与 virtual/ 的"闭区间"口径**刻意相反**的一处。
    // 写反的症状：相邻的两条装饰被误判成相交 → 合并规则把它们粘成一条。
    assert.equal(rangesIntersect({ from: 0, to: 10 }, { from: 10, to: 20 }), false);
    assert.equal(rangesIntersect({ from: 10, to: 20 }, { from: 0, to: 10 }), false);
  });

  it('完全分开 → false', () => {
    assert.equal(rangesIntersect({ from: 0, to: 5 }, { from: 20, to: 30 }), false);
  });

  it('零宽区间（光标）落在区间内部 → true；落在边界上 → false', () => {
    assert.equal(rangesIntersect({ from: 5, to: 5 }, { from: 0, to: 10 }), true);
    assert.equal(rangesIntersect({ from: 10, to: 10 }, { from: 0, to: 10 }), false);
    assert.equal(rangesIntersect({ from: 0, to: 0 }, { from: 0, to: 10 }), false);
  });
});

describe('rangeContains：完全包含（边界相等算包含）', () => {
  it('包含 → true', () => {
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 2, to: 8 }), true);
  });

  it('边界相等算包含（这是"这一行的正文被盖住了吗"要的口径）', () => {
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 0, to: 10 }), true);
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 0, to: 8 }), true);
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 2, to: 10 }), true);
  });

  it('超出一点就不算', () => {
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 0, to: 11 }), false);
    assert.equal(rangeContains({ from: 1, to: 10 }, { from: 0, to: 10 }), false);
  });

  it('零宽区间被任何覆盖它的区间包含', () => {
    assert.equal(rangeContains({ from: 0, to: 10 }, { from: 5, to: 5 }), true);
    assert.equal(rangeContains({ from: 5, to: 5 }, { from: 0, to: 10 }), false);
  });
});
