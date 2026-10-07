# MarkdownBuddy 真实导出验收样本

> 平台样本：macOS arm64 主机，MarkdownBuddy 0.1.0，验收日期 2026-10-05（Asia/Shanghai）。
> 这份文件故意把渲染器、导出器和降级路径会遇到的内容放在同一份原始 Markdown 中。

## 中文与 English

这是一段中文正文，包含 **粗体**、*斜体*、`inline code`、一个行内公式 $x^2 + y^2 = z^2$，以及 English text for mixed line breaking and punctuation.

<!-- 这是行内批注：导出时必须进入降级报告，不能出现在正文可见文本中。 -->

## Block formula

$$
E = mc^2
\\qquad
\\int_0^1 x^2 \, dx = \\frac{1}{3}
$$

## Code block

```typescript
export function greet(name: string): string {
  const message = `你好, ${name}`;
  return message;
}
console.log(greet("MarkdownBuddy"));
```

## Table

| 功能 | Format | 状态 |
| --- | --- | --- |
| HTML 单文件 | `html` | ready |
| Typst source | `typst` | candidate |
| Portable PDF | `pdf` | needs real engine |

## Mermaid

```mermaid
flowchart LR
  A[打开 Markdown] --> B{选择导出格式}
  B -->|HTML| C[写入单文件]
  B -->|Typst| D[写入 .typ]
  B -->|PDF| E[Typst compile]
```

## ECharts

```echarts
{"title":{"text":"导出验收"},"tooltip":{},"xAxis":{"type":"category","data":["HTML","Typst","PDF"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[1,1,0]}]}
```

## Local relative image

![本地相对图片](assets/source.png "验收样本图片")

图片路径必须相对于这份 Markdown 文件解析；PDF 只允许把源目录内的文件复制到私有 Typst `--root`。

## Footnote

导出链路需要保留脚注引用[^engine]，并在文末生成脚注区。

[^engine]: 真实 PDF 必须由已校验的 Typst 二进制生成；网络失败不得伪造成成功。

## HTML and unsupported syntax probes

<details>
<summary>Raw HTML probe</summary>

这段 raw HTML 用于验证不支持语法的可见降级。
</details>

~~删除线~~、==高亮候选==、`100%` 和 `C:\\notes\\中文.md` 都用于检查转义与保留。

## Long content

下面的段落用于让进度、分批 yield、覆盖旧文件和取消路径有足够的工作量。每一段保留不同的 marker，便于检查 HTML、Typst 和 PDF 是否丢字。

### 长文段 01

中文 marker-01：MarkdownBuddy 将原始 Markdown 作为唯一真源，导出层只能生成新文件，不能回写源文档。 English marker-01: the source document must remain byte stable.

### 长文段 02

中文 marker-02：HTML 目标是自包含单文件，资源内联失败时必须报告。 English marker-02: external references are inspected before writing.

### 长文段 03

中文 marker-03：Typst 目标是可复核的源码，版式与模板选择必须写进证据。 English marker-03: layout and tier are explicit inputs.

### 长文段 04

中文 marker-04：PDF 目标必须在同目录使用临时文件并原子替换。 English marker-04: a failed replacement restores the old output.

### 长文段 05

中文 marker-05：Mermaid 需要真实 DOM，无法渲染时要保留源码。 English marker-05: graph degradation must be visible.

### 长文段 06

中文 marker-06：ECharts 配置只认严格 JSON，坏配置不得变成空白图。 English marker-06: invalid chart data is reported.

### 长文段 07

中文 marker-07：公式失败时必须写回公式源码，而不是留下旧的 KaTeX 节点。 English marker-07: formula fallbacks are source preserving.

### 长文段 08

中文 marker-08：本地图片要有源目录边界，远程图片不能静默进入 PDF。 English marker-08: local asset boundaries are enforced.

### 长文段 09

中文 marker-09：脚注定义体需要经过 inline 工序，不能提前摘走。 English marker-09: footnote bodies remain parseable.

### 长文段 10

中文 marker-10：行内批注不是正文内容，导出报告需要说明它的处理结果。 English marker-10: annotations are explicit degradation records.

### 长文段 11

中文 marker-11：失败回滚要能证明旧文件哈希不变。 English marker-11: rollback evidence includes a before hash.

### 长文段 12

中文 marker-12：覆盖旧文件不能直接 truncate，否则编译失败会丢失旧成果。 English marker-12: replacement is atomic.

### 长文段 13

中文 marker-13：取消请求可能在下载阶段延迟生效，这个边界需要如实记录。 English marker-13: acquisition cancellation is not instantaneous.

### 长文段 14

中文 marker-14：编译超时必须终止子进程，并清理临时目录。 English marker-14: timeout cleanup is part of the contract.

### 长文段 15

中文 marker-15：完成后打开文件与定位文件是两个不同动作，都要有按钮结果。 English marker-15: open and reveal are separate outcomes.

### 长文段 16

中文 marker-16：来源文件的字节、行尾和编码不得因导出发生变化。 English marker-16: export is read-only for the Markdown source.

### 长文段 17

中文 marker-17：异常 Markdown 也要产生可读的降级产物。 English marker-17: malformed syntax must remain inspectable.

### 长文段 18

中文 marker-18：真实 WebView 证据与纯函数测试证据必须分开。 English marker-18: fixture tests do not prove native UI.

### 长文段 19

中文 marker-19：真实 Typst 版本、平台和哈希必须进入证据文件。 English marker-19: engine identity is auditable.

### 长文段 20

中文 marker-20：正式发布还需要 remote、CI run、签名制品和设备复核。 English marker-20: production readiness requires release evidence.

## Intentional malformed Markdown

*未闭合强调 marker-malformed-emphasis

[未闭合链接 marker-malformed-link

```text
未闭合围栏 marker-malformed-fence
