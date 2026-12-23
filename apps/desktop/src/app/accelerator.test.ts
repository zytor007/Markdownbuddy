/**
 * `Mod` 抽象层的用例。
 *
 * ## 为什么三平台要各写一遍
 *
 * 这一层存在的**唯一理由**就是"三平台的键位不同"。所以断言不能只写"命中不命中"，
 * 必须**三份并排**：macOS 用 `metaKey`、Windows / Linux 用 `ctrlKey`，
 * 且各自的**反面**也要断言（macOS 上按 Ctrl 不该命中）。
 *
 * 只写正面的话，一个把 `modHeld` 实现成 `event.ctrlKey || event.metaKey` 的版本
 * 能全绿 —— 而它正是这条红线要禁的那个写法，症状是"macOS 上 Ctrl+E 也会切编辑态"。
 *
 * ## 三条最容易写错、也最值得钉住的
 *
 * 1. ⚠️ **`'darwin'` 必须先判成 mac** —— `/win/i` 会匹配它（见 `accelerator.ts` 头注）。
 * 2. ⚠️ **`event.key` 是字符不是物理键** —— 按 Shift 时 `=` 变成 `'+'`，
 *    不认它等于把"`Ctrl` `Shift` `=` 放大字号"这个手势弄丢。
 * 3. ⚠️ **表级不变量**：`Mod+X` 与 `Mod+Shift+X` 同时存在时两条都必须写清 `shift`。
 *    这条不是"某条绑定"的对错，是**整张表**的对错 —— 所以下面用遍历来断言，
 *    将来有人加一条 `{ key: 'e' }`（省略 shift）时它会红。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { removeGlobal, stubGlobal } from '../reading/test-globals.ts';
import {
  type Accelerator,
  type AcceleratorEvent,
  currentPlatform,
  DEFAULT_PLATFORM,
  detectPlatform,
  matchShortcut,
  matchesAccelerator,
  type Platform,
  resolveAccelerator,
  SHORTCUTS,
  type ShortcutName,
} from './accelerator.ts';

const PLATFORMS: readonly Platform[] = ['macos', 'windows', 'linux'];

/**
 * 按一条加速键造出"用户真的按下去"的那个事件。
 *
 * ⚠️ 这里刻意**从 spec 生成事件**（而不是手写每个字段）—— 于是"表里某条绑定
 * 永远不可能触发"这类错会自己暴露出来：生成的事件命中不了它自己。
 * 字母按 Shift 时 `event.key` 是**大写**，这个助手如实照做（真机就是这样）。
 */
function eventFor(platform: Platform, accelerator: Accelerator): AcceleratorEvent {
  const shifted = accelerator.shift === true;
  return {
    key: shifted ? accelerator.key.toUpperCase() : accelerator.key,
    metaKey: platform === 'macos',
    ctrlKey: platform !== 'macos',
    altKey: accelerator.alt === true,
    shiftKey: shifted,
  };
}

// ---------------------------------------------------------------------------
// detectPlatform
// ---------------------------------------------------------------------------

test('macOS 的三种写法都认', () => {
  assert.equal(detectPlatform('MacIntel'), 'macos');
  assert.equal(
    detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'),
    'macos',
  );
  assert.equal(detectPlatform({ userAgentData: { platform: 'macOS' } }), 'macos');
});

test('Windows 的三种写法都认', () => {
  assert.equal(detectPlatform('Win32'), 'windows');
  assert.equal(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(detectPlatform({ userAgentData: { platform: 'Windows' } }), 'windows');
});

test('Linux 的几种写法都认', () => {
  assert.equal(detectPlatform('Linux x86_64'), 'linux');
  assert.equal(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(detectPlatform({ userAgentData: { platform: 'Linux' } }), 'linux');
});

test('⚠️ `darwin` 必须判成 macOS —— `/win/i` 会把它吃成 Windows', () => {
  // 这不是假设出来的输入：`process.platform` 与 Rust 侧 `cfg!` 用的都是 `darwin`。
  // 顺序写反的症状是"macOS 上拿到 Ctrl 键位"，用户看到的是"快捷键全坏了"。
  assert.equal(detectPlatform('darwin'), 'macos');
  assert.notEqual(detectPlatform('darwin'), 'windows', 'mac 必须先判，否则 darwin 里那个 win 会赢');
});

test('认不出来时按 Windows 算（与 Linux 同键位，猜错只可能在 macOS 上）', () => {
  assert.equal(detectPlatform(''), DEFAULT_PLATFORM);
  assert.equal(detectPlatform({}), DEFAULT_PLATFORM);
  assert.equal(detectPlatform('SunOS'), DEFAULT_PLATFORM);
  assert.equal(DEFAULT_PLATFORM, 'windows');
});

test('currentPlatform：取不到 `navigator` 时退回默认档，不抛', () => {
  // ⚠️ 裸 Node 22 **有** `navigator`（只有 `userAgent`，没有 `platform`），
  // 所以"不抛"这件事必须靠**摘掉**它来验 —— 直接调一遍只是在测 Node 的实现。
  const withoutNavigator = removeGlobal('navigator');
  try {
    assert.equal(currentPlatform(), DEFAULT_PLATFORM);
  } finally {
    withoutNavigator.restore();
  }
});

test('currentPlatform：读得到 `navigator` 时按它判', () => {
  const mac = stubGlobal('navigator', { platform: 'MacIntel' });
  try {
    assert.equal(currentPlatform(), 'macos');
  } finally {
    mac.restore();
  }
});

// ---------------------------------------------------------------------------
// resolveAccelerator —— 显示
// ---------------------------------------------------------------------------

test('macOS：符号连写、无分隔，Shift 排在 ⌘ 之前', () => {
  assert.equal(resolveAccelerator('macos', { key: 'o' }), '⌘O');
  assert.equal(resolveAccelerator('macos', { key: 'e', shift: true }), '⇧⌘E');
  assert.equal(resolveAccelerator('macos', { key: '=' }), '⌘=');
});

test('Windows：Ctrl+ 前缀、大写字母', () => {
  assert.equal(resolveAccelerator('windows', { key: 'o' }), 'Ctrl+O');
  assert.equal(resolveAccelerator('windows', { key: 'e', shift: true }), 'Ctrl+Shift+E');
  assert.equal(resolveAccelerator('windows', { key: '=' }), 'Ctrl+=');
});

test('Linux 与 Windows 的显示完全相同 —— 这是刻意的，不是漏了一档', () => {
  // `Mod` 的定义就是"macOS 是 ⌘，其余平台是 Ctrl"。给 Linux 单独排一套
  // 只会多一份没人测的口径。
  for (const accelerator of [{ key: 'o' }, { key: 'e', shift: true }, { key: '0' }] as const) {
    assert.equal(
      resolveAccelerator('linux', accelerator),
      resolveAccelerator('windows', accelerator),
    );
  }
});

test('修饰键的顺序是约定，三档都钉死（有人换顺序时这里先红）', () => {
  const both = { key: 'o', alt: true, shift: true } as const;
  // Apple 的顺序是 ⌃⌥⇧⌘；Windows 侧是 Ctrl+Alt+Shift。
  assert.equal(resolveAccelerator('macos', both), '⌥⇧⌘O');
  assert.equal(resolveAccelerator('windows', both), 'Ctrl+Alt+Shift+O');
  assert.equal(resolveAccelerator('linux', both), 'Ctrl+Alt+Shift+O');
});

test('⚠️ 多字符键名当场抛 —— 渲染出 `ARROWUP` 这种事不报错、只会一直留着', () => {
  assert.throws(() => resolveAccelerator('macos', { key: 'arrowup' }), /单个字符/);
  assert.throws(() => resolveAccelerator('windows', { key: 'Escape' }), /单个字符/);
  assert.throws(() => resolveAccelerator('windows', { key: '' }), /单个字符/);
});

// ---------------------------------------------------------------------------
// matchesAccelerator —— 判定
// ---------------------------------------------------------------------------

test('macOS：⌘ 命中、Ctrl 不命中（反面必须断言，否则 `||` 写法也能全绿）', () => {
  const onMac = { key: 'e', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchesAccelerator(onMac, 'macos', { key: 'e', shift: false }), true);

  const ctrlOnMac = { ...onMac, metaKey: false, ctrlKey: true };
  assert.equal(
    matchesAccelerator(ctrlOnMac, 'macos', { key: 'e', shift: false }),
    false,
    'macOS 上的 Ctrl+E 不是我们的快捷键',
  );
});

test('Windows / Linux：Ctrl 命中、⌘ 不命中', () => {
  const onPc = { key: 'e', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  assert.equal(matchesAccelerator(onPc, 'windows', { key: 'e', shift: false }), true);
  assert.equal(matchesAccelerator(onPc, 'linux', { key: 'e', shift: false }), true);
  assert.equal(matchesAccelerator({ ...onPc, ctrlKey: false, metaKey: true }, 'windows', { key: 'e', shift: false }), false);
});

test('⚠️ `Mod+E` 与 `Mod+Shift+E` 互不吃掉对方', () => {
  const plain = { key: 'e', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  const shifted = { key: 'E', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };

  assert.equal(matchesAccelerator(plain, 'windows', SHORTCUTS.toggleEdit), true);
  assert.equal(matchesAccelerator(shifted, 'windows', SHORTCUTS.toggleEdit), false);

  assert.equal(matchesAccelerator(shifted, 'windows', SHORTCUTS.toggleSource), true);
  assert.equal(matchesAccelerator(plain, 'windows', SHORTCUTS.toggleSource), false);
});

test('⚠️ `Mod+Shift+S` 不许触发保存 —— 那是各平台通用的"另存为"', () => {
  // `saveDocument` 上的 `shift: false` 是**刻意写出来**的。省略它表示"不关心"，
  // 于是用户按着"另存为"的肌肉记忆（`⌘⇧S` / `Ctrl+Shift+S`）得到的是
  // **原地覆盖原文件** —— 一次静默的、方向危险的错。
  //
  // 这一条与上面 `Mod+E` 那条是同一个形状，但它多一层意义：今天表里**没有**
  // `另存为` 这条绑定，所以"同键多条绑定"那条表级不变量兜不住它。
  const plain = { key: 's', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  const shifted = { key: 'S', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };

  assert.equal(matchesAccelerator(plain, 'windows', SHORTCUTS.saveDocument), true);
  assert.equal(matchesAccelerator(shifted, 'windows', SHORTCUTS.saveDocument), false);
  assert.equal(matchShortcut(shifted, 'windows'), 'saveAs');

  // macOS 侧同样：⌘S 命中、⇧⌘S 不命中。
  const onMac = { key: 's', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchShortcut({ ...onMac, shiftKey: true }, 'macos'), 'saveAs');
  assert.equal(matchesAccelerator(onMac, 'macos', SHORTCUTS.saveDocument), true);
  assert.equal(matchesAccelerator({ ...onMac, shiftKey: true }, 'macos', SHORTCUTS.saveDocument), false);
});

test('⚠️ `Mod+Shift+K` 不许打开命令面板 —— 那是 CodeMirror 的"删除行"', () => {
  // 与上面那条 `Mod+Shift+S` 同一个形状，而且这一条是**跑门禁跑出来的**：
  // 第一版 `openPalette` 省略了 `shift`（= 不关心），`editorExtensions.test.ts`
  // 那条"全局键位与编辑器键位一条都不撞"当场红 —— CM 的 `defaultKeymap` 把
  // `Shift-Mod-k` 绑给了 `deleteLine`。吃掉它的症状是：用户在编辑器里按删除行，
  // 得到的是**弹出命令面板**，而"删除行没生效"没有任何提示。
  const plain = { key: 'k', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  const shifted = { key: 'K', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };

  assert.equal(matchesAccelerator(plain, 'windows', SHORTCUTS.openPalette), true);
  assert.equal(matchesAccelerator(shifted, 'windows', SHORTCUTS.openPalette), false);
  assert.equal(matchShortcut(shifted, 'windows'), null, '`Mod+Shift+K` 今天应当什么都不做');

  // macOS 侧同样：⌘K 命中、⇧⌘K 不命中。
  const onMac = { key: 'k', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchesAccelerator(onMac, 'macos', SHORTCUTS.openPalette), true);
  assert.equal(
    matchesAccelerator({ ...onMac, shiftKey: true }, 'macos', SHORTCUTS.openPalette),
    false,
  );
});

test('⚠️ `Mod+Shift+F` 不许打开查找栏 —— 这条 `shift: false` 差点没有判据', () => {
  // 与上面 `Mod+Shift+S` / `Mod+Shift+K` 两条同一个形状，而这一条是**突变验证
  // 跑出来的**：`findInDocument` 的 `shift: false` 当初在注释里写着"挡住将来的
  // `Mod+Shift+F`"，可是那句话当时**没有任何判据** —— 把它抹掉，全套 2050 条
  // 用例一条都不红（`Mod+F` 照样能用，只是 `Mod+Shift+F` 也一起能用了）。
  //
  // ⚠️ 今天表里**没有** `Mod+Shift+F` 这条绑定，所以"同键多条绑定必须写清
  // shift"那条表级不变量兜不住它（与 `saveDocument` 同一处境）。而 CodeMirror 的
  // `defaultKeymap` 里也没有它（实测：`Shift-Mod` 开头的只有 `k` 与 `\`）——
  // 所以这一条**不是**在防 CM 抢键，纯粹是在钉"这个 `shift: false` 不许被抹掉"。
  const plain = { key: 'f', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  const shifted = { key: 'F', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };

  // ⚠️ 上面两格把 `key` 写死成 `'f'` 是**载荷**：`findInDocument` 的键位改成
  // 别的字母时，`plain` 就命中不了它了 —— 于是这一条同时钉住"键位就是 `f`"
  //（界面上那个 `Mod+F` 的提示就是从 `SHORTCUTS` 派生的）。
  assert.equal(matchesAccelerator(plain, 'windows', SHORTCUTS.findInDocument), true);
  assert.equal(matchesAccelerator(shifted, 'windows', SHORTCUTS.findInDocument), false);
  assert.equal(matchShortcut(shifted, 'windows'), null, '`Mod+Shift+F` 今天应当什么都不做');

  // macOS 侧同样：⌘F 命中、⇧⌘F 不命中。
  const onMac = { key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchesAccelerator(onMac, 'macos', SHORTCUTS.findInDocument), true);
  assert.equal(
    matchesAccelerator({ ...onMac, shiftKey: true }, 'macos', SHORTCUTS.findInDocument),
    false,
  );
});

test('⚠️ Caps Lock 开着时 `event.key` 是大写而 shiftKey 是 false —— 照样要命中', () => {
  // 真机上大写锁不影响 `shiftKey`，只影响 `event.key`。大小写不敏感的比较就是为它写的。
  const capsLock = { key: 'E', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  assert.equal(matchesAccelerator(capsLock, 'windows', SHORTCUTS.toggleEdit), true);
});

test('⚠️ `Mod+Shift+T` / `Mod+Shift+W` / `Mod+Shift+1` 都不许命中（T9d 第三批）', () => {
  // 这三条是**同一件事的三次**，而且都是"表里今天没有对应的绑定"那一处境 ——
  // 所以"同键多条绑定必须写清 shift"那条表级不变量**兜不住它们**（与
  // `saveDocument` 的 `Mod+Shift+S` 同一个形状）。没有这一条，
  // 把 `newTab` / `closeTab` / `activateTab1` 上的 `shift: false` 抹掉
  // 全套用例一条都不红 —— 而代价是将来那三条手势被静默吃掉。
  //
  // 三处的"另一个主"：`Mod+Shift+T` 是浏览器的"重开刚关掉的标签"，
  // `Mod+Shift+W` 是"关闭窗口"，`Mod+Shift+1` 是"在新窗口打开第 1 个标签"。
  const cases = [
    { name: 'newTab', plain: 't', shifted: 'T' },
    { name: 'closeTab', plain: 'w', shifted: 'W' },
    { name: 'activateTab1', plain: '1', shifted: '!' },
  ] as const;

  for (const platform of PLATFORMS) {
    const mod = platform === 'macos' ? { metaKey: true, ctrlKey: false } : { metaKey: false, ctrlKey: true };

    for (const entry of cases) {
      const accelerator: Accelerator = SHORTCUTS[entry.name];
      // ⚠️ 键名写死成 `'t'` / `'w'` / `'1'` 是**载荷**：键位改成别的字母时
      // 这两格就命中不了它了 —— 于是这一条同时钉住"键位就是它"。
      assert.equal(accelerator.key, entry.plain, `${entry.name} 的键位不是 '${entry.plain}'`);

      const plain = { key: entry.plain, ...mod, altKey: false, shiftKey: false };
      const shifted = { key: entry.shifted, ...mod, altKey: false, shiftKey: true };

      assert.equal(matchesAccelerator(plain, platform, accelerator), true, `${platform}: 没命中自己`);
      assert.equal(
        matchesAccelerator(shifted, platform, accelerator),
        false,
        `${platform}: \`Mod+Shift+${entry.plain}\` 被吃掉了 —— 那个手势今天应当什么都不做`,
      );
      assert.equal(
        matchShortcut(shifted, platform),
        null,
        `${platform}: \`Mod+Shift+${entry.plain}\` 今天应当什么都不做`,
      );
    }
  }
});

test('⚠️ `Mod+R`（**不带** Shift）不许触发插批注 —— 那一半 `shift` 必须写出来', () => {
  // 上面那三条是"表里写清了 `shift: false`、但今天没有主"的那一处境；
  // 这一条是它的**镜像**：`insertAnnotation` 写的是 `shift: true`，而
  // `r` 上**只有它一条**绑定 ⇒ 那条"同键多条绑定必须写清 shift"的表级不变量
  // **兜不住它**（与 `saveDocument` 的 `Mod+Shift+S` 同一个形状）。
  //
  // 省略 `shift` 的语义是"按不按 Shift 都算"，于是这一条会**把 `Mod+R` 也吃掉**。
  // 今天没有那条绑定，所以症状还看不见 —— 但 `Mod+R` 是各编辑器通用的"重命名"、
  // 也是浏览器里的"重新加载"，将来大概率会有主；那时它会**永远不触发**，
  // 而界面上完全看不出来。突变验证抓出来的缺口：删掉 `shift: true` 全套用例全绿。
  const accelerator: Accelerator = SHORTCUTS.insertAnnotation;
  // 键名写死是**载荷**：键位改成别的字母时这一条就命中不了它了。
  assert.equal(accelerator.key, 'r', "insertAnnotation 的键位不是 'r'");

  for (const platform of PLATFORMS) {
    const mod =
      platform === 'macos' ? { metaKey: true, ctrlKey: false } : { metaKey: false, ctrlKey: true };
    const plain = { key: 'r', ...mod, altKey: false, shiftKey: false };
    const shifted = { key: 'R', ...mod, altKey: false, shiftKey: true };

    assert.equal(
      matchesAccelerator(shifted, platform, accelerator),
      true,
      `${platform}: \`Mod+Shift+R\` 没命中自己`,
    );
    assert.equal(
      matchesAccelerator(plain, platform, accelerator),
      false,
      `${platform}: \`Mod+R\` 被吃掉了 —— 那个手势今天应当什么都不做`,
    );
    assert.equal(
      matchShortcut(plain, platform),
      null,
      `${platform}: \`Mod+R\` 今天应当什么都不做`,
    );
  }
});

test('⚠️ `event.key` 是字符不是物理键：`Ctrl+Shift+=` 给的是 `+`，仍然要命中放大', () => {
  const zoomInWithShift = { key: '+', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true };
  assert.equal(
    matchesAccelerator(zoomInWithShift, 'windows', SHORTCUTS.zoomIn),
    true,
    '不认 `+` 的话，Windows 上肌肉记忆里的 Ctrl Shift = 会什么都不发生',
  );

  // 反面：`+` 不该命中缩小 / 重置。
  assert.equal(matchesAccelerator(zoomInWithShift, 'windows', SHORTCUTS.zoomOut), false);
  assert.equal(matchesAccelerator(zoomInWithShift, 'windows', SHORTCUTS.resetZoom), false);
});

test('`shift` / `alt` 省略 = **不关心** —— 这是刻意的，代价由表级不变量兜住', () => {
  // 为什么不能是"省略 = 必须没按"：`zoomIn` 绑的是 `=`，而用户按 `Ctrl` `Shift` `=`
  // 时 `event.key` 是 `'+'` —— 那个手势**本来就按着 Shift**。省略若表示"必须没按"，
  // 放大字号就只剩一个键位，Windows 上肌肉记忆里的手势会丢。
  const withAlt = { key: 'o', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false };
  assert.equal(matchesAccelerator(withAlt, 'windows', SHORTCUTS.openDocument), true);

  // 反面：写清楚了就不许含糊。这一条才是"精确匹配"真正生效的地方。
  assert.equal(matchesAccelerator(withAlt, 'windows', { key: 'o', alt: false }), false);
  assert.equal(
    matchesAccelerator({ ...withAlt, altKey: false }, 'windows', { key: 'o', alt: false }),
    true,
  );
});

// ---------------------------------------------------------------------------
// 表级不变量 —— 钉的是**整张表**，不是某一条绑定
// ---------------------------------------------------------------------------

const NAMES = Object.keys(SHORTCUTS) as ShortcutName[];

test('⚠️ 表级：同一个键上有多条绑定时，每条的 `shift` 都必须写清楚', () => {
  // 省略 `shift` 表示"不关心"，于是 `{ key: 'e' }` 会把 `{ key: 'e', shift: true }`
  // 一起吃掉 —— 后一条**永远不触发**，而界面上完全看不出来。
  // 今天表里只有 `e` 撞了键，将来加别的撞键项时这条会替我们发现。
  for (const name of NAMES) {
    // 收成 `Accelerator` 再读字段：`as const` 之后每一格的形状是**各自的字面量类型**，
    // 直接读 `.shift` 会因为"这一格没有这个字段"而类型报错（而它本来就该是 `undefined`）。
    const mine: Accelerator = SHORTCUTS[name];
    const collides = NAMES.filter((other) => other !== name && SHORTCUTS[other].key === mine.key);
    if (collides.length === 0) continue;

    assert.equal(
      typeof mine.shift,
      'boolean',
      `${name} 与 ${collides.join(' / ')} 抢同一个键 '${mine.key}'，shift 必须显式写 true 或 false`,
    );
  }
});

test('⚠️ 表级：每一条都能被它自己生成的事件命中，且命中的是它自己', () => {
  // 两件事一起验：
  // ① 生成的事件命中不了它自己 ⇒ 这条绑定**永远不可能触发**（shift 写反、键名写错）；
  // ② 命中的是**别人** ⇒ 两条绑定重叠，后一条被吃掉。
  for (const platform of PLATFORMS) {
    for (const name of NAMES) {
      const event = eventFor(platform, SHORTCUTS[name]);
      assert.equal(
        matchShortcut(event, platform),
        name,
        `${platform} 上 ${name}（${resolveAccelerator(platform, SHORTCUTS[name])}）没有命中自己`,
      );
    }
  }
});

test('⚠️ 表级：每一条都能在三平台上渲染出显示串（抓"有人绑了多字符键"）', () => {
  for (const platform of PLATFORMS) {
    for (const name of NAMES) {
      const label = resolveAccelerator(platform, SHORTCUTS[name]);
      assert.ok(label.length > 0, `${name} 在 ${platform} 上渲染成空串`);
    }
  }
});

test('⚠️ 表级：三平台的显示串两两不同 —— 除 Linux 与 Windows（它们本该相同）', () => {
  for (const name of NAMES) {
    const mac = resolveAccelerator('macos', SHORTCUTS[name]);
    const win = resolveAccelerator('windows', SHORTCUTS[name]);
    assert.notEqual(mac, win, `${name} 在 macOS 与 Windows 上显示成同一个串，平台抽象没生效`);
    assert.equal(resolveAccelerator('linux', SHORTCUTS[name]), win);
  }
});

test('matchShortcut：没命中任何一条时交回 null', () => {
  const nothing = { key: 'z', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  assert.equal(matchShortcut(nothing, 'windows'), null);

  const noModifier = { key: 'e', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  assert.equal(matchShortcut(noModifier, 'windows'), null, '没有命令键时不该命中');
});

test('matchShortcut：命中的是表里声明的那一条', () => {
  const open = { key: 'o', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  assert.equal(matchShortcut(open, 'windows'), 'openDocument');
  assert.equal(matchShortcut(open, 'linux'), 'openDocument');
  assert.equal(
    matchShortcut({ ...open, metaKey: true, ctrlKey: false }, 'macos'),
    'openDocument',
  );
});

test('keyboard platform takes precedence over a compatibility user agent', () => {
  const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
  assert.equal(detectPlatform({ platform: 'Linux x86_64', userAgent }), 'linux');
  assert.equal(detectPlatform({ platform: 'Win32', userAgent }), 'windows');
  assert.equal(detectPlatform({ platform: 'unknown', userAgent }), 'macos');
  assert.equal(detectPlatform({ platform: 'Linux', userAgentData: { platform: 'macOS' } }), 'macos');
});
