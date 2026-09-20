# `@markdownbuddy/md-render`

Markdown 静态渲染器：把 Markdown 变成**平台无关的渲染树**，外加一个把渲染树落到
DOM 上的薄适配层。

## 分层结构

```text
slug.ts         锚点生成（保留汉字，重名自动编号）
node.ts         渲染树的数据结构（纯数据，可序列化）
render.ts       markdown-it token → 渲染树        ← 核心，零 DOM 依赖
tasklist.ts     渲染树 → 任务列表形态（GFM 扩展）   ← 纯数据工序，不占 token 流
callout.ts      渲染树 → 提示框形态（GitHub alert） ← 纯数据工序，不占 token 流
footnote.ts     markdown-it 规则 → 脚注 token       ← 唯一注册引擎规则的地方
html.ts         渲染树 → HTML 字符串               ← 与 cmark 逐字节对齐
mount.ts        渲染树 → 真实 DOM                 ← 唯一的平台适配层
spec-compare.ts 两份规范语料共用的对拍管道（只在测试里用）
```

`footnote.ts` 是**唯一**不走"渲染树工序"的扩展，它注册 markdown-it 的块 / 行内 / core
三条规则。原因不是偏爱引擎 API：裸 markdown-it 会把 `[^1]: …` 当成 CommonMark 的
**链接引用定义**吃掉（定义进 `env.references`、不进 token 流，正文被百分号编码成 URL），
在渲染树上再也拿不回来 —— 只能在 token 流之前拦。它同时也是**唯一**要在最后一刻
把定义那一段从流里摘走的能力（早摘一步会让定义体的行内解析整个跳过，症状是
`<li><p></p></li>`：正文一个字都没有，也不报错）。理由与踩坑记在 `src/footnote.ts` 文件头。

`html.ts` 不是"顺手加的一个导出"，它同时承担两件事：导出 HTML 的能力，
以及**让正确性可以被验证** —— 有了它才能拿 CommonMark 官方 spec 做精确比对。

`spec-compare.ts` 存在的唯一理由是**别让两张剥离名单各自漂移**：CommonMark 与
GFM 两个门禁做的是同一件事，剥离逻辑写两份的话，一边为了让自己绿而加了一条，
另一边并不知道。共用一份，任何放宽都同时作用在两个门禁上。

## 两条落地路径必须一致

渲染树有两个去处：`html.ts` 拼成字符串（导出用），`mount.ts` 建成真实 DOM
（阅读视图用）。**两条路径都得对，而且必须一致** —— 用户看到的是后者。
1166 条规范断言守的只是前者，`mount.ts` 一度是零覆盖的盲区：属性名写错、
子节点顺序反了、空元素被塞了子节点，规范断言一条都测不出来。

`mount.test.ts` 拿两份语料（**1324 条**）逐条走一遍 `mount.ts`，把建出来的 DOM 树
再喂回 `serializeHtml`，与直接用渲染树序列化的结果比。既然 `html.ts` 已被规范
断言守住，这条等式成立就意味着 `mount.ts` 被**传递地**证明了。

没有 jsdom：`mount.ts` 一共只用 6 个 DOM API，测试用一个**录制式替身**实现它们
（不是 mock —— `mount.ts` 一行都不用改）。它同时把三条约定变成断言：

* `renderInto` 只 `replaceChildren` 容器**一次**，绝不逐个 `append`（§6.3 首屏预算）
* 文本节点一律原文，**不走转义层**（"没有转义层"这句话的可执行形式）
* 属性值一律是字符串（markdown-it 会给有序列表塞数字型的 `start`）

上面这条等式连同这三条约定，都做过**突变验证**：改坏属性名 / 反转子节点顺序 /
退回逐个 append / 截断文本，测试分别红 1–2 项。不会红的测试等于没有测试。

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
  // linkify / taskLists / headingIds 默认都是"阅读视图"口径（都开）。
  // 对拍时逐个关掉 —— 关掉什么由 spec-compare.ts 的 SpecProfile 显式声明，
  // 那里刻意不留默认值，免得有人把"门禁绿"读成"阅读视图对"。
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
* **核心不碰 DOM**：`slug` / `node` / `render` / `tasklist` / `callout` / `footnote` /
  `html` / `spec-compare` 不引用任何 DOM 或框架 API。
* **两份规范一致性**：CommonMark 0.31.2 与 GFM 0.29 的官方用例精确通过（见下）。
  两条门禁各自抓住过对方抓不到的缺陷。

## 一致性门禁

两份语料，同一个做法：拿官方用例做**精确字符串比对**，**中间没有规范化器**。

```bash
node --test src/spec.test.ts       # CommonMark 0.31.2 · 652 用例
node --test src/spec-gfm.test.ts   # GFM 0.29 · 672 用例
```

`html.ts` 的输出刻意对齐 cmark（换行位置、`<br />` 写法、正文里的 `"` 也转义），
所以可以直接 `assert.equal`。这一点是刻意的：HTML 测试常见的"忽略空白与属性顺序"
的规范化器，会随着每次"先让它绿"的妥协越变越宽，最后什么都测不出来。

### CommonMark 0.31.2

| 分类 | 数量 | 说明 |
|---|---|---|
| 精确通过 | **580** | 严格 profile（`linkify: false`、`headingIds: false`）下逐字节一致 |
| 跳过 | 72 | expected 依赖**原始 HTML 直通**，而 M0 明确不做（`html: false`）。判据是"换一个 `html: true` 的引擎 parse 一遍，看是否产出 `html_block`/`html_inline`"，不是猜 |
| 偏离 | 4 | 全部由 `linkify: true` 引起（`#602` `#608` `#611` `#612`），逐个列出并双向断言 |

### GFM 0.29

| 分类 | 数量 | 说明 |
|---|---|---|
| 精确通过 | **588** | 裸用例走严格 profile；`autolink` 后缀的 11 条额外打开裸域名识别，`disabled` 后缀的 2 条额外打开任务列表 |
| 跳过 | 72 | 同 CommonMark —— 原始 HTML 直通（含 `tagfilter` 那 1 条） |
| 账本 | 12 | 两类，见下 |
| | **672** | 其中带扩展后缀的 24 条（`table` 8 · `autolink` 11 · `strikethrough` 2 · `disabled` 2 · `tagfilter` 1） |

**为什么要留两份语料**：GFM 的 648 个裸用例就是 CommonMark 的核心部分，看起来完全
重叠 —— 但 GFM 门禁上线时**立刻抓到 3 个 CommonMark 一个都没覆盖到的真缺陷**：

```text
"```\naaa"   围栏一直延伸到文件末尾、文件末尾没有换行。
             cmark 保证代码块内容以 \n 结尾，我们短了一个。
```

另外两处保真问题：删除线输出 `<s>` 而非 cmark-gfm / GitHub 的 `<del>`；表格对齐被
翻译成 `data-align` 后**在比较里被整体丢弃**，等于从来没测过对齐（现在改成把
`data-align` 翻译回规范的 `align`，比剥掉更严）。结论：**"核心部分重叠"不等于
"语料可以只留一份"**。

**账本两类，全部逐条双向断言**（多一个要查原因，少一个要销账）：

| 类别 | 条数 | 说明 |
|---|---|---|
| GFM 语料自身过时 | 9 | `#398 #426 #434 #435 #436 #473 #474 #475 #477`。这批输入的期望与 CommonMark 0.29（GFM 0.29 的母规范）和 0.31.2 **都**冲突：两版母规范期望的都是嵌套的 `<strong><strong>`，spec.txt 写的却是单层 —— 它连自己紧邻的正文（"strong emphasis within strong emphasis is possible"）都自相矛盾。有一条测试拿 CommonMark 语料交叉验证这件事，别让这句话只剩注释 |
| `linkify-it` 启发式差异 | 3 | `#625 #626 #630`。第三方 `linkify-it` 与 cmark-gfm 的 autolink 扩展在括号配平、实体结尾、邮箱局部三处不一致。不在我们的代码里，也不值得为三个边角自研 autolink 匹配器 |

**销过一笔账**：`#279 #280`（任务列表）原本是第三类。T4a 在渲染树上补了这道工序
（`tasklist.ts`），两条用例现在逐字节通过，于是销账 —— GFM 门禁 588 通过、账本 12 条。
销账不是删一行：`TASKLIST_EXAMPLES` 保留了两条的反向断言（仍在语料里、仍带 `disabled`
后缀、期望里仍有 `<input>`、且**不在**账本上），并与 `SUFFIX_COUNTS` 交叉核对条数 ——
不然"把数组清空"也能让"不在账本上"这句话全绿。

### 语料怎么来的

两份都是 vendored 的（提交进仓库），不是测试时下载 —— 正确性门禁不该依赖网络。

```bash
pnpm spec:check         # CommonMark：锁定下载到的原始字节 sha256
pnpm spec:gfm:check     # GFM：锁定转换产物的 sha256
pnpm spec:update        # 换 CommonMark 语料（改完同步 spec.test.ts 的计数）
pnpm spec:gfm:update    # 换 GFM 语料（改完同步 spec-gfm.test.ts 的计数与账本）
```

**两者锁的东西不同，因为出错的地方不同**：CommonMark 官方直接提供 `spec.json`，
拿回来原样存盘即可，出错点只在"下载"；GFM 官方**只发 `spec.txt`**，JSON 是我们
自己转的，出错点在"转换"。锁产物等于把"转换器某天被改坏"也一起挡住。

⚠️ GFM 的围栏有**六种后缀**，不是一种：

```text
…… example              648 个   全部 GFM 扩展都开
…… example table          8 个   只开 table
…… example autolink      11 个   只开 autolink
…… example disabled       2 个   任务列表
…… example strikethrough  2 个
…… example tagfilter      1 个
```

第一版提取器只认裸 `example`，静默得到 648 —— 而 648 看起来完全正常。所以数量
守卫写的是**精确等于 672**，"少于 600 就报错"那种模糊守卫接不住精确的漏法。
后缀也不只是元数据：`example disabled` 的期望输出建立在"任务列表是任务列表"之上，
拿全开的引擎去渲染必然对不上 —— 丢掉后缀等于丢掉了比较的前提。

## M0 的能力边界

已覆盖：标题 · 段落 · 有序/无序列表（嵌套、紧凑与松散）· 引用 · 链接 · 图片 ·
分割线 · 行内代码 · 强调 · 删除线（`<del>`）· 围栏代码块（纯文本）· 表格（朴素
语义表格）· GFM autolink（含裸域名 `www.example.com`）· **GFM 任务列表**
（`- [ ] foo` / `- [x] foo`，T4a 起）· **提示框**（`> [!NOTE]` 等五种，T4b 起）。

**两处刻意的"保底"而非"成品"**：

* **表格**在 M1 由 `md-blocks-table` 的网格整体替换（sticky 表头、列级数字对齐、
  列宽稳定算法）。这里先渲染成朴素语义表格，唯一目的**是不让内容凭空消失**。
* **围栏代码块**在 M1 由 `md-blocks-code` 换成 Prism + Worker 高亮。这里渲染成
  纯文本，同样只为保住内容。

**刻意不做**：原始 HTML 不渲染（引擎以 `html: false` 构造，标签作为可见文本出现）。
这是 M0 的安全选择 —— 没有 HTML 解析器就没有 XSS 面。将来要做，也应该是显式开关
加白名单清洗，而不是默认行为。GFM 的 **tagfilter** 同属"不做"，已在账本上明确记账；
**任务列表**与**提示框**曾经也在这一列，T4a / T4b 做完后从"不做"移到了上面那条"已覆盖"里。

⚠️ 任务列表有三处**已知偏离**（详见 `src/tasklist.ts` 文件头，不靠口头相传）：
`- [ ] ` 行尾带空格时不认（markdown-it 先吃掉了行尾空白，树里已无法区分）·
不产 `class="task-list-item"`（GitHub 网页版有、GFM 规范没有，而门禁逐字节比）·
松列表形态跟 **cmark-gfm** 不跟 GitHub 网页版（后者会把 checkbox 挪进 `<p>`）。

⚠️ 提示框是**唯一一个门禁零覆盖**的能力 —— GFM 0.29 规范里根本没有 alert，
两份语料里唯一含 `[!` 的两条是链接套图片。所以它的规则全部来自**参考实现实测**
（GitHub 官方 `POST /markdown`，30 个探针），逐条挂在 `src/callout.ts` 文件头。
两处**有意偏离**：保留 `<blockquote>` + `data-callout="类型"`（不换成 GitHub 那套
`<div class="markdown-alert">` + octicon 标题行）· 不加 `class`（纯数据属性，两条
落地路径按同一选择器命中）。另外我们**跟 GitHub 不跟 Obsidian**：嵌套引用里的
`> > [!NOTE]` 与列表内的 `- > [!NOTE]` 都**不认**。

⚠️ **块内界面状态活在 `mount` 的闭包里，不在应用层**（`src/code/chrome.ts` 与
`src/blocks.ts` 两处注释都指向本段）：代码块的**折叠态**、表格的**排序 / 筛选 /
列显隐**都记在该块 `mount` 的闭包变量上，而虚拟化会把滚出视口的块**拆掉重建** ⇒
块滚出去再滚回来，它**回到初始态**（折叠的展开、藏掉的列回来、筛掉的行回来）。
**不报错** —— 症状只是"我明明藏了那一列"。要跨卸载保住，得把这些状态挪进应用层
store（`apps/desktop/src/app/store.ts`），**今天没做**。
⚠️ 与此**不是**一回事的是筛选输入框里那份**草稿**：用户打了一半的 `1.` 不是合法条件，
那是界面层内部的草稿、不是"跨卸载的记忆"，所以它留在 DOM 里（见
`src/table/paint.ts` 的 `paintMenu`）。

## 测试

```bash
pnpm --filter @markdownbuddy/md-render test    # 392 个用例，不需要 jsdom
pnpm --filter @markdownbuddy/md-render check   # tsc
```

`npm test` 的 glob 是 `src/*.test.ts src/code/*.test.ts src/table/*.test.ts` —— 一共 **392** 条，
分成 23 个文件。分布（按文件）：

| 区域 | 条数 | 文件 |
|---|---|---|
| 核心渲染 | 158 | `render` 31 · `callout` 27 · `registry` 20 · `blocks` 19 · `block` 12 · `html` 10 · `mount` 6 · `spec-gfm` 6 · `spec` 5 · `tasklist` 22 |
| `code/` | 128 | `prism` 31 · `highlight` 26 · `worker-protocol` 22 · `plan` 19 · `fold` 16 · `language` 14 |
| `table/` | 106 | `sort` 23 · `number` 20 · `width` 18 · `columns` 16 · `model` 16 · `plan` 13 |

两个规范门禁（`spec` / `spec-gfm`）本身只有十几条，但它们**各自跑一遍整份语料**
（652 + 672 条输入逐条与规范期望逐字节比）。
`html.test.ts` 直接对着渲染树钉序列化器的契约（转义顺序、属性顺序、空元素写法、
块级换行）；`mount.test.ts` 钉两条落地路径的一致性。
