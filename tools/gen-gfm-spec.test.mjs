/**
 * GFM 语料生成器的测试。
 *
 * ## 为什么这个脚本值得有自己的测试
 *
 * 它是 **CI 门禁**（`pnpm spec:gfm:check`），而门禁的失败路径平时根本跑不到：
 * 哈希一旦算错、判据一旦写反，结果不是"红"，而是**永远绿** ——
 * 那正是"最纯粹的假绿：门禁存在、状态是绿的、什么都没验"。
 *
 * 三块东西分开测：
 *
 * 1. `extractSpec` —— 转换规则。它出过一次"静默少提取 24 个用例"的事故
 *    （漏了围栏后面的扩展名后缀），所以围栏的六种形态逐个钉住。
 * 2. `serializeExamples` —— **确定性**。产物哈希能不能当门禁，全看它。
 *    这里不靠"跑一遍看看哈希一不一样"（那只能证明一次性），而是直接构造
 *    键顺序不同的等价输入，断言输出逐字节相同。
 * 3. 真 CLI —— 跑一遍 `--check`。因为脚本里有个"是不是被直接运行"的判断，
 *    判错了会**静默空转并退出 0**。有这条用例在，那个判断就不能悄悄坏掉。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertExpectedCount,
  CORPUS_PATH,
  digest,
  EXPECTED_COUNT,
  EXPECTED_SHA256,
  extractSpec,
  serializeExamples,
  SpecError,
  verifyCorpusText,
} from './gen-gfm-spec.mjs';

const FENCE = '`'.repeat(32);
const HERE = new URL('.', import.meta.url);

// ---------------------------------------------------------------------------
// extractSpec：围栏的六种形态
// ---------------------------------------------------------------------------

/** 把一个用例块拼成 spec.txt 片段。`start` 是围栏那一行的开头部分。 */
function block(start, markdown, html) {
  return `${FENCE} ${start}\n${markdown}\n.\n${html}\n${FENCE}\n`;
}

test('裸 example 是最常见的一档', () => {
  const [example] = extractSpec(block('example', 'aaa', '<p>aaa</p>'));

  assert.equal(example.ext, null);
  assert.equal(example.markdown, 'aaa');
  assert.equal(example.html, '<p>aaa</p>');
  assert.equal(example.example, 1);
});

test('围栏后面的扩展名后缀必须被认出来 —— 漏掉它会静默少提取一批', () => {
  // 真实 spec.txt 里有六种形态：裸 example（648 个）+ table / autolink /
  // disabled / strikethrough / tagfilter（合计 24 个）。
  // 只认裸 example 会得到 648 —— 而 648 看起来完全正常。
  const text = [
    block('example table', '| a |', '<table></table>'),
    block('example autolink', 'http://a.b', '<a href="http://a.b">a.b</a>'),
    block('example strikethrough', '~~x~~', '<del>x</del>'),
    block('example tagfilter', '<x>', '&lt;x&gt;'),
    block('example disabled', 'x', 'x'),
  ].join('');

  const examples = extractSpec(text);

  assert.equal(examples.length, 5);
  assert.deepEqual(
    examples.map((e) => e.ext),
    ['table', 'autolink', 'strikethrough', 'tagfilter', 'disabled'],
  );
  // 后缀不只是元数据：`disabled` 的期望输出建立在"扩展全关"之上，
  // 丢掉它等于丢掉了比较的前提。
  assert.equal(examples[0].markdown, '| a |');
});

test('`→` 在 markdown 与 html 两侧都要还原成制表符', () => {
  const [example] = extractSpec(block('example', 'a\u2192b', '<pre>c\u2192d</pre>'));

  assert.equal(example.markdown, 'a\tb');
  assert.equal(example.html, '<pre>c\td</pre>');
  // 只还原一侧是很容易犯的错：失败信息里制表符变成箭头，看起来只是"字符不对"。
  assert.ok(!example.markdown.includes('\u2192'), 'markdown 里不该还剩箭头');
  assert.ok(!example.html.includes('\u2192'), 'html 里不该还剩箭头');
});

test('多行用例原样保留换行', () => {
  const [example] = extractSpec(block('example', '第一行\n第二行', '<p>第一行\n第二行</p>'));

  assert.equal(example.markdown, '第一行\n第二行');
});

test('小节名取自用例之外最近的标题行，并且会随标题走', () => {
  const text =
    '# 前言\n\n' +
    block('example', 'a', '<p>a</p>') +
    '\n## 表格\n\n' +
    block('example table', 'b', '<p>b</p>') +
    '\n### 更深的\n\n' +
    block('example', 'c', '<p>c</p>');

  assert.deepEqual(
    extractSpec(text).map((e) => e.section),
    ['前言', '表格', '更深的'],
  );
});

test('第一个用例之前没有标题时归到 (前言)', () => {
  const [example] = extractSpec(block('example', 'a', '<p>a</p>'));

  assert.equal(example.section, '(前言)');
});

// ---------------------------------------------------------------------------
// extractSpec：坏格式宁可炸，也不要产出半截语料
// ---------------------------------------------------------------------------

test('缺少 `.` 分隔行时直接抛，而不是产出一个半截用例', () => {
  // 宁可炸：静默产出的语料会通过哈希自检（因为哈希是新算的）、
  // 也会通过渲染测试（因为期望输出跟着一起错了）—— 那才是最坏的情况。
  const broken = `${FENCE} example\n只有 markdown\n${FENCE}\n`;

  assert.throws(() => extractSpec(broken), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /分隔行/);
    return true;
  });
});

test('文件末尾还有没收尾的用例时抛', () => {
  const broken = `${FENCE} example\naaa\n.\n<p>aaa</p>\n`;

  assert.throws(() => extractSpec(broken), /没有收尾/);
});

test('用例正文里的 32 个反引号会被当成结束围栏 —— 抛出，而不是静默截断', () => {
  // 用例正文里出现这种行是完全可能的。逐行扫描的安全性就体现在这里：
  // 它不会把后面的内容吃掉，而是撞上"缺少分隔行"的错误路径。
  const nested = `${FENCE} example\naaa\n${FENCE}\n<p>aaa</p>\n${FENCE}\n`;

  assert.throws(() => extractSpec(nested), /分隔行/);
});

// ---------------------------------------------------------------------------
// serializeExamples：确定性
// ---------------------------------------------------------------------------

test('键顺序与对象的插入顺序无关', () => {
  // 这条是"产物哈希能不能当门禁"的前提。构造两个内容相同、但属性插入顺序
  // 相反的用例对象：如果序列化依赖插入顺序，输出就会不同、哈希也就不稳定。
  const normal = [
    { example: 1, section: '前言', ext: null, markdown: 'a', html: '<p>a</p>' },
  ];
  const shuffled = [
    { html: '<p>a</p>', markdown: 'a', ext: null, section: '前言', example: 1 },
  ];

  assert.equal(serializeExamples(normal), serializeExamples(shuffled));
});

test('同一份输入序列化两次逐字节相同', () => {
  const examples = extractSpec(
    block('example', 'a', '<p>a</p>') + block('example table', 'b', '<p>b</p>'),
  );

  const once = serializeExamples(examples);
  assert.equal(once, serializeExamples(extractSpec(
    block('example', 'a', '<p>a</p>') + block('example table', 'b', '<p>b</p>'),
  )));
  assert.equal(digest(once), digest(once));
});

test('序列化产物是合法 JSON，且 null 与带后缀两种情况都写对', () => {
  const text = serializeExamples(
    extractSpec(block('example', 'a', '<p>a</p>') + block('example table', 'b', '<p>b</p>')),
  );
  const parsed = JSON.parse(text);

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].ext, null, 'ext 必须是 JSON null，不能是字符串 "null"');
  assert.equal(parsed[1].ext, 'table');
  // 末尾换行：文件尾部没有换行会让 diff 出现 "\ No newline at end of file"。
  assert.ok(text.endsWith(']\n'));
});

// ---------------------------------------------------------------------------
// verifyCorpusText：门禁的核心判据
// ---------------------------------------------------------------------------

test('哈希不一致时抛 SpecError，且消息里同时给出期望与实际', () => {
  // 门禁的失败路径。没有这条用例，判据写反了也不会有人发现 ——
  // 它平时只在一个"永远为真"的分支上走。
  assert.throws(
    () => verifyCorpusText('[]\n', 'deadbeef'),
    (error) => {
      assert.ok(error instanceof SpecError, '应当是脚本自己的错误类型');
      assert.match(error.message, /deadbeef/, '要说清期望值');
      assert.match(error.message, /[0-9a-f]{64}/, '也要说清实际算出来的值');
      return true;
    },
  );
});

test('哈希一致时返回实际哈希', () => {
  const text = '[]\n';
  assert.equal(verifyCorpusText(text, digest(text)), digest(text));
});

// ---------------------------------------------------------------------------
// assertExpectedCount：那道漏法的唯一拦网
// ---------------------------------------------------------------------------

test('少提取一批时报错，并说清差在哪里', () => {
  // 648 是"只认裸 example、漏掉扩展名后缀"时正好得到的数 —— 它看起来很正常，
  // 所以守卫必须精确比对，不能写成"少于 600 就报错"。
  assert.throws(
    () => assertExpectedCount(new Array(648).fill({})),
    (error) => {
      assert.ok(error instanceof SpecError);
      assert.match(error.message, /648/);
      assert.match(error.message, /672/);
      // 最关键的一句：坏语料没有被写进磁盘。
      assert.match(error.message, /没有被写入/);
      return true;
    },
  );
});

test('多提取一批同样报错（精确相等，不是"够多就行"）', () => {
  assert.throws(() => assertExpectedCount(new Array(700).fill({})), SpecError);
});

test('正好预期条数时通过', () => {
  assert.doesNotThrow(() => assertExpectedCount(new Array(EXPECTED_COUNT).fill({})));
});

// ---------------------------------------------------------------------------
// 已提交语料与脚本里的常量必须对得上
// ---------------------------------------------------------------------------

test('脚本里的 EXPECTED_COUNT 与已提交语料的实际条数一致', () => {
  // 672 在两处各有一份（这里 + spec-gfm.test.ts）。这条用例把脚本这份
  // 与**磁盘上的真实语料**对起来：升级 spec.txt 时只改了一处，会在这里红。
  const parsed = JSON.parse(readFileSync(CORPUS_PATH, 'utf8'));

  assert.equal(parsed.length, EXPECTED_COUNT);
});

test('已提交语料与锁定的哈希一致', () => {
  assert.equal(digest(readFileSync(CORPUS_PATH, 'utf8')), EXPECTED_SHA256);
});

// ---------------------------------------------------------------------------
// 真 CLI：证明"只在直接运行时才跑"的判断没有把门禁变成空转
// ---------------------------------------------------------------------------

function cli(...args) {
  // 必须走 `fileURLToPath`，不能用 `URL.pathname`：仓库路径可能含有非 ASCII 字符
  // （例如 `示例`），`.pathname` 会给出百分号转义过的 `%E7%A4%BA%E4%BE%8B`，
  // 于是 node 找不到文件、退出 1 —— 三条 CLI 用例会一起红，而"红"的原因是
  // 测试自己拼错了路径。实测踩过。
  const script = fileURLToPath(new URL('gen-gfm-spec.mjs', HERE));
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('--check 真的跑起来了，并退出 0', () => {
  const result = cli('--check');

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  // 断言输出：脚本里那个 `invokedDirectly()` 一旦判错，就会**什么都不做并退出 0**
  // —— 那样这条门禁就成了空转，而退出码看不出来。
  assert.match(result.stdout, /sha256 与锁定值一致/);
  assert.match(result.stdout, /共 672 个用例/);
});

test('未知参数退出 2（而不是当成 --check 静默放过）', () => {
  const result = cli('--bogus');

  assert.equal(result.status, 2);
  assert.match(result.stderr, /用法/);
});

test('不带参数也退出 2', () => {
  assert.equal(cli().status, 2);
});
