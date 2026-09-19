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
 */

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
