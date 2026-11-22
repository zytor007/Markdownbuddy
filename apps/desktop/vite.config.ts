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
    // Source maps are not uploaded to a crash service and must not enter frontendDist.
    sourcemap: false,

    // 公式渲染器在文档模块内同步工作。欢迎页单独加载，MathJax 和图引擎
    // 通过文档或导出操作载入。分块门禁检查构建后的模块依赖。
    chunkSizeWarningLimit: 3072,
  },

  // Vite 清屏会把 Rust 的编译警告一起擦掉，而那些正是最需要的。
  clearScreen: false,
});
