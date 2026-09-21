/**
 * `comment.ts` 的契约：**HTML 注释不改变渲染结果**。
 *
 * ## 判据的参照是**手打**的，不由被测代码算出来
 *
 * `docs/05-T11` 给 T11e 定的判据是"带批注的文档与不带批注的文档渲染出的树一致"。
 * "不带批注的文档"必须理解成**同一份文档去掉注释**，否则比的是两篇不同的文章，
 * 什么都能过。而这份参照**只能手打** —— 用 `stripComments()` 去造参照，等于
 * 拿被测代码验被测代码，两边一起错就永远绿（工作约定 3：先问"还有什么能凑出这个结果"）。
 *
 * 所以 `PAIRS` 左边是带注释的源、右边是**逐字打出来**的"去掉注释之后长什么样"。
 * 每一条都来自实测（见 `docs/04` §3 T11e 的探针记录），不是推出来的。
 *
 * ## 比对的是**树**，不是 HTML
 *
 * `deepEqual(带注释.nodes, 参照.nodes)` —— 比 HTML 字符串强一档：
 * 相邻文本节点有没有被合并、锚点 id 有没有被污染，都在这一条里。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  COMMENT_CLOSE,
  COMMENT_OPEN,
  commentSpans,
  stripCommentNodes,
  stripComments,
  stripInlineComments,
} from './comment.ts';
import { isText, text, type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';

/** 渲染一份文档，只取要断言的两样东西。 */
function render(markdown: string) {
  const doc = renderDocument(markdown);
  return { nodes: doc.nodes, headings: doc.headings };
}

/**
 * 判据表：`[带注释的源, 去掉注释之后长什么样（手打）, 说明]`。
 *
 * ⚠️ 右边**不是**"一段读起来更顺的文本"，而是"把注释那一段字符删掉"的结果 ——
 * 包括它留下的空格（`'正文 <!-- a --> 正文'` 去掉注释是**两个**空格）。
 */
const PAIRS: readonly (readonly [string, string, string])[] = [
  // ── 基本形状 ──
  ['<!-- 批注 -->', '', '整段只有批注 ⇒ 连那个段落一起消失'],
  ['正文 <!-- 批注 --> 正文', '正文  正文', '行内批注，两侧各留一个空格'],
  ['正文。<!-- 批注 -->', '正文。', '批注紧跟句号'],
  ['正文<!-- 批注 -->。', '正文。', '批注夹在句中'],
  ['正文<!-- a -->正文2', '正文正文2', '同一个文本节点被批注切成两半'],
  ['<!-- 一个 --> 和 <!-- 两个 -->', ' 和 ', '同一段里两条批注'],
  ['<!-- a --><!-- b -->', '', '两条紧邻'],
  ['甲<!-- x -->乙<!-- y -->丙', '甲乙丙', '同一节点里两条批注，中间还有字'],
  ['正文 <!-- a --><!-- b --> 尾巴', '正文  尾巴', '两条批注夹在正文中间'],
  ['<!-- -->', '', '空注释'],
  ['正文<!--  -->正文', '正文正文', '注释内容只有一个空格'],
  ['<!-- a --> 正文', ' 正文', '批注在段落开头'],
  ['正文 <!-- a -->', '正文 ', '批注在段落末尾'],
  // ── 注释跨节点闭合（开在一个 token、闭在另一个 token） ──
  ['正文 <!-- a\nb -->尾巴', '正文 尾巴', '注释跨软换行闭合，后面还有正文'],
  ['正文 <!-- a\nb -->', '正文 ', '注释跨软换行闭合，后面什么都不剩'],
  ['**加粗** <!-- a -->', '**加粗** ', '强调之后跟一条批注（markdown-it 会在两侧吐空的 text token）'],
  // ── 注释内容里有 markdown 语法（实测：真的会被解析） ──
  ['<!-- *强调* 和 _下划线_ -->', '', '注释里的 `*` `_` 被解析成 em'],
  ['<!-- [链接](x.md) 和 `代码` -->', '', '注释里的链接与行内代码'],
  ['<!-- 多行\n第二行 -->', '', '注释跨软换行（同一个行内流）'],
  // ── 未闭合：两边必须**一样** ──
  ['<!-- 未闭合', '<!-- 未闭合', '未闭合的 `<!--` 原样保留'],
  ['正文 <!-- 未闭合 结尾', '正文 <!-- 未闭合 结尾', '未闭合，且前面有正文'],
  ['正文<!-- 未闭合', '正文<!-- 未闭合', '未闭合紧贴正文（同一个文本节点）'],
  ['正文 <!-- 未闭合\n第二行', '正文 <!-- 未闭合\n第二行', '未闭合跨软换行'],
  // ── 被保护的代码 ──
  ['`<!-- 行内代码 -->`', '`<!-- 行内代码 -->`', '行内代码里的 `<!--` 是内容'],
  ['```\n<!-- 围栏里 -->\n```', '```\n<!-- 围栏里 -->\n```', '围栏代码块里的 `<!--` 是内容'],
  ['    <!-- 缩进代码 -->', '    <!-- 缩进代码 -->', '缩进代码块里的 `<!--` 是内容'],
  ['`a` <!-- x --> `b`', '`a`  `b`', '两侧都是行内代码'],
  // ── 标题（锚点不许被污染） ──
  ['# 标题 <!-- 批注 -->', '# 标题', '标题末尾的批注'],
  ['# 标题<!-- 批注 -->', '# 标题', '标题里紧贴文本的批注'],
  ['## 标题 <!-- 批注 --> 后半', '## 标题  后半', '标题中间的批注'],
  ['# <!-- 批注 -->', '# ', '标题里只有批注 ⇒ 锚点落回 `section`'],
  // ── 容器 ──
  ['**加粗<!-- 批注 -->**', '**加粗**', '批注在强调容器**末尾**'],
  ['**<!-- a -->加粗**', '**加粗**', '批注在强调容器**开头**'],
  ['**加粗**<!-- a -->', '**加粗**', '批注在强调之后'],
  ['<!-- a -->**加粗**', '**加粗**', '批注在强调之前'],
  ['正文 <!-- a -->*斜*', '正文 *斜*', '批注后紧跟强调'],
  ['*斜*<!-- a --> 正文', '*斜* 正文', '强调后紧跟批注'],
  ['> 引用 <!-- 批注 -->', '> 引用', '引用块里的批注'],
  ['> <!-- 批注 -->', '> ', '引用块整块只有批注'],
  ['> [!NOTE]\n> 正文 <!-- a -->', '> [!NOTE]\n> 正文', '提示框里的批注'],
  // ── 列表 ──
  ['- 列表项 <!-- 批注 -->', '- 列表项', '列表项里的批注'],
  ['- <!-- 批注 -->', '- ', '列表项整项只有批注'],
  ['- <!-- a -->\n- 第二项', '- \n- 第二项', '列表里的一项只有批注'],
  ['1. <!-- a -->', '1. ', '有序列表项只有批注'],
  ['- [ ] 待办 <!-- a -->', '- [ ] 待办', '任务列表里的批注'],
  // ── 整段 ──
  ['<!-- 第一段 -->\n\n第二段', '\n\n第二段', '批注独占第一段'],
  ['正文\n\n<!-- 独立一段 -->\n\n结尾', '正文\n\n\n\n结尾', '中间那一段整段是批注'],
  ['正文\n\n<!-- a -->', '正文\n\n', '批注独占最后一段'],
  // ── 表格与脚注 ──
  [
    '| a | b |\n| --- | --- |\n| 1 <!-- x --> | 2 |',
    '| a | b |\n| --- | --- |\n| 1  | 2 |',
    '表格单元格里的批注',
  ],
  [
    '正文[^1]\n\n[^1]: 脚注 <!-- a -->',
    '正文[^1]\n\n[^1]: 脚注',
    '脚注定义里的批注（返回链接是**追加**的，不许挡住收边）',
  ],
];

for (const [annotated, plain, note] of PAIRS) {
  test(`批注不改变渲染结果：${note}`, () => {
    const withComment = render(annotated);
    const without = render(plain);

    assert.deepEqual(withComment.nodes, without.nodes, `树不一致\n  带批注：${annotated}\n  去批注：${plain}`);
    // 锚点也要一致 —— 批注曾经会污染标题 id（实测 `id="标题----批注"`），
    // 那会让大纲里的链接跳错地方，而它**不报错**。
    assert.deepEqual(withComment.headings, without.headings, '标题结构（含锚点 id）不一致');
  });
}

test('⚠️ 判据表本身要能红 —— 故意写错的参照必须不一致', () => {
  // 上表每一条都是"应当相等"。如果 `render` 或者断言被写坏成恒真
  // （比如误写成 `deepEqual(a, a)`），整张表会一起变绿而没人发现。
  // 所以这里放一条**故意不相等**的对照：它红了才说明上面那些绿是真的。
  //
  // ⚠️ 对照必须选一对**真的不一样**的。第一版这里写的是 `'正文 <!-- a -->'`
  // 对 `'正文'` —— 而那两条**本来就该相等**（注释在段尾 ⇒ 收边把空格吃掉），
  // 于是这条"证明判据在比"的用例自己先红了。
  const withComment = render('正文 <!-- a -->');
  const different = render('正文，多一个字。');

  assert.notDeepEqual(withComment.nodes, different.nodes, '判据恒真了 —— 上面那些绿不可信');
});

// ────────────────────────── 已知边界（判据本身的边界） ──────────────────────────

test('⚠️ 已知边界一：注释跨**空行**识别不了 —— 两边都原样保留', () => {
  // 空行把源码切成两个块，状态机在每个块里各自跑到末尾都等不到 `-->`。
  // 这是**有意**的：跨块识别要么得先做一次全源码扫描（回到"代码块里的注释
  // 会被误删"那条死路），要么得让状态机跨块传递 —— 而跨块的注释在渲染上
  // 本来就是"两个段落里各有一段可见文本"。
  // 所以批注的构造侧（`md-editor` 的 `buildAnnotation`）**拒绝**内容含空行。
  const annotated = render('<!-- 跨块\n\n结束 -->');
  const plain = render('');

  assert.notDeepEqual(annotated.nodes, plain.nodes);
  // 钉住"没剥掉"这个**实际**行为：两段各留一截可见文本。
  assert.equal(annotated.nodes.length, 2, '跨空行的注释不该被剥掉');
});

test('⚠️ 已知边界二：注释紧贴强调定界符时，参照自己会变结构', () => {
  // `*<!-- a --> 斜*` 去掉注释成了 `* 斜*` —— `*` 后面跟空格，**不是**强调，
  // 而是一个无序列表项。这类输入上"树一致"根本无法成立：它比的是
  // "带注释的树"与"一段被重新解析、连结构都变了的源码的树"。
  const annotated = render('*<!-- a --> 斜*');
  const plain = render('* 斜*');

  assert.notDeepEqual(annotated.nodes, plain.nodes);
  // 钉住实际行为：注释被剥掉了，但那个 `em` 还在（因为它由**原来的**源码决定）。
  assert.equal(annotated.nodes.length, 1);
  assert.equal(annotated.nodes[0]?.kind, 'element');
});

// ────────────────────────── 单元：commentSpans / stripComments ──────────────────────────

test('⚠️ 定界符的值再写死一次 —— 改坏了没有任何一处会红', () => {
  // 工作约定 18：**测试引用常量时，常量的值要另写死一次**。
  //
  // 这条是**突变验证抓出来的**：上面那张 `PAIRS` 表里的源全是用字面量 `<!--`
  // 打的，于是把 `COMMENT_OPEN` 从 `'<!--'` 改成 `'<!-'`（少一个减号）之后，
  // `indexOf('<!-')` 照样能在 `'<!-- 批注 -->'` 上命中**同一个位置** ——
  // 全套 63 条**一条都不红**，而 `'<!-x-->'` 这类输入上的行为已经变了。
  //
  // 所以这里把值**逐字**钉住。跨包那份（与 `md-editor` 的 `ANNOTATION_OPEN`
  // 比对）在外壳的 `annotation.test.ts` 里，两处各管一半：
  // 这条管"渲染侧自己的值对不对"，那条管"两份拷贝有没有分叉"。
  assert.equal(COMMENT_OPEN, '<!--');
  assert.equal(COMMENT_CLOSE, '-->');
});

test('`commentSpans` 认第一个 `-->`，不认嵌套；未闭合直接停下', () => {
  // `'a<!-- x -->b'`：`<!-- x -->` 是 10 个字符，从下标 1 到 11（半开）。
  assert.deepEqual(commentSpans('a<!-- x -->b'), [{ start: 1, end: 11 }]);
  // 嵌套：第一个 `<!--` 配第一个 `-->`，剩下的 ` -->` 是普通文本。
  assert.deepEqual(commentSpans('<!-- <!-- a --> -->'), [{ start: 0, end: 15 }]);
  // 未闭合：从它起后面全都不是注释。
  assert.deepEqual(commentSpans('<!-- 未闭合'), []);
  assert.deepEqual(commentSpans('a<!-- b -->c<!-- 未闭合'), [{ start: 1, end: 11 }]);
  // 空的 `<!---->`：开合紧挨着。
  assert.deepEqual(commentSpans('<!---->'), [{ start: 0, end: 7 }]);
  // ⚠️ 另一条**突变验证抓出来的**判据：闭合符要**在定界符之后**才开始找。
  //
  // `'<!-->'` 是 HTML 里合法的空注释，而本扫描器**不认**它 —— 因为找 `-->`
  // 的起点是 `open + COMMENT_OPEN.length`（= 4），而 `'<!-->'` 里那个 `-->`
  // 从下标 2 就开始了（`<`,`!`,`-`,`-`,`>` 的后三个）。**渲染侧也不认**
  // （状态机先吃掉 `<!--`，剩下的 `'>'` 里没有 `-->`）⇒ 两边一致，这是**有意**的
  // 简化：认它就得让"注释里的 markdown 会被解析"那条多出一个例外形状。
  //
  // 把起点写成 `open + 1` 时这条会红 —— 而 `'<!---->'` 那条**抓不住**
  // （两种写法在它上面给出同一个区间）。这就是"夹具要能区分它"那句话的实例。
  assert.deepEqual(commentSpans('<!-->'), []);
  assert.deepEqual(commentSpans('a<!-->b'), []);
  // 与渲染侧同口径（这条是上面那句"两边一致"的机器判据）。
  assert.equal(stripComments('a<!-->b'), 'a<!-->b');
});

test('`stripComments` 只删闭合的那几条，未闭合的尾部落下', () => {
  assert.equal(stripComments('正文 <!-- a --> 正文'), '正文  正文');
  assert.equal(stripComments('<!-- 未闭合'), '<!-- 未闭合');
  assert.equal(stripComments('a<!-- b -->c<!-- 未闭合'), 'ac<!-- 未闭合');
  assert.equal(stripComments('没有注释'), '没有注释');
});

// ────────────────────────── 单元：stripCommentNodes ──────────────────────────

test('不含注释时**原样返回同一个数组**（普通文档零影响）', () => {
  // 这条是给"没批注的文档一个节点都不许动"兜底的：返回同一个引用，
  // 连节点对象都是原来那些。
  const nodes: RenderNode[] = [text('正文'), text('更多')];
  assert.equal(stripCommentNodes(nodes), nodes);
});

test('注释内容被 markdown 切开时，中间那些**结构节点**一起被吞掉', () => {
  const nodes: RenderNode[] = [
    text('<!-- '),
    { kind: 'element', tag: 'em', attrs: {}, children: [text('强调')] },
    text(' -->'),
  ];
  // 吞完只剩一个空节点（开注释那个 token 留下的），`em` 与两头空白全被吞掉 ——
  // "整段只有注释 ⇒ 什么都不剩"这条判定**不在这一层**：它要看**源码**
  // （`stripInlineComments`），因为从节点上看不出"它整条都是注释"
  // （注释里的 `*` 真被解析成了一个 `em`）。
  assert.deepEqual(stripCommentNodes(nodes), [text('')]);
  assert.deepEqual(stripInlineComments(stripCommentNodes(nodes), '<!-- *强调* -->'), []);
});

test('一个文本节点最多产出一个节点 —— 中间被两条注释切开的几片要拼起来', () => {
  // 拼不起来就会多出节点：`'甲<!-- x -->乙<!-- y -->丙'` 在 markdown-it 里是
  // **一个** `text` token，参照（去掉注释）也是**一个**节点。
  assert.deepEqual(stripCommentNodes([text('甲<!-- x -->乙<!-- y -->丙')]), [text('甲乙丙')]);
});

test('⚠️ 空的文本节点照样产出 —— markdown-it 自己就会产（强调定界符两侧）', () => {
  // 实测 `'**加粗**'` 的行内流是 `text("") | strong | text("")`。
  // 收边时把这些空节点删掉，HTML 一模一样，但节点结构与参照差一格。
  const nodes: RenderNode[] = [
    text(''),
    { kind: 'element', tag: 'strong', attrs: {}, children: [text('加粗')] },
    text('<!-- a -->'),
  ];
  const result = stripCommentNodes(nodes);
  assert.equal(result.length, 3);
  assert.ok(isText(result[0]!) && result[0].text === '');
  assert.ok(isText(result[2]!) && result[2].text === '');
});

test('⚠️ 闭合处的残渣**并回**同一个文本节点，但绝不跨 token 并', () => {
  // 并：`'正文<!-- a -->正文2'` 在 markdown-it 里是**一个** text token，
  // 参照（去掉注释）也是一个节点 —— 不并回去就多出一个节点。
  assert.deepEqual(stripCommentNodes([text('正文<!-- a -->正文2')]), [text('正文正文2')]);

  // 不并：`'a&amp;<!-- c -->b'` 里 `<!--` 那个 token 的开头是空的，
  // 它前面那个 `text('&')` 来自 `text_special`，是**另一个** token ——
  // 并了就与参照（`text | text_special | text`）的节点结构对不上。
  const split: RenderNode[] = [text('a'), text('&'), text('<!-- c -->b')];
  assert.deepEqual(stripCommentNodes(split), [text('a'), text('&'), text('b')]);
});

test('未闭合时把吞下去的**原样还回去**，且还回原来的节点形状', () => {
  // 单个节点：`'正文<!-- 未闭合'` 剥完必须还是一个节点、内容逐字不变。
  assert.deepEqual(stripCommentNodes([text('正文<!-- 未闭合')]), [text('正文<!-- 未闭合')]);

  // 跨节点：`softbreak` 也要一起还回来。
  const nodes: RenderNode[] = [
    text('正文 <!-- 未闭合'),
    { kind: 'element', tag: 'br', attrs: {}, children: [] },
    text('第二行'),
  ];
  assert.deepEqual(stripCommentNodes(nodes), nodes);
});

// ────────────────────────── 单元：stripInlineComments ──────────────────────────

test('收边只在源码**以注释开头/结尾**时发生', () => {
  const strip = (source: string) => stripInlineComments(stripCommentNodes([text(source)]), source);

  // 注释压在段落末尾 ⇒ 暴露出来的尾空白按 markdown 的规则吃掉。
  assert.deepEqual(strip('正文 <!-- a -->'), [text('正文')]);
  // 注释压在段落开头 ⇒ 前空白吃掉。
  assert.deepEqual(strip('<!-- a --> 正文'), [text('正文')]);
  // ⚠️ 注释在**中间** ⇒ 一个字都不许动（那两个空格在参照里也是内部的）。
  assert.deepEqual(strip('正文 <!-- a --> 正文'), [text('正文  正文')]);
});

test('⚠️ 收尾要跨过"追加进来的"节点去找最后一个文本节点（脚注返回链接）', () => {
  // 脚注的返回链接是插件**追加**进行内流的，源码里没有它。
  // 于是节点流是 `[text("脚注 "), <返回链接>]` —— 只盯"最后一个节点"就漏了尾空格，
  // 渲染成 `脚注 <a>↩</a>`，而参照是 `脚注<a>↩</a>`。
  const anchor: RenderNode = {
    kind: 'element',
    tag: 'a',
    attrs: { 'data-footnote-backref': '' },
    children: [text('↩')],
  };
  const nodes: RenderNode[] = [text('脚注 '), anchor];
  const result = stripInlineComments(nodes, '脚注 <!-- a -->');

  assert.equal(result.length, 2);
  assert.ok(isText(result[0]!));
  assert.equal(result[0].text, '脚注', '尾空格必须被吃掉（它在参照里是被 trim 掉的）');
});
