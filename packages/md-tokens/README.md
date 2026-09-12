# @markdownbuddy/md-tokens

MarkdownBuddy 的设计令牌，以及**可执行的排版规范检查**。

## 为什么有个包

排版规范如果散落在各处 CSS 里，它就不是规范，只是一堆巧合。这里把规范收成数据，
于是能被程序检查：对比度不够、正文字号小于 16px、行高跑出区间、西文排到中文后面，
都会让 `pnpm tokens` **直接失败**，而不是等用户看出来。

## 用法

```sh
pnpm tokens            # 校验 + 生成 dist/tokens.css 与 dist/tokens.json
pnpm --filter @markdownbuddy/md-tokens test    # 只跑测试
```

前端里：

```ts
import '@markdownbuddy/md-tokens/css';
```

之后样式里只用变量，**不要写十六进制颜色或魔法数字**：

```css
.prose {
  font-family: var(--mb-font-sans);
  font-size: var(--mb-text-prose);
  line-height: var(--mb-leading-cjk);
  max-width: var(--mb-measure-cjk);
  font-feature-settings: var(--mb-font-features-cjk);
}
```

## 零依赖

Node 22 自带 TypeScript 类型剥离，所以 `node src/build.ts` 直接就能跑 ——
没有打包器、没有构建器、没有 `ts-node`。代价是只能用**可擦除语法**
（不能用 `enum` / `namespace` / 参数属性），`tsconfig.json` 的
`erasableSyntaxOnly` 会把这条约束钉住。

## 主题

`tokens.css` 同时支持三种切换方式，优先级从低到高：

```html
<!-- 跟随系统（默认，不需要任何属性） -->
<html>
<!-- 显式指定，会压过系统偏好 -->
<html data-mb-theme="dark">
```

显式指定能压过系统偏好，靠的是媒体查询里那条 `:where()` —— 它把选择器权重压到
与显式主题同级，再由源码顺序决定胜负。**去掉 `:where()` 会让"系统深色 + 手动切浅色"
失效**，而且只在深色系统的机器上复现。测试里有专门的护栏。

## 几个不要改错的地方

| 位置 | 为什么 |
|---|---|
| `fontStacks` 的 `latin` / `cjk` 分开存 | 中文字体排前面会让**英文**也用中文字体渲染。拆开后"西文在前"是结构保证，不是纪律 |
| `measure` 两种口径 | 西文按字符数（`ch`），中文按汉字数（`rem`，一个汉字 = 1em）。**别把 66 这个数字搬给中文** |
| `lineHeights.cjk` 比 `latin` 大 | 汉字是满方格、没有升部降部，行距必须更松 |
| 正文字重 ≥ 400 | Windows ClearType 渲染细字重会发虚，且 `-webkit-font-smoothing` 在 Windows 无效 |
| `--mb-prose-para-gap` 用 `em` | 段距必须随字号缩放。约束是"行高的 0.5–1 倍"，校验会换算后检查 |

## 生成物

`dist/` 里的东西**不要手改**，源头永远是 `src/tokens.ts`。改完跑 `pnpm tokens`。
