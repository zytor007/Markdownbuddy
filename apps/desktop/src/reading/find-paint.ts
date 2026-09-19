/**
 * 把"当前这一处查找命中"画到正文上（T9d 第三批）。
 *
 * ## 两条画法，一条主一条降级
 *
 * | 画法 | 用什么 | 什么时候 |
 * |---|---|---|
 * | **逐字** | `CSS.highlights`（Custom Highlight API） | 正常情况 |
 * | **整块** | 给块元素挂 `data-find-current`，样式在 `app.css` | 画不了逐字时 |
 *
 * 判"画不画得了逐字"的**全部逻辑**在 `reading/find-range.ts` 的
 * `planTextHighlight` 里（纯数据、裸 Node 可测）。本文件只做三件事：
 * 探测环境能力、把结论翻译成 DOM 调用、把上一次的痕迹擦掉。
 *
 * ## ⚠️ 降级**必须留痕**，不能静默
 *
 * `data-find-current` 的值就是降级的**原因**（`HighlightFallback`）。
 * 于是"这一处为什么只是整块亮了一下"在 devtools 里一眼可见，而不是
 * 变成一句"高亮功能有时候不太准"。用户看到的是"整块亮了"（有反馈），
 * 开发者看到的是原因（可查）—— 两件事都要成立。
 *
 * ## 为什么用 `CSS.highlights` 而不是 `<mark>` 或包一层 `<span>`
 *
 * 正文是**虚拟化**的：块会被反复摘掉再挂回来，而高亮是**临时**的。
 * 往渲染树产出的 DOM 里插节点等于让"渲染树的产物"与"渲染树"不再一一对应 ——
 * 而 `md-render` 的整条链路（对账、测量、`toRenderTree`）都建立在那个对应上。
 * Custom Highlight API 把高亮画在**旁路**里（`Range` 引用现有节点，不改树），
 * 正好是这件事要的形状。
 *
 * ## 为什么每画一次都要**重新**收集文本节点
 *
 * 虚拟化摘块时整棵子树被 `remove()`，再挂回来是**新节点**（`createNode` 重跑）。
 * 缓存上一次那份 `TextRun[]` 的话，`Range` 会指着游离节点 —— 症状是
 * "滚远一点再滚回来，高亮没了"（而且不报错）。所以这里每次现收。
 *
 * ⚠️ 还有第二条路会把节点换掉，而且它**不产生滚动事件、也不改高度**：代码块的
 * 语法高亮是**异步**的，结果回来时 `paintHighlight` 会 `code.replaceChildren(...)`
 * —— 命中落在代码块里时，那一处高亮就是这么没的（见 `blocks.ts` 里
 * `makeCodeMounter` 那段）。所以本文件**只负责画**，"什么时候该重画"由调用方
 * 决定，而它除了滚动帧之外还订了一条"这一块的内容换了"的通知
 * （`VirtualDocument.onNeedsDrive` ← `BlockMountExtras.onContentChange`）。
 *
 * ## 刻意**不**做"同一个节点就不重画"的短路
 *
 * 那看着能省下一次 `collectTextRuns`（一块的子树，通常几毫秒里的一小截），
 * 但它把上面第二条路**永久**堵死了：代码块的异步高亮换掉的是 `code` 的**子树**，
 * 而块元素本身是同一个节点 —— 短路一开，"换了内容"与"什么都没变"看起来一模一样，
 * 于是高亮再也不会被画回来（滚一下也没用）。省下来的那点开销不值得换一个
 * 只在特定文档上出现、且不报错的毛病。
 *
 * ## 环境能力：从 `globalThis` 上按**可选成员**取
 *
 * 与 `app/accelerator.ts` 的 `currentPlatform` 同一条纪律：`pnpm test` 跑在裸
 * Node 里，那里没有 `CSS`、也没有 `Highlight`。直接写 `CSS.highlights` 会在别的
 * 运行环境里以 `ReferenceError` 炸掉；写成可选成员之后，取不到就是 `null`，
 * 于是判据退化成 `no-api` —— 而那是**真实的**降级路径：macOS 的 WKWebView
 * 在旧系统上没有这个 API。
 *
 * ⚠️ 刻意**不缓存**探测结果：它是一次属性读取，而缓存之后"环境变了"（比如
 * 某个 WebView 版本升级后补上了这个 API）就永远不会被发现。
 */

import { type FindHit } from '../shell/find.ts';
import { collectTextRuns } from './dom-text.ts';
import { planTextHighlight, toCodeUnitRanges } from './find-range.ts';
import { type VirtualDocument } from './virtual.ts';

/**
 * 整块高亮挂在块元素上的属性名。**值是降级的原因**（`HighlightFallback`）。
 *
 * 导出成常量而不是散在字符串里：样式侧那条规则（`app.css`）与这里的用例
 * 都读它，改名时两边一起走 —— 而写错一个字母的症状是"高亮完全不出现"，
 * 且没有任何报错。
 */
export const FIND_CURRENT_ATTR = 'data-find-current';

/**
 * 逐字高亮在 `CSS.highlights` 里的注册名。
 *
 * CSS 侧写的是 `::highlight(mb-find-current)`，两边必须字面一致 ——
 * 这也是"改名不许静默失效"那类跨文件门禁（`styles/app.test.ts`）钉的一处。
 */
export const FIND_HIGHLIGHT_NAME = 'mb-find-current';

/** `CSS.highlights` 的最小形状（`lib.dom` 里不一定有 `Highlight`）。 */
interface HighlightRegistryLike {
  set(name: string, highlight: object): void;
  delete(name: string): boolean;
}

/** `Highlight` 构造函数的最小形状。 */
interface HighlightCtorLike {
  new (...ranges: Range[]): object;
}

/** 画逐字高亮需要的两样东西。 */
interface HighlightApi {
  readonly registry: HighlightRegistryLike;
  readonly ctor: HighlightCtorLike;
}

/**
 * 环境里的 Custom Highlight API；没有就交回 `null`。
 *
 * ⚠️ 两件事**都要在**才算"画得了逐字"（注册表 + 构造函数），所以它们必须**一起**
 * 取。只有注册表的话 `new Highlight()` 会以 `ReferenceError` 炸掉 —— 而那个炸点
 * 在**滚动帧**里，表现成"一按查找就白屏"。把"要么两样都有、要么一样都没有"
 * 写进返回类型，比在外面用一个 `&&` 表达同一件事更难写错。
 */
function highlightApi(): HighlightApi | null {
  const registry = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS?.highlights;
  const ctor = (globalThis as { Highlight?: HighlightCtorLike }).Highlight;

  return registry === undefined || ctor === undefined ? null : { registry, ctor };
}

/**
 * 节点是不是元素。
 *
 * 判据用"有没有 `setAttribute`"，不用 `instanceof Element` —— 与 `virtual.ts`
 * 的 `measurable` 同一个理由：替身里的节点是普通对象，`instanceof` 在替身上
 * 永远为假，那样这条判据会在真机与测试里给出不同答案。
 *
 * 顶层的**裸文本块**（`block.ts` 的兜底路径真的会产出它）就是非元素的那种，
 * 此时整块高亮画不出来 —— 而它恰好**不需要**整块降级：那类块只有一个文本节点，
 * 逐字高亮总是画得了。
 */
function asElement(node: Node | null): Element | null {
  if (node === null) {
    return null;
  }
  const candidate = node as Partial<Element>;
  return typeof candidate.setAttribute === 'function' ? (node as Element) : null;
}

/**
 * 画一次（幂等，可以每帧调）。
 *
 * @param controller 视口控制器 —— 块号 → 节点那一步走它的 `blockElement`
 * @param blockTexts 渲染树算出来的每块文字（`RenderedDocument.blockTexts`）
 * @param previous   上一次画在哪一块（`null` = 没画过）。**必须先擦掉它**：
 *                   否则换到下一处命中时，上一个块上的整块标记会一直留着，
 *                   屏幕上同时亮着两处，而用户以为自己只选中了一处。
 * @param current    这一次要画的落点（`null` = 什么都不画，但 `previous` 照样擦）
 *
 * ⚠️ 落点用 `shell/find.ts` 的 `FindHit`，**不另立一个同形状的类型**：那两件事
 * 说的是同一个事实（查找算出来的那一处命中），两个名字一个形状只会让人以为
 * 它们可以各自演化。这里只借它的字段，命中不是这一层产生的。
 * 两个下标都是**块内码点**（`blockTexts[block]` 上的下标），不是 UTF-16 码元 ——
 * 换算发生在 `find-range.ts` 的 `toCodeUnitRanges`，只此一处。
 */
export function paintFindHighlight(
  controller: VirtualDocument,
  blockTexts: readonly string[],
  previous: FindHit | null,
  current: FindHit | null,
): void {
  const api = highlightApi();

  // ── 1. 擦掉上一次的痕迹（两条画法都要擦） ──────────────────────────
  if (previous !== null) {
    asElement(controller.blockElement(previous.block))?.removeAttribute(FIND_CURRENT_ATTR);
  }
  // ⚠️ 注册表整条删掉而不是"只删这一处"：这个名字下**只有**当前这一处命中。
  api?.registry.delete(FIND_HIGHLIGHT_NAME);

  if (current === null) {
    return;
  }

  const element = controller.blockElement(current.block);
  // `element` 为 `null`：这一块此刻不在 DOM 里（窗口外）。**什么都不做就是对的**：
  // 调用方下一帧还会调这里（滚动帧里会），那时它可能已经进窗口了。见文件头注。
  //
  // `doc` 按规范可空（`Node.ownerDocument` 只在文档节点自己身上是 `null`），
  // 而块元素永远是某个文档里的节点 —— 它与"窗口外"**共用同一个出口**，
  // 而不是另立一条谁也走不到的分支。
  const doc = element?.ownerDocument ?? null;
  if (element === null || doc === null) {
    return;
  }

  const runs = collectTextRuns(element);
  const runTexts = runs.map((run) => run.text);

  const plan = planTextHighlight({
    supported: api !== null,
    runTexts,
    // 查不到就传空串 —— `planTextHighlight` 会把它判成 `empty`（降级）。
    // ⚠️ 不用 `?? ''` 之外的花招：块号属于上一份文档时这里也会落空，
    // 而那是一条真实路径（与 `blockTop` 越界同一个形状）。
    blockText: blockTexts[current.block] ?? '',
    start: current.start,
    end: current.end,
  });

  if (plan.fallback !== null) {
    // 整块高亮。⚠️ 裸文本块挂不上属性（`asElement` 给 `null`）—— 那种块上
    // 逐字高亮总是画得了，所以走到这里的只有 `no-api`，而那时**两条画法
    // 都画不了**，什么都没得画。这是"环境不支持"的如实后果，不是漏了一条路。
    asElement(element)?.setAttribute(FIND_CURRENT_ATTR, plan.fallback);
    return;
  }

  // 走到这里 `plan.fallback === null`，也就是 `planTextHighlight` 已经认下了
  // `supported`（= 注册表与构造函数都在）。那层关系藏在那个函数的实现里，
  // 类型系统看不见 —— 所以这里用**形式转换**把它说出来（与 `virtual.ts` 的
  // `asChildNode` 同一个形态：问的是一个**已知会成立**的事实）。写一道
  // `if (api === null) return;` 会造出一条谁也走不到的路径，而那条判据
  // 上面那个函数已经判过了。
  const { registry, ctor } = api as HighlightApi;

  const ranges: Range[] = [];

  for (const range of toCodeUnitRanges(runTexts, plan.ranges)) {
    const node = runs[range.node]?.node;
    if (node === undefined) {
      continue;
    }
    const built = doc.createRange();
    // 起点/终点都是**码元**偏移（`toCodeUnitRanges` 换过了）——
    // `Range` 的 offset 按规范就是码元，而查找一路用的是码点。这一行是那个
    // 单位边界唯一的落地点，所以 `ranges` 的类型名就叫 `CodeUnitRange`。
    built.setStart(node, range.from);
    built.setEnd(node, range.to);
    ranges.push(built);
  }

  // `ranges` 非空是 `plan.ranges` 非空的**直接后果**（两边一一对应），
  // 所以这里不判空 —— 空的话 `plan.fallback` 已经是 `range-miss` 了。
  registry.set(FIND_HIGHLIGHT_NAME, new ctor(...ranges));
}
