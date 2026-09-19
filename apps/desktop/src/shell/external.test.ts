/**
 * `shell/external.ts` 的测试。
 *
 * 这里钉的是**一条会丢用户数据的判断**：
 *
 * > 本地有未保存改动时，横幅上不能出现「接受」。
 *
 * 它写错的症状是"用户点了一下，自己刚写的一段没了"—— 而且**不报错**。
 * 所以 `dirty` 那一档的 `acceptLabel === null` 是本文件里最要紧的一条断言。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyChange, FORCE_ACCEPT_LABEL, promptFor, type ChangeInput } from './external.ts';

function input(overrides: Partial<ChangeInput>): ChangeInput {
  return { diskText: '', savedText: null, localText: '', ...overrides };
}

// ---------------------------------------------------------------------------
// classifyChange
// ---------------------------------------------------------------------------

test('磁盘与我们认定的那份逐字相同 —— 这是自己保存绕回来的，不是外部变更', () => {
  assert.equal(
    classifyChange(input({ diskText: 'hello', savedText: 'hello', localText: 'hello' })),
    'same',
  );
});

test('自己保存之后又改了内存 —— 磁盘没变，仍然算 same', () => {
  // 保存 → 监听器报一次 → 这时用户已经接着打字了。
  // 判据只看磁盘与 savedText，**不看内存** —— 看内存的话这一条会被误报成
  // "磁盘变了"，用户每次保存后敲第一个字都会看到横幅。
  assert.equal(
    classifyChange(input({ diskText: 'hello', savedText: 'hello', localText: 'hello world' })),
    'same',
  );
});

test('磁盘变了，但恰好变得和我们内存里一样 —— converged，不该弹', () => {
  assert.equal(
    classifyChange(input({ diskText: 'same', savedText: 'old', localText: 'same' })),
    'converged',
  );
});

test('磁盘变了、我们这边干净 —— clean，可以直接接受', () => {
  assert.equal(
    classifyChange(input({ diskText: 'new', savedText: 'old', localText: 'old' })),
    'clean',
  );
});

test('磁盘变了、我们这边有未保存改动 —— dirty', () => {
  assert.equal(
    classifyChange(input({ diskText: 'new', savedText: 'old', localText: 'mine' })),
    'dirty',
  );
});

test('还没认定过磁盘内容时一律按最保守处理 —— 不猜', () => {
  // `savedText` 为 null：刚启动、或者上一次读盘失败了。
  assert.equal(
    classifyChange(input({ diskText: 'new', savedText: null, localText: 'mine' })),
    'dirty',
  );
});

test('还没认定过、但磁盘与内存恰好一致 —— 仍然只算 converged', () => {
  assert.equal(
    classifyChange(input({ diskText: 'x', savedText: null, localText: 'x' })),
    'converged',
  );
});

test('磁盘变得和我们手上一模一样时判 converged，而不是 clean', () => {
  // 这一条只满足 converged 的条件（`localText` 是 `x`、`savedText` 是 `x2`）。
  //
  // ⚠️ 至于"converged 与 clean 谁在前"—— **测不出来，也不需要测**：
  // 两者同时成立意味着 `diskText === localText === savedText`，
  // 而那种输入在第一步就被 `same` 截住了。突变验证把两者互换过，
  // 一条用例都没变红，那条结论写进了 `classifyChange` 的头注。
  const verdict = classifyChange(input({ diskText: 'x', savedText: 'x2', localText: 'x' }));

  assert.equal(verdict, 'converged');
  assert.notEqual(verdict, 'clean');
});

// ---------------------------------------------------------------------------
// promptFor —— "拦住"那条决策的落点
// ---------------------------------------------------------------------------

test('same 与 converged 不弹横幅 —— 由调用方静默认账', () => {
  for (const verdict of ['same', 'converged'] as const) {
    const prompt = promptFor(verdict);
    assert.equal(prompt.show, false, `${verdict} 不该弹`);
    assert.equal(prompt.acceptLabel, null);
  }
});

test('干净时给「接受」，且不带冲突语气', () => {
  const prompt = promptFor('clean');

  assert.equal(prompt.show, true);
  assert.equal(prompt.conflict, false);
  assert.ok(prompt.acceptLabel !== null, '干净时必须给一个接受入口');
  assert.equal(prompt.forceAccept, false, '干净时不需要"丢弃本地改动"那个动作');
});

test('有未保存改动时，横幅上**没有**接受按钮', () => {
  const prompt = promptFor('dirty');

  assert.equal(prompt.show, true);
  assert.equal(prompt.conflict, true);
  assert.equal(
    prompt.acceptLabel,
    null,
    '这是本批最要紧的一条：有未保存改动时给出接受，等于一键丢用户的数据',
  );
  assert.equal(prompt.forceAccept, true, '接受只能出现在差异视图里');
});

test('"丢弃本地改动"那句文案必须说清会丢东西', () => {
  assert.match(FORCE_ACCEPT_LABEL, /丢弃/);
  assert.match(FORCE_ACCEPT_LABEL, /本地/);
});

test('四个判定都有归宿 —— 少一档会让某类变化静默消失', () => {
  const verdicts = ['same', 'converged', 'clean', 'dirty'] as const;

  for (const verdict of verdicts) {
    assert.equal(promptFor(verdict).verdict, verdict);
  }
});

// ---------------------------------------------------------------------------
// 正文文案（`note`）
// ---------------------------------------------------------------------------
//
// 这一节守的是"**为什么这个横幅没有接受按钮**"这句话必须在场。
// 横幅上少一个主按钮而没有任何解释，用户只会以为功能坏了 —— 而正确的读法
// 是"这样做是为了别丢你的东西"。两者在屏幕上长得一样，区别全在这一段文案。

test('⚠️ `dirty` 的正文必须解释为什么没有接受按钮', () => {
  const note = promptFor('dirty').note;

  assert.notEqual(note.trim(), '', 'dirty 那一档的正文不许为空 —— 它是唯一的解释');
  assert.match(note, /未保存/, '要说清"你手上有未保存的改动"');
  assert.match(note, /丢/, '要说清代价是丢东西');
  // 反向：正文不许出现"接受"这个词而不带否定 —— 那会让用户以为可以点。
  assert.match(note, /不提供接受|没有接受/, '必须明说这里不提供接受');
});

test('`clean` 的正文说清接受会发生什么', () => {
  const note = promptFor('clean').note;

  assert.notEqual(note.trim(), '');
  assert.match(note, /替换/, '要说清接受的动作是"替换当前正文"');
});

test('不弹横幅的两档不带正文（写了只会让人以为它们也有界面）', () => {
  for (const verdict of ['same', 'converged'] as const) {
    const prompt = promptFor(verdict);
    assert.equal(prompt.show, false);
    assert.equal(prompt.note, '', `${verdict} 不弹横幅，正文应当是空串`);
  }
});
