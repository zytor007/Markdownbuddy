/**
 * `shell/environment.ts` 的判据（T12e）。
 *
 * 这一份钉的是**决策**那一半：给一份探测结果，界面该出现什么。
 * Rust 侧那两半（字体三档、路径分类）的判据在 `crates/.../fonts.rs`
 * 与 `sync.rs`；两边合起来才是一条完整的"环境探测"判据链。
 *
 * ⚠️ 这一份里最要紧的**不是**"缺字体时弹横幅"，而是它旁边的**反例**：
 *
 * * `unknown`（说不清）**不许**弹横幅 —— 那会对一个装了字体的用户喊"你缺字体"
 * * 轮询项在**没有路径降级**时**不许**出现 —— 否则状态栏永远挂着一句"轮询 0"
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { builtinOffNote, fontNotice, fontStatusMessage, pollingHint, pollingLabel } from './environment.ts';
import type { FontReport, Remedy, WatchPlan } from '../ipc/types.ts';

function report(overrides: Partial<FontReport> = {}): FontReport {
  return { verdict: 'available', reason: null, dirsScanned: 3, matches: 12, remedies: [], ...overrides };
}

function plan(overrides: Partial<WatchPlan> = {}): WatchPlan {
  return { watched: [], polled: [], builtin: true, ...overrides };
}

const REMEDIES: readonly Remedy[] = [
  { manager: 'Debian / Ubuntu', command: 'sudo apt install fonts-noto-cjk' },
  { manager: 'Arch', command: 'sudo pacman -S noto-fonts-cjk' },
];

// ---------------------------------------------------------------------------
// fontNotice —— 哪些结论弹横幅
// ---------------------------------------------------------------------------

test('缺中文字体时给出一条横幅，并把安装命令原样带出去', () => {
  const notice = fontNotice(report({ verdict: 'missing', matches: 0, remedies: REMEDIES }));

  assert.notEqual(notice, null);
  assert.equal(notice?.title.key, MESSAGE_KEYS.bannerFontMissing);
  assert.equal(notice?.body.key, MESSAGE_KEYS.bannerFontMissingBody);
  // 命令表**逐条**带出去：少了这一条，一个"只给标题不给命令"的实现也全绿，
  // 而用户看到的会是一条"你缺字体"却不说怎么办的横幅。
  assert.deepEqual(notice?.remedies, REMEDIES);
});

test('有字体时不弹横幅', () => {
  assert.equal(fontNotice(report({ verdict: 'available' })), null);
});

test('说不清时不弹横幅 —— 那是对着装好字体的用户喊"你缺字体"', () => {
  // ⚠️ 本文件最要紧的一条反例。`unknown` 是"没测成"，不是"没有"。
  assert.equal(fontNotice(report({ verdict: 'unknown', reason: 'fcListMissing' })), null);
  assert.equal(fontNotice(report({ verdict: 'unknown', reason: 'fcListFailed' })), null);
  assert.equal(fontNotice(report({ verdict: 'unknown', reason: 'notApplicable' })), null);
});

test('还没探过时不弹横幅', () => {
  // `null`（没探过）与 `unknown`（探过、没测成）是两件事，
  // 但"要不要弹横幅"这一档上它们是同一个答案。
  assert.equal(fontNotice(null), null);
});

test('结论是"没有"但命令表为空时仍然弹横幅，只是少一段命令', () => {
  // 命令表是静态的，理论上不会空；但"少一段命令"不该让整条横幅消失 ——
  // 那样用户就完全不知道出了什么事。
  const notice = fontNotice(report({ verdict: 'missing', remedies: [] }));

  assert.notEqual(notice, null);
  assert.deepEqual(notice?.remedies, []);
});

// ---------------------------------------------------------------------------
// fontStatusMessage —— 设置项那一行（四档都说）
// ---------------------------------------------------------------------------

test('设置项那一行把四档都说清楚', () => {
  assert.equal(fontStatusMessage(report({ verdict: 'available' }))?.key, MESSAGE_KEYS.settingsFontAvailable);
  assert.equal(fontStatusMessage(report({ verdict: 'missing' }))?.key, MESSAGE_KEYS.settingsFontMissing);
});

test('设置项那一行把「说不清」的原因码原样带出去', () => {
  // 原因码不翻译：它是诊断标识 —— 翻掉之后用户报问题时说的词
  // 就和日志里对不上了。
  assert.deepEqual(fontStatusMessage(report({ verdict: 'unknown', reason: 'fcListMissing' })), {
    key: MESSAGE_KEYS.settingsFontUnknown,
    params: { reason: 'fcListMissing' },
  });
  assert.deepEqual(fontStatusMessage(report({ verdict: 'unknown', reason: 'fcListFailed' })), {
    key: MESSAGE_KEYS.settingsFontUnknown,
    params: { reason: 'fcListFailed' },
  });
});

test('「本平台不检测」走自己那条键，而不是"说不清"', () => {
  // macOS / Windows 上永远显示"说不清（notApplicable）"是错的：
  // 那两件事对用户的含义完全不同。
  assert.equal(
    fontStatusMessage(report({ verdict: 'unknown', reason: 'notApplicable' }))?.key,
    MESSAGE_KEYS.settingsFontUnsupported,
  );
});

test('还没探过时设置项那一行不渲染', () => {
  assert.equal(fontStatusMessage(null), null);
});

// ---------------------------------------------------------------------------
// pollingLabel / pollingHint —— 状态栏那一项
// ---------------------------------------------------------------------------

test('有路径降级时状态栏给出条数', () => {
  const label = pollingLabel(plan({ polled: ['/a/OneDrive/x.md', '/b/Dropbox/y.md'] }));

  assert.deepEqual(label, { key: MESSAGE_KEYS.statusPolling, params: { count: '2' } });
});

test('没有任何路径降级时状态栏那一项不出现', () => {
  // ⚠️ 第二条关键反例：`watchSet` 每次标签变化都会被调用，
  // 一个"只要调过就亮"的实现会让状态栏永远挂着一句"轮询 0"。
  assert.equal(pollingLabel(plan({ polled: [], watched: ['/a.md'] })), null);
});

test('还没同步过时不出现', () => {
  assert.equal(pollingLabel(null), null);
});

test('状态栏那一项的 title 把是哪些目录写清楚', () => {
  const hint = pollingHint(plan({ polled: ['/a/OneDrive/x.md', '/b/Dropbox/y.md'] }));

  // 只写"轮询模式"而不写是哪些目录，用户没法自己判断这件事跟他有没有关系 ——
  // 而"状态要可见"的意思正是他能据此做决定。
  assert.deepEqual(hint, {
    key: MESSAGE_KEYS.statusPollingHint,
    params: { paths: '/a/OneDrive/x.md\n/b/Dropbox/y.md' },
  });
});

test('没有降级路径时 title 也不出现', () => {
  assert.equal(pollingHint(plan({ polled: [] })), null);
  assert.equal(pollingHint(null), null);
});

// ---------------------------------------------------------------------------
// builtinOffNote —— 内置识别被关掉
// ---------------------------------------------------------------------------

test('内置识别生效时不追加那句话', () => {
  assert.equal(builtinOffNote(plan({ builtin: true })), null);
});

test('内置识别被关掉时追加那句话', () => {
  assert.deepEqual(builtinOffNote(plan({ builtin: false, polled: ['/a.md'] })), {
    key: MESSAGE_KEYS.statusPollingBuiltinOff,
    params: {},
  });
});

test('还没同步过时不追加那句话', () => {
  // `null` 计划不是"内置识别被关了" —— 编一句出来就是无中生有。
  assert.equal(builtinOffNote(null), null);
});

// ---------------------------------------------------------------------------
// 两条键的关系（不是文案，是"键真的存在"）
// ---------------------------------------------------------------------------

test('这一层用到的每个键都在 MESSAGE_KEYS 里登记过', () => {
  // 少了这条，一个把键写成字符串字面量的实现（`'banner.fontMissing'`）
  // 也能全绿 —— 而那样 `tools/check-locale-keys.mjs` 就看不见它了。
  const used = [
    fontNotice(report({ verdict: 'missing' }))?.title.key,
    fontNotice(report({ verdict: 'missing' }))?.body.key,
    fontStatusMessage(report({ verdict: 'available' }))?.key,
    fontStatusMessage(report({ verdict: 'missing' }))?.key,
    fontStatusMessage(report({ verdict: 'unknown', reason: 'fcListMissing' }))?.key,
    fontStatusMessage(report({ verdict: 'unknown', reason: 'notApplicable' }))?.key,
    pollingLabel(plan({ polled: ['/a.md'] }))?.key,
    pollingHint(plan({ polled: ['/a.md'] }))?.key,
    builtinOffNote(plan({ builtin: false }))?.key,
  ];

  const known = new Set<string>(Object.values(MESSAGE_KEYS));
  const missing = used.filter((key): key is string => key !== undefined && !known.has(key));
  // 「一条都不缺」与「这一层真的取到了键」是两件事：`used` 全是 `undefined`
  // 时 `missing` 也是空的，所以还要钉住它非空。
  assert.equal(used.filter((key) => key !== undefined).length, used.length, '有决策函数没给出键');
  assert.deepEqual(missing, [], '这些键不在 MESSAGE_KEYS 里');
});
