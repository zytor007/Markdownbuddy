/**
 * 高亮 Worker 的**入口脚本**（`new Worker(new URL('./highlight.worker.ts', import.meta.url), …)`
 * 指的就是它）。
 *
 * 这个文件刻意只有三行有效代码，而且**它的全部逻辑都在被测的那一侧**：
 *
 * ```text
 * 本文件           installHighlightWorker(self, PRISM)          ← 只有这一句
 * md-render 侧     installHighlightWorker（收消息 → respondToHighlight → 回包）
 * 注册表           ./prism.ts 的 PRISM（与主线程降级用的是同一个模块）
 * ```
 *
 * 为什么不做成"有内容的入口"：Worker 入口在 `node --test` 里**没有天然的执行时机**
 * （要先把 `self` 造出来），于是写在里面的逻辑大概率只能靠"打开应用看一眼"来验。
 * 把"三条线接对了吗"缩到一句话，再由 `highlight.test.ts` 真的把 `self` 造出来
 * 去 import 一次这个文件 —— 覆盖率与可读性都比把逻辑塞在这里强。
 *
 * ⚠️ `self` 上的 `postMessage` 与 `Window.postMessage` 的签名**不同**
 * （后者要求第二个参数 `targetOrigin`），所以这里必须过一层 cast —— 这不是在绕开
 * 类型，而是在说明"这个文件只会在 Worker 里被求值"。DOM lib 下的 `self`
 * 恰好是 `Window` 型，而真 DOM 的 `Window.postMessage(x)` 会因缺参数而抛错；
 * 那段代码永远不会在 Window 里跑到。
 */

import { installHighlightWorker, type HighlightWorkerScope } from '@markdownbuddy/md-render';

import { PRISM } from './prism.ts';

installHighlightWorker(self as unknown as HighlightWorkerScope, PRISM);
