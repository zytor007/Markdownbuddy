/**
 * Prism 的**应用层装载** —— 主线程与 Worker 用的是同一个模块，因此也是同一份结果。
 *
 * ## 为什么这个文件里全是副作用 import
 *
 * Prism 的分发包就是"核心 + 一堆组件脚本，各自往全局 `Prism.languages` 上挂语法"。
 * 这不是我们的选择，是上游的形态（核心里那句
 * `_self = typeof window !== 'undefined' ? window : (WorkerGlobalScope ? self : {})`
 * 甚至专门照顾了 Worker）。所以"装载"这件事只能写成**有顺序的副作用 import**。
 *
 * ## 顺序不是优化，不按顺序会**崩**
 *
 * `prismjs/components/prism-cpp.js` 里是 `Prism.languages.extend('c', …)`。
 * 只加载 `cpp` 不先加载 `c`，会在**模块求值期**抛
 * `TypeError: Cannot set properties of undefined` —— 一个手写清单漏掉 `c`
 * 就让整个应用起不来。所以下面这 28 行**必须**与 md-render 的
 * `resolveComponentLoadOrder()` **逐项同序**：
 *
 * ```text
 * 顺序的真源   md-render/src/code/prism.ts 的 PRISM_COMPONENT_REQUIRES（拓扑排序）
 * 物理的清单   本文件下面这 28 行（ESM 的副作用 import 按**书写顺序**求值）
 * 两者不许分叉 prism.test.ts 有一条门禁读本文件的源码逐行比对
 * ```
 *
 * 为什么不把清单做成"运行期按 `resolveComponentLoadOrder()` 循环 import"：
 * 那需要动态 `import()`，于是注册表变成异步的 —— 而主线程降级那条路
 * （`createDirectTransport`）是**同步**的，它必须拿到一个已经装好的注册表。
 * 静态 import 是唯一能让"启动时就绪"与"顺序正确"同时成立的形式。
 *
 * ## 一个已知代价：Prism 会在**每个** Worker 里各装一份
 *
 * 核心 + 28 个语言 ≈ 解析一次几十毫秒、常驻若干百 KB 的对象。池最多 4 只 Worker，
 * 于是最多装 5 份（主线程 1 + Worker 4）。这是"能跨 Worker 边界传的结构化数据"
 * 这条设计红线的**直接代价**：高亮器不能共享，只能在两侧各装一份。
 * 真要省，方向是调小池（`resolvePoolSize`）或把语言表按需切分，
 * **不是**让 Worker 与主线程用两份不同的 tokenizer —— 那会让"刷新了一下
 * 高亮就变了"变成可能（见 `highlight.ts` 里对 tokenizer 必须是纯函数的要求）。
 *
 * ## 装载失败要**在启动时**炸
 *
 * 底下 `requirePrism()` 里那句 `throw` 是真的会被走到的：Vite 的预打包、
 * `sideEffects` 分析、组件路径写错，任何一种都能让"组件脚本不生效"变成一个安静的状态 ——
 * 那时的症状是"所有代码块都没有颜色，而没有任何报错"。
 * 与 `math.ts` 里 `createKatexRenderer` 当场校验 `renderToString` 是同一个立场。
 *
 * 这段判据之所以抽成一个**函数**（而不是写在模块顶层）：顶层只求值一次，
 * 于是"没装载成功时会炸吗"这个问题在测试里**根本没法问** —— 不能为了问一句
 * 就把模块卸载重来。抽出来之后三种输入（没挂上 / 挂了但没有 `languages` / 正常）
 * 各有一条用例，突变验证也才咬得住这句话。
 */

// ⚠️ 核心必须在组件**之前**：组件脚本引用的是核心挂在全局上的那个 `Prism` 对象。
import 'prismjs';

// 以下按 `resolveComponentLoadOrder()` 的顺序（依赖在前、同层字典序）。
// 改这里之前先跑 `node --test src/reading/prism.test.ts` —— 那条门禁会告诉你顺序对不对。
import 'prismjs/components/prism-bash.js';
import 'prismjs/components/prism-clike.js';
import 'prismjs/components/prism-c.js';
import 'prismjs/components/prism-cpp.js';
import 'prismjs/components/prism-csharp.js';
import 'prismjs/components/prism-css.js';
import 'prismjs/components/prism-diff.js';
import 'prismjs/components/prism-graphql.js';
import 'prismjs/components/prism-ini.js';
import 'prismjs/components/prism-javascript.js';
import 'prismjs/components/prism-json.js';
import 'prismjs/components/prism-json5.js';
import 'prismjs/components/prism-markup.js';
import 'prismjs/components/prism-jsx.js';
import 'prismjs/components/prism-latex.js';
import 'prismjs/components/prism-less.js';
import 'prismjs/components/prism-markdown.js';
import 'prismjs/components/prism-mermaid.js';
import 'prismjs/components/prism-python.js';
import 'prismjs/components/prism-regex.js';
import 'prismjs/components/prism-rust.js';
import 'prismjs/components/prism-scss.js';
import 'prismjs/components/prism-shell-session.js';
import 'prismjs/components/prism-sql.js';
import 'prismjs/components/prism-toml.js';
import 'prismjs/components/prism-typescript.js';
import 'prismjs/components/prism-tsx.js';
import 'prismjs/components/prism-yaml.js';

import {
  createPrismHighlightRegistry,
  type HighlightRegistry,
  type PrismLike,
} from '@markdownbuddy/md-render';

/**
 * 校验 `Prism` 真的挂上了、而且是**能用的**那一份。失败时抛错（启动期就该炸，理由见文件头）。
 *
 * 为什么两个条件都要判：
 *
 * * `value === undefined` —— 核心没被求值（打包器把副作用 import 摇掉了）。
 * * `value.languages === undefined` —— 核心在、但**组件**没生效。少了这一条的话，
 *   下游 `createPrismHighlightRegistry` 会在遍历语言时抛一个与"装载失败"毫无字面
 *   关联的错误（`Cannot convert undefined or null to object` 之类），排查方向直接跑偏。
 *
 * @returns 同一份 `Prism`（不复制），便于在调用处一行写完。
 * @throws 缺少上面任一条件时。
 */
export function requirePrism(value: PrismLike | undefined): PrismLike {
  if (value === undefined || value.languages === undefined) {
    throw new Error(
      'Prism 没装载成功：`prismjs` 核心（以及它的组件脚本）没有把 `Prism` 挂到全局上。' +
        '这通常意味着打包器把副作用 import 摇掉了，或者组件路径写错了 —— ' +
        '不在这里报的话，症状是"所有代码块都没有颜色，且没有任何报错"。',
    );
  }
  return value;
}

/**
 * 全局上的那个 `Prism`。
 *
 * 读**全局**而不是 `import Prism from 'prismjs'`：组件的求值不经过任何模块
 * 绑定，它们引用的就是全局那个 `Prism`；类型上也没有 `@types/prismjs` 这个依赖
 * （`md-render` 侧刻意用结构类型 `PrismLike`，不为一个适配器引进类型包）。
 * 于是在这里读同一个来源，反而**少一层**可能分叉的东西：组件挂上去的那个对象，
 * 与注册表读到的那个对象，是同一个。
 */
const prism = requirePrism((globalThis as { readonly Prism?: PrismLike }).Prism);

/**
 * 应用唯一的高亮注册表。
 *
 * **主线程与 Worker 共用这一个定义**（`highlight.worker.ts` 也 import 它）：
 * "同一条代码在两条路径上得到同一份高亮"这件事因此是**结构上**成立的，
 * 不靠"两份实现要记得同步改"。
 */
export const PRISM: HighlightRegistry = createPrismHighlightRegistry(prism);
