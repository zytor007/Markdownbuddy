#!/usr/bin/env node
/**
 * 取回 / 校验 CommonMark 官方 spec 语料。
 *
 *     node tools/fetch-spec.mjs --check     # 只校验本地语料的 sha256（CI 用）
 *     node tools/fetch-spec.mjs --update    # 重新下载并覆盖，然后打印新 sha256
 *
 * ## 为什么语料要提交进仓库，而不是测试时下载
 *
 * 一个正确性门禁不该依赖网络。测试时下载的话：CI 断网 → 门禁红；
 * 上游偷偷改了 spec.json → 我们的"100% 通过"悄悄变成 90%，而没人知道为什么。
 * 提交进仓库 + sha256 锁定，把这两件事一起解决。
 *
 * ## 为什么 `--check` 值得单独存在
 *
 * 语料是**生成物之外的另一类输入**：它不被任何脚本改写，但会被"有人顺手格式化
 * 了一下 JSON"毁掉 —— 而 JSON 一旦被重排，测试**照样能跑**，只是比较的基准
 * 换了。这和往返语料 `--force` 被改行尾是同一类问题：不报错，但门禁废了。
 * 所以 CI 里跑 `--check`。
 *
 * ## 不引第三方依赖
 *
 * 同上：这个脚本守的东西必须一眼能读懂。下载用 `fetch`（Node 18+ 内置），
 * 哈希用 `node:crypto`。
 *
 * ## 结构：判据可被 `import` 来测
 *
 * 这个脚本的**失败路径平时永远跑不到**（语料是好的），而门禁的判据写反了的
 * 结果不是"红"而是**永远绿**。所以判据一律**抛 `SpecError` 而不是 `process.exit`**
 * —— 只会 `exit` 的分支在单测里无从验证，而它正是最该验证的那一条；退出码由
 * 最底下的 `main()` 统一收口。CLI 分派挡在 `invokedDirectly()` 后面，
 * `import` 本模块不会触发它。
 */

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SPEC_URL = 'https://spec.commonmark.org/0.31.2/spec.json';
export const SPEC_PATH = fileURLToPath(
  new URL('../packages/md-render/spec/commonmark-0.31.2.json', import.meta.url),
);

/**
 * 语料的 sha256。
 *
 * 换了 URL 或上游发了新版，这个值必须**跟着一起改**，而不是让 `--check` 去
 * 迁就。改它的动作应当是一次有意识的升级：重跑一致性测试、看新用例是否
 * 暴露了新的失配、再更新 `spec.test.ts` 里的用例总数。
 */
export const EXPECTED_SHA256 = 'd431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20';

/**
 * 用例数。
 *
 * 哈希对上时它必然也对 —— 所以它防的不是"语料坏了"，而是**"锁定量本身被改错了"**：
 * 把一份截断的语料连同它的哈希一起写进锁，哈希检查会一路放行。这条闸门在 CI 里
 * 是**独立一步**（跑在 md-render 测试之前），所以它得自己站得住，不能只靠
 * `spec.test.ts` 里的计数。
 */
export const EXPECTED_COUNT = 652;

/**
 * 判据失败。**抛，不要 `process.exit`** —— 退出码由 `main()` 收口。
 */
export class SpecError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpecError';
  }
}

/**
 * 比对用的摘要。
 *
 * `digest('hex')` 本身就只输出小写，所以结尾那个 `.toLowerCase()` 是双保险
 * （突变验证确认过：删掉它不会有任何测试红，因为它本来就改不动结果）。
 * 真正需要归一化的是**期望值那一侧** —— 见 `normalizeHex`：锁定量是人手写进
 * 源码的，完全可能被写成大写，而只归一化一侧等于把"大小写不敏感"只做了一半。
 */
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex').toLowerCase();

function ok(message) {
  console.log(`\x1b[32m✓\x1b[0m ${message}`);
}

/** 归一化一侧的期望值。**两侧都要过它** —— 只归一化实际值的话，"大小写不敏感"
 *  就只做了一半：锁定量写成大写照样假红，而报错信息会说"哈希不一致"。 */
const normalizeHex = (value) => String(value).toLowerCase();

/**
 * 校验语料字节：哈希 → 解析 → 顶层是数组 → 用例数。
 *
 * 先比哈希再看内容 —— 顺序是刻意的：哈希不对说明"这不是我们锁定的那份"，
 * 此时再去解析它、报告"用例数量不对"只会给出一个误导性的方向。
 *
 * @returns {{ count: number, sha256: string }}
 */
export function verifyCorpusBytes(
  bytes,
  { expectedSha256 = EXPECTED_SHA256, expectedCount = EXPECTED_COUNT, path = SPEC_PATH } = {},
) {
  const actual = digest(bytes);
  const wanted = normalizeHex(expectedSha256);
  if (actual !== wanted) {
    throw new SpecError(
      `语料与锁定的哈希不一致：\n` +
        `  期望 ${wanted}\n` +
        `  实际 ${actual}\n` +
        `  文件 ${path}\n` +
        '  如果是有意升级语料，请同步更新脚本里的 EXPECTED_SHA256、' +
        '以及 spec.test.ts 里的用例总数与跳过数。',
    );
  }

  // 哈希对上了再解析。走到这里能解析失败，说明锁定值本身就是错的。
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new SpecError(
      `语料不是合法 JSON —— 锁定的哈希对应的不是 spec.json：${error.message}\n  文件 ${path}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new SpecError(`语料顶层不是数组 —— 锁定的哈希对应的不是 spec.json。\n  文件 ${path}`);
  }
  if (expectedCount !== null && parsed.length !== expectedCount) {
    throw new SpecError(
      `语料用例数不是 ${expectedCount} 而是 ${parsed.length}。\n` +
        '  哈希虽然对得上，但两者必有一个是错的：如果你刚升级过语料，' +
        '把 EXPECTED_COUNT 一起改掉；否则说明锁定量本身被改错了。',
    );
  }

  return { count: parsed.length, sha256: actual };
}

/** 读本地语料再校验。 */
export function checkCorpus({
  path = SPEC_PATH,
  expectedSha256 = EXPECTED_SHA256,
  expectedCount = EXPECTED_COUNT,
} = {}) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new SpecError(`语料缺失：${path}\n  跑 \`node tools/fetch-spec.mjs --update\` 取回。`);
  }
  return verifyCorpusBytes(bytes, { expectedSha256, expectedCount, path });
}

/** 下载并解析，**不落盘**（落盘是 `writeCorpus` 的事，分开才各自可测）。 */
export async function fetchCorpus({ url = SPEC_URL, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new SpecError(`下载失败：HTTP ${response.status} ${response.statusText}\n  ${url}`);
  }

  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SpecError(`下载到的不是合法 JSON，拒绝写入：${error.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new SpecError('下载到的不是用例数组，拒绝写入。');
  }

  return { text, count: parsed.length };
}

/**
 * 原样写回下载到的字节，然后**回读磁盘**取哈希。
 *
 * 不 `JSON.stringify` —— 重新序列化会改变每一个字节，哈希随即对不上锁定值，
 * 而这个改动在 diff 里根本看不出来。
 *
 * 回读是必须的：`--check` 之后读到的就是磁盘上这一份。只算内存里那个字符串的
 * 哈希，会漏掉"写出去的和算过的不是同一串"（编码 / BOM / 行尾任一环节都能造成）。
 *
 * @returns {{ sha256: string, matches: boolean }}
 */
export function writeCorpus(text, { path = SPEC_PATH, expectedSha256 = EXPECTED_SHA256 } = {}) {
  writeFileSync(path, text);
  const sha256 = digest(readFileSync(path));
  return { sha256, matches: sha256 === normalizeHex(expectedSha256) };
}

/**
 * 本文件是被 `node` 直接执行的，还是被 `import` 的。
 *
 * 判错会让门禁**静默空转并退出 0** —— 最纯粹的假绿，所以 `argv[1]` 必须过
 * `realpathSync`：经符号链接执行时它是链接路径，而 Node 解析主入口时给出的
 * `import.meta.url` **已经是真实路径**。（实测确认：只归一化 `argv[1]` 一侧就够，
 * 右侧再归一化是双保险、不是必需 —— 突变验证时删掉右侧不会红。）
 */
export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/** 退出码：`0` 通过 / `1` 检查过了但不合格 / `2` 没法检查（用法错）。
 *
 *  依赖可注入不是为了好看：`--check` 的成功输出与"根本没校验、直接报成功"
 *  在真 CLI 上**长得一模一样**（都是那行 ✓ 和退出 0），只有把 `check` 换掉
 *  才能区分"真的去校验了"和"只是把话说了出来"。
 */
export async function main(
  argv,
  { check = checkCorpus, download = fetchCorpus, write = writeCorpus } = {},
) {
  const mode = argv[0];

  if (mode === '--check') {
    const { count } = check();
    ok(`CommonMark 语料 ${count} 个用例，sha256 与锁定值一致`);
    return 0;
  }

  if (mode === '--update') {
    const { text, count } = await download();
    const { sha256, matches } = write(text);
    ok(`已写入 ${count} 个用例 → ${SPEC_PATH}`);
    console.log(`  sha256 ${sha256}`);
    if (!matches) console.log('  ⚠️ 与脚本里的 EXPECTED_SHA256 不同，请同步更新它。');
    return 0;
  }

  console.error('用法：node tools/fetch-spec.mjs --check | --update');
  return 2;
}

/**
 * 把 `main` 的异常收敛成退出码。
 *
 * `SpecError` = "检查过了，不合格" → `1`；其余异常是脚本自己坏了，原样抛出
 * （吞掉它会让"我们没看成"伪装成"产物是坏的"，而修复方向完全相反）。
 */
export async function runCli(argv = process.argv.slice(2), deps = {}) {
  try {
    return await main(argv, deps);
  } catch (error) {
    if (!(error instanceof SpecError)) throw error;
    console.error(`\x1b[31m✗\x1b[0m ${error.message}`);
    return 1;
  }
}

if (invokedDirectly()) {
  process.exitCode = await runCli();
}
