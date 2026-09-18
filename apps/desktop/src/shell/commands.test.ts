/**
 * 命令清单与排序的用例。
 *
 * ## 最值钱的是**穷尽性**那一条
 *
 * "清单 ∪ 排除 = 全部快捷键"听起来像一句废话，而它守的是一个很容易发生的
 * 静默缺口：新加一条快捷键（`SHORTCUTS` 里加一行、`App.tsx` 加一个分支），
 * 忘了往 `COMMANDS` 里加一行 —— 于是**快捷键能用、面板里搜不到它**。
 * 两边都不报错，而"面板里没有"看起来只是"还没做"。
 *
 * ## 第二条值钱的是**同分同长的稳定性**
 *
 * 清单里有两条长度**恰好相同**的三态命令（19 个码点），而查 `'切'` 时它们
 * 同分。谁在前？答案是"声明顺序" —— 而它成立靠的是 `Array.prototype.sort`
 * 的稳定性。那一条用真清单钉着，不是构造出来的巧合。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Platform, resolveAccelerator, SHORTCUTS, type ShortcutName } from '../app/accelerator.ts';
import {
  clampSelection,
  COMMANDS,
  commandHint,
  compareCommandHits,
  type CommandHit,
  filterCommands,
  moveSelection,
  NOT_IN_PALETTE,
  shortcutWhilePaletteOpen,
} from './commands.ts';
import { highlightSegments } from './fuzzy.ts';

const PLATFORMS: readonly Platform[] = ['macos', 'windows', 'linux'];

const ALL: readonly ShortcutName[] = Object.keys(SHORTCUTS) as ShortcutName[];

/** 清单里的 id，按声明顺序。 */
const LISTED: readonly ShortcutName[] = COMMANDS.map((command) => command.id);

// ---------------------------------------------------------------------------
// 表级不变量
// ---------------------------------------------------------------------------

test('⚠️ 穷尽性：清单 ∪ 排除 = 全部快捷键（漏一条 = 面板里搜不到它，且不报错）', () => {
  assert.equal(new Set(LISTED).size, LISTED.length, '清单里有重复的 id');

  // ① 并集等于全集 —— 双向。
  assert.deepEqual(
    [...LISTED, ...NOT_IN_PALETTE].slice().sort(),
    ALL.slice().sort(),
    '清单与排除表加起来不等于 SHORTCUTS —— 有一边漏了或多了一条',
  );

  // ② 排除表里每一条都必须是**真快捷键**（写成 `'openPalete'` 这种笔误时，
  //    上面那条会因为"并集少一个、多一个"而红，但报错信息指不到点子上）。
  for (const name of NOT_IN_PALETTE) {
    assert.ok(ALL.includes(name), `排除表里的 ${name} 不是 SHORTCUTS 里的键`);
  }

  // ③ 面板不该把自己列进去 —— 在面板里选中"打开命令面板"只能是把面板关掉。
  assert.equal(LISTED.includes('openPalette'), false, '命令面板不许把自己列进清单');
  assert.deepEqual(NOT_IN_PALETTE, ['openPalette']);
});

test('⚠️ 表级：键位提示从 SHORTCUTS 派生，且**三平台都对得上**', () => {
  for (const platform of PLATFORMS) {
    for (const command of COMMANDS) {
      assert.equal(
        commandHint(command.id, platform),
        resolveAccelerator(platform, SHORTCUTS[command.id]),
        `${command.id} 在 ${platform} 上的提示与 SHORTCUTS 不一致 —— 判定与显示分叉了`,
      );
    }
  }

  // ⚠️ 光有上面那条不够：它断言的是"两个函数给出同一个结果"，
  // 而两个函数**一起**改错时它照样绿。所以再写死几个字面值（工作约定 18）。
  assert.equal(commandHint('openPalette', 'windows'), 'Ctrl+K');
  assert.equal(commandHint('openPalette', 'macos'), '⌘K');
  assert.equal(commandHint('saveDocument', 'windows'), 'Ctrl+S');
  assert.equal(commandHint('saveDocument', 'macos'), '⌘S');
  assert.equal(commandHint('toggleSource', 'windows'), 'Ctrl+Shift+E');
});

test('⚠️ 表级：面板开着时，**恰好一条**快捷键还能走（其余全让路）', () => {
  // 让路的理由见 `commands.ts` 头注：用户在搜索框里按 `Mod+S` 会把文档存盘。
  const allowed = ALL.filter((name) => shortcutWhilePaletteOpen(name));
  assert.deepEqual(allowed, ['openPalette'], `实得 ${JSON.stringify(allowed)}`);

  // 反面：让路的那几条**必须**真的为假 —— 只断言"恰好一条"时，
  // 一个 `return true` 的实现也能让上面那条通过（它筛出全部 9 条）。
  for (const name of ALL) {
    if (name === 'openPalette') {
      continue;
    }
    assert.equal(shortcutWhilePaletteOpen(name), false, `${name} 该让路`);
  }
});

test('清单的标题：非空、不换行、两两不同、不太长', () => {
  const seen = new Set<string>();
  for (const command of COMMANDS) {
    assert.ok(command.title.trim().length > 0, `${command.id} 的标题是空的`);
    assert.equal(/[\n\r]/.test(command.title), false, `${command.id} 的标题里有换行`);
    assert.ok(
      Array.from(command.title).length <= 24,
      `${command.id} 的标题太长了（${String(Array.from(command.title).length)} 个码点），面板那一行放不下`,
    );
    assert.equal(seen.has(command.title), false, `标题重复：${command.title}`);
    seen.add(command.title);
  }
  assert.equal(seen.size, COMMANDS.length);
});

// ---------------------------------------------------------------------------
// filterCommands
// ---------------------------------------------------------------------------

test('空查询交回**全部**，且顺序就是声明顺序（不过打分器、也不排序）', () => {
  const hits = filterCommands('');
  assert.deepEqual(
    hits.map((hit) => hit.command.id),
    LISTED,
    '空查询的顺序必须是声明顺序 —— 按长度排会让清单看起来是随机的',
  );
  for (const hit of hits) {
    assert.deepEqual(hit.match, { score: 0, positions: [] });
  }
});

test('只打了空格也算"什么都没输入"（否则手滑按一下空格清单就空了）', () => {
  assert.deepEqual(
    filterCommands('   ').map((hit) => hit.command.id),
    LISTED,
  );
  assert.deepEqual(
    filterCommands('\t').map((hit) => hit.command.id),
    LISTED,
  );
});

test('一条都没匹配上时交回**空数组**，不是"全都交回来"', () => {
  assert.deepEqual(filterCommands('zzz'), []);
  assert.deepEqual(filterCommands('档档档'), []);
});

test('按分数排：命中位置更靠前的排前面（长度判据只是次要的）', () => {
  const hits = filterCommands('字');
  assert.deepEqual(
    hits.map((hit) => hit.command.id),
    ['resetZoom', 'zoomIn', 'zoomOut'],
    '「字号复位为 100%」的「字」在串首（有词首加分），该排在两条「…正文字号」前面',
  );
  assert.ok(
    (hits[0]?.match.score ?? 0) > (hits[1]?.match.score ?? 0),
    '这条顺序该由**分数**决定，而不是长度 —— 长度那条判据在下面单独钉',
  );
  // 后两条的「字」都在第 3 位、标题长度也相同 ⇒ 又是一次同分同长，
  // 靠的仍是 `sort` 的稳定性（不是本用例的载荷，但顺手把它记下来）。
  assert.equal(hits[1]?.match.score, hits[2]?.match.score);
  assert.equal(hits[1]?.command.title.length, hits[2]?.command.title.length);
});

test('⚠️ 同分同长时保持声明顺序（`sort` 的稳定性是规范保证，不是实现细节）', () => {
  const hits = filterCommands('切');
  assert.deepEqual(
    hits.map((hit) => hit.command.id),
    ['toggleOutline', 'toggleEdit', 'toggleSource'],
    '三条「切」同分；两条三态命令长度**恰好相同**，谁在前只能靠声明顺序',
  );

  const [outline, edit, source] = hits;
  assert.equal(outline?.match.score, edit?.match.score);
  assert.equal(edit?.match.score, source?.match.score, '前置：三条同分，否则这条用例测的不是稳定性');
  assert.equal(
    edit?.command.title.length,
    source?.command.title.length,
    '前置：两条三态命令长度必须相同 —— 不然长度判据会替稳定性做决定',
  );
});

test('⚠️ 交回的命中位必须能被 fuzzy 自己的校验器吃下去（两条路对同一个事实）', () => {
  // `highlightSegments` 对越界 / 乱序的命中位**当场抛**。拿它当校验器，
  // 就把"filterCommands 交回的位置一定能在它自己的标题上高亮"这件事钉住了。
  for (const query of ['', '切', '档', '字', 'open', 'Ctrl', '100']) {
    for (const hit of filterCommands(query)) {
      assert.doesNotThrow(
        () => highlightSegments(hit.command.title, hit.match.positions),
        `${query} / ${hit.command.id}：命中位在标题上不合法`,
      );
    }
  }
});

test('每次调用交回**新**数组（调用方排序 / 切片不该动到清单）', () => {
  const first = filterCommands('');
  const second = filterCommands('');
  assert.notEqual(first, second, '两次调用交回同一个数组的话，调用方一改就污染了清单');
  assert.equal(COMMANDS.length, LISTED.length, '清单本身没被改动');
});

// ---------------------------------------------------------------------------
// compareCommandHits
// ---------------------------------------------------------------------------

/** 造一条命中，只填排序用得上的字段。 */
function hit(id: ShortcutName, title: string, score: number): CommandHit {
  return { command: { id, title }, match: { score, positions: [0] } };
}

test('比较器：先比分数（降序），再比标题长度（升序），全同则相等', () => {
  assert.ok(compareCommandHits(hit('zoomIn', 'aaa', 5), hit('zoomOut', 'aaa', 3)) < 0);
  assert.ok(compareCommandHits(hit('zoomIn', 'aaa', 3), hit('zoomOut', 'aaa', 5)) > 0);

  // 同分：短的在前。
  assert.ok(compareCommandHits(hit('zoomIn', 'aa', 4), hit('zoomOut', 'aaaa', 4)) < 0);

  // 全同 ⇒ 0（交给 `sort` 的稳定性决定先后）。
  assert.equal(compareCommandHits(hit('zoomIn', 'aa', 4), hit('zoomOut', 'aa', 4)), 0);
});

// ---------------------------------------------------------------------------
// 选中项的夹取与移动
// ---------------------------------------------------------------------------

test('夹取：负的归 0、越界的归最后一格、正常值原样', () => {
  assert.equal(clampSelection(0, 3), 0);
  assert.equal(clampSelection(2, 3), 2);
  assert.equal(clampSelection(5, 3), 2, '清单变短之后越界的选中项必须夹回来');
  assert.equal(clampSelection(-1, 3), 0);
});

test('⚠️ 没有可选项时交回 0 —— 不许交回 -1（`hits[-1]` 是 undefined，回车会静默无效）', () => {
  assert.equal(clampSelection(0, 0), 0);
  assert.equal(clampSelection(3, 0), 0);
  assert.equal(clampSelection(-5, 0), 0);
  assert.equal(moveSelection(0, 1, 0), 0, '空清单上按方向键不该算出 NaN');
  assert.equal(moveSelection(0, -1, 0), 0);
});

test('移动是**环绕**的（到底了再按一下回到另一头）', () => {
  assert.equal(moveSelection(0, 1, 3), 1);
  assert.equal(moveSelection(2, 1, 3), 0, '最后一格往下回到第一格');
  assert.equal(moveSelection(0, -1, 3), 2, '第一格往上回到最后一格');
  assert.equal(moveSelection(1, -1, 3), 0);
});

test('移动前先把越界的输入夹回来（选中项可能是上一份更长的清单留下的）', () => {
  // 8 是上一份 9 条清单里的位置，而现在只剩 2 条 ⇒ 先夹到 1。
  assert.equal(moveSelection(8, 1, 2), 0, '夹到 1，再环绕到 0');
  assert.equal(moveSelection(8, -1, 2), 0, '夹到 1，再退一格到 0');
  assert.equal(moveSelection(-3, 1, 4), 1, '夹到 0 之后前进一格');
});

test('只有一格时怎么按都在原地', () => {
  assert.equal(moveSelection(0, 1, 1), 0);
  assert.equal(moveSelection(0, -1, 1), 0);
  assert.equal(moveSelection(0, 7, 1), 0);
});
