# `@markdownbuddy/md-render`

Markdown 静态渲染器：把 Markdown 变成**平台无关的渲染树**，外加一个把渲染树落到
DOM 上的薄适配层。

## 四层结构

```text
slug.ts     锚点生成（保留汉字，重名自动编号）
node.ts     渲染树的数据结构（纯数据，可序列化）
render.ts   markdown-it token → 渲染树        ← 核心，零 DOM 依赖
html.ts     渲染树 → HTML 字符串               ← 与 cmark 逐字节对齐
mount.ts    渲染树 → 真实 DOM                 ← 唯一的平台适配层
```

`html.ts` 不是"顺手加的一个导出"，它同时承担两件事：导出 HTML 的能力，
以及**让正确性可以被验证** —— 有了它才能拿 CommonMark 官方 spec 做精确比对。

## 为什么不直接产出 DOM 或 React 元素

这是这个包最重要的一个决定，值得写清楚。

| 方案 | 问题 |
|---|---|
| 直接产出 DOM 节点 | 解析逻辑绑死浏览器。`node --test` 里没有 `document`，每个渲染测试都得拖进 jsdom —— 而渲染规则恰恰是最该被大量、快速覆盖的部分 |
| 产出 React 元素 | 把**文档正文**交给 React 协调器。而实施方案 §4.2 给块插件定的契约是 `mount(el): { update?, destroy }`，§4.6 的块级虚拟化（Fenwick 高度索引、视口优先挂载）也要由渲染器自己持有。用 React 元素描述两万个块，等于把挂载时机让给 React —— M2 做虚拟化时只能重写 |
| **产出纯数据（本包的选择）** | 零依赖、可序列化、挂载时机完全可控 |

三条好处：能在裸 Node 里跑测试、能原样跨 Worker 边界传递（§4.1 的解析流程在
Worker 里）、M2 的虚拟化只要挑一部分节点交给 `mount.ts` 就行。

## 用法

```ts
import { renderDocument, renderInto } from '@markdownbuddy/md-render';

const { nodes, headings } = renderDocument(markdown, {
  // 本地图片在 WebView 里默认加载不了，交给调用方转成 asset 协议地址。
  resolveImage: (src) => convertFileSrc(new URL(src, baseDir).pathname),
});

// 桌面端：一次性挂到容器里
renderInto(container, nodes);

// 大纲侧栏：直接用 headings（已按文档顺序、层级由 level 表达）
for (const heading of headings) {
  outline.append(anchor(heading.id, heading.level, heading.text));
}
```

## 保证

* **确定性**：同一份输入每次得到完全相同的输出，锚点编号也确定。大纲里的链接
  与正文标题的 `id` 必须永远对得上，否则"跳到第四个标题"会因为重新解析而错位。
* **无实体转义层**：走 `mount.ts` 时文本经 `createTextNode` 结构化建节点，转义层
  根本不存在，也就不存在"忘了转义"的 bug。走 `html.ts` 拼字符串时才需要转义，
  那边由一个统一的 `escapeHtml` 负责。
* **核心不碰 DOM**：`slug` / `node` / `render` / `html` 不引用任何 DOM 或框架 API。
* **CommonMark 一致性**：580 个官方用例精确通过（见下）。

## CommonMark 一致性

```bash
node --test src/spec.test.ts
```

拿 CommonMark 0.31.2 的官方 652 个用例做精确字符串比对。**中间没有规范化器** ——
`html.ts` 的输出刻意对齐 cmark（换行位置、`<br />` 写法、正文里的 `"` 也转义），
所以可以直接 `assert.equal`。这一点是刻意的：HTML 测试常见的"忽略空白与属性顺序"
的规范化器，会随着每次"先让它绿"的妥协越变越宽，最后什么都测不出来。

652 个用例分成三块：

| 分类 | 数量 | 说明 |
|---|---|---|
| 精确通过 | **580** | 严格 profile（`linkify: false`、`headingIds: false`）下逐字节一致 |
| 跳过 | 72 | expected 依赖**原始 HTML 直通**，而 M0 明确不做（`html: false`）。判据是"换一个 `html: true` 的引擎 parse 一遍，看是否产出 `html_block`/`html_inline`"，不是猜 |
| 偏离 | 4 | 全部由 `linkify: true` 引起，逐个列出并双向断言 |

**偏离账本**（`spec.test.ts` 里的 `LINKIFY_DIVERGENCE`）是双向的：多一个要查原因，
少一个要从名单里删掉。单向断言会让"已经改好的用例"永远留在名单里，名单就成了一句
假话。

语料是 vendored 的（`spec/commonmark-0.31.2.json`），不是测试时下载 ——
正确性门禁不该依赖网络。刷新与校验：

```bash
node tools/fetch-spec.mjs --check     # CI 里跑，锁定 sha256
node tools/fetch-spec.mjs --update    # 换语料（改完记得同步 spec.test.ts 的计数）
```

## M0 的能力边界

已覆盖：标题 · 段落 · 有序/无序列表（嵌套、紧凑与松散）· 引用 · 链接 · 图片 ·
分割线 · 行内代码 · 强调 · 删除线 · 围栏代码块（纯文本）· 表格（朴素语义表格）·
GFM autolink（裸 URL）。

**两处刻意的"保底"而非"成品"**：

* **表格**在 M1 由 `md-blocks-table` 的网格整体替换（sticky 表头、列级数字对齐、
  列宽稳定算法）。这里先渲染成朴素语义表格，唯一目的**是不让内容凭空消失**。
* **围栏代码块**在 M1 由 `md-blocks-code` 换成 Prism + Worker 高亮。这里渲染成
  纯文本，同样只为保住内容。

**刻意不做**：原始 HTML 不渲染（引擎以 `html: false` 构造，标签作为可见文本出现）。
这是 M0 的安全选择 —— 没有 HTML 解析器就没有 XSS 面。将来要做，也应该是显式开关
加白名单清洗，而不是默认行为。

## 测试

```bash
node --test src/*.test.ts     # 45 个用例，不需要 jsdom
pnpm run check                # tsc --noEmit
```

其中 5 个是一致性门禁（含 652 个 spec 用例逐条比对），10 个直接对着渲染树钉
序列化器的契约（转义、属性顺序、空元素写法、块级换行）。
