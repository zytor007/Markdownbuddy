/**
 * 跨包对账：**阅读态画成链接** ⟺ **编辑态装饰成链接**。
 *
 * ## 为什么这条判据必须存在（而不是"各测各的"）
 *
 * `[abc]` 算不算链接，两侧由**两套完全不同的实现**回答：
 *
 * | 侧 | 谁回答 | 依据 |
 * |---|---|---|
 * | 阅读 | markdown-it | `env.references` 里查不查得到归一化后的标签 |
 * | 编辑 | `md-editor` 的 `references.ts` | 同一棵树里的 `LinkReference` + 自己那份归一化 |
 *
 * 两套各自都有单元用例，而且都会绿 —— **只要它们各错各的**。
 * 分叉的症状极其安静：阅读态是一个链接、编辑态是源码（或反过来，那更糟：
 * 方括号被 `hide-mark` 吞掉，**用户写的字符消失**）。所以这里拿真语料跑两边，
 * 逐条比"这一处到底算不算链接"。
 *
 * ## 为什么两侧都用**真**实现，一个桩都不打
 *
 * 阅读侧走 `renderDocument` + `serializeHtml`（生产那条路），编辑侧走
 * `treeOf` → `planDecorations`（`test-doc.ts` 的工厂，走的是生产的
 * `initialStateFor`，扩展表与真机同一份）。任何一侧换桩，这条判据就退化成
 * "拿我的期望值比我的期望值"。
 *
 * ## ⚠️ "画成链接"的判据是 `<a href>`，**不含脚注上标**
 *
 * `[^1]` 有定义时阅读态画的是 `<sup><a data-footnote-ref …>` —— 它是个 `<a>`，
 * 但它**不是链接**（编辑态也不该给它上链接色，见 `docs/07` §5 第 4 条）。
 * 所以正则里排掉 `data-footnote-ref`，否则这条对账会把一个**已声明的缺口**
 * 当成回归来报。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { planDecorations } from '@markdownbuddy/md-editor';
import { renderDocument, serializeHtml } from '@markdownbuddy/md-render';

import { findNodes, fullViewport, treeOf } from './test-doc.ts';

/** 一条语料：源码 + 它里面**应该有**几个"算链接"的 `Link`。 */
interface Case {
  readonly name: string;
  readonly source: string;
  /** 期望"算链接"的 `Link` 个数。写死在这里是为了让语料本身可读。 */
  readonly links: number;
}

const CASES: readonly Case[] = [
  { name: '行内链接', source: '见 [abc](https://e.x) 这一段\n', links: 1 },
  { name: '自动链接', source: '见 <https://e.x> 这一段\n', links: 1 },
  { name: '字面方括号（无定义）', source: '见 [abc] 这一段\n', links: 0 },
  { name: '快捷引用（有定义）', source: '见 [abc] 这一段\n\n[abc]: https://e.x\n', links: 1 },
  { name: '引用式（有定义）', source: '见 [abc][ref] 这一段\n\n[ref]: https://e.x\n', links: 1 },
  { name: '引用式（无定义）', source: '见 [abc][ref] 这一段\n', links: 0 },
  { name: '折叠式（有定义）', source: '见 [abc][] 这一段\n\n[abc]: https://e.x\n', links: 1 },
  { name: '标签大小写不同', source: '见 [ABC] 这一段\n\n[abc]: https://e.x\n', links: 1 },
  { name: '标签空白不同', source: '见 [a  b] 这一段\n\n[a b]: https://e.x\n', links: 1 },
  { name: '标签跨行', source: '见 [a\nb] 这一段\n\n[a b]: https://e.x\n', links: 1 },
  { name: '带格式的标签', source: '见 [**粗**][ref] 这一段\n\n[ref]: https://e.x\n', links: 1 },
  { name: '定义在引用块里', source: '见 [abc] 这一段\n\n> [abc]: https://e.x\n', links: 1 },
  { name: '定义在列表项里', source: '见 [abc] 这一段\n\n- [abc]: https://e.x\n', links: 1 },
  { name: '定义在围栏里（不算）', source: '见 [abc] 这一段\n\n```\n[abc]: https://e.x\n```\n', links: 0 },
  { name: '定义行本身', source: '[abc]: https://e.x\n', links: 0 },
  { name: '脚注引用（有定义）', source: '正文[^1]\n\n[^1]: 脚注定义\n', links: 0 },
  { name: '提示框标记', source: '> [!NOTE]\n> 正文\n', links: 0 },
  { name: '同篇一条查得到一条查不到', source: '见 [a] 与 [b]\n\n[a]: https://e.x\n', links: 1 },
];

/** 阅读态"这一篇画出了几个链接"。脚注上标与返回链接都不算（见文件头）。 */
function renderedLinks(source: string): number {
  const html = serializeHtml(renderDocument(source).nodes);
  // `data-footnote-` 前缀一次排掉两处：引用处的 `<a data-footnote-ref>` 与
  // 脚注项末尾的 `<a data-footnote-backref>`。**两个都要排** —— 只排前者的话，
  // 返回链接会被当成"一个链接"，于是脚注语料恒报 1 个（实测踩过）。
  return (html.match(/<a (?![^>]*data-footnote-)/g) ?? []).length;
}

/** 编辑态"这一篇装饰了几个 `link`"。 */
function decoratedLinks(source: string): number {
  const root = treeOf(source);
  // ⚠️ `Link` 与 `Autolink` 是两个节点名（尖括号那种是后者），两个都要收 ——
  // 只收 `Link` 的话"自动链接"那条语料的前置自检会当场红。
  const links = [...findNodes(root, 'Link'), ...findNodes(root, 'Autolink')];
  const plan = planDecorations({
    source,
    root,
    visibleRanges: fullViewport(source),
    selection: null,
  });
  return links.filter((node) =>
    plan.decorations.some((spec) => spec.kind === 'link' && spec.from === node.from && spec.to === node.to),
  ).length;
}

describe('引用式链接：阅读态与编辑态必须给同一个答案', () => {
  for (const item of CASES) {
    it(`${item.name}：${item.links} 个链接`, () => {
      // 前置自检：语料本身得解析得出 `Link` / `Autolink`，否则"装饰了几个"永远等于 0，
      // 这条对账就退化成"两边都说不算"——绿得毫无意义。
      const total =
        findNodes(treeOf(item.source), 'Link').length +
        findNodes(treeOf(item.source), 'Autolink').length;
      assert.ok(
        total >= item.links,
        `前置不成立：树里只有 ${total} 个 Link，却期望 ${item.links} 个算链接`,
      );

      assert.equal(
        decoratedLinks(item.source),
        renderedLinks(item.source),
        `两侧分叉：编辑态 ${decoratedLinks(item.source)} 个、阅读态 ${renderedLinks(item.source)} 个（${JSON.stringify(item.source)}）`,
      );
      assert.equal(decoratedLinks(item.source), item.links, `与语料声明的条数不符（${item.name}）`);
    });
  }
});
