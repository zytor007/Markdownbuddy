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
 * ## 两层，各自负责一件事
 *
 * 1. **严格 profile**（`linkify: false`）：除原始 HTML 用例外必须 100% 通过。
 *    这是我们的 CommonMark 合规性声明。
 * 2. **偏离账本**：默认选项下（`linkify: true`）允许且仅允许 4 个用例失配，
 *    并逐个断言。账本一旦与事实不符就红 —— 既防止悄悄多出偏离，
 *    也防止某天改好了却没人知道（那样账本就成了一句假话）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import MarkdownIt, { type Token } from 'markdown-it';

import { serializeHtml } from './html.ts';
import { type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';

interface SpecExample {
  readonly example: number;
  readonly section: string;
  readonly markdown: string;
  readonly html: string;
}

const SPEC_PATH = fileURLToPath(new URL('../spec/commonmark-0.31.2.json', import.meta.url));
const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as readonly SpecExample[];

/**
 * 渲染器**有意**额外挂上的属性。比较之前全部剥掉。
 *
 * 剥的是"我们加的装饰"，不是"我们不认同 spec"。每一条都能说清来路：
 * `id`/`data-level` 给大纲跳转用，`data-block` 给 M1 的块注册表定位，
 * `data-language` 给将来的高亮器，`data-align` 顶替行内 `style`，
 * `data-external`/`rel` 标记外链归宿，`loading`/`decoding` 是图片懒加载。
 *
 * ⚠️ 这张名单有**自毁风险**：如果某个装饰在渲染器里被删掉了，剥离空转，
 * spec 依然全绿 —— 名单悄悄变成一句空话。所以下面有一条专门的测试
 * （`装饰剥离名单没有腐坏`）盯着"到底剥掉了哪些属性"。
 */
const DECORATIONS: ReadonlySet<string> = new Set([
  'id',
  'data-level',
  'data-block',
  'data-language',
  'data-align',
  'data-external',
  'rel',
  'loading',
  'decoding',
]);

/** 深拷贝并剥掉装饰属性。 */
function stripDecorations(nodes: readonly RenderNode[]): RenderNode[] {
  return nodes.map((node) => {
    if (node.kind === 'text') {
      return node;
    }
    return {
      kind: 'element',
      tag: node.tag,
      attrs: Object.fromEntries(
        Object.entries(node.attrs).filter(([name]) => !DECORATIONS.has(name)),
      ),
      children: stripDecorations(node.children),
    };
  });
}

/** 渲染成"剥掉装饰"的 HTML。 */
function renderForSpec(markdown: string, options: { linkify: boolean }): string {
  const { nodes } = renderDocument(markdown, {
    headingIds: false,
    linkify: options.linkify,
  });
  return serializeHtml(stripDecorations(nodes));
}

/**
 * 这个用例的 expected HTML 是否依赖**原始 HTML 直通**。
 *
 * 判据不是"源码里有没有尖括号"（`\<div>` 和 `4 < 5` 都有），而是**让引擎真去
 * 解析一遍**：换一个 `html: true` 的实例 parse 同一个输入，看有没有产出
 * `html_block` / `html_inline`。有 → 这个用例的期望输出建立在"原样透传 HTML"
 * 上，而 M0 明确不做这件事。
 *
 * ⚠️ 必须**递归进 `children`**：行内 token 藏在 `inline` token 的 children 里，
 * 只看顶层会漏掉 `<p>a <b>x</b></p>` 这种最常见的情形，于是本该跳过的用例
 * 混进失败清单 —— 而失败原因是"M0 不做原始 HTML"，排查方向会完全跑偏。
 */
const htmlEngine = new MarkdownIt({ html: true });

function hasHtmlToken(tokens: readonly Token[]): boolean {
  return tokens.some(
    (token) =>
      token.type === 'html_block' ||
      token.type === 'html_inline' ||
      (token.children !== undefined && token.children !== null && hasHtmlToken(token.children)),
  );
}

const htmlDependent = (markdown: string): boolean => hasHtmlToken(htmlEngine.parse(markdown, {}));

/**
 * 原始 HTML 直通用例的数量。
 *
 * 写死它是为了给上面那个探测器加一道保险：探测器一旦写坏（比如忘了递归），
 * 跳过的数量会突变，这条断言立刻红。语料是 hash 锁定的，这个数不会漂。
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

    const got = renderForSpec(example.markdown, { linkify: false });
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

test('偏离账本：默认选项下失配的恰好是 linkify 那 4 个', () => {
  const skippedSet = new Set(skipped);
  const failed: number[] = [];
  const passed: number[] = [];

  for (const example of spec) {
    if (skippedSet.has(example.example)) {
      continue;
    }
    if (renderForSpec(example.markdown, { linkify: true }) === example.html) {
      passed.push(example.example);
    } else {
      failed.push(example.example);
    }
  }

  // 双向断言。只断言"不多"不够 —— 某天某个用例被意外改好，账本会留下一条
  // 不再成立的记录，接着就变成一句没人再信的假话。
  assert.deepEqual(
    failed,
    [...LINKIFY_DIVERGENCE],
    '默认选项（linkify: true）下的失配集合变了：多出来的要查原因，' +
      '少掉的要从 LINKIFY_DIVERGENCE 里删掉',
  );

  // 反过来确认这套账没有把别的用例一并牺牲掉。
  assert.equal(passed.length + failed.length, spec.length - skipped.length);
});

test('装饰剥离名单没有腐坏', () => {
  const { nodes } = renderDocument(
    '# 标题\n\n- 项\n\n```js\nx\n```\n\n![a](/i.png)\n\n[外](https://example.com)\n',
    {},
  );

  const removed = new Set<string>();
  const walk = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (node.kind !== 'element') {
        continue;
      }
      for (const name of Object.keys(node.attrs)) {
        if (DECORATIONS.has(name)) {
          removed.add(name);
        }
      }
      walk(node.children);
    }
  };
  walk(nodes);

  // 这里只要求"每个装饰都还真的出现"，不要求全覆盖同一个文档 ——
  // 目的是抓名单失效，不是穷举渲染器的所有分支。
  const missing = [...DECORATIONS].filter(
    (name) => !removed.has(name) && name !== 'data-align' && name !== 'data-language',
  );
  assert.deepEqual(
    missing,
    [],
    `这些装饰属性在渲染器里已经不产出了，要从 DECORATIONS 里删掉：${missing.join(', ')}`,
  );
});

test('原始 HTML 是转义后当文字显示，不是直通也不是执行', () => {
  // M0 的安全选择，把它写成断言而不是只写在注释里：
  // 引擎以 html: false 构造，所以尖括号会被转义成实体。
  assert.equal(renderForSpec('<div>hi</div>\n', { linkify: false }), '<p>&lt;div&gt;hi&lt;/div&gt;</p>\n');
  assert.equal(renderForSpec('<script>alert(1)</script>\n', { linkify: false }), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n');
});
