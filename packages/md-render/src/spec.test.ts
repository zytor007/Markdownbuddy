/**
 * CommonMark 一致性门禁。
 *
 * ## 语料
 *
 * `spec/commonmark-0.31.2.json` —— CommonMark 官方 spec 的机器可读版，
 * 652 个用例。来源与校验和：
 *
 * ```text
 * https://spec.commonmark.org/0.31.2/spec.json
 * sha256 d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20
 * ```
 *
 * 语料是 **vendored 的**（提交进仓库），不是测试时下载：一个正确性门禁不该
 * 依赖网络。刷新用 `node tools/fetch-spec.mjs`，它按上面的 sha256 校验。
 *
 * ## 为什么能做到"精确字符串比较"
 *
 * `html.ts` 的输出是照着 cmark 逐字节对齐的（换行位置、`<br />` 写法、
 * 正文里的 `"` 也转义）。所以这里直接 `assert.equal(got, expected)`，
 * **中间没有任何规范化器**。
 *
 * 这一点是刻意的：HTML 测试最常见的做法是先过一遍"忽略属性顺序/空白"的
 * 规范化器再比，而那种规范化器正是会把真差异一起吃掉的部件 —— 它会随着
 * 每一次"先让它绿"的妥协变宽，最后宽到什么都测不出来。
 *
 * 剥离逻辑与 GFM 门禁（`spec-gfm.test.ts`）**共用** `spec-compare.ts`，
 * 理由见那个文件。
 *
 * ## 这个 profile 实际是什么
 *
 * markdown-it 的**默认预设**自带 table 与 strikethrough（只有 `commonmark`
 * 预设才关掉），所以严格 profile 实际是"CommonMark + 表格 + 删除线 − linkify
 * − 任务列表"。而本语料 652 个用例里没有一个会被解析成表格、删除线或任务列表，
 * 于是"逐字节全过"这个结论仍然成立 —— 但它证明的是**超集在核心构造上和
 * CommonMark 一致**，不是"我们跑的是纯 CommonMark 预设"。GFM 门禁负责补上扩展那一半。
 *
 * ## 两层，各自负责一件事
 *
 * 1. **严格 profile**（`STRICT_PROFILE`：GFM 扩展全关）：除原始 HTML 用例外必须 100% 通过。
 * 2. **偏离账本**：阅读视图 profile（`APP_DEFAULT`）下允许且仅允许 4 个用例失配，
 *    并逐个断言。账本一旦与事实不符就红 —— 既防止悄悄多出偏离，
 *    也防止某天改好了却没人知道（那样账本就成了一句假话）。
 *
 * ⚠️ 打开裸域名识别（`fuzzyLink`，为 GFM autolink 扩展而设）与任务列表
 * **都没有**在本语料新增任何偏离 —— 两点都是量过的，不是推的：
 * 账本在打开前后都是这 4 个，且账本测试会**同时跑开关两套 profile** 比对失配集合。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';
import {
  DECORATION_ALIASES,
  DECORATIONS,
  htmlDependent,
  renderForSpec,
  STRICT_PROFILE,
  type SpecProfile,
} from './spec-compare.ts';

interface SpecExample {
  readonly example: number;
  readonly section: string;
  readonly markdown: string;
  readonly html: string;
}

const SPEC_PATH = fileURLToPath(new URL('../spec/commonmark-0.31.2.json', import.meta.url));
const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as readonly SpecExample[];

/**
 * 原始 HTML 直通用例的数量。
 *
 * 写死它是为了给探测器加一道保险：探测器一旦写坏（比如忘了递归），跳过的
 * 数量会突变，这条断言立刻红。语料是 hash 锁定的，这个数不会漂。
 */
const EXPECTED_HTML_DEPENDENT = 72;

/**
 * 默认选项下允许失配的用例，**全部**因为 `linkify: true`。
 *
 * 归因不是猜的：下面的严格 profile 测试把 `linkify` 关掉，这 4 个用例
 * 必须全部通过。两处合起来才证明"失配原因是这条扩展"。
 *
 * * `#611` `https://example.com` / `#612` `foo@bar.example.com`
 *   —— 裸 URL、裸邮箱。GFM 的 autolink 扩展会把它们变成链接，CommonMark 不会。
 *   阅读器里开着是对的（不认裸链接的阅读器反直觉）。
 * * `#602` `<https://foo.bar/baz bim>` / `#608` `< https://foo.bar >`
 *   —— 原文是**非法**自动链接（尖括号里有空格），整段应当是字面文字。
 *   我们把中间那段裸 URL 链上了 —— 这是扩展的副作用，不是独立的一处偏离。
 */
const LINKIFY_DIVERGENCE: readonly number[] = [602, 608, 611, 612];

/**
 * 两套 profile，**逐个显式声明**。
 *
 * `SpecProfile` 不留默认值是有理由的（见其注释）：`RenderOptions` 里这两个开关的
 * 默认值是"阅读视图"口径（都开），而门禁的基准要的是"严格"口径（都关）。
 * 同一个开关两套默认值放在一起，迟早有人把"门禁绿"读成"阅读视图对"。
 *
 * * `STRICT_PROFILE` —— 本门禁的基准：GFM 扩展全关。**从 `spec-compare.ts` 引**，
 *   不在这儿再写一份字面量：GFM 门禁的裸用例也是这个口径，两份配置必须同源。
 * * `APP_DEFAULT` —— 阅读视图那套（`linkify` 开、任务列表开）。只用来量
 *   "扩展带来了哪些偏离"，下面那条账本测试会**同时跑开关两套**比对失配集合。
 */
const APP_DEFAULT: SpecProfile = { linkify: true, taskLists: true };

/** 用例是否依赖原始 HTML 直通。 */
const skipped: number[] = [];

for (const example of spec) {
  if (htmlDependent(example.markdown)) {
    skipped.push(example.example);
  }
}

test('语料完整性：652 个用例，跳过的恰是原始 HTML 那批', () => {
  assert.equal(spec.length, 652, 'spec 语料被换过了？先确认清单再改这里');
  assert.equal(
    skipped.length,
    EXPECTED_HTML_DEPENDENT,
    `依赖原始 HTML 直通的用例数从 ${EXPECTED_HTML_DEPENDENT} 变成了 ${skipped.length}；` +
      '要么探测器的递归坏了，要么语料换了',
  );
});

test('CommonMark 0.31.2 严格 profile：除原始 HTML 外 100% 通过', () => {
  const skippedSet = new Set(skipped);
  const failures: string[] = [];

  for (const example of spec) {
    if (skippedSet.has(example.example)) {
      continue;
    }

    const got = renderForSpec(example.markdown, STRICT_PROFILE);
    if (got !== example.html) {
      failures.push(
        `#${example.example} [${example.section}]\n` +
          `  markdown ${JSON.stringify(example.markdown)}\n` +
          `  期望     ${JSON.stringify(example.html)}\n` +
          `  实际     ${JSON.stringify(got)}`,
      );
    }
  }

  // 一次报全部失败，而不是撞到第一个就停。整改这类一致性时，
  // "还差多少个、都是哪一类"比"第一个错在哪"重要得多。
  assert.deepEqual(failures, [], `严格 profile 下有 ${failures.length} 个用例失配`);

  const checked = spec.length - skipped.length;
  console.log(
    `CommonMark 0.31.2：${checked} 个用例全部通过，` +
      `${skipped.length} 个因原始 HTML 直通跳过（共 ${spec.length}）`,
  );
});

test('偏离账本：阅读视图 profile 下失配的恰好是 linkify 那 4 个', () => {
  const skippedSet = new Set(skipped);
  const failed: number[] = [];
  const passed: number[] = [];
  const withoutTaskLists: number[] = [];

  for (const example of spec) {
    if (skippedSet.has(example.example)) {
      continue;
    }
    if (renderForSpec(example.markdown, APP_DEFAULT) === example.html) {
      passed.push(example.example);
    } else {
      failed.push(example.example);
    }

    // 同一个用例在"关掉任务列表"的 profile 下失配吗？两个集合必须相等 ——
    // 这就是"打开任务列表在**本语料上**没有新增任何偏离"的**测量**，
    // 而不是一句注释里的保证。（本语料里含 `[ ]` / `[x]` 标记的用例如今是 0 个，
    // 所以差异集合理应一模一样；哪天语料或渲染器变了，这条会红。）
    if (renderForSpec(example.markdown, { linkify: true, taskLists: false }) !== example.html) {
      withoutTaskLists.push(example.example);
    }
  }

  // 双向断言。只断言"不多"不够 —— 某天某个用例被意外改好，账本会留下一条
  // 不再成立的记录，接着就变成一句没人再信的假话。
  assert.deepEqual(
    failed,
    [...LINKIFY_DIVERGENCE],
    '阅读视图 profile 下的失配集合变了：多出来的要查原因，' +
      '少掉的要从 LINKIFY_DIVERGENCE 里删掉',
  );

  assert.deepEqual(
    withoutTaskLists,
    failed,
    '开/关任务列表在本语料下产生了不同的失配集合 —— 那说明有裸用例里出现了任务标记，' +
      '而 CommonMark 门禁不该有这种东西（要么语料换了，要么判定规则太宽）',
  );

  // 反过来确认这套账没有把别的用例一并牺牲掉。
  assert.equal(passed.length + failed.length, spec.length - skipped.length);
});

/**
 * 装饰名单自检。
 *
 * 两张名单（剥掉 / 翻译）都必须**真的在渲染器里出现**，否则某天渲染器不再
 * 产出某个装饰，剥离与翻译空转，门禁依然全绿 —— 名单就成了一句空话。
 *
 * 样本文档必须覆盖到每一个装饰的出处，所以里面既有表格（`data-align`）、
 * 代码块（`data-language`/`data-block`）、图片（`loading`/`decoding`）、
 * 外链（`data-external`/`rel`）、也有标题（`id`/`data-level`）。
 */
test('装饰名单没有腐坏：剥掉的与翻译的都真的还在产出', () => {
  const { nodes } = renderDocument(`# 标题

- 项

\`\`\`js
x
\`\`\`

| 甲 | 乙 |
| :-- | --: |
| 1 | 2 |

![a](/i.png)

[外](https://example.com)
`);

  const present = new Set<string>();
  const walk = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (node.kind !== 'element') {
        continue;
      }
      for (const name of Object.keys(node.attrs)) {
        present.add(name);
      }
      walk(node.children);
    }
  };
  walk(nodes);

  const missing = [...DECORATIONS, ...DECORATION_ALIASES.keys()].filter(
    (name) => !present.has(name),
  );

  assert.deepEqual(
    missing,
    [],
    `这些属性在渲染器里已经不产出了，要从名单里删掉：${missing.join(', ')}`,
  );
});

test('原始 HTML 是转义后当文字显示，不是直通也不是执行', () => {
  // M0 的安全选择，把它写成断言而不是只写在注释里：
  // 引擎以 html: false 构造，所以尖括号会被转义成实体。
  assert.equal(renderForSpec('<div>hi</div>\n', STRICT_PROFILE), '<p>&lt;div&gt;hi&lt;/div&gt;</p>\n');
  assert.equal(renderForSpec('<script>alert(1)</script>\n', STRICT_PROFILE), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n');
});
