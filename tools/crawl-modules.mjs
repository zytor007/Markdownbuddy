// 从 Vite dev server 递归抓取模块图，验证每个模块都能被解析 + transform。
//
// 为什么需要它：`tsc` 只查类型，`vite build` 把所有模块打成一个 bundle 后就闭嘴了。
// 而 dev 下最典型的失败是"某个 import 根本解析不到"——workspace 链接写错、
// 子路径导出没配、扩展名漏写。dev server 对这类问题的反应是 HTTP 500 或 404。
//
// 判红规则（刻意保守，只报真问题）：
//   * 任何**以 `/` 开头的已重写路径**抓取失败 —— 这是真失败，一定是坏边。
//   * 源码里残留的**裸 import**（`from "markdown-it"` 这种）—— 浏览器无法解析裸
//     specifier，如果它出现在会被加载的模块里就是真 bug。但源码注释里也会出现
//     形如 import 的文本，所以这里按"可疑"单列，附上出处供人工判断，不直接判红。
//
// 用法：node crawl-modules.mjs [入口 URL]

const ENTRY = process.argv[2] ?? 'http://localhost:1420/src/main.tsx';

const seen = new Set();
const queue = [ENTRY];
const fetchFailures = [];
/** @type {Map<string, Set<string>>} 裸 specifier -> 出现的模块 */
const bareSpecifiers = new Map();

// 只跟这些前缀。它们是 Vite 已经解析过的绝对路径，属于真实模块边。
const FOLLOW = /^\/(?:@fs|@vite|@react-refresh|src|node_modules)\//;

// 裸 specifier 的形态：小写起头，允许 scope，允许子路径。
// 目的是把注释里的 `fx:`、`+ x +`、`MyComponent` 这类文本挡掉。
const PLAUSIBLE_BARE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/;

// 已知噪声：Vite 用 esbuild 预打包依赖，而 esbuild **保留 JSDoc 注释**。
// 于是依赖源码里 `@example` 块中的示例 import 会原样出现在产物里，
// 形如 `import { LogicalSize } from '@tauri-apps/api/dpi'` —— 看起来完全像真的漏改。
//
// 已逐个核对过（2026-09-12）：
//   @tauri-apps_api_webview.js  → @tauri-apps/api/{dialog,dpi,webview,window}
//                                 （均在 /** ... @example ... */ 里）
//   markdown-it.js              → markdown-it / linkify-it / markdown-it-for-inline
//                                 （同上；markdown-it-for-inline 甚至不是本项目的依赖）
//
// 这份名单只用来**降噪**，不影响判定：名单外的裸 import 仍然照报。
const KNOWN_JSDOC_NOISE = new Set([
  '@tauri-apps/api/dialog',
  '@tauri-apps/api/dpi',
  '@tauri-apps/api/webview',
  '@tauri-apps/api/window',
  'linkify-it',
  'markdown-it',
  'markdown-it-for-inline',
]);

function extractSpecifiers(code) {
  const specs = new Set();
  const patterns = [
    /\bfrom\s*["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
    /\bimport\s*["']([^"'\n]+)["']/g,
  ];
  for (const re of patterns) {
    for (const match of code.matchAll(re)) specs.add(match[1]);
  }
  return [...specs];
}

while (queue.length > 0) {
  const url = queue.shift();
  if (seen.has(url)) continue;
  seen.add(url);

  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    fetchFailures.push({ url, status: 'FETCH ERROR', message: String(error) });
    continue;
  }

  const body = await response.text();

  if (!response.ok) {
    fetchFailures.push({
      url,
      status: response.status,
      message: body.split('\n').slice(0, 6).join('\n'),
    });
    continue;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!/javascript|typescript/.test(contentType)) continue;

  const origin = new URL(response.url).pathname;

  for (const spec of extractSpecifiers(body)) {
    if (spec.startsWith('data:') || spec.startsWith('http')) continue;

    if (!spec.startsWith('/')) {
      // 裸 specifier —— 记录出处，供人工判断是注释还是真漏改。
      if (!PLAUSIBLE_BARE.test(spec)) continue;
      // 已知的 JSDoc 噪声只在"出处确实是预打包依赖"时才豁免。
      // 同一个名字要是出现在我们自己源码里，那还是真问题，必须报。
      const isDepBundle = origin.startsWith('/node_modules/.vite/deps/');
      if (isDepBundle && KNOWN_JSDOC_NOISE.has(spec)) continue;

      if (!bareSpecifiers.has(spec)) bareSpecifiers.set(spec, new Set());
      bareSpecifiers.get(spec).add(origin);
      continue;
    }

    let resolved;
    try {
      resolved = new URL(spec, response.url);
    } catch {
      continue;
    }
    const clean = resolved.href.split('?')[0];
    if (!FOLLOW.test(resolved.pathname)) continue;
    if (!seen.has(clean)) queue.push(clean);
  }
}

console.log(`已抓取模块：${seen.size}\n`);

if (fetchFailures.length > 0) {
  console.log(`❌ ${fetchFailures.length} 个已重写路径抓取失败（真问题）：\n`);
  for (const failure of fetchFailures) {
    console.log(`--- ${failure.status} ${failure.url}`);
    if (failure.message) console.log(failure.message);
    console.log('');
  }
}

if (bareSpecifiers.size > 0) {
  console.log(`⚠️  源码里残留 ${bareSpecifiers.size} 个裸 import（需人工判断是否为注释）：\n`);
  for (const [spec, origins] of [...bareSpecifiers].sort()) {
    console.log(`  ${spec}`);
    for (const origin of origins) console.log(`      ← ${origin}`);
  }
  console.log('');
}

if (fetchFailures.length === 0 && bareSpecifiers.size === 0) {
  console.log('✅ 整个模块图都能解析并 transform，且没有残留裸 import。');
}

process.exit(fetchFailures.length > 0 ? 1 : 0);
