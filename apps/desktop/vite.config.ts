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

    // 默认那条 500 KB 的警告线是给**网页首屏**定的，与桌面端的加载模型无关：
    // WebView 从磁盘经 asset 协议读，省下的字节换不到任何等待时间。
    //
    // 两个渲染器都是静态 import，这是**渲染契约**逼出来的，不是疏忽：
    // 行内公式在建树时同步渲染（延迟会让整段重排），块级走同步的 `registry.mount()`。
    // 所以"遇到公式再动态加载"这条路根本走不通 —— 详见 `src/reading/math.ts`。
    //
    // 现在的基线（2026-09-14 实测 `pnpm --filter @markdownbuddy/desktop run build`）：
    //   index-*.js  2,461.28 kB（gzip 843.05 kB）
    // 构成：KaTeX（`katex.min.js` 266 KB）+ MathJax v3 的 `mathjax-full`（含 TeX 输入
    // 编译器的全量包与 SVG 字体数据，是这里的大头）。MathJax 为什么是 v3 而不是 v4
    // 的 10 MB 动态字体，写在 `packages/md-render/src/math/mathjax.ts` 文件头。
    //
    // 上限定在 3 MB：比基线高约 600 KB。这条警告以后再响，就该意味着
    // "有人又塞了 600 KB 进来"，而不是"我们知道自己比 500 KB 大"。
    // 若哪天真越过 3 MB，先问是不是把 MathJax 的包清单写宽了（我们只要
    // AllPackages 减掉九个排除项再加 physics/colorv2），而不是直接把线再抬一次。
    chunkSizeWarningLimit: 3072,
  },

  // Vite 清屏会把 Rust 的编译警告一起擦掉，而那些正是最需要的。
  clearScreen: false,
});
