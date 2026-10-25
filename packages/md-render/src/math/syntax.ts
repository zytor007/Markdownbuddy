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
 * ⚠️ 上面这张表是**阅读态**（`mathInlineRule` + `mathBlockRule`）的口径。
 * 编辑态走两个**扫描器**：行内 `findInlineMath`、块级 `findBlockMath` ——
 * 它们逐条镜像这张表，而"镜像得对不对"由 `syntax.test.ts` 里**与真 markdown-it
 * 对拍**的用例守着（工作约定 14：从上游读出来的规则要用参考实现实测校验）。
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
 * 源码里的一段区间。**半开**，与 `md-editor` 的 `SourceRange` 同形。
 *
 * 定义在这里而不是从 `md-editor` 引进来的理由很直接：`md-render` **不依赖**
 * `md-editor`（依赖方向是反的）。两处同形是**结构上的一致**，不是靠 import 维持的。
 */
export interface MathRange {
  readonly from: number;
  readonly to: number;
}

/**
 * "这一行的内容从哪里开始"——**由调用方注入**（编辑态问语法树，见 `md-editor`
 * 的 `prefix.ts`）。`null` 表示这一行**不能起一个块**（引用里的懒惰续行）。
 *
 * ## 为什么它是个参数，而不是本文件自己算
 *
 * 剥块级前缀（`>` / `- ` / `1. `）要处理嵌套引用、懒惰续行、制表符展开 ——
 * 那是**块解析器**的活。本仓的立场是"一定会漏的活不干第二遍"，所以：
 *
 * * **边界判据**（`$$` 在哪开、在哪收、空行即弃）留在本文件；
 * * **结构判据**（这一行的内容起点）由调用方注入。
 *
 * 不注入时本文件的扫描器退化成"只看行首"——那是**保守**那一侧（少认，
 * 编辑态照旧显示源码，一个字都不丢）。
 *
 * ⚠️ 与 `md-editor` 的 `LineContentResolver` 同形，理由同 `MathRange`。
 */
export type LineContentResolver = (lineStart: number, lineEnd: number) => number | null;

/**
 * `start` 处能不能开一个行内公式？**能就交回闭定界符 `$` 的下标**（不是它的后一位）。
 *
 * ## 这是"哪一段是公式"的**唯一一份判据**
 *
 * 两个消费者：
 *
 * | 消费者 | 谁负责**走位** | 用它干什么 |
 * |---|---|---|
 * | markdown-it 的行内 tokenizer（阅读态） | tokenizer 自己（它按规则优先级走） | 在它走到某个 `$` 时问一句 |
 * | `findInlineMath`（编辑态） | 那个函数 | 从左到右扫，遇到 `$` 就问一句 |
 *
 * 走位一定有**两份**（tokenizer 是 markdown-it 的，我们改不了），但"边界在哪"
 * 只有这一份 —— 两份走位 + 两份判据才是真正的分叉源。
 *
 * ## 判据逐条（每一条都对着一个具体的误判）
 *
 * | 条件 | 挡的是什么 |
 * |---|---|
 * | 最短 `$x$`（`start + 2 >= max` 即否） | 行尾那个孤零零的 `$` |
 * | 前一位不是 `$` | `a$$x$$b` 被切成 `a$` + 公式 + `$b`（显示模式只许出现在块级） |
 * | 后一位不是空白 | `价格 $5 到 $10 不等` —— 这一条正是为它写的 |
 * | 后一位不是 `$` | `$$` 是显示模式的开头，顺带保证内容非空 |
 * | 内容里不跨 `\n` / `\r` | 行内公式不跨行（跨行只可能是块级） |
 * | 内容里的 `\<任意字符>` 成对跳过 | TeX 的 `\$` 是**字面美元号**，不是定界符。不跳的话 `$a\$b$` 会在 `\$` 的 `$` 处收尾、得到内容 `a\` |
 * | 闭定界符前一位不是空白 | `$ x$` 的收尾不算收尾 |
 * | 闭定界符后一位不是数字 | `$x$2` 更像"$x$ 后面跟了个 2"，不是公式 |
 *
 * ⚠️ **反斜杠那一条只认"成对跳过"，不认"前一位是不是 `\`"** —— 差别在
 * `$a\$$`：前一位是 `$`，成对跳过是对的（TeX 内容是 `a\$`），
 * 而"前一位是 `\` 就不认"会把一个合法公式毙掉。
 *
 * ⚠️ 本函数**不判**"这个 `$` 是不是被转义的"（`\$x$`）—— 那是**走位**的事，
 * 由上层按 markdown-it 的 `escape` 规则成对消费掉（见 `findInlineMath`）。
 * 把两件事混在一起的话，`$a\$$` 与 `\$x$` 里必然有一个是错的。
 */
export function scanInlineMathAt(source: string, start: number, max: number): number | null {
  if (source.charCodeAt(start) !== CH_DOLLAR) {
    return null;
  }
  // 最短的合法形态是 `$x$`。
  if (start + 2 >= max) {
    return null;
  }

  // 开 `$` 的**两侧**都不许紧邻另一个 `$`：`$$…$$` 是显示模式的写法，而行内不认
  // 显示模式（见文件头）。少了"前一位"这一半，`a$$x$$b` 会被切成
  // `a$` + 公式(x) + `$b` —— 看起来像"公式莫名其妙冒出来一截"。
  //
  // ⚠️ 这一句原来写的是 `if (start > 0 && source.charCodeAt(start - 1) === CH_DOLLAR)`，
  // 注释还说 `start > 0` 那半截是"链接标签只认 `$` 开头"要用的 —— **两处都不对**：
  // `start === 0` 时 `charCodeAt(-1)` 是 `NaN`，判等自然为假，有没有那半截结果一模一样。
  // 差分探针实测（1574 条语料 × 每个起点 × 4 个窗口，三跑 sha256 相同）**0 处差异**
  // ⇒ 那半截按"造不出区分输入的守卫"删掉（工作约定 23），注释也按实测改准（工作约定 6）。
  if (source.charCodeAt(start - 1) === CH_DOLLAR) {
    return null;
  }

  const afterOpen = source.charCodeAt(start + 1);
  // 开定界符后一位不能是空白 —— 这条挡的正是 `价格 $5 到 $10 不等` 那种误判。
  if (afterOpen === CH_SPACE || afterOpen === CH_TAB) {
    return null;
  }
  // `$$` 是显示模式的开头，行内不认（见文件头）。顺带保证了下一条：
  // 内容一定非空 —— `pos === start + 1` 那种"紧接着就闭合"的情形已被这里排除。
  if (afterOpen === CH_DOLLAR) {
    return null;
  }

  let pos = start + 1;
  while (pos < max) {
    const code = source.charCodeAt(pos);
    if (code === CH_LF || code === CH_CR) {
      return null; // 行内公式不跨行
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
    return null;
  }

  const beforeClose = source.charCodeAt(pos - 1);
  if (beforeClose === CH_SPACE || beforeClose === CH_TAB) {
    return null;
  }
  // 闭定界符后一位不能是数字：`$x$2` 更可能是"$x$ 后面跟了个 2"，而不是公式。
  if (pos + 1 < max) {
    const afterClose = source.charCodeAt(pos + 1);
    if (afterClose >= CH_ZERO && afterClose <= CH_NINE) {
      return null;
    }
  }

  return pos;
}

/**
 * markdown-it 的 `isMdAsciiPunct`：ASCII 标点（`!`–`/`、`:`–`@`、`[`–`` ` ``、`{`–`~`）。
 *
 * 用它来判"这个反斜杠能不能吃掉下一个字符"。**必须与上游同口径** ——
 * 写窄了（比如只认 `\$`）会让 `\\$x$` 判错：`\\` 是"转义后的反斜杠"，
 * 后面那个 `$` **没有**被转义、公式成立；而"只认 `\$`"的走位会在 `\` 处停滞，
 * 于是把合法的公式整个漏掉。
 *
 * 这是一条**从上游读出来的规则**，所以它有实测校验：`syntax.test.ts` 里
 * 那组用例拿真 markdown-it + `mathPlugin` 的 token 流与 `findInlineMath`
 * 的结果逐条对拍（工作约定 14）。
 */
function isAsciiPunct(code: number): boolean {
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

/**
 * 在 `range` 里找出全部行内公式。**编辑态的那条入口**（阅读态走 tokenizer）。
 *
 * ## 为什么走位要**自己写一遍**，而边界判据不写
 *
 * markdown-it 的 tokenizer 在同一个位置上会按规则优先级依次试
 * （`escape` → `backticks` → … → `image` → `math_inline`）。我们这一段只做
 * 其中两件事：
 *
 * 1. **反斜杠成对消费**（`escape` 规则的角色）—— 少了它，`\$x$` 会被算成公式。
 *    这一条**不是**"多写一遍规则"：它是"谁负责走位"的必要组成，
 *    而判据仍然只在 `scanInlineMathAt` 里。
 * 2. **遇到 `$` 就问一句**（`math_inline` 规则的角色）。
 *
 * 剩下那些优先级更高的规则（行内代码、链接、自动链接……）**不在这里重复实现** ——
 * 编辑态用**语法树**把它们挡掉（`md-editor` 的 `MATH_BLOCKED_NODES`）。
 * 从树里读"这一段是行内代码"比在源码上再写一遍扫描器可靠得多。
 *
 * ## ⚠️ 不跨行是**免费**的，而且是这一段能被逐行调用的前提
 *
 * 行内公式不跨行（`scanInlineMathAt` 见到 `\n` 就否），所以
 * "整个文档里有哪些行内公式"可以拆成"每一行各自扫一遍"——
 * 编辑态只扫**视口内那几行**，成本与文档大小无关。调用方按行切窗
 * （`md-editor` 的 `plan.ts` 就是这么调的）。
 *
 * @param range 扫描窗口。**只是裁剪**：`start > 0` 那一半看的仍是**真**前一个字符
 *   （与 tokenizer 里"段落内容自成串"的口径不同，见 `syntax.test.ts` 那组用例）。
 */
export function findInlineMath(source: string, range: MathRange): readonly MathRange[] {
  const found: MathRange[] = [];
  const max = range.to;
  let pos = range.from;

  while (pos < max) {
    const code = source.charCodeAt(pos);
    // `escape` 的角色：`\` + ASCII 标点 是一个整体，游标一次走两位。
    // ⚠️ 必须在 `$` 那一支**之前** —— 反了的话 `\\$x$` 里的 `$` 会被当成开头。
    if (code === CH_BACKSLASH && isAsciiPunct(source.charCodeAt(pos + 1))) {
      pos += 2;
      continue;
    }
    if (code === CH_DOLLAR) {
      const end = scanInlineMathAt(source, pos, max);
      if (end !== null) {
        found.push({ from: pos, to: end + 1 });
        pos = end + 1;
        continue;
      }
    }
    pos += 1;
  }

  return found;
}

// ---------------------------------------------------------------------------
// 块级 `$$…$$`：编辑态的第二来源（与行内**不是**同一件事）
// ---------------------------------------------------------------------------

/** 一行的区间。**不含换行符** —— `slice(start, end)` 就是这一行的正文。 */
interface LineBounds {
  readonly start: number;
  readonly end: number;
}

/** `start` 处那一行的边界。`start` 必须是行首。 */
function lineBoundsAt(source: string, start: number): LineBounds {
  const newline = source.indexOf('\n', start);
  return { start, end: newline === -1 ? source.length : newline };
}

/** `offset` 所在行的行首。 */
function lineStartOf(source: string, offset: number): number {
  const clamped = offset >= source.length ? source.length : offset;
  if (clamped === 0) {
    return 0;
  }
  return source.lastIndexOf('\n', clamped - 1) + 1;
}

/** 上一行的行首（`start` 是行首；`start === 0` 时交回 `0`）。 */
function previousLineStart(source: string, start: number): number {
  if (start === 0) {
    return 0;
  }
  return source.lastIndexOf('\n', start - 2) + 1;
}

/** 这一行是不是空行（只含空白，可以含 `\r`）。 */
function isBlankLine(source: string, line: LineBounds): boolean {
  for (let pos = line.start; pos < line.end; pos += 1) {
    const code = source.charCodeAt(pos);
    if (code !== CH_SPACE && code !== CH_TAB && code !== CH_CR) {
      return false;
    }
  }
  return true;
}

/**
 * 这一行的**内容起点**（跳过前导空白）。缩进 ≥ 4 列时交回 `null`（留给缩进代码块）。
 *
 * 制表符按 Markdown 的规矩**展开到 4 的倍数**再计入列数 —— 与 markdown-it 的
 * `sCount` 同口径。实测：`\t$$x$$` 在阅读态是缩进代码块（`CodeBlock`），
 * 按"一个制表符算一列"会把它判成公式，那是**多认**（内容被吃掉）。
 */
function contentStartAt(source: string, line: LineBounds): number | null {
  let column = 0;
  let pos = line.start;
  while (pos < line.end) {
    const code = source.charCodeAt(pos);
    if (code === CH_SPACE) {
      column += 1;
    } else if (code === CH_TAB) {
      column += 4 - (column % 4);
    } else if (code === CH_CR) {
      // 行尾的 `\r` 当空白跳过，但不计列数（CRLF 文档）。
    } else {
      break;
    }
    pos += 1;
  }
  return column >= 4 ? null : pos;
}

/**
 * 向后回溯到一个**安全起点**：上一个空行之后的第一个行首（或文档头）。
 *
 * ## 为什么需要它 —— 不然"滚进块中间"时公式会闪
 *
 * 调用方给的是**视口**。视口可能落在一条块级公式的**中间**，那时
 * "从视口开始往后扫"永远找不到那条公式的开头 `$$` ⇒ 装饰**时有时无**，
 * 而症状是滚动时公式一会儿画出来一会儿塌回源码（不报错）。
 *
 * 安全起点的依据是一条**实测过的性质**：块级公式**不跨空行**
 * （`mathBlockRule` 的循环里一个空行就整体放弃）⇒ 公式的开头 `$$`
 * 一定在"上一个空行"之后。所以从那里开始扫，一定能看到完整的公式。
 *
 * ⚠️ **代价的上界**是"这一段没有空行的内容有多长"（一个段落 / 列表 / 引用块），
 * **与文档大小无关**。它不是 O(1)，但也不会随文档线性增长 ——
 * 与 `lines.ts` 那两个 `indexOf` 是同一种取舍（不建行表）。
 */
function safeScanStart(source: string, from: number): number {
  const origin = lineStartOf(source, from);
  let start = origin;
  for (;;) {
    if (start === 0) {
      return 0;
    }
    const previous = previousLineStart(source, start);
    if (isBlankLine(source, lineBoundsAt(source, previous))) {
      return start;
    }
    start = previous;
  }
}

/**
 * 从 `openStart`（行首那个开 `$$` 的下标）试着认一条块级公式。
 *
 * **逐条镜像 `mathBlockRule`**（顺序、判据、切片方式都对齐），因为它就是阅读态
 * 那边同一段语法的判据。两条不变量：
 *
 * * 单行形态要求**整行 trimEnd 之后以 `$$` 收尾**，闭合取**最后一个** `$$`
 *   （`$$a$$ + $$b$$` 的 TeX 交给 KaTeX 去判合法性 —— 我们不做 TeX 语法分析）；
 * * 多行形态把**每一行的内容起点到行尾**（原样，不 trim）push 进 `parts`，
 *   **含收尾那一行**，再 `join('\n')` 后按最后一个 `$$` 切 —— 与上游逐字同法。
 *   一个空白行即整体放弃（绝不吞掉后面的文档）。
 */
function scanBlockMathAt(
  source: string,
  openStart: number,
  openLine: LineBounds,
  contentStartOf?: LineContentResolver,
): MathRange | null {
  if (openStart + 2 > openLine.end) {
    return null;
  }

  const firstRest = source.slice(openStart + 2, openLine.end);
  let content: string;
  let lastLineEnd: number;

  if (firstRest.trimEnd().endsWith('$$')) {
    content = firstRest.slice(0, firstRest.lastIndexOf('$$'));
    lastLineEnd = openLine.end;
  } else {
    const parts: string[] = [firstRest];
    let closingEnd = -1;
    let cursor = openLine.end + 1;
    while (cursor < source.length) {
      const line = lineBoundsAt(source, cursor);
      // 续行也要剥前缀：`> $$x\n>\n> y$$` 里那个"只有 `>`"的行，剥完之后是空行，
      // 而"空行即弃"正是 `mathBlockRule` 的规则。不剥的话那一行会被当成内容 `>`，
      // 于是整段被认成一条公式 —— 阅读态是两段文字。
      //
      // ⚠️ 注入器说 `null`（懒惰续行）时**退回行首**，不是整体放弃：
      // `> $$x\ny$$` 的第二行没有 `>`，而阅读态**照样**把它算进公式
      // （`mathBlockRule` 的循环按 `endLine` 走，而引用的 `endLine` 含懒惰续行）
      // —— 实测 `["x\ny"]`。退回行首正好对上那个口径。
      const base =
        contentStartOf === undefined
          ? line.start
          : (contentStartOf(line.start, line.end) ?? line.start);
      const start = contentStartAt(source, { start: base, end: line.end }) ?? line.start;
      const text = source.slice(start, line.end);
      if (text.trim() === '') {
        return null; // 空行 → 整体不认（与 `mathBlockRule` 同一条）
      }
      parts.push(text);
      if (text.trimEnd().endsWith('$$')) {
        closingEnd = line.end;
        break;
      }
      cursor = line.end + 1;
    }
    if (closingEnd < 0) {
      return null; // 没闭合：交给段落，绝不吞掉后面的文档
    }
    const joined = parts.join('\n');
    content = joined.slice(0, joined.lastIndexOf('$$'));
    lastLineEnd = closingEnd;
  }

  if (displaySource(content) === '') {
    return null; // 空的显示公式没有意义，别产一个空块
  }
  return { from: openStart, to: lastLineEnd };
}

/**
 * 在 `range` 里找出全部**块级公式**（`$$…$$`，含定界符）。**编辑态的那条入口**。
 *
 * ## 与 `findInlineMath` 的三处不同（每处都对应一个新的坏法）
 *
 * | | 行内 | 块级 |
 * |---|---|---|
 * | 窗口 | 是**裁剪**：`$` 必须在窗口内，扫描绝不越过 `to` | 只决定"哪些公式**与我相交**"：公式可以**越过** `to` |
 * | 起点 | 就是 `range.from` | **往前回溯到上一个空行**（见 `safeScanStart`） |
 * | 多行 | 免费（`scanInlineMathAt` 见到换行就否） | 本来就要跨行 —— 所以窗口必须往前撑 |
 *
 * 第二条与第三条是**同一个理由的两面**：调用方给的是视口，而一条块级公式可以
 * 比视口高。少了回溯，"滚进块中间"时装饰会时有时无。
 *
 * ## 交回的是**完整**的区间，
 * 调用方拿它做 `block-replace`：`from` 在行首、`to` 在收尾那一行的行尾（或文件尾）。
 *
 * ## ⚠️ 已知偏离（方向一律保守：编辑态照旧显示源码，**不丢内容**）
 *
 * 裸扫描器只看**行首那个 `$$`**，所以它不认识"块级前缀"被剥掉之后才成立的写法。
 * 探针实测（真 markdown-it 对拍）：
 *
 * | 写法 | 阅读态 | 不注入 `contentStartOf` | 注入之后 |
 * |---|---|---|---|
 * | `> $$x$$` | 公式 | 不给 | **给**（内容起点由语法树答：`Paragraph.from`） |
 * | `- $$x$$` / `1. $$x$$` | 公式 | 不给 | **给** |
 * | `> a\n$$x$$` | 字面文字（懒惰续行） | **给**（多认） | **不给**（注入器答 `null`） |
 *
 * 中间那一列是"不注入"时的行为，也就是**本文件单独被调用**时的行为 ——
 * 编辑态永远注入（`apps/desktop` 的 `PLAN_INJECTIONS`），所以那一列只在测试里见得到。
 *
 * 反方向的偏离（扫描器**多认**）也必须由调用方挡住，实测有两类：
 * 围栏代码块里的 `$$`、缩进代码块里的 `$$`。前者挡不住会**藏掉代码**，
 * 所以 `md-editor` 的 `MATH_BLOCK_BLOCKED_NODES` 是这条链的必要一环，
 * **不是**"顺手加的保险"。
 *
 * @param contentStartOf 这一行的内容起点（见 `LineContentResolver`）。不传时按
 *   "行首 + 缩进 < 4"算，也就是本文件头注那张表里"不注入"那一列。
 */
export function findBlockMath(
  source: string,
  range: MathRange,
  contentStartOf?: LineContentResolver,
): readonly MathRange[] {
  const found: MathRange[] = [];
  if (range.from >= range.to) {
    return found;
  }

  let cursor = safeScanStart(source, range.from);
  while (cursor < range.to) {
    const line = lineBoundsAt(source, cursor);
    const base =
      contentStartOf === undefined ? cursor : contentStartOf(line.start, line.end);
    const openStart = base === null ? null : contentStartAt(source, { start: base, end: line.end });
    if (
      openStart !== null &&
      source.charCodeAt(openStart) === CH_DOLLAR &&
      source.charCodeAt(openStart + 1) === CH_DOLLAR
    ) {
      const block = scanBlockMathAt(source, openStart, line, contentStartOf);
      if (block !== null) {
        // 只要**与我相交**的：回溯会把上游那些完全在窗口之前的公式也带出来。
        if (block.to > range.from) {
          found.push(block);
        }
        cursor = block.to + 1;
        continue;
      }
    }
    cursor = line.end + 1;
  }

  return found;
}

/**
 * 行内规则：认出 `$…$`。**边界判据全在 `scanInlineMathAt` 里**，这里只做接驳。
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
 * 正是这个道理 —— 现在能说清它为什么必须在外头了。这次重写之后，这一条
 * 被 `scanInlineMathAt` 的返回值结构性地保证了：`end` 一定 `>= start + 2`。
 *
 * 好在这是个**抛错**而不是静默错：真静默的话，后果是链接标签里的公式
 * 把解析游标留在原地，整段文档被切碎且没有任何提示。
 */
function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const start = state.pos;
  const end = scanInlineMathAt(state.src, start, state.posMax);
  if (end === null) {
    return false;
  }

  if (!silent) {
    const token = state.push('math_inline', '', 0);
    token.content = state.src.slice(start + 1, end);
  }

  // ⚠️ 在 `if` **外面** —— 理由见上面那段。
  state.pos = end + 1;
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
