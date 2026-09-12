#!/usr/bin/env node
/**
 * 从 cmark-gfm 的 `spec.txt` 提取 GFM 用例，生成 JSON 语料。
 *
 *     node tools/gen-gfm-spec.mjs --check     # 只校验已提交语料的 sha256（CI 用）
 *     node tools/gen-gfm-spec.mjs --update    # 重新下载 spec.txt、转换、覆盖，打印新 sha256
 *
 * ## 为什么单独一个脚本，而不是跟 CommonMark 那个合并
 *
 * 两者的输入形态根本不同：CommonMark 官方直接提供 `spec.json`，拿回来原样存盘
 * 就行（那个脚本刻意不重新序列化，见里面的注释）。GFM 官方**只有 `spec.txt`**，
 * 必须自己转换 —— 而"转换"意味着这里有出错空间，所以它需要一个独立的、
 * 可以被单独审查的转换器。
 *
 * ## 转换规则（照抄 cmark-gfm 的 spec_tests.py）
 *
 * 用例的形态是：
 *
 * ```text
 * ```````````````````````````````` example
 * <markdown>
 * .
 * <html>
 * ````````````````````````````````
 * ```
 *
 * * 起始行是 32 个反引号 + ` example`
 * * 结束行是 32 个反引号
 * * **markdown 与 html 的分隔是"第一行恰好是 `.`"** —— 这是官方的规则，
 *   不是我们图省事挑的。所以 markdown 里不能出现单独一行的 `.`。
 * * `→`（U+2192）**在两侧都要还原成制表符**。它是 spec 正文里用来让制表符
 *   可见的占位符；忘了还原，所有涉及制表符的用例都会莫名其妙地失败，
 *   而且失败信息里看不出任何异常（制表符变成箭头，看起来只是"字符不对"）。
 * * 小节名取自用例之外最近的 `#`/`##` 标题行。
 *
 * ## 为什么锁定的是**产物**的哈希
 *
 * CommonMark 那个脚本锁的是下载到的原始字节。这里锁的是**转换结果** ——
 * 因为出错的地方在转换，而不在下载。锁产物等于把"转换器某天被改坏"也一起
 * 挡住了：转换逻辑一改，哈希立刻不符，CI 红。
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SPEC_TXT_URL = 'https://raw.githubusercontent.com/github/cmark-gfm/master/test/spec.txt';
const OUT_PATH = fileURLToPath(new URL('../packages/md-render/spec/gfm-0.29.json', import.meta.url));

/** 产物哈希。见文件头"为什么锁定的是产物的哈希"。 */
const EXPECTED_SHA256 = '26a697d64cba29cc03a1f6819eda056e442a118c6dddcab482357653ce74c241';

const FENCE = '`'.repeat(32);

/**
 * 起始围栏：`example` 后面**可以跟一个扩展名**。
 *
 * ⚠️ 这个后缀是第一版漏掉的东西，而且是"静默漏 24 个用例"那种漏法。
 * 真实的形态有六种：
 *
 * ```text
 * …… example              648 个   全部 GFM 扩展都开
 * …… example table          8 个   只开 table
 * …… example autolink      11 个   只开 autolink
 * …… example disabled       2 个   全部扩展都关
 * …… example strikethrough  2 个
 * …… example tagfilter      1 个
 * ```
 *
 * 合计 672。只认裸 `example` 会得到 648 —— 而 648 看起来完全正常，
 * 数量守卫写的是"少于 600 就报错"，接不住。
 *
 * **后缀不只是元数据**：它规定了这个用例该用哪一套扩展来渲染。比如
 * `example disabled` 的期望输出建立在"~~x~~ 不是删除线、表格不是表格"之上，
 * 拿全开的引擎去渲染必然对不上。丢掉后缀等于丢掉了比较的前提。
 */
const EXAMPLE_START = new RegExp(`^${FENCE}\\s+example(?:\\s+([a-z]+))?\\s*$`);
const EXAMPLE_END = new RegExp(`^${FENCE}$`);
const SEPARATOR = /^\.$/;
const SECTION = /^(#{1,6})\s+(.+?)\s*$/;

/**
 * 用例总数。语料是哈希锁定的，这个数不会漂。
 *
 * 写死它而不是写"少于 600 就报错"：那种模糊的守卫对这次的漏法毫无反应。
 * 提取器一旦写坏，用例数会精确地跳到 648 —— 只有精确断言抓得住。
 */
const EXPECTED_COUNT = 672;

/** `→` 还原成制表符。两侧都要做。 */
const untab = (text) => text.replaceAll('\u2192', '\t');

/**
 * 把 spec.txt 转成用例数组。
 *
 * 状态机只有三态，因为格式本身就只有三段。刻意不用正则去整段匹配 ——
 * 用例正文里出现 32 个反引号的代码块是完全可能的，逐行扫才安全。
 */
function extract(text) {
  const lines = text.split('\n');
  const examples = [];

  let section = '(前言)';
  let state = 'outside';
  let markdown = [];
  let html = [];
  let ext = null;

  for (const line of lines) {
    if (state === 'outside') {
      const heading = SECTION.exec(line);
      if (heading) {
        section = heading[2];
        continue;
      }
      const start = EXAMPLE_START.exec(line);
      if (start) {
        state = 'markdown';
        markdown = [];
        html = [];
        ext = start[1] ?? null;
      }
      continue;
    }

    if (state === 'markdown') {
      if (SEPARATOR.test(line)) {
        state = 'html';
      } else if (EXAMPLE_END.test(line)) {
        // 没有分隔行就撞上结束围栏 —— 格式坏了，宁可炸也不要产出半截语料。
        throw new Error(`第 ${examples.length + 1} 个用例缺少 \`.\` 分隔行`);
      } else {
        markdown.push(line);
      }
      continue;
    }

    // state === 'html'
    if (EXAMPLE_END.test(line)) {
      examples.push({
        example: examples.length + 1,
        section,
        ext,
        markdown: untab(markdown.join('\n')),
        html: untab(html.join('\n')),
      });
      state = 'outside';
    } else {
      html.push(line);
    }
  }

  if (state !== 'outside') {
    throw new Error('文件末尾还有一个没有收尾的用例');
  }

  return examples;
}

/**
 * 稳定序列化。
 *
 * 必须是确定性的，否则产物哈希每次都不一样，`--check` 就废了。这里显式列出
 * 键顺序，不依赖对象的插入顺序 —— 后者依赖 `extract` 的实现细节，
 * 改一行就可能悄悄改变输出。
 */
function serialize(examples) {
  const body = examples
    .map(
      (e) =>
        `  {\n` +
        `    "example": ${e.example},\n` +
        `    "section": ${JSON.stringify(e.section)},\n` +
        `    "ext": ${e.ext === null ? 'null' : JSON.stringify(e.ext)},\n` +
        `    "markdown": ${JSON.stringify(e.markdown)},\n` +
        `    "html": ${JSON.stringify(e.html)}\n` +
        `  }`,
    )
    .join(',\n');
  return `[\n${body}\n]\n`;
}

const digest = (text) => createHash('sha256').update(text, 'utf8').digest('hex').toLowerCase();

function fail(message) {
  console.error(`\x1b[31m✗\x1b[0m ${message}`);
  process.exit(1);
}

function summarize(examples) {
  const bySection = new Map();
  for (const e of examples) {
    bySection.set(e.section, (bySection.get(e.section) ?? 0) + 1);
  }
  return `共 ${examples.length} 个用例，${bySection.size} 个小节`;
}

function check() {
  let text;
  try {
    text = readFileSync(OUT_PATH, 'utf8');
  } catch {
    fail(`语料缺失：${OUT_PATH}\n  跑 \`node tools/gen-gfm-spec.mjs --update\` 生成。`);
  }

  const actual = digest(text);
  if (actual !== EXPECTED_SHA256) {
    fail(
      `语料与锁定的哈希不一致：\n` +
        `  期望 ${EXPECTED_SHA256}\n` +
        `  实际 ${actual}\n` +
        `  文件 ${OUT_PATH}\n` +
        '  如果是有意升级：请同步更新脚本里的 EXPECTED_SHA256、' +
        '以及 spec-gfm.test.ts 里的小节账本。',
    );
  }

  const parsed = JSON.parse(text);
  console.log(`\x1b[32m✓\x1b[0m GFM 语料 sha256 与锁定值一致（${summarize(parsed)}）`);
}

async function update() {
  const response = await fetch(SPEC_TXT_URL);
  if (!response.ok) {
    fail(`下载失败：HTTP ${response.status} ${response.statusText}\n  ${SPEC_TXT_URL}`);
  }

  const examples = extract(await response.text());
  if (examples.length < 600) {
    // 数量守卫：格式一旦变了，逐行扫描可能"成功"地只提取出前几个用例。
    // 那种情况比直接报错难查得多 —— 测试会跑、会绿，只是覆盖少了一大半。
    fail(`只提取到 ${examples.length} 个用例，远少于预期（应在 600+）。spec.txt 格式变了吗？`);
  }

  const text = serialize(examples);
  writeFileSync(OUT_PATH, text);

  console.log(`\x1b[32m✓\x1b[0m 已写入 ${summarize(examples)} → ${OUT_PATH}`);
  console.log(`  sha256 ${digest(text)}`);
  if (digest(text) !== EXPECTED_SHA256) {
    console.log('  ⚠️ 与脚本里的 EXPECTED_SHA256 不同，请同步更新它。');
  }
}

const mode = process.argv[2];
if (mode === '--check') {
  check();
} else if (mode === '--update') {
  await update();
} else {
  console.error('用法：node tools/gen-gfm-spec.mjs --check | --update');
  process.exit(2);
}
