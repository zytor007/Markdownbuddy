/**
 * 行内批注的**纯数据层**：构造 / 解析 / 插入 / 删除。零 CodeMirror、零 DOM。
 *
 * ## 语法（`docs/04` §3 T11e 的决策 3）
 *
 * ```markdown
 * 被批注的文本<!-- 批注内容 -->
 * ```
 *
 * 注释**紧跟**在被批注文本之后，**不包住**它。这条选择换来的是最干净的判据：
 * 把注释删掉就得到"没批注的同一份文档"，而
 * **带批注的文档与它渲染出的树必须逐字节相同**（渲染侧在 `md-render/comment.ts`）。
 * 代价是**锚点没有显式标记** —— 它只能靠"注释紧跟在谁后面"推出来，见下面「锚点」。
 *
 * ## 为什么这里不 `import` `md-render` 的常量
 *
 * `md-render` 已经导出了 `COMMENT_OPEN` / `COMMENT_CLOSE`，值一模一样。但本包的
 * `package.json` **没有 `dependencies`**（见 `index.ts` 头注），加一条运行时依赖
 * 会让 `pnpm licenses:js` 与分层判据当场红。所以这里**拷一份**，而"两份必须一致"
 * 这件事由一条**跨包的用例**守 —— 它在同时能 import 两个包的地方
 * （`apps/desktop/src/editor/annotation.test.ts`）逐字比对两边的常量。
 * 拷贝常量 + 一条判据，比加一条依赖更符合这个仓的分层口径。
 *
 * ## ⚠️ 三种**拒绝**（而不是静默改写）
 *
 * 批注写进 .md 之后要能被**原样读回来**。读不回来的写法一律拒绝，理由是
 * "写下去的东西和用户选的东西不是一件事"比"操作失败"严重得多：
 *
 * | 拒绝理由 | 触发 | 不拒绝会怎样 |
 * |---|---|---|
 * | `comment-contains-close` | 内容里有 `-->` | 注释提前闭合，**后面半截变成可见文本** ⇒ 判据当场破 |
 * | `comment-spans-blank-line` | 内容里有空行 | 空行把源码切成两块，渲染侧的状态机**跨不过去** ⇒ 注释不再被剥掉 |
 * | `selection-spans-lines` | 选区跨行 | 锚点是**行级**的（见下），跨行选区读回来只剩最后一行 ⇒ 静默改写用户的选择 |
 *
 * 前两条是渲染侧的硬约束（`comment.ts` 的"三条已知边界"第 1 条就是它们）；
 * 第三条是本语法形态的固有代价，**如实拒绝**而不是截断。
 *
 * ## 锚点：从行首（或上一条批注之后）到注释之前，去掉两端空白
 *
 * ```
 * 正文A<!-- a --> 正文B<!-- b -->
 * └─[0,3)──┘       └─[14,17)─┘      ← 两条各自推出来的锚点
 * ```
 *
 * 起点取 `max(本行行首, 上一条批注的终点)`：取行首是为了让"整行批注"这种
 * 最常见的形态拿到整行；取"上一条批注的终点"是为了让**同一行里两条批注**
 * 各自拿到自己那一截，而不是让后一条把前一条也吞进去。
 *
 * ⚠️ **诚实边界**：锚点是**行级**的。无定界符的语法表达不了"跨行的锚点" ——
 * 所以跨行选区在 `insertAnnotation` 那一层就被拒绝（上表第 3 条），
 * 不会出现"写下去是跨行、读回来是最后一行"这种对不上的状态。
 *
 * ## ⚠️ `parseAnnotations` 是**词法**扫描，它不知道代码
 *
 * 它按字符扫 `<!--` / `-->`，**不看**这段文本是不是在代码围栏或行内代码里
 * （那是解析器的活）。所以 ` ``` ` 里写一个 `<!-- x -->` 时：
 *
 * * `parseAnnotations` **会**报一条批注；
 * * 渲染侧（`md-render/comment.ts`）**不会**剥它（围栏是单个 `fence` token，
 *   里面没有文本节点让状态机启动）。
 *
 * 两边不一致是**对的**（渲染侧的"代码是内容"这条更要紧），但意味着
 * **调用方必须保证批注不在代码里** —— 界面层手上有语法树（`SyntaxNode`），
 * 该在那里拦。这是本批如实留下的缺口之一，写在 `docs/04` §3 T11e 的"仍欠"里。
 */

import { COMMENT_CLOSE, COMMENT_OPEN } from './comment.ts';
import { type SourceRange } from './syntax.ts';

/**
 * 批注注释的开始 / 结束定界符。
 *
 * **本包内的真源是 `comment.ts`** —— 它回答"注释到哪儿为止"，本文件回答
 * "批注语法长什么样"；两者用的是同一对定界符，因为批注的持久化形态**就是**一条
 * 注释（`docs/04` §3 T11e 的决策 3）。跨包那一侧仍有一条用例钉着它们与
 * `md-render` 的 `COMMENT_OPEN` / `COMMENT_CLOSE` 逐字相同。
 */
export const ANNOTATION_OPEN = COMMENT_OPEN;
export const ANNOTATION_CLOSE = COMMENT_CLOSE;

/** 一条批注在正文里的位置与内容。 */
export interface Annotation {
  /** 整条注释的区间（含两端的定界符），半开。 */
  readonly from: number;
  readonly to: number;
  /** 注释内容，**已去掉两端空白**（`<!--   批注   -->` 读回来是 `批注`）。 */
  readonly comment: string;
  /** 锚点起点：被批注文本的第一个字符。 */
  readonly anchorFrom: number;
  /** 锚点终点：被批注文本之后、注释之前（已跳过中间空白）。`anchorFrom === anchorTo` ⇒ 空锚点。 */
  readonly anchorTo: number;
}

/** 拒绝的理由。**每个值都对应一个具体的坏法**，不是"总之失败了"。 */
export type AnnotationRejection =
  /** 内容去掉两端空白之后是空的 —— 一条没有内容的批注没有意义。 */
  | 'empty-comment'
  /** 内容里有 `-->`，会把注释提前闭合。 */
  | 'comment-contains-close'
  /** 内容里有空行，渲染侧的状态机跨不过去。 */
  | 'comment-spans-blank-line'
  /** 区间是空的（`to <= from`）。 */
  | 'empty-selection'
  /** 区间里的字符全是空白 —— 批注会挂在一个不存在的锚点上。 */
  | 'blank-selection'
  /** 选区跨行，而锚点是行级的（见文件头）。 */
  | 'selection-spans-lines'
  /** 区间越界（调用方手上的选区已经过期 —— 比如文件被外部改过）。 */
  | 'out-of-range';

/**
 * 与**选区本身**有关的那四种拒绝 —— `selectionRejection` 的全部取值。
 *
 * ## 为什么单独给一个类型（而不是让调用方从 `AnnotationRejection` 里挑）
 *
 * 界面层要在"动落点之前"问一次"这次点击到底能不能挂"，而它拿到的那份结论
 * 会直接进状态栏文案表。文案表是**穷尽**的（漏一条 `tsc` 就红），所以它必须
 * 知道 `selectionRejection` 只可能给出这四种 —— 否则它得为
 * `comment-contains-close` 这类**与选区无关**的理由也准备一句用户看得懂的话，
 * 而那些理由从这条路上永远到不了（内容还不存在）。
 *
 * ⚠️ 这个类型是 `AnnotationRejection` 的**子集**，所以 `insertAnnotation`
 * 那条路不需要任何转换 —— 四种都是合法的 `AnnotationRejection`。
 */
export type SelectionRejection = Extract<
  AnnotationRejection,
  'empty-selection' | 'blank-selection' | 'selection-spans-lines' | 'out-of-range'
>;

/** 构造结果。 */
export type AnnotationBuild =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: AnnotationRejection };

/** 插入结果。`ok` 时给出**新正文**与注释在新正文里的落点。 */
export type AnnotationInsert =
  | { readonly ok: true; readonly text: string; readonly range: SourceRange }
  | { readonly ok: false; readonly reason: AnnotationRejection };

/** 空白判定：批注的定界符之间只用空格分隔，所以这里就是"空格与制表符"。 */
function isBlankChar(char: string): boolean {
  return char === ' ' || char === '\t';
}

/** 内容里有没有空行（两个换行之间只有空白）。 */
function spansBlankLine(comment: string): boolean {
  return /\n[ \t\r]*\n/.test(comment);
}

/**
 * 把一条批注内容包成注释文本。
 *
 * 产出的形状是 `<!-- 内容 -->`（定界符与内容之间各一个空格）——
 * 与 `parseAnnotations` 对称：`parseAnnotations(buildAnnotation(x).text)[0].comment === x`
 * 对任何**非空、不含 `-->`、不含空行**的 `x` 成立（有穷举用例）。
 */
export function buildAnnotation(comment: string): AnnotationBuild {
  if (comment.trim() === '') {
    return { ok: false, reason: 'empty-comment' };
  }
  if (comment.includes(ANNOTATION_CLOSE)) {
    return { ok: false, reason: 'comment-contains-close' };
  }
  if (spansBlankLine(comment)) {
    return { ok: false, reason: 'comment-spans-blank-line' };
  }
  return { ok: true, text: `${ANNOTATION_OPEN} ${comment} ${ANNOTATION_CLOSE}` };
}

/**
 * **选区本身**能不能挂批注 —— 与批注内容无关的那四条检查。`null` = 可以。
 *
 * ## 为什么把它从 `insertAnnotation` 里抽出来
 *
 * 因为界面层要**先问一次**再决定插到哪儿：批注落点可能要比选区右端靠后
 * （见 `apps/desktop/src/editor/annotation-insert.ts` 的"前向吸附"），
 * 而"这一次点击到底能不能挂"必须在**动落点之前**就有答案。
 * 让调用方自己再抄一份这四条的话，两份口径迟早只改一处 ——
 * 而分叉的症状是"界面说能挂、`insertAnnotation` 说不能"（或者反过来），
 * 两边各自的用例都绿。
 *
 * 四条各自的坏法见文件头那张表（越界 / 空 / 全空白 / 跨行）。
 */
export function selectionRejection(text: string, range: SourceRange): SelectionRejection | null {
  if (range.from < 0 || range.to > text.length || range.to < range.from) {
    return 'out-of-range';
  }

  const selected = text.slice(range.from, range.to);
  if (selected === '') {
    return 'empty-selection';
  }
  if (selected.trim() === '') {
    return 'blank-selection';
  }
  if (selected.includes('\n')) {
    return 'selection-spans-lines';
  }

  return null;
}

/**
 * 在 `range` 之后插一条批注，返回新正文。
 *
 * ⚠️ **注释落在 `range.to` 上，一个字符都不多插**（不补空格）：
 * 多插一个空格会让"去批注文档"比原文多出空白，而判据是**逐字节**相同。
 * 选区末尾本来就有空白也没关系 —— 锚点的计算会跳过它。
 *
 * 三种拒绝的理由见文件头。`selection-spans-lines` 是**有意**的：
 * 与其写一条读回来对不上的批注，不如让界面告诉用户"批注挂在行内"。
 */
export function insertAnnotation(
  text: string,
  range: SourceRange,
  comment: string,
): AnnotationInsert {
  const rejected = selectionRejection(text, range);
  if (rejected !== null) {
    return { ok: false, reason: rejected };
  }

  const built = buildAnnotation(comment);
  if (!built.ok) {
    return built;
  }

  const at = range.to;
  return {
    ok: true,
    text: text.slice(0, at) + built.text + text.slice(at),
    range: { from: at, to: at + built.text.length },
  };
}

/**
 * 扫出正文里**所有**批注（按出现顺序）。
 *
 * 扫描口径与 `md-render` 的 `commentSpans` **逐字一致**（这是刻意的：两套独立实现
 * 在同一份输入上必须给出同一批区间，有一条跨包用例把这件事钉住）：
 *
 * * `<!--` 之后**第一个** `-->` 就是闭合处（不认嵌套）；
 * * 找不到闭合符 ⇒ 那一段**不是**注释，扫描到此为止（未闭合的 `<!--` 原样保留）。
 */
export function parseAnnotations(text: string): Annotation[] {
  const found: Annotation[] = [];

  /** 上一条批注的终点 —— 锚点起点不许跨过它。 */
  let previousEnd = 0;
  let from = 0;

  for (;;) {
    const open = text.indexOf(ANNOTATION_OPEN, from);
    if (open < 0) {
      break;
    }

    const close = text.indexOf(ANNOTATION_CLOSE, open + ANNOTATION_OPEN.length);
    if (close < 0) {
      break;
    }

    const end = close + ANNOTATION_CLOSE.length;

    // ── 锚点 ──
    // 起点：本行行首与"上一条批注终点"取靠右的那个。
    const lineStart = text.lastIndexOf('\n', open - 1) + 1;
    const start = Math.max(lineStart, previousEnd);

    let anchorTo = open;
    while (anchorTo > start && isBlankChar(text[anchorTo - 1]!)) {
      anchorTo -= 1;
    }
    let anchorFrom = start;
    while (anchorFrom < anchorTo && isBlankChar(text[anchorFrom]!)) {
      anchorFrom += 1;
    }

    found.push({
      from: open,
      to: end,
      comment: text.slice(open + ANNOTATION_OPEN.length, close).trim(),
      anchorFrom,
      anchorTo,
    });

    previousEnd = end;
    from = end;
  }

  return found;
}

/**
 * 去掉指定的若干条批注，返回新正文。区间**之外一个字符都不动**。
 *
 * 区间按起点排序，然后一次线性扫描（`cursor` 只往前走）。
 *
 * ⚠️ `span.from < cursor` 那道闸真正挡的是**包含**关系，不是"同一条传两次"——
 * 后者**不需要**它：`text.slice(cursor, span.from)` 在 `cursor > span.from`
 * 时本来就返回空串，`cursor` 也不会倒退。而**包含**时（后一条整个落在前一条
 * 里面）不挡的话 `cursor` 会被推回**前面**，那一段就被删两遍。
 * 这条是**突变验证**抓出来的：原来那句注释把两件事混成了一件，
 * `annotate.test.ts` 里补了包含关系的用例，注释也按实测改准。
 */
export function removeAnnotations(text: string, annotations: readonly SourceRange[]): string {
  const spans = [...annotations].sort((a, b) => a.from - b.from);

  let out = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.from < cursor) {
      continue;
    }
    out += text.slice(cursor, span.from);
    cursor = span.to;
  }

  return out + text.slice(cursor);
}

/**
 * 去掉**全部**批注 —— 也就是判据里那份"没批注的同一份文档"。
 *
 * ⚠️ 判据的参照**不是**由它算出来的（那会绕回去用被测代码）：`comment.test.ts` 里
 * 的参照是**手打**的。这个函数是给界面用的（"清除本文所有批注"），
 * 以及给往返用例做"剥完再解析，结果不变"这类自洽检查。
 */
export function stripAnnotations(text: string): string {
  return removeAnnotations(
    text,
    parseAnnotations(text).map((annotation) => ({ from: annotation.from, to: annotation.to })),
  );
}
