/**
 * TeX 数学 → Typst 数学。
 *
 * ## 为什么不能"原样透传"（这是本批最重要的一条实测结论）
 *
 * 原计划是把 TeX 源码直接塞进 Typst 的 `$…$`。**实测证明这条路是死的**：
 * Typst 的数学模式**不认 `\command` 语法**，一个都不认。
 *
 * | TeX | Typst 编译结果 |
 * |---|---|
 * | `$\frac{1}{2}$` | ❌ `unknown variable: rac`（`\f` 被当成转义符吃掉了 `f`） |
 * | `$\sqrt{x}$` | ❌ `unknown variable: qrt` |
 * | `$\alpha$` | ❌ `unknown variable: lpha` |
 * | `$\begin{cases}…\end{cases}$` | ❌ `unknown variable: egin` |
 * | `$1/2$` · `$sqrt(x)$` · `$alpha$` · `$sum_(i=1)^n$` | ✅ 这是 **Typst 自己的**语法 |
 *
 * 41 个常见片段里 36 个不兼容，而且都是**硬报错** —— 意味着只要文档里有一个
 * LaTeX 公式，整个导出就失败。所以这里做一层**显式的**转换，覆盖常用子集，
 * 剩下的**降级而不静默**。
 *
 * ## 转换的两条硬规则
 *
 * 1. **整条公式全有或全无**。只要有一个命令认不出来，整条公式降级成源码文本。
 *    部分转换比不转换更危险：一个认错的括号会改变式子的**含义**，而 PDF 上看不出来。
 * 2. **降级是可见的**。降级的公式在产物里以等宽源码 + 说明文字的形式出现，
 *    不是悄悄消失，也不是悄悄变成乱码。同时 `degraded` 把认不出的命令名带回去，
 *    调用方可以提示"有 3 处公式没能转换"。
 *
 * ## 已知偏离（`MATH_KNOWN_DEVIATIONS`）
 *
 * 这些是**有意**与 TeX 不同的地方，不是漏做。清单与代码里的实现一一对应，
 * `math.test.ts` 逐条断言它们真的走了降级/丢弃分支 —— 免得"已知偏离"变成
 * 一句没人守的注释。
 */

/** 一次公式转换的结果。 */
export interface MathConversion {
  /** 转换后的 Typst 数学体（**不含** `$` 定界符）。降级时为空串。 */
  readonly typst: string;
  /** 认不出来的命令（带反斜杠，去重、保持出现顺序）。非空 ⇒ 整条已降级。 */
  readonly degraded: readonly string[];
}

/** 不带参数、直接替换成 Typst 名字的符号。 */
export const MATH_SYMBOLS: Readonly<Record<string, string>> = {
  // ── 希腊字母（小写） ───────────────────────────────────────────────
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta',
  epsilon: 'epsilon', varepsilon: 'epsilon.alt', zeta: 'zeta', eta: 'eta',
  theta: 'theta', vartheta: 'theta.alt', iota: 'iota', kappa: 'kappa',
  lambda: 'lambda', mu: 'mu', nu: 'nu', xi: 'xi', pi: 'pi', varpi: 'pi.alt',
  rho: 'rho', varrho: 'rho.alt', sigma: 'sigma', varsigma: 'sigma.alt',
  tau: 'tau', upsilon: 'upsilon', phi: 'phi', varphi: 'phi.alt', chi: 'chi',
  psi: 'psi', omega: 'omega',
  // ── 希腊字母（大写） ───────────────────────────────────────────────
  Gamma: 'Gamma', Delta: 'Delta', Theta: 'Theta', Lambda: 'Lambda',
  Xi: 'Xi', Pi: 'Pi', Sigma: 'Sigma', Upsilon: 'Upsilon', Phi: 'Phi',
  Psi: 'Psi', Omega: 'Omega',

  // ── 运算与关系 ────────────────────────────────────────────────────
  times: 'times', cdot: 'dot', div: 'div', pm: 'plus.minus', mp: 'minus.plus',
  ast: 'ast', star: 'star', circ: 'circle.small', bullet: 'bullet',
  le: 'lt.eq', leq: 'lt.eq', ge: 'gt.eq', geq: 'gt.eq',
  ne: 'eq.not', neq: 'eq.not', equiv: 'equiv', approx: 'approx',
  sim: 'tilde.op', simeq: 'approx.eq', propto: 'prop', cong: 'tilde.equiv',
  ll: 'lt.double', gg: 'gt.double', prec: 'prec', succ: 'succ',

  // ── 集合与逻辑 ────────────────────────────────────────────────────
  in: 'in', notin: 'in.not', ni: 'in.rev', subset: 'subset',
  subseteq: 'subset.eq', supset: 'supset', supseteq: 'supset.eq',
  cup: 'union', cap: 'inter', setminus: 'without', emptyset: 'nothing',
  varnothing: 'nothing', forall: 'forall', exists: 'exists',
  nexists: 'exists.not', neg: 'not', land: 'and', lor: 'or',
  therefore: 'therefore', because: 'because',
  // ⚠️ 交集是 `inter` 不是 `sect`；`cap` 与 `sect` 在 Typst 里都不是数学名字
  //    （实测：两条都 `unknown variable`）。

  // ── 箭头 ──────────────────────────────────────────────────────────
  to: 'arrow.r', rightarrow: 'arrow.r', leftarrow: 'arrow.l',
  leftrightarrow: 'arrow.l.r', Rightarrow: 'arrow.r.double',
  implies: 'arrow.r.double', Leftarrow: 'arrow.l.double',
  Leftrightarrow: 'arrow.l.r.double', iff: 'arrow.l.r.double',
  mapsto: 'arrow.r.bar', hookrightarrow: 'arrow.r.hook',
  longrightarrow: 'arrow.r.long', longleftarrow: 'arrow.l.long',

  // ── 大算符与函数名 ────────────────────────────────────────────────
  sum: 'sum', prod: 'product', coprod: 'product.co', int: 'integral',
  iint: 'integral.double', iiint: 'integral.triple', oint: 'integral.cont',
  lim: 'lim', limsup: 'limsup', liminf: 'liminf',
  log: 'log', ln: 'ln', lg: 'lg', exp: 'exp', sin: 'sin', cos: 'cos',
  tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc', arcsin: 'arcsin',
  arccos: 'arccos', arctan: 'arctan', sinh: 'sinh', cosh: 'cosh',
  tanh: 'tanh', max: 'max', min: 'min', sup: 'sup', inf: 'inf',
  det: 'det', gcd: 'gcd', lcm: 'lcm', deg: 'deg', dim: 'dim', ker: 'ker',
  hom: 'hom', arg: 'arg', mod: 'mod',

  // ── 省略号与空白 ──────────────────────────────────────────────────
  ldots: 'dots.h', dots: 'dots.h', cdots: 'dots.h.c', vdots: 'dots.v',
  ddots: 'dots.down',
  // ⚠️ `\,` `\;` `\!` `\ ` 由 scanner 特判，`\quad` / `\qquad` 也在 `MATH_SPACING`
  //    里（scanner 里 SPACING 的分支在前）。这几条**曾经**在这张表里也有一份，
  //    永远走不到；`math.test.ts` 现在有一条"两张表零重叠"的断言守着。
  //    完整理由见 `MATH_SPACING` 的头注。

  // ── 括号、符号与杂项 ──────────────────────────────────────────────
  // ⚠️ 尖括号是 `chevron.l` / `chevron.r`。`angle.l` / `angle.r` 与 `angle.left`
  //    实测都是 `unknown symbol modifier`（`angle` 存在，但没有那个修饰子）。
  langle: 'chevron.l', rangle: 'chevron.r',
  lceil: 'ceil.l', rceil: 'ceil.r',
  lfloor: 'floor.l', rfloor: 'floor.r', vert: 'bar.v', Vert: 'bar.v.double',
  angle: 'angle', perp: 'perp', parallel: 'parallel',
  // ⚠️ 圈运算符**没有**数学名字：`plus.circle` / `oplus` 实测都编译不过。
  //    直接用码点字符 —— 实测 `⊕ ⊗ ⊖` 都能编译，而且产物里就是那个符号。
  oplus: '⊕', otimes: '⊗', ominus: '⊖',
  // ⚠️ 偏导是 `partial` 不是 `diff`；`planck.reduce` / `weierstrass` 也不是数学名字，
  //    同样退回码点。这几条都是探针抓出来的（见文件头"实测"）。
  infty: 'infinity', partial: 'partial', nabla: 'nabla', hbar: 'ℏ',
  ell: 'ell', Re: 'Re', Im: 'Im', aleph: 'aleph', wp: '℘',
  prime: 'prime', compose: 'compose', checkmark: 'checkmark', degree: 'degree',
};

/**
 * 间距命令：TeX 的 `\,` `\;` `\!` 与 `\quad` 一族 → Typst 的间距函数。
 *
 * 键去掉了反斜杠（scanner 拿到的是命令名，`\,` 的名字就是 `,`），
 * 所以这张表和 `MATH_SYMBOLS` 的键**同域**：都靠 `readCommand` 的字母/符号分界。
 *
 * ⚠️ 与 `MATH_SYMBOLS` **零重叠**是硬要求：scanner 里 SPACING 的分支在 SYMBOLS
 * 之前，重叠的键在 `MATH_SYMBOLS` 里那份**永远走不到**（`\quad` / `\qquad`
 * 曾经就各有一份死条目）。`math.test.ts` 有一条断言守着这条不变量 ——
 * 谁把某个键同时加进两张表（值还不一样），症状是"改了没反应"，不会报错。
 */
export const MATH_SPACING: Readonly<Record<string, string>> = {
  ',': 'thin',
  ';': 'thick',
  ':': 'med',
  '!': 'zws',
  ' ': 'space',
  quad: 'quad',
  qquad: 'wide',
};

/** 取一个花括号实参、直接包成 Typst 函数的命令。 */
export const MATH_UNARY: Readonly<Record<string, string>> = {
  mathrm: 'upright',
  mathbf: 'bold',
  mathit: 'italic',
  mathsf: 'sans',
  mathtt: 'mono',
  mathcal: 'cal',
  mathfrak: 'frak',
  overline: 'overline',
  underline: 'underline',
  hat: 'hat',
  widehat: 'hat',
  tilde: 'tilde',
  widetilde: 'tilde',
  bar: 'overline',
  vec: 'arrow',
  dot: 'dot',
  ddot: 'dot.double',
  overrightarrow: 'arrow',
  // ⚠️ `\boxed` 走 `rect`：Typst 没有 `box`（那是布局函数，要 `#box[…]`），
  //    而 `rect(x)` 在数学里实测可用。
  boxed: 'rect',
  // ⚠️ 这两个**必须在这张表里**，`MATH_ANNOTATED` 才有意义：scanner 里"吃注记"
  //    那一段嵌在"一元命令"的分支里，名字不在这张表 ⇒ 整个 `readAnnotation`
  //    是**死代码**（原先就是这样：`\underbrace{x}_{n}` 直接降级）。
  //    `math.test.ts` 有一条"`MATH_ANNOTATED` ⊆ `MATH_UNARY` 的键"守着它。
  underbrace: 'underbrace',
  overbrace: 'overbrace',
};

/**
 * 带**注记**的花括号命令：`\underbrace{X}_{注}` → `underbrace(X, 注)`。
 *
 * 这里是"除了实参、还要多吃一个 `_` / `^` 注记"的**名单**；名字到 Typst 的映射
 * 在 `MATH_UNARY` 里（scanner 只走那一条分派）。
 *
 * 不能靠"先出一元再让 `_` 自己处理"：那样会得到 `underbrace(X)_(注)`，
 * Typst 会把它读成"对 underbrace 的结果取下标"，与 TeX 的"注在括号下面"不是一回事。
 * 位置不同、观感不同，而编译器一声不吭 —— 所以这里显式吃掉后面的 `_` / `^`。
 *
 * ⚠️ 名单里的每个名字**都必须**是 `MATH_UNARY` 的键。不是的话 `readAnnotation`
 * 永远不会被调用（它是"一元命令"分支里的一个 `if`），而症状是那条公式**降级** ——
 * 能看见，但会让人以为是"本批不支持"，而不是"接线断了"。
 */
export const MATH_ANNOTATED: ReadonlySet<string> = new Set(['underbrace', 'overbrace']);

/**
 * `\phantom{X}` → `#hide($ X $)`。
 *
 * 单独一个常量而不是塞进 `MATH_UNARY`：它产出的不是一个函数调用，而是一段
 * **数学模式里的代码表达式**（`#` 起头，实参又是一个 `$…$`），形状不同。
 */
export const MATH_PHANTOM = 'phantom';

/** 取两个花括号实参的命令。 */
export const MATH_BINARY: Readonly<Record<string, string>> = {
  frac: 'frac',
  tfrac: 'frac',
  dfrac: 'frac',
  binom: 'binom',
};

/** `\text{…}` 一族：内容当**字符串**放进 Typst 数学（会渲染成正体文本）。 */
export const MATH_TEXTUAL: ReadonlySet<string> = new Set([
  'text', 'textrm', 'textnormal', 'mbox',
]);

/** 取一个实参但包成**字符串实参**的函数。 */
export const MATH_OP: ReadonlySet<string> = new Set(['operatorname']);

/** `\mathbb{X}` 的短名映射；没命中的走 `bb(…)`。 */
export const MATH_BLACKBOARD: Readonly<Record<string, string>> = {
  R: 'RR', N: 'NN', Z: 'ZZ', Q: 'QQ', C: 'CC', F: 'FF', E: 'EE', P: 'PP',
};

/** 直接丢掉的命令（TeX 里的装饰性命令，Typst 里没有对应物或不需要）。 */
export const MATH_DROPPED: ReadonlySet<string> = new Set([
  'left', 'right',
  'big', 'Big', 'bigg', 'Bigg',
  'bigl', 'Bigl', 'biggl', 'Biggl',
  'bigr', 'Bigr', 'biggr', 'Biggr',
  'bigm', 'Bigm',
  'limits', 'nolimits',
  'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle',
  'mathstrut', 'strut',
]);

/**
 * 已知偏离：这些 TeX 写法**不会**按 TeX 的语义出现，清单与实现一一对应。
 *
 * 每一条后面括号里是守住它的用例名关键词 —— 没有用例的"已知偏离"就是一句
 * 没人守的注释。
 */
export const MATH_KNOWN_DEVIATIONS: readonly string[] = [
  '环境（`\\begin{…}…\\end{…}`）整体降级：align / matrix / pmatrix / cases / array / equation 都不转换（用例：环境降级）',
  '`\\displaystyle` 等样式命令直接丢弃 —— Typst 的显示/行内由 `$…$` 的**空格**决定，行内强制大号算符不做（用例：样式命令丢弃）',
  '裸分组 `{…}`（不接在 `^` `_` 或命令实参位置上）只保留内容、丢掉分组语义（用例：裸分组）',
  '`\\label` / `\\tag` / `\\eqref` / `\\ref` / `\\cite` 降级：Typst 的引用是 `@label` + `<label>`，与 TeX 的编号体系不是一回事，本批不做映射（用例：引用类降级）',
  '`\\color{…}` 降级：Typst 用 `text(fill: …)`，颜色名体系不同（用例：颜色降级）',
  '`\\\\`（TeX 数学换行）降级：它几乎只出现在环境里，而环境整体已降级（用例：换行降级）',
  '`&`（对齐点）降级：同上，属于环境语义（用例：对齐点降级）',
  '`\\mathbb` 只认单字母（`R N Z Q C F E P`），多字母或其它字母走 `bb("…")`（用例：空心字母）',
  '尖括号 `\\langle a, b \\rangle` 保留为 `angle.l` / `angle.r`，与定界符自动伸缩无关（用例：尖括号）',
];

const GREEK_UPPER = new Set(['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega']);

/** 命令名是不是"字母型"（TeX 里 `\alpha` 与 `\,` 的分界就在这里）。 */
function isLetter(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z]/.test(ch);
}

/**
 * 跳过空白。返回第一个非空白字符的下标。
 *
 * ## 为什么在**实参位置**必须跳
 *
 * TeX 数学模式里空白不参与分词：`\hat x`、`\frac 1 2`、`\text {abc}`、`x^ 2`
 * 都是合法写法，字母型命令名后面那个空格是**名字的终止符**。不跳的后果不是
 * "多了个空格"，而是**空格被当成了实参**：`\hat x` 会产出 `hat( )x` ——
 * 括号里是空内容，`x` 落在括号外面，而编译器不一定报错。
 *
 * ## 为什么**产物那一侧**绝对不能跳
 *
 * `\alpha x` 必须产出 `alpha x` 而**不是** `alphax`：Typst 的数学标识符是
 * 贪婪分词的，`alphax` 会被读成**一个**变量名（`unknown variable: alphax`）。
 * 也就是说这个空格是**产物里必须留着的分隔符**，而它同时又不能进实参位置。
 * 两件事靠"只在读实参前跳"这一条规则同时满足 —— 所以 `readCommand` 返回的
 * `next` **不带**跳过，跳的动作只发生在 `readArg` / `readOptional` /
 * `readAnnotation` 以及那几个显式读 `{…}` 的分支里。
 */
function skipSpace(tex: string, from: number): number {
  let i = from;
  while (i < tex.length && /\s/.test(tex[i] ?? '')) {
    i += 1;
  }
  return i;
}

/**
 * 把一段文本包成 Typst 的**字符串字面量实参**。
 *
 * 三处用到（`\text{}` / `\operatorname{}` / `\mathbb{}` 的兜底），转义规则一样，
 * 各写一遍迟早分叉 —— 而分叉的表现是"某一处多出可见的反斜杠"。
 *
 * ⚠️ 这里**只**转 `\` 与 `"`（与 `escape.ts` 的 `escapeTypstString` 同一件事）。
 * 标记模式的转义在字符串字面量里会**原样出现**，混用会往产物里写进可见的反斜杠。
 */
function asString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * 读一个花括号组 `{…}`，返回其中的原文与消费到的下标。
 *
 * `start` 必须指向 `{`。括号要**配对**数（TeX 里 `\frac{a{b}c}{d}` 是合法的），
 * 不能找第一个 `}` 就收工。
 */
function readGroup(tex: string, start: number): { body: string; next: number } | null {
  if (tex[start] !== '{') {
    return null;
  }
  let depth = 0;
  for (let i = start; i < tex.length; i += 1) {
    const ch = tex[i];
    if (ch === '\\') {
      i += 1; // 跳掉被转义的字符，`\{` 不算括号
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { body: tex.slice(start + 1, i), next: i + 1 };
      }
    }
  }
  return null;
}

/** 读一个可选实参 `[…]`。 */
function readOptional(tex: string, start: number): { body: string; next: number } | null {
  start = skipSpace(tex, start);
  if (tex[start] !== '[') {
    return null;
  }
  let depth = 0;
  for (let i = start; i < tex.length; i += 1) {
    const ch = tex[i];
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { body: tex.slice(start + 1, i), next: i + 1 };
      }
    }
  }
  return null;
}

/**
 * 读 `_{…}` / `^{…}` 形式的**注记**（`\underbrace` / `\overbrace` 用）。
 *
 * 不是注记就返回 `null`，调用方原样往下走 —— 这样 `\underbrace{x}` 不带注记时
 * 仍然是合法的一元调用。`ctx` 要传进来：注记里的命令同样可能认不出来，
 * 那条公式也要一起降级。
 */
function readAnnotation(
  tex: string,
  from: number,
  ctx: Ctx,
): { body: string; next: number } | null {
  const at = skipSpace(tex, from);
  const ch = tex[at];
  if (ch !== '_' && ch !== '^') {
    return null;
  }
  const group = readGroup(tex, at + 1);
  if (!group) {
    return null;
  }
  return { body: convertBody(group.body, ctx), next: group.next };
}

/** 转换过程中的可变状态。 */
interface Ctx {
  readonly unknown: string[];
  /** 已经写进 `unknown` 的名字（去重，但保持首次出现的顺序）。 */
  readonly seen: Set<string>;
}

function fail(ctx: Ctx, name: string): void {
  if (!ctx.seen.has(name)) {
    ctx.seen.add(name);
    ctx.unknown.push(`\\${name}`);
  }
}

/** 读命令名：字母型读到非字母为止，符号型只取一个字符。 */
function readCommand(tex: string, start: number): { name: string; next: number } {
  let i = start + 1;
  if (!isLetter(tex[i])) {
    return { name: tex.slice(start + 1, i + 1), next: i + 1 };
  }
  while (isLetter(tex[i])) {
    i += 1;
  }
  return { name: tex.slice(start + 1, i), next: i };
}

/** 转换一段 TeX 数学体。`ctx` 收集认不出的命令。 */
function convertBody(tex: string, ctx: Ctx): string {
  let out = '';
  let i = 0;

  // Typst 的数学标识符是贪婪的；相邻变量/符号名之间要留出分词边界。
  // 片段内部的名字（如 `alpha` / `frac`）保持完整，只有片段相邻时才补空格。
  const appendToken = (fragment: string): void => {
    if (fragment === '') {
      return;
    }
    const previous = out[out.length - 1];
    if (previous !== undefined && /[A-Za-z]/.test(previous) && /^[A-Za-z]/.test(fragment)) {
      out += ' ';
    }
    out += fragment;
  };

  // 一个"实参位置"上的体：可以带 `{…}` 也可以不带。前置空白先跳掉（`\hat x`）。
  const readArg = (from: number): { body: string; next: number } => {
    from = skipSpace(tex, from);
    const group = readGroup(tex, from);
    if (group) {
      return { body: convertBody(group.body, ctx), next: group.next };
    }
    // 不带花括号的实参：只吃一个字符（TeX 的行为）
    const ch = tex[from];
    if (ch === undefined) {
      fail(ctx, '（实参缺失）');
      return { body: '', next: from };
    }
    return { body: convertBody(ch, ctx), next: from + 1 };
  };

  while (i < tex.length) {
    const ch = tex[i]!;

    if (ch === '\\') {
      const { name, next } = readCommand(tex, i);

      // `\text{…}` 一族：内容当字符串
      if (MATH_TEXTUAL.has(name)) {
        const arg = readGroup(tex, skipSpace(tex, next));
        if (!arg) {
          fail(ctx, `${name}（缺实参）`);
          i = next;
          continue;
        }
        appendToken(asString(arg.body));
        i = arg.next;
        continue;
      }

      // `\operatorname{…}` → `op("…")`
      if (MATH_OP.has(name)) {
        const arg = readGroup(tex, skipSpace(tex, next));
        if (!arg) {
          fail(ctx, `${name}（缺实参）`);
          i = next;
          continue;
        }
        appendToken(`op(${asString(arg.body)})`);
        i = arg.next;
        continue;
      }

      // `\mathbb{…}`：单字母走短名，否则 `bb("…")`。
      //
      // ⚠️ 兜底**必须带引号**：实测 `bb(AB)` 会把 `AB` 当成一个变量名
      //    （`error: unknown variable: AB`），而 `bb("AB")` 才渲染成 𝔸𝔹。
      //    单字母那格看不出来（`bb(A)` 恰好能过），所以这条只有多字母才会暴露。
      if (name === 'mathbb' || name === 'Bbb') {
        const arg = readGroup(tex, skipSpace(tex, next));
        if (!arg) {
          fail(ctx, `${name}（缺实参）`);
          i = next;
          continue;
        }
        const short = MATH_BLACKBOARD[arg.body];
        // 短名之外走字符串实参：`bb` 吃的是**字面文本**，不是要再解析一遍的数学体。
        appendToken(short ?? `bb(${asString(arg.body)})`);
        i = arg.next;
        continue;
      }

      // `\sqrt[n]{x}` → `root(n, x)` / `sqrt(x)`
      if (name === 'sqrt') {
        const opt = readOptional(tex, next);
        const argFrom = opt ? opt.next : next;
        const arg = readArg(argFrom);
        appendToken(opt
          ? `root(${convertBody(opt.body, ctx)}, ${arg.body})`
          : `sqrt(${arg.body})`);
        i = arg.next;
        continue;
      }

      // `\hspace{1cm}` → `#h(1cm)`。
      // ⚠️ `#` 是必须的：`1cm` 是一个**长度值**，数学模式里写 `h(1cm)` 会把 `cm`
      //    当变量（实测 `unknown variable: cm`）。`#` 把这一段切回代码模式。
      //
      // `\hspace*` 的星号**不是命令名的一部分**：`readCommand` 是"字母读到非字母
      // 为止"，拿到的是 `hspace`、指针停在 `*` 上。原先这里写的是
      // `name === 'hspace' || name === 'hspace*'`，后半截**永远不成立**，
      // 于是 `\hspace*{1cm}` 走进来先撞上 `readGroup('*')` 返回 `null`、
      // 整条公式降级 —— 一个"看着支持、实际不支持"的分支。星号在这里显式吃掉。
      if (name === 'hspace') {
        const at = skipSpace(tex, next);
        const from = tex[at] === '*' ? at + 1 : at;
        const arg = readGroup(tex, skipSpace(tex, from));
        if (!arg) {
          fail(ctx, `${name}（缺实参）`);
          i = next;
          continue;
        }
        appendToken(`#h(${arg.body})`);
        i = arg.next;
        continue;
      }

      // `\phantom{X}` → `#hide($ X $)`。同样是"数学模式里的代码表达式"。
      if (name === MATH_PHANTOM) {
        const arg = readArg(next);
        appendToken(`#hide($ ${arg.body} $)`);
        i = arg.next;
        continue;
      }

      const binary = MATH_BINARY[name];
      if (binary) {
        const first = readArg(next);
        const second = readArg(first.next);
        appendToken(`${binary}(${first.body}, ${second.body})`);
        i = second.next;
        continue;
      }

      const unary = MATH_UNARY[name];
      if (unary) {
        const arg = readArg(next);
        let cursor = arg.next;
        let body = arg.body;
        if (MATH_ANNOTATED.has(name)) {
          const annotation = readAnnotation(tex, cursor, ctx);
          if (annotation) {
            body = `${arg.body}, ${annotation.body}`;
            cursor = annotation.next;
          }
        }
        appendToken(`${unary}(${body})`);
        i = cursor;
        continue;
      }

      const spacing = MATH_SPACING[name];
      if (spacing) {
        appendToken(spacing);
        i = next;
        continue;
      }

      const symbol = MATH_SYMBOLS[name];
      if (symbol) {
        appendToken(symbol);
        i = next;
        continue;
      }

      if (MATH_DROPPED.has(name)) {
        i = next;
        continue;
      }

      // 认不出来 —— 记下来，整条公式会降级
      fail(ctx, name);
      i = next;
      continue;
    }

    if (ch === '{') {
      const group = readGroup(tex, i);
      if (group) {
        appendToken(convertBody(group.body, ctx));
        i = group.next;
        continue;
      }
      fail(ctx, '未闭合的 {');
      i += 1;
      continue;
    }

    if (ch === '}') {
      // 顶层落单的 `}`：是上面 readGroup 已经处理过的情形之外，只可能是源码有错
      fail(ctx, '未配对的 }');
      i += 1;
      continue;
    }

    // TeX 数学里的裸字母是逐字母的变量：`mc` 表示 `m c`，而不是一个名为
    // `mc` 的标识符。Typst 的标识符则是贪婪的，所以必须把连续的源字母显式
    // 分开；命令分支在上面已经直接产出映射名（如 `alpha`），不会经过这里，
    // 也就不会把 `\\alpha` 拆成 `a l p h a`。递归调用让函数参数里的裸字母
    // （例如 `\\sqrt{ab}`）同样得到可编译的 `sqrt(a b)`。
    if (isLetter(ch)) {
      let end = i + 1;
      while (isLetter(tex[end])) {
        end += 1;
      }
      appendToken(tex.slice(i, end).split('').join(' '));
      i = end;
      continue;
    }

    if (ch === '^' || ch === '_') {
      // `x^ 2` 里的空白同样要跳（TeX 数学模式不把空白当 token）。
      const argFrom = skipSpace(tex, i + 1);
      const group = readGroup(tex, argFrom);
      if (group) {
        appendToken(`${ch}(${convertBody(group.body, ctx)})`);
        i = group.next;
        continue;
      }
      // 单字符上标：原样
      const single = tex[argFrom];
      if (single === undefined) {
        fail(ctx, `缺 ${ch} 的实参`);
        i = argFrom;
        continue;
      }
      if (single === '\\') {
        const { name, next } = readCommand(tex, argFrom);
        const symbol = MATH_SYMBOLS[name];
        if (symbol) {
          appendToken(`${ch}${symbol}`);
          i = next;
          continue;
        }
        fail(ctx, name);
        i = next;
        continue;
      }
      appendToken(`${ch}${single}`);
      i = argFrom + 1;
      continue;
    }

    // 其余字符：原样。`&` `\\` `%` 这类环境/注释语义不在本批范围，
    // 但**不能静默**：`&` 在 Typst 数学里没有含义，留着它就是可见的错误。
    if (ch === '&') {
      fail(ctx, '&（对齐点，属于环境语义）');
      i += 1;
      continue;
    }
    if (ch === '%') {
      fail(ctx, '%（TeX 注释，环境语义）');
      i += 1;
      continue;
    }

    appendToken(ch);
    i += 1;
  }

  return out;
}

/**
 * 把一段 TeX 数学源码转成 Typst 数学体。
 *
 * 认不出任何命令时 `typst` 是空串、`degraded` 列出全部命令名 —— 调用方据此
 * 决定怎么把源码显示出来（见 `typst.ts` 的降级渲染）。
 */
export function convertTexMath(tex: string): MathConversion {
  const ctx: Ctx = { unknown: [], seen: new Set() };
  const typst = convertBody(tex, ctx);
  if (ctx.unknown.length > 0) {
    return { typst: '', degraded: ctx.unknown };
  }
  return { typst, degraded: [] };
}

/** 上标/下标里的希腊字母名走的是同一张表，导出它是为了方便用例直接引用。 */
export { GREEK_UPPER };
