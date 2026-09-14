/**
 * GFM 0.29 一致性门禁。
 *
 * ## 语料
 *
 * `spec/gfm-0.29.json` —— cmark-gfm 的 `test/spec.txt` 转换而来，672 个用例。
 *
 * ```text
 * https://raw.githubusercontent.com/github/cmark-gfm/master/test/spec.txt
 * 产物 sha256 26a697d64cba29cc03a1f6819eda056e442a118c6dddcab482357653ce74c241
 * ```
 *
 * 官方**只发 `spec.txt`**，不发机器可读版，所以语料是自己转的 —— 转换器在
 * `tools/gen-gfm-spec.mjs`，锁的是**产物的哈希**（出错的地方在转换，不在下载）。
 *
 * ## 为什么要做这一层：它抓到了 CommonMark 语料抓不到的东西
 *
 * 两份语料看起来高度重叠（GFM 的 648 个裸用例就是 CommonMark 的核心部分），
 * 但这个门禁上线时**立刻抓到 3 个真缺陷**，CommonMark 652 个用例一个都没覆盖到：
 *
 * ```text
 * "```\naaa"       围栏一直延伸到文件末尾、而文件末尾没有换行
 *                  cmark 保证代码块内容以 \n 结尾，我们短了一个
 * ```
 *
 * 还有两处保真问题：删除线输出 `<s>` 而非 cmark-gfm / GitHub 的 `<del>`；
 * 表格对齐被翻译成 `data-align` 后**在比较里被整体丢弃**，等于从来没测过对齐。
 * 结论很直接：**"核心部分重叠"不等于"语料可以只留一份"**。
 *
 * ## 比较前只做两件归一化，两件都有护栏
 *
 * 1. **去掉我们输出的结尾换行**。GFM 语料的 `html` 字段一律不带结尾换行
 *    （它是 spec.txt 里逐行拼出来的），而 `html.ts` 照 cmark 的约定在非空输出
 *    末尾总会写一个。下面有一条测试**双向盯住**这两条性质，性质一变就红 ——
 *    所以这不是"为了让测试过而削掉一个字符"。
 * 2. **`data-align` → `align`**：见 `spec-compare.ts`。这是**翻译**不是丢弃，
 *    翻译之后比原来更严。
 *
 * 除此之外是**精确字符串比较**，没有"忽略属性顺序/空白"的规范化器。
 *
 * ## 账本（三类，全部逐条双向断言）
 *
 * * `STALE_EMPHASIS`（9 条）—— **GFM 语料自身过时**。这批输入的期望与
 *   CommonMark 0.29（GFM 0.29 的母规范）和 0.31.2 都冲突，两版母规范期望的
 *   都是嵌套的 `<strong><strong>`，而 spec.txt 写的是单层 —— 它连自己紧邻的
 *   正文（"strong emphasis within strong emphasis is possible"）都自相矛盾。
 *   有一条专门的测试拿 CommonMark 语料交叉验证这件事，别让这句话只剩注释。
 * * `LINKIFY_IT_DIVERGENCE`（3 条）—— 第三方 `linkify-it` 的启发式与 cmark-gfm
 *   的 autolink 扩展在括号配平、实体结尾、邮箱局部三处不一致。不在我们的代码里，
 *   也不值得为三个边角自研一个 autolink 匹配器。
 *
 * ## 账本上**销掉**过的一条（留着记录，因为它解释了为什么 `disabled` 后缀还在）
 *
 * `UNSUPPORTED_TASKLIST`（2 条，#279/#280）原本在账上 —— markdown-it 连任务列表的
 * token 都不产。T4a 在**渲染树**上补了这道工序（`tasklist.ts`），两条用例现在逐字节
 * 通过，于是销账。销账不是删一行就完了：`TASKLIST_EXAMPLES` 保留了这两条的反向断言，
 * 保证它们不会悄悄掉回失败状态（那样只会表现为"账本多了一条失配"，
 * 而这层"本来不该有失配"的信息就丢了）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { htmlDependent, renderForSpec, STRICT_PROFILE, type SpecProfile } from './spec-compare.ts';

interface SpecExample {
  readonly example: number;
  readonly section: string;
  readonly ext: string | null;
  readonly markdown: string;
  readonly html: string;
}

interface CommonMarkExample {
  readonly example: number;
  readonly markdown: string;
  readonly html: string;
}

const SPEC_PATH = fileURLToPath(new URL('../spec/gfm-0.29.json', import.meta.url));
const CM_PATH = fileURLToPath(new URL('../spec/commonmark-0.31.2.json', import.meta.url));

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as readonly SpecExample[];
const commonmark = JSON.parse(readFileSync(CM_PATH, 'utf8')) as readonly CommonMarkExample[];

/** 用例总数。语料是哈希锁定的，这个数不会漂。 */
const EXPECTED_COUNT = 672;

/**
 * 后缀账本。
 *
 * 后缀不是元数据，是**比较前提**：`example table` 的期望输出建立在"表格是表格"
 * 之上，`example disabled` 建立在"任务列表是任务列表"之上。丢掉后缀等于丢掉前提。
 *
 * ⚠️ 第一版提取器只认裸 `example`，静默得到 648（漏掉 24 个带后缀的），而
 * "少于 600 才报错"的模糊守卫接不住。所以这里逐项写死，并与总数交叉验证。
 */
const SUFFIX_COUNTS: ReadonlyMap<string, number> = new Map([
  ['(裸)', 648],
  ['table', 8],
  ['autolink', 11],
  ['strikethrough', 2],
  ['tagfilter', 1],
  ['disabled', 2],
]);

/**
 * 每个后缀用哪套引擎 profile。
 *
 * 裸用例是 CommonMark 核心，所以走严格 profile（`linkify: false`、`taskLists: false`）
 * —— 与 CommonMark 门禁同口径。只有两个 `(extension)` 后缀需要各自打开自己那条扩展：
 * `autolink` 要裸 URL 识别，`disabled`（任务列表）要 checkbox。
 *
 * `tagfilter` 的期望输出依赖我们明确不做的扩展（原始 HTML 过滤），profile
 * 取值不影响结论，给严格 profile 以免掩盖别的差异。
 */
const PROFILES: ReadonlyMap<string, SpecProfile> = new Map([
  ['(裸)', STRICT_PROFILE],
  ['table', STRICT_PROFILE],
  ['strikethrough', STRICT_PROFILE],
  ['autolink', { linkify: true, taskLists: false }],
  ['tagfilter', STRICT_PROFILE],
  ['disabled', { linkify: false, taskLists: true }],
]);

const suffixOf = (example: SpecExample): string => example.ext ?? '(裸)';

const profileOf = (example: SpecExample): SpecProfile => {
  const profile = PROFILES.get(suffixOf(example));
  assert.ok(profile, `后缀 ${suffixOf(example)} 没有配 profile`);
  return profile;
};

/** GFM 语料约定：期望输出不带结尾换行（见文件头）。 */
const normalize = (html: string): string => html.replace(/\n$/, '');

/**
 * 原始 HTML 直通用例数。
 *
 * 与 CommonMark 门禁同样是"探测器健康度"的保险：递归一旦写坏，跳过量会突变。
 */
const EXPECTED_HTML_DEPENDENT = 72;

/**
 * GFM 语料过时的强调期望。见文件头 `STALE_EMPHASIS`。
 */
const STALE_EMPHASIS: readonly number[] = [398, 426, 434, 435, 436, 473, 474, 475, 477];

/** 任务列表（`disabled` 后缀）的用例号。 */
const TASKLIST_EXAMPLES: readonly number[] = [279, 280];

/** `linkify-it` 的启发式与 cmark-gfm autolink 扩展的差异。 */
const LINKIFY_IT_DIVERGENCE: readonly number[] = [625, 626, 630];

/**
 * 全部账本条目，排序后用于一次报齐。
 *
 * ⚠️ 任务列表（`disabled`）**曾经在这里** —— T4a 把它做出来了，于是从账上销掉。
 * 销账的动作由 `偏离账本双向` 那条测试逼着做：它要求失配集合与账本**逐项相等**，
 * 所以"改好了但账没同步"会直接红。销掉之后再补一层 `TASKLIST_EXAMPLES` 的反向
 * 断言（见那个常量的注释），免得它哪天悄悄掉回去。
 */
const LEDGER: readonly number[] = [...STALE_EMPHASIS, ...LINKIFY_IT_DIVERGENCE].sort(
  (a, b) => a - b,
);

/** 依赖原始 HTML 直通的用例。 */
const skipped: number[] = spec
  .filter((example) => htmlDependent(example.markdown))
  .map((example) => example.example);

test('语料完整性：672 个用例，后缀逐项对上，且后缀与小节一一对应', () => {
  assert.equal(spec.length, EXPECTED_COUNT, 'GFM 语料被换过了？先确认清单再改这里');

  const actual = new Map<string, number>();
  for (const example of spec) {
    const key = suffixOf(example);
    actual.set(key, (actual.get(key) ?? 0) + 1);
  }

  assert.deepEqual(
    [...actual].sort(),
    [...SUFFIX_COUNTS].sort(),
    '后缀分布变了：多半是 tools/gen-gfm-spec.mjs 的 EXAMPLE_START 漏认了某种后缀',
  );

  // 结构不变量：带后缀的一定在 `(extension)` 小节，裸用例一定不在。
  // 这条能抓住"后缀被错配到别的用例上"——比如状态机少推进一行。
  for (const example of spec) {
    const isExtension = example.section.includes('(extension)');
    assert.equal(
      example.ext !== null,
      isExtension,
      `#${example.example} 的后缀(${example.ext})与小节(${example.section})不匹配`,
    );
  }

  assert.equal(
    skipped.length,
    EXPECTED_HTML_DEPENDENT,
    `依赖原始 HTML 直通的用例数从 ${EXPECTED_HTML_DEPENDENT} 变成了 ${skipped.length}；` +
      '要么探测器的递归坏了，要么语料换了',
  );
});

test('结尾换行的两条性质都成立，去掉一个才是合法归一化', () => {
  // 性质一：GFM 语料的期望输出一律不带结尾换行（spec.txt 逐行拼出来的）。
  const corpusWithTrailing: number[] = spec
    .filter((example) => example.html.endsWith('\n'))
    .map((example) => example.example);
  assert.deepEqual(
    corpusWithTrailing,
    [],
    'GFM 语料出现了带结尾换行的期望输出，归一化前提变了',
  );

  // 性质二：我们的输出非空时一律以换行结尾（cmark 的约定，html.ts 照着对齐的）。
  // 这条比"抽几个样例看看"有用得多 —— 它把 html.ts 的这条约定钉在整份语料上。
  const oursMissingTrailing: number[] = [];
  for (const example of spec) {
    const got = renderForSpec(example.markdown, profileOf(example));
    if (got !== '' && !got.endsWith('\n')) {
      oursMissingTrailing.push(example.example);
    }
  }
  assert.deepEqual(
    oursMissingTrailing,
    [],
    `这些用例的输出非空却没有结尾换行，html.ts 的约定破了：#${oursMissingTrailing.join(', #')}`,
  );
});

test('GFM 0.29：除原始 HTML 与账本外 100% 通过', () => {
  const skippedSet = new Set(skipped);
  const ledgerSet = new Set(LEDGER);
  const failures: string[] = [];

  for (const example of spec) {
    if (skippedSet.has(example.example) || ledgerSet.has(example.example)) {
      continue;
    }

    const got = normalize(renderForSpec(example.markdown, profileOf(example)));
    if (got !== example.html) {
      failures.push(
        `#${example.example} [${example.section}] ext=${example.ext}\n` +
          `  markdown ${JSON.stringify(example.markdown)}\n` +
          `  期望     ${JSON.stringify(example.html)}\n` +
          `  实际     ${JSON.stringify(got)}`,
      );
    }
  }

  assert.deepEqual(failures, [], `严格 profile 下有 ${failures.length} 个用例失配`);

  const checked = spec.length - skipped.length - LEDGER.length;
  console.log(
    `GFM 0.29：${checked} 个用例全部通过，` +
      `${skipped.length} 个因原始 HTML 直通跳过，${LEDGER.length} 个在账本上（共 ${spec.length}）`,
  );
});

test('偏离账本双向：失配的恰好是账上这些，不多也不少', () => {
  const skippedSet = new Set(skipped);
  const failed: number[] = [];

  for (const example of spec) {
    if (skippedSet.has(example.example)) {
      continue;
    }
    const got = normalize(renderForSpec(example.markdown, profileOf(example)));
    if (got !== example.html) {
      failed.push(example.example);
    }
  }

  // 只断言"不多"不够：某天某个用例被改好，账本会留下一条不再成立的记录，
  // 接着就变成一句没人再信的假话。
  assert.deepEqual(
    failed,
    [...LEDGER],
    '失配集合变了：多出来的要查原因（多半是真缺陷），' +
      '少掉的要从账本里删掉（那说明改好了，是好事，但账要同步）',
  );
});

test('强调账本有据：这 9 条是 GFM 语料过时，不是我们渲染错了', () => {
  const byExample = new Map(spec.map((example) => [example.example, example]));
  const trim = (text: string): string => text.replace(/\n+$/, '');

  for (const id of STALE_EMPHASIS) {
    const example = byExample.get(id);
    assert.ok(example, `账本里的 #${id} 在语料里不存在`);

    // 1) 同一输入在 CommonMark 官方语料里有对应用例 —— 这是"GFM 也只是转抄
    //    CommonMark"的证据，也是我们能拿母规范来裁定的前提。
    const twin = commonmark.find((candidate) => trim(candidate.markdown) === trim(example.markdown));
    assert.ok(twin, `#${id} 的输入在 CommonMark 0.31.2 语料里找不到，账本的理由需要重写`);

    // 2) 母规范的期望 == 我们的输出。渲染器站在 CommonMark 这一边。
    //    用严格 profile（GFM 扩展全关）—— 这几条都是强调的嵌套，与扩展无关，
    //    但口径要跟 CommonMark 门禁一致，不然"与母规范一致"这句话就不是同一个口径下说的。
    assert.equal(
      renderForSpec(example.markdown, STRICT_PROFILE),
      twin.html,
      `#${id} 与 CommonMark 0.31.2 的期望不一致 —— 那就不是"语料过时"，是真的渲染错了`,
    );

    // 3) 而 GFM 的期望与母规范冲突。冲突本身才是"过时"的定义，
    //    没有这一步，前两步只能证明"我们和 CommonMark 一样"。
    assert.notEqual(
      example.html,
      normalize(twin.html),
      `#${id} 的 GFM 期望与 CommonMark 一致了？那这条账应该销掉`,
    );
  }
});

test('不做的扩展被明确记账；做出来的扩展必须不在账上', () => {
  const byExample = new Map(spec.map((example) => [example.example, example]));

  // 先把"这两条就是那份 `disabled` 后缀的全部"钉住 —— 不然下面把数组清空也能全绿，
  // 而"清空"正是这套反向断言最容易被绕过的形式。两个数来自两处独立声明
  // （`SUFFIX_COUNTS` 与 `TASKLIST_EXAMPLES`），它们必须一致。
  assert.equal(
    TASKLIST_EXAMPLES.length,
    SUFFIX_COUNTS.get('disabled'),
    'TASKLIST_EXAMPLES 与 SUFFIX_COUNTS 的 `disabled` 条数不一致（多半是被删条了）',
  );

  // 任务列表：T4a 已实现（`taskLists: true` profile）。所以这里反过来断言 ——
  // 语料里的两条仍在、仍带 `disabled` 后缀、期望里仍有 `<input>`，且**不在账上**，
  // 并且**真的逐字节通过**。只断言"不在账上"是不够的：把 `TASKLIST_EXAMPLES`
  // 从数组里删掉也能满足，而那样这层信息就没了。
  for (const id of TASKLIST_EXAMPLES) {
    const example = byExample.get(id);
    assert.ok(example, `#${id} 不在语料里了？`);
    assert.equal(example.ext, 'disabled', `#${id} 的后缀变了`);
    assert.ok(
      example.html.includes('<input'),
      `#${id} 的期望输出里没有 <input> 了？任务列表用例的内容变了`,
    );
    assert.ok(!LEDGER.includes(id), `#${id} 已实现，不该还在账本上`);
    assert.equal(
      normalize(renderForSpec(example.markdown, profileOf(example))),
      example.html,
      `#${id} 是任务列表用例，但现在渲染不出来了（profile: ${JSON.stringify(profileOf(example))}）`,
    );
  }

  // tagfilter：期望输出依赖原始 HTML 直通，M0 明确不做（`html: false`）。
  const tagfilter = spec.filter((example) => example.ext === 'tagfilter');
  assert.equal(tagfilter.length, 1);
  assert.ok(
    skipped.includes(tagfilter[0]?.example ?? -1),
    'tagfilter 用例应当落在"原始 HTML 直通"的跳过集里',
  );
  assert.ok(
    !LEDGER.includes(tagfilter[0]?.example ?? -1),
    'tagfilter 是"跳过"不是"偏离"，不该进偏离账本',
  );
});
