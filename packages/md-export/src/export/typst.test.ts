/**
 * 渲染树 → Typst 源码的用例。
 *
 * ## 判据的形状
 *
 * 这一层的产物是**文本**，所以最容易写成"把生成器的输出抄一遍当期望值" ——
 * 那种断言只证明"代码没变"，不证明"代码对"。这里尽量避免：
 *
 * * 能借**独立口径**借：表格列数跟 `md-render` 的 `readTableNode().columnCount`
 *   对账、图注跟 `imageFigure()` 对账、转义跟 `escape.test.ts` 的表对账；
 * * 借不到的（`#raw` 的参数、列表缩进、提示框的 attribution）就**逐字**断言，
 *   但配一条**反向**断言：产物里**不该**出现什么（未转义的 `]`、少了一个 `#`、
 *   多出来的反斜杠）。
 * * "产物形态合法"这件事**不由本文件负责** —— 那是探针 + `facts.test.ts` 的事
 *   （真二进制跑过 31 格形态 + 27 篇语料）。这里管的是"结构对不对"。
 *
 * ## 一套不变量（跑全部语料）
 *
 * `degraded` 那张清单与产物里的**可见痕迹**必须一一对应：记了账就必须留痕，
 * 留了痕就必须记了账。这两件事分头写代价为零、分叉的代价是"用户看到一块空白
 * 但没人告诉他为什么"（T10b 那次"记账与生效写成两个动作"的同一类）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { element, readTableNode, renderDocument, text } from '@markdownbuddy/md-render';
import type { ElementNode, RenderNode } from '@markdownbuddy/md-render';

import {
  BLOCK_ATTR,
  BLOCK_CHART_VALUE,
  BLOCK_CODE_VALUE,
  CALLOUT_ATTR,
  CODE_LANGUAGE_ATTR,
  MATH_ATTR,
  MATH_SOURCE_ATTR,
  RAW_HTML_ATTR,
} from './attrs.ts';
import { exportTypst, type DegradedKind } from './typst.ts';

/**
 * 只跑一段 Markdown 的**正文**（最常用的入口）。
 *
 * ⚠️ 取的是 `.body` 而不是 `.source`：后者带着模板 preamble（纸张、版式、
 * 分页保证、精档的封面页眉目录），那是 `template.test.ts` 的地盘。
 * 本文件管的是"渲染树 → 正文"这一段映射，用 `.body` 才能让"换版式""换档位"
 * 这类改动不惊动这些断言 —— 而它们变了**本来也不该**让这些断言红。
 */
function exportOf(markdown: string, options?: Parameters<typeof exportTypst>[1]): string {
  return exportTypst(renderDocument(markdown).nodes, options).body;
}

/** 一段 Markdown 的产物 + 降级清单。 */
function resultOf(
  markdown: string,
  options?: Parameters<typeof exportTypst>[1],
): ReturnType<typeof exportTypst> {
  return exportTypst(renderDocument(markdown).nodes, options);
}

/** 手造一棵树的**正文**。 */
function exportTree(nodes: readonly RenderNode[]): string {
  return exportTypst(nodes).body;
}

// ────────────────────────────────────────────────────────────────────────────
// 顶层形态
// ────────────────────────────────────────────────────────────────────────────

test('块之间空一行、产物以换行结尾、空文档只有那个换行', () => {
  assert.equal(exportTree([element('p', {}, [text('甲')]), element('p', {}, [text('乙')])]), '甲\n\n乙\n');
  assert.equal(exportTree([]), '\n');
  // 整个文档只有空白 ⇒ 不产出空块（否则产物里会多出一堆空行）
  assert.equal(exportTree([text('   \n  ')]), '\n');
});

test('顶层出现纯文本也不丢（那是"内容凭空没了"）', () => {
  assert.equal(exportTree([text('裸文本')]), '裸文本\n');
  // 但纯空白不算内容
  assert.equal(exportTree([text('甲'), text('  '), element('p', {}, [text('乙')])]), '甲\n\n乙\n');
});

test('认不出的块标签把子节点摊平（不丢内容，也不假装认识它）', () => {
  const unknown = element('mark', {}, [element('p', {}, [text('甲')])]);
  assert.equal(exportTree([unknown]), '甲\n');
  // 认不出的块里夹着纯文本同样要留着
  assert.equal(exportTree([element('mark', {}, [text('甲'), element('p', {}, [text('乙')])])]), '甲\n\n乙\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 标题
// ────────────────────────────────────────────────────────────────────────────

test('六级标题 → 1..6 个等号', () => {
  for (let level = 1; level <= 6; level += 1) {
    const source = exportTree([element(`h${level}`, {}, [text('标题')])]);
    assert.equal(source, `${'='.repeat(level)} 标题\n`, `h${level}`);
  }
});

test('标题里的行内标记照常渲染、行尾不留空格', () => {
  assert.equal(exportOf('## 甲 **粗**\n'), '== 甲 *粗*\n');
  // 空标题（`#` 后面什么都没有）不能产出 `= ` 这种行尾空格
  assert.equal(exportTree([element('h2', {}, [])]), '==\n');
});

test('`h7` 不是标题（判据是 h1..h6），按认不出的块摊平', () => {
  assert.equal(exportTree([element('h7', {}, [text('甲')])]), '甲\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 转义：产物里必须带反斜杠，且**不该**有裸的语法字符
// ────────────────────────────────────────────────────────────────────────────

test('正文里的特殊字符被转义', () => {
  const source = exportTree([element('p', {}, [text('#井号 与 _下划线_ 与 *星号*')])]);
  assert.equal(source, '\\#井号 与 \\_下划线\\_ 与 \\*星号\\*\n');
  // 反向：产物里不该出现**裸的** `#`（它会被 Typst 当成代码表达式开头）
  assert.equal(/(^|[^\\])#/.test(source.replace(/^\S*$/, '')), false);
});

test('行首的 `-` `+` `=` 也转义（位置判定换不来这一条）', () => {
  // 这四项只在"行首 + 空格"才危险，跨节点维持位置状态很容易漏 —— 所以一律转义。
  assert.equal(exportTree([element('p', {}, [text('- 甲')])]), '\\- 甲\n');
  assert.equal(exportTree([element('p', {}, [text('+ 甲')])]), '\\+ 甲\n');
  assert.equal(exportTree([element('p', {}, [text('= 甲')])]), '\\= 甲\n');
});

test('代码块内容走**字符串字面量**转义，而不是标记转义', () => {
  // 标记转义在字符串里会**原样出现**（`"\#"` 就是反斜杠 + 井号），
  // 混用的症状是产物里多出一堆可见的反斜杠。
  const source = exportTree([
    element('pre', { [BLOCK_ATTR]: BLOCK_CODE_VALUE }, [
      element('code', {}, [text('a # b "c" \\ d\n')]),
    ]),
  ]);
  assert.equal(source, '#raw("a # b \\"c\\" \\\\ d", block: true)\n');
  // 反向：字符串里的 `#` **不该**被转义
  assert.equal(source.includes('\\#'), false);
});

// ────────────────────────────────────────────────────────────────────────────
// 行内
// ────────────────────────────────────────────────────────────────────────────

test('行内标记逐个成对', () => {
  assert.equal(exportOf('**粗**\n'), '*粗*\n');
  assert.equal(exportOf('*斜*\n'), '_斜_\n');
  assert.equal(exportOf('~~删~~\n'), '#strike[删]\n');
  assert.equal(exportOf('`code`\n'), '`code`\n');
  assert.equal(exportOf('a  \nb\n'), 'a\\\nb\n');
  assert.equal(exportOf('[文字](https://e.com)\n'), '#link("https://e.com")[文字]\n');
});

test('`sup` / `sub` 走 `#super` / `#sub`（真源只用手造的树产出它们）', () => {
  // markdown-it 与 GFM 都**没有**上下标语法（`x^2^` / `H~2~O` 是普通文字），
  // 真源里 `sup` / `sub` 只出现在两种地方：脚注引用（下面单独一条），
  // 以及手造的树。所以这两个标签只能用 `element('sup')` 测。
  //
  // 顺带钉住"没有上下标语法"这件事：`x^2^` 里的 `^` 属于**裸用无害**的字符，
  // 不该被转义，也不该被当成语法。
  assert.equal(exportOf('x^2^\n'), 'x^2^\n');
  assert.equal(exportOf('H~2~O\n'), 'H\\~2\\~O\n');
  assert.equal(exportTree([element('p', {}, [element('sup', {}, [text('2')])])]), '#super[2]\n');
  assert.equal(exportTree([element('p', {}, [element('sub', {}, [text('2')])])]), '#sub[2]\n');
});

test('行内代码的反引号按实测规则加：内容里有反引号就换长的定界符', () => {
  // 实测表（见 `typst.ts` 的 `inlineCode()`）：内容里最长反引号串是 1 时，
  // 定界符要 **3** 个（2 个会报 unclosed raw text）。
  assert.equal(exportOf('`` ` ``\n'), '``` ` ```\n');
  assert.equal(exportOf('``a`b``\n'), '``` a`b ```\n');
  // 没有反引号时不用变长 —— 变了会让产物更难读（而且没必要）
  assert.equal(exportOf('`ab`\n'), '`ab`\n');
});

test('没有 href 的 `a` 只出内容，不产出 `#link("")`', () => {
  assert.equal(exportTree([element('a', {}, [text('文字')])]), '文字\n');
  assert.equal(exportTree([element('a', { href: '' }, [text('文字')])]), '文字\n');
});

test('脚注引用处的 `sup` **不再包一层** `#super`', () => {
  // `#super[#footnote[…]]` 会渲染成"上标里再套一个上标"，而 Typst 自己会把
  // 脚注排成上标编号 —— 包一层是**双重上标**，看起来像排版错误。
  const source = exportOf('正文[^1]\n\n[^1]: 注一\n');
  assert.equal(source, '正文#footnote[注一]\n');
  assert.equal(source.includes('#super'), false);
});

test('任务列表的勾选框出成 ☑ / ☐', () => {
  assert.equal(exportOf('- [x] 甲\n- [ ] 乙\n'), '- ☑ 甲\n- ☐ 乙\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 代码块
// ────────────────────────────────────────────────────────────────────────────

test('长标识符在 Typst 排版时提供软换行机会，源字符串仍可完整复制', () => {
  const identifier = 'abcdefghijklmnop'.repeat(14) + 'END-B';
  const source = exportOf('~~~typescript\n' + identifier + '\n~~~\n');
  assert.ok(source.includes('"' + identifier + '"'));
  assert.ok(source.includes('.replace(regex("[!-~]{32}")'));
  assert.ok(source.includes('\\u{200b}'));
  assert.ok(source.includes('lang: "typescript", block: true'));
  assert.ok(!exportOf('~~~\n' + 'test '.repeat(50) + '\n~~~\n').includes('.replace('));
});

test('代码块 → `#raw(…)`；结尾那个换行**正好去掉一个**', () => {
  // 渲染器保证代码块内容以换行结尾（CommonMark 的块终止符），交给 `#raw`
  // 会多出一行 —— 所以这里正好去掉一个，而不是 rtrim（rtrim 会吃掉作者
  // 特意写的空行）。
  //
  // 注意断言里是**真的换行**：`escapeTypstString` 只转 `\` 与 `"`，
  // 换行原样落进字符串字面量（Typst 允许字符串跨行 —— 探针的 `codeBlock`
  // 语料就是多行的，编译通过）。
  const source = exportTree([
    element('pre', { [BLOCK_ATTR]: BLOCK_CODE_VALUE }, [
      element('code', { [CODE_LANGUAGE_ATTR]: 'js' }, [text('let a = 1;\n\n')]),
    ]),
  ]);
  assert.deepEqual(source.split('\n'), ['#raw("let a = 1;', '", lang: "js", block: true)', '']);
});

test('没有语言就不写 `lang`（空的语言名会让 Typst 去找一个空语言的语法）', () => {
  const source = exportTree([
    element('pre', { [BLOCK_ATTR]: BLOCK_CODE_VALUE }, [element('code', {}, [text('x\n')])]),
  ]);
  assert.equal(source, '#raw("x", block: true)\n');
});

test('`pre` 下面没有 `code` 时用 `pre` 自己的子节点（不静默出空块）', () => {
  const source = exportTree([
    element('pre', { [BLOCK_ATTR]: BLOCK_CODE_VALUE }, [text('裸内容\n')]),
  ]);
  assert.equal(source, '#raw("裸内容", block: true)\n');
});

test('多行代码原样保留（只有末尾那一个换行被去掉）', () => {
  assert.deepEqual(exportOf('```\n甲\n乙\n```\n').split('\n'), ['#raw("甲', '乙", block: true)', '']);
});

// ────────────────────────────────────────────────────────────────────────────
// 列表
// ────────────────────────────────────────────────────────────────────────────

test('无序列表 `-`、有序列表 `+`，嵌套按缩进分级', () => {
  assert.equal(exportOf('- 甲\n- 乙\n'), '- 甲\n- 乙\n');
  assert.equal(exportOf('1. 甲\n2. 乙\n'), '+ 甲\n+ 乙\n');
  assert.equal(exportOf('- 甲\n  - 乙\n'), '- 甲\n    - 乙\n');
  assert.equal(exportOf('- 甲\n  - 乙\n    - 丙\n'), '- 甲\n    - 乙\n        - 丙\n');
});

test('起始序号不是 1 的有序列表走 `#enum(start: n)`', () => {
  assert.equal(exportOf('3. 丙\n4. 丁\n'), '#enum(start: 3)[丙][丁]\n');
  // 起始是 1 时**不**写 `#enum`：多一层构造，字号与间距与手写 `+` 不完全一样
  assert.equal(exportOf('1. 甲\n2. 乙\n'), '+ 甲\n+ 乙\n');
});

test('显式写了 `start: "1"` 的树也**不**走 `#enum`（手造树才有的形状）', () => {
  // 真实渲染器在起始为 1 时**根本不写 `start`**（`ol` 上没有那个属性），
  // 所以这条判据只有一个来源：跨模块的树契约 —— 手造的树、或者将来某个
  // 生产者会把 `start: "1"` 显式写出来。突变验证发现"去掉 `start !== '1'`
  // 这个条件"在真实语料上**完全等价**（没有区分输入），于是补了这条用例。
  const explicit = element('ol', { start: '1' }, [
    element('li', {}, [text('甲')]),
    element('li', {}, [text('乙')]),
  ]);
  assert.equal(exportTree([explicit]), '+ 甲\n+ 乙\n');

  // 反向：起始是 2 时仍然走 `#enum`（不是"整个条件被删掉"）
  const two = element('ol', { start: '2' }, [element('li', {}, [text('乙')])]);
  assert.equal(exportTree([two]), '#enum(start: 2)[乙]\n');
});

test('松散列表的首段摊平在标记后面（不然紧凑列表会被排成松散的）', () => {
  // `- 甲\n\n- 乙` 在树里是 `li > p`；紧跟标记写成 `- 甲` 才不会变成"列表项里
  // 独立一段"的排版。
  assert.equal(exportOf('- 甲\n\n- 乙\n'), '- 甲\n- 乙\n');
});

test('列表项里后续的块级内容另起行、再缩进一级', () => {
  const source = exportOf('- 甲\n\n  ```js\n  let a = 1;\n  ```\n');
  assert.equal(source, '- 甲\n  #raw("let a = 1;", lang: "js", block: true)\n');
});

test('松散列表项的第二段用空行分隔（单换行会并进第一段那一行）', () => {
  // 实测（探针"列表段距"三格）：Typst 里单换行等价于空格，`- 甲\n  乙` 的
  // 乙排在甲**同一行**；空行 + 缩进到内容列才是项内新段落，段距与顶级段落一致。
  assert.equal(exportOf('- 甲\n\n  乙\n'), '- 甲\n\n  乙\n');
  assert.equal(exportOf('- 甲\n\n  乙\n\n  丙\n'), '- 甲\n\n  乙\n\n  丙\n');
  // 反向：bug 形态（单换行接段落）不许出现
  assert.equal(exportOf('- 甲\n\n  乙\n').includes('甲\n  乙'), false);
});

test('段落后面的嵌套列表与代码块仍用单换行（它们自己就是块级构造）', () => {
  // 空行只给 `p`：嵌套列表加了空行会从紧凑变松散（段距 17.6pt → 27.5pt），
  // `#raw` / `#quote` / 标题 / 显示公式实测单换行就能打断段落。
  assert.equal(exportOf('- 甲\n\n  乙\n\n  - 丙\n'), '- 甲\n\n  乙\n    - 丙\n');
  assert.equal(
    exportOf('- 甲\n\n  乙\n\n  ```js\n  let a = 1;\n  ```\n'),
    '- 甲\n\n  乙\n  #raw("let a = 1;", lang: "js", block: true)\n',
  );
});

test('起始序号不是 1 的多段列表项：`#enum` 内容块里同样空行分隔', () => {
  assert.equal(exportOf('3. 丙\n\n   丁\n'), '#enum(start: 3)[丙\n\n  丁]\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 引用与提示框
// ────────────────────────────────────────────────────────────────────────────

test('引用块 → `#quote(block: true)[…]`', () => {
  assert.equal(exportOf('> 引用\n'), '#quote(block: true)[\n引用\n]\n');
});

test('分隔线走 `#line(length: 100%)`，**不能**写成 `---`', () => {
  // `---` 在 Typst 的标记模式里是**破折号** —— 编译完全正常，产物里少一条分隔线
  // 多一个 `—`。这条判据的形态留证在探针的"分隔线陷阱"那一格（真二进制跑出来的）。
  assert.equal(exportOf('上文\n\n---\n\n下文\n'), '上文\n\n#line(length: 100%)\n\n下文\n');
  // 反向：产物里**任何**一整行都不该是 `---`（那正是破折号的写法）
  for (const name of fixtureNames) {
    const lines = resultOf(fixtures[name] ?? '').body.split('\n');
    assert.equal(lines.includes('---'), false, `${name}：产物里出现了裸的 ---`);
  }
});

test('五种提示框都有自己的中文标签', () => {
  const expected: Readonly<Record<string, string>> = {
    NOTE: '注',
    TIP: '提示',
    IMPORTANT: '重要',
    WARNING: '警告',
    CAUTION: '当心',
  };
  for (const [kind, label] of Object.entries(expected)) {
    const source = exportOf(`> [!${kind}]\n> 正文\n`);
    assert.equal(source, `#quote(block: true, attribution: "${label}")[\n正文\n]\n`, kind);
  }
});

test('认不出的提示框类型**不**产出空标签（空 attribution 等于把类型吞了）', () => {
  // 手造一个渲染器给不出来的值：真源那边五种类型是一个封闭集合，
  // 但渲染树是跨模块契约，手造的树可以带任何值进来。
  const source = exportTree([
    element('blockquote', { [CALLOUT_ATTR]: 'unknown-kind' }, [
      element('p', {}, [text('正文')]),
    ]),
  ]);
  assert.equal(source, '#quote(block: true, attribution: "unknown-kind")[\n正文\n]\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 表格
// ────────────────────────────────────────────────────────────────────────────

test('表格的基本形状：columns / align / table.header / 行', () => {
  const source = exportOf('| 左 | 右 |\n|:--|--:|\n| 1 | 2 |\n');
  assert.equal(
    source,
    [
      '#table(',
      '  columns: (auto, auto),',
      '  align: (left, right),',
      '  table.header([左], [右]),',
      '  [1], [2],',
      ')',
      '',
    ].join('\n'),
  );
});

test('列数取**最宽那一行**（拿表头长度会让多出来的列凭空消失）', () => {
  // 与 `md-render` 的 `readTableNode().columnCount` 是同一条口径 ——
  // 这里手造一张参差不齐的表，两侧一起对照。
  const table = element('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', {}, [text('甲')])])]),
    element('tbody', {}, [
      element('tr', {}, [
        element('td', {}, [text('1')]),
        element('td', {}, [text('2')]),
        element('td', {}, [text('3')]),
      ]),
    ]),
  ]);

  const source = exportTree([table]);
  assert.equal(source.includes('columns: (auto, auto, auto)'), true, source);
  assert.equal(source.includes('table.header([甲])'), true);
  assert.equal(source.includes('[1], [2], [3]'), true);
});

test('没有表头（`tr` 直接在 `table` 下）时第一行当表头', () => {
  const table = element('table', {}, [
    element('tr', {}, [element('td', {}, [text('甲')])]),
    element('tr', {}, [element('td', {}, [text('乙')])]),
  ]);
  assert.equal(
    exportTree([table]),
    ['#table(', '  columns: (auto),', '  align: (auto),', '  table.header([甲]),', '  [乙],', ')', ''].join('\n'),
  );
});

test('一张格子都没有的表不产出 `#table()`（空构造会编译不过）', () => {
  assert.equal(exportTree([element('table', {}, [])]), '[]\n');
});

test('对齐只认写在表头上的显式 `data-align`，其它一律 `auto`', () => {
  const table = element('table', {}, [
    element('thead', {}, [
      element('tr', {}, [
        element('th', { 'data-align': 'center' }, [text('甲')]),
        element('th', { 'data-align': 'weird' }, [text('乙')]),
        element('th', {}, [text('丙')]),
      ]),
    ]),
  ]);
  const source = exportTree([table]);
  assert.equal(source.includes('align: (center, auto, auto)'), true, source);
});

test('单元格里的 `]` 被转义 —— 不然它会把内容块提前切掉', () => {
  const source = exportOf('| a]b | c |\n|:--|--:|\n| 1]2 | 3 |\n');
  assert.equal(source.includes('[a\\]b]'), true, source);
  assert.equal(source.includes('[1\\]2]'), true, source);
  // 反向：产物里不该出现裸的 `]`（除了内容块自己的结尾那个）
  for (const line of source.split('\n')) {
    if (!line.trim().startsWith('[') && !line.includes('table.header(')) {
      continue;
    }
    const bare = line.replace(/\\\]/g, '').replace(/\[/g, '').replace(/\]/g, '');
    assert.equal(bare.includes(']'), false, line);
  }
});

test('【往返】真实表格：列数与每一格的可见文字跟 `readTableNode` 对账', () => {
  // 判据不复制生成器的输出，而是拿 `md-render` 的表格模型当**独立口径**：
  // 读回产物里的 `#table(…)`，把单元格文字解回明文，与模型逐格比对。
  const markdown = [
    '| 名称 | 数量 | 备注 |',
    '|:-----|-----:|:----:|',
    '| a]b | 12 | x_y |',
    '| 中文 | 3 | 普通 |',
    '',
  ].join('\n');

  const nodes = renderDocument(markdown).nodes;
  const table = nodes.find((node) => node.kind === 'element' && node.tag === 'table');
  assert.notEqual(table, undefined, '语料必须真的产出一张表');

  const model = readTableNode(table as ElementNode);
  assert.notEqual(model, null);

  const read = readTableCall(exportTypst(nodes).body);

  assert.equal(read.columns, model?.columnCount, '列数');

  const expected: string[][] = [
    ...(model?.header === null || model?.header === undefined ? [] : [model.header.cells.map((c) => c.text)]),
    ...(model?.body ?? []).map((row) => row.cells.map((c) => c.text)),
  ];
  assert.deepEqual(read.rows, expected, '每一格的可见文字');

  // 表头行必须走 `table.header(…)`（分页时 Typst 靠它重复表头），不能混在表体里
  assert.equal(read.headerRows, 1);
  // 对齐也是独立口径：分隔行写的是 `:---` / `---:` / `:--:`
  assert.deepEqual(read.aligns, ['left', 'right', 'center']);
});

// ────────────────────────────────────────────────────────────────────────────
// 图与图注
// ────────────────────────────────────────────────────────────────────────────

test('段落里只有一张图 → `#figure(…)`，图注来自 `title`', () => {
  assert.equal(exportOf('![alt](a.png "图 1 · 渲染管线")\n'), [
    '#figure(',
    '  image("a.png"),',
    '  caption: [图 1 · 渲染管线],',
    ')',
    '',
  ].join('\n'));
});

test('没有 `title` 就不写 `caption`（拿 `alt` 兜底会给装饰图凭空加一行字）', () => {
  assert.equal(exportOf('![alt](a.png)\n'), '#figure(image("a.png"))\n');
});

test('图被链接包着时链接**留着**，且里面那个 `#` 不能少', () => {
  // `figure(…)` 的实参是代码模式 ⇒ `link(…)` 不带 `#`；
  // `link(…)[…]` 的方括号里回到标记模式 ⇒ 里面的 `#image(…)` 必须带 `#`。
  // 少了内层那个 `#`，编译**照样通过**，只是渲染成字面量 `image("a.png")` ——
  // 这条留证在探针的"图与图注与链接（内层漏 # 会变成字面量）"那一格里。
  const source = exportOf('[![alt](a.png "图 1")](https://e.com)\n');
  assert.equal(source, [
    '#figure(',
    '  link("https://e.com")[#image("a.png")],',
    '  caption: [图 1],',
    ')',
    '',
  ].join('\n'));
  assert.equal(source.includes('#figure(#'), false, '`figure(` 后面不能紧跟 `#`');
});

test('段落里图旁边还有文字时**不**套 figure（那段文字不是图注）', () => {
  assert.equal(exportOf('看这张图 ![a](x.png "标题")\n'), '看这张图 #image("x.png")\n');
});

test('手造的 `figure` + `figcaption` 也走同一条路（图注取可见文字）', () => {
  const figure = element('figure', {}, [
    element('img', { src: 'a.png', alt: 'x' }, []),
    element('figcaption', {}, [text(' 图注 ')]),
  ]);
  assert.equal(exportTree([figure]), ['#figure(', '  image("a.png"),', '  caption: [图注],', ')', ''].join('\n'));

  // 空的 figcaption 等于没有图注 —— 不能产出 `caption: []`
  const bare = element('figure', {}, [
    element('img', { src: 'a.png' }, []),
    element('figcaption', {}, []),
  ]);
  assert.equal(exportTree([bare]), '#figure(image("a.png"))\n');
});

test('`figure` 里没有图时把子节点摊平（不产出空 figure）', () => {
  const figure = element('figure', {}, [element('p', {}, [text('说明')])]);
  assert.equal(exportTree([figure]), '说明\n');
});

// ────────────────────────────────────────────────────────────────────────────
// 数学
// ────────────────────────────────────────────────────────────────────────────

test('行内公式紧贴、显示公式两侧留空（Typst 靠空格分形态）', () => {
  assert.equal(exportOf('行内 $x^2$ 结束\n'), '行内 $x^2$ 结束\n');
  assert.equal(exportOf('$$\n\\frac{1}{2}\n$$\n'), '$ frac(1, 2) $\n');
});

test('公式源码取 `data-latex`（兜底才是子节点文字）', () => {
  // `data-latex` 是渲染器写在公式节点上的**真源**：子节点的文字是"能读的源码"，
  // 两者可能不同（例如后面几批要做的"渲染失败时改写子节点"）。
  const node = element('span', { [MATH_ATTR]: 'inline', [MATH_SOURCE_ATTR]: '\\alpha' }, [text('别的')]);
  assert.equal(exportTree([element('p', {}, [node])]), '$alpha$\n');
});

test('认不出的公式**可见地**降级，并记一条 `math`', () => {
  const result = resultOf('$$\n\\begin{cases} a & b \\end{cases}\n$$\n');
  assert.equal(result.degraded.length, 1);
  assert.equal(result.degraded[0]?.kind, 'math');
  // 记录里带着认不出的命令名 —— 调用方才能提示"有 3 处公式没能转换"
  assert.equal(result.degraded[0]?.detail.includes('\\begin'), true, result.degraded[0]?.detail);
  // 产物里必须**看得见**：一句说明 + 一段等宽源码 + 一个框
  assert.equal(result.body.includes('公式未能转换'), true);
  assert.equal(result.body.includes('#block(stroke: 0.4pt'), true);
  assert.equal(result.body.includes('#raw('), true);
});

test('行内公式降级走 `#box`（不打断段落）', () => {
  const result = resultOf('行内 $\\nope$ 结束\n');
  assert.equal(result.degraded.length, 1);
  assert.equal(result.body.includes('#box(stroke: 0.4pt, inset: 3pt)'), true);
  assert.equal(result.body.includes('公式未能转换'), true);
});

// ────────────────────────────────────────────────────────────────────────────
// 降级：图表 / 原始 HTML / 图片
// ────────────────────────────────────────────────────────────────────────────

test('图表块降级成可见的源码块（图要画出来得有引擎产出的字节）', () => {
  const chart = element(
    'div',
    { [BLOCK_ATTR]: BLOCK_CHART_VALUE },
    [text('graph TD;\n  A --> B;\n')],
  );
  const result = exportTypst([chart]);
  assert.equal(result.degraded.length, 1);
  assert.equal(result.degraded[0]?.kind, 'graph');
  assert.equal(result.body.includes('图表未嵌入，按源码显示'), true);
  // 源码一字不丢（与"图块插件不在时落到代码插件"的既有降级一致）
  assert.equal(result.body.includes('A --> B;'), true);
});

test('原始 HTML 降级：源码留着、记一条 `html`', () => {
  const block = element('div', { [RAW_HTML_ATTR]: 'true' }, [text('<div class="x">')]);
  const blockResult = exportTypst([block]);
  assert.equal(blockResult.degraded[0]?.kind, 'html');
  assert.equal(blockResult.body.includes('原始 HTML 未解析，按源码显示'), true);

  const inline = element('span', { [RAW_HTML_ATTR]: 'true' }, [text('<b>')]);
  const inlineResult = exportTypst([element('p', {}, [inline])]);
  assert.equal(inlineResult.degraded[0]?.kind, 'html');
  assert.equal(inlineResult.body.includes('行内原始 HTML'), false, '行内降级不写"未解析"以外的字');
  assert.equal(inlineResult.body.includes('#box(stroke: 0.4pt'), true);
});

test('图片：路径直接进 `#image`，`data:` 与网络地址可见降级', () => {
  assert.equal(exportOf('![a](img/a.png)\n'), '#figure(image("img/a.png"))\n');

  for (const src of ['https://e.com/a.png', 'data:image/png;base64,AAAA']) {
    const result = resultOf(`![a](${src})\n`);
    assert.equal(result.degraded[0]?.kind, 'image', src);
    assert.equal(result.body.includes('图片无法嵌入'), true, src);
  }
});

test('`resolveImage` 能把 `data:` 换成落地后的路径', () => {
  // 这是留给下一批的接缝：管线里有一层会把内联图片先写到临时目录。
  const result = resultOf('![a](https://e.com/a.png "图注")\n', {
    resolveImage: (src) => (src.startsWith('http') ? '/tmp/landed.png' : src),
  });
  assert.deepEqual(result.degraded, []);
  assert.equal(result.body.includes('image("/tmp/landed.png")'), true);
  assert.equal(result.body.includes('caption: [图注]'), true);
});

test('`resolveImage` 明确拒绝不可读取的相对路径并产出可见占位', () => {
  const result = resultOf('![a](../private.png)\n', { resolveImage: () => null });

  assert.equal(result.degraded[0]?.kind, 'image');
  assert.match(result.degraded[0]?.detail ?? '', /不在可读取的文档目录内/);
  assert.match(result.body, /图片无法读取/);
  assert.doesNotMatch(result.body, /\.\.\/private\.png/);
});

test('图片没有 `src` 也不静默（出一句"缺少 src"）', () => {
  const result = exportTypst([element('p', {}, [element('img', { alt: 'x' }, [])])]);
  assert.equal(result.degraded[0]?.kind, 'image');
  assert.equal(result.body.includes('图片缺少 src'), true);
});

// ────────────────────────────────────────────────────────────────────────────
// 脚注
// ────────────────────────────────────────────────────────────────────────────

test('脚注定义在**引用处**展开，文末那一节不再重复输出', () => {
  const result = resultOf('正文[^1] 与 [^2]\n\n[^1]: 注一\n[^2]: 注二\n');
  assert.equal(result.body, '正文#footnote[注一] 与 #footnote[注二]\n');
  assert.deepEqual(result.degraded, []);
});

test('返回链接（`↩︎`）被丢掉 —— 它指向的编号在分页排版里不存在', () => {
  const result = resultOf('正文[^1]\n\n[^1]: 注一\n');
  assert.equal(result.body.includes('↩'), false);
});

test('返回链接节点在手造树里也同样被丢掉（那条分支的唯一可达路径）', () => {
  // 真实渲染树里这条分支**走不到**：定义体进 `footnotes` 索引之前就被
  // `stripBackrefs()` 剥掉了（见 `stripBackrefs`）。所以这一段唯一的判据
  // 只能是手造的树 —— 突变验证发现"让返回链接照常输出"在真实语料上全绿，
  // 于是补了这条。
  const backref = element('a', { 'data-footnote-backref': '', href: '#fnref-1' }, [text('↩︎')]);
  const source = exportTypst([element('p', {}, [text('注一'), backref])]).body;
  assert.equal(source, '注一\n');

  // 反向：它旁边的 `data-footnote-ref` 仍然是照常处理的（别把两者一起吞掉）
  const ref = element('a', { 'data-footnote-ref': '', href: '#fn-404' }, [text('1')]);
  const withRef = exportTypst([element('p', {}, [text('注一'), ref, backref])]);
  assert.equal(withRef.body.includes('↩'), false);
  assert.equal(withRef.degraded.length, 1, '引用找不到定义仍然要记账');
});

test('引用找不到定义时**不静默**：退化成上标编号 + 记一条 `footnote`', () => {
  // 手造：真源不会产出"有引用没定义"的树（那种写法会被当成普通文字），
  // 但渲染树是跨模块契约，编辑态预览完全可能造出来。
  const ref = element('sup', {}, [
    element('a', { 'data-footnote-ref': '', href: '#fn-404' }, [text('1')]),
  ]);
  const result = exportTypst([element('p', {}, [text('正文'), ref])]);
  assert.equal(result.degraded[0]?.kind, 'footnote');
  assert.equal(result.body.includes('#super[1]'), true);
  assert.equal(result.degraded[0]?.detail.includes('#fn-404'), true);
});

test('没人引用的定义：手造树时补到文末并记账（真实渲染树里这条走不到）', () => {
  // 手造的树：定义在 `<section data-footnotes>` 里，但正文没有任何引用。
  const orphans = element('section', { 'data-footnotes': '' }, [
    element('ol', {}, [
      element('li', { id: 'fn-9' }, [element('p', {}, [text('没人引用我')])]),
    ]),
  ]);
  const result = exportTypst([element('p', {}, [text('正文')]), orphans]);
  assert.equal(result.degraded.length, 1);
  assert.equal(result.degraded[0]?.kind, 'unreferenced-footnote');
  assert.equal(result.body.includes('未被引用的脚注：'), true);
  assert.equal(result.body.includes('没人引用我'), true, '内容必须留着');
  assert.equal(result.body.includes('正文'), true);
});

test('【上游已知限制】真实渲染器里未引用的定义**根本进不了树**', () => {
  // ⚠️ 这条断言描述的是 `md-render` 的行为，不是导出包的选择：
  // `正文\n\n[^9]: 没人引用我` 走一遍 `renderDocument`，树里只有 `<p>正文</p>`
  // —— 定义被脚注规则收进了 env，而那一节只在**有引用**时才输出。
  // 所以导出侧看不到它，也就无从保留（这一段在 `typst.ts` 有头注）。
  //
  // 红了怎么办：说明上游开始把未引用定义放进树了 —— 那是好事，
  // 请把上一条用例的"手造树"改成真实语料，并删掉这条与 `typst.ts` 里的头注。
  const result = resultOf('正文\n\n[^9]: 没人引用我\n');
  assert.equal(result.body, '正文\n');
  assert.deepEqual(result.degraded, []);

  // 有别的脚注被引用时也一样（那一节的 <ol> 里只放被引用过的那些）
  const partly = resultOf('正文[^1]\n\n[^1]: 注一\n\n[^9]: 没人引用我\n');
  assert.equal(partly.body.includes('没人引用我'), false);
  assert.equal(partly.body.includes('注一'), true);
});

// ────────────────────────────────────────────────────────────────────────────
// 不变量：记账 ⇔ 留痕（跑全部语料）
// ────────────────────────────────────────────────────────────────────────────

/** 每种降级在产物里留下的痕迹。**看得见**是本模块的硬要求。 */
const TRACES: Readonly<Record<DegradedKind, RegExp>> = {
  math: /stroke: 0\.4pt/,
  html: /stroke: 0\.4pt/,
  graph: /stroke: 0\.4pt/,
  image: /stroke: 0\.4pt/,
  footnote: /#super\[/,
  'unreferenced-footnote': /未被引用的脚注：/,
};

const fixtures: Record<string, string> = JSON.parse(
  readFileSync(fileURLToPath(new URL('fixtures.json', import.meta.url)), 'utf8'),
);
const fixtureNames = Object.keys(fixtures).filter((name) => !name.startsWith('_'));

test('全部语料：`degraded` 里每一条都在产物里**留了痕**', () => {
  for (const name of fixtureNames) {
    const result = resultOf(fixtures[name] ?? '');
    for (const item of result.degraded) {
      assert.equal(
        TRACES[item.kind].test(result.body),
        true,
        `${name}：记了 kind=${item.kind}（${item.detail}），但产物里找不到痕迹`,
      );
    }
  }
});

test('全部语料：产物里的痕迹都有对应的账（反过来也要成立）', () => {
  // 反向只查"不可能来自别处"的那几种痕迹：`stroke: 0.4pt`（降级专用）与
  // `未被引用的脚注：`（专门写的一句话）；`#super[` 不算 —— 正常的 `x^2^`
  // 也会产出它，用它做反向判据会恒真（工作约定 23）。
  const structural: readonly RegExp[] = [/stroke: 0\.4pt/, /未被引用的脚注：/];
  for (const name of fixtureNames) {
    const result = resultOf(fixtures[name] ?? '');
    if (result.degraded.length === 0) {
      for (const pattern of structural) {
        assert.equal(
          pattern.test(result.body),
          false,
          `${name}：产物里有 ${pattern} 的痕迹，却一条账都没记`,
        );
      }
    }
  }
});

test('全部语料：产物都以换行结尾，且块之间没有连着三个换行', () => {
  for (const name of fixtureNames) {
    const source = resultOf(fixtures[name] ?? '').body;
    assert.equal(source.endsWith('\n'), true, name);
    assert.equal(source.includes('\n\n\n'), false, `${name}：多出来的空行`);
  }
});

test('全部语料：降级的 kind 都在允许的集合里', () => {
  const allowed = new Set(Object.keys(TRACES));
  for (const name of fixtureNames) {
    for (const item of resultOf(fixtures[name] ?? '').degraded) {
      assert.equal(allowed.has(item.kind), true, `${name}：出现了没见过的 kind=${item.kind}`);
      assert.notEqual(item.detail.trim(), '', `${name}：降级的说明是空的`);
    }
  }
});

// ────────────────────────────────────────────────────────────────────────────
// 独立读取器：把 `#table(…)` 读回来（**不复用生成器**）
// ────────────────────────────────────────────────────────────────────────────

interface ReadTable {
  readonly columns: number;
  readonly aligns: readonly string[];
  readonly headerRows: number;
  readonly rows: readonly (readonly string[])[];
}

/**
 * 从产物里读回 `#table(…)`。
 *
 * 刻意写得"笨"：按行切、按 `[`/`]` 扫，**不**复用生成器里任何常量或函数 ——
 * 复用的话两边会一起错，往返就退化成"断言自己等于自己"。
 * 只认生成器实际会产出的那几种行（`columns:` / `align:` / `table.header(` / 裸单元格）。
 */
function readTableCall(source: string): ReadTable {
  const start = source.indexOf('#table(');
  assert.notEqual(start, -1, '产物里没有 #table(');
  const end = source.lastIndexOf(')');
  const body = source.slice(start + '#table('.length, end);

  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => (line.endsWith(',') ? line.slice(0, -1) : line));

  let columns = 0;
  let aligns: string[] = [];
  let headerRows = 0;
  const rows: string[][] = [];

  for (const line of lines) {
    if (line.startsWith('columns:')) {
      columns = cellsOfList(line.slice('columns:'.length)).length;
      continue;
    }
    if (line.startsWith('align:')) {
      aligns = cellsOfList(line.slice('align:'.length));
      continue;
    }
    if (line.startsWith('table.header(')) {
      headerRows += 1;
      const inner = line.slice('table.header('.length, -1);
      rows.push(parseCells(inner));
      continue;
    }
    rows.push(parseCells(line));
  }

  return { columns, aligns, headerRows, rows };
}

/** `(auto, auto)` → `['auto', 'auto']`（生成器只会产出裸名字）。 */
function cellsOfList(text: string): string[] {
  return text
    .trim()
    .replace(/^\(/, '')
    .replace(/\)$/, '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

/** 一行 `[a\]b], [c]` → `['a]b', 'c']`（`\]` 不算分隔）。 */
function parseCells(line: string): string[] {
  const cells: string[] = [];
  let depth = 0;
  let current = '';

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';

    // 内容块**外面**的字符（逗号、空格）是分隔符，不属于任何一格。
    // 把它们累积进 `current` 会让每一格都带上上一格的尾巴（写这条时真踩过）。
    if (depth === 0) {
      if (ch === '[') {
        depth = 1;
        current = '';
      }
      continue;
    }

    if (ch === '\\') {
      current += ch + (line[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (ch === '[') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        cells.push(unescape(current));
      } else {
        current += ch;
      }
      continue;
    }
    current += ch;
  }

  return cells;
}

/** 把标记转义还原成明文（与 `escape.test.ts` 里那条反向断言同一件事）。 */
function unescape(text: string): string {
  return text.replace(/\\(.)/g, '$1');
}

// ────────────────────────────────────────────────────────────────────────────
// 完整文档：preamble + body
// ────────────────────────────────────────────────────────────────────────────
//
// 上面那些用例盯的是"渲染树 → 正文"。这一段盯的是**两段之间的关系** ——
// 也就是"把模板与正文拼起来"这件事有没有出错。判据刻意只查关系（拼接、
// 谁先谁后、谁动谁不动），不查 preamble 的内容：那是 `template.test.ts` 的事，
// 在这里再抄一遍就会变成两份要一起维护的期望值。

test('`source` 恰好是 `preamble` 与 `body` 拼起来的', () => {
  const out = exportTypst(renderDocument('# 标题\n\n正文').nodes);
  assert.equal(out.source, out.preamble + out.body);
});

test('默认是「好」档 + 技术文档版式', () => {
  const out = exportTypst(renderDocument('正文').nodes);
  assert.equal(out.preamble.includes('模板「好」'), true, out.preamble.slice(0, 40));
  assert.equal(out.preamble.includes('版式「技术文档」'), true);
});

test('preamble 在前、正文在后，中间隔着空行', () => {
  const out = exportTypst(renderDocument('正文').nodes);
  assert.equal(out.source.startsWith(out.preamble), true);
  assert.equal(out.source.endsWith(out.body), true);
  assert.equal(out.preamble.endsWith('\n\n'), true, 'preamble 要以空行收尾，否则会与正文粘在一起');
  assert.equal(out.body.startsWith('正文'), true);
});

test('换版式只动 preamble，正文一字不变', () => {
  // 这条钉的是"版式是个纯外观维度"：如果哪天有人把版式做进了正文
  // （比如给每段加缩进空格），这里会红。
  const nodes = renderDocument('# 标题\n\n正文一段。\n\n- 列表项').nodes;
  const technical = exportTypst(nodes, { layout: 'technical' });
  const paper = exportTypst(nodes, { layout: 'paper' });
  assert.equal(paper.body, technical.body);
  assert.notEqual(paper.preamble, technical.preamble);
  assert.notEqual(paper.source, technical.source);
});

test('换档位只动 preamble，正文一字不变', () => {
  const nodes = renderDocument('# 标题\n\n正文一段。').nodes;
  const good = exportTypst(nodes, { tier: 'good' });
  const fine = exportTypst(nodes, { tier: 'fine' });
  assert.equal(fine.body, good.body);
  assert.notEqual(fine.preamble, good.preamble);
});

test('模板元信息只对精档生效 —— 好档给了也进不去产物', () => {
  const nodes = renderDocument('正文').nodes;
  const good = exportTypst(nodes, { tier: 'good', template: { title: '季度报告' } });
  assert.equal(good.preamble.includes('季度报告'), false);
  const fine = exportTypst(nodes, { tier: 'fine', template: { title: '季度报告' } });
  assert.equal(fine.preamble.includes('季度报告'), true);
});

test('`degraded` 与模板无关：同一棵树上两档记一样的账', () => {
  // 降级清单描述的是"渲染树里哪些东西没能转"，与纸张字体无关。
  // 这条防的是"模板把某个节点的转换路径带偏了"。
  const nodes = renderDocument('一段公式 $\\notacommand{x}$ 与一张图 ![图](a.png)').nodes;
  const good = exportTypst(nodes, { tier: 'good' });
  const fine = exportTypst(nodes, { tier: 'fine' });
  assert.deepEqual(fine.degraded, good.degraded);
});

test('`degraded` 里的每一处痕迹都能在**正文**里找到（与模板无关）', () => {
  // 上面那条断言"两档一样"，这条断言"痕迹落在 body 而不是 preamble"。
  // 合起来才说明：降级这件事既没被模板吃掉，也没被模板搬走。
  const result = resultOf('一段公式 $\\notacommand{x}$');
  assert.equal(result.degraded.length > 0, true);
  assert.equal(result.body.includes('公式未能转换'), true);
  assert.equal(result.preamble.includes('公式未能转换'), false);
});

test('空文档也产出完整的、能编译的骨架（不是空字符串）', () => {
  // 空文档不是边角料：新建一个文件马上导出就是这个形状。
  const out = exportTypst(renderDocument('').nodes);
  assert.equal(out.body, '\n');
  assert.equal(out.preamble.length > 0, true);
  assert.equal(out.source, out.preamble + out.body);
});
