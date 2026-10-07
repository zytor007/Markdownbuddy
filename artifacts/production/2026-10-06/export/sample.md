# MarkdownBuddy 生产导出验收样本

这是一份同时覆盖中英文、公式、代码、表格、图形、图片、脚注、行内批注、异常 Markdown 和长文的真实样本。

English paragraph: MarkdownBuddy export acceptance checks Unicode, inline `code`, and a long document path.

行内公式：$E=mc^2$，块级公式：

$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$

## 代码块

```rust
fn main() {
    println!("你好, MarkdownBuddy");
}
```

## 表格

| 项目 | 值 | 状态 |
| --- | ---: | :---: |
| 中文 | 2026 | ✅ |
| English | 42 | ready |

## Mermaid

```mermaid
flowchart LR
    A[Markdown] --> B{Export}
    B -->|HTML| C[Single file]
    B -->|Typst| D[Source]
    B -->|PDF| E[Typst engine]
```

## ECharts

```echarts
{"title":{"text":"Export latency"},"xAxis":{"type":"category","data":["HTML","Typst","PDF"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[12,34,56]}]}
```

## 本地相对图片

![验收图片](./sample-image.svg "相对路径图片")

脚注引用[^1]，以及行内批注 <!-- 需要在导出证据里报告降级或保留 -->。

## 异常 Markdown

<unclosed-tag>

```unknown-language
not actually highlighted
```

> 引用没有结束

---

## 长文内容

这一段用于拉长样本并观察滚动、进度和输出完整性。MarkdownBuddy 必须保留原始 Markdown 的可见语义；任何 Mermaid、ECharts、公式、HTML 或图片不支持时，都要给出明确降级报告，不能静默删除。为覆盖长文路径，下面重复若干段中英文混排内容。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

[^1]: 这是脚注：它必须在 HTML / Typst / PDF 验收记录中可追踪。
