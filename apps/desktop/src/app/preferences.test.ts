/**
 * 阅读偏好的测试。
 *
 * ## 最要紧的一条：`system` 必须**删掉**属性，而不是写成 `"system"`
 *
 * 令牌层判断"跟随系统"靠的是 `<html>` 上**没有** `data-mb-theme`：
 *
 * ```css
 * @media (prefers-color-scheme: dark) { :root:where(:not([data-mb-theme])) { … } }
 * ```
 *
 * 所以写个 `data-mb-theme="system"` 会让 `:not([data-mb-theme])` 全部落空，
 * 主题**卡在浅色**。这个 bug 的形状最恶劣：
 *
 * * 在浅色系统的机器上**完全看不出来**（默认亮色本来就是这个结果）
 * * 只在深色系统的机器上复现，而且看起来像"跟随系统没生效"
 * * 把 `theme: 'system'` 写成"总是 setAttribute"是一句非常顺手的重构
 *
 * 所以这条得用断言钉住，不能只写在注释里。
 *
 * ## 另一条：会话文件是**用户可以手工编辑**的
 *
 * 会话文件放在用户能读到的地方（这是刻意设计），因此里面出现任何东西都不奇怪。
 * `normalizePreferences` 的职责就是"再来路不明的输入都夹成合法的"，
 * 一份偏好设置没有理由让应用起不来。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyPreferences,
  cachePreferences,
  clampFontScale,
  DEFAULT_PREFERENCES,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  LAYOUT_CHOICES,
  MAX_SYNC_DIRS,
  normalizePreferences,
  normalizeSyncDirs,
  normalizeViewMode,
  readCachedLanguage,
  readCachedPreferences,
  THEME_CHOICES,
  VIEW_MODE_CHOICES,
  VIEW_MODE_LABEL_KEYS,
  viewModeLabel,
} from './preferences.ts';

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

/** `document.documentElement` 的替身：记录属性，不碰真实 DOM。 */
class FakeRoot {
  readonly attrs = new Map<string, string>();
  readonly styleProps = new Map<string, string>();
  readonly style = {
    setProperty: (name: string, value: string): void => {
      this.styleProps.set(name, value);
    },
  };

  setAttribute(name: string, value: string): void {
    if (typeof value !== 'string') {
      throw new TypeError(`属性 ${name} 的值不是字符串（拿到 ${typeof value}）`);
    }
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
}

/** 把 `document` 装到 globalThis 上，返回那个替身根节点。 */
function installDocument(): FakeRoot {
  const root = new FakeRoot();
  Reflect.set(globalThis, 'document', { documentElement: root });
  return root;
}

/** 把一个 localStorage 替身装到 globalThis 上。 */
function installLocalStorage(impl: {
  getItem?: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
}): void {
  Reflect.set(globalThis, 'window', { localStorage: impl });
}

test('⚠️ 缓存**存在**但没有 `language` 这一格时，`readCachedLanguage()` 交 `null`', () => {
  // 为什么要紧：首屏那一条链是
  // `session ?? cache ?? 检测`。这里若代替成交回默认语言，
  // "缓存没说"就变成了"缓存说了中文" —— 升级上来的英文用户被悄悄打回中文。
  //
  // ⚠️ 别只测"没有缓存"那一档：那一档走的是函数开头的早返回，
  // 下面那一句 `?? DEFAULT_LANGUAGE` 根本执行不到。
  installLocalStorage({
    getItem: () => JSON.stringify({ theme: 'dark', fontScale: 1.25, layout: 'paper', mode: 'edit' }),
  });
  assert.equal(readCachedLanguage(), null, '缓存里没有语言时应当交 null');

  // 垃圾值同样交 `null`（不能被当成一门语言）。
  for (const garbage of ['zh', 'zh-TW', 'fr-FR', 42, null, {}]) {
    installLocalStorage({ getItem: () => JSON.stringify({ language: garbage }) });
    assert.equal(readCachedLanguage(), null, `language: ${JSON.stringify(garbage)} 不该被认下`);
  }

  // 反面：写着一门登记过的语言时照样交回它。
  installLocalStorage({ getItem: () => JSON.stringify({ language: 'en-US' }) });
  assert.equal(readCachedLanguage(), 'en-US');
});

// ---------------------------------------------------------------------------
// applyPreferences —— 本文件最重要的部分
// ---------------------------------------------------------------------------

test('跟随系统时 data-mb-theme 必须被删掉，绝不是写成 "system"', () => {
  const root = installDocument();

  // 先切到暗色，让属性存在 —— 这样"删掉"和"本来就没有"才能区分开。
  applyPreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' });
  assert.equal(root.attrs.get('data-mb-theme'), 'dark');

  applyPreferences({ ...DEFAULT_PREFERENCES, theme: 'system' });

  assert.equal(
    root.attrs.has('data-mb-theme'),
    false,
    '属性还在 —— 令牌层的 :not([data-mb-theme]) 会全部落空，跟随系统失效',
  );
  assert.notEqual(
    root.attrs.get('data-mb-theme'),
    'system',
    '写成 "system" 是最常见的那种"顺手重构"，也会让主题卡在浅色',
  );
});

test('显式主题落成属性值，且只有 light / dark 两种取值', () => {
  const root = installDocument();

  for (const theme of ['light', 'dark'] as const) {
    applyPreferences({ ...DEFAULT_PREFERENCES, theme });
    assert.equal(root.attrs.get('data-mb-theme'), theme);
  }

  // 属性值域必须与令牌层的选择器一致：`[data-mb-theme='light']` / `'dark'`。
  // 'system' 不该出现在这里（它靠"没有属性"表达），其余取值更不该。
  assert.deepEqual([...THEME_CHOICES].sort(), ['dark', 'light', 'system']);
  assert.ok(THEME_CHOICES.includes(DEFAULT_PREFERENCES.theme));
});

test('版式与字号各自落到自己的挂载点，且不互相串台', () => {
  const root = installDocument();

  applyPreferences({
    readingFont: 'auto',
    readingSpacing: 'normal',
    theme: 'light',
    fontScale: 1.25,
    layout: 'paper',
    mode: 'source',
    language: 'en-US',
    syncDirs: [],
  });

  assert.equal(root.attrs.get('data-mb-layout'), 'paper');
  assert.equal(
    root.styleProps.get('--app-doc-scale'),
    '1.25',
    '字号必须落成 CSS 变量字符串，否则 setProperty 会拿到数字',
  );

  // 字号只作用于文档区域，不该变成行内样式或者别的属性。
  assert.equal(root.attrs.has('--app-doc-scale'), false);
  assert.deepEqual([...LAYOUT_CHOICES].sort(), ['paper', 'technical']);
});

test('⚠️ 三态**不**落到 DOM 上 —— 它只决定挂哪个组件，没有第二份真源', () => {
  const root = installDocument();

  // 传进去的是 `source`，但属性一个都不该多出来。
  //
  // 这不是"漏了"：主题与版式必须是 `<html>` 上的属性，因为它们是 CSS 变量、
  // 要在 React 挂载**之前**生效（否则闪一下白 / 闪一下窄版式）。而三态只决定
  // "挂阅读正文还是编辑器"，外壳整个是 React 渲染出来的 —— 挂载前本来就没东西可看。
  // 同时贴到 `<html>` 上只会造出第二份真源（`App.tsx` 的 `data-mode` 才是那份）。
  applyPreferences({ ...DEFAULT_PREFERENCES, mode: 'source' });

  assert.equal(root.attrs.has('data-mb-mode'), false, '三态不该贴到 <html> 上');
  assert.deepEqual([...root.attrs.keys()].sort(), ['data-mb-layout'], '多出来的属性是谁写的？');
});

// ---------------------------------------------------------------------------
// normalizePreferences / clampFontScale
// ---------------------------------------------------------------------------

test('任何来路不明的输入都被夹回默认值', () => {
  const garbage: readonly unknown[] = [
    undefined,
    null,
    0,
    '',
    'dark',
    42,
    [],
    true,
    { theme: 'neon', fontScale: 'big', layout: 'triple', mode: 'wysiwyg' },
    { theme: {}, fontScale: null, layout: [], mode: 42 },
    { fontScale: Number.NaN },
    { fontScale: Number.POSITIVE_INFINITY },
    { fontScale: Number.NEGATIVE_INFINITY },
  ];

  for (const input of garbage) {
    const got = normalizePreferences(input);
    assert.deepEqual(
      got,
      DEFAULT_PREFERENCES,
      `输入 ${JSON.stringify(input)} 应当整体退回默认值，实际得到 ${JSON.stringify(got)}`,
    );
  }
});

test('合法的单字段被接受，越界的字号被夹住而不是被丢弃', () => {
  assert.deepEqual(normalizePreferences({ theme: 'dark' }), {
    ...DEFAULT_PREFERENCES,
    theme: 'dark',
  });

  // 越界值**夹住**而不是退回默认：用户拖过一次滑杆，值再怪也表达了他的偏好。
  assert.deepEqual(normalizePreferences({ fontScale: 99 }), {
    ...DEFAULT_PREFERENCES,
    fontScale: FONT_SCALE_MAX,
  });
  assert.deepEqual(normalizePreferences({ fontScale: -5 }), {
    ...DEFAULT_PREFERENCES,
    fontScale: FONT_SCALE_MIN,
  });

  // 只有"不是数"才退回默认 —— NaN / Infinity 都不是可用的字号。
  assert.equal(normalizePreferences({ fontScale: Number.NaN }).fontScale, DEFAULT_PREFERENCES.fontScale);
});

test('normalizePreferences 是幂等的', () => {
  // 幂等是"会话与缓存来回覆盖"能收敛的前提：启动时缓存先套一次、会话再盖一次，
  // 若 normalize 不幂等，两次启动可能得到不同的值。
  const once = normalizePreferences({ theme: 'dark', fontScale: 1.375, layout: 'paper', mode: 'source' });
  assert.deepEqual(normalizePreferences(once), once);
  assert.deepEqual(normalizePreferences(normalizePreferences(once)), once);
});

// ---------------------------------------------------------------------------
// normalizeViewMode —— 三态的收窄
// ---------------------------------------------------------------------------

test('⚠️ normalizeViewMode 认不出来时交回 `null`，**不是**默认档', () => {
  // 这一条是整条链的要点。`null` 与 `'read'` 的差别看着很小，后果差很远：
  //   * `null` ⇒ bootstrap 退回**首屏缓存**那一档（用户上次选的）
  //   * `'read'` ⇒ bootstrap 把用户缓存的编辑态**重置**成阅读态
  // 而"旧版本写下的会话里没有 mode"这一档**一定**会走到这里 —— 每个升级用户都会。
  assert.equal(normalizeViewMode(null), null);
  assert.equal(normalizeViewMode(undefined), null);
  assert.equal(normalizeViewMode(''), null);
  assert.equal(normalizeViewMode('wysiwyg'), null);
  assert.equal(normalizeViewMode(42), null);
  assert.equal(normalizeViewMode({ mode: 'edit' }), null, '嵌套对象不该被当成字符串');
  assert.notEqual(normalizeViewMode(null), DEFAULT_PREFERENCES.mode, '交回默认档会让旧会话重置三态');
});

test('normalizeViewMode 认得出三档，且只认这三档', () => {
  assert.equal(normalizeViewMode('read'), 'read');
  assert.equal(normalizeViewMode('edit'), 'edit');
  assert.equal(normalizeViewMode('source'), 'source');
  // 大小写不宽容：会话文件里的值是我们自己写下去的，出现 `'Edit'` 就是有人在手改。
  assert.equal(normalizeViewMode('Edit'), null);
  assert.equal(normalizeViewMode('EDIT'), null);
});

test('三档各自被 normalizePreferences 原样接受', () => {
  for (const mode of VIEW_MODE_CHOICES) {
    assert.deepEqual(normalizePreferences({ mode }), { ...DEFAULT_PREFERENCES, mode });
  }
});

test('默认三态是阅读 —— 这个产品首先是一个阅读器', () => {
  assert.equal(DEFAULT_PREFERENCES.mode, 'read');
  assert.equal(VIEW_MODE_CHOICES[0], 'read', '界面上的第一档应当是默认那一档');
});

test('三档的文案齐全（少一档就是工具栏上少一个按钮）', () => {
  // ⚠️ T12d2：这里原先断言的是 `VIEW_MODE_LABELS`（一张"直接存字"的常量表）。
  // 那一档已经改成"存键 + 取值走函数"（理由见 `preferences.ts` 的头注），
  // **判据必须跟着搬**（工作约定 §二十四）—— 否则这条断言会对着常量表恒真。
  assert.deepEqual([...VIEW_MODE_CHOICES].sort(), Object.keys(VIEW_MODE_LABEL_KEYS).sort());
  for (const mode of VIEW_MODE_CHOICES) {
    const label = viewModeLabel(mode);
    assert.ok(label.length > 0, `${mode} 没有文案`);
    // ⚠️ 这一条才是"键真的查到了表"：`t` 查不到键时**交回键本身**，
    // 于是文案会变成 `prefs.mode.read` 这种串 —— 非空、不报错，但界面上是错的。
    assert.notEqual(
      label,
      VIEW_MODE_LABEL_KEYS[mode],
      `${mode} 的文案没有被查表（拿到的是键名）`,
    );
  }
});

test('clampFontScale 恰好卡在上下限上', () => {
  assert.equal(clampFontScale(FONT_SCALE_MIN), FONT_SCALE_MIN);
  assert.equal(clampFontScale(FONT_SCALE_MAX), FONT_SCALE_MAX);
  assert.equal(clampFontScale(FONT_SCALE_MIN - 1), FONT_SCALE_MIN);
  assert.equal(clampFontScale(FONT_SCALE_MAX + 1), FONT_SCALE_MAX);
});

// ---------------------------------------------------------------------------
// 首屏缓存
// ---------------------------------------------------------------------------

test('缓存读坏掉/读不到时都退回默认值，不抛', () => {
  installLocalStorage({ getItem: () => null });
  assert.deepEqual(readCachedPreferences(), DEFAULT_PREFERENCES);

  // 用户手工编辑过、或者上一次写了一半。
  installLocalStorage({ getItem: () => '{ 这不是 JSON' });
  assert.deepEqual(readCachedPreferences(), DEFAULT_PREFERENCES);

  // 隐私模式 / 配额：getItem 自己就抛。
  installLocalStorage({
    getItem: () => {
      throw new Error('SecurityError');
    },
  });
  assert.deepEqual(readCachedPreferences(), DEFAULT_PREFERENCES);

  // 完全没有 localStorage（比如某些非浏览器宿主）。
  Reflect.set(globalThis, 'window', {});
  assert.deepEqual(readCachedPreferences(), DEFAULT_PREFERENCES);
});

test('缓存能读回来，且读回来的内容同样过一遍夹取', () => {
  installLocalStorage({
    getItem: () => JSON.stringify({ theme: 'dark', fontScale: 99, layout: 'paper', mode: 'source' }),
  });

  assert.deepEqual(readCachedPreferences(), {
    readingFont: 'auto',
    readingSpacing: 'normal',
    theme: 'dark',
    fontScale: FONT_SCALE_MAX,
    layout: 'paper',
    mode: 'source',
    // T12d2 新增的一格：缓存 JSON 里没有它 ⇒ 与 `mode` 同档退回默认。
    //
    // ⚠️ 这一格**不是**"检测"那一档：检测只发生在 `bootstrap` 读**会话**时
    // —— 只有那里分得清"会话没说"与"缓存没说"。首屏缓存拿到的
    // 永远是一份**每一格都有值**的偏好。
    //
    // 值写死而不引用 `DEFAULT_LANGUAGE`：工作约定 18 —— 引用常量的话，
    // "改了默认语言"与"这条断言该跟着改"会一起动。
    language: 'zh-CN',
    // T12e：`syncDirs` 同样是"缺了就回到默认"，而它的默认是空清单 ——
    // 这与上面 `fontScale: 99` 被夹到上限是**同一条**纪律。
    syncDirs: [],
  });
});

test('⚠️ 缓存里没有三态时退回默认档（这里才是默认档该出现的地方）', () => {
  // 与 bootstrap 那一侧刻意不同：缓存是**首屏**用的，没有更权威的来源可退，
  // 所以它退回默认档是对的。而 bootstrap 拿不到会话里的值时退的是**缓存**
  // —— 见 `store.test.ts` 里那条"旧会话"的用例。两处口径不同，别顺手统一。
  installLocalStorage({
    getItem: () => JSON.stringify({ theme: 'dark', fontScale: 1, layout: 'paper' }),
  });

  assert.equal(readCachedPreferences().mode, DEFAULT_PREFERENCES.mode);
  assert.equal(DEFAULT_PREFERENCES.mode, 'read');
});

test('缓存写不进去时静默吞掉，不打扰阅读', () => {
  installLocalStorage({
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  });

  assert.doesNotThrow(() => cachePreferences(DEFAULT_PREFERENCES));
});

// ---------------------------------------------------------------------------
// normalizeSyncDirs（T12e）
// ---------------------------------------------------------------------------

test('同步目录清单：非数组一律当空清单，不猜也不抛', () => {
  // 这个函数吃的是 `session.json` 与 localStorage 里读出来的**任意**东西，
  // 所以"是不是数组"必须先判，而不是先 `Array.isArray` 之后再用。
  for (const input of [undefined, null, 'a/b', 42, {}, true]) {
    assert.deepEqual(normalizeSyncDirs(input), [], `${String(input)} 该被当成空清单`);
  }
});

test('同步目录清单：trim、丢空、去重（保首个）', () => {
  assert.deepEqual(
    normalizeSyncDirs(['  /data/cloud  ', '', '   ', '/data/cloud', '/srv/team']),
    ['/data/cloud', '/srv/team'],
  );
});

test('同步目录清单：非字符串的项丢掉，而不是整个清单作废', () => {
  // 手改过的 `session.json` 里混进一个数字是完全可能的。
  // 整份作废会让用户前面加的九条一起消失 —— 那是更糟的失败方式。
  assert.deepEqual(normalizeSyncDirs(['/a', 42, null, '/b']), ['/a', '/b']);
});

test('同步目录清单：超过上限就截断，且保前 N 个', () => {
  const many = Array.from({ length: MAX_SYNC_DIRS + 5 }, (_, i) => `/d${i}`);

  const cleaned = normalizeSyncDirs(many);

  assert.equal(cleaned.length, MAX_SYNC_DIRS);
  assert.equal(cleaned[0], '/d0');
  assert.equal(cleaned.at(-1), `/d${MAX_SYNC_DIRS - 1}`);
});

test('同步目录清单：除了 trim 不做别的规范化', () => {
  // `~` 展不展开、反斜杠换不换、大小写统不统一，都是 Rust 判定时的事
  // （那边按**路径段**比较，天然不敏感）。在这一层再动一次 = 第二份口径。
  assert.deepEqual(normalizeSyncDirs(['~/Cloud', 'D:\\Team Cloud', '/A/B']), [
    '~/Cloud',
    'D:\\Team Cloud',
    '/A/B',
  ]);
});

test('同步目录清单：上限与 Rust 侧是同一个数', () => {
  // 两边都做上限是有意的：Rust 挡的是手改过的会话文件，TS 挡的是输入框里
  // 粘进来的几千行。任何一边单独把关，另一边都会成为入口 ——
  // 所以这个数必须**一起**改，而这条断言就是那个"一起"。
  assert.equal(MAX_SYNC_DIRS, 32);
});

test('reader font and spacing accept only known choices and reset independently', () => {
  const root = installDocument();
  const chosen = normalizePreferences({ readingFont: 'serif', readingSpacing: 'relaxed', fontScale: .875 });
  applyPreferences(chosen);
  assert.equal(root.attrs.get('data-mb-reading-font'), 'serif');
  assert.equal(root.attrs.get('data-mb-reading-spacing'), 'relaxed');
  assert.equal(root.styleProps.get('--app-doc-scale'), '0.875');
  applyPreferences({ ...chosen, readingFont: 'auto' });
  assert.equal(root.attrs.has('data-mb-reading-font'), false);
  assert.equal(root.attrs.get('data-mb-reading-spacing'), 'relaxed');
  const invalid = normalizePreferences({ readingFont: 'unavailable', readingSpacing: 0 });
  assert.deepEqual(invalid, DEFAULT_PREFERENCES);
  applyPreferences(invalid);
  assert.equal(root.attrs.has('data-mb-reading-spacing'), false);
});
