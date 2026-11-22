/**
 * 静态渲染器的行为测试。
 *
 * 跑法：`node --test src/*.test.ts` —— 不需要 jsdom，也不需要打包。
 * 这正是核心产出"纯数据"换来的好处：断言直接写在渲染树上，报错信息可读。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockTag, splitBlocks, type Block } from './block.ts';
import { findAll, flattenText, type ElementNode, type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';
import { slugify } from './slug.ts';
import { readTable, type TableModel } from './table/model.ts';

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

test('标题：手写数字后缀和自动生成的后缀共用同一套锚点', () => {
  const { headings, nodes } = renderDocument('# Plan\n# Plan-1\n# Plan\n# Plan-2\n# Plan\n');
  const ids = ['plan', 'plan-1', 'plan-2', 'plan-2-1', 'plan-3'];
  assert.deepEqual(headings.map(heading => heading.id), ids);
  assert.deepEqual(findAll(nodes, node => node.tag === 'h1').map(node => node.attrs.id), ids);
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

test('自动链接预筛保留无点主机、协议相对 URL、裸域名和邮件', () => {
  const source = [
    '这一段有中文句号。第二段有标点！',
    'http://localhost/path',
    '//example.com/path',
    'example.org',
    'foo@example.org',
    'ftp://localhost/file',
    'mailto:user@localhost',
  ].join('\n\n');
  const hrefs = findAll(render(source), (node) => node.tag === 'a').map((link) => link.attrs.href);
  assert.deepEqual(hrefs, [
    'http://localhost/path',
    '//example.com/path',
    'http://example.org',
    'mailto:foo@example.org',
    'ftp://localhost/file',
    'mailto:user@localhost',
  ]);
  assert.equal(count(render(source, { linkify: false }), 'a'), 0);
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

// ---------------------------------------------------------------------------
// 顶层表格的源码区间（T14 第三批：`tableStarts` 已删，改由 `Block.range` 承载）
//
// ## 为什么这一节还在 `render.test.ts`
//
// 它测的是"**表格这一块的源码位置对不对**"，而位置现在是 `Block.range` 的一部分。
// 没有把它整段搬去 `block-range.test.ts` 的理由：这五条里有三条（自证 / 只收顶层 /
// CRLF 行首）是 T9c 第五批为"点击定位"写的，改动它们的人多半正在动表格通道；
// 而 `block-range.test.ts` 讲的是"区间这一列本身"的通用性质。两处的读者不同。
//
// ## 与 T9c 那一版的差别
//
// 旧版只钉 `from`（`tableStarts` 就只有一个数）。现在自证那一条拿**整个区间**
// 切下去重渲染，于是 `to` 也被钉住了一部分 —— 但**只钉住一部分**，别读成"全钉住"：
//
// * `to` **太短**（切到表中间）⇒ 切出来是段落不是表 ⇒ 红；
// * `to` **越过下一块**（吞进下一个块的首行）⇒ 切出两块 ⇒ 红；
// * `to` **多吞一行空行** ⇒ **不红**，因为渲染结果不变。这是实测过的等价差法
//   （T14 第三批的突变脚本里记着），不是漏测。
//
// 换句话说：这条判据钉的是"**切出来的东西**对不对"，不是"`to` 那个数对不对"。
// ---------------------------------------------------------------------------

/** 一次渲染 + 切块：区间与节点出自**同一次**解析，不重渲一遍。 */
function blocksWithRanges(markdown: string): readonly Block[] {
  const rendered = renderDocument(markdown);
  return splitBlocks(rendered.nodes, rendered.blockRanges);
}

/** 顶层表格块 —— 阅读态会给**这些**表装排序装具，所以"哪几张表可点"就是这一批。 */
function topLevelTableBlocks(markdown: string): readonly Block[] {
  return blocksWithRanges(markdown).filter((block) => blockTag(block) === 'table');
}

/** 一块的区间；`null` 直接抛（前置自检失败要直指问题，别让断言空转）。 */
function rangeOf(block: Block, why: string): { readonly from: number; readonly to: number } {
  if (block.range === null) {
    throw new Error(`前置自检失败：${why} 没有区间`);
  }
  return block.range;
}

/** 一张表模型的行数（表头算一行）。 */
function rowsOf(model: TableModel): number {
  return (model.header === null ? 0 : 1) + model.body.length;
}

test('顶层表格的源码区间：与顶层表块一一对应，`from` 落在行首且指向 `|`', () => {
  const markdown = [
    '开头一段',
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '中间一段',
    '',
    '| c |',
    '| --- |',
    '| 3 |',
    '',
  ].join('\n');

  const blocks = topLevelTableBlocks(markdown);
  assert.equal(blocks.length, 2, '前置自检：这份语料有两张顶层表');

  const starts = blocks.map((block) => rangeOf(block, '顶层表块').from);
  // 按**文档顺序**：不是"找得到就算"。
  assert.ok(starts[0]! < starts[1]!, '区间必须按文档顺序排');

  for (const [index, block] of blocks.entries()) {
    const range = rangeOf(block, `第 ${index} 张表`);
    // ⚠️ `from` 必须落在**行首**：它是这一行的第一个字符。这条能抓住"把行号直接
    // 当字符偏移用"那种错法 —— 那种实现给出的数**偏小**、照样"指向表附近"，
    // 而且不报错。
    assert.ok(
      range.from === 0 || markdown[range.from - 1] === '\n',
      `第 ${index} 张表的 from（${range.from}）应当落在行首`,
    );
    assert.equal(markdown[range.from], '|', `第 ${index} 张表的 from 应当指向表格那一行`);

    // **自证**：拿**整个区间**切下去重新渲染，得到的必须是**恰好一张表**，
    // 且形状与内容都与第 index 张表块一致。
    //
    // 这一条钉的是"**切出来的东西**"：
    // * `from` 错（切进块内 / 切到下一块）⇒ 切出来不是表，或者不是这一张；
    // * `to` 太短（切到表中间）⇒ 切出来是段落，不是表；
    // * `to` 越过下一块 ⇒ 切出**两块**。
    // （`to` 多吞一行空行不会红 —— 渲染结果不变，那种差法是等价的，见文件头。）
    const replayed = topLevelTableBlocks(markdown.slice(range.from, range.to));
    assert.equal(replayed.length, 1, `第 ${index} 张表的区间应当**只**切出一张表`);
    const fromRange = readTable(replayed[0]!);
    const fromBlock = readTable(block);
    assert.ok(fromRange !== null && fromBlock !== null, '前置自检：两边都读得出模型');

    assert.equal(rowsOf(fromRange), rowsOf(fromBlock), `第 ${index} 张表的行数`);
    assert.equal(fromRange.columnCount, fromBlock.columnCount, `第 ${index} 张表的列数`);
    assert.deepEqual(
      fromRange.header?.cells.map((cell) => cell.text) ?? [],
      fromBlock.header?.cells.map((cell) => cell.text) ?? [],
      `第 ${index} 张表的表头文字（形状相同还不够，内容也得对得上）`,
    );
  }
});

test('表在文档最开头时区间从 0 开始（`from === 0` 那一支要有语料走到）', () => {
  const markdown = '| a |\n| --- |\n| 1 |\n';
  const [block] = topLevelTableBlocks(markdown);
  assert.ok(block !== undefined, '前置自检：有一张顶层表');
  assert.equal(rangeOf(block, '唯一那张表').from, 0);
});

test('⚠️ 引用块 / 列表项里的表**没有顶层块** —— 它们不是顶层块，也不可点', () => {
  // 这条是本模块最容易写错的一处：`renderDocument` 的顶层循环只走顶层 token，
  // 所以"只收顶层的表"是**结构上**成立的。要是哪天有人改成"在整棵树上找
  // `table_open`"，嵌套的表也会被算进来 —— 那时表块数 > 可点的表格数，阅读态
  // 根本没有那几格可点，定位通道就从"少一个"变成"整体错位"。所以这里连**前提**
  // 一起断言：树里确实有表，但它不在顶层。
  const quoted = '> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n';
  assert.equal(count(renderDocument(quoted).nodes, 'table'), 1, '前置自检：树里确实有一张表');
  assert.equal(countDirect(renderDocument(quoted).nodes, 'table'), 0, '前置自检：但它不在顶层');
  assert.deepEqual(topLevelTableBlocks(quoted), [], '引用块里的表不该有顶层表块');

  const itemized = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |\n';
  assert.equal(count(renderDocument(itemized).nodes, 'table'), 1, '前置自检：树里确实有一张表');
  assert.equal(countDirect(renderDocument(itemized).nodes, 'table'), 0, '前置自检：但它不在顶层');
  assert.deepEqual(topLevelTableBlocks(itemized), [], '列表项里的表不该有顶层表块');
});

test('没有表格的文档：一张顶层表块都没有（不是"空区间"，是没有块）', () => {
  const blocks = topLevelTableBlocks('# 标题\n\n一段话。\n\n```js\nconst a = 1;\n```\n');
  assert.deepEqual(blocks, []);
  // 反过来也断言一句：块本身是有的，只是没有表 —— 否则上一条会被"切块坏了"骗过。
  assert.equal(blocksWithRanges('# 标题\n\n一段话。\n').length, 2, '前置自检：文档本身有两块');
});

test('CRLF 文档里的 `from` 照样落在行首（`\\r` 在上一行末尾，不影响行首）', () => {
  // `lineOffsets` 只按 `\n` 切，所以 `\r\n` 不会把行首偏移算偏。这条钉住它 ——
  // 顺便记一笔：markdown-it **认** CRLF 的表格，而 `@lezer/markdown` 不认
  // （见 `细节-架构红线.md`）。两侧的差别在本仓不可达（`md-fs` 交给前端的
  // 正文已经是 `\n` 口径），所以这里不会因此分叉。
  const markdown = '前言\r\n\r\n| a |\r\n| --- |\r\n| 1 |\r\n';
  const [block] = topLevelTableBlocks(markdown);
  assert.ok(block !== undefined, '前置自检：CRLF 也认得出表格');
  const start = rangeOf(block, '唯一那张表').from;
  assert.equal(markdown[start], '|');
  assert.equal(markdown[start - 1], '\n', '起点前面必须是换行 —— 它得落在行首');
});
