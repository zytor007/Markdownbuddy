/**
 * 把高亮结果**画到代码元素上** —— 代码链路上唯一的 DOM 写入点。
 *
 * ## 为什么不放进 `mount.ts`
 *
 * 与 `math/paint.ts` 同一个理由：`blocks.ts` 的 mounter 要用它，而 `blocks.ts`
 * 在层次上**高于** `mount.ts`（`mount.ts` 是最后的平台适配层）。写进 `mount.ts`
 * 会让"纯数据层 import 平台层"，依赖方向当场倒挂。
 *
 * | 模块 | 干什么 | 碰 DOM 的方式 |
 * |---|---|---|
 * | `mount.ts` | 渲染树 → **建出**节点树 | 建 / 挂 |
 * | `math/paint.ts` | 公式节点 → **换掉**它的子树 | 写（`innerHTML` / `textContent`） |
 * | `code/paint.ts` | 代码元素 → **换掉**它的子树 | 换（`replaceChildren` + 建 span/text） |
 *
 * ## 这里是全包**不需要**注入 HTML 的那一处（与公式相反）
 *
 * 公式只有 `renderToString()` 一个出口，所以 `math/paint.ts` 里那句
 * `el.innerHTML = …` 是全包唯一的字符串注入点、要单独写安全论证。
 * 代码高亮不一样：`HighlightResult` 给的是**结构化 token**
 * （`{ text, scope }`），所以这里**建节点**而不是拼 HTML ——
 * 于是 `span.textContent`/`createTextNode` 那条路根本没有"转义"这一层，
 * 也就没有"忘了转义 `<script>`"这一类 bug。
 *
 * ⚠️ 这一条不是风格偏好：代码里 `<div>`、`a && b`、`&amp;` 都是家常便饭，
 * 用 HTML 拼接的写法必须把每一段都转义对；实测过的失败形态是"代码块里少了一个
 * `<`，而界面上看不出来"（转义层被渲染器又转了一遍）。
 *
 * ## 不变量：画完之后 `code` 的纯文本**逐字符**等于源码
 *
 * `highlight.ts` 的出口已经保证 `tokens.join('') === source`，这里只做一件事 ——
 * **不要把那个性质弄丢**。所以：
 *
 * * 有作用域的片段建 `span[data-scope]`，**没有作用域的片段建裸文本节点**
 *   （而不是套一个没有作用的空 span：那会让"无作用域"与"有作用域"在 DOM 上
 *   长得一样，CSS 与断言都分不出来）；
 * * **空白片段照画**（`text` 可以是空串吗？tokenizer 不该产出，但真产出了也不许
 *   把它当成"没有"而跳过 —— 静默跳过 = 内容少一段）；
 * * 相邻的裸文本片段**不合并**：合并要读前一个节点、要判断它是不是文本节点，
 *   而这里没有任何收益（浏览器自己会合并渲染）。
 *
 * ## 状态属性打在 `code` 上，**不是** `pre` 上
 *
 * 判据很短：**画在哪个元素上，状态就打在那个元素上**。`paintHighlight` 只碰传进来的
 * 那个元素（含它的子树），不顺手往它父节点上写 —— 那会让"这个函数碰了什么"变成
 * 一个需要看实现才能回答的问题，而它的测试替身（`fake-dom` 的调用流水）恰恰
 * 是围着"它碰了什么"设计的。
 *
 * 于是界面侧要按状态挂样式就写 `code[data-highlight-state="degraded"]`，
 * 想连整个块一起管就写 `pre:has(> code[data-highlight-state])`。
 *
 * ## 还没画完时**没有**这个属性
 *
 * 没有 `pending` 状态：属性缺席就是"还没画"。多一个状态值意味着多一个 CSS 分支，
 * 而"还没画"与"画完了但是降级"在界面上的正确处理方式完全不同（前者不该被看见，
 * 后者应当被看见），把它们合成一个值反而更容易写错。
 * 测试里"还没画"就断言 `attrs[HIGHLIGHT_STATE_ATTR] === undefined`。
 */

import { type HighlightResult } from './highlight.ts';

/** 画完之后打在 `code` 上的状态属性。CSS 可以据此给降级的代码块一个提示。 */
export const HIGHLIGHT_STATE_ATTR = 'data-highlight-state';

/** 真的画上了 token（可能全部是裸文本片段，但至少没降级）。 */
export const HIGHLIGHT_STATE_RENDERED = 'rendered';

/** 降级了：`HighlightResult.degraded` 为真，元素里是**纯文本**。 */
export const HIGHLIGHT_STATE_DEGRADED = 'degraded';

/**
 * 片段作用域打在 `span` 上的属性。
 *
 * 用 `data-scope` 而不是 `class="token keyword"`（Prism 的默认形态）：
 * **作用域名不是 CSS 类名**。Prism 的类型里允许出现空格（`foo bar`），
 * 拼进 `class` 会被拆成两个类，而"一个作用域变成两个类"在界面上的表现
 * 是"某些语言的高亮少了几个颜色"，没有任何报错。属性值不做拆分。
 *
 * 颜色怎么来是**下一批**的事（`md-tokens` 的语法色角色 + 对比度门禁）。
 * 今天画出来的 span 不带任何样式，所以这一批**不改变**代码块的外观 ——
 * 见 `blocks.ts` 里 code 插件 `mount` 那段注。
 */
export const HIGHLIGHT_SCOPE_ATTR = 'data-scope';

/**
 * 高亮的**异步**来源。
 *
 * 与 `HighlightClient` 是结构上兼容的（后者满足前者），但刻意分成两个名字：
 * 应用层注入给块插件的是"一个能拿到高亮结果的东西"，而**它是什么**（Worker 池 /
 * 直接算 / 缓存）不是块插件该知道的事。测试里给一条 Promise 就够。
 *
 * ⚠️ **永不 reject** 是这条契约的一部分（`HighlightClient` 与
 * `createDirectTransport` 都遵守）。mounter 仍然处理 reject 那条路（见 `blocks.ts`），
 * 但它属于"注入进来的东西没守约"的兜底，不是常规路径。
 */
export interface HighlightSource {
  highlight(language: string, source: string): Promise<HighlightResult>;
}

/**
 * 找 `pre` 里的 `code` 子元素。找不到返回 `null`。
 *
 * 判据用 `tagName.toLowerCase()`：真 DOM 的 `tagName` 对 HTML 元素是**大写**的
 * （`createElement('code').tagName === 'CODE'`），而测试替身里是个普通对象 ——
 * 两种都要成立。（`image/figure.ts` 判 `img` 用的是同一招。）
 */
export function findCodeChild(pre: Element): Element | null {
  for (const child of pre.children) {
    if (child.tagName.toLowerCase() === 'code') {
      return child;
    }
  }
  return null;
}

/**
 * 把 `result` 画进 `code`：**换掉它的子节点**，并打上状态属性。
 *
 * 只碰传进来的元素与它的子树。**永不抛**：`createElement` / `createTextNode` /
 * `replaceChildren` 都是不会因数据而失败的 DOM 操作，而 `result.tokens` 的形状
 * 已由 `highlight.ts` 的出口保证过。
 *
 * ⚠️ 降级时**也要画**（而不是"什么都不做"）。理由与 `math/paint.ts` 那段
 * "降级要主动写回源码"相同但要更强一点：降级结果就是一条 scope 为 `null` 的
 * 纯文本 token，画出来的 DOM 与建树时的形态**逐字符一致**，所以两条路径
 * （初始建树 / 高亮后重画）产出同一棵树这件事在降级时依然成立。
 * 反过来"跳过不画"会让"降级"与"还没画完"在 DOM 上长得一样 —— 而它们
 * 该被区分（前者要给用户一个提示，后者不该被看见）。
 */
export function paintHighlight(code: Element, result: HighlightResult): void {
  const doc = code.ownerDocument;
  const nodes: Node[] = [];

  for (const token of result.tokens) {
    if (token.scope === null) {
      nodes.push(doc.createTextNode(token.text));
      continue;
    }
    const span = doc.createElement('span');
    span.setAttribute(HIGHLIGHT_SCOPE_ATTR, token.scope);
    // 显式建文本节点，而不是 `span.textContent = …`。
    //
    // ⚠️ **这两者今天在真 DOM 与替身上是等价的**（替身的 `textContent` setter 按规范
    // 清空子节点再放一个文本节点，见 `fake-dom.ts` 那段），突变验证也实测跑绿 ——
    // 所以别把这一行说成"换个写法测试就验不到东西"（曾经真的这么写过，是错的）。
    // 之所以仍然选"建节点"：这个函数的**全部产物**就是 `span` 与裸文本两种节点，
    // "建哪个节点"写在代码里比"给一个字符串属性赋值"更贴它的契约；而且上面那条
    // 无作用域分支本来就得 `createTextNode`，两条分支保持同一种形态。
    span.append(doc.createTextNode(token.text));
    nodes.push(span);
  }

  code.replaceChildren(...nodes);
  code.setAttribute(
    HIGHLIGHT_STATE_ATTR,
    result.degraded ? HIGHLIGHT_STATE_DEGRADED : HIGHLIGHT_STATE_RENDERED,
  );
}
