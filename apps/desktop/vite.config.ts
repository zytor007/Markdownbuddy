import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],

  // Tauri 在开发模式下按这个固定地址加载前端，端口被占用时应当直接失败，
  // 而不是悄悄换一个 —— 换了端口 Tauri 就加载不到，表现成"白屏"，
  // 排查成本远高于一句端口冲突的报错。
  server: {
    port: 1420,
    strictPort: true,
    // Rust 侧的重新编译由 Tauri 自己盯着；让 Vite 也去 watch 会触发多余的整页刷新。
    watch: { ignored: ['**/src-tauri/**'] },
  },

  build: {
    // WebView2 是 Chromium 内核，target 可以给得比传统浏览器激进；
    // macOS 的 WKWebView 与 Linux 的 WebKitGTK 也都在 ES2022 之上。
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    // 发布时另出 sourcemap 供崩溃定位；体积预算 15MB 放得下。
    sourcemap: true,

    // 默认那条 500 KB 的警告线是给**网页首屏**定的，与桌面端的加载模型无关：
    // WebView 从磁盘经 asset 协议读，省下的字节换不到任何等待时间。
    // 越过它的是 KaTeX（`katex.min.js` 266 KB，占未压缩包的四成）——
    // 为什么静态 import 而不是遇到公式再加载，理由写在 `src/reading/math.ts`。
    //
    // 仍然留一个上限（1 MB）：这条警告以后再响，就该意味着"有人又塞了
    // 三百 KB 进来"，而不是"我们知道自己比 500 KB 大"。
    chunkSizeWarningLimit: 1024,
  },

  // Vite 清屏会把 Rust 的编译警告一起擦掉，而那些正是最需要的。
  clearScreen: false,
});
