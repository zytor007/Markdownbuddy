/**
 * 「编辑 → 文档 → 磁盘」这条通路上的**纯数据**部分。
 *
 * ## 为什么要有这个文件
 *
 * 保存这件事有三处判断，每一处都有一种**不报错**的错法：
 *
 * | 判断 | 写错的症状 |
 * |---|---|
 * | 「现在有没有未保存的改动」 | 状态栏一直显示"已保存"，用户关窗口时丢掉一整段 |
 * | 「保存成功后快照要怎么更新」 | 第一次保存成功、第二次**永远**被并发闸门拦下 |
 * | 「保存失败该对用户说什么」 | 界面上出现 `file_changed_on_disk` 这种开发者码 |
 *
 * 三处都不住在 React 里，所以它们能裸 Node 断言 —— 本仓没有 `.test.tsx`、
 * 也没有 jsdom（`docs/02` §4.3：判据先纯数据、后接线）。
 *
 * ## `dirty` 是**派生**的，不是维护出来的
 *
 * 没有 `dirty: boolean` 这个字段，只有 `savedText`（上一次**真的写进磁盘**的那一份）
 * 与 `document.text`（当前正文）。两者不等就是脏。
 *
 * 这一条不是洁癖，它挡掉的是一个具体的静默数据丢失：
 *
 * 1. 用户打字 → 按保存 → 请求飞出去
 * 2. 请求还没回来，用户又打了一个字
 * 3. 请求成功返回 → 如果这里无脑 `dirty = false`，那**最后那个字**就被
 *    标记成"已保存"了 —— 而它从来没进过磁盘
 *
 * 派生写法让第 3 步不可能发生：保存成功写的是 `savedText = 我发出去的那一份`，
 * 当前正文比它新，于是照旧是脏的。**用户看得见**（状态栏还写着"未保存"），
 * 而不是以为存上了。
 */

import type { DocumentSnapshot, SaveReport } from '../ipc/types.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { t } from '../locales/i18n.ts';
/**
 * 当前正文有没有还没写进磁盘的改动。
 *
 * ⚠️ 两个 `null` 都按"不脏"处理，这是刻意的：
 *
 * * `document === null` —— 没有打开的文档，谈不上脏。
 * * `savedText === null` —— 还没有"上次成功保存"这个基准。今天它只在
 *   `openPath` 之前出现，而那时也没有文档。**不拿 `document.text` 当基准**：
 *   那会让"刚打开、一个字节都没动"与"改过又存过"在状态栏上长得一模一样。
 */
export function isDirty(document: DocumentSnapshot | null, savedText: string | null): boolean {
  return document !== null && savedText !== null && document.text !== savedText;
}

/** 数换行个数。口径与 Rust 侧 `snapshot()` 里那句 `text.matches('\n').count()` 一致。 */
function countBreaks(text: string): number {
  return text.split('\n').length - 1;
}

/**
 * 保存成功后，把快照里的**字节层事实**换成新的。
 *
 * ## ⚠️ 这个函数存在的唯一理由：字节数、修改时间与摘要是并发闸门的令牌
 *
 * `save_document` 在写盘之前会先比一次：磁盘上的字节数、修改时间和 SHA-256 摘要，
 * 是不是还等于**打开时**记下的那份事实（`crates/md-fs` 的并发保护）。
 * 文件层还会在临时文件落盘后、替换前复核摘要，以缩短外部编辑器与当前保存发生冲突的窗口。
 *
 * 于是保存成功之后**必须**把这三个值刷新成刚写下去的那一份。漏了这一步的症状
 * 非常具体：**第一次保存成功，之后每一次保存都被拦下**，而错误码是
 * `file_changed_on_disk` —— 界面告诉用户"文件被别的程序改过了"，
 * 但用户什么都没做。他会去怀疑杀毒软件、云盘同步、别的编辑器，
 * 唯独不会怀疑是这里少了一行。
 *
 * ## 哪些字段跟着换、哪些**不换**
 *
 * | 字段 | 处理 | 为什么 |
 * |---|---|---|
 * | `byteLen` | `report.bytesWritten` | 刚写下去的字节数就是磁盘上现在的长度 |
 * | `modifiedMs` | `report.modifiedMs` | 同上，下一次闸门要比的就是它 |
 * | `contentHash` | `report.contentHash` | 保存后的原始字节摘要，供后续保存复核 |
 * | `encoding` | `report.encoding` | `save_document` 永远按文件自己的编码写回，理论上不变；照抄报告比"假装知道"好 |
 * | `lineEndings.breaks` | 按**发出去的那一份**重数 | Rust 的快照也是从正文数出来的，口径要一致 |
 * | `lineEndings.label` / `mixed` | **不动** | 见下 |
 * | `text` / `path` / `directory` / `fileName` | **不动** | 见下 |
 *
 * **`label` / `mixed` 不动的理由**：行尾映射（哪个换行原本是 CRLF）只存在于
 * 文件层的 `LineEndingMap` 里，前端手里只有文本。而文件层自己**也不刷新**它 ——
 * `Document::write_to` 会更新路径、编码、可逆性、文本快照、磁盘摘要与磁盘状态，
 * 从来不动 `eol` 映射。所以"保存后行尾信息保持原样"这句话两侧说的是同一件事；
 * 要真刷新，得连 `md-fs` 一起改，那是另一批。
 *
 * **`text` 不动的理由**：`savedText` 是"写进磁盘的那一份"，而 `document.text`
 * 是"用户现在看到的这一份"。保存期间用户可能又打了字，把 `text` 覆盖成
 * `savedText` 等于**回滚用户的输入**。
 *
 * **`path` 不动的理由**：`save_document` 写的就是原路径（换路径是
 * `save_as_utf8` / `save_to` 那条独立通道）。哪天"另存为"要复用这个动作，
 * 那时再一起处理 —— 今天照抄 `report.path` 只会掩盖"路径换了但
 * `directory` 没换"这件事。
 */
export function applySaveReport(
  document: DocumentSnapshot,
  report: SaveReport,
  savedText: string,
): DocumentSnapshot {
  return {
    ...document,
    byteLen: report.bytesWritten,
    modifiedMs: report.modifiedMs,
    contentHash: report.contentHash,
    ...(report.fileRevision ? { fileRevision: report.fileRevision } : {}),
    encoding: report.encoding,
    lineEndings: { ...document.lineEndings, breaks: countBreaks(savedText) },
  };
}

/** 保存失败时前端要用到的两个字段（`MarkdownBuddyError` 结构上满足它）。 */
export interface SaveFailure {
  readonly code: string;
  readonly detected: string | null;
}

/**
 * 外壳层并发闸门拒掉保存时用的码。
 *
 * ⚠️ 抽成常量是因为它**有两个读者**：下面那张文案表，以及 `store.ts` 的
 * `saveDocument`（它据此判断"这次失败意味着磁盘变了"，然后去读一遍 ——
 * 那是 T9e 的第二条外部变更通路）。两处各写一遍字面量的话，改一处不会报错，
 * 症状是"保存被闸门拦下之后，那条横幅不再出现"。
 */
export const CHANGED_ON_DISK_CODE = 'file_changed_on_disk';

/**
 * 错误码 → 界面文案。**这是前端唯一一处按 `code` 查文案的表。**
 *
 * ⚠️ **绝不解析 `message`**。那条文本是给开发者看的诊断信息（英文、会被整段贴进
 * issue），措辞随时可能改；`code` 才是对外契约（`crates/md-fs/src/error.rs` 的
 * `Error::code()` 与 `apps/desktop/src-tauri/src/ipc/document.rs` 的
 * 并发检查、另存和新建保护错误码）。
 *
 * 文件层错误和外壳层的并发写入、另存为、新建文件保护都在这里翻译。
 */
const SAVE_FAILURES: Readonly<Record<string, (detected: string | null) => string>> = {
  [CHANGED_ON_DISK_CODE]: () =>
    t(MESSAGE_KEYS.saveChangedOnDisk),
  safe_publish_unavailable: () => t(MESSAGE_KEYS.saveVolume),
  displaced_file: () => t(MESSAGE_KEYS.saveDisplaced),
  read_failed: () => t(MESSAGE_KEYS.saveReadFailed),
  write_failed: () => t(MESSAGE_KEYS.saveWriteFailed),
  copy_source_overwrite: () => t(MESSAGE_KEYS.saveCopySource),
  file_exists: () => t(MESSAGE_KEYS.fileExists),
  verify_mismatch: () =>
    t(MESSAGE_KEYS.saveShortWrite),
  non_utf8: (detected) =>
    t(MESSAGE_KEYS.saveLossyPrefix, { encoding: detected ?? t(MESSAGE_KEYS.saveUnknownEncoding) }) +
    t(MESSAGE_KEYS.saveLossySuffix),
  lossy_decode: () =>
    t(MESSAGE_KEYS.saveNotRoundTrippable),
};

/**
 * 保存失败该对用户说什么；表里没有这个码时交回 `null`。
 *
 * 交回 `null` 而不是"一句兜底的抱歉"：兜底文案会把"我们没为这个码写过文案"
 * 这件事盖住，于是新加的失败路径会一直以一句含糊的话出现在用户面前。
 * 调用方（`Banners`）拿到 `null` 时退回显示原始的 `code` —— 难看，
 * 但那正是"这里缺一条文案"的可见信号。
 */
export function saveFailureMessage(failure: SaveFailure): string | null {
  const describe = SAVE_FAILURES[failure.code];
  return describe === undefined ? null : describe(failure.detected);
}

/** 表里认识哪些码。给用例用 —— 它要和 Rust 那边的码对得上。 */
export const KNOWN_SAVE_FAILURE_CODES: readonly string[] = Object.keys(SAVE_FAILURES);
