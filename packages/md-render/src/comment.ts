/**
 * HTML 注释的识别与剥离 —— **批注（annotation）的渲染侧**。
 *
 * ## 这是干什么的
 *
 * 行内批注（`docs/04` §3 T11e）的持久化形态是**一条紧跟锚点文本之后的 HTML 注释**：
 *
 * ```markdown
 * 被批注的文本<!-- 批注内容 -->
 * ```
 *
 * 注释**不包住**文本，所以"批注不改变渲染结果"这条判据天然成立 ——
 * 但今天**不成立**：引擎以 `html: false` 构造（`render.ts` 文件头），
 * `<!-- 批注 -->` 会退化成**可见文本**，渲染成 `<p>&lt;!-- 批注 --&gt;</p>`。
 * 本文件把注释从渲染树里摘掉，让"带批注的文档"与"去掉批注的同一份文档"
 * 渲染出**逐字节相同**的树。
 *
 * ## 为什么是"渲染树工序"，而不是"解析前把源码里的注释删掉"
 *
 * 删源码看起来最省事，但**代码块里的注释会被一起删掉**：
 *
 * ```markdown
 * ```html
 * <!-- 这是要展示的代码 -->
 * ```
 * ```
 *
 * 上面那个注释是**内容**，不是批注。要按源码删，就得先知道哪几段是代码 ——
 * 而那正是解析器在做的事（而且 markdown-it 的行内 token **不带源码偏移**，
 * 拿不到"这段 `code_inline` 在原文的哪一格"）。所以只能在**解析之后**动手：
 * 那时 `code_inline` / `fence` / `code_block` 已经是**别的 token 类型**，
 * 天然被排除在外。
 *
 * 这与 `applyCallouts` / `applyTaskLists` 是同一类工序：**不占 markdown-it 的
 * token 流**（红线 10），只对已经建好的树做一次改写。
 *
 * ## ⚠️ 实测形状：注释内容会被当成 markdown 解析（这条决定了实现必须跨节点）
 *
 * `<!-- *强调* -->` 的 token 流实测是
 * `text("<!-- ") | em | text(" -->")` —— 注释里的 `*` **真的**被解析成了强调，
 * 所以树里长这样：
 *
 * ```html
 * <p>&lt;!-- <em>强调</em> --&gt;</p>
 * ```
 *
 * 同理 `<!-- [链接](x.md) -->` 里会出现 `link`，`<!-- 多行\n第二行 -->` 里会出现
 * `softbreak`。⇒ **不能"在 `text` 分支里逐个剥"**，必须做一个**跨节点的状态机**：
 * 从看到 `<!--` 起，把后续节点**整批吞掉**，直到某个文本节点里出现 `-->`。
 *
 * 反过来说，**代码是天然安全的**：`` `<!-- x -->` `` 是单个 `code_inline` token，
 * 围栏代码块是单个 `fence` token —— 里面根本没有 `text` 节点让状态机启动。
 *
 * ## 判据（`docs/05-T11` T11e）
 *
 * > 带批注的文档与**去掉批注的同一份文档**渲染出的树一致。
 *
 * 注意参照是"**同一份文档去掉注释**"，不是"另写一份没批注的文档" ——
 * 后者比的是两篇不同的文章，什么都能过。测试里的参照是**手打**的
 * （`comment.test.ts` 的 `PAIRS`），不由本文件的函数算出来。
 *
 * ## 三条已知边界（都是**判据本身**的边界，不是实现缺口）
 *
 * 1. **注释跨空行**（`<!-- a\n\nb -->`）识别不了。空行会把源码切成两个块，
 *    状态机在每个块里各自跑到末尾都等不到 `-->` ⇒ 两边都**原样保留**。
 *    这是**有意的**：跨块识别要么得先做一次全源码扫描（回到"代码块会被误删"那条死路），
 *    要么得让状态机跨块传递 —— 而跨块的注释在渲染上本来就是"两个段落里各有一段可见文本"，
 *    没有一个合理的"去掉之后"的形态。批注的构造侧（`md-editor/annotate`）
 *    因此**禁止批注内容含空行**。
 * 2. **注释紧贴强调定界符**（`*<!-- a --> 斜*`）—— 参照本身会变：去掉注释后
 *    源码成了 `* 斜*`，那**不是**强调。这类输入上"树一致"根本无法成立，
 *    因为它比的是"带批注的树"与"一段被重新解析、结构都变了的源码的树"。
 * 3. **注释在段落两端时暴露出的空白**要收边（见 `stripInlineComments`）——
 *    不收边就会得到 `<p>和</p>` vs `<p> 和 </p>` 这种只差空白的差异。
 */

import { isText, type RenderNode, text } from './node.ts';

/** 注释开始定界符。 */
export const COMMENT_OPEN = '<!--';

/** 注释结束定界符。 */
export const COMMENT_CLOSE = '-->';

/** 一段文本里的一个注释区间，半开区间 `[start, end)`，`end` 指向 `-->` 之后。 */
export interface CommentSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * 扫出一段文本里所有**闭合**的注释区间。
 *
 * 未闭合的 `<!--` 不是注释（HTML 的注释也是这么算的）：从它起**后面全都不是**，
 * 所以直接停下 —— 剩下的原文保留。这一点有实测用例钉着
 * （`'<!-- 未闭合'` 剥完必须还是 `'<!-- 未闭合'`）。
 */
export function commentSpans(source: string): CommentSpan[] {
  const spans: CommentSpan[] = [];

  let from = 0;
  for (;;) {
    const open = source.indexOf(COMMENT_OPEN, from);
    if (open < 0) {
      break;
    }

    const close = source.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
    if (close < 0) {
      // 未闭合：它和它后面的一切都不是注释。
      break;
    }

    spans.push({ start: open, end: close + COMMENT_CLOSE.length });
    from = close + COMMENT_CLOSE.length;
  }

  return spans;
}

/** 去掉一段文本里所有**闭合**的注释。未闭合的 `<!--` 原样留下。 */
export function stripComments(source: string): string {
  const spans = commentSpans(source);
  if (spans.length === 0) {
    return source;
  }

  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += source.slice(cursor, span.start);
    cursor = span.end;
  }

  return out + source.slice(cursor);
}

/** 一个文本节点被注释切开之后的一片。 */
type Piece =
  /** 保留的文本。 */
  | { readonly keep: true; readonly value: string }
  /** 注释里的一片（含定界符本身）。`kind` 只用来判断"这个节点里有没有注释开始"。 */
  | { readonly keep: false; readonly kind: 'open' | 'close' | 'inside'; readonly value: string };

/**
 * 把一个文本节点按注释状态切成若干片。
 *
 * ⚠️ 这里**必须在一个文本节点内部继续找闭合符** —— 不能"看到 `<!--` 就交给后续节点"：
 * `'<!-- 批注 -->'` 这种最常见的形状里，开合都在同一个节点里。
 */
function splitText(value: string, inside: boolean): { pieces: Piece[]; inside: boolean } {
  const pieces: Piece[] = [];
  let rest = value;
  let within = inside;

  while (rest !== '') {
    if (within) {
      const close = rest.indexOf(COMMENT_CLOSE);
      if (close < 0) {
        pieces.push({ keep: false, kind: 'inside', value: rest });
        return { pieces, inside: true };
      }
      pieces.push({ keep: false, kind: 'close', value: rest.slice(0, close + COMMENT_CLOSE.length) });
      rest = rest.slice(close + COMMENT_CLOSE.length);
      within = false;
      continue;
    }

    const open = rest.indexOf(COMMENT_OPEN);
    if (open < 0) {
      pieces.push({ keep: true, value: rest });
      return { pieces, inside: false };
    }
    if (open > 0) {
      pieces.push({ keep: true, value: rest.slice(0, open) });
    }
    pieces.push({ keep: false, kind: 'open', value: COMMENT_OPEN });
    rest = rest.slice(open + COMMENT_OPEN.length);
    within = true;
  }

  return { pieces, inside: within };
}

/**
 * 把一段**行内节点流**里的注释剥掉。
 *
 * 覆盖三种形状（都是实测出来的，见文件头）：
 *
 * * 注释整个待在一个文本节点里 —— `'正文<!-- a -->正文'`
 * * 注释被 markdown 语法切开 —— `'<!-- *强调* -->'` 是 `text | em | text`
 * * 注释跨软换行 —— `'<!-- a\nb -->'` 是 `text | softbreak | text`
 *
 * ## 三条"节点结构"的规矩（每一条都对应一次实测出来的偏差）
 *
 * 1. **一个文本节点最多产出一个节点**（保留的几片拼在一起）。
 *    `'正文<!-- a -->正文2'` 在 markdown-it 里是**一个** `text` token，
 *    参照（去掉注释）也是**一个**节点 —— 拼起来才是对的。
 * 2. **空的文本节点照样产出**（`text('')`）。markdown-it 自己就会产：
 *    实测 `'**加粗**'` 的行内流是 `text("") | strong | text("")`，两端各一个空的。
 *    删掉它们会让节点结构与参照差一格，而 HTML 完全一样 —— 最难发现的那种不一致。
 * 3. **"闭合处所在的那个节点"若一片保留文本都没有，就什么也不产出** ——
 *    它的内容整段都在注释里，而注释的另一半在**前一个** token 里，
 *    两半本来就该拼成一个节点（见第 1 条）。`'正文 <!-- a\nb -->'` 的参照
 *    是 `text("正文")` 一个节点，不是 `text("正文 ")` 加 `text("")`。
 *
 * ⚠️ **不含注释时原样返回入参**（同一个数组引用）。这条是给"普通文档零影响"兜底的：
 * 一份没有批注的文档，走完这道工序之后**每一个节点都是原来那个对象**。
 */
export function stripCommentNodes(nodes: readonly RenderNode[]): RenderNode[] {
  // 快路径：没有任何文本节点带 `<!--` ⇒ 一个节点都不用动。
  if (!nodes.some((node) => isText(node) && node.text.includes(COMMENT_OPEN))) {
    return nodes as RenderNode[];
  }

  const out: RenderNode[] = [];
  /** 当前是不是在注释里。 */
  let inside = false;
  /** 进注释之后吞掉的东西（**按原文顺序**）—— 未闭合时原样还回去。 */
  const swallowed: RenderNode[] = [];
  /**
   * 把一片被吞掉的文本收起来。**相邻的文本片要拼起来** —— 它们本来就来自同一个
   * `text` token（`'正文<!-- 未闭合'` 会被切成 `'<!--'` 与 `' 未闭合'` 两片），
   * 未闭合还回去时必须是**一个**节点、内容逐字不变。
   */
  const swallowText = (value: string): void => {
    const last = swallowed[swallowed.length - 1];
    if (last !== undefined && isText(last)) {
      swallowed[swallowed.length - 1] = text(last.text + value);
    } else {
      swallowed.push(text(value));
    }
  };
  /**
   * "打开这条注释的那个文本节点"在 `out` 里的下标。
   * 闭合处的残渣要**并回**它（规矩 1/3），未闭合时也要并回它。
   */
  let openIndex = -1;

  for (const node of nodes) {
    if (!isText(node)) {
      if (inside) {
        swallowed.push(node);
      } else {
        out.push(node);
      }
      continue;
    }

    const startedInside = inside;
    const split = splitText(node.text, inside);
    inside = split.inside;

    let kept = '';
    let opened = false;
    for (const piece of split.pieces) {
      if (piece.keep) {
        kept += piece.value;
      } else {
        swallowText(piece.value);
        if (piece.kind === 'open') {
          opened = true;
        }
      }
    }

    if (startedInside) {
      // 本节点从"注释里"开始 ⇒ 它的保留文本属于**前一个** token 的那个节点。
      if (kept === '' && !opened) {
        continue; // 规矩 3：一片保留文本都没有 ⇒ 不产出节点。
      }
      const previous = out[out.length - 1];
      if (openIndex >= 0 && openIndex === out.length - 1 && previous !== undefined && isText(previous)) {
        out[openIndex] = text(previous.text + kept);
      } else {
        out.push(text(kept));
      }
      if (opened) {
        openIndex = out.length - 1;
      }
      continue;
    }

    // 从"注释外"开始：这个节点自己开注释（`opened`）或压根没注释。
    openIndex = opened ? out.length : -1;
    out.push(text(kept));
  }

  if (inside) {
    // 未闭合 ⇒ 不是注释，把吞下去的原样还回去。
    //
    // ⚠️ 还回去要**拼回同一个节点**：`'正文 <!-- 未闭合'` 是**一个** `text` token，
    // 还回来必须是**一个**节点、内容逐字不变（否则未闭合的 `<!--` 就从"原样保留"
    // 变成了"多出一个空节点"）。
    const [first, ...others] = swallowed;
    const previous = out[out.length - 1];
    if (
      first !== undefined &&
      isText(first) &&
      openIndex >= 0 &&
      openIndex === out.length - 1 &&
      previous !== undefined &&
      isText(previous)
    ) {
      out[openIndex] = text(previous.text + first.text);
    } else if (first !== undefined) {
      out.push(first);
    }
    out.push(...others);
  }

  return out;
}

/**
 * 段落级：剥注释，并按 markdown 的**段落边缘空白**规则收边。
 *
 * ## 为什么要收边
 *
 * markdown-it 在切段落时已经把整段行内源码 `.trim()` 过一遍
 * （`rules_block/paragraph.ts` 里 `state.getLines(...).trim()`）。于是：
 *
 * | 源码 | markdown-it 看到的 | 剥完注释剩下 |
 * |---|---|---|
 * | `正文 <!-- a --> 正文` | `正文 <!-- a --> 正文` | `正文  正文` |
 * | `<!-- a --> 正文` | `<!-- a --> 正文` | `␣正文` ← 那个空白**本来是内部的** |
 * | `正文 <!-- a -->` | `正文 <!-- a -->` | `正文␣` |
 *
 * 去掉注释的参照里，源码是 `' 正文'` / `'正文 '` —— markdown-it 会先把它们
 * `.trim()` 成 `'正文'`。所以我们这边也必须把暴露出来的边缘空白吃掉，
 * 否则树是 `<p> 正文</p>` vs `<p>正文</p>`，只差一个空格但**不是逐字节相同**。
 *
 * ⚠️ 反过来，**注释不在两端时一个字都不许动**：`正文 <!-- a --> 正文` 里的
 * 那两个空格在参照里也是内部的，收边会把它们误吃。所以收边**只在源码真的
 * 以注释开头 / 结尾时**发生 —— 这就是 `source` 这个参数存在的全部理由。
 *
 * ⚠️ **尾部找的是"最后一个文本节点"，不是"最后一个节点"**：脚注的返回链接
 * （`<a data-footnote-backref>`）是插件**追加进行内流**的、源码里没有它，
 * 于是 `[^1]: 脚注 <!-- a -->` 的节点流是 `[text("脚注 "), <返回链接>]` ——
 * 收尾时必须跨过那个链接去看 `text`，否则会留下一个多余的尾空格。
 *
 * ## 容器里不做收边
 *
 * `**<!-- a -->加粗**` 这种在 `em` / `strong` 内部的行内流没有源码可依
 * （容器没有 `content`），且真要做也会撞上边界 2（去掉注释后定界符的
 * flanking 变了，参照自己就不是强调了）。所以收边只发生在段落 / 标题 /
 * 表格单元格这一层。
 */
export function stripInlineComments(
  nodes: readonly RenderNode[],
  source: string,
): RenderNode[] {
  const stripped = stripCommentNodes(nodes);

  // ⚠️ **源码去掉注释之后什么都不剩** ⇒ 这段行内流在 markdown-it 那边根本不存在：
  // 空段落压根没有 `inline` token（`'<!-- a -->'` 的参照是 `''`，一个节点都不产），
  // 空标题的 `inline.children` 是**空数组**（实测 `'# '` ⇒ `children: []`）。
  //
  // 这条判定必须看**源码**而不是"剥完节点为空"：`'<!-- *a* -->'` 剥完剩下的
  // 节点是 `[text("")]` 加一个 `em`（注释里的 `*` 真被解析了），
  // 从节点上看不出"它其实整条都是注释"。
  if (stripComments(source).trim() === '') {
    return [];
  }

  const head = source.trimStart().startsWith(COMMENT_OPEN);
  const tail = source.trimEnd().endsWith(COMMENT_CLOSE);
  if (!head && !tail) {
    return stripped;
  }

  const out = stripped.slice();

  // ⚠️ **只改文本，绝不删节点。** 空的文本节点不是垃圾 —— markdown-it 自己就会产
  // （实测 `'**加粗**'` 的行内流是 `text("") | strong | text("")`，两端各一个空的）。
  // 删掉它们会让节点结构与参照差一格，而 HTML 完全一样 —— 正是最难发现的那种不一致。
  if (head) {
    const first = out[0];
    if (first !== undefined && isText(first)) {
      out[0] = text(first.text.trimStart());
    }
  }

  if (tail) {
    // 找**最后一个文本节点**而不是"最后一个节点"：脚注的返回链接是插件
    // **追加**进行内流的、源码里没有它，所以它会挡住真正的行尾。
    let index = out.length - 1;
    while (index >= 0 && !isText(out[index]!)) {
      index -= 1;
    }
    const last = index < 0 ? undefined : out[index];
    if (last !== undefined && isText(last)) {
      out[index] = text(last.text.trimEnd());
    }
  }

  return out;
}
