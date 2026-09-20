/**
 * 图片块判据与 `md-render` 的**对账**。
 *
 * ## 这份拷贝为什么可以存在，以及它凭什么不会烂掉
 *
 * `md-export` 要"零运行时依赖"（见 `attrs.ts` 文件头），所以不能 import
 * `md-render` 的 `imageFigure()`。判据于是有了两份实现 —— 而"两份实现迟早分叉"
 * 是这个仓库里反复出现的教训。所以这里**逐字段对账**：同一棵树分别喂给两边，
 * `img` / `link` / `caption` 三个字段必须**逐字相等**，连 `null` 也要一边一样。
 *
 * 对账的语料分两类，缺一不可：
 *
 * * **手造的树** —— 精确覆盖边界（两个图、图后面有非空白文本、图在 `a` 里再套一层…）；
 * * **真实渲染出来的树** —— 那是**生产**上真正会喂进来的形状。只用手造的树对账，
 *   两边可以一起错在同一个地方而全绿（比如都以为 `title` 在 `img` 上、
 *   而渲染器其实把它放在了别处）。
 *
 * ## 为什么这条判据值得单开一个文件
 *
 * 它守的不是"能不能跑"，而是**内容会不会丢**：判据分叉的后果是
 * `![alt](a.png "图 1")` 里的 `title` 整条消失 —— 不报错、产物照出、少一行图注。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { element, imageFigure, renderDocument, text } from '@markdownbuddy/md-render';
import type { RenderNode } from '@markdownbuddy/md-render';

import { captionOf, exportFigure } from './figure.ts';

/** 两边的结果逐字段比对。`null` 也要一样。 */
function sameOn(node: RenderNode | undefined, label: string): void {
  const mine = exportFigure(node);
  const theirs = node === undefined ? null : imageFigure(node);

  if (theirs === null) {
    assert.equal(mine, null, `${label}：真源说不算图片块，这里却认成了图片块`);
    return;
  }

  assert.notEqual(mine, null, `${label}：真源认成图片块，这里没认出来`);
  assert.deepEqual(mine?.img, theirs.img, `${label}：img 不一致`);
  assert.deepEqual(mine?.link, theirs.link, `${label}：link 不一致`);
  assert.equal(mine?.caption, theirs.caption, `${label}：caption 不一致`);
}

const img = (
  attrs: Record<string, string>,
): RenderNode => element('img', { src: 'a.png', loading: 'lazy', decoding: 'async', ...attrs }, []);

// ────────────────────────────────────────────────────────────────────────────
// 手造的树：边界
// ────────────────────────────────────────────────────────────────────────────

test('手造的树：判据逐条对账', () => {
  const cases: ReadonlyArray<readonly [string, RenderNode | undefined]> = [
    ['段落里一张裸图', element('p', {}, [img({})])],
    ['图在 a 里', element('p', {}, [element('a', { href: 'https://e.com' }, [img({})])])],
    ['带图注', element('p', {}, [img({ title: '图 1' })])],
    ['空的 title', element('p', {}, [img({ title: '' })])],
    ['只有空白的 title', element('p', {}, [img({ title: '   ' })])],
    ['title 前后有空白', element('p', {}, [img({ title: ' 图 1 ' })])],
    ['图后面有非空白文本', element('p', {}, [img({ title: '图 1' }), text('说明')])],
    ['图前面有非空白文本', element('p', {}, [text('看这张'), img({})])],
    ['图两侧都是空白文本', element('p', {}, [text('  '), img({}), text('\n')])],
    ['两张图', element('p', {}, [img({}), img({})])],
    ['一张图一个别的元素', element('p', {}, [img({}), element('em', {}, [])])],
    ['a 里套了两层', element('p', {}, [element('a', {}, [element('span', {}, [img({})])])])],
    ['图不在段落里', element('div', {}, [img({})])],
    ['空段落', element('p', {}, [])],
    ['只有空白文本的段落', element('p', {}, [text('   ')])],
    ['图直接作根', img({})],
    ['undefined', undefined],
  ];
  for (const [label, node] of cases) {
    sameOn(node, label);
  }
});

test('`captionOf`：只在有非空白 `title` 时给图注', () => {
  assert.equal(captionOf(element('img', {}, [])), null);
  assert.equal(captionOf(element('img', { title: '' }, [])), null);
  assert.equal(captionOf(element('img', { title: '   ' }, [])), null);
  assert.equal(captionOf(element('img', { title: '图 1' }, [])), '图 1');
  // 前后空白是**排版噪声**，不是图注的一部分
  assert.equal(captionOf(element('img', { title: '  图 1  ' }, [])), '图 1');
  // 图注**不拿 `alt` 兜底**（`alt` 是给屏幕阅读器与加载失败的替代文本），
  // 这条与真源一致：`alt` 完全不参与判定。
  assert.equal(captionOf(element('img', { alt: '说明' }, [])), null);
});

// ────────────────────────────────────────────────────────────────────────────
// 真实渲染出来的树：生产上真会喂进来的形状
// ────────────────────────────────────────────────────────────────────────────

test('真实渲染的树：判据逐条对账（这是生产上真会发生的形状）', () => {
  const documents = [
    '![alt](a.png)\n',
    '![alt](a.png "图 1")\n',
    '![alt](a.png "")\n',
    '看这张图 ![a](x.png)\n',
    '[![alt](a.png "图 1")](https://example.com)\n',
    '![](a.png)\n',
    '![a](a.png)\n\n![b](b.png "第二张")\n',
    '段落\n\n![alt](a.png "图 1")\n\n另一段\n',
    '- ![alt](a.png "列表里的图")\n',
    '> ![alt](a.png "引用里的图")\n',
  ];

  let checked = 0;
  for (const markdown of documents) {
    for (const node of renderDocument(markdown).nodes) {
      sameOn(node, markdown.trim());
      checked += 1;
    }
  }
  assert.notEqual(checked, 0);
});

test('真实渲染的树：图注走的是 `title`，不是 `alt`', () => {
  // 这条单独写，因为它是**语义**判据而不是形状判据：`alt` 看着更像"图注"，
  // 用它兜底会让装饰性图片（徽章之类）凭空多出一行字。
  const [paragraph] = renderDocument('![替代文本](a.png "真正的图注")\n').nodes;
  const figure = exportFigure(paragraph);
  assert.equal(figure?.caption, '真正的图注');

  const [noTitle] = renderDocument('![替代文本](a.png)\n').nodes;
  assert.equal(exportFigure(noTitle)?.caption, null);
  // 反向：`alt` 确实在树上（判据只是**不读它**，不是树上没有它）
  assert.equal(exportFigure(noTitle)?.img.attrs.alt, '替代文本');
});
