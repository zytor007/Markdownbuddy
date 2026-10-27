/**
 * 脚注：`[^1]` 引用 + `[^1]: 内容` 定义。
 *
 * ## 为什么它**不能**像任务列表 / 提示框那样做成"渲染树上的工序"
 *
 * 那两道工序的做法是：让 markdown-it 照常解析，然后在**渲染树**上改。
 * 脚注走不通 —— 裸 markdown-it 会把定义**当成 CommonMark 的链接引用定义**吃掉：
 *
 * ```text
 *   正文[^1]
 *
 *   [^1]: 脚注内容
 * ```
 *
 * `[^1]: 脚注内容` 完全符合 `[label]: destination` 的语法，于是 markdown-it 把它
 * 存进 `env.references`（**不进 token 流**），而正文里的 `[^1]` 被解析成
 * `<a href="%E8%84%9A%E6%B3%A8%E5%86%85%E5%AE%B9">^1</a>` ——
 * 定义正文已经被百分号编码成了一个 URL，**再也拿不回来**。
 * 而且它还是个"看内容说话"的坑：`[^1]: 带 **加粗** 的正文` 因为目标里有空格而
 * **不是**合法链接目标，于是定义又原样留成段落。同一份语法有两副面孔。
 *
 * 结论：必须**在 token 流之前**拦（块规则 + 行内规则），这也是上游
 * `markdown-it-footnote` 的做法。于是本文件成了渲染器里**注册 markdown-it
 * 规则的两处之一**（另一处是 `math/syntax.ts`，理由同为"引擎对这段语法的默认
 * 理解是错的"）—— `render.ts` 只负责把产出的 token 翻译成渲染树。
 *
 * ## 三条规则各自做的事（读代码前先看这张图）
 *
 * ```text
 *   footnote_def  块规则   认出 `[^x]:`，产一对 `footnote_def_open/close` token
 *                        （定义体在它们中间，正常参与后面的解析）
 *   footnote_ref  行内规则  认出 `[^x]`（只在有定义时），产 `footnote_ref` token，
 *                        并在这里定下"首次引用顺序"
 *   footnote_tail core 规则  在**行内工序之后**把定义那一段从主流里摘下来，
 *                        拼成文末的脚注区追加到末尾
 * ```
 *
 * ## 为什么定义必须**留在 token 流里**直到最后（一个已经踩过的坑）
 *
 * 直觉上更"干净"的做法是：块规则认领 `[^x]:` 之后立刻把定义体从 `state.tokens`
 * 里 `splice` 走、收进 `env`，核心规则再用它拼脚注区。**这条路是错的**，
 * 而且错得很安静：
 *
 * markdown-it 的核心工序顺序是 `block` → **`inline`** → `linkify` → …。
 * `block` 只产出 `inline` token（`content` 是源码原文、`children` 还是空数组），
 * 真正把 `content` 解析成行内节点的是**下一个工序** `inline` —— 而它只遍历
 * `state.tokens`。定义体一旦在块阶段就被摘走，就再也等不到那一步：
 *
 * ```text
 *   摘早了：`<li><p></p></li>`   ← 正文一个字都没有，也不报错
 *   摘对了：`<li><p>正文 ↩</p></li>`
 * ```
 *
 * 所以定义必须**照常进流、照常被 inline 工序处理**，只在最后（`after('inline')`）
 * 才被摘下来搬家。这也就是上游 `markdown-it-footnote` 的形状 —— 现在能说清
 * 它为什么必须是这个形状了：不是因为它想不到更短的写法，而是因为更短的写法会
 * 把定义体的行内解析整个跳过。
 *
 * 代价是流里有一对**永远不被渲染**的 token 类型（`footnote_def_open/close` 只当
 * 标记用，`render.ts` 不需要认识它们）。拿它们换掉一个静默丢内容的失效模式，划算。
 *
 * ## 判据来源
 *
 * ①**语法**来自产品方案 §4.5（「行内上标数字，点击跳转；文末脚注区自动生成，
 * 带返回链接」）。②**行为**没有规范可依 —— 脚注**不在 GFM 0.29 规范里**
 * （两份门禁语料里含 `[^` 的用例是 **0 条**），所以门禁对这个能力**零覆盖**。
 * 判据全部来自**参考实现实测**：GitHub 官方 `POST /markdown`（`mode: gfm`），
 * 25 个探针，下面每条规则后面都挂着探针名字，`footnote.test.ts` 里逐条钉住。
 *
 * ## 实测锚定的规则
 *
 * 1. **编号按"首次引用顺序"**，不是定义顺序（`order-ref`：`a[^b] b[^a]` 配
 *    `[^a]: A` / `[^b]: B` → 引用处编号是 1(b) / 2(a)，脚注区里 **B 也排在 A 前面**）。
 * 2. **没被引用的定义整块消失**（`def-only`）—— 不是"留着但不编号"，是**没有**。
 * 3. **一条引用都没有 → 连脚注区都不产**（`def-only` 里没有 `<section>`）。
 * 4. **同一个脚注被引用多次**：脚注项只有一条，引用处各自独立（第 2 个起
 *    id 加 `-2` `-3`），脚注项末尾**每个引用各给一个返回链接**，
 *    第 2 个起是 `↩²`（`reuse` / `reuse-three`）。
 * 5. **返回链接落在最后一个块里**（`multiline` / `nested-blocks` / `inline-format`）：
 *    最后是段落 → 追加在段尾行内；最后是列表 / 代码块 / **空定义**（`empty-def`）→
 *    作为脚注项的直接子节点。
 * 6. **定义体是真 Markdown**：段落、列表、代码块、行内格式都照常解析
 *    （`multiline` / `nested-blocks` / `inline-format`）。
 * 7. **标签大小写不敏感**（`label-upper`：`[^A]` 能引到 `[^a]: …`）。
 * 8. **标签里不能有空白**（`label-space`：`[^n o]` 不是引用）；`_` `-` `:` 都可以。
 * 9. **定义可以出现在任意块容器里**（`def-in-list` / `def-in-bq`）——
 *    而且容器**会留下空壳**（空 `<blockquote>` / 空 `<li>`），这一点也跟 GitHub 一致。
 * 10. **定义与上一段之间不需要空行**（`no-blank-line`：`a[^1]` 下一行就是定义）。
 * 11. **代码里不认**：`` `[^1]` ``（`code-span`）与围栏里的定义（`def-in-fence`）都是字面文本。
 * 12. **没有 `^[行内脚注]` 这种写法**（`inline-caret`：GitHub 输出字面文本）。
 *     上游 `markdown-it-footnote` 有这条扩展，我们**故意不注册**。
 *
 * ## 与上游 markdown-it-footnote 的三处有意偏离
 *
 * 1. **标签大小写不敏感**（上游按字面匹配，敏感）。规则 7 是实测结论，以实测为准。
 * 2. **不注册 `^[...]` 行内语法**（规则 12）。
 * 3. **标签里连制表符一起挡**（上游只挡空格）。没有探针能区分这两种写法，
 *    而"定义侧与引用侧同一个口径"比"跟上游逐字一致"更重要 —— 两侧不一致的
 *    症状是"定义在、引用不认"或反之，都是静默丢内容。
 *
 * 块级机制（改 `bMarks` / `tShift` / `sCount`，再 `blkIndent += 4` 后重新
 * `tokenize` 定义体）参考了 `markdown-it-footnote@4.0.0`（MIT）的 `footnote_def`
 * —— 这是 markdown-it 的 StateBlock API 要求的形状，不是可以自由发挥的地方。
 * 行为判据一律以 GitHub 实测为准。
 *
 * ## 产出形态（跟 GitHub 的**语义**，不跟它的**形态**）
 *
 * 引用处 `<sup><a data-footnote-ref href="#fn-x" id="fnref-x">N</a></sup>` ·
 * 脚注区 `<section data-footnotes><ol><li id="fn-x">…<a data-footnote-backref
 * href="#fnref-x">↩</a></li></ol></section>`。
 *
 * * **不加 `class`**：跟 `callout.ts` 同一套约定，`data-*` 是纯数据属性，
 *   序列化后两条落地路径（`html.ts` 字符串 / `mount.ts` DOM）按同一选择器命中。
 * * **id 不带前缀与文档哈希**：GitHub 用 `user-content-fn-1-<32 位哈希>`，
 *   前缀是它的清洗管线、哈希是为了同一页里多段评论不撞车 —— 都是产品细节，
 *   单文档阅读器不需要。
 * * **不产那个 `sr-only` 的 `<h2>Footnotes</h2>`**：它会进大纲（`headings`），
 *   而脚注区不该出现在目录里。相应地也不写 `aria-describedby`（它指着那个标题）。
 * * 返回链接的箭头是 `\u21A9\uFE0E`（带变体选择符）。上游就这么做：不加的话
 *   iOS 会把 `↩` 渲染成彩色 emoji。字形一样，字节跟 GitHub 不同。
 *
 * ⚠️ **id 可能与标题锚点撞车**：`fn-<标签>` 与 `slug.ts` 给标题生成的 id
 * 在同一个命名空间里。`## fn-1` 这种标题极少见，但真的撞上会让跳转去错地方。
 * 记在这里，不做额外处理 —— 处理它的代价（给所有脚注 id 加前缀）大于收益。
 */

import { type Env, type MarkdownIt, type StateBlock, type StateCore, type StateInline, type Token } from 'markdown-it';

import { element, type ElementNode, type RenderNode, text } from './node.ts';

/** 脚注区的属性。视觉层按 `[data-footnotes]` 选择。 */
export const FOOTNOTE_SECTION_ATTR = 'data-footnotes';

/** 引用处上标的属性。 */
export const FOOTNOTE_REF_ATTR = 'data-footnote-ref';

/** 返回链接的属性。 */
export const FOOTNOTE_BACKREF_ATTR = 'data-footnote-backref';

/** 字符：`[` `^` `]` `:` 空格 制表符 换行。 */
const CH_OPEN_BRACKET = 0x5b;
const CH_CARET = 0x5e;
const CH_CLOSE_BRACKET = 0x5d;
const CH_COLON = 0x3a;
const CH_SPACE = 0x20;
const CH_TAB = 0x09;
const CH_LF = 0x0a;

/**
 * 塞进 `env` 的那个键。
 *
 * 特意不用上游的 `env.footnotes`：万一将来真的要 `md.use(markdownItFootnote)`，
 * 撞在同一个名字上会互相覆盖，而且症状是"脚注少了几条"这种难查的样子。
 */
const STATE_KEY = 'markdownbuddyFootnotes';

/** 一个被引用过的脚注。 */
interface FootnoteEntry {
  /** 归一化（小写）后的标签。id 与脚注区顺序都取自它。 */
  readonly label: string;
  /** 被引用了多少次 —— 决定脚注项末尾有几个返回链接。 */
  count: number;
}

/** 一次解析里的脚注状态。跟着 `env` 走，所以每次 `parse` 都是干净的。 */
interface FootnoteState {
  /** **有定义**的标签。行内规则靠它判断"这个引用算不算数"（没定义就当字面文本）。 */
  readonly defined: Set<string>;
  /**
   * 被引用过的脚注，**按首次引用顺序**。
   *
   * 编号、脚注区顺序都取自这个数组 —— 规则 1 的全部内容就是"它是一个数组，
   * 而 push 发生在**第一次引用**时"。
   */
  readonly order: FootnoteEntry[];
  /** 归一化标签 → 在 `order` 里的下标。 */
  readonly index: Map<string, number>;
}

/**
 * 我们挂在 token 上的元数据。
 *
 * ⚠️ 刻意写成 `type` 而**不是** `interface`：`Token.meta` 的声明类型是
 * `Record<string, unknown> | null`，而 TS 只给"类型别名形式的对象类型"隐式索引签名，
 * `interface` 不给。写成 `interface` 的话 `token.meta as FootnoteMeta` 会直接
 * 报 TS2352（两个类型"不充分重叠"），只能改道 `as unknown as` —— 那等于把类型
 * 检查整个关掉。一行之别，换来的是这次转型仍然受 TS 检查。
 *
 * 三个字段并不总是同时存在（脚注项只带 `id` / `label`，返回链接三个都带），
 * 读的时候只读自己写进去的那个。
 */
type FootnoteMeta = {
  /** 脚注序号（0 起）。展示时 +1。 */
  readonly id: number;
  /** 这是该脚注的第几个引用（0 起）。0 不带后缀，≥1 才带。 */
  readonly subId: number;
  /** 归一化后的标签。 */
  readonly label: string;
};

function stateOf(env: Env): FootnoteState {
  const existing = env[STATE_KEY];
  if (existing === undefined) {
    const created: FootnoteState = {
      defined: new Set(),
      order: [],
      index: new Map(),
    };
    env[STATE_KEY] = created;
    return created;
  }
  return existing as FootnoteState;
}

function stateOrUndefined(env: Env): FootnoteState | undefined {
  return env[STATE_KEY] as FootnoteState | undefined;
}

/**
 * 脚注这一路**对别的块**的全部影响，摊成两个数组（T14 第五批）。
 *
 * 为什么必须是两个、不能合成一个"标签集合"：
 *
 * * `defs` **顺序无关** —— 它只回答"这个 `[^x]` 算不算数"。
 * * `refs` **顺序有关** —— 编号与脚注区顺序都取自首次引用顺序
 *   （规则 1）。`甲[^b] 乙[^a]` 与 `甲[^a] 乙[^b]` 的 `defs` 一模一样，
 *   而正文里的数字 `1` / `2` 与脚注区的顺序**整个对调**。
 *
 * 合成一个集合就等于把"顺序变了但集合没变"压成"什么都没变"，症状是
 * "改了引用顺序、编号没跟着换"，**不报错**。
 *
 * ⚠️ 这两个数组**不包含定义体**。改 `[^a]: 旧` → `[^a]: 新` 时两个数组
 * 一个字都不变，而文末脚注区的内容真的变了 —— 那一块由"脚注区的区间是
 * `null`"兜住（`render.ts` 里 `footnote_tail` 一步产出多个节点 ⇒ 区间为
 * `null` ⇒ 永远进 `unknown`，永远不参与复用）。这条依赖写在
 * `incremental/globals.ts` 的头注里，改那边之前先读这里。
 */
export function footnoteInputsOf(env: Env): {
  readonly defs: readonly string[];
  readonly refs: readonly string[];
} {
  const state = stateOrUndefined(env);
  if (state === undefined) {
    return { defs: [], refs: [] };
  }
  return {
    // 排序：`Set` 的迭代顺序是**插入顺序**（= 定义出现的顺序），
    // 而"两条定义换个位置"不该算全局输入变了。
    defs: [...state.defined].sort(),
    refs: state.order.map((entry) => entry.label),
  };
}

function metaOf(token: Token): FootnoteMeta {
  return token.meta as FootnoteMeta;
}

/**
 * 标签归一化。
 *
 * 只做小写（不做 CommonMark 那套 `toLowerCase().toUpperCase()`）：那一对是为了
 * 让"引用"与"定义"在土耳其语 `İ` 这类字符上也能对上，而这里**两边都过同一个函数**，
 * 匹配口径天然一致；而 id 要落到 HTML 里，最终形态是小写更好读。
 */
function normalizeLabel(label: string): string {
  return label.toLowerCase();
}

/** 脚注项的 id：`fn-<标签>`。`href="#fn-…"` 指向它。 */
function itemId(label: string): string {
  return `fn-${label}`;
}

/**
 * 引用处的 id：`fnref-<标签>`；**同一个脚注的第 2 个引用起**加 `-<序号>`
 * （实测 GitHub 就是 `fnref-1` / `fnref-1-2` / `fnref-1-3`）。
 *
 * 引用元素与返回链接**共用这一个函数**，所以 `href` 与 `id` 不可能对不上。
 */
function refId(meta: FootnoteMeta): string {
  return meta.subId === 0 ? `fnref-${meta.label}` : `fnref-${meta.label}-${meta.subId + 1}`;
}

/**
 * 块规则：认出 `[^标签]:`，产一对 `footnote_def_open/close`，定义体在它们中间。
 *
 * ⚠️ 必须注册在 `reference` **之前**，否则定义会被当成链接引用定义吃掉（见文件头）。
 *
 * 这对 token **只是标记**，不会被渲染成任何东西 —— 它们的唯一用途是让
 * `footnote_tail` 能定位定义那一段。定义体必须留在流里走完整个解析流程
 * （尤其是行内工序），理由见文件头那个"已经踩过的坑"。
 */
function footnoteDef(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const src = state.src;
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;

  // 最短的合法形态是 `[^x]:`，五个字符。
  if (start + 4 > max) {
    return false;
  }
  if (src.charCodeAt(start) !== CH_OPEN_BRACKET || src.charCodeAt(start + 1) !== CH_CARET) {
    return false;
  }

  let pos = start + 2;
  for (; pos < max; pos += 1) {
    const code = src.charCodeAt(pos);
    // 标签里不许有空白（实测 `[^n o]` 不是引用）。制表符一起挡 —— 见文件头偏离 3。
    if (code === CH_SPACE || code === CH_TAB) {
      return false;
    }
    if (code === CH_CLOSE_BRACKET) {
      break;
    }
  }

  if (pos === start + 2) {
    return false; // 空标签
  }
  if (pos + 1 >= max) {
    return false; // 行尾没有 `:`
  }

  pos += 1;
  if (src.charCodeAt(pos) !== CH_COLON) {
    return false;
  }

  const label = normalizeLabel(src.slice(start + 2, pos - 1));

  // `silent` 是"只问是不是、不要改状态"：`paragraph` 规则靠它判断"这一行能不能
  // 结束上一段"（规则 10 靠的就是这个）。所以它必须在**任何写入之前**返回。
  if (silent) {
    return true;
  }

  const footnotes = stateOf(state.env);
  footnotes.defined.add(label);

  // 定义体放在这对 token 中间。顺带把 `state.level` 抬了一级 —— 这一级不是装饰：
  // `list` 规则在解析期间会调 `markTightParagraphs`，拿 `state.level + 2` 去匹配
  // "列表项的直接子段落"并把命中的 `<p>` 标成 hidden。定义体若与那一层撞上
  // （`- a[^1]` 的下一行就是定义，正是这种情况），脚注正文的 `<p>` 会被静默吞掉。
  // 走 `state.push` 就自动有了这一级，不必手写。
  const open = state.push('footnote_def_open', '', 1);
  open.meta = { label };

  const oldBMark = state.bMarks[startLine]!;
  const oldTShift = state.tShift[startLine]!;
  const oldSCount = state.sCount[startLine]!;
  const oldParentType = state.parentType;

  // 把 `[^标签]:` 连同它后面的空白从首行"挖掉"：改 bMarks / tShift / sCount，
  // 让定义体那一行的内容看起来就是从行首开始的。这段账是 StateBlock 要求的形状
  // （`tokenize` 全靠这三个数组判断"这一行属于谁"），不是可以简化的地方。
  const posAfterColon = pos + 1;
  const initial = oldSCount + posAfterColon - (oldBMark + oldTShift);
  let offset = initial;

  pos = posAfterColon;
  while (pos < max) {
    const code = src.charCodeAt(pos);
    if (code === CH_SPACE) {
      offset += 1;
    } else if (code === CH_TAB) {
      offset += 4 - (offset % 4);
    } else {
      break;
    }
    pos += 1;
  }

  state.tShift[startLine] = pos - posAfterColon;
  state.sCount[startLine] = offset - initial;
  state.bMarks[startLine] = posAfterColon;

  // 定义体按"再缩进 4 空格"的块来解析 —— 于是续行（缩进 4）是同一个段落的一部分，
  // 而一个空行之后的内容是新块。实测 `[^1]: first\n    second` 是**一个**段落，
  // `[^1]: first\n\n    second` 是**两个**。
  state.blkIndent += 4;
  // ⚠️ 这一行**沿用上游，但在当前 markdown-it 里观察不到效果** —— 记在这里，
  // 免得有人日后拿它当某条测试的依据（那是错的）：
  // `state.parentType` 全库只有一个读者，`list` 规则里那句
  // `if (silent && state.parentType === 'paragraph')`，而 `silent === true`
  // 只由各规则自己的终止探测传进去 —— 探测之前它们都会把 `parentType`
  // 覆盖成自己的名字（`paragraph` 规则在探之前就设成了 `'paragraph'`）。
  // 所以 `'footnote'` / `'reference'` / `'root'` 在这里完全等价。
  // 留着它的理由只有两条：跟上游一致；以及万一 markdown-it 以后让别处读它，
  // "脚注体不是段落上下文"这个语义是对的。
  state.parentType = 'footnote';

  if (state.sCount[startLine]! < state.blkIndent) {
    state.sCount[startLine] = state.sCount[startLine]! + state.blkIndent;
  }

  state.md.block.tokenize(state, startLine, endLine);

  state.parentType = oldParentType;
  state.blkIndent -= 4;
  state.tShift[startLine] = oldTShift;
  state.sCount[startLine] = oldSCount;
  state.bMarks[startLine] = oldBMark;

  state.push('footnote_def_close', '', -1);

  return true;
}

/**
 * 行内规则：认出 `[^标签]`，但**只在这个标签有定义时**才认（规则 2 / 实测 `undefined`）。
 *
 * ## 注册位置 `after('image')` 只承一件事：跟链接撞车时谁赢
 *
 * `[^1](url)` 里 `[^1]` 本来就是合法的链接文本，而 `link` 排在前面 —— 于是**链接赢**：
 * 结果是 `<a href="url">^1</a>`，脚注完全不参与（定义照旧被摘掉，只是没人引它，
 * 连脚注区都不产）。挪到 `link` 前面就变成"脚注引用 + 字面 `(url)`"。
 * `footnote.test.ts` 里有一条**契约用例**钉住前一种 —— 挪位置会让它红，
 * 是个显式提醒，而不是静默改行为。
 *
 * ⚠️ 别拿 `` `[^1]` `` 当这个位置的证据（本文件早期版本就是这么写的，**是错的**）：
 * 行内代码之所以赢，是因为扫描器走到**反引号那一位**就把整段吃掉了，
 * `footnote_ref` 根本轮不到 —— 把它排到 `backticks` 前面，结果一模一样。
 * 位置在这里真正管住的只有"跟链接撞车"。
 */
function footnoteRef(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const max = state.posMax;
  const start = state.pos;

  if (start + 3 > max) {
    return false; // 最短的合法形态是 `[^x]`
  }
  if (src.charCodeAt(start) !== CH_OPEN_BRACKET || src.charCodeAt(start + 1) !== CH_CARET) {
    return false;
  }

  let pos = start + 2;
  for (; pos < max; pos += 1) {
    const code = src.charCodeAt(pos);
    if (code === CH_SPACE || code === CH_TAB || code === CH_LF) {
      return false;
    }
    if (code === CH_CLOSE_BRACKET) {
      break;
    }
  }

  if (pos === start + 2 || pos >= max) {
    return false;
  }

  const label = normalizeLabel(src.slice(start + 2, pos));
  const footnotes = stateOrUndefined(state.env);
  if (footnotes === undefined || !footnotes.defined.has(label)) {
    return false;
  }

  if (!silent) {
    let id = footnotes.index.get(label);
    if (id === undefined) {
      // 第一次引用这个标签 —— **编号就是在这里定下来的**，所以它是"首次引用顺序"。
      id = footnotes.order.length;
      footnotes.index.set(label, id);
      footnotes.order.push({ label, count: 0 });
    }

    const entry = footnotes.order[id]!;
    const subId = entry.count;
    entry.count += 1;

    const token = state.push('footnote_ref', '', 0);
    token.meta = { id, subId, label };
  }

  state.pos = pos + 1;
  return true;
}

/** 造一个块级 token（`block = true` 是 markdown-it 渲染器的约定）。 */
function blockToken(state: StateCore, type: string, nesting: -1 | 1): Token {
  const token = new state.Token(type, '', nesting);
  token.block = true;
  return token;
}

/** 给一个脚注项造它需要的全部返回链接（每个引用一个）。 */
function anchorTokens(state: StateCore, id: number, label: string, count: number): Token[] {
  const tokens: Token[] = [];

  // `count` 一定是 ≥ 1 的：entry 只可能由「引用」创建（定义不建 entry），
  // 而创建的同时就 `count += 1`。所以这里不需要 `Math.max(1, …)` 那种兜底。
  for (let subId = 0; subId < count; subId += 1) {
    const token = new state.Token('footnote_anchor', '', 0);
    token.meta = { id, subId, label };
    tokens.push(token);
  }

  return tokens;
}

/**
 * core 规则：把定义那一段从主流里摘下来，在**文档末尾**拼出脚注区。
 *
 * 必须注册在 `inline` **之后**：①引用是行内工序产出的，脚注区的顺序要等它定完；
 * ②定义体必须已经走完行内工序（见文件头那个坑），所以只能现在摘。
 */
function footnoteTail(state: StateCore): void {
  const footnotes = stateOrUndefined(state.env);

  const bodies = new Map<string, Token[]>();
  let current: Token[] | undefined;
  let label = '';

  // 摘定义。**无论有没有被引用都要摘** —— 实测没被引用的定义整块消失（规则 2）。
  // 按文档顺序收集，`has` 判断让**先出现的那份赢**（实测：重复定义取第一份）。
  state.tokens = state.tokens.filter((token) => {
    if (token.type === 'footnote_def_open') {
      current = [];
      label = metaOf(token).label;
      return false;
    }

    if (token.type === 'footnote_def_close') {
      if (current !== undefined && !bodies.has(label)) {
        bodies.set(label, current);
      }
      current = undefined;
      return false;
    }

    if (current !== undefined) {
      current.push(token);
      return false;
    }

    return true;
  });

  // 一条引用都没有 → 连脚注区都不产（实测 def-only 连 `<section>` 都没有）。
  if (footnotes === undefined || footnotes.order.length === 0) {
    return;
  }

  const out = state.tokens;

  out.push(blockToken(state, 'footnote_block_open', 1));
  out.push(blockToken(state, 'footnote_list_open', 1));

  footnotes.order.forEach((entry, id) => {
    const item = new state.Token('footnote_item_open', 'li', 1);
    item.meta = { id, label: entry.label };
    item.block = true;
    out.push(item);

    // 定义体一定是被引用过的（`order` 里的每一项都来自一次成功的引用，
    // 而引用只在"有定义"时才认），所以这里 `get` 不会落空。
    out.push(...(bodies.get(entry.label) ?? []));

    const anchors = anchorTokens(state, id, entry.label, entry.count);

    // 返回链接落在**最后一个块**里：最后是段落就塞进那个段落的行内子节点，
    // 否则（列表 / 代码块 / 空定义）作为脚注项的直接子节点。两种形态实测都跟 GitHub 一致。
    const last = out[out.length - 1];
    const beforeLast = out[out.length - 2];

    if (last?.type === 'paragraph_close' && beforeLast?.type === 'inline') {
      beforeLast.children = [...(beforeLast.children ?? []), ...anchors];
    } else {
      out.push(...anchors);
    }

    out.push(blockToken(state, 'footnote_item_close', -1));
  });

  out.push(blockToken(state, 'footnote_list_close', -1));
  out.push(blockToken(state, 'footnote_block_close', -1));
}

/**
 * 把脚注能力挂到引擎上。**渲染器里注册 markdown-it 规则的两处之一**
 * （另一处是 `math/syntax.ts` 的 `mathPlugin`）。
 *
 * 三条注册各自的位置都不是随便挑的，理由见各自函数的注释与文件头。
 *
 * ⚠️ **本插件不是幂等的**：markdown-it 的 ruler 按名字去重只发生在 `at()`
 * 上，`before` / `after` / `push` 都是**追加**。装两次的后果不是"规则被替换"，
 * 而是 core 规则跑两遍 —— 文件末尾会出现两条脚注区，且不报错。
 * `engineFor` 每个引擎只调一次，不需要防御；但别在别处再调。
 */
export function footnotePlugin(md: MarkdownIt): void {
  md.block.ruler.before('reference', 'footnote_def', footnoteDef, {
    alt: ['paragraph', 'reference'],
  });

  md.inline.ruler.after('image', 'footnote_ref', footnoteRef);

  md.core.ruler.after('inline', 'footnote_tail', footnoteTail);
}

/**
 * 引用处 → `<sup><a data-footnote-ref href="#fn-x" id="fnref-x">N</a></sup>`。
 *
 * 属性按字母序写（`html.ts` 与 `mount.ts` 都按 `Object.entries` 的顺序落字节 /
 * 落 DOM，顺序不同就是两条路径不一致）。
 */
export function footnoteRefElement(token: Token): ElementNode {
  const meta = metaOf(token);

  return element('sup', {}, [
    element(
      'a',
      {
        [FOOTNOTE_REF_ATTR]: '',
        href: `#${itemId(meta.label)}`,
        id: refId(meta),
      },
      [text(String(meta.id + 1))],
    ),
  ]);
}

/** 返回链接 → `<a data-footnote-backref href="#fnref-x">↩</a>`（第 2 个起带 `<sup>n</sup>`）。 */
export function footnoteAnchorElement(token: Token): ElementNode {
  const meta = metaOf(token);

  const children: RenderNode[] = [text('\u21A9\uFE0E')];
  if (meta.subId > 0) {
    children.push(element('sup', {}, [text(String(meta.subId + 1))]));
  }

  return element(
    'a',
    {
      [FOOTNOTE_BACKREF_ATTR]: '',
      href: `#${refId(meta)}`,
    },
    children,
  );
}

/**
 * 脚注区那两个容器要挂的属性。
 *
 * 放进一个函数而不是散在 `render.ts` 的容器分支里，是为了让"脚注的形态"
 * 全部留在本文件 —— 外面只知道"有个函数会给容器补属性"。
 */
export function footnoteContainerAttrs(token: Token): Readonly<Record<string, string>> {
  switch (token.type) {
    case 'footnote_block_open':
      return { [FOOTNOTE_SECTION_ATTR]: '' };
    case 'footnote_item_open':
      return { id: itemId(metaOf(token).label) };
    default:
      return {};
  }
}
