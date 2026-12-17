/**
 * 把公式**画到元素上** —— 公式链路上唯一的 DOM 写入点。
 *
 * ## 为什么独立成一个文件，而不是放进 `mount.ts`
 *
 * `blocks.ts` 的公式 mounter 要用它，而 `blocks.ts` 在层次上**高于** `mount.ts`
 * （`mount.ts` 是最后的平台适配层，见 `index.ts` 的层次表）。把 `paintMath`
 * 写进 `mount.ts` 会让"纯数据层 import 平台层"，依赖方向当场倒挂。
 *
 * 所以这里定下两条边界，别混：
 *
 * | 模块 | 干什么 | 碰 DOM 的方式 |
 * |---|---|---|
 * | `mount.ts` | 渲染树 → **建出**节点树 | 建 / 挂（`createElement` / `append`） |
 * | `math/paint.ts` | 公式节点 → **换掉**它的子树 | 写（`innerHTML` / `textContent`） |
 *
 * 两者都不读全局 `document`：元素一律**由参数传进来**。于是"注册表 / 内置插件表的
 * 判定与估算不碰 DOM"这条性质仍然由 `registry.test.ts` 的 DOM 哨兵守着 ——
 * 哨兵把 `globalThis.document` 换成抛异常的取值器，而本文件从不读它。
 *
 * ## 这里是全包**唯一**把字符串当 HTML 注入的地方
 *
 * `el.innerHTML = result.html` 是这条链路上唯一的注入点，所以安全论证必须写在这里：
 *
 * 1. 进来的 `html` **不是**文档内容，是**渲染器的产物**（KaTeX / MathJax）；
 * 2. KaTeX 侧已经关掉了 `trust`（`katex.ts` 的 `KATEX_OPTIONS`），
 *    `\href{javascript:…}` 产出的 HTML 里**一个 `href=` 都没有**（有实测断言钉住）；
 * 3. 文档里的 TeX 源码走的是 `data-latex` **属性**，不进 HTML 字符串 ——
 *    属性值由 `setAttribute` 设置，不经过任何解析。
 *
 * 换个写法（把 KaTeX 的 HTML 再解析成节点）并不更安全：那要自己写 HTML 解析器，
 * 等于把"Sanitizer 该不该有"这个问题从浏览器挪到自己手上。**用浏览器自己的解析器**
 * 才是正确的选择，前提是喂给它的东西已经可信 —— 上面三条就是那个前提。
 *
 * ## 降级要**主动写回源码**，不能"什么都不做"
 *
 * 界面上的元素在首次渲染后可能已经不是源码文本了（上一次渲染成功，留下了 KaTeX
 * 的产物）。若降级时选择"不动它"，那么在 `update()` 路径上（用户改了公式，新源码
 * 又渲染失败）用户会看到**上一次的旧公式** —— 一个显示着错误内容、却没有任何
 * 失败迹象的公式。所以降级分支必须显式把 `source` 写回去。
 *
 * 这条也让"两条落地路径产出同一棵树"在降级时**依然成立**：
 * `textContent = source` 与渲染树里的兜底文本节点是同一个值。
 */

import { type RenderNode } from '../node.ts';
import { readMath } from './syntax.ts';
import { type MathRegistry, type MathResult } from './tex.ts';

/** 画完之后打在元素上的状态属性。CSS 可以据此给未渲染的公式一个样式。 */
export const MATH_STATE_ATTR = 'data-math-state';

/** 渲染成功。 */
export const MATH_STATE_RENDERED = 'rendered';

/** 整条渲染器链都失败了，元素里是**源码**。 */
export const MATH_STATE_DEGRADED = 'degraded';

/**
 * 这个节点是不是**行内**公式。
 *
 * 行内 / 块级的分流点只有一处（`mount.ts` 的 `createNode`）：行内公式在文本流里，
 * **不能**延迟挂载 —— 延迟会让段落高度先错后正，用户看到跳动；块级公式相反，
 * 它是 `isHeavy` 的块，走 `registry.mount()` 的延迟路径。
 *
 * 判据借 `readMath` 而不再写一遍：`data-math` 的取值口径只有一个真源。
 */
export function isInlineMath(node: RenderNode): boolean {
  const formula = readMath(node);
  return formula !== null && !formula.displayMode;
}

/**
 * 把这个节点当公式画进 `el`。**不是公式节点就返回 `null`**，一个字节都不动。
 *
 * 返回 `MathResult` 时元素一定被写过（成功写 HTML，失败写源码），
 * 并带上 `data-math-state` —— 调用方不需要、也不应该自己去判断成功与否。
 */
const pending = new WeakMap<Element, RenderNode>();

export function paintMath(el: Element, node: RenderNode, math: MathRegistry): MathResult | null {
  const formula = readMath(node);
  if (formula === null) {
    return null;
  }

  pending.delete(el);
  const result = math.render(formula.source, { displayMode: formula.displayMode });

  if (result.html === null) {
    // 见文件头：必须**主动**写回源码，否则 `update()` 会把上一次的产物留在屏幕上。
    el.textContent = result.source;
    el.setAttribute(MATH_STATE_ATTR, MATH_STATE_DEGRADED);
    const loading = math.prepareNext?.();
    if (loading) {
      pending.set(el, node);
      void loading.then(() => {
        if (!el.isConnected || pending.get(el) !== node) return;
        paintMath(el, node, math);
        el.dispatchEvent(new Event('mb-math-painted', { bubbles: true }));
      }, () => { if (pending.get(el) === node) pending.delete(el); });
    }
  } else {
    el.innerHTML = result.html;
    el.setAttribute(MATH_STATE_ATTR, MATH_STATE_RENDERED);
  }

  return result;
}
