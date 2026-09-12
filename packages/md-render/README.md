# `@markdownbuddy/md-render`

Markdown 静态渲染器：把 Markdown 变成**平台无关的渲染树**，外加一个把渲染树落到
DOM 上的薄适配层。

## 三层结构

```text
slug.ts     锚点生成（保留汉字，重名自动编号）
node.ts     渲染树的数据结构（纯数据，可序列化）
render.ts   markdown-it token → 渲染树        ← 核心，零 DOM 依赖
mount.ts    渲染树 → 真实 DOM                 ← 唯一的平台适配层
```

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
* **无实体转义层**：文本走 `createTextNode`，结构化建节点。字符串拼 HTML 才有
  转义问题，这条路线上它不存在，也就不存在"忘了转义"的 bug。
* **核心不碰 DOM**：`slug` / `node` / `render` 不引用任何 DOM 或框架 API。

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
node --test src/*.test.ts     # 30 个用例，不需要 jsdom
pnpm run check                # tsc --noEmit
```
