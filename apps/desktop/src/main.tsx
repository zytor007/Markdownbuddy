/**
 * 渲染入口。
 *
 * 这里的顺序是有讲究的，不是随手写的：
 *
 * 1. **先同步套用缓存的偏好**，再做别的任何事。主题必须在第一次绘制之前贴到
 *    `<html>` 上，否则选了暗色而系统是亮色的用户会看到一次白闪。
 *    缓存读的是 localStorage（同步），不是会话文件（异步 IPC）—— 这正是
 *    那份额外缓存存在的唯一理由，详见 `preferences.ts`。
 * 2. 然后才导入样式与渲染。样式放在偏好之后导入无所谓（两者都在绘制前完成），
 *    但把偏好放在最前面能让这个约束一眼可见。
 * 3. 会话文件仍会在 `bootstrap` 里异步读到并覆盖一次偏好 —— 会话才是权威。
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { applyPreferences, readFirstPaintPreferences } from './app/preferences.ts';

// 设计令牌是唯一的颜色/字号/间距来源。这里不做任何覆盖，
// 应用自己的样式全部写在 app.css 里，并且只用 var(--mb-*) 取值。
import '@markdownbuddy/md-tokens/css';

// KaTeX 的样式表带**自己的字体文件**（数学字形的度量与正文字体不通用，
// 换字体等于公式排版全错），Vite 会把那些 woff2 一起打包进来。
//
// 它的位置**必须**在 app.css 之前：app.css 里有几条针对 `.katex` 的覆盖
// （字号、块级公式的居中与横向滚动），靠的就是"后来者胜"。
import 'katex/dist/katex.min.css';
import './styles/app.css';

import { App } from './app/App.tsx';

// ⚠️ 用 `readFirstPaintPreferences()` 而不是 `readCachedPreferences()`：后者在缓存没说时
// 会把语言填成产品默认（中文），而英文用户会先看到一帧中文。
applyPreferences(readFirstPaintPreferences());

const container = document.getElementById('root');

if (!container) {
  // 只有 index.html 被改坏时才会走到这里。明确报出来，别让用户面对白屏。
  throw new Error('找不到 #root 挂载点，index.html 可能被改动过。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
