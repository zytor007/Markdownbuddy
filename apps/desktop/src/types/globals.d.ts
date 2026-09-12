/**
 * 环境声明。
 *
 * 只为一件事存在：`@markdownbuddy/md-tokens` 通过 `exports` 暴露的是
 * `./css → ./dist/tokens.css` 这个**子路径**，而 `vite/client` 自带的
 * `declare module '*.css'` 通配只匹配以 `.css` 结尾的说明符，匹配不到
 * `.../md-tokens/css`。于是 TypeScript 会报"找不到模块"。
 *
 * 不能改成直接写文件路径（`.../md-tokens/dist/tokens.css`）绕过 —— 包一旦
 * 声明了 `exports`，未列出的子路径就是**被封禁**的，那样写会让 Vite 解析失败。
 *
 * 所以在这里补一条声明。它只影响类型检查，运行时什么都没变。
 */

declare module '@markdownbuddy/md-tokens/css';
