/**
 * `Mod` 键位门禁的测试 —— 守的是"**门禁本身有牙**"。
 *
 * 一条门禁最坏的失效形态不是"漏报一处"，而是**它压根没在判**：
 * 正则写错、路径扫不到、白名单匹配成了全集 —— 这三种都会让它永远绿，
 * 而 CI 上的绿与"真的没问题"长得一模一样。所以这里逐条钉住：
 *
 * 1. 两类写法都命中（少认一种 = 那条路可以随便走）；
 * 2. `navigator.clipboard` 这类**别的** `navigator` 成员**不**命中
 *    （误报比漏报更容易杀死一条门禁 —— 被误报的人会把门禁关掉）；
 * 3. 整行注释跳过；
 * 4. 白名单外 ⇒ 违规；白名单内 ⇒ 放行；白名单条目对不上代码 ⇒ stale；
 * 5. ⚠️ `SCAN_ROOTS` 在本仓库里真的扫得到文件（路径写错时门禁会静默变绿，
 *    而"零个文件"与"全绿"在退出码上长得一模一样 —— `main()` 里那条
 *    `return 2` 是运行时的兜底，这里再钉一次静态的那一半）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ALLOWED, collectSources, findViolations, PATTERNS, scanSources } from './check-mod-keys.mjs';

/** 造一份"源码"（`path` 用相对仓库根的 POSIX 形式）。 */
const src = (path, text) => ({ path, text });

/** 把若干行拼成一份源码。 */
const lines = (...rows) => rows.join('\n');

/** 仓库根 —— 与 `main()` 的默认值同一条算法。 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：白名单非空、每条都有 why、两类形态都登记了', () => {
  // 白名单为空的话，"违规"与"放行"的区分就消失了（任何命中都是违规）——
  // 下面那几条白名单用例会以"通过"的样子骗人。
  assert.ok(ALLOWED.length > 0, '白名单空了 —— 下面的白名单用例会因为错误的原因通过');
  for (const entry of ALLOWED) {
    assert.ok(entry.path.endsWith('.ts') || entry.path.endsWith('.tsx'), `${entry.path} 不是源文件`);
    assert.ok(entry.why.length > 40, `${entry.path} 的 why 太短 —— 它得说清"为什么这里可以"`);
  }
  assert.deepEqual(
    PATTERNS.map((pattern) => pattern.kind),
    ['event-modifier', 'platform-probe'],
    '两类绕开写法的登记变了',
  );
});

test('⚠️ SCAN_ROOTS 在本仓库里真的扫得到文件，且包含抽象层自己', () => {
  const sources = collectSources(ROOT);
  assert.ok(sources.length > 20, `只扫到 ${sources.length} 个文件 —— SCAN_ROOTS 大概是写错了`);

  const paths = sources.map((source) => source.path);
  assert.ok(
    paths.includes('apps/desktop/src/app/accelerator.ts'),
    '抽象层自己没被扫到 —— 那白名单会立刻变 stale，而 stale 检查也就没意义了',
  );

  // 测试文件必须被跳过：它们**必须**能造出带 `metaKey` 的事件。
  assert.ok(
    !paths.includes('apps/desktop/src/app/accelerator.test.ts'),
    '测试文件被扫进来了 —— 它里面有几十处 `metaKey`，门禁会永远红',
  );
});

// ---------------------------------------------------------------------------
// 命中：两类绕开写法
// ---------------------------------------------------------------------------

test('直接读事件修饰键 ⇒ 命中（这就是"两份没人测过的口径"）', () => {
  const hits = scanSources([
    src(
      'apps/desktop/src/app/App.tsx',
      lines(
        'if (event.metaKey || event.ctrlKey) {',
        'if (event.ctrlKey) {',
        'const { metaKey } = event;',
        'if (event["metaKey"]) {',
      ),
    ),
  ]);

  assert.deepEqual(
    hits.map((hit) => hit.kind),
    ['event-modifier', 'event-modifier', 'event-modifier', 'event-modifier'],
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4],
    '行号错了 —— 报错时指不到地方',
  );
});

test('自己探测平台 ⇒ 命中（第二份平台判断迟早与 detectPlatform 分叉）', () => {
  const hits = scanSources([
    src(
      'apps/desktop/src/shell/foo.ts',
      lines(
        "if (navigator.platform.startsWith('Mac')) {",
        'const ua = navigator.userAgent;',
        "const p = navigator.userAgentData.platform;",
        "const q = navigator . platform;",
      ),
    ),
  ]);

  assert.deepEqual(hits.map((hit) => hit.kind), [
    'platform-probe',
    'platform-probe',
    'platform-probe',
    'platform-probe',
  ]);
});

// ---------------------------------------------------------------------------
// 不命中：别的 navigator 成员与注释
// ---------------------------------------------------------------------------

test('⚠️ `navigator.clipboard` 这类**别的**成员不命中（误报会诱使人把门禁关掉）', () => {
  const hits = scanSources([
    src(
      'apps/desktop/src/reading/clipboard.ts',
      lines(
        'const board = navigator.clipboard;',
        'await navigator.clipboard.writeText(text);',
        'const langs = navigator.languages;',
      ),
    ),
  ]);
  assert.deepEqual(hits, [], '把别的 navigator 成员误判成平台探测了');
});

test('整行注释跳过（文件头那种）', () => {
  const hits = scanSources([
    src(
      'a.ts',
      lines(
        ' * 别写 `event.metaKey || event.ctrlKey`',
        '// navigator.platform 已废弃',
        '/* event.ctrlKey */',
        '  * const x = navigator.userAgent;',
      ),
    ),
  ]);
  assert.deepEqual(hits, []);
});

// ---------------------------------------------------------------------------
// 白名单判定
// ---------------------------------------------------------------------------

test('白名单外的读取被判违规 —— 这就是"门禁有牙"的证明', () => {
  const { violations } = findViolations([
    src('apps/desktop/src/app/App.tsx', 'if (event.metaKey || event.ctrlKey) {'),
  ]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].path, 'apps/desktop/src/app/App.tsx');
  assert.equal(violations[0].kind, 'event-modifier');
});

test('白名单内的读取放行', () => {
  const allowedPath = ALLOWED[0].path;
  const { violations, stale } = findViolations([
    src(allowedPath, 'const mod = platform === \'macos\' ? event.metaKey : event.ctrlKey;'),
  ]);
  assert.deepEqual(violations, []);
  assert.deepEqual(stale, [], '白名单条目明明命中了，却被判成 stale');
});

test('白名单条目对不上任何代码时判 stale（名单只增不减会变成谎话）', () => {
  const { stale } = findViolations([src('apps/desktop/src/app/App.tsx', 'const x = 1;')]);
  assert.equal(stale.length, ALLOWED.length);
});

test('一处都没有时既无违规也无命中', () => {
  const { hits, violations } = findViolations([src('a.ts', 'const x = 1;')]);
  assert.deepEqual(hits, []);
  assert.deepEqual(violations, []);
});
