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
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SPEC_URL = 'https://spec.commonmark.org/0.31.2/spec.json';
const SPEC_PATH = fileURLToPath(new URL('../packages/md-render/spec/commonmark-0.31.2.json', import.meta.url));

/**
 * 语料的 sha256。
 *
 * 换了 URL 或上游发了新版，这个值必须**跟着一起改**，而不是让 `--check` 去
 * 迁就。改它的动作应当是一次有意识的升级：重跑一致性测试、看新用例是否
 * 暴露了新的失配、再更新 `spec.test.ts` 里的用例总数。
 */
const EXPECTED_SHA256 = 'd431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20';

/** 比对用的摘要。比较时统一小写，避免十六进制大小写差异造成的假红。 */
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex').toLowerCase();

function fail(message) {
  console.error(`\x1b[31m✗\x1b[0m ${message}`);
  process.exit(1);
}

function ok(message) {
  console.log(`\x1b[32m✓\x1b[0m ${message}`);
}

/**
 * 校验本地语料。
 *
 * 先比哈希再看内容 —— 顺序是刻意的：哈希不对说明"这不是我们锁定的那份"，
 * 此时再去解析它、报告"用例数量不对"只会给出一个误导性的方向。
 */
function check() {
  let bytes;
  try {
    bytes = readFileSync(SPEC_PATH);
  } catch {
    fail(`语料缺失：${SPEC_PATH}\n  跑 \`node tools/fetch-spec.mjs --update\` 取回。`);
  }

  const actual = digest(bytes);
  if (actual !== EXPECTED_SHA256) {
    fail(
      `语料与锁定的哈希不一致：\n` +
        `  期望 ${EXPECTED_SHA256}\n` +
        `  实际 ${actual}\n` +
        `  文件 ${SPEC_PATH}\n` +
        '  如果是有意升级语料，请同步更新脚本里的 EXPECTED_SHA256、' +
        '以及 spec.test.ts 里的用例总数与跳过数。',
    );
  }

  // 哈希对上了再解析。走到这里能解析失败，说明锁定值本身就是错的。
  const parsed = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(parsed)) {
    fail('语料顶层不是数组 —— 锁定的哈希对应的不是 spec.json。');
  }

  ok(`CommonMark 语料 ${parsed.length} 个用例，sha256 与锁定值一致`);
}

/** 下载并覆盖本地语料，打印新哈希供更新 EXPECTED_SHA256 用。 */
async function update() {
  const response = await fetch(SPEC_URL);
  if (!response.ok) {
    fail(`下载失败：HTTP ${response.status} ${response.statusText}\n  ${SPEC_URL}`);
  }

  const text = await response.text();
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) {
    fail('下载到的不是用例数组，拒绝写入。');
  }

  // 原样写回下载到的字节，不 `JSON.stringify` —— 重新序列化会改变每一个字节，
  // 哈希随即对不上锁定值，而这个改动在 diff 里根本看不出来。
  writeFileSync(SPEC_PATH, text);
  const actual = digest(Buffer.from(text, 'utf8'));

  ok(`已写入 ${parsed.length} 个用例 → ${SPEC_PATH}`);
  console.log(`  sha256 ${actual}`);
  if (actual !== EXPECTED_SHA256) {
    console.log('  ⚠️ 与脚本里的 EXPECTED_SHA256 不同，请同步更新它。');
  }
}

const mode = process.argv[2];
if (mode === '--check') {
  check();
} else if (mode === '--update') {
  await update();
} else {
  console.error('用法：node tools/fetch-spec.mjs --check | --update');
  process.exit(2);
}
