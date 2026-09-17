#!/usr/bin/env node
/**
 * `check-js-licenses.mjs` 的语义测试。
 *
 *     node --test tools/
 *
 * ## 为什么值得专门测这个求值器
 *
 * 因为它的两种出错方式不对称：
 *
 *   * **误报**（把能用的判成不能用）→ 有人往白名单里加一条，护栏开始腐烂。烦，但看得见。
 *   * **漏报**（把不能用的判成能用）→ CI 全绿，GPL 依赖进产物。**没有任何症状。**
 *
 * 一个只在"依赖恰好都是简单单许可"时才正确的实现，看起来和正确的实现一模一样。
 * 下面这些用例就是用来把两者分开的。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ALLOWED,
  EXEMPTIONS,
  METADATA_OVERRIDES,
  collectLicenses,
  main,
  parse,
  satisfies,
  tokenize,
} from './check-js-licenses.mjs';

/** 把表达式跑一遍完整流程（切词 → 解析 → 求值）。 */
function allows(expression, allowed = ALLOWED) {
  return satisfies(parse(tokenize(expression), expression), allowed);
}

test('简单许可：在名单里放行，不在名单里拦下', () => {
  assert.equal(allows('MIT'), true);
  assert.equal(allows('Apache-2.0'), true);
  assert.equal(allows('MPL-2.0'), true);
  assert.equal(allows('PSF-2.0'), true);

  assert.equal(allows('GPL-3.0-only'), false);
  assert.equal(allows('AGPL-3.0-or-later'), false);
  assert.equal(allows('SSPL-1.0'), false);
  assert.equal(allows('BUSL-1.1'), false);
});

test('OR：任选一支可用即放行', () => {
  assert.equal(allows('MIT OR Apache-2.0'), true);
  assert.equal(allows('Apache-2.0 OR MIT'), true);

  // ↓ 这个就是"误报陷阱"。标签式黑名单会在这里判错，
  //   然后有人把它记进白名单，一个完全没问题的依赖从此背上 GPL 的名声。
  assert.equal(allows('MIT OR GPL-3.0-only'), true, '能选 MIT 就说明可以按 MIT 用');

  // 两支都不能用才算拦下 —— 不能因为出现了 MIT 就无脑放行。
  assert.equal(allows('GPL-3.0-only OR LGPL-2.1-or-later'), false);
  assert.equal(allows('GPL-2.0-only OR GPL-3.0-only'), false);
});

test('AND：每一支都必须可用才放行', () => {
  assert.equal(allows('MIT AND Apache-2.0'), true);
  // 两个许可同时生效，GPL 那一半无法回避。
  assert.equal(allows('GPL-2.0-only AND MIT'), false, 'AND 不是 OR，这里没有选择余地');
  assert.equal(allows('MIT AND GPL-3.0-only'), false);
});

test('WITH：`X WITH Y` 是一个完整的许可标识，不是两个词', () => {
  assert.equal(allows('Apache-2.0 WITH LLVM-exception'), true);
  // 切词切错了就会变成 `Apache-2.0` + `WITH` + `LLVM-exception`，
  // 多出来的 `WITH` / `LLVM-exception` 会被当成两个陌生许可。
  assert.equal(tokenize('Apache-2.0 WITH LLVM-exception').length, 1);
  assert.equal(allows('Apache-2.0 WITH LLVM-exception OR GPL-3.0-only'), true);
});

test('括号优先于 AND / OR', () => {
  // 左支整组都要满足：MIT 可以，但 GPL 不行 → 括号内为假 → 整体要靠右支的 Apache。
  assert.equal(allows('(MIT AND GPL-3.0-only) OR Apache-2.0'), true);
  // 括号内至少要有一支可用：MIT 可用 → 括号为真 → 再与 Apache 做 AND 也成立。
  assert.equal(allows('(MIT OR GPL-3.0-only) AND Apache-2.0'), true);
  // 括号内外都没有可用支路。
  assert.equal(allows('(GPL-3.0-only OR AGPL-3.0-only) AND MIT'), false);
});

test('AND 比 OR 结合更紧 —— 这一条错了会静默漏报', () => {
  // 正确语义：GPL-2.0-only AND Apache-2.0 先算（假），再 OR MIT（真）→ 放行。
  // 若把 OR 算得更紧，会变成 GPL AND (Apache OR MIT) → 拦下。
  // 两种实现的结论相反，所以这个用例能把它揪出来。
  assert.equal(allows('GPL-2.0-only AND Apache-2.0 OR MIT'), true);

  // 反过来确认：必须有真值出现在正确的位置才放行。
  assert.equal(allows('GPL-2.0-only AND (Apache-2.0 OR MIT)'), false);
});

test('畸形表达式必须抛错，不能猜', () => {
  assert.throws(() => parse(tokenize('MIT OR'), 'MIT OR'));
  assert.throws(() => parse(tokenize('OR MIT'), 'OR MIT'));
  assert.throws(() => parse(tokenize('MIT OR (Apache-2.0'), 'MIT OR (Apache-2.0'));
  assert.throws(() => parse(tokenize(''), ''));
});

test('collectLicenses 会把表达式里出现过的许可全部记下', () => {
  const seen = collectLicenses(parse(tokenize('MIT OR GPL-3.0-only OR Zlib')));
  assert.deepEqual([...seen].sort(), ['GPL-3.0-only', 'MIT', 'Zlib']);
});

// ── 端到端：把假清单喂给 main()，确认退出码 ────────────────────────────────

function reportWith(entries) {
  const directory = mkdtempSync(join(tmpdir(), 'mb-licenses-'));
  const file = join(directory, 'licenses.json');
  writeFileSync(file, JSON.stringify(entries), 'utf8');
  return file;
}

const packageEntry = (name) => [{ name, versions: ['1.0.0'] }];

test('端到端：干净清单退出 0', () => {
  const file = reportWith({
    'MIT': packageEntry('left-pad'),
    'Apache-2.0 OR MIT': packageEntry('@tauri-apps/api'),
  });

  // 静音主流程的输出，测试日志里不需要这些。
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(main([file]), 0);
  } finally {
    console.log = log;
  }
});

test('端到端：GPL 依赖被拦下，退出码非 0', () => {
  const file = reportWith({ 'GPL-3.0-only': packageEntry('some-gpl-thing') });

  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.equal(main([file]), 1);
  } finally {
    console.error = error;
  }

  assert.ok(
    errors.some((line) => line.includes('some-gpl-thing')),
    '报错必须点名是哪个包，否则没人知道该去删谁',
  );
});

test('端到端：没有声明许可证的包同样要拦下', () => {
  const file = reportWith({ Unknown: packageEntry('mystery-pkg') });

  const error = console.error;
  console.error = () => {};
  try {
    assert.equal(main([file]), 1, '看不懂的许可证不能当成没事');
  } finally {
    console.error = error;
  }
});

test('端到端：清单文件不存在时返回 2（区别于"检查不通过"）', () => {
  const error = console.error;
  console.error = () => {};
  try {
    assert.equal(main(['/definitely/not/a/real/file.json']), 2);
  } finally {
    console.error = error;
  }
});

// ── 真 CLI：那道"是不是被直接运行"的闸门 ─────────────────────────────────────

/**
 * 跑一次真子进程。
 *
 * 必须走 `fileURLToPath`，不能用 `URL.pathname`：仓库路径里有非 ASCII 字符
 * （`2026无限玩家`），`.pathname` 给出的会是百分号转义过的路径，子进程找不到
 * 文件、退出 1 —— 而"红"的原因是测试自己拼错了路径，非常容易误判成被测代码
 * 有问题。实测踩过。
 */
function cli(...args) {
  const script = fileURLToPath(new URL('check-js-licenses.mjs', import.meta.url));
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('真 CLI：清单全部允许时退出 0，并把包数打出来', () => {
  const file = reportWith({ MIT: packageEntry('a-b-c') });

  const result = cli(file);

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  // 断言输出而不仅是退出码：空转的门禁退出码也是 0。
  assert.match(result.stdout, /生产依赖共 1 个/);
});

test('真 CLI：出现不允许的许可证时退出 1', () => {
  const file = reportWith({ 'GPL-3.0-only': packageEntry('gpl-dep') });

  const result = cli(file);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /gpl-dep@1\.0\.0/);
});

test('真 CLI：清单读不到时退出 2（没法检查 ≠ 产物不合格）', () => {
  const result = cli(join(tmpdir(), 'mb-绝对不存在的清单.json'));

  assert.equal(result.status, 2);
  assert.match(result.stderr, /无法取得依赖清单/);
});

test('被 import 时不触发 CLI（子进程实证）', () => {
  // 只断言某个函数的返回值没用：那个判断坏成恒真时，`import` 会立刻跑主流程
  // 并把许可证报告打到 stdout 上，而进程内的断言照样全绿。所以开一个子进程，
  // 让"import 一下"这件事自己说话。
  const script = fileURLToPath(new URL('check-js-licenses.mjs', import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import(${JSON.stringify(script)}).then(() => process.stdout.write('IMPORTED'));`,
    ],
    { encoding: 'utf8' },
  );

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'IMPORTED');
});

test('经符号链接执行时，闸门仍然认得出"被直接运行"', () => {
  // 这一条守的是"`argv[1]` 必须过 realpathSync"：走符号链接时它是链接路径，
  // 而 Node 给出的 `import.meta.url` 是链接**指向的真实路径**，不归一化就会判
  // 不相等 → 闸门静默空转、门禁退出 0、什么都没检查。真实场景：`node_modules/.bin`
  // 里的可执行文件全是符号链接，`npm link` / `pnpm link` 也是。
  const real = fileURLToPath(new URL('check-js-licenses.mjs', import.meta.url));
  const link = join(mkdtempSync(join(tmpdir(), 'mb-cli-link-')), 'linked-check.mjs');
  symlinkSync(real, link);
  const file = reportWith({ MIT: packageEntry('a-b-c') });

  const result = spawnSync(process.execPath, [link, file], { encoding: 'utf8' });

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  // 空转与真跑的区别就在这行输出上 —— 只断言退出码的话，空转也是 0。
  assert.match(result.stdout, /生产依赖共 1 个/);
});

// ── 两张具名表：`METADATA_OVERRIDES` / `EXEMPTIONS` ────────────────────────
//
// 这两张表是"按包放行"的口子，也是整个门禁里**唯一**能被人类判断改写的地方。
// 它们的守卫是**反向**的一对：
//
//   * 元数据兜底只能用于"许可证其实允许"的包 —— 它**不许**变成后门；
//   * 具名豁免只能用于"许可证确实不允许"的包 —— 它**不许**变成没人记得的白名单。
//
// 两条都是"配置错"，而配置错的表现是"门禁朝宽松的方向静默漂移"，所以必须锁。

test('两张表的每一条都写全了「为什么修不了」与「什么情况下回来复查」', () => {
  // `deny.toml` 里那句"两者缺一不可"是这条规矩的来源。缺了 `why`，下一个人只
  // 看到"有人放行了 EPL-2.0"；缺了 `revisit`，豁免会永远留在那里。
  for (const [id, entry] of [...METADATA_OVERRIDES, ...EXEMPTIONS]) {
    assert.ok(typeof entry.license === 'string' && entry.license.length > 0, `${id} 没写许可证`);
    assert.ok(
      typeof entry.why === 'string' && entry.why.length >= 20,
      `${id} 的 why 太短 —— 必须说清为什么修不了，否则下一个人只会照抄`,
    );
    assert.ok(
      typeof entry.revisit === 'string' && entry.revisit.length >= 10,
      `${id} 的 revisit 太短 —— 必须说清什么情况下回来复查，否则豁免永远留着`,
    );
  }
});

test('元数据兜底：声明的许可证**必须**能通过允许名单（兜底不是后门）', () => {
  // 兜底只是"补上漏掉的元数据"，判据一步都不放松。写错一个字的后果是：
  // 一个真不合格的许可证借"兜底"的名义进了产物，而且没人会注意到。
  for (const [id, entry] of METADATA_OVERRIDES) {
    assert.equal(
      allows(entry.license),
      true,
      `${id} 的兜底许可证 ${entry.license} 不在允许名单里 —— 兜底只能补元数据，不能当豁免用`,
    );
  }
});

test('具名豁免：声明的许可证**必须不能**通过允许名单（否则这条豁免是多余的）', () => {
  // 与上一条**反向**。一条"其实已经允许"的豁免留着，下次这个包换了许可证时
  // 门禁会照旧放行 —— 那就是"白名单开始腐烂"的形态。
  for (const [id, entry] of EXEMPTIONS) {
    assert.equal(
      allows(entry.license),
      false,
      `${id} 的许可证 ${entry.license} 已经在允许名单里了 —— 删掉这条豁免`,
    );
  }
});

test('端到端：没声明许可证的包走元数据兜底后退出 0，且输出里看得见放行了什么', () => {
  const [id] = METADATA_OVERRIDES.keys();
  const name = id.slice(0, id.lastIndexOf('@'));
  const file = reportWith({ Unknown: [{ name, versions: [id.slice(id.lastIndexOf('@') + 1)] }] });

  const log = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(' '));
  try {
    assert.equal(main([file]), 0, '兜底没生效 —— 包照旧被当成 Unknown 拦下');
  } finally {
    console.log = log;
  }

  // 放行了什么必须每次跑都看得见 —— 一份只在出事时才被翻出来的豁免清单，
  // 等于一份没人复核的清单。
  assert.ok(
    lines.some((line) => line.includes(id)),
    `输出里没提兜底了哪个包：\n${lines.join('\n')}`,
  );
});

test('端到端：具名豁免的包退出 0，且「为什么修不了」会打出来', () => {
  const [id, entry] = EXEMPTIONS.entries().next().value;
  const name = id.slice(0, id.lastIndexOf('@'));
  const file = reportWith({
    [entry.license]: [{ name, versions: [id.slice(id.lastIndexOf('@') + 1)] }],
  });

  const log = console.log;
  const lines = [];
  console.log = (...args) => lines.push(args.join(' '));
  try {
    assert.equal(main([file]), 0, '豁免没生效');
  } finally {
    console.log = log;
  }

  const output = lines.join('\n');
  assert.ok(output.includes(id), `输出里没提豁免了哪个包：\n${output}`);
  // 理由与复查条件都要打出来 —— 那是"这份豁免需要被复核"的唯一提示。
  assert.ok(output.includes(entry.revisit), `输出里没打复查条件：\n${output}`);
});

test('端到端：多版本包里只有兜底表里那个版本被放行，另一个照旧拦下', () => {
  // 实测踩过：一个包在树里可能有多个版本（`internmap@1.0.1,2.0.3`）。如果实现里
  // 拿 `versions.join(',')` 拼成一个字符串去查表，多版本的**永远查不中**——
  // 表现是"豁免写了但门禁照旧红"，而人会去怀疑表写错了。
  const [id] = METADATA_OVERRIDES.keys();
  const name = id.slice(0, id.lastIndexOf('@'));
  const covered = id.slice(id.lastIndexOf('@') + 1);
  const file = reportWith({ Unknown: [{ name, versions: [covered, '99.99.99'] }] });

  const error = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.equal(main([file]), 1, '另一个版本不该被顺带放行');
  } finally {
    console.error = error;
  }

  assert.ok(
    errors.some((line) => line.includes('99.99.99')),
    `没点名是哪个版本被拦下：\n${errors.join('\n')}`,
  );
  assert.equal(
    errors.some((line) => line.includes(covered)),
    false,
    '被兜底的那个版本不该出现在错误里',
  );
});

test('端到端：一组本来就被允许、却出现在豁免表里 → 红（多余的豁免）', () => {
  const [id, entry] = EXEMPTIONS.entries().next().value;
  const name = id.slice(0, id.lastIndexOf('@'));
  const version = id.slice(id.lastIndexOf('@') + 1);

  // 把这个包**改报成允许的许可证**：豁免表里那条就成了多余的。
  const file = reportWith({ MIT: [{ name, versions: [version] }] });

  const error = console.error;
  console.error = () => {};
  try {
    assert.equal(main([file]), 1, `${entry.license} 的豁免在这组里是多余的，必须红`);
  } finally {
    console.error = error;
  }
});

test('端到端：兜底表里写了不在允许名单里的许可证 → 红（配置错，不是依赖不合格）', () => {
  // 直接把表改坏，看门禁认不认。`METADATA_OVERRIDES` 是导出的 Map，
  // 改完必须还原 —— 否则后面的用例会跟着红，而红的原因与它们无关。
  const [id] = METADATA_OVERRIDES.keys();
  const name = id.slice(0, id.lastIndexOf('@'));
  const version = id.slice(id.lastIndexOf('@') + 1);
  const original = METADATA_OVERRIDES.get(id);

  const error = console.error;
  console.error = () => {};
  try {
    METADATA_OVERRIDES.set(id, { ...original, license: 'GPL-3.0-only' });
    const file = reportWith({ Unknown: [{ name, versions: [version] }] });
    assert.equal(main([file]), 1, '兜底表里写了个不允许的许可证，门禁必须红');
  } finally {
    METADATA_OVERRIDES.set(id, original);
    console.error = error;
  }
});

test('端到端：豁免表里写了**已经允许**的许可证 → 红（豁免过期，不是依赖不合格）', () => {
  // 与上一条**镜像**：那条把兜底表改坏（兜底写了不允许的），这条把豁免表改坏
  // （豁免写了允许的）。两道守卫的方向相反，所以**两条都得有用例**。
  //
  // ⚠️ 上面那条"具名豁免：声明的许可证**必须不能**通过允许名单"验的是**表数据**
  // （遍历 `EXEMPTIONS` 逐个断言），它**验不到** `main()` 里那道守卫 ——
  // T8d 的突变验证实测过：把 `if (satisfies(parse(tokenize(exemption.license), …)))`
  // 改成 `if (false)` 时**一条用例都不红**。判据落在表上，守卫自己就没有牙。
  const [id, entry] = EXEMPTIONS.entries().next().value;
  const name = id.slice(0, id.lastIndexOf('@'));
  const version = id.slice(id.lastIndexOf('@') + 1);
  const original = EXEMPTIONS.get(id);

  const error = console.error;
  console.error = () => {};
  try {
    // 豁免改报成 MIT（在允许名单里）⇒ 这条豁免已经多余了。
    EXEMPTIONS.set(id, { ...entry, license: 'MIT' });
    // ⚠️ 清单里这一组必须是**不被允许**的许可证（`entry.license` = EPL-2.0）——
    // 那样代码才会走到"逐包查豁免"那一支。报成 MIT 的话走的是"多余的豁免"
    // 那条分支（另一条用例），两条守卫会混成一条。
    const file = reportWith({ [entry.license]: [{ name, versions: [version] }] });
    assert.equal(main([file]), 1, `${entry.license} 的豁免改报成 MIT 之后必须红`);
  } finally {
    EXEMPTIONS.set(id, original);
    console.error = error;
  }
});

