/**
 * DOM 注入门禁的测试 —— 守的是"**门禁本身有牙**"。
 *
 * 一条门禁最坏的失效形态不是"漏报一处"，而是**它压根没在判**：
 * 正则写错、路径扫不到、白名单匹配成了全集 —— 这三种都会让它永远绿，
 * 而 CI 上的绿与"真的没问题"长得一模一样。所以这里逐条钉住：
 *
 * 1. 三种写入形态都命中（少认一种 = 那条路可以随便走）；
 * 2. 读与定义**不**命中（多认一种 = 替身 DOM 与对账代码会被误报，然后有人把
 *    整个门禁关掉 —— 误报比漏报更容易杀死一条门禁）；
 * 3. 整行注释跳过；
 * 4. 白名单外 ⇒ 违规；白名单内 ⇒ 放行；白名单条目对不上代码 ⇒ stale。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ALLOWED, findViolations, PATTERNS, scanSources } from './check-dom-boundaries.mjs';

/** 造一份"源码"（`path` 用相对仓库根的 POSIX 形式）。 */
const src = (path, text) => ({ path, text });

/** 把若干行拼成一份源码。 */
const lines = (...rows) => rows.join('\n');

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：白名单非空、每条都有 why、三种形态都登记了', () => {
  // 白名单为空的话，"违规"与"放行"的区分就消失了（任何命中都是违规）——
  // 下面那几条白名单用例会以"通过"的样子骗人。
  assert.ok(ALLOWED.length > 0, '白名单空了 —— 下面的白名单用例会因为错误的原因通过');
  for (const entry of ALLOWED) {
    assert.ok(entry.path.endsWith('.ts') || entry.path.endsWith('.tsx'), `${entry.path} 不是源文件`);
    assert.ok(entry.why.length > 40, `${entry.path} 的 why 太短 —— 它得说清"为什么这处安全"`);
  }
  assert.deepEqual(
    PATTERNS.map((pattern) => pattern.kind),
    ['innerHTML', 'outerHTML', 'insertAdjacentHTML'],
    '三种注入形态的登记变了',
  );
});

// ---------------------------------------------------------------------------
// 命中：写入
// ---------------------------------------------------------------------------

test('三种写入形态都命中（少认一种 = 那条路可以随便走）', () => {
  const hits = scanSources([
    src(
      'apps/desktop/src/x.ts',
      lines(
        'el.innerHTML = html;',
        'el.innerHTML += more;',
        'el.outerHTML = "<b>x</b>";',
        "el.insertAdjacentHTML('beforeend', html);",
      ),
    ),
  ]);

  assert.deepEqual(
    hits.map((hit) => hit.kind),
    ['innerHTML', 'innerHTML', 'outerHTML', 'insertAdjacentHTML'],
  );
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 2, 3, 4],
    '行号错了 —— 报错时指不到地方',
  );
});

test('点号可有空白（`el.innerHTML   =  x` 这种写法也认）', () => {
  const hits = scanSources([src('a.ts', 'el.innerHTML   =   html;')]);
  assert.equal(hits.length, 1);
});

// ---------------------------------------------------------------------------
// 不命中：读与定义
// ---------------------------------------------------------------------------

test('**读** innerHTML 不算注入（替身 DOM 的对账正是靠读它）', () => {
  const hits = scanSources([
    src(
      'a.ts',
      lines(
        'if (node.innerHTML !== null) throw new Error("子树被换过");',
        'if (node.innerHTML === null) return tree;',
        'if (node.innerHTML == null) return null;',
      ),
    ),
  ]);
  assert.deepEqual(hits, [], '读被误判成注入了 —— 误报会诱使人把门禁关掉');
});

test('**定义**访问器不算注入（替身 DOM 要实现它们）', () => {
  const hits = scanSources([
    src(
      'a.ts',
      lines(
        'set innerHTML(value) {',
        'get innerHTML() {',
        '  return innerHTML;',
        '}',
      ),
    ),
  ]);
  assert.deepEqual(hits, []);
});

test('整行注释跳过（文件头那种）', () => {
  const hits = scanSources([
    src(
      'a.ts',
      lines(
        ' * el.innerHTML = html;',
        '// el.innerHTML = html;',
        '/* el.innerHTML = html; */',
        '  * el.outerHTML = html;',
      ),
    ),
  ]);
  assert.deepEqual(hits, []);
});

// ---------------------------------------------------------------------------
// 白名单判定
// ---------------------------------------------------------------------------

test('白名单外的注入被判违规 —— 这就是"门禁有牙"的证明', () => {
  const { violations } = findViolations([
    src('apps/desktop/src/reading/foo.ts', 'el.innerHTML = html;'),
  ]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].path, 'apps/desktop/src/reading/foo.ts');
});

test('白名单内的注入放行', () => {
  const allowedPath = ALLOWED[0].path;
  const { violations, stale } = findViolations([src(allowedPath, 'el.innerHTML = result.html;')]);
  assert.deepEqual(violations, []);
  assert.deepEqual(stale, [], '白名单条目明明命中了，却被判成 stale');
});

test('白名单条目对不上任何代码时判 stale（名单只增不减会变成谎话）', () => {
  const { stale } = findViolations([src('apps/desktop/src/reading/foo.ts', 'const x = 1;')]);
  assert.equal(stale.length, ALLOWED.length);
});

test('一处都没有时既无违规也无 stale 之外的东西', () => {
  const { hits, violations } = findViolations([src('a.ts', 'const x = 1;')]);
  assert.deepEqual(hits, []);
  assert.deepEqual(violations, []);
});
