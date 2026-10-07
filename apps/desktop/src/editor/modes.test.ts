/**
 * 三态决策的测试 —— 守的是"**哪一档挂编辑器、按一下去哪一档**"。
 *
 * 本文件里没有 React、没有 CodeMirror、没有 DOM。这是刻意的：这三条判断在
 * 搬进 `modes.ts` 之前住在 `App.tsx` 的 `switch` 里，那时它们唯一的验证方式是
 * "真按一下看对不对" —— 而下面这四条里，只有第一条是**看得见**的。
 *
 * | 用例组 | 漏了它会长什么样 |
 * |---|---|
 * | 分划（`isEditorMode`） | `ViewMode` 多一档而这里没跟上 ⇒ 新那一档**挂不到任何面板**（白屏），或者被当成阅读态 |
 * | `livePreviewEnabled` | 源码态也挂上实时预览 ⇒ 源码态**一个字都不藏**这条失效，看到的还是渲染后的样子，**不报错** |
 * | 循环（`next` / `previous`） | 两档互切 ⇒ 源码态**没有键能出去**；或者某一档上按了没反应 |
 * | 直达（从默认档出发） | `Mod+Shift+E` 到不了源码态 ⇒ 那条键名不副实，而"名字对不上行为"没人会去查 |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SHORTCUTS } from '../app/accelerator.ts';
import { DEFAULT_PREFERENCES, VIEW_MODE_CHOICES, type ViewMode } from '../app/preferences.ts';
import {
  isEditorMode,
  livePreviewEnabled,
  mountedEditorMode,
  nextViewMode,
  previousViewMode,
  shortcutForMode,
  type EditorMode,
} from './modes.ts';

/** 三档里挂编辑器的那两档，按界面顺序。测试要按它遍历。 */
const EDITOR_MODES: readonly EditorMode[] = VIEW_MODE_CHOICES.filter(isEditorMode);

test('isEditorMode：阅读态不是，编辑态与源码态是', () => {
  assert.equal(isEditorMode('read'), false);
  assert.equal(isEditorMode('edit'), true);
  assert.equal(isEditorMode('source'), true);
});

test('常驻编辑器的内部档位：阅读态隐藏时使用源码态', () => {
  assert.equal(mountedEditorMode('read'), 'source');
  assert.equal(mountedEditorMode('edit'), 'edit');
  assert.equal(mountedEditorMode('source'), 'source');
});

test('⚠️ 分划：三档被 isEditorMode 切成 `[read]` 与 `[edit, source]` 两块，一块不漏', () => {
  // 这条是"`ViewMode` 多了一档而 `isEditorMode` 没跟上"的**唯一**听声处。
  // 少判一档的症状是那一档挂不到任何面板（白屏），而类型层完全看不出来
  // —— `isEditorMode` 返回 `boolean` 的话，`filter` 出来的数组少一项也不报错。
  assert.deepEqual(EDITOR_MODES, ['edit', 'source']);
  assert.deepEqual(
    VIEW_MODE_CHOICES.filter((mode) => !isEditorMode(mode)),
    ['read'],
    '多出来/少掉的档在这一边 —— 去 modes.ts 的 isEditorMode 里认领它',
  );
  assert.equal(
    EDITOR_MODES.length + 1,
    VIEW_MODE_CHOICES.length,
    '两块加起来必须正好是三档，不重不漏',
  );
});

test('⚠️ 两种编辑态里**恰好一种**开实时预览，且必须是编辑态', () => {
  const enabled = EDITOR_MODES.filter(livePreviewEnabled);
  assert.deepEqual(enabled, ['edit']);
  assert.equal(livePreviewEnabled('edit'), true);
  assert.equal(livePreviewEnabled('source'), false);
});

test('循环顺序与界面顺序一致：`next` 就是往后挪一格', () => {
  assert.deepEqual(
    VIEW_MODE_CHOICES.map(nextViewMode),
    ['edit', 'source', 'read'],
    '顺序变了的话，工具栏上的顺序与 Mod+E 的方向就对不上了',
  );
});

test('`previous` 是 `next` 的逆（三档时按回原位）', () => {
  for (const mode of VIEW_MODE_CHOICES) {
    assert.equal(previousViewMode(nextViewMode(mode)), mode, `${mode} 上前再退后要回原位`);
    assert.equal(nextViewMode(previousViewMode(mode)), mode, `${mode} 退后再上前要回原位`);
  }
});

test('⚠️ 从默认档出发，两条键各有一条**直达编辑器**的路', () => {
  // `SHORTCUTS` 里那两条名字（`toggleEdit` / `toggleSource`）说的就是这件事：
  // 从阅读态按 `Mod+E` 到编辑、按 `Mod+Shift+E` 到源码。名字对不上行为的话
  // 没有人会去查 —— 键位提示照常显示，只是跳到的档不是它说的那个。
  assert.equal(DEFAULT_PREFERENCES.mode, 'read');
  assert.equal(nextViewMode(DEFAULT_PREFERENCES.mode), 'edit');
  assert.equal(previousViewMode(DEFAULT_PREFERENCES.mode), 'source');
});

test('⚠️ 三档里没有死路：每一档上按两下都**真的换档**', () => {
  for (const mode of VIEW_MODE_CHOICES) {
    assert.notEqual(nextViewMode(mode), mode, `${mode} 上前一档却原地不动`);
    assert.notEqual(previousViewMode(mode), mode, `${mode} 退后一档却原地不动`);
  }
});

test('⚠️ 垃圾值退回默认档（会话文件是用户可以手改的）', () => {
  // 与 `normalizeViewMode` 认不出来时交回 `null` 同一个立场：宁可回到阅读态，
  // 也别让工具栏与面板显示两个不同的档。
  const garbage = 'wysiwyg' as ViewMode;
  assert.equal(nextViewMode(garbage), DEFAULT_PREFERENCES.mode);
  assert.equal(previousViewMode(garbage), DEFAULT_PREFERENCES.mode);
});

test('三档的取值与偏好层是同一套（没有第二份定义）', () => {
  // `modes.ts` 里没有自己的取值表 —— 这一条守的是"别哪天有人图省事
  // 在这里再写一份 `['read','edit','source']`"。
  assert.deepEqual([...VIEW_MODE_CHOICES].sort(), ['edit', 'read', 'source']);
  assert.equal(new Set(VIEW_MODE_CHOICES).size, VIEW_MODE_CHOICES.length, '不许有重复档');
});

// ---------------------------------------------------------------------------
// 工具栏上的键位提示
// ---------------------------------------------------------------------------
//
// 这一组守的是**显示**那一侧：`ModeSwitch` 给每一档标的键位，按下去到的必须是
// 那一档。判定（`matchesAccelerator`）与显示（`resolveAccelerator`）都从
// `SHORTCUTS` 派生，而"哪一档配哪条键"这层映射住在这里 —— 它是三者之间唯一
// 可能对不上的地方，也正是这一组用例的位置。

test('⚠️ 工具栏给每一档标的键位，按下去到的就是那一档', () => {
  // 写错的症状：提示里写着"源码（⇧⌘E）"，按下去到的是编辑态。
  // 两处各看一半都很正常 —— 键位提示照常显示，只是跳错了档。
  for (const mode of VIEW_MODE_CHOICES) {
    const name = shortcutForMode(mode);

    if (name === null) {
      // 只有默认档没有"到它的键"。多一档没有键 = 那一档在工具栏上没有任何
      // 提示，用户只能靠点 —— 而那是可见的，不是静默的。
      assert.equal(mode, DEFAULT_PREFERENCES.mode, `${mode} 没有对应的快捷键`);
      continue;
    }

    const from = DEFAULT_PREFERENCES.mode;
    const landed = name === 'toggleEdit' ? nextViewMode(from) : previousViewMode(from);
    assert.equal(landed, mode, `工具栏把 ${mode} 标成 ${name}，但按下去到的是 ${landed}`);
  }
});

test('⚠️ 键位提示的键名必须是 `SHORTCUTS` 里真有的那两条', () => {
  // 写死一个字符串（比如 `'togglePreview'`）的话，`SHORTCUTS[name]` 是
  // `undefined`，`resolveAccelerator` 读 `.key` 会炸 —— 但那是在渲染期炸，
  // 而不是在这里。这条把"键名来自那张表"钉在纯数据层。
  for (const mode of VIEW_MODE_CHOICES) {
    const name = shortcutForMode(mode);
    if (name === null) continue;

    assert.ok(name in SHORTCUTS, `${name} 不在 SHORTCUTS 里`);
    // 两条都是 `e`，只差 shift —— 工具栏上标的 `⌘E` / `⇧⌘E` 就是这么来的。
    assert.equal(SHORTCUTS[name].key, 'e');
  }
});

test('阅读态不标键位 —— 它是默认档，没有"到它的键"', () => {
  // 在"阅读"旁边标一个 `⌘E` 会让用户以为"按 ⌘E 总是回到阅读"，
  // 而实际上从编辑态按 `⌘E` 到的是源码态。
  assert.equal(shortcutForMode(DEFAULT_PREFERENCES.mode), null);
  assert.equal(shortcutForMode('edit'), 'toggleEdit');
  assert.equal(shortcutForMode('source'), 'toggleSource');
});
