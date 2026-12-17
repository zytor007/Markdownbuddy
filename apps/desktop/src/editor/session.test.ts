/**
 * 编辑器生命周期的测试 —— 守的是"**装什么、换什么、什么时候换**"。
 *
 * 本文件全部在裸 Node 里跑，而且**一个 view 都不需要**：`EditorState` /
 * `Compartment` / `undoDepth` 都不碰 DOM。这一点是刻意的 —— `EditorPane` 是
 * React 组件，本仓没有 `.test.tsx`（也没有 jsdom），所以凡是留在组件里的判断，
 * 都只能靠真机上"点一下看对不对"来验。
 *
 * | 用例组 | 判据 | 漏了它会长什么样 |
 * |---|---|---|
 * | `initialStateFor` | 两档各装哪些扩展、`extra` 在不在最后、**行尾等价类** | 源码态也挂实时预览 ⇒ 切过去看到的还是渲染后的样子（**不报错**） |
 * | `modeOf` | 从 state 反推出的档与装进去的一致 | 反推口径与装配口径分叉 ⇒ `reconfigureFor` 永远"觉得没变"，**切档整个失效** |
 * | `reconfigureFor` | 切档真的换了扩展（**来回都要**）；**同档交回 `null`**；**撤销历史不掉**；**`extra` 换不掉** | 重配把底座 / `extra` 一起换掉 ⇒ 每切一次档撤销历史清空、切到源码态后打字不再上报；同档也重配 ⇒ 已算好的装饰全丢 |
 * | `replaceDocumentFor` | 内容没变交回 `null`；变了就整篇替换 + 光标回文首 | 无条件替换 ⇒ 改个字号就把光标弹回文首、把撤销历史塞满 |
 *
 * ## ⚠️ 两条用例是**突变验证逼出来的**
 *
 * 第一版的 `切档真的换了扩展` 只断言"编辑 → 源码之后那个 field 没了"，
 * `extra` 那条只断言 `initialStateFor` 里两档都有它 —— 两处都能被
 * "把这一段整个清空"与"把 `extra` 关进 Compartment"骗过去（14 处突变里逃逸的
 * 2 处正是这两条）。补上"切回来 field 要回来"与"切档之后 `extra` 还在"之后
 * 14/14 全捕获。`/tmp/mutate-t9b-34.mjs`。
 *
 * ## ⚠️ 本文件里有一条"前提"用例，不是"行为"用例
 *
 * `正文原样进编辑器，只有行尾被归成 \n` 的后半段钉的是**两侧共同的前提**：
 * `\r\n` / `\r` 一律归 `\n`。归它的两处是
 * `crates/md-fs/src/eol.rs::normalize_newlines` 与 CodeMirror 的 `Text.of`，
 * 规则逐字一致。这一条红了要重想的是整条行尾链路，不是这个函数。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { undoDepth } from '@codemirror/commands';
import { EditorState, StateField, type TransactionSpec } from '@codemirror/state';

import { initialGateState } from '@markdownbuddy/md-editor';

import {
  decorationsOf,
  fromEditorState,
  livePreviewStateField,
  setLivePreviewDecorations,
  stepLivePreview,
} from './livePreview.ts';
import {
  createEditorSession,
  documentSyncExtension,
  initialStateFor,
  modeOf,
  reconfigureFor,
  replaceDocumentFor,
} from './session.ts';
import { fullViewport, stubPort } from './test-doc.ts';

/** 一份带块级构造的源码，够让装饰计划非空。 */
const SOURCE = '# 标题\n\n> 引用\n\n- [x] 待办\n';

/** 把一份 `TransactionSpec | null` 派进 state；`null` 直接断言失败。 */
function applyOrFail(state: EditorState, spec: TransactionSpec | null, why: string): EditorState {
  if (spec === null) {
    assert.fail(why);
  }
  return state.update(spec).state;
}

// ---------------------------------------------------------------------------
// 初始 state
// ---------------------------------------------------------------------------

test('⚠️ 源码态的初始 state 里**没有**实时预览那个 field —— "一个字都不藏"的机制', () => {
  const session = createEditorSession({ port: stubPort() });
  const state = initialStateFor(session, { text: SOURCE, mode: 'source' });

  // 判据是"field 在不在"，**不是**"派一下 effect 试试"：`StateEffect` 不绑 field，
  // 往没挂那个 field 的 state 里派它的 effect 既不会抛、也不会留下痕迹
  // （实测 `@codemirror/state` 6.7.5，见下面那条用例）。也就是说"没有实时预览"
  // 这件事**不可能**靠行为观察出来，只能靠这个断言。
  assert.equal(
    state.field(livePreviewStateField, false),
    undefined,
    '源码态挂上了实时预览 —— 切过去会看到渲染后的样子，而且不报错',
  );
  assert.equal(decorationsOf(state).size, 0, '源码态一个字都不该被藏、一个部件都不该被插');
});

test('编辑态的初始 state 里有那个 field，初始是空的（装饰由协调者异步填）', () => {
  const session = createEditorSession({ port: stubPort() });
  const state = initialStateFor(session, { text: SOURCE, mode: 'edit' });
  assert.notEqual(state.field(livePreviewStateField, false), undefined);
  assert.equal(decorationsOf(state).size, 0, '`create` 是 `Decoration.none` —— 还没人喂它');
});

test('⚠️ 正文原样进编辑器，**只有行尾被归成 `\\n`**（归它的两处规则逐字一致）', () => {
  const session = createEditorSession({ port: stubPort() });

  // 前半：**我们这一层不做任何规整**。BOM、末尾空行、连续空行都原样 ——
  // 顺手规整就是"改用户文档"，而红线 3 说只有用户意图的变更才改字节。
  for (const text of ['', 'a', 'a\nb', 'a\n\n', '\uFEFF# 带 BOM\n']) {
    assert.equal(
      initialStateFor(session, { text, mode: 'edit' }).doc.toString(),
      text,
      '编辑态不许顺手规整正文',
    );
  }

  // ⚠️ 后半是**前提**，不是我们的行为：`\r\n` 与单独的 `\r` 都会变成 `\n`。
  // 归它的有两处，规则**逐字一致**（实测 8 个输入，0 处不符）：
  //
  //   * `crates/md-fs/src/eol.rs::normalize_newlines`（`Document::set_text` 调它，
  //     而 `Document::text()` 交出来的就已是规范化的那一份）
  //   * CodeMirror 的 `Text.of`（`Text` 内部只存 `\n`，`doc.toString()` 也只吐 `\n`）
  //
  // 所以"父组件给的正文全是 `\n`"这条前提在**两侧都成立**，
  // `replaceDocumentFor` 直接比字符串就够，不需要在 TS 里再写第三份规整规则。
  //
  // 这一组如果哪天红了，说明**等价类**变了 —— 那时要重新想的是整条行尾链路
  // （`md-fs` 的 `LineEndingMap` 怎么把逐行行尾还原回去），不是这一条用例。
  const EOL: readonly (readonly [string, string])[] = [
    ['a\r\nb', 'a\nb'],
    ['a\rb', 'a\nb'],
    ['a\r\rb', 'a\n\nb'],
    ['a\n\r\nb', 'a\n\nb'],
    ['a\r\n\r\nb', 'a\n\nb'],
    ['\r\n', '\n'],
  ];
  for (const [input, expected] of EOL) {
    assert.equal(
      initialStateFor(session, { text: input, mode: 'edit' }).doc.toString(),
      expected,
      `${JSON.stringify(input)} 的归法与预期不符 —— CM 或 md-fs 那侧改了口径？`,
    );
  }
});

test('`extra` 追加在**最后**，而且**在 Compartment 之外**（两档都在）', () => {
  const marker = StateField.define<number>({ create: () => 0, update: (value) => value });
  const session = createEditorSession({ port: stubPort(), extra: [marker] });

  for (const mode of ['edit', 'source'] as const) {
    const state = initialStateFor(session, { text: SOURCE, mode });
    assert.notEqual(
      state.field(marker, false),
      undefined,
      `${mode} 档里 extra 不见了 —— 它不该被 Compartment 换掉`,
    );
  }
});

test('⚠️ 切档之后 `extra` 还在 —— "在 Compartment 之外"**真正的**判据', () => {
  // ⚠️ 上面那条只看 `initialStateFor`，而它在两种写法下都绿：把 `extra` 关进
  // Compartment **也**能让初始 state 里两个档都有它（它就在那个扩展列表里）。
  // 真正会露出来的是**切档那一刻** —— 重配会把 Compartment 的内容整个换掉。
  //
  // 症状很具体：文档同步的 `updateListener` 是走 `extra` 进来的，所以"切到源码态
  // 之后打字不再上报"（正文改了、store 里还是旧的），而**没有任何报错**。
  const marker = StateField.define<number>({ create: () => 0, update: (value) => value });
  const session = createEditorSession({ port: stubPort(), extra: [marker] });

  let state = initialStateFor(session, { text: SOURCE, mode: 'edit' });
  for (const mode of ['source', 'edit', 'source'] as const) {
    state = applyOrFail(state, reconfigureFor(state, session, mode), `切到 ${mode} 该派事务`);
    assert.notEqual(
      state.field(marker, false),
      undefined,
      `切到 ${mode} 之后 extra 不见了 —— 它被关进 Compartment 了？`,
    );
  }
});

// ---------------------------------------------------------------------------
// 反推当前档
// ---------------------------------------------------------------------------

test('`modeOf` 反推出来的档与装进去的一致（两档都试）', () => {
  const session = createEditorSession({ port: stubPort() });
  for (const mode of ['edit', 'source'] as const) {
    assert.equal(modeOf(initialStateFor(session, { text: SOURCE, mode })), mode);
  }
});

// ---------------------------------------------------------------------------
// 切档
// ---------------------------------------------------------------------------

test('⚠️ 切档真的换了扩展：编辑 → 源码之后那个 field 就没了', () => {
  const session = createEditorSession({ port: stubPort() });
  const before = initialStateFor(session, { text: SOURCE, mode: 'edit' });
  const after = applyOrFail(before, reconfigureFor(before, session, 'source'), '切档该派事务');

  assert.equal(modeOf(after), 'source');
  assert.equal(after.field(livePreviewStateField, false), undefined);
  assert.equal(decorationsOf(after).size, 0);

  // ⚠️ **回来的那一段也要断言。** 只写"去了"的话，"把这一段整个清空"
  // （`reconfigure([])`，也就是切到**任何**档都不给扩展）也能让它全绿 ——
  // 而那时切回编辑态看到的是**源码**，实时预览整个失效。
  const back = applyOrFail(after, reconfigureFor(after, session, 'edit'), '切回来该派事务');
  assert.equal(modeOf(back), 'edit');
  assert.notEqual(
    back.field(livePreviewStateField, false),
    undefined,
    '切回编辑态之后那个 field 必须回来 —— 没回来就是"切档重配成了空"',
  );
});

test('⚠️ 切档**不掉撤销历史**（这一条守的是"底座不进 Compartment"）', () => {
  const session = createEditorSession({ port: stubPort() });
  let state = initialStateFor(session, { text: 'a', mode: 'edit' });
  state = state.update({ changes: { from: 0, insert: 'X' } }).state;
  state = state.update({ changes: { from: 0, insert: 'Y' } }).state;

  const before = undoDepth(state);
  assert.ok(before > 0, '前提变了：改两次之后撤销栈是空的，这条用例就没意义了');

  const reconfigured = applyOrFail(state, reconfigureFor(state, session, 'source'), '切档该派事务');
  assert.equal(
    undoDepth(reconfigured),
    before,
    '切一次档撤销历史就少了一截 —— 底座被包进 Compartment 了？' +
      '实测 `reconfigure([])` 会把字段整个拿走（撤销历史 1 → 0），' +
      '所以底座必须留在 Compartment 外面',
  );

  // 切回去也不掉。
  const back = applyOrFail(reconfigured, reconfigureFor(reconfigured, session, 'edit'), '切回来');
  assert.equal(undoDepth(back), before);
});

test('⚠️ 切到**同一档**时交回 `null`（重复重配会把已算好的装饰全丢掉）', () => {
  const session = createEditorSession({ port: stubPort() });
  const edit = initialStateFor(session, { text: SOURCE, mode: 'edit' });
  const source = applyOrFail(edit, reconfigureFor(edit, session, 'source'), '先切到源码态');

  assert.equal(reconfigureFor(edit, session, 'edit'), null, '编辑态问编辑态不该重配');
  assert.equal(reconfigureFor(source, session, 'source'), null, '源码态问源码态不该重配');

  // ⚠️ 反面：跨档时**必须**派。少了这两条，"把 `reconfigureFor` 改成永远返回 `null`"
  // 也能让上面两条全绿 —— 而那时切档整个失效（切到源码态看到的还是渲染后的样子）。
  assert.notEqual(reconfigureFor(edit, session, 'source'), null, '编辑态 → 源码态必须重配');
  assert.notEqual(reconfigureFor(source, session, 'edit'), null, '源码态 → 编辑态必须重配');
});

test('⚠️ 重配**确实**会把装饰丢掉 —— 这是"同档不派"那条判据的**反向**断言', () => {
  // 没有这一条的话，"同档交回 null"可以靠"把 reconfigureFor 改成永远返回 null"
  // 来满足，而那时**切档整个失效**（切到源码态还是渲染后的样子）。
  // 所以这里反过来证明：真派了事务，装饰**会**没。
  const session = createEditorSession({ port: stubPort() });
  const port = stubPort();
  let state = initialStateFor(session, { text: SOURCE, mode: 'edit' });

  const step = stepLivePreview(
    initialGateState(),
    {
      source: SOURCE,
      root: fromEditorState(state),
      visibleRanges: fullViewport(SOURCE),
      selection: null,
      pointerDown: false,
    },
    port,
  );
  if (step.dispatch === null) {
    assert.fail('第一帧就不派发 —— 编辑态永远不会有装饰');
  }
  state = state.update({ effects: setLivePreviewDecorations.of(step.dispatch) }).state;
  assert.ok(decorationsOf(state).size > 0, '喂进去之后装饰集该非空');

  // 切到源码态：field 走了，装饰归零。
  const source = applyOrFail(state, reconfigureFor(state, session, 'source'), '切到源码态');
  assert.equal(decorationsOf(source).size, 0);

  // 切回编辑态：field 回来了，但**是新建的**（`create()` → `Decoration.none`），
  // 要等协调者下一帧重算 —— 所以这里也是 0，而不是恢复成刚才那一份。
  const back = applyOrFail(source, reconfigureFor(source, session, 'edit'), '切回编辑态');
  assert.equal(decorationsOf(back).size, 0, '重配后的 field 是新建的，不该"记住"旧装饰');
});

// ---------------------------------------------------------------------------
// 外部换文档
// ---------------------------------------------------------------------------

test('⚠️ 正文没变时 `replaceDocumentFor` 交回 `null`（否则改个字号就把光标弹回文首）', () => {
  const session = createEditorSession({ port: stubPort() });
  const state = initialStateFor(session, { text: SOURCE, mode: 'edit' });
  // 模拟"用户把光标放到第 5 个字符、然后父组件因为改字号重渲染了一次"。
  const moved = state.update({ selection: { anchor: 5 } }).state;

  assert.equal(replaceDocumentFor(moved, SOURCE), null, '内容一样就不该替换');
  assert.equal(
    moved.update(replaceDocumentFor(moved, SOURCE) ?? {}).state.selection.main.anchor,
    5,
    '光标必须留在原地',
  );
});

test('正文变了就整篇替换，且光标回到文首', () => {
  const session = createEditorSession({ port: stubPort() });
  const state = initialStateFor(session, { text: SOURCE, mode: 'edit' }).update({
    selection: { anchor: 5 },
  }).state;

  const spec = replaceDocumentFor(state, '# 换了一篇\n');
  if (spec === null) {
    assert.fail('内容变了却没交回事务 —— 打开新文件时编辑器会停在旧正文上');
  }
  const next = state.update(spec).state;
  assert.equal(next.doc.toString(), '# 换了一篇\n');
  assert.equal(next.selection.main.anchor, 0, '换文档之后光标该在文首（CM 会顺势把视口滚回顶部）');
});

test('⚠️ 父组件把"我们上一次上报的正文"绕一圈送回来时，不许替换', () => {
  // 挡的是"给 `onChange` 加去抖"那个看起来无害的改动：去抖期间父组件的
  // `text` 是**旧**的那一版，而用户已经又打了一个字 —— 无条件替换等于
  // 把用户刚打的字回滚掉，症状是"打字打一半突然退回"，没有任何报错。
  const session = createEditorSession({ port: stubPort() });
  const reported = '旧正文';
  const state = initialStateFor(session, { text: '旧正文加了一个字', mode: 'edit' });

  assert.equal(
    replaceDocumentFor(state, reported, reported),
    null,
    '这正是"绕一圈送回来"的形状，必须挡住',
  );
  // 反面：父组件真的换了文档（`reported` 对不上）时，照旧要替换。
  assert.notEqual(replaceDocumentFor(state, '别的文档', reported), null);
  // 再反面：没给 `reported`（不关心这一路）时，行为与从前一致。
  assert.notEqual(replaceDocumentFor(state, reported), null);
});

// ---------------------------------------------------------------------------
// 文档同步扩展
// ---------------------------------------------------------------------------

test('`documentSyncExtension` 交回的是一批扩展（真行为要有 view 才验得了）', () => {
  // ⚠️ 这条**只是构造性检查**：`updateListener` 的回调要 view 派事务才会被调用，
  // 而裸 Node 里造不出 `EditorView`。所以"只在 `docChanged` 时上报"这条约定
  // 目前**没有自动化判据** —— 记在 `docs/04` §2.3，别当成验过了。
  const extensions = documentSyncExtension(() => undefined);
  assert.ok(extensions.length > 0);
  const state = EditorState.create({ doc: 'x', extensions });
  assert.equal(state.doc.toString(), 'x');
});

test('on tab switch only history, document and selection move to a fresh view', async () => {
  const { historyField, undo, redo } = await import('@codemirror/commands');
  const { getSearchQuery } = await import('@codemirror/search');
  const session = createEditorSession({ port: stubPort() });
  const first = initialStateFor(session, { text: 'one', mode: 'source' });
  const edited = first.update({ changes: { from: 3, insert: ' two' }, selection: { anchor: 4, head: 7 } }).state;
  let state = initialStateFor(createEditorSession({ port: stubPort() }), {
    text: 'one two', mode: 'edit', memory: {
      doc: edited.doc, selection: edited.selection, history: edited.field(historyField),
      query: getSearchQuery(edited), top: 300, left: 0, searchOpen: false,
    },
  });
  assert.equal(state.selection.main.from, 4);
  assert.equal(undoDepth(state), 1);
  undo({ state, dispatch: tr => { state = tr.state; } });
  assert.equal(state.doc.toString(), 'one');
  redo({ state, dispatch: tr => { state = tr.state; } });
  assert.equal(state.doc.toString(), 'one two');
});

test('a reported edit echo does not need to flatten the document a second time', () => {
  let reads = 0;
  const state = { doc: { length: 5, toString: () => { reads++; return 'large'; } } };
  assert.equal(replaceDocumentFor(state as unknown as Parameters<typeof replaceDocumentFor>[0], 'large', 'large'), null);
  assert.equal(reads, 0);
});

test('incremental editor mirror matches simultaneous UTF-16 edits and reverse edits', async () => {
  const { matchesText, spliceText } = await import('./session.ts');
  const state = EditorState.create({doc: '🪶湖岸\n\n一二三\n' + 'x\n'.repeat(60000)});
  const original = state.doc.toString();
  const tx = state.update({changes: [{from:2,to:4,insert:'岛'}, {from:6,insert:'insert\n'}, {from:9,to:11}]});
  const next = spliceText(original, tx.changes);
  assert.equal(next, tx.newDoc.toString());
  assert.ok(matchesText(tx.newDoc, next));
  assert.ok(!matchesText(tx.newDoc, 'Z' + next.slice(1)));
  assert.equal(spliceText(next, tx.changes.invert(state.doc)), original);
});
