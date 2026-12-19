import { formatCount } from '../app/format.ts';
/**
 * 行级差异 —— **纯数据、零 DOM**（T9e）。
 *
 * 用来回答"AI 刚把文件改成什么样了"。外部变更横幅上的「查看差异」直接渲染它。
 *
 * ## 为什么是行级，不是块级
 *
 * 块级（按标题 / 段落 / 代码块切）更贴语义，但要另写一套块边界判定 ——
 * 而**显示**具体改动时仍然要落回行。本批只做行级：一套判据、一处口径。
 *
 * ## 输入的前提：换行恒为 `\n`
 *
 * `md-fs` 交出来的 `text` 已经把行尾统一成 `\n`（`DocumentSnapshot.text` 的契约），
 * 编辑器内核也按 `\n` 存。所以这里按 `\n` 切行，**不**处理 `\r\n` ——
 * 真喂进 CRLF 的话，那个 `\r` 会被当成行内容的一部分，两份本该相同的行会判成不同。
 * 那是输入违约，不是这里的 bug；但它不会报错，所以写在这里。
 *
 * ⚠️ 末尾换行会**如实**表现为多一行空行：`"a\n"` 切成 `["a", ""]`，
 * 而 `"a"` 切成 `["a"]` —— 这两份文本的字节确实不同，显示成"新增一个空行"是对的。
 *
 * ## 大文件：先裁剪，再降级
 *
 * 经典 LCS 是 O(n×m)。一份 10 万行的文件直接跑会分配 400 亿个格子 ——
 * 不是慢，是**分配不出来**。所以分两步：
 *
 * 1. **先剥掉公共前缀与公共后缀**。真实的"AI 改了这个文件"绝大多数只动中间一小段，
 *    这一步之后中间部分通常只剩几十行。
 * 2. 中间部分仍然超过 [`MAX_CELLS`] 时**降级**：整块算作"全删 + 全加"，
 *    并把 `coarse` 置为 `true`。
 *
 * `coarse` 必须如实报出去，而不是悄悄给一个看起来正常的 diff ——
 * "这个文件被整篇重写了"与"改了其中五行"对用户的含义完全不同。
 *
 * ## 两半：改了什么 / 画哪几行
 *
 * 文件里有两个公开层。上面这一半（[`diffLines`]）回答"**改了什么**"，判据是
 * 准不准；下面那一半（[`collapseUnchanged`] 起）回答"**屏幕上画哪几行**"，
 * 判据是省不省。分开住是因为它们的失败方式不同：前者错了是"显示的改动不是
 * 真的"，后者错了是"改动淹没在一万九千行无关正文里 / 界面卡死"。
 */

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { t } from '../locales/i18n.ts';
/** 一行的种类。 */
export type DiffLineKind = 'equal' | 'add' | 'del';

/** 差异里的一行。 */
export interface DiffLine {
  readonly kind: DiffLineKind;
  /** 行内容，**不含换行符**。 */
  readonly text: string;
}

/**
 * 一段连续的行。
 *
 * `equal` 段全是上下文；`change` 段里是这次改动本身。
 * 一段 `change` 内部**永远是先 `del` 后 `add`** —— 与 `git diff` 的观感一致，
 * 也免得同一行的删除与新增在视觉上交错。
 */
export interface DiffHunk {
  readonly kind: 'equal' | 'change';
  readonly lines: readonly DiffLine[];
}

/** 加了多少行、删了多少行。 */
export interface DiffStat {
  readonly added: number;
  readonly removed: number;
}

/** 两份文本的行级差异。 */
export interface LineDiff {
  readonly hunks: readonly DiffHunk[];
  readonly stat: DiffStat;
  /** 两份文本逐行相同（含"都是空文本"）。 */
  readonly identical: boolean;
  /**
   * 差异太大、退化成"整块替换"了。
   *
   * 界面据此把话说清楚（"改动太大，只显示整体替换"），而不是假装这是一份正常 diff。
   */
  readonly coarse: boolean;
}

/**
 * LCS 动态规划表的格子数上限。
 *
 * 400 万格 × 4 字节（`Uint32Array`）= 16MB，一次性分配，可接受。
 * 换算成行数是 2000 × 2000 —— 一份 2000 行的 Markdown 已经是中篇小说，
 * 而**裁剪之后**中间部分还双双超过 2000 行，基本只剩"整篇重写"这一种解释。
 */
const MAX_CELLS = 4_000_000;

/** 操作序列里的一步。 */
interface Op {
  readonly kind: DiffLineKind;
  readonly text: string;
}

/** 读 DP 表的一格。下标恒在界内，`?? 0` 只是为了让类型收窄（空子序列长度为 0）。 */
function cell(table: Uint32Array, index: number): number {
  return table[index] ?? 0;
}

/**
 * 切行。
 *
 * ⚠️ 空文本是**零行**，不是"一行空行"。`''.split('\n')` 给出的是 `['']`，
 * 照抄会让"空文件变成有内容"显示成"删掉一个空行、再加上内容" ——
 * 一个凭空出现的减号。这不是边界情况：新建的 `.md` 就是空的。
 *
 * 而末尾的换行**保留**：`'a\n'` 切成 `['a', '']`，比 `'a'` 多一行。
 * 这两份文本的字节确实不同，显示成"新增一个空行"是如实的。
 */
function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/**
 * 比较两份文本。
 *
 * `before` 是"我们手上的那份"，`after` 是"磁盘上那份" —— 方向由调用方定，
 * 但**整个应用只用一个方向**：显示"从当前内容变成磁盘内容"。
 */
export function diffLines(before: string, after: string): LineDiff {
  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);

  // 公共前缀。
  let head = 0;
  while (
    head < beforeLines.length &&
    head < afterLines.length &&
    beforeLines[head] === afterLines[head]
  ) {
    head += 1;
  }

  // 公共后缀。两个界都卡在 `head` 之上，否则 `"a"` 与 `"aa"` 这类输入会数重。
  let tail = 0;
  while (
    tail < beforeLines.length - head &&
    tail < afterLines.length - head &&
    beforeLines[beforeLines.length - 1 - tail] === afterLines[afterLines.length - 1 - tail]
  ) {
    tail += 1;
  }

  const beforeMid = beforeLines.slice(head, beforeLines.length - tail);
  const afterMid = afterLines.slice(head, afterLines.length - tail);

  // 一边为空时乘积为 0，天然不降级 —— 纯追加 / 纯删除永远走精确那条路。
  const coarse = beforeMid.length * afterMid.length > MAX_CELLS;

  const middle: Op[] = coarse
    ? [
        ...beforeMid.map((text): Op => ({ kind: 'del', text })),
        ...afterMid.map((text): Op => ({ kind: 'add', text })),
      ]
    : lcsOps(beforeMid, afterMid);

  const hunks: DiffHunk[] = [];
  if (head > 0) {
    hunks.push({
      kind: 'equal',
      lines: beforeLines.slice(0, head).map((text): DiffLine => ({ kind: 'equal', text })),
    });
  }
  pushOps(hunks, middle);
  if (tail > 0) {
    hunks.push({
      kind: 'equal',
      lines: beforeLines.slice(beforeLines.length - tail).map((text): DiffLine => ({
        kind: 'equal',
        text,
      })),
    });
  }

  let added = 0;
  let removed = 0;
  for (const op of middle) {
    if (op.kind === 'add') {
      added += 1;
    } else if (op.kind === 'del') {
      removed += 1;
    }
  }

  return { hunks, stat: { added, removed }, identical: before === after, coarse };
}

// ── 差异视图的行 ──────────────────────────────────────────────────────────
//
// 上面那半回答"改了什么"，这半回答"**屏幕上画哪几行**"。两件事分开是因为
// 它们的判据不同：前者要对（可核对），后者要**省**（一次渲染几十万个节点
// 不是慢，是把界面卡死）。
//
// ⚠️ 这一层刻意**不是组件里的一段 `slice`**：`equal` 段有多长取决于文件多大，
// 而"改动前后各留几行"是一个**判据**（留 0 行就看不见改动在哪一段里；
// 留全部就是没裁）。写在 JSX 里的话，它唯一的验证方式是打开一个真实的大文件
// 用眼睛看 —— 而本仓没有 `.test.tsx`。

/**
 * 每处改动上下各留几行上下文。
 *
 * 3 行是 `git diff` 的默认值，也是"看得见改动落在哪个段落里"的下限：
 * 1 行只够看见紧邻的那句，而 Markdown 里"改了一行"往往要看它前面是不是
 * 还在同一个列表 / 引用块里。
 */
export const CONTEXT_LINES = 3;

/** 被略过的那一段的标记。 */
export const SKIP_KIND = 'skip';

/**
 * 差异视图里的一行。
 *
 * ⚠️ `kind` 的三个取值与 [`DiffLineKind`] 逐字相同（不是另起一套），
 * 因为 `app.css` 要按 `data-kind` 选样式 —— 两套名字意味着两处可能对不上，
 * 而对不上的症状是"加号/减号那一列不出现"，不报错。
 */
export type DiffRow =
  | { readonly kind: DiffLineKind; readonly text: string }
  /** 一段没显示出来的 `equal` 行。`hidden` 是**略过了几行**，不是行号。 */
  | { readonly kind: typeof SKIP_KIND; readonly hidden: number };

/**
 * `data-kind` 的全部合法取值 —— 界面与 CSS 都从这里派生。
 *
 * 单独列出来是为了让门禁能问"CSS 里写的那个值合法吗"，而不是把四个字面量
 * 抄进用例（抄进去的清单怎么改都是绿的）。
 */
export const DIFF_ROW_KINDS: readonly (DiffLineKind | typeof SKIP_KIND)[] = [
  'equal',
  'add',
  'del',
  SKIP_KIND,
];

/**
 * 差异视图里最多画多少行。
 *
 * ⚠️ 它**不是**一个性能估算，而是一条必须存在的上限：`MAX_CELLS` 只挡住了
 * "两边都很长"，挡不住"一边极长、另一边很短" —— 纯删除 10 万行是 10万 × 1，
 * 乘积很小 ⇒ **不降级** ⇒ 差异里有 10 万条改动行。而一次挂上十万个节点不是慢，
 * 是把窗口卡死。
 *
 * 超出之后剩下的行数**如实**折进最后那一条 `skip` 里（与裁上下文用的是同一种
 * 行），屏幕上仍然看得出"这里还有东西没显示"。
 */
export const MAX_VIEW_ROWS = 2000;

/**
 * 把差异折成"屏幕上真正要画的行"：改动全留，`equal` 只留紧邻改动的那几行，
 * 总数不超过 `maxRows`。
 *
 * ## 为什么必须裁
 *
 * `diffLines` 给出的 `equal` 段是**完整的**公共前缀与后缀 —— 那正是它的职责
 * （如实报告），但一份两万行的文档改了一行，前缀就是一万九千行。整段渲染出来
 * 有两个后果：一屏里 99.9% 是与本次改动无关的正文（**用户找不到改动在哪**），
 * 以及一次挂上一万九千个节点（**界面卡死**）。
 *
 * ## 三段各自的留法
 *
 * | 这一段在哪 | 留哪边 | 为什么 |
 * |---|---|---|
 * | 开头（后面跟着改动） | **末尾** `context` 行 | 改动上方的上下文；文档开头的正文与本次改动无关 |
 * | 结尾（前面是改动） | **开头** `context` 行 | 同上，方向相反 |
 * | 夹在两处改动之间 | **两头各** `context` 行 | 中间那些行离哪一处改动都远 |
 *
 * 一份**没有任何改动**的 diff（`identical`）只有一个 `equal` 段，它同时是开头
 * 与结尾 —— 走的是"两头各留"那一档。那一档不是死代码，它也是"夹在中间"
 * 的留法；两种情形共用一段实现。
 *
 * 略过的行数**如实**写成一条 `skip` 行（而不是悄悄接上）：
 * 屏幕上必须看得出"这里跳过去了一段"，否则用户会以为两份内容真的只差那几行。
 */
export function collapseUnchanged(
  diff: LineDiff,
  context = CONTEXT_LINES,
  maxRows = MAX_VIEW_ROWS,
): readonly DiffRow[] {
  const rows: DiffRow[] = [];
  const last = diff.hunks.length - 1;

  for (let index = 0; index <= last; index += 1) {
    const hunk = diff.hunks[index];
    if (hunk === undefined) {
      continue;
    }

    if (hunk.kind === 'change') {
      rows.push(...hunk.lines);
      continue;
    }

    const lines = hunk.lines;
    // 负数取 0：`context` 传 0 时"一行上下文都不留"是合法意图，不是边界事故。
    const keep = Math.max(0, context);

    const atStart = index === 0;
    const atEnd = index === last;
    // 整份都没有改动时，那个唯一的 `equal` 段**同时**是开头与结尾。
    // 它走"两头都留"（与夹在中间的那一段同一个留法）—— 而不是"开头留尾 +
    // 结尾留头"（那两条同时生效会把同一段算两遍）。
    const only = atStart && atEnd;

    // ⚠️ 三种留法**互斥**，所以略过的那一条 `skip` 只可能出现在三个位置之一。
    // 写成三个独立的 `if` 而不是 if/else：它们是"这一段在哪"的三种取值，
    // 而各自的位置就是各自那一行；合成一条反而要再拆一次。
    const front = atStart && !only;
    const back = atEnd && !only;
    const middle = !front && !back;

    // ⚠️ 第二行的界卡在**已经留了多少**上，而不是卡在 `keep` 上。
    // 卡 `keep` 的写法（`min(keep, lines.length - keep)`）只在"两头都留"时对，
    // 而它在只留一头的两档里会把该留满的那一头**少留** —— 症状是屏幕上少了一行
    // 上下文、多报一行"略过"，而两边的数字**各自都算得出来**，不报错。
    const takeHead = front ? 0 : Math.min(keep, lines.length);
    const takeTail = back ? 0 : Math.min(keep, Math.max(0, lines.length - takeHead));

    const hidden = lines.length - takeHead - takeTail;

    if (front && hidden > 0) {
      rows.push({ kind: SKIP_KIND, hidden });
    }
    rows.push(...lines.slice(0, takeHead));
    if (middle && hidden > 0) {
      rows.push({ kind: SKIP_KIND, hidden });
    }
    rows.push(...lines.slice(lines.length - takeTail));
    if (back && hidden > 0) {
      rows.push({ kind: SKIP_KIND, hidden });
    }
  }

  // ── 总数上限 ────────────────────────────────────────────────────────
  //
  // ⚠️ 折进去的**行数**要连着被丢掉的那些 `skip` 行里的数一起算 —— 只数
  // 内容行的话，屏幕上的"略过 N 行"会比真实少掉一整段（那一段正好是被裁掉的
  // 那一批里已经折过的）。
  const cap = Math.max(0, maxRows);
  if (rows.length <= cap) {
    return rows;
  }

  const kept = rows.slice(0, cap);
  const dropped = rows
    .slice(cap)
    .reduce((sum, row) => (row.kind === SKIP_KIND ? sum + row.hidden : sum + 1), 0);
  kept.push({ kind: SKIP_KIND, hidden: dropped });
  return kept;
}

/**
 * 略过那一段的文案。
 *
 * 与 `shell/find.ts` 的 `findCountLabel` 同一条纪律：计数文案是**纯数据**。
 * 拼在组件里的话，它唯一的判据是"打开一个真实的大文件看一眼"。
 */
export function skipLabel(hidden: number): string {
  return t(MESSAGE_KEYS.diffSkipLabel, { count: formatCount(hidden) });
}

/**
 * 降级时的说明。
 *
 * ⚠️ 它必须出现。`coarse` 为真时屏幕上那份"整块替换"**不是**真实的改动形状，
 * 不说一句的话，用户会以为 AI 把整篇重写了一遍 —— 而那两件事的含义完全不同
 * （一个是要不要重读，一个是这份文档还认不认得）。
 */
export function coarseNote(): string {
  // ⚠️ **写成函数而不是常量**：常量会在 import 那一刻就把字翻好，
  // 切语言时它永远不会变 —— 而且看起来完全正常。
  return t(MESSAGE_KEYS.diffCoarseNote);
}

/**
 * 差异视图里解释加减号方向的那一句。
 *
 * ⚠️ 它是**载荷**，不是装饰。一份 diff 最容易被读反的就是方向：屏幕上那些 `−`
 * 到底是"我会失去的"还是"磁盘上原来的"？两个方向都能自圆其说，而读反的后果是
 * 用户按错了按钮。方向由 `diffLines(before, after)` 的调用方定，全应用只用
 * 一个方向（见那个函数的注），所以这一句也只有一个版本。
 */
export function directionNote(): string {
  // 同 `coarseNote`：函数，不是常量。
  return t(MESSAGE_KEYS.diffDirectionNote);
}

/**
 * 把操作序列折成若干段。
 *
 * `change` 段里先收所有 `del`、再收所有 `add`：LCS 回溯出来的顺序可能是
 * `del, add, del, add`，直接照抄会让同一处改动在视觉上被切成两半。
 */
function pushOps(hunks: DiffHunk[], ops: readonly Op[]): void {
  let index = 0;

  while (index < ops.length) {
    const first = ops[index];
    if (first === undefined) {
      return;
    }

    if (first.kind === 'equal') {
      const lines: DiffLine[] = [];
      while (index < ops.length && ops[index]?.kind === 'equal') {
        lines.push({ kind: 'equal', text: ops[index]?.text ?? '' });
        index += 1;
      }
      hunks.push({ kind: 'equal', lines });
      continue;
    }

    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (index < ops.length && ops[index]?.kind !== 'equal') {
      const op = ops[index];
      if (op !== undefined) {
        if (op.kind === 'del') {
          dels.push({ kind: 'del', text: op.text });
        } else {
          adds.push({ kind: 'add', text: op.text });
        }
      }
      index += 1;
    }
    hunks.push({ kind: 'change', lines: [...dels, ...adds] });
  }
}

/**
 * 最长公共子序列回溯。
 *
 * 表的方向是"从后往前"（`lcs[i][j]` = `before[i..]` 与 `after[j..]` 的 LCS 长度），
 * 于是回溯可以从前往后走一遍，直接产出操作序列 —— 不必先算再倒序。
 */
function lcsOps(before: readonly string[], after: readonly string[]): Op[] {
  const rows = before.length;
  const columns = after.length;
  const width = columns + 1;
  const table = new Uint32Array((rows + 1) * width);

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      const same = before[i] === after[j];
      table[i * width + j] = same
        ? cell(table, (i + 1) * width + (j + 1)) + 1
        : Math.max(cell(table, (i + 1) * width + j), cell(table, i * width + (j + 1)));
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;

  while (i < rows && j < columns) {
    const left = before[i];
    const right = after[j];

    if (left === right) {
      ops.push({ kind: 'equal', text: left ?? '' });
      i += 1;
      j += 1;
    } else if (cell(table, (i + 1) * width + j) >= cell(table, i * width + (j + 1))) {
      // 两边一样长时**先删后加**：这是 `git diff` 的习惯，
      // 也让"改了一行"显示成一对而不是一大段。
      ops.push({ kind: 'del', text: left ?? '' });
      i += 1;
    } else {
      ops.push({ kind: 'add', text: right ?? '' });
      j += 1;
    }
  }

  while (i < rows) {
    ops.push({ kind: 'del', text: before[i] ?? '' });
    i += 1;
  }
  while (j < columns) {
    ops.push({ kind: 'add', text: after[j] ?? '' });
    j += 1;
  }

  return ops;
}
