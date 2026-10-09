/**
 * 结构对照矩阵生成器的测试。
 *
 * ## 为什么这个脚本值得有自己的测试
 *
 * 它是**CI 门禁**（`pnpm test:tools` 里那一条），而门禁的失败路径平时根本跑不到：
 * 仓库里的文档是好的，所以"产物过期 / 产物缺失 / 文档措辞改了抠不出名单"
 * 这三条分支**一次都不会被走到**。判据写反了的结果不是"红"，而是**永远绿**
 * —— 那正是"最纯粹的假绿：门禁存在、状态是绿的、什么都没验"。
 *
 * ## 五块分开测
 *
 * 1. `parsePlanSentence` —— 需求原文的解析。它有三条抛错路径，每一条都对应
 *    一次"文档改了措辞"。三处都**抛**而不是回落到空值：回落到空值会让
 *    "覆盖度 0 / 0"看起来完全正常（名单是空的嘛），而判据会一路绿。
 * 2. `countCrossColumnTests` —— 跨列不变量的条数是**从判据文件里数出来的**，
 *    不是手抄的（工作约定 19）。数错了 = 文档里写着 12 条而实际 13 条。
 * 3. `buildMatrix` —— **确定性**与覆盖度。`--check` 之所以能当门禁，全看
 *    同一份输入两次拼出来的字节是不是相同；而"每一行都在文档里"是这张表的
 *    全部价值。
 * 4. `main` —— 退出码的三档（`0` / `1` / `2`），**包括两条平时跑不到的分支**：
 *    产物过期与产物缺失。为此 `main` 留了 `outputPath` 注入口，用例把产物
 *    落到临时目录里，绝不碰仓库里那份。
 * 5. 真 CLI —— 跑一遍 `--check`。脚本里那个 `invokedDirectly()` 判错了会
 *    **静默空转并退出 0**：退出码看不出来，所以必须连 stdout 一起断言。
 *    再加一条子进程实证：`import` 这个模块**不会**写文件。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { STRUCTURES } from '../apps/desktop/src/audit/structures.ts';
import {
  buildMatrix,
  countCrossColumnTests,
  INVARIANTS,
  invokedDirectly,
  main,
  MatrixError,
  OUTPUT,
  parsePlanSentence,
  readPlanSpec,
  TEST_FILE,
} from './gen-structure-matrix.mjs';

const HERE = new URL('.', import.meta.url);

/** 需求原文那一句的标准形状 —— 与 `docs/06` 里那句同构。 */
const GOOD_SENTENCE =
  '建立至少 20 个结构的对照矩阵：标题、段落、强调、链接；每个结构记录阅读、编辑、保存和导出结果。';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'mb-matrix-'));
}

/**
 * 把 `console.log` / `console.error` 抓下来。
 *
 * `main` 是**可以被单测直接调用**的（它收退出码、不 `process.exit`），
 * 所以它的失败信息只能这样断言。子进程那几条用例则直接看 `stdout` / `stderr`。
 */
function captureConsole(run) {
  const logged = [];
  const errored = [];
  const realLog = console.log;
  const realError = console.error;
  console.log = (...args) => logged.push(args.join(' '));
  console.error = (...args) => errored.push(args.join(' '));
  try {
    return { code: run(), logged: logged.join('\n'), errored: errored.join('\n') };
  } finally {
    console.log = realLog;
    console.error = realError;
  }
}

// ---------------------------------------------------------------------------
// 1. parsePlanSentence：三条抛错路径，每条都对应一次"文档改措辞"
// ---------------------------------------------------------------------------

test('正常的一句：抠出下限与点名名单', () => {
  const { minCount, planNames } = parsePlanSentence(GOOD_SENTENCE);

  assert.equal(minCount, 20);
  assert.deepEqual(planNames, ['标题', '段落', '强调', '链接']);
});

test('抠不到"至少 N 个结构"时抛，而不是把下限当成 0 静默放过', () => {
  // 回落成 NaN 会让文档里写"要求的条数下限 NaN"、而覆盖率那格算成 0/0 之外
  // 的怪值 —— 都不像是坏了。
  assert.throws(
    () => parsePlanSentence('建立**很多个**结构的对照矩阵：标题；每个结构记录……。'),
    (error) => {
      assert.ok(error instanceof MatrixError, '应当是脚本自己的错误类型');
      assert.match(error.message, /至少 N 个结构/);
      return true;
    },
  );
});

test('抠不到"对照矩阵：…；"点名名单时抛', () => {
  assert.throws(
    () => parsePlanSentence('建立至少 20 个结构的对照矩阵。每个结构记录阅读、编辑、保存和导出结果。'),
    (error) => {
      assert.ok(error instanceof MatrixError);
      assert.match(error.message, /点名名单/);
      return true;
    },
  );
});

test('点名名单里冒出空格项时抛（`对照矩阵：、标题；` 这种多打了一个顿号）', () => {
  // ⚠️ 为什么夹具不是 `对照矩阵：；`（看起来更"空"）：那个输入**走不到这条判据**
  // —— `[^；]+` 至少要一个非分号的字符，所以名单捕获直接失败、抛的是上一条
  // "抠不到名单"。真正能让 `planNames[0] === ''` 成立的输入是**名单里第一项是空的**。
  // 夹具要对着"那条判据真的会被走到"来造，否则断言恒真、假绿（工作约定 4）。
  assert.throws(
    () => parsePlanSentence('建立至少 20 个结构的对照矩阵：、标题；每个结构记录……。'),
    (error) => {
      assert.ok(error instanceof MatrixError);
      assert.match(error.message, /空的/);
      return true;
    },
  );
});

test('真正空的名单（`对照矩阵：；`）也不会溜过去', () => {
  // 同上那个输入走的是另一条路。两条路都红，但**红在的判据不同** ——
  // 这正是工作约定 25 要的"判据要能分开报"。
  assert.throws(
    () => parsePlanSentence('建立至少 20 个结构的对照矩阵：；每个结构记录……。'),
    (error) => {
      assert.ok(error instanceof MatrixError);
      assert.match(error.message, /点名名单/);
      return true;
    },
  );
});

test('readPlanSpec 在真实文档上跑通，且下限是 20', () => {
  // 这条同时守着"`docs/06` 里那一句别被改得抠不出来"。它一红，`--check` 之后的
  // 所有用例都会连带红 —— 而红的原因是需求原文，不是生成器。
  const { minCount, planNames } = readPlanSpec();

  assert.equal(minCount, 20);
  assert.ok(planNames.length >= 20, `点名名单只有 ${planNames.length} 个`);
});

test('readPlanSpec 找不到锚点时抛（文档被改名/改标题）', () => {
  const dir = tempDir();
  try {
    const docPath = join(dir, 'plan.md');
    writeFileSync(docPath, '# 一份没有那句话的文档\n\n随便写点。\n');

    assert.throws(() => readPlanSpec(docPath), (error) => {
      assert.ok(error instanceof MatrixError);
      assert.match(error.message, /找不到/);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. countCrossColumnTests：条数是从判据文件里数出来的
// ---------------------------------------------------------------------------

test('只数**行首**的 `test(`，缩进过的与注释里的不算', () => {
  const dir = tempDir();
  try {
    const filePath = join(dir, 'fake.test.ts');
    writeFileSync(
      filePath,
      [
        "import { test } from 'node:test';",
        "test('第一条', () => {});",
        "  test('缩进过的 —— 不算', () => {});",
        "// test('注释里的 —— 不算', () => {});",
        "test('第二条', () => {});",
        'test.main;',
        '',
      ].join('\n'),
    );

    assert.equal(countCrossColumnTests(filePath), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('真实判据文件里的条数与本表清单的条数相等', () => {
  // 这是生成器里那道 `if (INVARIANTS.length !== crossColumnCount) throw` 的
  // 前置条件。它单独成条，是为了让"不一致"红在这里、而不是红在 `--check`
  // 那种"产物过期"这种看不出原因的形态上。
  assert.equal(countCrossColumnTests(TEST_FILE), INVARIANTS.length);
});

// ---------------------------------------------------------------------------
// 3. buildMatrix：确定性与覆盖度
// ---------------------------------------------------------------------------

test('同一份输入两次拼出来的字节完全相同', () => {
  // `--check` 之所以能当门禁，全看这条。任何一处掺进了日期 / 随机 /
  // 未排序的对象键顺序，都会让 `--check` 变成"每次都说产物过期"。
  assert.equal(buildMatrix(), buildMatrix());
});

test('产物以单个换行收尾（否则 git diff 里会出现 "\\ No newline"）', () => {
  const markdown = buildMatrix();

  assert.ok(markdown.endsWith('\n'), '末尾要有换行');
  assert.ok(!markdown.endsWith('\n\n'), '只能有一个换行');
});

test('21 行结构**逐行**都在产物里（id 一个都不许漏）', () => {
  const markdown = buildMatrix();

  const missing = STRUCTURES.filter((row) => !markdown.includes(`\`${row.id}\``)).map((row) => row.id);
  assert.deepEqual(missing, [], `这些行没进文档：${missing.join(', ')}`);
});

test('未覆盖的真实机列一律写"未验证"，不写没量过的结论', () => {
  // 本仓的规矩：不许把 L1 写成 L3。逐行明细里每个结构都有一格"真实 WebView"。
  const markdown = buildMatrix();
  const markers = markdown.split('| 真实 WebView | **未验证** |').length - 1;

  assert.equal(markers, STRUCTURES.length, `"未验证"那一格应有 ${STRUCTURES.length} 个，实际 ${markers} 个`);
});

test('点名覆盖率那格算出来是满的（不手抄，是算的）', () => {
  const markdown = buildMatrix();
  const { planNames } = readPlanSpec();

  assert.match(markdown, new RegExp(`\\| 点名覆盖率 \\| ${planNames.length} / ${planNames.length} \\|`));
});

test('需求原文那一句被逐字引在文档里（改文档就能从产物里看出来）', () => {
  const markdown = buildMatrix();
  const { minCount, planNames } = readPlanSpec();

  assert.ok(markdown.includes(`建立**至少 ${minCount} 个结构**的对照矩阵：${planNames.join('、')}`));
});

test('文档里不出现"手抄"的条数：21 / 10 / 12 全部来自真源', () => {
  // 这条防的是"有人把数字写死进模板"。数字必须与真源一致，且真源一变
  // 产物立刻跟着变（由上面两条守着），所以这里只断言数字**在**文档里。
  const markdown = buildMatrix();

  assert.ok(markdown.includes(`${STRUCTURES.length} 行 × 5 列`));
  assert.ok(markdown.includes(`${INVARIANTS.length} 条跨列不变量`));
});

test('§5 表尾那句话里的条数是**产物自己两头取**比出来的，不是手抄的', () => {
  // 为什么要有这一条：`docs/06` 里曾经写着"七条已知语义分叉"—— 而那张表悄悄长到
  // 八行时**没有任何东西会红**（手抄的数不会跟着长）。现在这个数由生成器算，
  // 而且这里**从产物里两头各取一次**再比：一边是表尾那句话里的数，另一边是数出来的
  // 表格行数。⚠️ 断言里**不许**把 8 写进来 —— 写进来就又成了一个不会长的数字。
  const markdown = buildMatrix();

  const start = markdown.indexOf('## 5. 已知缺口');
  assert.notEqual(start, -1, '§5 的分节标题被改过 —— 这条判据的锚点没了');
  const end = markdown.indexOf('## 6.', start);
  assert.ok(end > start, '§5 与 §6 之间的分界没了');
  const section = markdown.slice(start, end);

  // 数据行长得像 `| 3 | 图表围栏在编辑态是代码块 | … |`。
  const rows = section.split('\n').filter((line) => /^\| \d+ \|/.test(line));
  assert.ok(rows.length > 0, '§5 的表格里一行数据都没数出来 —— 是行首格式变了，不是表空了');

  const claimed = /上面 \*\*(\d+)\*\* 条/.exec(section);
  assert.notEqual(claimed, null, '§5 表尾那句"上面 N 条"被删了 —— 删了就等于这个数回到手抄状态');
  assert.equal(
    Number(claimed?.[1]),
    rows.length,
    `表尾说 ${claimed?.[1]} 条，表里实际 ${rows.length} 行 —— 加/删缺口行时那句话没跟着走`,
  );
});

// ---------------------------------------------------------------------------
// 4. main：三档退出码，含两条平时跑不到的失败分支
// ---------------------------------------------------------------------------

test('不带参数退出 2（而不是当成 --check 静默放过）', () => {
  const result = captureConsole(() => main([]));

  assert.equal(result.code, 2);
  assert.match(result.errored, /用法/);
});

test('未知参数退出 2', () => {
  const result = captureConsole(() => main(['--bogus']));

  assert.equal(result.code, 2);
  assert.match(result.errored, /用法/);
});

test('--check 与 --write 同时给退出 2（不许一个悄悄赢）', () => {
  assert.equal(captureConsole(() => main(['--check', '--write'])).code, 2);
});

test('--write 落到**注入的**路径上，并用退出码 0 收口', () => {
  const dir = tempDir();
  try {
    const target = join(dir, 'matrix.md');

    const written = captureConsole(() => main(['--write'], { outputPath: target }));
    assert.equal(written.code, 0);
    assert.ok(readFileSync(target, 'utf8').startsWith('# 结构对照矩阵'));

    // 写完之后立刻 --check，应当是新鲜的 —— 这两步合起来才说明
    // "写"与"核对"用的是同一份字节，而不是各拼各的。
    assert.equal(captureConsole(() => main(['--check'], { outputPath: target })).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--check 撞上**不存在**的产物时退出 1，并说清怎么补救', () => {
  // 平时跑不到的分支之一。写成"找不到就退出 0"的话，门禁会在产物被误删后
  // 一路绿 —— 而这里正是唯一能发现它的地方。
  const dir = tempDir();
  try {
    const result = captureConsole(() =>
      main(['--check'], { outputPath: join(dir, '现在还不存在.md') }),
    );

    assert.equal(result.code, 1);
    assert.match(result.errored, /不存在/);
    assert.match(result.errored, /--write/, '要说清补救动作');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--check 撞上**过期**的产物时退出 1，并说清怎么补救', () => {
  // 平时跑不到的分支之二。这条守的是 `--check` 的**核心判据**：
  // 字节不等就要红。写成"只要文件在就通过"的话，这条门禁就成了摆设。
  const dir = tempDir();
  try {
    const target = join(dir, '过期的.md');
    writeFileSync(target, '# 结构对照矩阵\n\n（这是一份过期的产物）\n');

    const result = captureConsole(() => main(['--check'], { outputPath: target }));

    assert.equal(result.code, 1);
    assert.match(result.errored, /已过期/);
    assert.match(result.errored, /--write/, '要说清补救动作');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--check 通过时把条数打进 stdout（否则"空转"看不出来）', () => {
  const result = captureConsole(() => main(['--check']));

  assert.equal(result.code, 0);
  assert.match(result.logged, /最新的/);
  assert.match(result.logged, new RegExp(`${STRUCTURES.length} 行`));
  assert.match(result.logged, new RegExp(`${INVARIANTS.length} 条跨列不变量`));
});

test('真源解析失败时退出 1（不是 2、不是崩栈）', () => {
  // `MatrixError` 要收口成退出码 1；别的异常才该往上抛。
  const result = captureConsole(() =>
    main(['--check'], {
      build: () => {
        throw new MatrixError('文档里抠不到那一句');
      },
    }),
  );

  assert.equal(result.code, 1);
  assert.match(result.errored, /抠不到/);
});

test('非 MatrixError 的异常直接往上抛（不许被吞成退出码 1）', () => {
  // 真源里一个 TypeError 被吞成"退出码 1 + 一句看不懂的话"，比崩栈更难查。
  assert.throws(
    () =>
      captureConsole(() =>
        main(['--check'], {
          build: () => {
            throw new TypeError('真源炸了');
          },
        }),
      ),
    TypeError,
  );
});

// ---------------------------------------------------------------------------
// 5. 真 CLI：证明"只在直接运行时才跑"的判断没有把门禁变成空转
//
// ⚠️ 这里**故意只开两个子进程**。子进程的代价不是 CPU，而是**模块加载**：
// 这个脚本 import 了 md-render / md-editor / md-export 三条链（几百个文件），
// 本机（页缓存吃紧）实测**一次启动约 14 秒**，而 `buildMatrix()` 本身只要 134 ms。
// 所以凡是**不需要真进程**的路径（用法错那三条）一律用进程内的 `main()` 断言 ——
// 它们走的是同一份代码，多开一个进程只是把同一条判据再验一遍。
//
// 真正**非开进程不可**的只有两件：
//   * `--check` 被直接执行 —— 守的是 `invokedDirectly()` 会不会把门禁变成空转；
//   * 被 `import` 时不执行 CLI、不改写产物 —— 守的是 import 的副作用。
// 这两条都无法在进程内验证：进程内跑的时候，`import` 早就发生过了。
// ---------------------------------------------------------------------------

function cli(...args) {
  // 必须走 `fileURLToPath`，不能用 `URL.pathname`：仓库路径里有非 ASCII 字符
  // （`2026无限玩家`），`.pathname` 会给出百分号转义过的路径，于是 node
  // 找不到文件、退出 1 —— 而"红"的原因是测试自己拼错了路径。
  const script = fileURLToPath(new URL('gen-structure-matrix.mjs', HERE));
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('--check 真的跑起来了，并退出 0', () => {
  const result = cli('--check');

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.equal(result.stderr, '');
  // 断言输出：`invokedDirectly()` 一旦判错，脚本就会**什么都不做并退出 0**
  // —— 那样这条门禁成了空转，而退出码看不出来。
  assert.match(result.stdout, /结构对照矩阵是最新的/);
  assert.match(result.stdout, /21 行/);
  assert.match(result.stdout, new RegExp(`${INVARIANTS.length} 条跨列不变量`));
});

test('被 import 时不触发 CLI、也不改写产物（子进程实证）', () => {
  // 只断言 `invokedDirectly()` 的返回值是没用的 —— 它坏成"永远 true"时，
  // import 会立刻执行 CLI 并打印"用法"，而进程内的断言照样全绿。
  // 所以开一个子进程，让"import 一下"这件事自己说话，并核对产物字节与 mtime 都没动。
  //
  // ⚠️ **探针必须是一个脚本文件，不能用 `node -e`**（实测踩过）：
  // `invokedDirectly()` 的第一句是 `if (entry === undefined) return false;`
  // —— 而 `node -e` 下 `process.argv` 只有 `[execPath]`，`argv[1]` 是 `undefined`
  // ⇒ 它在**真正那句比较之前**就返回了。于是"把比较改成恒真"这种突变**照样绿**，
  // 用例看起来有牙、其实只盖住了前半截。写成文件之后 `argv[1]` 有值、且**不等于**
  // 本脚本的路径，那句比较才真的被走到。
  // 探针顺带把 `argv[1]` 打出来，让"区分条件真的造出来了"这件事本身可断言
  // （工作约定 4：夹具要先自检）。
  const before = readFileSync(OUTPUT);
  const beforeStat = statSync(OUTPUT);
  const dir = tempDir();
  try {
    const script = join(dir, 'import-probe.mjs');
    const target = fileURLToPath(new URL('gen-structure-matrix.mjs', HERE));
    writeFileSync(
      script,
      `import { pathToFileURL } from 'node:url';\n` +
        `await import(pathToFileURL(${JSON.stringify(target)}).href);\n` +
        `console.log('IMPORTED', process.argv[1]);\n`,
    );

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    assert.equal(result.status, 0, `stderr: ${result.stderr}`);
    assert.equal(result.stderr, '');
    // 夹具自检 + 主断言：只有 IMPORTED 一行，且那一行里的 `argv[1]` 是探针自己。
    assert.equal(result.stdout, `IMPORTED ${script}\n`);
    assert.deepEqual(readFileSync(OUTPUT), before, 'import 改写了产物');
    assert.equal(statSync(OUTPUT).mtimeMs, beforeStat.mtimeMs, 'import 动了产物的 mtime');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invokedDirectly 在测试进程里为 false', () => {
  assert.equal(invokedDirectly(), false);
});
