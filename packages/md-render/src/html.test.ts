/**
 * HTML 序列化器的契约测试。
 *
 * spec 一致性测试（`spec.test.ts`）已经间接覆盖了它 —— 但那边的失败信息是
 * "某个 spec 用例不符"，排查还得先看是序列化器的问题还是渲染器的问题。
 * 这里直接对着**渲染树**断言，把序列化器自己的规则钉住：
 * 转义、属性顺序、空元素写法、换行该出现在哪。
 *
 * 这一层的规则看着琐碎（多一个换行、少一个斜杠），但它们正是 spec 精确比对
 * 的基础 —— 也是 `html.ts` 刻意对齐 cmark 的那几处。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderHtml, serializeHtml } from './html.ts';
import { element, text } from './node.ts';

test('正文转义：& < > " 四个都转，且 & 先转', () => {
  // `&` 必须最先替换，否则会把刚生成的 `&lt;` 再转一遍成 `&amp;lt;`。
  assert.equal(serializeHtml([text('a & b < c > d "e" f')]), 'a &amp; b &lt; c &gt; d &quot;e&quot; f');
  assert.equal(serializeHtml([text('&amp;')]), '&amp;amp;');
});

test('正文转义：单引号不转', () => {
  // CommonMark 0.31 不转 `'`，全 spec 里 `&#39;` 出现 0 次。
  assert.equal(serializeHtml([text("it's")]), "it's");
});

test('属性值转义，且顺序按插入顺序保序', () => {
  // 属性顺序会进字节，spec 做的是精确比较，所以保序是契约的一部分。
  assert.equal(
    serializeHtml([element('a', { href: '/x?a=1&b=2', title: '"引号"' }, [text('t')])]),
    '<a href="/x?a=1&amp;b=2" title="&quot;引号&quot;">t</a>',
  );
});

test('空元素写成 <br /> 的形式，且 br 自带一个换行', () => {
  // `<br />\n` 是 cmark 的输出约定（它的 LINEBREAK 分支把换行一起写出去）。
  assert.equal(serializeHtml([element('br')]), '<br />\n');
  assert.equal(
    serializeHtml([element('p', {}, [text('a'), element('br'), text('b')])]),
    '<p>a<br />\nb</p>\n',
  );
});

test('img 是空元素但没有尾随换行', () => {
  // 跟 br 不同：cmark 的 IMAGE 分支不写换行。
  assert.equal(
    serializeHtml([element('img', { src: '/i.png', alt: 'a' })]),
    '<img src="/i.png" alt="a" />',
  );
});

test('块级元素之间换行，行内元素之间不换行', () => {
  assert.equal(
    serializeHtml([element('p', {}, [text('a')]), element('p', {}, [text('b')])]),
    '<p>a</p>\n<p>b</p>\n',
  );
  assert.equal(
    serializeHtml([element('p', {}, [element('strong', {}, [text('a')]), text('b')])]),
    '<p><strong>a</strong>b</p>\n',
  );
});

test('空引用块仍有一个换行，紧凑列表项则不能有', () => {
  // 这两条方向相反，靠"统一加一个换行"是修不出来的：
  //   <blockquote>\n</blockquote>   ← 开标签后写死换行
  //   <li>foo</li>                  ← 紧接内容
  assert.equal(serializeHtml([element('blockquote')]), '<blockquote>\n</blockquote>\n');
  assert.equal(
    serializeHtml([element('ul', {}, [element('li', {}, [text('foo')])])]),
    '<ul>\n<li>foo</li>\n</ul>\n',
  );
});

test('松散列表项在块级子节点前换行', () => {
  assert.equal(
    serializeHtml([element('ul', {}, [element('li', {}, [element('p', {}, [text('foo')])])])]),
    '<ul>\n<li>\n<p>foo</p>\n</li>\n</ul>\n',
  );
});

test('序列化是纯函数：同一个树两次得到完全相同的字符串', () => {
  // 锚点编号、属性顺序都必须确定，否则"大纲链接点得准"就无从保证。
  const tree = [element('h2', { id: 'x' }, [text('标题')]), element('hr')];
  assert.equal(serializeHtml(tree), serializeHtml(tree));
});

test('renderHtml 是 Markdown 到 HTML 的直通', () => {
  assert.equal(renderHtml('# 标题\n'), '<h1 data-level="1" id="标题">标题</h1>\n');
  assert.equal(renderHtml('# 标题\n', { headingIds: false }), '<h1 data-level="1">标题</h1>\n');
});
