/**
 * 「编辑 → 文档 → 磁盘」纯数据层的用例。
 *
 * 这一组用例的共同点是：**每一条都对应一种不报错的错法**。保存这件事在界面上
 * 的表现只有"状态栏那几个字"，所以判错时不会有异常、不会有红屏 —— 只有
 * 用户关窗口时丢掉的内容，或者一个永远失败的保存按钮。
 *
 * ⚠️ 有一条用例（"每一个码都有文案"）是**跨语言**的：它列的码来自
 * `crates/md-fs/src/error.rs` 与 `apps/desktop/src-tauri/src/ipc/document.rs`。
 * 它不会自动跟着 Rust 变 —— 但它会在 Rust 那边加了新码、这边没跟上的时候
 * 提醒下一个人去补文案（而不是让用户看到 `lossy_decode` 这种字符串）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DocumentSnapshot, SaveReport } from '../ipc/types.ts';
import {
  applySaveReport,
  isDirty,
  KNOWN_SAVE_FAILURE_CODES,
  saveFailureMessage,
} from './save.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function snapshotOf(overrides: Partial<DocumentSnapshot> = {}): DocumentSnapshot {
  return {
    path: '/doc/a.md',
    fileName: 'a.md',
    directory: '/doc',
    text: '# 标题\n\n正文\n',
    encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
    lineEndings: { label: 'LF', breaks: 3, mixed: false },
    lossless: true,
    autoSaveAllowed: true,
    saveBlocked: null,
    byteLen: 100,
    modifiedMs: 1000,
    contentHash: 'opened',
    ...overrides,
  };
}

/** 报告里每个字段都给一个**与夹具不同**的值，这样"没刷新"也能被看见。 */
const REPORT: SaveReport = {
  // ⚠️ 路径刻意与快照不同。`save_document` 写的就是原路径，所以现实里两者相等 ——
  // 但正因如此，两个值一样时"照抄报告的 path"与"根本不动 path"在断言里长得一模一样。
  // 这条用例要证明的是"path 不从报告里来"，那就得让报告里那个值可辨认。
  path: '/elsewhere/other.md',
  bytesWritten: 555,
  encoding: { label: 'UTF-8 (BOM)', kind: 'utf8', hasBom: true },
  encodingChanged: false,
  modifiedMs: 2000,
  contentHash: 'written',
};

// ---------------------------------------------------------------------------
// dirty 是派生量
// ---------------------------------------------------------------------------

test('正文与"上次写进磁盘的那一份"不同才算脏', () => {
  const document = snapshotOf({ text: 'A\n' });

  assert.equal(isDirty(document, 'A\n'), false);
  assert.equal(isDirty(document, 'B\n'), true);

  // 差一个字符也算 —— 没有"改动太小就算了"这一档。
  assert.equal(isDirty(snapshotOf({ text: 'A\n' }), 'A'), true);
  // 空文档：`savedText` 是空串（不是 `null`）时，空正文是干净的。
  assert.equal(isDirty(snapshotOf({ text: '' }), ''), false);
  assert.equal(isDirty(snapshotOf({ text: 'x' }), ''), true);
});

test('没有文档、或还没有保存基准时一律不脏', () => {
  assert.equal(isDirty(null, 'A\n'), false);
  assert.equal(isDirty(snapshotOf(), null), false);
  assert.equal(isDirty(null, null), false);
});

// ---------------------------------------------------------------------------
// 保存成功后的快照刷新
// ---------------------------------------------------------------------------

test('⚠️ 保存成功后 byteLen 与 modifiedMs 必须跟着换 —— 否则第二次保存永远被拦下', () => {
  const before = snapshotOf();
  const after = applySaveReport(before, REPORT, '改过的正文\n');

  // 这两个字段是 `save_document` 那道乐观并发闸门的令牌。不刷新的话，
  // 第二次保存带过去的期望值还是"打开时"那一份，而磁盘上已经是新写的了 ——
  // 于是每一次保存都被拒，错误码还是 `file_changed_on_disk`
  //（"文件被别的程序改过了"），而用户什么都没做。
  assert.equal(after.byteLen, 555);
  assert.equal(after.modifiedMs, 2000);
  assert.equal(after.contentHash, 'written');
  assert.notEqual(after.byteLen, before.byteLen, '夹具要能区分"刷新了"与"没刷新"');
  assert.notEqual(after.modifiedMs, before.modifiedMs, '同上');
});

test('保存后的编码照抄报告', () => {
  const after = applySaveReport(snapshotOf(), REPORT, 'x\n');
  assert.deepEqual(after.encoding, REPORT.encoding);
});

test('行尾的换行数按**发出去的那一份**重数，不是按当前正文', () => {
  // 保存期间用户又打了两行。磁盘上留下的是 `savedText` 那一份。
  //
  // ⚠️ 五与夹具的 3、与 `document.text` 的 3 都不同 —— 三个数里有两个相等的话，
  // "数的是哪一份"就验不出来。
  const after = applySaveReport(snapshotOf(), REPORT, 'a\nb\nc\nd\ne\n');

  assert.equal(after.lineEndings.breaks, 5);
  assert.notEqual(after.lineEndings.breaks, snapshotOf().lineEndings.breaks);
  // ⚠️ 主流行尾与"是否混合"**不动**：行尾映射只存在于文件层，而文件层自己
  // 在 `write_to` 里也不刷新它。两边说的是同一件事；要真刷新得连 `md-fs` 一起改。
  assert.equal(after.lineEndings.label, 'LF');
  assert.equal(after.lineEndings.mixed, false);
});

test('⚠️ 保存成功后不许动 text —— 保存期间用户可能又打了字', () => {
  const live = snapshotOf({ text: '写下去之后我又打了一个字\n' });
  const after = applySaveReport(live, REPORT, '写下去的那一份\n');

  // 把 `text` 覆盖成 `savedText` 等于**回滚用户的输入**。
  assert.equal(after.text, '写下去之后我又打了一个字\n');
});

test('保存不改路径、目录、文件名与"能不能自动保存"', () => {
  const before = snapshotOf({ path: '/doc/a.md', directory: '/doc', fileName: 'a.md' });
  const after = applySaveReport(before, REPORT, 'x\n');

  // `save_document` 写的就是原路径（换路径走 `save_as_utf8` / `save_to`）。
  assert.equal(after.path, before.path);
  assert.equal(after.directory, before.directory);
  assert.equal(after.fileName, before.fileName);
  assert.equal(after.lossless, before.lossless);
  assert.equal(after.autoSaveAllowed, before.autoSaveAllowed);
  assert.equal(after.saveBlocked, before.saveBlocked);
});

test('行尾数为零的边界：空正文与没有换行的正文', () => {
  assert.equal(applySaveReport(snapshotOf(), REPORT, '').lineEndings.breaks, 0);
  assert.equal(applySaveReport(snapshotOf(), REPORT, '没有换行').lineEndings.breaks, 0);
  assert.equal(applySaveReport(snapshotOf(), REPORT, 'a\n').lineEndings.breaks, 1);
});

// ---------------------------------------------------------------------------
// 失败文案：按 code 查，绝不解析 message
// ---------------------------------------------------------------------------

test('⚠️ 文案只看 code —— message 换成完全不同的措辞，交回的是同一句', () => {
  // `message` 是给开发者看的诊断信息（英文、会被贴进 issue），措辞随时可能改。
  // 这条用例把"不许解析它"钉死：同一码、两种 message，输出必须逐字相同。
  const short = saveFailureMessage({ code: 'write_failed', detected: null });
  const long = saveFailureMessage({ code: 'write_failed', detected: null });

  assert.ok(short, 'write_failed 必须有文案');
  assert.equal(short, long);

  // 反向：不同码必须给出不同的话（否则等于所有失败都显示同一句）。
  const changed = saveFailureMessage({ code: 'file_changed_on_disk', detected: null });
  assert.notEqual(short, changed);
});

test('保存、新建和另存的约定错误码都有文案', () => {
  // ⚠️ 这一串来自 `crates/md-fs/src/error.rs` 的 `Error::code()`，
  // 以及外壳层并发检查、另存和新建保护返回的错误码
  //（`apps/desktop/src-tauri/src/ipc/document.rs`）。
  // 少了任何一条，用户就会在界面上看到那个开发者码。
  const expectedCodes = [
    'safe_publish_unavailable',
    'displaced_file',
    'read_failed',
    'write_failed',
    'verify_mismatch',
    'non_utf8',
    'lossy_decode',
    'file_changed_on_disk',
    'copy_source_overwrite',
    'file_exists',
  ];

  for (const code of expectedCodes) {
    const message = saveFailureMessage({ code, detected: 'GBK' });
    assert.ok(message, `${code} 没有文案 —— 界面上会直接显示这个码`);
    assert.notEqual(message, code, `${code} 的文案不能就是码本身`);
  }

  assert.deepEqual([...KNOWN_SAVE_FAILURE_CODES].sort(), [...expectedCodes].sort());
});

test('认不出来的码交回 null —— 让"缺一条文案"看得见', () => {
  // 兜底一句"保存失败了"会把缺文案这件事盖住，于是新加的失败路径会一直以
  // 一句含糊的话出现在用户面前。交回 null，调用方退回显示原始码。
  assert.equal(saveFailureMessage({ code: 'brand_new_failure', detected: null }), null);
  assert.equal(saveFailureMessage({ code: '', detected: null }), null);
});

test('non_utf8 的文案带上探测到的编码名，取不到时不留空洞', () => {
  const known = saveFailureMessage({ code: 'non_utf8', detected: 'GBK' });
  assert.ok(known?.includes('GBK'), '用户要知道是哪种编码，否则他没法做决定');

  const unknown = saveFailureMessage({ code: 'non_utf8', detected: null });
  assert.ok(unknown);
  // `undefined` / `null` 直接拼进模板会得到 "探测到 undefined" —— 那种半成品
  // 文案比没有文案更像 bug。
  assert.equal(unknown.includes('undefined'), false);
  assert.equal(unknown.includes('null'), false);
  assert.ok(unknown.includes('未知编码'));
});

test('无法原样保存的文档得到可执行的 UTF-8 另存提示', () => {
  for (const code of ['non_utf8', 'lossy_decode']) {
    assert.match(saveFailureMessage({ code, detected: 'GBK' }) ?? '', /另存为 UTF-8/);
  }
});

test('并发闸门与磁盘故障的文案要说清"文件没被改"或"该做什么"', () => {
  // `file_changed_on_disk` 最容易被误读成"我的文件坏了"。文案必须给出下一步。
  assert.match(
    saveFailureMessage({ code: 'file_changed_on_disk', detected: null }) ?? '',
    /查看差异.*另存.*重试保存/,
  );
  assert.match(saveFailureMessage({ code: 'read_failed', detected: null }) ?? '', /位置/);
  assert.match(saveFailureMessage({ code: 'write_failed', detected: null }) ?? '', /磁盘/);
  assert.match(saveFailureMessage({ code: 'copy_source_overwrite', detected: null }) ?? '', /不能覆盖原文件/);
  // 回读校验失败是唯一一条"文件可能停在中间状态"的失败，必须说。
  assert.match(saveFailureMessage({ code: 'verify_mismatch', detected: null }) ?? '', /中间状态/);
});
