/**
 * 标签列表的用例。
 *
 * ## 每一条守的都是"不报错、只是行为不对"
 *
 * | 口径 | 破了之后长什么样 |
 * |---|---|
 * | 重复打开同一个文件**不新开** | 标签栏里出现两个同名项，点哪个都对不上 |
 * | 到上限**拒绝**、不挤掉最旧的 | 一个没在看的标签连同它的未保存改动一起消失 |
 * | 关**非活动**标签时活动标签不动 | 用户关掉一个后台标签，正在读的文档被换掉 |
 * | 关活动标签取**右边**那个 | 关掉之后标签栏亮着 A，正文显示着 C |
 * | `Mod+N` 的 N 是**人按的数**（1 起） | 按 `Mod+3` 跳到第 4 个标签 |
 * | `Mod+1`…`Mod+9` 的名字清单与 `SHORTCUTS` 字面一致 | 某一个数字键按下去没反应（另外八个照常） |
 * | 活动标签的脏**现算**、非活动看字段 | 在当前标签打字，未保存点**不出现** |
 *
 * ## 常量另写死一次
 *
 * `MAX_TABS` 与 `tabIndexForNumber` 的上界都引用了 `MAX_TABS`，但断言里的
 * 数字是**另写**的（工作约定 18）：断言与常量一起动的话，把上限改成 3
 * 这套用例照样全绿 —— 而用户那边变成"开四个标签就满了"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  canOpenTab,
  displayTabName,
  closeTab,
  hasTab,
  MAX_TABS,
  openTab,
  replaceTab,
  tabDirtyOf,
  tabFromPath,
  tabIndexForNumber,
  tabNumberOf,
  tabOf,
  tabStripVisible,
  TAB_SHORTCUT_NAMES,
  withTabDirty,
  type TabRef,
} from './tabs.ts';
import { SHORTCUTS } from '../app/accelerator.ts';

/** 造一个标签项。`dirty` 默认干净 —— 与 `tabOf` 一致。 */
function tab(path: string, dirty = false): TabRef {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return { path, fileName: path.slice(cut + 1), dirty };
}

const A = tab('/notes/a.md');
const B = tab('/notes/b.md');
const C = tab('/notes/c.md');

// ---------------------------------------------------------------------------
// 造项与查找
// ---------------------------------------------------------------------------

test('tabOf 造的项**永远是干净的** —— 刚读上来的文档还没被改过', () => {
  // 带上旧项的 dirty 会造出"打开一个没动过的新文件，标签上却有一个未保存点"。
  assert.deepEqual(tabOf({ path: '/notes/a.md', fileName: 'a.md' }), {
    path: '/notes/a.md',
    fileName: 'a.md',
    dirty: false,
  });
});

test('文件名从路径取，**不是**整条路径', () => {
  // 标签栏上写一长条绝对路径会把标签撑成一行一个字。
  assert.equal(tabOf({ path: '/deep/nested/notes.md', fileName: 'notes.md' }).fileName, 'notes.md');
});

test('hasTab 按**路径**认，不按文件名', () => {
  // 两个目录下可以有同名文件。按文件名认的话，打开 `/other/a.md` 会被当成
  // "已经开着 `/notes/a.md`" —— 于是那个文件**根本打不开**。
  const tabs = [tab('/notes/a.md')];

  assert.equal(hasTab(tabs, '/notes/a.md'), true);
  assert.equal(hasTab(tabs, '/other/a.md'), false);
  assert.equal(hasTab(tabs, '/other/b.md'), false);
});

// ---------------------------------------------------------------------------
// 打开
// ---------------------------------------------------------------------------

test('新标签追加在**末尾**', () => {
  assert.deepEqual(openTab([A], B).map((entry) => entry.path), ['/notes/a.md', '/notes/b.md']);
  assert.deepEqual(openTab([A, B], C).map((entry) => entry.path), [
    '/notes/a.md',
    '/notes/b.md',
    '/notes/c.md',
  ]);
});

test('已经在列表里的文件**不新开** —— 原样交回（调用方改成"激活那一个"）', () => {
  const tabs = [A, B];

  assert.equal(openTab(tabs, A), tabs, '同一个引用：不是"等值的新列表"');
});

test('到上限了就不再加 —— 而且**不挤掉**任何一项', () => {
  const full = Array.from({ length: 12 }, (_, index) => tab(`/notes/${String(index)}.md`));

  assert.equal(openTab(full, tab('/notes/new.md')), full);
  assert.equal(openTab(full, tab('/notes/new.md')).length, 12, '上限就是 12，另写死一次');
});

test('⚠️ 到上限时，**已经打开**的文件照样能"开"（那是激活，不是新开）', () => {
  // 这一条是 `canOpenTab` 存在的全部理由。把"已在列表里"和"还有空位"
  // 混成一个条件写的话，标签满时点一个已经打开的文件也会被拒绝 ——
  // 而用户会以为"这个文件打不开了"。
  const full = Array.from({ length: 12 }, (_, index) => tab(`/notes/${String(index)}.md`));

  assert.equal(canOpenTab(full, '/notes/3.md'), true);
  assert.equal(canOpenTab(full, '/notes/new.md'), false);
});

test('MAX_TABS 就是 12（另写死一次）', () => {
  assert.equal(MAX_TABS, 12);
});

// ---------------------------------------------------------------------------
// 在当前标签里打开（`Mod+O`）
// ---------------------------------------------------------------------------

test('replaceTab 换掉那一项，**位置不变**', () => {
  // 换到末尾的话，用户"在当前标签打开"之后标签会自己跑到最右边。
  const tabs = [A, B, C];
  const replaced = replaceTab(tabs, '/notes/b.md', tab('/notes/z.md'));

  assert.deepEqual(replaced.map((entry) => entry.path), [
    '/notes/a.md',
    '/notes/z.md',
    '/notes/c.md',
  ]);
});

test('⚠️ 换上去的那一项一律是**干净的**', () => {
  // 旧项是脏的（用户改过），新文件是从磁盘刚读上来的。
  // 把旧项的 dirty 带过去 = "打开一个没动过的新文件，标签上却有一个未保存点"。
  const tabs = [tab('/notes/a.md', true)];
  const replaced = replaceTab(tabs, '/notes/a.md', tabOf({ path: '/notes/b.md', fileName: 'b.md' }));

  assert.equal(replaced[0]?.dirty, false);
});

test('replaceTab 认不出那个路径时**原样交回**', () => {
  const tabs = [A, B];

  assert.equal(replaceTab(tabs, '/notes/nope.md', C), tabs);
});

// ---------------------------------------------------------------------------
// 关闭
// ---------------------------------------------------------------------------

test('关掉**非活动**标签时，活动标签一动不动', () => {
  // ⚠️ 这是这一组里最值钱的一条。无条件"取右边那个"会让用户关掉一个
  // 后台标签时，**正在读的文档被换掉** —— 而他只是想把那个标签收起来。
  const result = closeTab([A, B, C], '/notes/a.md', '/notes/c.md');

  assert.deepEqual(result.tabs.map((entry) => entry.path), ['/notes/b.md', '/notes/c.md']);
  assert.equal(result.activePath, '/notes/c.md');
});

test('关掉活动标签 → 取**右边**那个', () => {
  const result = closeTab([A, B, C], '/notes/b.md', '/notes/b.md');

  assert.equal(result.activePath, '/notes/c.md');
});

test('关掉最后一个位置的活动标签 → 取**左边**那个（右边没有了）', () => {
  const result = closeTab([A, B, C], '/notes/c.md', '/notes/c.md');

  assert.equal(result.activePath, '/notes/b.md');
});

test('关到只剩空列表 → `activePath` 是 `null`', () => {
  // `null` 不是"没有这一项"，是"一个标签都不剩" —— 正文面板据此退回空状态。
  const result = closeTab([A], '/notes/a.md', '/notes/a.md');

  assert.deepEqual(result.tabs, []);
  assert.equal(result.activePath, null);
});

test('关一个不在列表里的路径 → 原样交回（连按两下不该有第二次效果）', () => {
  const tabs = [A, B];

  assert.deepEqual(closeTab(tabs, '/notes/nope.md', '/notes/a.md'), {
    tabs,
    activePath: '/notes/a.md',
  });
});

test('没有活动标签时关一个标签 → 活动标签照旧是 `null`', () => {
  // `activePath === null` 时 `path !== activePath` 恒成立，于是走"活动标签不动"
  // 那一支 —— 这是对的，但也得钉住：写反了会从剩下的项里随便挑一个激活。
  const result = closeTab([A, B], '/notes/a.md', null);

  assert.equal(result.activePath, null);
});

// ---------------------------------------------------------------------------
// 编号跳转（`Mod+1`…`Mod+9`）
// ---------------------------------------------------------------------------

test('`Mod+N` 的 N 是**人按的那个数**（1 起）', () => {
  const tabs = [A, B, C];

  assert.equal(tabIndexForNumber(tabs, 1), 0);
  assert.equal(tabIndexForNumber(tabs, 3), 2);
});

test('超界交回 `null`，**不夹到最后一个**', () => {
  // 按 `Mod+5` 而只有 3 个标签时，跳到一个他没要求的标签比什么都不做更困惑。
  const tabs = [A, B, C];

  assert.equal(tabIndexForNumber(tabs, 4), null);
  assert.equal(tabIndexForNumber(tabs, 9), null);
});

test('0 / 负数 / 小数 / 空列表一律交回 `null`', () => {
  const tabs = [A, B, C];

  assert.equal(tabIndexForNumber(tabs, 0), null);
  assert.equal(tabIndexForNumber(tabs, -1), null);
  assert.equal(tabIndexForNumber(tabs, 1.5), null);
  assert.equal(tabIndexForNumber([], 1), null);
});

// ---------------------------------------------------------------------------
// 脏标记
// ---------------------------------------------------------------------------

test('⚠️ 活动标签的脏是**现算**的，不看它自己那个字段', () => {
  // 用户在当前标签打字：字段里还是"干净"（那是切进来的时候记的），
  // 而 `activeDirty` 是 true。看字段的话，未保存点**不出现** ——
  // 用户以为存过了，关窗口时丢掉一整段。
  const stale = tab('/notes/a.md', false);

  assert.equal(tabDirtyOf(stale, '/notes/a.md', true), true);
  assert.equal(tabDirtyOf(stale, '/notes/a.md', false), false);
});

test('非活动标签的脏看**它自己那个字段**（正文不在 store 里，现算不出来）', () => {
  const marked = tab('/notes/b.md', true);

  assert.equal(tabDirtyOf(marked, '/notes/a.md', false), true);
});

test('没有活动标签时一律走字段那一支', () => {
  // `activePath === null` 时 `activeDirty` 没有意义（没有文档）。
  const marked = tab('/notes/b.md', true);

  assert.equal(tabDirtyOf(marked, null, true), true);
  assert.equal(tabDirtyOf(tab('/notes/c.md'), null, true), false);
});

// ---------------------------------------------------------------------------
// 从路径造项（启动恢复用）
// ---------------------------------------------------------------------------

test('tabFromPath 自己算文件名 —— 启动时不该为了它去读盘', () => {
  assert.deepEqual(tabFromPath('/deep/nested/notes.md'), {
    path: '/deep/nested/notes.md',
    fileName: 'notes.md',
    dirty: false,
  });
});

test('⚠️ Windows 的反斜杠也认', () => {
  // 两种分隔符都可能出现：Windows 上原生是 `\`，而路径经别处过一手之后
  // 可能已经是 `/`。只认一种的话，Windows 上标签栏会显示**整条路径**。
  assert.equal(tabFromPath('C:\\notes\\a.md').fileName, 'a.md');
  assert.equal(tabFromPath('C:/notes/a.md').fileName, 'a.md');
});

test('没有分隔符时整条路径就是文件名', () => {
  assert.equal(tabFromPath('a.md').fileName, 'a.md');
});

// ---------------------------------------------------------------------------
// 改脏标记
// ---------------------------------------------------------------------------

test('withTabDirty 只改那一项', () => {
  const tabs = [A, B, C];
  const marked = withTabDirty(tabs, '/notes/b.md', true);

  assert.deepEqual(
    marked.map((entry) => entry.dirty),
    [false, true, false],
  );
  assert.deepEqual(
    marked.map((entry) => entry.path),
    ['/notes/a.md', '/notes/b.md', '/notes/c.md'],
  );
});

test('⚠️ 值没变时交回**原引用**（免得白重渲染一次）', () => {
  const tabs = [A];

  assert.equal(withTabDirty(tabs, '/notes/a.md', false), tabs, '本来就是干净的');
  assert.equal(withTabDirty(tabs, '/notes/nope.md', true), tabs, '列表里没有这一项');
});

test('⚠️ `tabStripVisible`：**两个及以上**才显示（一个标签时是纯噪音）', () => {
  // 一个标签的标签栏里写着的文件名，状态栏已经在写了 —— 净收益是零，
  // 代价是正文永久少一条横条的高度。
  //
  // ⚠️ 边界写死一遍（工作约定 18）：只验"两个显示、零个不显示"的话，
  // 把判据写成 `>= 1` 照样绿 —— 而那时**最常见的那个情形**（只开了一个文件）
  // 会多出一条没用的横条，恰恰是最容易看不见的那一处回归。
  assert.equal(tabStripVisible([]), false, '零个标签');
  assert.equal(tabStripVisible([A]), false, '一个标签 —— 这是最常见的那个情形');
  assert.equal(tabStripVisible([A, B]), true, '两个标签');
  assert.equal(tabStripVisible([A, B, C]), true, '三个标签');
});

// ---------------------------------------------------------------------------
// `Mod+1`…`Mod+9` 那九条绑定
// ---------------------------------------------------------------------------

test('⚠️ 清单与 `SHORTCUTS` 里那九行**字面一致**（少一条就是某个数字键没反应）', () => {
  // ⚠️ 这一条是**跨文件**的：清单在 `shell/tabs.ts`，那九行在 `app/accelerator.ts`。
  // 两处都在的话就一定会有人只改一处 —— 而"某个数字键按下去没反应"这件事
  // 在界面上完全看不出来（另外八个照常工作）。
  //
  // 判据用"从 `SHORTCUTS` 里现筛"而不是"数一下有几个"：数目对了但名字写错
  // （`activateTab10` 那种）数不出来。
  const inTable = Object.keys(SHORTCUTS).filter((name) => name.startsWith('activateTab'));

  assert.deepEqual([...inTable], [...TAB_SHORTCUT_NAMES]);
});

test('⚠️ 清单里每一条都在 `SHORTCUTS` 里，且键位就是它名字里那个数字', () => {
  // 前半句由上面那条覆盖，这里钉的是**后半句**：名字里的数必须真的绑在同一个数字键上。
  // 写错（比如 `activateTab3` 绑了 `'4'`）的症状是"按 `Mod+3` 跳到第四个标签"。
  for (const name of TAB_SHORTCUT_NAMES) {
    const digit = name.slice('activateTab'.length);
    assert.equal(SHORTCUTS[name].key, digit, `${name} 绑的键不是 '${digit}'`);
  }
});

test('⚠️ `tabNumberOf` 把名字换回**人按的那个数**（1 起）', () => {
  // 九个数都写死一遍（工作约定 18）：只验一个的话，"整体差一位"照样绿。
  assert.deepEqual(
    TAB_SHORTCUT_NAMES.map((name) => tabNumberOf(name)),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
});

test('⚠️ `tabNumberOf` 的结果与 `tabIndexForNumber` 对得上（同一个 N 口径）', () => {
  // 这两条是同一个数的两种用法：`tabNumberOf` 把键位名字换成 N，`tabIndexForNumber`
  // 把 N 换成下标。两者对不上的症状是"按 `Mod+3` 跳到第四个标签" —— 而它看起来
  // 像"标签顺序乱了"，很容易去查别处。
  const tabs = [A, B, C];

  for (const name of TAB_SHORTCUT_NAMES) {
    const n = tabNumberOf(name);
    const index = tabIndexForNumber(tabs, n);
    if (n > tabs.length) {
      assert.equal(index, null, `第 ${n} 个标签不存在时该交回 null`);
      continue;
    }
    assert.equal(index, n - 1, `第 ${n} 个标签的下标该是 ${n - 1}`);
    assert.equal(tabs[index as number]?.path, tabs[n - 1]?.path);
  }
});

test('同名标签展示最短且唯一的父路径后缀，兼容 Windows 分隔符', () => {
  const tabs = [
    tab('/workspace/active/notes/same.md'),
    tab('/archive/old/notes/same.md'),
    tab('C:\\work\\drafts\\same.md'),
    tab('D:\\work\\drafts\\same.md'),
  ];
  assert.equal(displayTabName(tabs[0]!, tabs), 'same.md · active/notes');
  assert.equal(displayTabName(tabs[1]!, tabs), 'same.md · old/notes');
  const windows = tabs.slice(2);
  assert.equal(displayTabName(windows[0]!, windows), 'same.md · C:/work/drafts');
  assert.equal(displayTabName(windows[1]!, windows), 'same.md · D:/work/drafts');
});
