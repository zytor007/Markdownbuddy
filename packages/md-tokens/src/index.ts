/**
 * `@markdownbuddy/md-tokens` 的公开接口。
 *
 * 消费方通常只需要三样东西：
 *
 * 1. `dist/tokens.css` —— 全局引入一次，之后在样式里用 `var(--mb-…)`
 * 2. 本模块导出的令牌对象 —— 需要在 JS 里读数值时用（例如按字号算视口）
 * 3. `contrastRatio` / `colorOf` —— 写测试或做主题预览时用
 *
 * 一般**不需要**直接调用 `emitCss` / `emitJson`，那是 `pnpm tokens` 的事。
 */

export * from './tokens.ts';

export {
  colorOf,
  contrastRatio,
  failures,
  relativeLuminance,
  runChecks,
} from './validate.ts';
export type { CheckResult } from './validate.ts';

export { emitCss, emitJson } from './emit.ts';
