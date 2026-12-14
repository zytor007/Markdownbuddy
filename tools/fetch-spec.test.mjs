/**
 * CommonMark 语料门禁（`tools/fetch-spec.mjs`）的测试。
 *
 * ## 为什么这个脚本值得有自己的测试
 *
 * 它是 **CI 门禁**（`pnpm spec:check`，在 `ci.yml` 里是独立一步），而门禁的
 * 失败路径平时根本跑不到：语料是好的，所以 `--check` 永远走成功分支。
 * 判据一旦写反，结果不是"红"而是**永远绿** —— 门禁还在、状态还是绿的、
 * 什么都没验。姊妹门禁 `gen-gfm-spec.mjs` 正是在这个前提下被补上测试的。
 *
 * ## 动手前它有三个"没法测"的地方
 *
 * 1. `fail()` 是 `console.error` + `process.exit(1)` —— 只会 `exit` 的分支在单测里
 *    无从验证，而"哈希比对"恰恰是最该验证的那一条。现在抛 `SpecError`，
 *    退出码由 `main()` 收口。
 * 2. 顶层直接分派 CLI，`import` 它就会跑 CLI —— 核心逻辑一条都测不了。
 *    现在挡在 `invokedDirectly()` 后面。
 * 3. `fetch` 与落盘写死在一起，"HTTP 失败"这类分支只能靠真断网来触发。
 *    现在拆成 `fetchCorpus` / `writeCorpus`，各自可注入替身。
 *
 * ## 三块分开测
 *
 * 1. `verifyCorpusBytes` —— 四道判据（哈希 / 可解析 / 顶层是数组 / 用例数）。
 *    其中"哈希大小写"这条**曾经只归一化了一边**：注释承诺"避免十六进制大小写
 *    差异造成的假红"，而锁定量写成大写照样假红。
 * 2. `fetchCorpus` / `writeCorpus` —— 下载失败的三条分支，以及"写进磁盘的到底
 *    是不是原样字节"。后者是真事故类型：顺手 `JSON.stringify` 一下，文件照样
 *    能跑测试，只是哈希基准换了，而这个改动在 diff 里根本看不出来。
 * 3. `main` / `runCli` —— 输出与退出码的收口。这一段单独存在是因为：
 *    真 CLI 上"校验通过"与"根本没校验、直接报成功"的输出**长得一模一样**
 *    （都是那行 ✓ 与退出 0），只有把依赖注入进去才分得开。
 * 4. 真 CLI（子进程）—— 脚本里那个"是不是被直接运行"的判断判错了会**静默空转
 *    并退出 0**，所以既要跑真 CLI 断言它的**输出**（只断言退出码不够，空转的
 *    退出码也是 0），也要实证"被 `import` 时不触发 CLI"。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkCorpus,
  digest,
  EXPECTED_COUNT,
  EXPECTED_SHA256,
  fetchCorpus,
  invokedDirectly,
  main,
  runCli,
  SPEC_PATH,
  SPEC_URL,
  SpecError,
  verifyCorpusBytes,
  writeCorpus,
} from './fetch-spec.mjs';

const HERE = new URL('.', import.meta.url);

/** 已知的 sha256 向量 —— 期望值必须来自外部，不能拿被测代码算出来再比对。 */
const SHA256_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function cli(...args) {
  // 必须走 `fileURLToPath`，不能用 `URL.pathname`：仓库路径可能含有非 ASCII 字符
  // （例如 `示例`），`.pathname` 会给出百分号转义过的 `%E7%A4%BA%E4%BE%8B`，
  // 于是 node 找不到文件、退出 1。这是实测踩过的。
  const script = fileURLToPath(new URL('fetch-spec.mjs', HERE));
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

/** 取回同步调用抛出的错误；没抛就判定失败。 */
function captureError(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  assert.fail('期望抛错，但没有抛');
}

/** 同上，异步版。 */
async function captureRejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('期望拒绝，但没有拒绝');
}

/** 临时接管 console.log / console.error，把输出收进返回值。 */
async function captureOutput(fn) {
  const out = [];
  const errors = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args) => out.push(args.join(' '));
  console.error = (...args) => errors.push(args.join(' '));
  try {
    return { value: await fn(), stdout: out.join('\n'), stderr: errors.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

/** 造一份自洽的小语料：字节、条数、哈希三者一致。 */
function corpusOf(examples) {
  const text = JSON.stringify(examples);
  const bytes = Buffer.from(text, 'utf8');
  return { text, bytes, sha256: digest(bytes), count: examples.length };
}

/** 替身 fetch：只报告状态与正文，并记录被请求的 URL。 */
function fakeFetch({ status = 200, statusText = 'OK', body = '' } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText,
      text: async () => body,
    };
  };
  return { impl, calls };
}

// ---------------------------------------------------------------------------
// digest：期望值用已知向量，不用被测代码自证
// ---------------------------------------------------------------------------

test('digest 对空输入给出已知向量', () => {
  assert.equal(digest(Buffer.from('')), SHA256_EMPTY);
});

test('digest 对 abc 给出已知向量', () => {
  assert.equal(digest(Buffer.from('abc')), SHA256_ABC);
});

// ⚠️ 下面这条守的是"输出形状"与"字符串 / Buffer 同源"，**不是**大小写：
// `digest('hex')` 本来就只输出小写，把结尾的 `.toLowerCase()` 删掉也不会有任何
// 测试红（突变验证实测过，那是一条等价突变）。大小写的守护在 `normalizeHex`
// 那一侧 —— 见下面"锁定量写成大写也能通过"。别把这条当成大小写的保险。
test('digest 输出小写十六进制，且字符串与等值 Buffer 结果一致', () => {
  const bytes = Buffer.from('中英混排 mixed content', 'utf8');

  assert.match(digest(bytes), /^[0-9a-f]{64}$/);
  assert.equal(digest(bytes), digest('中英混排 mixed content'));
});

// ---------------------------------------------------------------------------
// verifyCorpusBytes：四道判据
// ---------------------------------------------------------------------------

test('语料合法且哈希正确时，返回条数与哈希', () => {
  const { bytes, sha256, count } = corpusOf([{ example: 1 }, { example: 2 }]);

  const result = verifyCorpusBytes(bytes, { expectedSha256: sha256, expectedCount: count });

  assert.equal(result.count, 2);
  assert.equal(result.sha256, sha256);
});

test('哈希不符时抛 SpecError，并同时给出期望值、实际值与文件路径', () => {
  const { bytes } = corpusOf([{ example: 1 }]);

  const error = captureError(() =>
    verifyCorpusBytes(bytes, {
      expectedSha256: 'ab'.repeat(32),
      expectedCount: 1,
      path: '/x/spec.json',
    }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不一致/);
  assert.equal(error.message.includes('ab'.repeat(4)), true, '应带上期望值');
  assert.match(error.message, /\/x\/spec\.json/);
  // 实际值也要印出来，否则拿到报错也不知道该把锁定量改成什么。
  assert.equal(new RegExp(`实际 ([0-9a-f]{64})`).test(error.message), true);
});

test('锁定量写成大写也能通过 —— 归一化必须两侧都做', () => {
  const { bytes, sha256, count } = corpusOf([{ example: 1 }]);

  // 只归一化"实际值"一侧的话，这一条会假红，而报错信息却说"哈希不一致"，
  // 指向一个根本不存在的问题。
  const result = verifyCorpusBytes(bytes, {
    expectedSha256: sha256.toUpperCase(),
    expectedCount: count,
  });

  assert.equal(result.sha256, sha256);
});

test('哈希对得上但顶层不是数组时，指出问题在锁定量', () => {
  const bytes = Buffer.from('{"spec":"not an array"}', 'utf8');

  const error = captureError(() =>
    verifyCorpusBytes(bytes, { expectedSha256: digest(bytes), expectedCount: null }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /顶层不是数组/);
});

test('哈希对得上但不是合法 JSON 时抛 SpecError，而不是裸 SyntaxError', () => {
  // 截断的 JSON：`[` 开了数组却没闭合。
  const bytes = Buffer.from('[{"example":1},', 'utf8');

  const error = captureError(() =>
    verifyCorpusBytes(bytes, { expectedSha256: digest(bytes), expectedCount: null }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不是合法 JSON/);
});

test('条数与锁定量不符时抛 SpecError，并把两个数都印出来', () => {
  const { bytes, sha256 } = corpusOf([{ example: 1 }, { example: 2 }]);

  const error = captureError(() =>
    verifyCorpusBytes(bytes, { expectedSha256: sha256, expectedCount: 652 }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不是 652/);
  assert.match(error.message, /而是 2/);
  // 报错要告诉人下一步做什么：改锁定量，还是查锁定量被改错了。
  assert.match(error.message, /EXPECTED_COUNT/);
});

test('条数多出来同样报错 —— 是精确相等，不是"够多就行"', () => {
  // 少了要报错是显然的；"多了也报错"才是"精确相等"与"少于 N 就报错"的分界。
  // 少了它，判据被改成 `<` 也不会有任何测试红。
  const many = Array.from({ length: 700 }, (_, index) => ({ example: index + 1 }));
  const { bytes, sha256 } = corpusOf(many);

  const error = captureError(() =>
    verifyCorpusBytes(bytes, { expectedSha256: sha256, expectedCount: 652 }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不是 652/);
  assert.match(error.message, /而是 700/);
});

test('expectedCount 传 null 时跳过计数检查', () => {
  const { bytes, sha256, count } = corpusOf([{ a: 1 }, { b: 2 }, { c: 3 }]);

  assert.equal(verifyCorpusBytes(bytes, { expectedSha256: sha256, expectedCount: null }).count, count);
});

// ---------------------------------------------------------------------------
// checkCorpus：读本地语料
// ---------------------------------------------------------------------------

test('真实语料通过校验，且条数等于 EXPECTED_COUNT', () => {
  const { count, sha256 } = checkCorpus();

  assert.equal(sha256, EXPECTED_SHA256);
  assert.equal(count, EXPECTED_COUNT);

  // 交叉验证：直接读文件自己算一遍，不靠脚本自证。
  assert.equal(digest(readFileSync(SPEC_PATH)), EXPECTED_SHA256);
});

test('语料缺失时提示怎么取回', () => {
  const error = captureError(() => checkCorpus({ path: join(tmpdir(), 'mb-不存在的语料.json') }));

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /语料缺失/);
  assert.match(error.message, /--update/);
});

test('语料被改动一个字节就红', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'mb-fetch-spec-')), 'spec.json');
  // 末尾多一个空格：JSON 依然合法、依然能解析出 652 条 —— 只有哈希会动。
  // 这正是"有人顺手格式化了一下 JSON"那类事故的最小形态。
  writeFileSync(path, Buffer.concat([readFileSync(SPEC_PATH), Buffer.from(' ')]));

  const error = captureError(() => checkCorpus({ path }));

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不一致/);
});

// ---------------------------------------------------------------------------
// fetchCorpus：下载失败的分支（用替身，不碰网络）
// ---------------------------------------------------------------------------

test('下载成功时返回原文与条数，且请求的正是 SPEC_URL', async () => {
  const body = JSON.stringify([{ example: 1 }, { example: 2 }]);
  const { impl, calls } = fakeFetch({ body });

  const result = await fetchCorpus({ fetchImpl: impl });

  assert.equal(result.text, body);
  assert.equal(result.count, 2);
  assert.deepEqual(calls, [SPEC_URL]);
});

test('HTTP 失败时抛 SpecError，并带上状态码与 URL', async () => {
  const { impl } = fakeFetch({ status: 500, statusText: 'Internal Server Error' });

  const error = await captureRejection(fetchCorpus({ fetchImpl: impl }));

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /HTTP 500/);
  assert.match(error.message, /Internal Server Error/);
  assert.match(error.message, new RegExp(SPEC_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('下载到合法 JSON 但不是数组时拒绝写入', async () => {
  const { impl } = fakeFetch({ body: '{"spec":"not an array"}' });

  const error = await captureRejection(fetchCorpus({ fetchImpl: impl }));

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不是用例数组/);
  assert.match(error.message, /拒绝写入/);
});

test('下载到非法 JSON 时拒绝写入，并带上解析器的报错', async () => {
  const { impl } = fakeFetch({ body: '[{"example": 1},' });

  const error = await captureRejection(fetchCorpus({ fetchImpl: impl }));

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
  assert.match(error.message, /不是合法 JSON/);
});

// ---------------------------------------------------------------------------
// writeCorpus：落盘必须是原样字节 + 回读取哈希
// ---------------------------------------------------------------------------

test('落盘的是原样字节，不做任何重排', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'mb-fetch-spec-')), 'spec.json');
  // 刻意用"一旦被 JSON.stringify 就会变样"的排版。
  const text = '[\n{  "example" : 1 , "section" : "a"  }\n]\n';

  const { sha256 } = writeCorpus(text, { path });

  assert.equal(readFileSync(path, 'utf8'), text);
  // 打印出去的哈希必须是**磁盘上那一份**的哈希 —— 之后 `--check` 读到的就是它。
  assert.equal(sha256, digest(readFileSync(path)));
});

test('matches 反映打印出去的哈希是否等于锁定量，且锁定量大小写不敏感', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'mb-fetch-spec-')), 'spec.json');
  const text = '[{"example":1}]';
  const sha256 = digest(Buffer.from(text, 'utf8'));

  assert.equal(writeCorpus(text, { path }).matches, false, '与真锁定量不同，应当为 false');
  assert.equal(writeCorpus(text, { path, expectedSha256: sha256 }).matches, true);
  assert.equal(writeCorpus(text, { path, expectedSha256: sha256.toUpperCase() }).matches, true);
});

// ---------------------------------------------------------------------------
// main / runCli：输出与退出码的收口
// ---------------------------------------------------------------------------

test('--check 把校验结果打印出来，而不是把话写死', async () => {
  // 存在的理由：真 CLI 上"校验通过"与"什么都没校验"的输出一模一样 ——
  // 都是那行 ✓、都是退出 0。把 check 换成返回 7 条的替身，才分得开。
  const { value, stdout } = await captureOutput(() =>
    main(['--check'], { check: () => ({ count: 7, sha256: 'x' }) }),
  );

  assert.equal(value, 0);
  assert.match(stdout, /7 个用例/);
});

test('--check 校验失败时，SpecError 一路传出去而不是变成成功', async () => {
  const error = await captureRejection(
    main(['--check'], {
      check: () => {
        throw new SpecError('语料不见了');
      },
    }),
  );

  assert.ok(error instanceof SpecError, `实际抛的是 ${error?.constructor?.name}`);
});

test('runCli 把 SpecError 收敛成退出码 1，并把原因打出来', async () => {
  const { value, stderr } = await captureOutput(() =>
    runCli(['--check'], {
      check: () => {
        throw new SpecError('语料不见了');
      },
    }),
  );

  assert.equal(value, 1);
  assert.match(stderr, /语料不见了/);
});

test('runCli 不吞非 SpecError —— 那是脚本自己坏了，不是产物不合格', async () => {
  // 吞掉它会让"我们没看成"伪装成"产物是坏的"，而两者的修复方向完全相反。
  const error = await captureRejection(
    runCli(['--check'], {
      check: () => {
        throw new TypeError('拼错了');
      },
    }),
  );

  assert.ok(error instanceof TypeError, `实际抛的是 ${error?.constructor?.name}`);
});

test('runCli 对用法错返回 2', async () => {
  const { value, stderr } = await captureOutput(() => runCli([]));

  assert.equal(value, 2);
  assert.match(stderr, /用法/);
});

test('--update 落盘后哈希与锁定量不一致时，提醒同步更新', async () => {
  const { value, stdout } = await captureOutput(() =>
    main(['--update'], {
      download: async () => ({ text: '[]', count: 0 }),
      write: () => ({ sha256: 'a'.repeat(64), matches: false }),
    }),
  );

  assert.equal(value, 0);
  assert.match(stdout, /已写入 0 个用例/);
  assert.equal(stdout.includes('a'.repeat(64)), true, '应打印磁盘上那一份的哈希');
  assert.match(stdout, /请同步更新它/);
});

test('--update 哈希与锁定量一致时不打印那条提醒', async () => {
  const { stdout } = await captureOutput(() =>
    main(['--update'], {
      download: async () => ({ text: '[]', count: 0 }),
      write: () => ({ sha256: EXPECTED_SHA256, matches: true }),
    }),
  );

  assert.doesNotMatch(stdout, /请同步更新它/);
});

// ---------------------------------------------------------------------------
// 真 CLI：判断"是不是被直接运行"的那道闸门
// ---------------------------------------------------------------------------

test('--check 真的跑起来了，并退出 0', () => {
  const result = cli('--check');

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  // 断言输出而不仅是退出码：空转的门禁退出码也是 0。
  assert.match(result.stdout, /CommonMark 语料 652 个用例/);
  assert.match(result.stdout, /sha256 与锁定值一致/);
});

test('不带参数退出 2（用法错），而不是静默成功', () => {
  const result = cli();

  assert.equal(result.status, 2);
  assert.match(result.stderr, /用法/);
});

test('未知参数退出 2', () => {
  const result = cli('--bogus');

  assert.equal(result.status, 2);
  assert.match(result.stderr, /用法/);
});

test('被 import 时不触发 CLI（子进程实证）', () => {
  // 只断言 `invokedDirectly()` 的返回值是没用的 —— 它坏成"永远 true"时，
  // import 会立刻打印用法并退出 2，而进程内的断言照样全绿。所以开一个子进程，
  // 让"import 一下"这件事自己说话。
  const script = fileURLToPath(new URL('fetch-spec.mjs', HERE));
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

test('invokedDirectly 在测试进程里为 false', () => {
  assert.equal(invokedDirectly(), false);
});
