/**
 * 公式语法层（`math/syntax.ts`）与它在 `render.ts` 里的接线的测试。
 *
 * ## 为什么这个能力必须在 markdown-it 规则里做（而不是像任务列表那样动树）
 *
 * ```text
 *   \$5        → 树里是文本 "$5"
 *   $5 … $10   → 树里也是文本 "$5 … $10"
 * ```
 *
 * `\$` 的反斜杠在 `escape` 规则**产出文本的那一刻**就被吃掉了，树工序再也
 * 分不出"想要一个字面美元号"与"想开一个公式"。判据必须在能看到反斜杠的那
 * 一层做。块级同理：`$$` 决定"这行还算不算段落"，得在块解析阶段就定。
 * 见 `syntax.ts` 文件头。
 *
 * ## 分块
 *
 * 1. **行内** `$…$` —— 认与不认（跟 pandoc 的 `tex_math_dollars` 口径）
 * 2. **转义** `\$` —— 公式内外的两种处境
 * 3. **块级** `$$…$$` —— 单行 / 多行 / 未闭合 / 跨空行 / 中断段落
 * 4. **让路** —— 缩进代码块与围栏代码块优先
 * 5. **围栏** ```` ```math ````
 * 6. **落在别的结构里** —— 链接标签（曾真的崩过）、图片 alt、标题
 * 7. **节点形态** —— `mathElement` / `readMath` / `displaySource`
 * 8. **⭐ 公式是恒开能力** —— 两份规范语料全跑一遍，证明它一条都没误触发
 *
 * ## "不认"的用例都带一条反向断言
 *
 * 不认的用例只断言"没产公式节点"是**假绿温床**：只要规则把整段吞掉，
 * 断言也会绿。所以每一条都同时断言**源码里的字一个都没丢**
 * （`flattenText(tree) === source`）—— "认错"最坏的结果不是不渲染，
 * 是把后面半段文档吞进公式里。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import MarkdownIt from 'markdown-it';

import { FOOTNOTE_SECTION_ATTR } from '../footnote.ts';
import { serializeHtml } from '../html.ts';
import { element, findAll, flattenText, isElement, text, type ElementNode, type RenderNode } from '../node.ts';
import { renderDocument } from '../render.ts';
import {
  displaySource,
  findBlockMath,
  findInlineMath,
  MATH_ATTR,
  MATH_BLOCK_ATTR,
  MATH_BLOCK_VALUE,
  MATH_DISPLAY_VALUE,
  MATH_FENCE_LANGUAGE,
  MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR,
  mathElement,
  mathPlugin,
  readMath,
  scanInlineMathAt,
  type LineContentResolver,
  type MathRange,
} from './syntax.ts';

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 源文本 → 渲染树。 */
function tree(source: string): readonly RenderNode[] {
  return renderDocument(source).nodes;
}

/** 源文本 → HTML。 */
function html(source: string): string {
  return serializeHtml(tree(source));
}

/** 树里所有公式节点（行内 `span` 与显示 `div` 都算）。 */
function mathNodes(source: string): ElementNode[] {
  return findAll(tree(source), (node) => MATH_ATTR in node.attrs);
}

/** 树里所有指定标签。 */
function tags(source: string, tag: string): ElementNode[] {
  return findAll(tree(source), (node) => node.tag === tag);
}

// ---------------------------------------------------------------------------
// 1. 行内 $…$
// ---------------------------------------------------------------------------

test('行内 $…$：产一个 span，属性与可见文本都是源码', () => {
  const found = mathNodes('半个 $x^2$ 结尾');
  assert.equal(found.length, 1);

  const node = found[0]!;
  assert.equal(node.tag, 'span');
  assert.equal(node.attrs[MATH_ATTR], MATH_INLINE_VALUE);
  assert.equal(node.attrs[MATH_SOURCE_ATTR], 'x^2');
  assert.equal(node.attrs[MATH_BLOCK_ATTR], undefined, '行内公式不该带 data-block（那是块注册表的匹配键）');

  // ⚠️ 属性喂渲染器、文本是**没有 JS 时的兜底可见内容** —— 两者必须一致。
  // 声明了却没人核对，等于没声明，所以每个用例都过一遍。
  assert.equal(flattenText([node]), 'x^2', '属性与可见文本分叉了');
});

test('行内公式前后的普通文本都还在（不是"整段被替换"）', () => {
  assert.equal(html('半个 $x^2$ 结尾'), '<p>半个 <span data-latex="x^2" data-math="inline">x^2</span> 结尾</p>\n');
});

test('行内公式可以出现在段落中间、成对出现、出现在行首与行尾', () => {
  const cases = [
    ['$a$ 与 $b$ 两个', 2],
    ['$a$', 1],
    ['文字 $a$', 1],
    ['$a$ 文字', 1],
  ] as const;

  for (const [source, expected] of cases) {
    assert.equal(mathNodes(source).length, expected, JSON.stringify(source));
  }
});

test('紧挨着写的两个公式只认第一个 —— 这是"挡 a$$x$$b"那个守卫的代价', () => {
  // 守卫是"开 `$` 的前一位不许是 `$`"。它为的是挡 `a$$x$$b` 被切成
  // `a$` + 公式(x) + `$b` —— `$$` 是显示模式的写法，行内不该认。
  // 代价：`$a$$b$` 里第二个公式的开 `$` 正好紧跟第一个的闭 `$`，于是被一起挡下。
  //
  // 判据只能挡一边，选哪边看哪种写法更常见：`a$$x$$b` 是手滑（想写 `$$…$$`），
  // `$a$$b$` 是罕见写法。而且这里**内容没丢** —— 剩下的 `$b$` 留成字面文本，
  // 符合"认错也不吞内容"这条底线。
  const found = mathNodes('$a$$b$');

  assert.equal(found.length, 1);
  assert.equal(found[0]!.attrs[MATH_SOURCE_ATTR], 'a');
  assert.equal(flattenText(tree('$a$$b$')), 'a$b$', '剩下的 `$b$` 留成字面文本，没被吞掉');
});

test('行内公式不认的情形（pandoc 的 tex_math_dollars 口径）—— 且源码一字不动', () => {
  const rejected = [
    ['开定界符后是空白', '价格 $5 到 $10 不等'],
    ['开定界符后是制表符', '$	x$'],
    ['闭定界符前是空白', '这是 $x $ 结束'],
    ['闭定界符后是数字', '$x$2'],
    ['只有一个 $', '$'],
    ['`$$` 的两侧都紧邻 $（显示模式的写法，行内不认）', 'a$$x$$b'],
    ['跨行', '$x\ny$'],
    ['内容为空（`$$` 紧挨着）', '$$'],
    ['开定界符后紧跟换行', '$\nx$'],
  ] as const;

  for (const [why, source] of rejected) {
    assert.equal(mathNodes(source).length, 0, `不该认成公式：${why} —— ${JSON.stringify(source)}`);
    // 反向断言 —— 见文件头。
    assert.equal(flattenText(tree(source)), source, `"不认"不该吞掉源码里的任何字：${JSON.stringify(source)}`);
  }
});

// ---------------------------------------------------------------------------
// 2. 转义 \$
// ---------------------------------------------------------------------------

test('`\\$` 是字面美元号，不开公式（反斜杠被 escape 规则吃掉，美元号留下）', () => {
  assert.equal(mathNodes('\\$5').length, 0);
  assert.equal(flattenText(tree('\\$5')), '$5');
  assert.equal(html('\\$5'), '<p>$5</p>\n');
});

test('公式**内部**的 `\\$` 是字面美元号，不是闭定界符', () => {
  const found = mathNodes('$a\\$b$');

  assert.equal(found.length, 1, '扫描时若不跳过转义对，`$a\\$b$` 会在 `\\$` 处就收尾');
  assert.equal(found[0]!.attrs[MATH_SOURCE_ATTR], 'a\\$b', '源码里该保留完整的 `a\\$b`');
  assert.equal(flattenText(found), 'a\\$b');
});

// ---------------------------------------------------------------------------
// 3. 块级 $$…$$
// ---------------------------------------------------------------------------

test('块级 $$…$$：产一个 div[data-block=math]', () => {
  const found = mathNodes('$$x^2$$');
  assert.equal(found.length, 1);

  const node = found[0]!;
  assert.equal(node.tag, 'div');
  assert.equal(node.attrs[MATH_BLOCK_ATTR], MATH_BLOCK_VALUE, '块注册表按这个属性认领（blocks.ts 的 math 插件）');
  assert.equal(node.attrs[MATH_ATTR], MATH_DISPLAY_VALUE);
  assert.equal(node.attrs[MATH_SOURCE_ATTR], 'x^2');
  assert.equal(flattenText([node]), 'x^2');
});

test('块级多行 $$：首尾 trim，内部换行保留，每行的行首缩进被吃掉', () => {
  // ⚠️ 行首缩进是被 markdown-it 的 `tShift` 吃掉的：块规则按
  // `bMarks[line] + tShift[line]` 取行内容，而 `tShift` 的定义就是
  // "这一行从哪儿开始算内容"。
  //
  // 这不是缺陷，也不是"没做到保真"：TeX 顶层的行首空白没有语义 ——
  // 作者为了对齐 `\begin{cases}` 之类写的缩进，对渲染结果没有影响。
  const found = mathNodes('$$\na + b\n  c\n$$');
  assert.equal(found.length, 1);
  assert.equal(found[0]!.attrs[MATH_SOURCE_ATTR], 'a + b\nc');
});

test('块级 $$ 能中断上一段（alt: [paragraph]）', () => {
  const source = '一段文字\n$$x^2$$';
  const blocks = tree(source);

  assert.equal(mathNodes(source).length, 1, '紧跟在文字行后面的 $$ 该成立');
  assert.equal(blocks.length, 2, '应该是"段落 + 公式块"两个顶层块');

  const first = blocks[0]!;
  assert.ok(isElement(first) && first.tag === 'p', '第一个块该是段落');
});

test('未闭合的 $$ 不认（扫到文档末尾都没找到闭合）', () => {
  // ⚠️ 输入里**故意不留空行**：有空行会先撞上"空行 → 整体不认"那条分支
  // （见下一条），于是"扫到末尾发现没闭合"这条路径永远测不到。
  // 这是突变验证发现的：这一条原来写的是带空行的输入，它以为自己测的是
  // "未闭合"，实际测的是"跨空行" —— 而 `closing < 0` 那个分支无人覆盖。
  const source = '$$\nx + y';

  assert.equal(mathNodes(source).length, 0);
  assert.ok(flattenText(tree(source)).includes('x + y'), '内容该还在（降级成段落文本）');
});

test('未闭合的 $$ 绝不吞掉后面的文档（带空行时走"空行"分支）', () => {
  const source = '$$\nx + y\n\n后面这一整段必须还在';

  assert.equal(mathNodes(source).length, 0);
  assert.ok(flattenText(tree(source)).includes('后面这一整段必须还在'), '文档被吞了');
});

test('跨空行的 $$ 不认，即使后面真的闭合了', () => {
  // 理由：`$$` 是很容易在正文里手滑打出来的东西（比如写"价格是 $$20"）。
  // 允许跨空行的话，一个没闭合的 `$$` 会先吞掉后面几百行当候选、
  // 再在 EOF 处发现没闭合而整体放弃 —— 结果虽然仍是"不认"，
  // 但中间的扫描代价与"看起来什么都没发生"的诊断难度都不值得。
  const source = '$$\na\n\nb\n$$';

  assert.equal(mathNodes(source).length, 0);
  assert.equal(flattenText(tree(source)).includes('a'), true);
});

test('空公式不认（`$$$$` / 只有 `$$`）', () => {
  assert.equal(mathNodes('$$$$').length, 0);
  assert.equal(mathNodes('$$').length, 0);
});

test('单行 $$ 取**最后一个** $$ 作闭合，剩下的交给 KaTeX 判合法性', () => {
  // 我们不做 TeX 语法分析 —— `a$$ + $$b` 合不合法是 KaTeX 的事。
  const found = mathNodes('$$a$$ + $$b$$');

  assert.equal(found.length, 1);
  assert.equal(found[0]!.attrs[MATH_SOURCE_ATTR], 'a$$ + $$b');
});

test('块级公式 token 的 map 覆盖它占的全部行（源码定位要用，错了不报错）', () => {
  // `token.map` 是 `[起始行, 结束行 + 1)`。它给 M2 的"点公式 → 跳到源码"
  // 与块级虚拟化的行号索引用 —— 错了不会报错，只会跳错位置，
  // 所以必须有一条直接看 token 的断言（渲染树里看不到 map）。
  const md = new MarkdownIt({ html: false });
  mathPlugin(md);

  const tokens = md.parse('$$\na\nb\n$$', {});
  const blocks = tokens.filter((token) => token.type === 'math_block');

  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0]!.map, [0, 4], '这四行都被这个公式占住');
  assert.equal(blocks[0]!.content, 'a\nb');
});

// ---------------------------------------------------------------------------
// 4. 让路：缩进代码块
// ---------------------------------------------------------------------------

test('缩进 ≥ 4 的 $$ 行让给缩进代码块（CommonMark 要求它是代码）', () => {
  const source = '    $$x$$';

  assert.equal(mathNodes(source).length, 0);
  const pre = tags(source, 'pre');
  assert.equal(pre.length, 1, '该是一个缩进代码块');
  assert.ok(flattenText(pre).includes('$$x$$'), '内容该作为代码出现');
});

// ---------------------------------------------------------------------------
// 5. 围栏 ```math
// ---------------------------------------------------------------------------

test('```math 围栏是显示公式（不是代码块）', () => {
  const found = mathNodes('```math\nx^2\n```');

  assert.equal(found.length, 1);
  assert.equal(found[0]!.tag, 'div');
  assert.equal(found[0]!.attrs[MATH_ATTR], MATH_DISPLAY_VALUE);
  assert.equal(found[0]!.attrs[MATH_SOURCE_ATTR], 'x^2', '围栏内容的首尾换行要被 trim');
  assert.equal(tags('```math\nx^2\n```', 'pre').length, 0, '不该同时产出一个代码块');
});

test('```Math / ```MATH 也认（info string 是自由文本）', () => {
  for (const language of ['Math', 'MATH', 'mAtH']) {
    assert.equal(mathNodes(`\`\`\`${language}\nx\n\`\`\``).length, 1, language);
  }
});

test('```mathematics 不认（首词必须**恰好**是 math，不是前缀匹配）', () => {
  const source = '```mathematics\nx\n```';

  assert.equal(mathNodes(source).length, 0);
  assert.equal(tags(source, 'pre').length, 1, '该老老实实当代码块');
});

test('```js 仍走代码块（math 不抢别的语言的活）', () => {
  const source = '```js\nlet x = 1;\n```';

  assert.equal(mathNodes(source).length, 0);
  const code = tags(source, 'code');
  assert.equal(code.length, 1);
  assert.equal(code[0]!.attrs.class, 'language-js');
});

test('```math 后面还有额外 info 仍认（语言取 info 的第一个词）', () => {
  assert.equal(mathNodes('```math extra info\nx\n```').length, 1);
});

test('围栏的空公式与 `$$$$` 处境不同 —— 一处有意的形态差异', () => {
  // `$$$$` 不产节点：它出现在**段落流**里，是在猜用户意图（`$$` 是很容易
  //   手滑打出来的东西，比如写"价格是 $$20"），宁可不认。
  // ```math 的空内容产一个空源码的显示公式：围栏是**明确的块级语法**，
  //   作者说了"这里是一个公式块"，那就把结构留住。
  const fenced = mathNodes('```math\n```');
  assert.equal(fenced.length, 1);
  assert.equal(fenced[0]!.attrs[MATH_SOURCE_ATTR], '');

  assert.equal(mathNodes('$$$$').length, 0);
});

// ---------------------------------------------------------------------------
// 6. 代码里不认（免费的性质，必须钉住 —— 重构最容易无声弄丢它）
// ---------------------------------------------------------------------------

test('行内代码里的 $ 不认（反引号扫描器在遇到反引号那一位就把整段吃了）', () => {
  assert.equal(mathNodes('`$x$`').length, 0);
  assert.equal(flattenText(tree('`$x$`')), '$x$', '内容该原样作为代码文本');
  assert.equal(tags('`$x$`', 'code').length, 1);
});

test('围栏代码块里的 $ 不认', () => {
  assert.equal(mathNodes('```\n$x$ 与 $$y$$\n```').length, 0);
  assert.equal(tags('```\n$x$ 与 $$y$$\n```', 'pre').length, 1);
});

test('缩进代码块里的 $$ 不认', () => {
  assert.equal(mathNodes('    $$x$$').length, 0);
});

// ---------------------------------------------------------------------------
// 7. 落在别的结构里
// ---------------------------------------------------------------------------

test('链接标签里的公式不崩 —— inline rule 必须推进 state.pos', () => {
  // ⚠️ 这条曾经真的抛过：
  //     Error: inline rule didn't increment state.pos
  //   起因是把 `state.pos = pos + 1` 写在了 `if (!silent)` **里面**，
  //   而 link 规则在解析标签时会拿 `silent = true` 再调一次。见 syntax.ts 文件头。
  const source = '[$x$](https://example.com)';

  const links = tags(source, 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0]!.attrs.href, 'https://example.com');
  assert.equal(mathNodes(source).length, 1, '标签里的公式该被认出来');
});

test('链接标签**整体**是一个公式时不崩（标签开头就是 $ 的那种写法）', () => {
  // `start > 0` 那一半守卫正是为这里写的：标签内容是**另起一次** inline 解析，
  // 源串的开头就是 `$`，不该被"前一位是 $"的判据误伤。
  const source = '[$x^2$](https://example.com)';
  assert.equal(tags(source, 'a').length, 1);
  assert.equal(mathNodes(source).length, 1);
});

test('图片 alt 里的公式：alt 取公式的**源码文本**（降级为可读源码在 alt 上也成立）', () => {
  const source = '![$x^2$](a.png)';
  const images = tags(source, 'img');

  assert.equal(images.length, 1);
  assert.equal(images[0]!.attrs.alt, 'x^2');
  // ⚠️ 树里**没有**公式节点：`altText` 把行内子树压成了纯文本。
  // 这不是缺陷，正是"alt 只能是文本"这条 HTML 约束的体现。
  assert.equal(mathNodes(source).length, 0);
});

test('标题里的公式：可见文本是源码，锚点照常生成', () => {
  const source = '# 关于 $E = mc^2$ 的说明';

  const headings = tags(source, 'h1');
  assert.equal(headings.length, 1);
  assert.equal(mathNodes(source).length, 1);
  // 标题文本里出现的是**源码** `E = mc^2`（公式没有 JS 时的兜底可见内容），
  // 于是锚点也按它算 —— 这条记录了这个设计的连带效果。
  assert.equal(flattenText(headings), '关于 E = mc^2 的说明');
  assert.ok(headings[0]!.attrs.id, '标题仍该有锚点 id');
});

// ---------------------------------------------------------------------------
// 8. 节点形态：mathElement / readMath / displaySource
// ---------------------------------------------------------------------------

test('mathElement：行内是 span、显示是 div；属性按**字母序**；文本子节点等于源码', () => {
  const inline = mathElement('x', false);
  assert.equal(inline.tag, 'span');
  assert.deepEqual(
    Object.keys(inline.attrs),
    [MATH_SOURCE_ATTR, MATH_ATTR],
    '属性顺序必须稳定 —— html.ts 与 mount.ts 都按 Object.entries 的顺序落字节 / 落 DOM',
  );
  assert.equal(inline.children.length, 1);
  assert.equal(flattenText([inline]), 'x');

  const display = mathElement('y', true);
  assert.equal(display.tag, 'div');
  assert.deepEqual(Object.keys(display.attrs), [MATH_BLOCK_ATTR, MATH_SOURCE_ATTR, MATH_ATTR]);
  assert.equal(flattenText([display]), 'y');
});

test('mathElement：空源码也能造（不是错误 —— 空围栏那条路会走到）', () => {
  assert.equal(mathElement('', true).attrs[MATH_SOURCE_ATTR], '');
  assert.equal(flattenText([mathElement('', true)]), '');
});

test('readMath：从节点读回源码与形态', () => {
  assert.deepEqual(readMath(mathElement('x^2', false)), { source: 'x^2', displayMode: false });
  assert.deepEqual(readMath(mathElement('a + b', true)), { source: 'a + b', displayMode: true });
});

test('readMath：不是公式节点就返回 null', () => {
  assert.equal(readMath(text('x')), null);
  assert.equal(readMath(element('p')), null);
  assert.equal(readMath(element('span', { [MATH_ATTR]: '不认识的形态' })), null);
  assert.equal(
    readMath(element('span', { [MATH_SOURCE_ATTR]: 'x' })),
    null,
    '只有 data-latex 没有 data-math，判不出形态，就不算公式节点',
  );
});

test('readMath：属性不在时退回可见文本（手造 / 组合出来的树可能只有其中一样）', () => {
  const onlyText = element('span', { [MATH_ATTR]: MATH_INLINE_VALUE }, [text('x^2')]);

  assert.deepEqual(readMath(onlyText), { source: 'x^2', displayMode: false });
});

test('readMath：属性与文本不一致时**属性优先**（属性是渲染器的输入）', () => {
  const conflict = element(
    'span',
    { [MATH_ATTR]: MATH_INLINE_VALUE, [MATH_SOURCE_ATTR]: '来自属性' },
    [text('来自文本')],
  );

  assert.deepEqual(readMath(conflict), { source: '来自属性', displayMode: false });
});

test('displaySource：只 trim 首尾，内部空白原样', () => {
  assert.equal(displaySource('  x  '), 'x');
  assert.equal(displaySource('\nx\n'), 'x');
  assert.equal(displaySource('a  b'), 'a  b');
  assert.equal(displaySource('\n  a  \n  b  \n'), 'a  \n  b');
  assert.equal(displaySource('   '), '');
});

test('MATH_FENCE_LANGUAGE 与块属性取值都是约定的字面量（改了要一起改文档与 CSS）', () => {
  assert.equal(MATH_FENCE_LANGUAGE, 'math');
  assert.equal(MATH_BLOCK_VALUE, 'math');
  assert.equal(MATH_INLINE_VALUE, 'inline');
  assert.equal(MATH_DISPLAY_VALUE, 'display');
});

// ---------------------------------------------------------------------------
// 9. 序列化：落成 HTML 的样子
// ---------------------------------------------------------------------------

test('序列化行内公式：属性按字母序，源码里的特殊字符被转义', () => {
  const out = html('$x < y$');

  assert.equal(out, '<p><span data-latex="x &lt; y" data-math="inline">x &lt; y</span></p>\n');
  assert.ok(out.indexOf('data-latex') < out.indexOf('data-math'), '属性该按字母序');
});

test('序列化显示公式：div 上 data-block < data-latex < data-math', () => {
  assert.equal(html('$$a+b$$'), '<div data-block="math" data-latex="a+b" data-math="display">a+b</div>\n');
});

// ---------------------------------------------------------------------------
// 10. ⭐ 公式是恒开能力 —— 两份规范语料全跑一遍，证明它一条都没误触发
// ---------------------------------------------------------------------------

test('公式恒开，但两份规范语料里**一条都没被误触发**（门禁账本不受它影响）', () => {
  // 为什么要有这条：公式规则是**无条件注册**的，而 `SpecProfile` 里**没有**
  // 它的开关。也就是说那两份语料是"带着公式能力"跑完整套对拍的。
  // 这个结论如果只写在注释里，就没有人能验证它 —— 所以这里真跑一遍。
  //
  // 为什么不只跑"含 $ 的用例"：那样就依赖了"只有含 $ 才可能触发"这个论证。
  // 全量跑不依赖任何论证，规则万一在非 $ 位置误返回 true 也能抓到。
  // 成本可接受：1324 个用例 + 遍历检查约 20ms。
  // ⚠️ 本文件在 `src/math/` 下，语料在包根的 `spec/` —— 所以要退两级。
  const corpora = [
    ['commonmark-0.31.2', '../../spec/commonmark-0.31.2.json'],
    ['gfm-0.29', '../../spec/gfm-0.29.json'],
  ] as const;

  let dollarCases = 0;
  const triggered: string[] = [];

  for (const [name, relative] of corpora) {
    const file = fileURLToPath(new URL(relative, import.meta.url));
    const examples = JSON.parse(readFileSync(file, 'utf8')) as ReadonlyArray<{
      readonly example: number;
      readonly markdown: string;
    }>;

    for (const example of examples) {
      if (example.markdown.includes('$')) {
        dollarCases += 1;
      }
      const found = findAll(renderDocument(example.markdown).nodes, (node) => MATH_ATTR in node.attrs);
      if (found.length > 0) {
        triggered.push(`${name} #${example.example}`);
      }
    }
  }

  assert.deepEqual(triggered, [], '公式在规范用例上被触发了 —— 两份门禁的账本必须重新核对');

  // 实测记录（语料是 hash 锁定的，不会漂）：11 条用例的**源码**里含 `$`，
  // 但没有一条构成合法的公式定界符（反斜杠转义列表、围栏 info、PHP 代码片段等）。
  // 这个数变了就说明语料更新了 —— 那时要连同门禁账本一起看。
  assert.equal(dollarCases, 11, '含 $ 的用例数变了：语料更新了，去核对两份门禁的账本');
});

test('渲染是纯函数：同一份带公式的源两次渲染得到完全相同的树', () => {
  const source = ['公式 $x$ 与 $$y$$ 与', '', '```math', 'z', '```', '', '还有脚注[^1]。', '', '[^1]: 定义里也有 $w$。'].join('\n');

  assert.deepEqual(tree(source), tree(source));
});

// ---------------------------------------------------------------------------
// 11. 与另外三处扩展共存
// ---------------------------------------------------------------------------

test('公式与另外三处扩展共存（脚注是**另一处** markdown-it 规则插件）', () => {
  const source = [
    '> [!NOTE]',
    '> 提示里有个公式 $a$，还有一个脚注[^1]。',
    '',
    '- [x] 任务里也有 $b$',
    '',
    '$$c$$',
    '',
    '[^1]: 脚注定义里还有 $d$。',
  ].join('\n');

  assert.equal(mathNodes(source).length, 4, '四个公式（提示框里、任务里、块级、脚注定义里）都该被认出来');

  // 脚注的 core 规则没被公式插件挤掉 —— 两个 markdown-it 规则插件互不干涉
  assert.equal(
    findAll(tree(source), (node) => FOOTNOTE_SECTION_ATTR in node.attrs).length,
    1,
    '脚注区该在',
  );
});

// ---------------------------------------------------------------------------
// 12. 编辑态的那条入口：`scanInlineMathAt` / `findInlineMath`
// ---------------------------------------------------------------------------
//
// 阅读态由 markdown-it 的 tokenizer 自己走位，编辑态走 `findInlineMath`。
// 走位有两份（tokenizer 是上游的，改不了），但**边界判据只有一份** ——
// 这一节就是那一份的判据，其中**跨实现对拍**那一条是它最硬的牙口：
// 拿真 markdown-it + `mathPlugin` 的 token 流当参考实现（工作约定 14）。

/**
 * markdown-it 认出来的行内公式**原文**（把 token 的 `content` 还原成 `$…$`）。
 *
 * 单独写一个走 token 流的函数而不是复用 `renderDocument`：渲染树里
 * 行内公式与显示公式都被换成了 `span` / `div`，**分不出**原先是哪一边的 token，
 * 而这里要对的正是"哪几个区间被认成了行内公式"。
 */
function markdownItMathTexts(source: string): string[] {
  interface InlineToken {
    readonly type: string;
    readonly content: string;
    readonly children: readonly InlineToken[] | null;
  }
  const md = new MarkdownIt({ html: false });
  mathPlugin(md);

  const out: string[] = [];
  const walk = (list: readonly InlineToken[]): void => {
    for (const token of list) {
      if (token.type === 'math_inline') {
        out.push(`$${token.content}$`);
      }
      if (token.children !== null && token.children !== undefined) {
        walk(token.children);
      }
    }
  };
  walk(md.parse(source, {}) as unknown as readonly InlineToken[]);
  return out;
}

/** 交回**原文**而不是区间 —— 对拍时区间少算一位是看不出来的。 */
function scannedTexts(source: string, range?: MathRange): string[] {
  const window = range ?? { from: 0, to: source.length };
  return findInlineMath(source, window).map((item) => source.slice(item.from, item.to));
}

test('⭐ 与真 markdown-it 对拍：同一批源码，两边认出来的公式原文逐条相同', () => {
  // 语料**刻意只放正文流**：不含行内代码 / 链接目的地 / 批注 / 图片 alt ——
  // 那些地方两边的口径**本来就该不同**（树负责挡，见下一条用例）。
  const corpus = [
    '行内 $E = mc^2$ 结束',
    '$x$',
    '$ x$', // 开定界符后是空白 → 不认
    '$x $', // 闭定界符前是空白 → 不认
    '$x$2', // 闭定界符后是数字 → 不认
    '$x$ 2',
    'a$$x$$b', // 行内不认显示模式
    '$$x$$', // 行首 → 块级
    '$', // 太短
    '$$', // 太短且是显示模式开头
    '$$$x$$$',
    '(x)', // 圆括号不是公式定界符
    '$x$ 与 $y$ 与 $z$',
    '$a\\$b$', // 公式里有个字面美元号
    '$a\\$', // 收尾被 `\$` 吃掉 → 不认
    '\\$x$', // 开头那个 `$` 被转义 → 不认
    '\\\\$x$', // `\\` 是转义后的反斜杠 → 公式成立
    '\\\\\\$x$', // 奇数个反斜杠 → 那个 `$` 仍被转义 → 不认
    '价格 $5 到 $10 不等',
    '当 $x > 0$ 时',
    '`x` $y$',
    '多行第一段 $a$\n\n多行第二段 $b$',
    '$$\nx\n$$',
    '文字\n$$y$$',
    '$a$\\*\\*$b$',
    '$\\alpha\\beta$',
    '$x', // 没闭合
    'a$ b$c',
  ];

  for (const source of corpus) {
    assert.deepEqual(
      scannedTexts(source),
      markdownItMathTexts(source),
      `${JSON.stringify(source)}：扫描器与 markdown-it 的口径分叉了 —— 走位有两份，判据只能有一份`,
    );
  }
});

test('⚠️ 公开的偏离：正文流之外，裸扫描器会**多认** —— 那是树要挡的活', () => {
  // 这一条**不是**在给缺口开脱，是把分工钉住：`findInlineMath` 只认 `$` 与反斜杠，
  // 它不知道"这一段是行内代码"。谁补上？`md-editor` 的 `MATH_BLOCKED_NODES`。
  // 没有这条用例的话，将来有人会来这里"顺手把代码块也判掉" ——
  // 那就在源码上重写一遍解析器，而且一定漏。
  //
  // 对拍的**另一头是渲染树**，不是 token 流。这两者不是一回事，图片那一行就是证据：
  // markdown-it 的 tokenizer **确实**在 alt 里认出了一个 `math_inline`
  // （所以 `markdownItMathTexts` 那里两边是**一致**的），但渲染树里没有公式节点 ——
  // alt 被压成了一串纯文本（实测：`![$x$](a.png)` 的 alt 是 `x`，两个 `$` 消失）。
  // 编辑态要跟的是**用户看得见的那一边**，也就是渲染树。
  const divergences: readonly (readonly [string, number, number])[] = [
    // 源码 / 裸扫描器认出几个 / 渲染树里有几个行内公式
    ['`$x$` 与 $y$', 2, 1],
    ['[$x$](b$c$d)', 2, 1],
    ['![$x$](a.png)', 1, 0],
    ['<!-- $x$ --> 正文', 1, 0],
  ];

  for (const [source, scanned, rendered] of divergences) {
    const inline = findAll(
      tree(source),
      (node) => node.attrs[MATH_ATTR] === MATH_INLINE_VALUE,
    ).length;
    assert.equal(scannedTexts(source).length, scanned, `${JSON.stringify(source)}：裸扫描器的行为变了`);
    assert.equal(inline, rendered, `${JSON.stringify(source)}：渲染树里的行内公式数变了`);
    assert.ok(
      rendered < scanned,
      `${JSON.stringify(source)}：两边一样多了 —— 那说明 markdown-it 或本扫描器的口径变了，` +
        '`MATH_BLOCKED_NODES` 那张表要重新核',
    );
  }
});

test('边界表：`scanInlineMathAt` 逐条（交回**闭定界符的下标**）', () => {
  const src = 'x $a$ y';
  //             0 1 2 3 4
  assert.equal(scanInlineMathAt(src, 2, src.length), 4, '闭定界符在 4');
  assert.equal(scanInlineMathAt(src, 0, src.length), null, '`x` 不是定界符');
  assert.equal(scanInlineMathAt(src, src.length, src.length), null, '越界');
  assert.equal(scanInlineMathAt('$a', 0, 2), null, '没闭合');
  assert.equal(scanInlineMathAt('$a$', 0, 3), 2, '最短形态');
  assert.equal(scanInlineMathAt('$$', 0, 2), null, '太短');
  assert.equal(scanInlineMathAt('$$a$$', 1, 5), null, '前一位是 `$`');
});

test('窗口裁剪：`to` 收窄会让闭定界符落在窗外 → 不认（**不假装认识整篇**）', () => {
  const src = 'x $a$ y';
  assert.deepEqual(findInlineMath(src, { from: 0, to: src.length }), [{ from: 2, to: 5 }]);
  assert.deepEqual(findInlineMath(src, { from: 0, to: 4 }), [], '闭定界符在 `to` 之外');
  assert.deepEqual(findInlineMath(src, { from: 3, to: src.length }), [], '窗口从内容里开始');
});

test('⚠️ 逐行扫与整篇扫**结果相同** —— 编辑态按行切窗就是靠这条', () => {
  // 不跨行是 `scanInlineMathAt` 免费给出的性质，而它是"只扫视口那几行"
  // 这一步的**前提**。丢了它，视口边缘的公式会时有时无（而且不报错）。
  const source = ['第一行 $a$ 与 $b$', '第二行 $c$', '', '```', '$d$', '```', '末行 $e$ 收尾'].join('\n');

  const whole = scannedTexts(source);

  const byLine: string[] = [];
  let start = 0;
  while (start <= source.length) {
    const index = source.indexOf('\n', start);
    const end = index === -1 ? source.length : index;
    byLine.push(...scannedTexts(source, { from: start, to: end }));
    if (index === -1) {
      break;
    }
    start = index + 1;
  }

  assert.deepEqual(byLine, whole);
  // 前置自检：语料里真的有好几个公式，否则上面那条是空转
  assert.ok(whole.length >= 4, `夹具里只有 ${String(whole.length)} 个公式，够不着"按行切窗"这条`);
});

test('`\\` 成对消费的三种写法（这一条挡的是"只认 `\\$`"的窄实现）', () => {
  assert.deepEqual(scannedTexts('\\$x$'), [], '`\\$` 是字面美元号');
  assert.deepEqual(scannedTexts('\\\\$x$'), ['$x$'], '`\\\\` 是转义后的反斜杠，公式成立');
  assert.deepEqual(scannedTexts('$a\\$$'), ['$a\\$$'], '公式**内部**的 `\\$` 是内容');
});

test('夹具自检：扫描器在**没有**公式的源码上一条都不给', () => {
  // 少了这一半，"多认"那一类错会在上面每条用例里都看不出来。
  for (const source of ['普通一段文字', '', '# 没有公式', '价格 5 到 10 不等', '$5', 'a\\$b']) {
    assert.deepEqual(scannedTexts(source), [], `${JSON.stringify(source)} 被认出了公式`);
  }
});

// ---------------------------------------------------------------------------
// 9. 块级扫描器 `findBlockMath` —— 编辑态的第二来源
// ---------------------------------------------------------------------------

/**
 * 全文窗口下扫出来的**行区间**（`起行-止行（不含）`）。
 *
 * 用行区间而不是偏移：真 markdown-it 那边能拿到的也是 `token.map`
 * （同样是行区间），两边的**可比量**只有它。偏移少算一位在行区间上看不出来 ——
 * 所以下面另有一条**内容**对拍，两条一起才算钉住。
 */
function scannedBlockSpans(
  source: string,
  range?: MathRange,
  contentStartOf?: LineContentResolver,
): string[] {
  const window = range ?? { from: 0, to: source.length };
  return findBlockMath(source, window, contentStartOf).map((item) => {
    const first = source.slice(0, item.from).split('\n').length - 1;
    const last = source.slice(0, item.to).split('\n').length - 1;
    return `${String(first)}-${String(last + 1)}`;
  });
}

/** 真 markdown-it + `mathPlugin` 认出来的块级公式的 `token.map`。 */
function markdownItBlockSpans(source: string): string[] {
  interface BlockToken {
    readonly type: string;
    readonly map: readonly [number, number] | null;
  }
  const md = new MarkdownIt({ html: false });
  mathPlugin(md);
  return (md.parse(source, {}) as unknown as readonly BlockToken[])
    .filter((token) => token.type === 'math_block' && token.map !== null)
    .map((token) => `${String(token.map![0])}-${String(token.map![1])}`);
}

/** 全文渲染出来的显示公式源码，按文档顺序。 */
function displayedLatex(source: string): string[] {
  return findAll(tree(source), (node) => node.attrs[MATH_ATTR] === MATH_DISPLAY_VALUE).map(
    (node) => node.attrs[MATH_SOURCE_ATTR] ?? '',
  );
}

/** 全文里该被认出来的块级公式的**源码片段**（不含定界符外的空白）。 */
const BLOCK_CORPUS: readonly string[] = [
  '$$x$$',
  '$$\nx\n$$',
  '$$\nx$$',
  '$$x$$\n',
  'a\n$$b$$',
  '$$a$$\n$$b$$',
  '$$a$$$$',
  '$$\nx\ny\n$$',
  '$$$$',
  '$$',
  '$$$$$$',
  '$$\n`c`\n$$',
  '$$\nInline $y$ inside\n$$',
  '$$\n$$x$$\n$$',
  '$$a$$\nb\n$$c$$',
  'a\n\n$$b$$',
  '$$a$$   ',
  '$$\n- item\n$$',
  '$$\n> q\n$$',
  '$$a$$ ```\n$$b$$',
  '  $$x$$',
  '   $$x$$',
  '  $$\n  x\n  $$',
  '$$\n  x\n  $$',
  '$$\n    x\n$$',
  '$$\n\tx\n$$',
  '$$\nx$$  ',
  '  \n$$x$$',
  '## h\n$$x$$',
  'text $$inline$$ more\n$$block$$',
  'text\n\n$$x$$\n\ntext',
  '$$\nx\n$$\n$$y$$',
  '$$\n```\ncode\n```\n$$',
  '$$\n<!-- c -->\n$$',
  '<!--\n$$x$$\n-->',
  'a\n\n\n$$b$$',
  '$$a$$ tail',
  '$$a$$b',
  'x $$a$$',
  '$$\n\nx\n$$',
  '$$\n\n$$',
  '$$a$$\n\n$$b$$',
  '    $$x$$',
  '\t$$x$$',
  '`$$x$$`',
  '<!-- $$x$$ -->',
  '$$$$ \n$$',
  '$$\n x\n$$',
  // ⚠️ 行首**只有一个** `$` 的这一族 —— 上面那条对拍用例原先一条都没有，
  // 于是"丢掉第二位判据"那处突变**全绿逃逸**（突变验证 26 处里唯一一处）。
  // 三条各覆盖一种收尾方式：单行 / 换行起块 / 本行就有 `$$` 但不是行首。
  '$x$$$',
  '$x$\n$$y$$',
  '$5$ 和 $$10$$',
];

test('块级 `$$…$$`：四种形态认到的**行区间**（单行 / 多行 / 连续 / 带缩进）', () => {
  assert.deepEqual(scannedBlockSpans('$$x$$'), ['0-1']);
  assert.deepEqual(scannedBlockSpans('$$\nx\n$$'), ['0-3']);
  assert.deepEqual(scannedBlockSpans('$$\nx$$'), ['0-2']);
  assert.deepEqual(scannedBlockSpans('$$a$$\n$$b$$'), ['0-1', '1-2'], '两条相邻，不是一条');
  assert.deepEqual(scannedBlockSpans('$$a$$\nb\n$$c$$'), ['0-1', '2-3']);
  assert.deepEqual(scannedBlockSpans('  $$x$$'), ['0-1'], '缩进 < 4 仍成立');
  assert.deepEqual(scannedBlockSpans('$$\n  x\n  $$'), ['0-3'], '续行缩进不影响');
  assert.deepEqual(scannedBlockSpans('$$\n x\n$$'), ['0-3']);
  // ⚠️ **行首只有一个 `$`** —— 那是**行内**公式的开头，不是块级的。丢掉这半截判据
  // 之后扫描器会把这一行当成块级公式的**开**头，于是往后找收尾，把下面那行也吞进来。
  // 这两条是突变验证逼出来的（穷举差分探针：`{$, x, \n}` 上长度 ≤ 9 的 29523 条语料，
  // 两版有 985 条差异，最短的一格就是下面第一行）—— 见工作约定 22。
  assert.deepEqual(scannedBlockSpans('$x$$$'), [], '行首只有一个 `$` 不是块级（最短区分格）');
  assert.deepEqual(
    scannedBlockSpans('$x$\n$$y$$'),
    ['1-2'],
    '上一行是行内公式，块级只从**下一行**那一对 `$$` 起',
  );
  assert.deepEqual(
    scannedBlockSpans('$5$ 和 $$10$$'),
    [],
    '行首的 `$5$` 不是块级 —— 这一行**整行**都不该被认',
  );
});

test('块级 `$$…$$` 不认的情形（每一条都对着一种会**吃掉内容**的写法）', () => {
  // 空行：`mathBlockRule` 见到就整体放弃
  assert.deepEqual(scannedBlockSpans('$$\n\nx\n$$'), []);
  assert.deepEqual(scannedBlockSpans('$$\n\n$$'), []);
  // 未闭合
  assert.deepEqual(scannedBlockSpans('$$\nx'), []);
  assert.deepEqual(scannedBlockSpans('$$\n'), []);
  // 空内容
  assert.deepEqual(scannedBlockSpans('$$$$'), []);
  assert.deepEqual(scannedBlockSpans('$$'), []);
  // 单行形态要求**整行以 `$$` 收尾**
  assert.deepEqual(scannedBlockSpans('$$a$$ tail'), []);
  assert.deepEqual(scannedBlockSpans('$$a$$b'), []);
  // 不在行首
  assert.deepEqual(scannedBlockSpans('x $$a$$'), []);
  assert.deepEqual(scannedBlockSpans('`$$x$$`'), []);
  assert.deepEqual(scannedBlockSpans('<!-- $$x$$ -->'), []);
  // 缩进 ≥ 4 列留给缩进代码块（制表符按 4 的倍数展开）
  assert.deepEqual(scannedBlockSpans('    $$x$$'), []);
  assert.deepEqual(scannedBlockSpans('\t$$x$$'), []);
  // 前置自检：这些源码里**一个 `$$` 都没有**时上面有一半是空转
  assert.ok(BLOCK_CORPUS.filter((s) => s.includes('$$')).length > 20, '语料被砍了');
});

test('⭐ 与真 markdown-it 对拍：同一批语料，两边的**行区间**逐条相同', () => {
  // 参考实现是 `math_block` token 的 `map`（工作约定 14）。语料**刻意不含**两类：
  // 围栏代码块里的 `$$`（扫描器多认，由 `md-editor` 的禁区表挡）与
  // 引用 / 列表里的 `$$`（扫描器少认，见下面那条偏离用例）。
  for (const source of BLOCK_CORPUS) {
    assert.deepEqual(
      scannedBlockSpans(source),
      markdownItBlockSpans(source),
      `${JSON.stringify(source)}：块级扫描器与 markdown-it 的口径分叉了`,
    );
  }
});

test('⭐ 更强的对拍：把扫描器交出的那一段**单独渲染**，得到的公式与全文渲染逐条相同', () => {
  // 这条问的是 widget 真正需要的性质：编辑态会把这段源码喂给 `renderDocument`
  // （`port.ts` 的围栏 / 公式那一档），所以"单独渲染这段"必须与"全文渲染"一致 ——
  // 否则编辑态画出来的公式与阅读态**不是同一个**，而两边都不报错。
  for (const source of BLOCK_CORPUS) {
    const expected = displayedLatex(source);
    const actual = findBlockMath(source, { from: 0, to: source.length }).flatMap((range) =>
      displayedLatex(source.slice(range.from, range.to)),
    );
    assert.deepEqual(actual, expected, `${JSON.stringify(source)}：单独渲染那一段得到的公式不一样`);
  }
});

test('⚠️ 公开的偏离：块级前缀被剥掉才成立的写法，扫描器**不认**（保守，不丢内容）', () => {
  // 阅读态在块解析时就剥掉了 `>` 与列表前缀，而扫描器只看源码那一行的行首 ——
  // 要认它们就得在源码上再写一遍块解析器（嵌套引用 / 懒惰续行 / 制表符）。
  // 编辑态跟着扫描器走：这几行**照旧显示源码**，可读可编辑，一个字都不丢。
  //
  // ⚠️ 这条钉的是**不注入** `contentStartOf` 时的行为。编辑态永远注入
  // （见下面那一节），所以这一列只在"单独调这个函数"时见得到。
  const prefixShapes = ['> $$x$$', '- $$x$$', '1. $$x$$', '> $$\n> x\n> $$'];
  for (const source of prefixShapes) {
    assert.equal(markdownItBlockSpans(source).length, 1, `${JSON.stringify(source)}：阅读态不再认它了`);
    assert.deepEqual(scannedBlockSpans(source), [], `${JSON.stringify(source)}：扫描器口径变了 —— 本仓的偏离表要重写`);
    assert.equal(displayedLatex(source).length, 1, '前置自检：阅读态那边真的画了公式');
  }
});

// ---------------------------------------------------------------------------
// 9b. 注入"这一行的内容起点"（`contentStartOf`）—— 编辑态走的就是这条路
// ---------------------------------------------------------------------------

/**
 * 一个**桩**注入器：剥掉行首连续的 `>` 与空白。
 *
 * 刻意只做引用标记，不做列表标记 —— 真实现（`md-editor` 的 `prefix.ts`）还要
 * 问语法树（块起点 / 懒惰续行 / 制表符），那些在那边有自己的用例。
 * 这里只钉**本文件这一侧的契约**：注入器被问到了吗、`null` 怎么处理、
 * 续行问不问。
 */
function stripQuotePrefix(source: string): LineContentResolver {
  return (lineStart: number, lineEnd: number): number | null => {
    let pos = lineStart;
    for (;;) {
      while (pos < lineEnd) {
        const ch = source[pos];
        if (ch !== ' ' && ch !== '\t') {
          break;
        }
        pos += 1;
      }
      if (source[pos] !== '>') {
        return pos;
      }
      pos += 1;
    }
  };
}

test('注入之后：`> $$x$$` 认出来了，行区间与真 markdown-it 一致', () => {
  const source = '> $$x$$\n';
  assert.deepEqual(scannedBlockSpans(source), [], '前置：不注入时不认（上面那条偏离）');
  assert.deepEqual(scannedBlockSpans(source, undefined, stripQuotePrefix(source)), ['0-1']);
  assert.deepEqual(markdownItBlockSpans(source), ['0-1'], '与参考实现对上了');
});

test('注入器说 `null` ⇒ **这一行**跳过（不是整篇放弃）', () => {
  const source = '> $$x$$\n\n$$y$$\n';
  // 第一行说 null，第二行照常扫 ⇒ 只剩顶层那一条。
  const resolver: LineContentResolver = (lineStart, lineEnd) =>
    lineStart === 0 ? null : stripQuotePrefix(source)(lineStart, lineEnd);
  assert.deepEqual(scannedBlockSpans(source, undefined, resolver), ['2-3']);
});

test('续行也问注入器：只有 `>` 的那一行剥完是空的 ⇒ 空行即弃', () => {
  const source = '> $$x\n>\n> y$$\n';
  assert.deepEqual(scannedBlockSpans(source, undefined, stripQuotePrefix(source)), []);
  assert.deepEqual(markdownItBlockSpans(source), [], '与参考实现对上了');
  // 对照：没有那个空行时它是**一条**公式（否则上面那条是空操作）。
  const tight = '> $$x\n> y$$\n';
  assert.deepEqual(scannedBlockSpans(tight, undefined, stripQuotePrefix(tight)), ['0-2']);
  assert.deepEqual(markdownItBlockSpans(tight), ['0-2']);
});

test('续行的注入器说 `null` ⇒ 退回行首（懒惰续行**仍然在公式里**）', () => {
  // `> $$x\ny$$`：第二行没有 `>`，阅读态**照样**把它算进公式（`mathBlockRule`
  // 的循环按 `endLine` 走，而引用的 `endLine` 含懒惰续行）—— 实测 `["x\ny"]`。
  // 所以续行那一档 `null` 的含义是"这一行没有前缀可剥"，不是"整块作废"。
  const source = '> $$x\ny$$\n';
  const resolver: LineContentResolver = (lineStart, lineEnd) =>
    lineStart === 0 ? stripQuotePrefix(source)(lineStart, lineEnd) : null;
  assert.deepEqual(scannedBlockSpans(source, undefined, resolver), ['0-2']);
  assert.deepEqual(markdownItBlockSpans(source), ['0-2'], '与参考实现对上了');
  assert.deepEqual(displayedLatex(source), ['x\ny'], '前置：阅读态确实是一条公式');
});

test('⚠️ 公开的偏离（反向）：围栏 / 缩进代码块里的 `$$`，扫描器**多认**', () => {
  // 多认的后果比少认严重得多：`block-replace` 会把整段**藏掉**。
  // 所以这不是"顺手加的保险"，是链路里必需的一环 —— `md-editor` 的
  // `MATH_BLOCK_BLOCKED_NODES` 拿语法树把这两种挡住（那一条用例在
  // `packages/md-editor/src/plan.test.ts`）。
  assert.deepEqual(scannedBlockSpans('```\n$$x$$\n```'), ['1-2'], '裸扫描器确实认了它');
  assert.deepEqual(markdownItBlockSpans('```\n$$x$$\n```'), [], '阅读态不认');
  assert.deepEqual(scannedBlockSpans('    $$x$$'), [], '缩进代码块由缩进判据挡住，不靠禁区表');
});

test('窗口语义：视口落在块**中间**时照样交回整条（不然滚动时公式会闪）', () => {
  const source = 'pre\n$$\nA = 1\nB = 2\n$$\npost';
  //                       ^4   ^5      ^8   ^12  ^16
  const whole = scannedBlockSpans(source);
  assert.deepEqual(whole, ['1-5']);

  // ⚠️ 这一条是 `safeScanStart` 存在的**唯一理由**：窗口从块中间那几行开始，
  // 开 `$$` 在窗口之外。不做回溯的话这里交回空数组 —— 症状是滚动时公式
  // 一会儿画出来一会儿塌回源码，不报错。
  assert.deepEqual(scannedBlockSpans(source, { from: 9, to: 16 }), ['1-5']);
  assert.deepEqual(scannedBlockSpans(source, { from: 17, to: 20 }), ['1-5'], '窗口在收尾行之后仍相交');
  // 窗口完全在块**之前** → 不给
  assert.deepEqual(scannedBlockSpans(source, { from: 0, to: 4 }), []);
  // 空窗口
  assert.deepEqual(scannedBlockSpans(source, { from: 9, to: 9 }), []);
});

test('窗口语义：块可以**越过** `to`（与行内那条"裁剪"相反）', () => {
  const source = '$$\nx\n$$';
  assert.deepEqual(scannedBlockSpans(source, { from: 0, to: 3 }), ['0-3'], '`to` 落在块中间');
  assert.deepEqual(scannedBlockSpans(source, { from: 0, to: 1 }), ['0-3']);
});

test('CRLF 文档：`\\r` 不参与行边界（编辑态是 LF-only，但扫描器不该被它弄坏）', () => {
  assert.deepEqual(scannedBlockSpans('$$\r\nx\r\n$$'), ['0-3']);
  assert.deepEqual(scannedBlockSpans('$$x$$\r\n'), ['0-1']);
});

test('夹具自检：`findBlockMath` 在**没有**块级公式的源码上一条都不给', () => {
  for (const source of ['普通一段文字', '', '# 没有公式', '$x$ 行内', '价格 $5 到 $10 不等', 'a\\$b']) {
    assert.deepEqual(scannedBlockSpans(source), [], `${JSON.stringify(source)} 被认出了块级公式`);
  }
});
