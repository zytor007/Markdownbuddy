/**
 * 公式的**语法层**：认出定界符、定下节点形态、把 token 翻成渲染树节点。
 *
 * ## 为什么公式必须是 markdown-it 规则（与任务列表 / 提示框相反）
 *
 * 任务列表与提示框都是"让 markdown-it 照常解析，再在**渲染树**上改"。公式做不到，
 * 而且理由是**信息在树里已经没了**：
 *
 * ```text
 *   \$5        → 树里是文本 "$5"
 *   $5 … $10   → 树里也是文本 "$5 … $10"
 * ```
 *
 * `\$` 的反斜杠被 `escape` 规则在**产出文本的那一刻**就吃掉了，树里再也分不出
 * "用户想要一个字面的美元号"与"用户想开一个公式"。这两者的渲染结果差别巨大 ——
 * 前者是一段文字，后者可能把后面半段文档吞进公式里。**判据必须在能看到
 * 反斜杠的那一层做**，也就是 token 流之前。
 *
 * 块级更不用说：`$$` 决定"这一行还算不算一个段落"，必须在块解析阶段就定；
 * 树工序拿到手时已经是一个 `<p>` 了。
 *
 * ## 于是它是渲染器里**第二处**注册 markdown-it 规则的地方
 *
 * 第一处是 `footnote.ts`（`[^1]:` 会被裸引擎当成链接引用定义吃掉）。
 * 两处的处境一样：**引擎对这段语法的默认理解是错的**，只能抢在它前面。
 * 其余扩展（任务列表 / 提示框）都还在树上做。
 *
 * ## 定界符：`$…$` 与 `$$…$$`
 *
 * | 形态 | 规则 |
 * |---|---|
 * | 行内 `$…$` | 跟 **pandoc 的 `tex_math_dollars`**：开 `$` 后一位不能是空白；闭 `$` 前一位不能是空白；闭 `$` 后一位不能是数字；不跨行 |
 * | 行内 `$$…$$` | **不认**。开 `$` 的两侧都不许紧邻另一个 `$`，所以 `a$$x$$b` 整段留字面。显示模式只在块级成立，见下 |
 * | 行内 `\$` | 公式**内部**的 `\$` 是字面美元号（扫描时跳过转义对），不是定界符 |
 * | 块级 `$$…$$` | 行首（缩进 < 4）的 `$$` 起、到**结束于 `$$` 的那一行**止；可单行也可多行 |
 * | 围栏 ` ```math ` | `info` 首词是 `math` 的围栏代码块（大小写不敏感） |
 *
 * **为什么行内不认 `$$`**：`$$` 中间夹一段显示公式，在 HTML 里没有对应的语义
 * （一个块级公式塞进 `<p>` 里）。**只在块级认**这条规则让"这里到底是行内还是块级"
 * 永远由位置决定，不用猜。
 *
 * **为什么块级不许跨空行**：`$$` 是很容易在正文里手滑打出来的东西（比如写
 * "价格是 $$20"）。允许跨空行的话，一个没闭合的 `$$` 会先把后面几百行吞进
 * 候选，再在 EOF 处发现没闭合而整体放弃 —— 虽然最终结果仍是"不认"，
 * 但中间的扫描代价与"看起来什么都没发生"的诊断难度都不值得。
 *
 * 缩进 ≥ 4 的行**留给缩进代码块**：`    $$x$$` 必须是代码，不能是公式。
 * 块规则开头有一条与 markdown-it 的 `code` 规则**逐字相同**的判据
 * （`sCount - blkIndent >= 4`）来保证这件事 —— ⚠️ 但实测它今天轮不到，
 * 理由见 `mathBlockRule` 里的注释（别被这条描述骗了，它不是在说
 * "少了它就会被抢走"）。
 *
 * ## 代码里为什么自动不认
 *
 * 反引号扫描器在**遇到反引号那一位**就把整段吃掉了，本文件的规则根本轮不到 ——
 * 与脚注那边"行内代码赢"是同一个机制（`footnote.ts` 文件头记过）。
 * 这条是**免费**的，但**必须有测试钉住**：免费的性质最容易在重构里被无声弄丢。
 *
 * ## 节点形态
 *
 * ```text
 *   行内：<span data-latex="x^2" data-math="inline">x^2</span>
 *   块级：<div data-block="math" data-latex="x^2" data-math="display">x^2</div>
 * ```
 *
 * * **`data-latex` 装源码、同时把源码作为文本子节点**。两条都要：属性是渲染器的
 *   输入（DOM 之后可能被 KaTeX 换掉整棵子树，属性得先读到），文本是**没有 JS 时的
 *   兜底可见内容** —— §3 T4 的验收原话就是"解析失败时降级为可读源码而不是空白"。
 *   两者的值**必须一致**，测试里逐例核对（声明了却没人核对，等于没声明）。
 * * **`data-math` 显式写出 `inline` / `display`**，虽然"是不是块级"与"是不是显示模式"
 *   在今天完全等价 —— 但两者是**不同的概念**（将来可能有一个行内的显示公式），
 *   让渲染器去推断 `tag` 或 `data-block` 是把一个语义判断藏在结构里。
 * * `data-block="math"` 与 `chart` / `code` 一样，是**块注册表**的匹配键
 *   （`blocks.ts` 的 `math` 插件按它认领）。
 * * 属性按**字母序**写：`html.ts` 与 `mount.ts` 都按 `Object.entries` 的顺序落字节 /
 *   落 DOM，顺序不同就是两条路径的产物不一致。
 */

import { type StateBlock, type StateInline, type MarkdownIt } from 'markdown-it';

import { element, flattenText, isElement, type ElementNode, type RenderNode, text } from '../node.ts';

/** 公式源码的属性名。生态里的惯例（KaTeX 周边工具按它找源码）。 */
export const MATH_SOURCE_ATTR = 'data-latex';

/** 形态属性：`inline` 或 `display`。 */
export const MATH_ATTR = 'data-math';

/** 行内形态的取值。 */
export const MATH_INLINE_VALUE = 'inline';

/** 显示形态的取值。 */
export const MATH_DISPLAY_VALUE = 'display';

/** 块注册表（`blocks.ts`）用来认领公式块的属性。 */
export const MATH_BLOCK_ATTR = 'data-block';

/** `MATH_BLOCK_ATTR` 在公式块上的取值。 */
export const MATH_BLOCK_VALUE = 'math';

/** `info` 首词是它时，围栏代码块按**显示公式**处理。 */
export const MATH_FENCE_LANGUAGE = 'math';

/** 从公式节点读回来的东西。 */
export interface MathSource {
  /** TeX 源码，不含定界符。 */
  readonly source: string;
  /** 是不是显示模式。 */
  readonly displayMode: boolean;
}

const CH_DOLLAR = 0x24;
const CH_SPACE = 0x20;
const CH_TAB = 0x09;
const CH_LF = 0x0a;
const CH_CR = 0x0d;
const CH_BACKSLASH = 0x5c;
const CH_ZERO = 0x30;
const CH_NINE = 0x39;

/**
 * 显示模式的公式内容做一次 `trim()`。
 *
 * `$$` 与 ```` ```math ```` 两条路径都把定界符之外的换行 / 缩进留在内容里了，
 * 而 TeX 顶层的首尾空白没有任何意义 —— 去掉它，`MathPlan` 报出来的源码
 * 就是用户真正写的那个式子，而不是带了三个换行的版本。
 */
export function displaySource(raw: string): string {
  return raw.trim();
}

/**
 * 造一个公式节点。
 *
 * 一个工厂同时管两种形态，而不是两个函数：形态的差别只有"标签 + 有没有
 * `data-block`"，分开写会让"属性和文本必须一致"这条不变量有两个实现。
 */
export function mathElement(source: string, displayMode: boolean): ElementNode {
  if (displayMode) {
    return element(
      'div',
      {
        [MATH_BLOCK_ATTR]: MATH_BLOCK_VALUE,
        [MATH_SOURCE_ATTR]: source,
        [MATH_ATTR]: MATH_DISPLAY_VALUE,
      },
      [text(source)],
    );
  }

  return element(
    'span',
    {
      [MATH_SOURCE_ATTR]: source,
      [MATH_ATTR]: MATH_INLINE_VALUE,
    },
    [text(source)],
  );
}

/**
 * 从一个渲染树节点读回公式源码。**不是公式节点就返回 `null`**。
 *
 * 源码优先取属性；属性不在时退回**可见文本**。这不是"多余的分支"：属性是
 * 渲染器的输入、文本是用户的兜底可见内容，两者都不该让内容消失 ——
 * 手造 / 组合出来的树（测试、将来的增量解析）可能只有其中一样。
 * 两条都在时是否一致，由 `syntax.test.ts` 逐例核对。
 */
export function readMath(node: RenderNode): MathSource | null {
  if (!isElement(node)) {
    return null;
  }

  const mode = node.attrs[MATH_ATTR];
  if (mode !== MATH_INLINE_VALUE && mode !== MATH_DISPLAY_VALUE) {
    return null;
  }

  const source = node.attrs[MATH_SOURCE_ATTR] ?? flattenText(node.children);
  return { source, displayMode: mode === MATH_DISPLAY_VALUE };
}

/**
 * 行内规则：认出 `$…$`。
 *
 * 与 `footnoteRef` 一样，注册位置本身**不承重**（没有别的规则认 `$` ——
 * markdown-it 的 `text` 规则把 `$`（码位 36）列在 terminator 里，
 * 走到这一位就停下让后面的规则接手）。写出来只是为了让两处行内规则排在一起。
 *
 * ## ⚠️ `silent` 是"别产 token"，**不是**"别动游标"（这条踩过一次，会直接抛）
 *
 * 第一版写成"`silent` 时一个字节都不改"，结果 `[$x$](url)` 当场崩：
 *
 * ```text
 *   Error: inline rule didn't increment state.pos
 *     at ParserInline.skipToken  ← 由 link 规则的 parseLinkLabel 调用
 * ```
 *
 * markdown-it 在 `skipToken` 里**断言**"返回 `true` 的规则必须让 `state.pos` 前进"：
 *
 * ```js
 * if (pos >= state.pos) throw new Error("inline rule didn't increment state.pos");
 * ```
 *
 * 它拿 `silent` 调规则只是为了"跳过这一段、不要产出 token"，游标照样要动。
 * `footnoteRef` 里那句 `state.pos = pos + 1` 写在 `if (!silent)` **外面**，
 * 正是这个道理 —— 现在能说清它为什么必须在外头了。
 *
 * 好在这是个**抛错**而不是静默错：真静默的话，后果是链接标签里的公式
 * 把解析游标留在原地，整段文档被切碎且没有任何提示。
 */
function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const max = state.posMax;
  const start = state.pos;

  if (src.charCodeAt(start) !== CH_DOLLAR) {
    return false;
  }
  // 最短的合法形态是 `$x$`。
  if (start + 2 >= max) {
    return false;
  }

  // 开 `$` 的**两侧**都不许紧邻另一个 `$`：`$$…$$` 是显示模式的写法，而行内不认
  // 显示模式（见文件头）。少了"前一位"这一半，`a$$x$$b` 会被切成
  // `a$` + 公式(x) + `$b` —— 看起来像"公式莫名其妙冒出来一截"。
  // 注意 `start > 0` 这一半：链接标签是**另起一次** inline 解析（源串是标签内容），
  // 标签开头就是 `$` 的那种写法不该被误判。
  if (start > 0 && src.charCodeAt(start - 1) === CH_DOLLAR) {
    return false;
  }

  const afterOpen = src.charCodeAt(start + 1);
  // 开定界符后一位不能是空白 —— 这条挡的正是 `价格 $5 到 $10 不等` 那种误判。
  if (afterOpen === CH_SPACE || afterOpen === CH_TAB) {
    return false;
  }
  // `$$` 是显示模式的开头，行内不认（见文件头）。顺带保证了下一条：
  // 内容一定非空 —— `pos === start + 1` 那种"紧接着就闭合"的情形已被这里排除。
  if (afterOpen === CH_DOLLAR) {
    return false;
  }

  let pos = start + 1;
  while (pos < max) {
    const code = src.charCodeAt(pos);
    if (code === CH_LF || code === CH_CR) {
      return false; // 行内公式不跨行
    }
    if (code === CH_BACKSLASH) {
      // TeX 里的 `\$` 是一个**字面美元号**，不是定界符 —— 跳过这一对。
      // 不跳的话 `$a\$b$` 会在 `\$` 的 `$` 处就收尾，得到内容 `a\`。
      pos += 2;
      continue;
    }
    if (code === CH_DOLLAR) {
      break;
    }
    pos += 1;
  }
  if (pos >= max) {
    return false;
  }

  const beforeClose = src.charCodeAt(pos - 1);
  if (beforeClose === CH_SPACE || beforeClose === CH_TAB) {
    return false;
  }
  // 闭定界符后一位不能是数字：`$x$2` 更可能是"$x$ 后面跟了个 2"，而不是公式。
  if (pos + 1 < max) {
    const afterClose = src.charCodeAt(pos + 1);
    if (afterClose >= CH_ZERO && afterClose <= CH_NINE) {
      return false;
    }
  }

  if (!silent) {
    const token = state.push('math_inline', '', 0);
    token.content = src.slice(start + 1, pos);
  }

  // ⚠️ 在 `if` **外面** —— 理由见上面那段。
  state.pos = pos + 1;
  return true;
}

/**
 * 块规则：认出 `$$…$$`（单行与多行）。
 *
 * 注册在 `fence` **之前**、并带 `alt: ['paragraph']` —— 后者让 `$$` 能**中断**
 * 上一段（`文字\n$$x$$` 里的公式成立），这也是 pandoc 的行为。
 */
function mathBlockRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const src = state.src;

  // 缩进 ≥ 4 留给缩进代码块 —— 与 markdown-it 的 `code` 规则**同一条判据**。
  //
  // ⚠️ 实测（7 个样本：顶层缩进 / 引用块内 / 列表项内 / 各种缩进量）：**删掉这条，
  // 行为完全不变** —— `code` 规则在 block ruler 里排在 `math_block` 前面，判据又
  // 逐字相同，所以 ≥ 4 缩进的行总是先被它消费掉。
  //
  // 留着它不是"今天能拦住什么"，而是不依赖"规则顺序恰好对我有利"：
  // 顺序一变（比如有人把 `math_block` 提到 `code` 前面），这里就是唯一防线。
  // 被公式抢走一个缩进代码块是**不报错的语义违背**，正该多一道。
  if (state.sCount[startLine]! - state.blkIndent >= 4) {
    return false;
  }

  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const firstMax = state.eMarks[startLine]!;

  if (start + 2 > firstMax) {
    return false;
  }
  if (src.charCodeAt(start) !== CH_DOLLAR || src.charCodeAt(start + 1) !== CH_DOLLAR) {
    return false;
  }

  const afterOpen = start + 2;
  const firstRest = src.slice(afterOpen, firstMax);

  let content: string;
  let lastLine: number;

  if (firstRest.trimEnd().endsWith('$$')) {
    // 单行形态 `$$…$$`。闭合取**最后一个** `$$`：`$$a$$ + $$b$$` 里的 TeX 是
    // `a$$ + $$b`，交给 KaTeX 去判它到底合不合法 —— 我们不做 TeX 语法分析。
    content = firstRest.slice(0, firstRest.lastIndexOf('$$'));
    lastLine = startLine;
  } else {
    const parts: string[] = [firstRest];
    let closing = -1;

    for (let line = startLine + 1; line < endLine; line += 1) {
      const lineStart = state.bMarks[line]! + state.tShift[line]!;
      const lineText = src.slice(lineStart, state.eMarks[line]!);

      // 空行 → 整体不认（理由见文件头）。
      if (lineText.trim() === '') {
        return false;
      }

      parts.push(lineText);
      if (lineText.trimEnd().endsWith('$$')) {
        closing = line;
        break;
      }
    }

    if (closing < 0) {
      return false; // 没闭合：交给段落，绝不吞掉后面的文档
    }

    const joined = parts.join('\n');
    content = joined.slice(0, joined.lastIndexOf('$$'));
    lastLine = closing;
  }

  const source = displaySource(content);
  if (source === '') {
    return false; // `$$$$` / `$$$$$$` 之类：空的显示公式没有意义，别产一个空块
  }

  // 探到"能匹配"就返回，**不改状态** —— 与行内规则的 `silent` 约定同理。
  if (silent) {
    return true;
  }

  const token = state.push('math_block', '', 0);
  token.block = true;
  token.content = source;
  token.markup = '$$';
  token.map = [startLine, lastLine + 1];
  state.line = lastLine + 1;

  return true;
}

/**
 * 把公式能力挂到引擎上。**渲染器里第二处注册 markdown-it 规则的地方**
 * （第一处是 `footnotePlugin`，见两者文件头）。
 *
 * ⚠️ 与 `footnotePlugin` 一样**不是幂等的**：markdown-it 的 ruler 只对 `at()`
 * 去重，`before` / `after` 都是追加。装两次的后果是行内规则跑两遍、块规则也跑两遍，
 * 而且不报错。`engineFor` 每个引擎只调一次，别在别处再调。
 */
export function mathPlugin(md: MarkdownIt): void {
  md.inline.ruler.after('image', 'math_inline', mathInlineRule);

  md.block.ruler.before('fence', 'math_block', mathBlockRule, { alt: ['paragraph'] });
}
