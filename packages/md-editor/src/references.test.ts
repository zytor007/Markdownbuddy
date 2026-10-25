/**
 * `references.ts` 的单元判据：归一化、定义表、标签取法。
 *
 * ## 为什么归一化要单独钉
 *
 * 它与 markdown-it 的 `normalizeReference` **必须是同一个函数语义** ——
 * 差一点点（只 `toLowerCase()`、只折叠 ASCII 空格）的症状是"阅读态是链接、
 * 编辑态是源码"，两侧各自的用例还全绿。所以这里把上游那三步**逐条**钉住：
 * `trim` → 空白折叠 → `toLowerCase().toUpperCase()`。
 *
 * 更强的判据在 `apps/desktop/src/editor/reference-agreement.test.ts`：
 * 拿真 markdown-it 渲染一遍、再拿真计划器算一遍，逐条对账。
 *
 * ## 为什么定义表要测"缓存是同一个对象"
 *
 * 缓存失效写错的症状**不是报错**，而是"改了定义、编辑态还按旧表画"。
 * 这里钉的是另一半：同一个 `root` 必须交回**同一个** `Set`（否则全树被反复走），
 * 换一棵树必须交回**另一个**（否则改动不生效）。两条都容易写反。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  definitionLabels,
  isDefinedReference,
  normalizeReferenceLabel,
  referenceLabelOf,
} from './references.ts';
import { findNode, parseMarkdown } from './test-syntax.ts';
import { type SyntaxNode } from './syntax.ts';

function requireNode(root: SyntaxNode, name: string): SyntaxNode {
  const node = findNode(root, name);
  assert.ok(node !== null, `夹具里没有 ${name} 节点 —— 这条用例就退化了`);
  return node;
}

describe('normalizeReferenceLabel：与 markdown-it 的 normalizeReference 同语义', () => {
  it('两端空白去掉', () => {
    assert.equal(normalizeReferenceLabel('  ref  '), normalizeReferenceLabel('ref'));
  });

  it('中间的空白**折叠成一个空格**（不是删掉）', () => {
    assert.equal(normalizeReferenceLabel('a  b'), normalizeReferenceLabel('a b'));
    assert.equal(normalizeReferenceLabel('a\tb'), normalizeReferenceLabel('a b'));
    assert.equal(normalizeReferenceLabel('a\nb'), normalizeReferenceLabel('a b'));
    // 全角空格也走 `\s` —— 上游用的就是这个正则。
    assert.equal(normalizeReferenceLabel('a\u3000b'), normalizeReferenceLabel('a b'));
  });

  it('大小写不敏感，且结果**不是**小写（上游那对 toLowerCase/toUpperCase）', () => {
    assert.equal(normalizeReferenceLabel('ABC'), normalizeReferenceLabel('abc'));
    assert.notEqual(normalizeReferenceLabel('abc'), 'abc');
  });

  it('⚠️ `toLowerCase().toUpperCase()` 与只写 `toLowerCase()` **不等价**', () => {
    // 土耳其语 `İ`：小写是 `i̇`（i + 组合点），再大写回到 `İ`；只小写就停在 `i̇`。
    // 这一条钉的是"照抄上游"，不是"看起来一样"。
    assert.notEqual(normalizeReferenceLabel('\u0130'), '\u0130'.toLowerCase());
  });
});

describe('definitionLabels：只收"真链接定义"', () => {
  it('收普通定义、`<>` 包起来的目标、带标题的定义', () => {
    const source = 'a\n\n[r1]: https://e.x\n[r2]: <https://e.x>\n[r3]: https://e.x "T"\n';
    const { root } = parseMarkdown(source);
    const labels = definitionLabels(root, source);
    for (const label of ['r1', 'r2', 'r3']) {
      assert.ok(labels.has(normalizeReferenceLabel(label)), `没收 ${label}：${[...labels].join(',')}`);
    }
  });

  it('标签归一化后再存（大小写 / 空白）', () => {
    const source = 'a\n\n[A  B]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const labels = definitionLabels(root, source);
    assert.ok(labels.has(normalizeReferenceLabel('a b')), [...labels].join(','));
  });

  it('⚠️ 脚注定义**不收**（`[^1]: x` 也是 `LinkReference`）', () => {
    const source = 'a\n\n[^1]: 脚注\n';
    const { root } = parseMarkdown(source);
    assert.ok(requireNode(root, 'LinkReference') !== null, '前置：脚注定义在树里');
    assert.equal(definitionLabels(root, source).size, 0, [...definitionLabels(root, source)].join(','));
  });

  it('带空格的 `[^a b]` 脚注规则拒收 ⇒ **要收**（与 markdown-it 一致）', () => {
    const source = 'a\n\n[^a b]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const labels = definitionLabels(root, source);
    assert.ok(labels.has(normalizeReferenceLabel('^a b')), [...labels].join(','));
  });

  it('围栏里的 `[r]: url` **不是**定义（那是代码文本）', () => {
    const source = 'a\n\n```\n[r]: https://e.x\n```\n';
    const { root } = parseMarkdown(source);
    assert.equal(definitionLabels(root, source).size, 0);
  });

  it('定义在引用块 / 列表项里也收（markdown-it 同样认）', () => {
    const source = 'a\n\n> [r1]: https://e.x\n\n- [r2]: https://e.y\n';
    const { root } = parseMarkdown(source);
    const labels = definitionLabels(root, source);
    // ⚠️ 表里存的是**归一化后**的值（`r1` → `R1`，见 `normalizeReferenceLabel`），
    // 不是源码原文 —— 查表两边都必须过同一个函数。
    assert.ok(
      labels.has(normalizeReferenceLabel('r1')) && labels.has(normalizeReferenceLabel('r2')),
      [...labels].join(','),
    );
  });

  it('缓存：同一个 `root` 交回**同一个** `Set`，换一棵树交回**另一个**', () => {
    const source = 'a\n\n[r]: https://e.x\n';
    const first = parseMarkdown(source);
    const again = definitionLabels(first.root, first.source);
    assert.equal(again, definitionLabels(first.root, first.source), '同一个 root 没复用缓存');

    const second = parseMarkdown(source);
    assert.notEqual(
      definitionLabels(second.root, second.source),
      again,
      '换了树却交回了旧表 —— 改了定义不会生效',
    );
  });
});

describe('referenceLabelOf：三种形态各取哪一段', () => {
  it('显式标签取 `LinkLabel` 的**内容**（区间带着方括号）', () => {
    const source = '见 [abc][ref] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    const label = requireNode(link, 'LinkLabel');
    assert.equal(source.slice(label.from, label.to), '[ref]', '前置：LinkLabel 的区间带着方括号');
    assert.equal(referenceLabelOf(link, source), normalizeReferenceLabel('ref'));
  });

  it('快捷式没有 `LinkLabel`，取两个 `LinkMark` 之间的原文', () => {
    const source = '见 [abc] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(findNode(link, 'LinkLabel'), null, '前置：快捷式不该有 LinkLabel');
    assert.equal(referenceLabelOf(link, source), normalizeReferenceLabel('abc'));
  });

  it('折叠式 `[]` 的内容是空的 ⇒ 退回正文', () => {
    const source = '见 [abc][] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    const label = requireNode(link, 'LinkLabel');
    assert.equal(source.slice(label.from, label.to), '[]', '前置：折叠式的 LinkLabel 是 `[]`');
    assert.equal(referenceLabelOf(link, source), normalizeReferenceLabel('abc'));
  });

  it('带格式的标签：查表用的是 `[ref]`，不是标签正文', () => {
    const source = '见 [**粗**][ref] 这一段\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    assert.equal(referenceLabelOf(link, source), normalizeReferenceLabel('ref'));
  });

  it('`isDefinedReference` 只查表，不看 `URL`（那是 `hasLinkDestination` 的事）', () => {
    const source = '见 [abc] 这一段\n\n[abc]: https://e.x\n';
    const { root } = parseMarkdown(source);
    const link = requireNode(root, 'Link');
    const labels = definitionLabels(root, source);
    assert.equal(isDefinedReference(link, source, labels), true);
    assert.equal(isDefinedReference(link, source, new Set()), false);
  });
});
