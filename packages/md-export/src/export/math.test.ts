/**
 * TeX → Typst 数学转换的用例。
 *
 * ## 这一套管什么、不管什么
 *
 * **管**：scanner 的分派是否正确、每条分支落到哪张表、认不出来时是不是**整条**
 * 降级、"已知偏离"是不是真的按注释说的那样走。
 *
 * **不管**：产物在真 Typst 里能不能编译。那是 `typst-facts.json` 的事 ——
 * 表里的每个**值**都由 `tools/probe-typst.py` 拿真二进制跑过一遍，
 * `facts.test.ts` 拿清单逐条对账。两套配合起来才完整：这里保证"键找到了自己的值"，
 * 那边保证"这个值 Typst 认识"。只做前一半的话，把 `\alpha` 映射成 `lpha`
 * 也会全绿。
 *
 * ## 判据为什么是"成对"的
 *
 * 转换错了有两种表现，两种都得能抓：
 *
 * 1. **映射错** —— 键落到了错的值上（`\cap` → `sect`，实测 `unknown variable`）；
 * 2. **静默吃掉** —— 认不出的命令被当成空气，产物少了东西还编译得过。
 *
 * 所以每条"能转"的用例都断言 `degraded` 为空（第 1 种），每条"降级"的用例都
 * 断言 `typst === ''` 且 `degraded` 点名了那个命令（第 2 种）。**只断言产物**
 * 会让"整条降级成空串"和"转换成功但恰好产出空串"混在一起 —— 那是两种状态。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  convertTexMath,
  GREEK_UPPER,
  MATH_ANNOTATED,
  MATH_BINARY,
  MATH_BLACKBOARD,
  MATH_DROPPED,
  MATH_KNOWN_DEVIATIONS,
  MATH_OP,
  MATH_PHANTOM,
  MATH_SPACING,
  MATH_SYMBOLS,
  MATH_TEXTUAL,
  MATH_UNARY,
} from './math.ts';

/** 转换成功时的产物。**降级会当场红** —— 免得"空串"被当成"转换成功"。 */
function ok(tex: string): string {
  const result = convertTexMath(tex);
  assert.deepEqual(
    result.degraded,
    [],
    `${JSON.stringify(tex)} 不该降级，实际列出 ${result.degraded.join(' ')}`,
  );
  return result.typst;
}

/** 降级时的命令清单。顺带断言产物是空串（全有或全无）。 */
function degraded(tex: string): readonly string[] {
  const result = convertTexMath(tex);
  assert.equal(
    result.typst,
    '',
    `${JSON.stringify(tex)} 应当整条降级，实际产出了 ${JSON.stringify(result.typst)}`,
  );
  assert.notDeepEqual(result.degraded, [], `${JSON.stringify(tex)} 降级了却没说是哪个命令`);
  return result.degraded;
}

// ────────────────────────────────────────────────────────────────────────────
// 表本身的不变量
// ────────────────────────────────────────────────────────────────────────────

test('四张表的值里不含反斜杠 —— Typst 数学没有 `\\command` 语法', () => {
  // 这条抓的是"把 TeX 名字抄进值里"那类错误。实测（探针跑过 41 个常见片段，
  // 36 个不兼容）Typst 数学模式**一个 `\command` 都不认**，所以值里出现反斜杠
  // 只有一种解释：写错了。
  for (const [key, value] of Object.entries(MATH_SYMBOLS)) {
    assert.equal(value.includes('\\'), false, `MATH_SYMBOLS['${key}'] = ${JSON.stringify(value)}`);
  }
  for (const [key, value] of Object.entries(MATH_UNARY)) {
    assert.equal(value.includes('\\'), false, `MATH_UNARY['${key}'] = ${JSON.stringify(value)}`);
  }
  for (const [key, value] of Object.entries(MATH_BINARY)) {
    assert.equal(value.includes('\\'), false, `MATH_BINARY['${key}'] = ${JSON.stringify(value)}`);
  }
  for (const [key, value] of Object.entries(MATH_SPACING)) {
    assert.equal(value.includes('\\'), false, `MATH_SPACING['${key}'] = ${JSON.stringify(value)}`);
  }
});

test('键里不含反斜杠、不含空白，且没有空键', () => {
  // 键是 `readCommand` 去掉反斜杠之后的名字。带反斜杠的键**永远匹配不上** ——
  // 而症状是"那个符号静默地转不了"，不是报错。
  const tables: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
    ['MATH_SYMBOLS', MATH_SYMBOLS],
    ['MATH_UNARY', MATH_UNARY],
    ['MATH_BINARY', MATH_BINARY],
  ];
  for (const [name, table] of tables) {
    for (const key of Object.keys(table)) {
      assert.notEqual(key, '', `${name} 里有空键`);
      assert.equal(key.includes('\\'), false, `${name}['${key}'] 的键带了反斜杠`);
      assert.equal(/\s/.test(key), false, `${name}['${key}'] 的键带了空白`);
    }
  }
  // `MATH_SPACING` 是**唯一的例外**：`\ ` （反斜杠 + 空格）的键就是一个空格。
  assert.deepEqual(Object.keys(MATH_SPACING).sort(), [' ', '!', ',', ':', ';', 'qquad', 'quad']);
});

test('`MATH_SYMBOLS` 与更高优先级的表**零重叠**（重叠的键永远走不到）', () => {
  // scanner 的分派顺序是 文本族 → 算符 → 空心 → sqrt → hspace → phantom →
  // 二元 → 一元 → 间距 → 符号 → 丢弃。排在 SYMBOLS 前面的表里出现同名的键，
  // `MATH_SYMBOLS` 里那一份就是**死条目**（`\quad` / `\qquad` 曾经各有两份，
  // 值还一样，所以行为上完全看不出来）。这条断言把不变量钉住。
  const symbolKeys = new Set(Object.keys(MATH_SYMBOLS));
  const higher: ReadonlyArray<readonly [string, ReadonlySet<string> | Readonly<Record<string, string>>]> = [
    ['MATH_SPACING', MATH_SPACING],
    ['MATH_UNARY', MATH_UNARY],
    ['MATH_BINARY', MATH_BINARY],
    ['MATH_DROPPED', MATH_DROPPED],
    ['MATH_TEXTUAL', MATH_TEXTUAL],
    ['MATH_OP', MATH_OP],
    ['MATH_ANNOTATED', MATH_ANNOTATED],
  ];
  for (const [name, table] of higher) {
    const keys = table instanceof Set ? [...table] : Object.keys(table);
    const overlap = keys.filter((key) => symbolKeys.has(key));
    assert.deepEqual(overlap, [], `${name} 与 MATH_SYMBOLS 重叠：${overlap.join(' ')}`);
  }
});

test('大写希腊字母名单与 `MATH_SYMBOLS` 一致（名单不能只管一半）', () => {
  assert.equal(GREEK_UPPER.size, 11);
  for (const name of GREEK_UPPER) {
    assert.equal(MATH_SYMBOLS[name], name, `MATH_SYMBOLS['${name}'] 应当就是 '${name}'`);
  }
  // 反向：表里所有"大写拉丁词、且映射到自身"的键都应当在名单里。
  // 只查正向会漏掉"表里多了一个大写希腊字母、名单没跟上"。
  //
  // 判据用"值 === 键"而不是只看着形状：`Rightarrow` / `Vert` 也是大写开头的拉丁词，
  // 但它们的值是 `arrow.r.double` / `bar.v.double`，不在同一个集合里。
  // `Re` / `Im` 的值确实是自身，却是算符名而不是希腊字母 —— 显式摘掉。
  const upperGreekInTable = Object.keys(MATH_SYMBOLS).filter(
    (key) =>
      /^[A-Z][a-z]+$/.test(key) &&
      MATH_SYMBOLS[key] === key &&
      !['Re', 'Im'].includes(key),
  );
  assert.deepEqual(upperGreekInTable.sort(), [...GREEK_UPPER].sort());
});

// ────────────────────────────────────────────────────────────────────────────
// 四类表各自的分派
// ────────────────────────────────────────────────────────────────────────────

test('符号表：每个键都转成它的值，且不降级', () => {
  for (const [key, value] of Object.entries(MATH_SYMBOLS)) {
    assert.equal(ok(`\\${key}`), value, `\\${key} 应当转成 ${JSON.stringify(value)}`);
  }
});

test('常用命令的**配对**逐字钉住（上面那条自证，这条不自证）', () => {
  // ## 为什么需要这一条
  //
  // 上一条断言的是 `MATH_SYMBOLS[key] === 转换结果` —— 两边都读同一张表，
  // **怎么改都是绿的**。而 `facts.test.ts` 只管"每个**值**是不是真 Typst 认识的名字"。
  // 于是有一整类错误两处都抓不到：把两个**都合法**的名字换错位置
  // （`cdot` 写成 `times`、`le` 写成 `lt`）—— 编译通过、值也在清单里，
  // 只是符号印错了。突变验证就是这么发现的（那条突变最初顽强存活）。
  //
  // ## 这条能抓什么、抓不到什么
  //
  // 抓：**列出来的这些**键的配对与顺序（复制粘贴串行、按字母重排时最容易错）。
  // 抓不到：没列出来的键。所以它是**抽样**，不是全量证明 ——
  // 全量的那一半由探针（值的存在性）+ 代码评审（配对）负责。
  const golden: ReadonlyArray<readonly [string, string]> = [
    ['cdot', 'dot'],
    ['times', 'times'],
    ['div', 'div'],
    ['pm', 'plus.minus'],
    ['mp', 'minus.plus'],
    ['le', 'lt.eq'],
    ['geq', 'gt.eq'],
    ['ne', 'eq.not'],
    ['equiv', 'equiv'],
    ['approx', 'approx'],
    ['ll', 'lt.double'],
    ['in', 'in'],
    ['notin', 'in.not'],
    ['subset', 'subset'],
    ['cup', 'union'],
    ['cap', 'inter'],
    ['setminus', 'without'],
    ['emptyset', 'nothing'],
    ['forall', 'forall'],
    ['exists', 'exists'],
    ['neg', 'not'],
    ['land', 'and'],
    ['lor', 'or'],
    ['to', 'arrow.r'],
    ['rightarrow', 'arrow.r'],
    ['Rightarrow', 'arrow.r.double'],
    ['mapsto', 'arrow.r.bar'],
    ['sum', 'sum'],
    ['prod', 'product'],
    ['int', 'integral'],
    ['oint', 'integral.cont'],
    ['lim', 'lim'],
    ['limsup', 'limsup'],
    ['infty', 'infinity'],
    ['partial', 'partial'],
    ['nabla', 'nabla'],
    ['langle', 'chevron.l'],
    ['rangle', 'chevron.r'],
    ['alpha', 'alpha'],
    ['varepsilon', 'epsilon.alt'],
    ['Omega', 'Omega'],
    ['ldots', 'dots.h'],
    ['cdots', 'dots.h.c'],
    ['oplus', '⊕'],
    ['hbar', 'ℏ'],
  ];

  for (const [key, value] of golden) {
    // 键必须在表里 —— 键名写错了（`geq` 写成 `ge` 之类）这条要能发现
    assert.equal(key in MATH_SYMBOLS, true, `MATH_SYMBOLS 里没有 '${key}'`);
    assert.equal(MATH_SYMBOLS[key], value, `MATH_SYMBOLS['${key}']`);
    assert.equal(ok(`\\${key}`), value, `\\${key}`);
  }
});

test('间距表：七个键都转成对应的间距函数', () => {
  assert.equal(ok('\\,'), 'thin');
  assert.equal(ok('\\;'), 'thick');
  assert.equal(ok('\\:'), 'med');
  assert.equal(ok('\\!'), 'zws');
  assert.equal(ok('\\ '), 'space');
  assert.equal(ok('\\quad'), 'quad');
  assert.equal(ok('\\qquad'), 'wide');
  // 间距是**原样内联**进数学体的，不包成函数调用；相邻表达式之间要留空格，
  // 否则 Typst 会把 `athinb` 读成一个变量。
  assert.equal(ok('a\\,b'), 'a thin b');
});

test('一元表：吃一个实参，花括号与单字符都可以', () => {
  assert.equal(ok('\\hat{x}'), 'hat(x)');
  assert.equal(ok('\\hat x'), 'hat(x)');
  assert.equal(ok('\\vec{v}'), 'arrow(v)');
  assert.equal(ok('\\overline{ab}'), 'overline(a b)');
  assert.equal(ok('\\mathrm{d}'), 'upright(d)');
  // 实参是嵌套结构时也要整个吃进去
  assert.equal(ok('\\hat{\\alpha}'), 'hat(alpha)');
  assert.equal(ok('\\vec{a+b}'), 'arrow(a+b)');
});

test('二元表：两个实参，按顺序', () => {
  assert.equal(ok('\\frac{1}{2}'), 'frac(1, 2)');
  assert.equal(ok('\\tfrac{a}{b}'), 'frac(a, b)');
  assert.equal(ok('\\dfrac{a}{b}'), 'frac(a, b)');
  assert.equal(ok('\\binom{n}{k}'), 'binom(n, k)');
  // 实参不带花括号时只吃一个字符（TeX 的行为）
  assert.equal(ok('\\frac12'), 'frac(1, 2)');
  // 嵌套的分式：括号要**配对**数，不能找第一个 `}` 就收工
  assert.equal(ok('\\frac{a{b}c}{d}'), 'frac(a b c, d)');
});

test('`\\sqrt`：可选根次走 `root(…)`，不带时走 `sqrt(…)`', () => {
  assert.equal(ok('\\sqrt{x}'), 'sqrt(x)');
  assert.equal(ok('\\sqrt[3]{x}'), 'root(3, x)');
  assert.equal(ok('\\sqrt[n+1]{x}'), 'root(n+1, x)');
  assert.equal(ok('\\sqrt{ab}'), 'sqrt(a b)');
});

test('实参是**字符串字面量**的三种形式：文本族 / 算符 / 空心兜底', () => {
  // `\text{…}` 一族：内容原样放进引号，里面**不再**做数学转换。
  assert.equal(ok('\\text{abc}'), '"abc"');
  assert.equal(ok('\\text{中英混排}'), '"中英混排"');
  assert.equal(ok('\\textrm{ab}'), '"ab"');
  assert.equal(ok('\\mbox{ab}'), '"ab"');
  // `\operatorname{…}` → `op("…")`
  assert.equal(ok('\\operatorname{argmax}'), 'op("argmax")');
  // 字符串里的 `"` 与 `\` 要被转义，否则会把引号提前闭合
  assert.equal(ok('\\text{a"b}'), '"a\\"b"');
});

test('上下标：花括号走 `^(…)`，单字符保持原样', () => {
  assert.equal(ok('x^{2}'), 'x^(2)');
  assert.equal(ok('x_1'), 'x_1');
  assert.equal(ok('x^{n+1}'), 'x^(n+1)');
  assert.equal(ok('x^{\\alpha}'), 'x^(alpha)');
  // 不带花括号的命令：只吃命令本身，不吃后面的字符
  assert.equal(ok('x^\\alpha y'), 'x^alpha y');
  assert.equal(ok('a_i b_j'), 'a_i b_j');
});

test('`\\phantom` 与 `\\hspace` 产出的是**数学模式里的代码表达式**', () => {
  // `#hide($ X $)`：实参是数学体，所以外面要另起一对 `$…$`
  assert.equal(ok('\\phantom{X}'), '#hide($ X $)');
  assert.equal(MATH_PHANTOM, 'phantom');
  // `#h(1cm)`：`cm` 是长度单位，**不带 `#` 会变成变量**（实测 unknown variable: cm）
  assert.equal(ok('\\hspace{1cm}'), '#h(1cm)');
  // `\hspace*{1cm}` —— 星号不是命令名的一部分（`readCommand` 只吃字母）。
  // 这条曾经是**错的**：`name === 'hspace*'` 永远不成立，于是整条公式降级。
  assert.equal(ok('\\hspace*{1cm}'), '#h(1cm)');
  assert.equal(ok('\\hspace{0.2em}x'), '#h(0.2em)x');
});

test('带注记的花括号：`\\underbrace{X}_{注}` 走两个实参', () => {
  assert.equal(ok('\\underbrace{x}'), 'underbrace(x)');
  assert.equal(ok('\\underbrace{x}_{n}'), 'underbrace(x, n)');
  assert.equal(ok('\\overbrace{x+y}^{n}'), 'overbrace(x+y, n)');
  // 注记里的命令同样要参与转换（也同样是"认不出就整条降级"）
  assert.equal(ok('\\underbrace{x}_{\\alpha}'), 'underbrace(x, alpha)');
  assert.notDeepEqual(degraded('\\underbrace{x}_{\\nope}'), []);
  // 注记与实参之间隔了空格也认（TeX 里合法）
  assert.equal(ok('\\underbrace{x} _{n}'), 'underbrace(x, n)');
});

test('`MATH_ANNOTATED` 的每个名字都是 `MATH_UNARY` 的键（否则整条分支是死代码）', () => {
  // 这是抓"接线断了"的判据，不是抓"映射错了"。原先 `underbrace` / `overbrace`
  // 只出现在 `MATH_ANNOTATED` 里、不在 `MATH_UNARY` 里，而"吃注记"那一段嵌在
  // 一元分支内部 ⇒ `readAnnotation` **永远不会被调用**，`\underbrace{x}_{n}`
  // 直接降级。行为上看得见（降级），但原因会被误读成"本批不支持"。
  for (const name of MATH_ANNOTATED) {
    assert.equal(
      MATH_UNARY[name] !== undefined,
      true,
      `MATH_ANNOTATED 里的 ${name} 不在 MATH_UNARY 里 —— 吃注记的分支不会被执行`,
    );
  }
});

test('实参位置上的空白要跳：TeX 数学模式里空白不参与分词', () => {
  // 跳的**只是实参位置**。不跳的后果是空格被当成实参本身：
  // `\hat x` → `hat( )x`（括号里是空内容，x 落在外面）。
  assert.equal(ok('\\hat x'), 'hat(x)');
  assert.equal(ok('\\frac 1 2'), 'frac(1, 2)');
  assert.equal(ok('\\text {abc}'), '"abc"');
  assert.equal(ok('\\sqrt [3]{x}'), 'root(3, x)');
  assert.equal(ok('x^ 2'), 'x^2');
  assert.equal(ok('\\mathbb {Q}'), 'QQ');
});

test('【反向】产物那一侧**不许**跳空白：`\\alpha x` 必须是 `alpha x`', () => {
  // 这条是上一条的对手方，单独一个用例：Typst 的数学标识符是贪婪分词的，
  // 拼成 `alphax` 会被读成**一个**变量名（`unknown variable: alphax`）。
  // 也就是说这个空格在产物里是**必须存在的分隔符** —— 跳多了会把编译从
  // "能过"变成"报错"，而"跳少了"只是实参读错。两个方向都要有判据。
  assert.equal(ok('\\alpha x'), 'alpha x');
  assert.equal(ok('\\alpha\\beta'), 'alpha beta');
  assert.equal(ok('x \\in A'), 'x in A');
  // `\,` 是**符号型**命令（不是字母型），所以它两侧的空白照旧留在产物里
  assert.equal(ok('a \\, b'), 'a thin b');
});

test('裸 TeX 字母连续串逐字母分开，避免 Typst 把它们当成一个变量', () => {
  assert.equal(ok('abc'), 'a b c');
  assert.equal(ok('E=mc^2'), 'E=m c^2');
  // 命令映射名是产物的一部分，不能被裸字母拆分逻辑再次拆开。
  assert.equal(ok('\\alpha x'), 'alpha x');
});

test('已知偏离 · 裸分组：`{…}` 只保留内容（分组语义丢掉）', () => {
  assert.equal(ok('{a+b}'), 'a+b');
  assert.equal(ok('x^{a}+{b}'), 'x^(a)+b');
});

// ────────────────────────────────────────────────────────────────────────────
// 降级：全有或全无
// ────────────────────────────────────────────────────────────────────────────

test('认不出一个命令 ⇒ **整条**公式降级（不是部分转换）', () => {
  // 部分转换比不转换更危险：一个认错的括号会改变式子的**含义**，而 PDF 上看不出来。
  const listed = degraded('\\alpha + \\nope');
  assert.deepEqual(listed, ['\\nope']);
  // 认得出的那些也被一起放弃了 —— 这条是"全有或全无"的判据本体
  assert.equal(convertTexMath('\\alpha + \\nope').typst, '');
  // 对照：把那个命令去掉，同一条公式就转得出来
  assert.equal(ok('\\alpha + \\beta'), 'alpha + beta');
});

test('降级的命令名去重，且保持**首次出现**的顺序', () => {
  assert.deepEqual(degraded('\\b + \\a + \\b'), ['\\b', '\\a']);
  assert.deepEqual(degraded('\\z \\y \\x'), ['\\z', '\\y', '\\x']);
});

test('空公式与纯文本公式：不降级', () => {
  assert.equal(ok(''), '');
  assert.equal(ok('x + y = z'), 'x + y = z');
  assert.equal(ok('1 + 2'), '1 + 2');
});

test('实参缺失：不静默，点名报错', () => {
  // `\hat` 后面什么都没有 —— 不能产出 `hat()` 让 Typst 去报"少一个实参"
  assert.deepEqual(degraded('\\hat'), ['\\（实参缺失）']);
  assert.deepEqual(degraded('\\frac{1}'), ['\\（实参缺失）']);
  assert.deepEqual(degraded('\\text'), ['\\text（缺实参）']);
  // 落单的 `}` 与未闭合的 `{`
  assert.deepEqual(degraded('a}b'), ['\\未配对的 }']);
  assert.deepEqual(degraded('a{b'), ['\\未闭合的 {']);
});

// ────────────────────────────────────────────────────────────────────────────
// 已知偏离（`MATH_KNOWN_DEVIATIONS` 的每一条都要有用例 —— 见本文件末尾的守卫）
// ────────────────────────────────────────────────────────────────────────────

test('已知偏离 · 环境降级：`\\begin{…}…\\end{…}` 整条不转换', () => {
  const listed = degraded('\\begin{cases} a & b \\end{cases}');
  assert.equal(listed.includes('\\begin'), true);
  assert.equal(listed.includes('\\end'), true);
  for (const env of ['align', 'matrix', 'pmatrix', 'cases', 'array', 'equation']) {
    assert.notDeepEqual(
      degraded(`\\begin{${env}}x\\end{${env}}`),
      [],
      `${env} 环境应当降级（本批不做环境映射）`,
    );
  }
});

test('已知偏离 · 样式命令丢弃：`\\displaystyle` 不产出任何东西', () => {
  // Typst 的显示/行内由 `$…$` 的**空格**决定，行内强制大号算符不做。
  assert.equal(ok('\\displaystyle\\sum_{i=1}^n'), 'sum_(i=1)^n');
  for (const name of ['textstyle', 'scriptstyle', 'scriptscriptstyle', 'limits', 'nolimits', 'mathstrut']) {
    assert.equal(ok(`\\${name} x`), ' x', `\\${name} 应当被丢掉`);
  }
  // `left` / `right` 也是丢弃：Typst 的括号自己会伸缩
  assert.equal(ok('\\left(x\\right)'), '(x)');
});

test('已知偏离 · 引用类降级：`\\label` / `\\ref` / `\\eqref` / `\\cite` / `\\tag`', () => {
  for (const name of ['label', 'tag', 'eqref', 'ref', 'cite']) {
    const listed = degraded(`x \\${name}{y}`);
    assert.equal(listed.includes(`\\${name}`), true, `\\${name} 应当降级并点名`);
  }
});

test('已知偏离 · 颜色降级：`\\color{red}` 不做映射', () => {
  // Typst 用 `text(fill: …)`，颜色名体系与 TeX 的 `xcolor` 不同。
  assert.deepEqual(degraded('\\color{red} x'), ['\\color']);
});

test('已知偏离 · 换行降级：TeX 数学的 `\\\\` 不转换', () => {
  assert.deepEqual(degraded('a\\\\b'), ['\\\\']);
});

test('已知偏离 · 对齐点降级：`&` 属于环境语义', () => {
  const listed = degraded('a & b');
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.startsWith('\\&'), true);
  // `%`（TeX 注释）同理，不能静默留着 —— 它在 Typst 数学里没有含义
  assert.deepEqual(degraded('a % b'), ['\\%（TeX 注释，环境语义）']);
});

test('已知偏离 · 空心字母：单字母走短名，其余走 `bb("…")`', () => {
  for (const [letter, short] of Object.entries(MATH_BLACKBOARD)) {
    assert.equal(ok(`\\mathbb{${letter}}`), short);
  }
  // 表外的单字母 → 字符串实参的兜底。**必须带引号**：实测 `bb(AB)` 会把 AB
  // 当成一个变量名（`unknown variable: AB`），而单字母那格恰好过得去。
  assert.equal(ok('\\mathbb{A}'), 'bb("A")');
  assert.equal(ok('\\mathbb{AB}'), 'bb("AB")');
  assert.equal(ok('\\mathbb{Q}'), 'QQ');
  assert.equal(MATH_BLACKBOARD.Q, 'QQ');
});

test('已知偏离 · 尖括号：`\\langle a, b \\rangle` 只是两个符号', () => {
  // 与"定界符自动伸缩"无关 —— 本批不追踪 `\left…\right` 的配对。
  assert.equal(ok('\\langle a, b \\rangle'), 'chevron.l a, b chevron.r');
  assert.equal(MATH_SYMBOLS.langle, 'chevron.l');
  assert.equal(MATH_SYMBOLS.rangle, 'chevron.r');
});

// ────────────────────────────────────────────────────────────────────────────
// "已知偏离"必须每条都有用例
// ────────────────────────────────────────────────────────────────────────────

test('`MATH_KNOWN_DEVIATIONS` 每条都带"（用例：X）"，且 X 真的出现在本文件里', () => {
  // 没有用例的"已知偏离"就是一句没人守的注释 —— 注释与实现分叉时不会有任何报错。
  // 这里的做法：从清单里把用例名抠出来，再去本文件的**源码文本**里找它。
  // 用例被删掉/改名，这条就红。
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const marker = /（用例：([^）]+)）/;

  assert.equal(MATH_KNOWN_DEVIATIONS.length, 9);
  for (const entry of MATH_KNOWN_DEVIATIONS) {
    const matched = marker.exec(entry);
    assert.notEqual(matched, null, `这条已知偏离没写用例名：${entry}`);
    const name = matched?.[1] ?? '';
    assert.equal(
      source.includes(name),
      true,
      `已知偏离说"用例：${name}"，但本文件里找不到这个名字 —— 用例被删了或改了名`,
    );
  }

  // 反向：本文件里的"已知偏离"用例条数要和清单对上（多出来的用例也得进清单）
  const testNames = source.match(/^test\('已知偏离 · /gm) ?? [];
  assert.equal(testNames.length, MATH_KNOWN_DEVIATIONS.length);
});
