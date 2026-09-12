/**
 * 静态渲染器的行为测试。
 *
 * 跑法：`node --test src/*.test.ts` —— 不需要 jsdom，也不需要打包。
 * 这正是核心产出"纯数据"换来的好处：断言直接写在渲染树上，报错信息可读。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findAll, flattenText, type ElementNode, type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';
import { slugify } from './slug.ts';

/** 取出第一个指定标签的元素；没有就抛，让测试失败信息直指问题。 */
function select(nodes: readonly RenderNode[], tag: string): ElementNode {
  const [target] = findAll(nodes, (node) => node.tag === tag);
  if (!target) {
    throw new Error(`渲染树里找不到 <${tag}>`);
  }
  return target;
}

/** 指定标签的元素个数（**递归**：会数进嵌套层级里的同名元素）。 */
function count(nodes: readonly RenderNode[], tag: string): number {
  return findAll(nodes, (node) => node.tag === tag).length;
}

/**
 * 只数**直接子元素**里的指定标签。
 *
 * 断言"这个列表有几个条目"时必须用这个：`findAll` 是递归的，会把嵌套列表里的
 * `li` 一并数进来，于是"两项 + 一项嵌套"会被数成 3。
 */
function countDirect(nodes: readonly RenderNode[], tag: string): number {
  return nodes.filter((node) => node.kind === 'element' && node.tag === tag).length;
}

/** 渲染并只要正文。 */
function render(markdown: string, options?: Parameters<typeof renderDocument>[1]) {
  return renderDocument(markdown, options).nodes;
}

test('标题：等级、锚点、正文文本都对', () => {
  const { nodes, headings } = renderDocument('# 一级\n\n## 二级\n\n### 三级\n');

  assert.deepEqual(
    headings.map((heading) => [heading.level, heading.text]),
    [
      [1, '一级'],
      [2, '二级'],
      [3, '三级'],
    ],
  );

  // 锚点同时出现在标题元素上和大纲里，两者必须一致。
  for (const heading of headings) {
    const element = select(nodes, `h${heading.level}`);
    assert.equal(element.attrs.id, heading.id);
    assert.equal(element.attrs['data-level'], String(heading.level));
  }
});

test('标题：中文标题保留可读的锚点，不塌成 section', () => {
  const { headings } = renderDocument('# 快速开始\n\n# 配置说明\n');

  assert.deepEqual(
    headings.map((heading) => heading.id),
    ['快速开始', '配置说明'],
  );
});

test('标题：重名去重，且编号按文档顺序', () => {
  const { headings } = renderDocument('# 参数\n\n## 参数\n\n### 参数\n');

  assert.deepEqual(
    headings.map((heading) => heading.id),
    ['参数', '参数-1', '参数-2'],
  );
});

test('标题：锚点里不含行内标记', () => {
  const { headings } = renderDocument('## **加粗**与 `代码`\n');

  assert.equal(headings[0]?.text, '加粗与 代码');
  assert.equal(headings[0]?.id, '加粗与-代码');
});

test('标题：可以关掉 id 注入', () => {
  const nodes = render('# 标题\n', { headingIds: false });

  assert.equal(select(nodes, 'h1').attrs.id, undefined);
});

test('段落：普通段落得到 <p>', () => {
  const nodes = render('第一段。\n\n第二段。\n');

  assert.equal(count(nodes, 'p'), 2);
  assert.equal(flattenText(nodes), '第一段。第二段。');
});

test('列表：无序与有序，嵌套层级正确', () => {
  const nodes = render('- 甲\n- 乙\n  - 丙\n');

  const outer = select(nodes, 'ul');
  assert.equal(countDirect(outer.children, 'li'), 2);

  // 第二项里嵌了一层列表。
  const nested = select(outer.children, 'ul');
  assert.equal(flattenText(nested.children), '丙');
});

test('列表：有序列表从 3 开始时写出 start 属性', () => {
  const nodes = render('3. 丙\n4. 丁\n');

  assert.equal(select(nodes, 'ol').attrs.start, '3');
});

test('列表：从 1 开始时不写 start，用 HTML 默认值', () => {
  const nodes = render('1. 甲\n2. 乙\n');

  assert.equal(select(nodes, 'ol').attrs.start, undefined);
});

test('列表：紧凑列表不包 <p>，松散列表才包', () => {
  // 紧凑：行间距必须和松散的不一样，否则列表看起来会散掉。
  const tight = render('- 甲\n- 乙\n');
  assert.equal(count(tight, 'p'), 0, '紧凑列表不该出现 <p>');

  const loose = render('- 甲\n\n- 乙\n');
  assert.equal(count(loose, 'p'), 2, '松散列表应该有 <p>');
});

test('引用：blockquote 包住段落', () => {
  const nodes = render('> 被引用的话\n');

  const quote = select(nodes, 'blockquote');
  assert.equal(flattenText(quote.children), '被引用的话');
  assert.equal(count(quote.children, 'p'), 1);
});

test('分割线：hr 是空元素', () => {
  const nodes = render('上\n\n---\n\n下\n');

  const rule = select(nodes, 'hr');
  assert.deepEqual(rule.children, []);
});

test('链接：内部链接不加外链标记', () => {
  const nodes = render('[文档](./docs/a.md)\n');

  const link = select(nodes, 'a');
  assert.equal(link.attrs.href, './docs/a.md');
  assert.equal(link.attrs['data-external'], undefined);
});

test('链接：外部链接被标出来，交给外壳去用系统浏览器打开', () => {
  const nodes = render('[官网](https://example.com)\n');

  const link = select(nodes, 'a');
  assert.equal(link.attrs.href, 'https://example.com');
  assert.equal(link.attrs['data-external'], 'true');
  assert.equal(link.attrs.rel, 'noopener noreferrer');
});

test('链接：锚点链接不当外链处理', () => {
  const nodes = render('[跳到标题](#标题)\n');

  assert.equal(select(nodes, 'a').attrs['data-external'], undefined);
});

test('图片：路径经过 resolveImage 转换，alt/title 都带上', () => {
  const nodes = render('![架构图](./img/arch.png "系统架构")\n', {
    resolveImage: (src) => `asset://localhost/${src}`,
  });

  const image = select(nodes, 'img');
  assert.equal(image.attrs.src, 'asset://localhost/./img/arch.png');
  assert.equal(image.attrs.alt, '架构图');
  assert.equal(image.attrs.title, '系统架构');
  assert.equal(image.attrs.loading, 'lazy');
  assert.equal(image.attrs.decoding, 'async');
});

test('图片：不传 resolveImage 时保留原始路径', () => {
  const nodes = render('![](./a.png)\n');

  assert.equal(select(nodes, 'img').attrs.src, './a.png');
});

test('行内：强调、行内代码、删除线', () => {
  const nodes = render('**粗** *斜* `码` ~~删~~\n');

  assert.equal(count(nodes, 'strong'), 1);
  assert.equal(count(nodes, 'em'), 1);
  assert.equal(count(nodes, 'code'), 1);
  // `<del>` 而非 `<s>`：cmark-gfm 与 GitHub 的删除线输出就是 `<del>`，
  // 而且语义上也更准（`~~x~~` 是"被删除"不是"不再准确"）。
  assert.equal(count(nodes, 'del'), 1);
  assert.equal(count(nodes, 's'), 0, '裸 `<s>` 是旧写法，别再退回去');
});

test('围栏代码块：语言写进 class，内容原样保留', () => {
  const nodes = render('```rust\nfn main() {}\n```\n');

  const pre = select(nodes, 'pre');
  assert.equal(pre.attrs['data-block'], 'code');

  const code = select(pre.children, 'code');
  assert.equal(code.attrs.class, 'language-rust');
  assert.equal(flattenText(code.children), 'fn main() {}\n');
});

test('围栏代码块：没有语言时不写 class', () => {
  const nodes = render('```\nplain\n```\n');

  assert.equal(select(nodes, 'code').attrs.class, undefined);
});

test('代码块里的 Markdown 记号不被解析', () => {
  const nodes = render('```\n# 这是代码，不是标题\n```\n');

  assert.equal(count(nodes, 'h1'), 0);
  assert.match(flattenText(nodes), /# 这是代码，不是标题/);
});

test('代码块内容总是以换行结尾，源码没换行也补上', () => {
  // cmark 保证代码块字面量以换行结束。markdown-it 只在真读到那一行换行时
  // 才带上它，于是"围栏延伸到文件末尾、文件末尾没有换行"这个形态会短一个 `\n`。
  // CommonMark 语料里没有这种用例，是被 GFM 语料抓出来的（#97 / #107 / #109）。
  assert.equal(flattenText(render('```\naaa')), 'aaa\n');
  assert.equal(flattenText(render('```\naaa\n    ```')), 'aaa\n    ```\n');
  assert.equal(flattenText(render('~~~~~~\naaa\n~~~ ~~')), 'aaa\n~~~ ~~\n');

  // 反例：空内容**不补**。`"```\n```\n"` 的期望输出是 `<pre><code></code></pre>`，
  // 补了会凭空多一个换行。
  assert.equal(flattenText(render('```\n```\n')), '');
});

test('表格：渲染成语义表格，对齐从 style 换成 data-align', () => {
  const nodes = render(
    ['| 名称 | 数量 |', '| :--- | ---: |', '| 甲 | 12 |', '| 乙 | 7 |', ''].join('\n'),
  );

  assert.equal(count(nodes, 'table'), 1);
  assert.equal(count(nodes, 'thead'), 1);
  assert.equal(count(nodes, 'tbody'), 1);
  assert.equal(count(nodes, 'th'), 2);
  assert.equal(count(nodes, 'tr'), 3);

  const headers = findAll(nodes, (node) => node.tag === 'th');
  // 对齐必须**同时**落在表头与数据格上。只给数据格加对齐，
  // 会出现"表头左对齐、数字右对齐"的错位观感。
  assert.equal(headers[1]?.attrs['data-align'], 'right');

  const cells = findAll(nodes, (node) => node.tag === 'td');
  assert.equal(cells[1]?.attrs['data-align'], 'right');
  assert.equal(flattenText(nodes), '名称数量甲12乙7');
});

test('原始 HTML 不被解析，只作为可见文本出现', () => {
  const nodes = render('<div onclick="alert(1)">危险</div>\n');

  // 关键：没有真的造出 div 元素，也就没有任何执行路径。
  assert.equal(count(nodes, 'div'), 0);
  assert.match(flattenText(nodes), /<div onclick="alert\(1\)">危险<\/div>/);
});

test('裸 URL 自动变成链接（GFM autolink）', () => {
  const nodes = render('见 https://example.com/a 说明\n');

  const link = select(nodes, 'a');
  assert.equal(link.attrs.href, 'https://example.com/a');
});

test('软换行不升级成 <br>，硬换行才升级', () => {
  const soft = render('第一行\n第二行\n');
  assert.equal(count(soft, 'br'), 0);
  assert.equal(flattenText(soft), '第一行\n第二行');

  const hard = render('第一行  \n第二行\n');
  assert.equal(count(hard, 'br'), 1);
});

test('同一份输入渲染两次结果完全一致（锚点编号确定）', () => {
  // 大纲里的链接靠这条性质才能长期对得上正文 —— 否则"跳到某标题"会因为
  // 一次重新解析而错位。
  const markdown = '# 甲\n\n## 甲\n\n## 甲\n\n# 乙\n';

  const first = renderDocument(markdown);
  const second = renderDocument(markdown);

  assert.deepEqual(first, second);
});

test('内容不丢：各类块混排后，源文里的词仍在', () => {
  const markdown = [
    '# 标题A',
    '',
    '正文B 带 **强调C** 与 [链接D](./d.md)。',
    '',
    '- 列表E',
    '- 列表F',
    '',
    '> 引用G',
    '',
    '```js',
    'const valueH = 1;',
    '```',
    '',
    '| 表头I |',
    '| --- |',
    '| 单元J |',
    '',
    '![图片K](./k.png)',
    '',
    '---',
    '',
  ].join('\n');

  const flattened = flattenText(renderDocument(markdown).nodes);

  for (const word of [
    '标题A',
    '正文B',
    '强调C',
    '链接D',
    '列表E',
    '列表F',
    '引用G',
    'valueH',
    '表头I',
    '单元J',
  ]) {
    assert.ok(flattened.includes(word), `渲染结果里丢了「${word}」`);
  }

  // 图片的文字在 `alt` 属性里，不在子节点里 —— `flattenText` 只拼文本，
  // 所以单独断言。这不是漏渲染，是"文本在哪"的问题。
  assert.equal(select(renderDocument(markdown).nodes, 'img').attrs.alt, '图片K');
});

test('空文档不报错', () => {
  const { nodes, headings } = renderDocument('');

  assert.deepEqual(nodes, []);
  assert.deepEqual(headings, []);
});

test('标题树是扁平的文档顺序列表，层级交给 level 表达', () => {
  // 大纲侧栏要的是"按顺序排列 + 每项知道自己的层级"，而不是一棵嵌套树：
  // 折叠状态是按可见行维护的，嵌套结构反而要多做一次拍平。
  const { headings } = renderDocument('# 一\n\n## 一之一\n\n# 二\n');

  assert.deepEqual(
    headings.map((heading) => heading.level),
    [1, 2, 1],
  );
});

test('slugify：标点被去掉，汉字与数字保留，空白折叠成连字符', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.equal(slugify('  前后空白  '), '前后空白');
  assert.equal(slugify('A  B'), 'a-b');
  assert.equal(slugify('v1.2.3'), 'v123');
  assert.equal(slugify('!!!'), '');
  assert.equal(slugify('配置项 #2（必填）'), '配置项-2必填');
});
