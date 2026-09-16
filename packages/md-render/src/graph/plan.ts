/**
 * 从渲染树里读出一个图块 —— **纯数据**，能在裸 Node 里跑。
 *
 * ## 为什么单独一个文件，而不是塞进 `kind.ts`
 *
 * `kind.ts` 回答的是"**一个围栏标识**是不是图引擎"，入参是字符串；这里回答的是
 * "**一棵渲染树的节点**是不是图块"，入参是节点。两者是不同的问题，混在一个文件里
 * 迟早有人把 `readGraphBlock` 当成 `graphEngineFor` 用。
 *
 * 与 `code/plan.ts` 的 `codeChrome(block)` 是同款分工：那边读 `pre[data-block="code"]`
 * 的素材，这边读**同一个节点**、只是要求 `data-language` 落在引擎集合里。
 *
 * ## 块形态：`pre[data-block="code"]`，**不是** `div[data-block="chart"]`
 *
 * 这是 T8c 开工前与用户确认的口径（三个选项里选了第一个），理由是它让
 * `kind.ts` 头注写的那条不变量**真的有牙**：
 *
 * * ```mermaid 照旧由 `render.ts` 产出 `pre[data-block="code"]` —— **渲染核心一行不改**，
 *   于是 CommonMark 652 / GFM 672 两道 spec 门禁完全不受影响；
 * * 图块插件（`blocks.ts` 里的 `graph`，priority 65）**额外认领**它 ——
 *   于是同一个块被 `graph` 与 `code` **同时** match，优先级真的在决定胜负；
 * * 图块插件不在（应用层没注入引擎）⇒ 落到 `code` 插件上渲染成代码块 ——
 *   这正是 `kind.ts` 承诺的降级路径，且**源码天然可读**（它本来就在 `<code>` 里）。
 *
 * 代价是图块的 DOM 形态（`figure`）与"图表围栏"（T8d 的 `div[data-block="chart"]`）
 * 不同 —— 那是两套东西，`chart` 插件的固定占位与 `isHeavy` 契约原样留给 T8d。
 */

import { flattenText, isElement, type RenderNode } from '../node.ts';
import { graphEngineFor, type GraphEngine } from './kind.ts';

/** 图块的块级标记属性值。`blocks.ts` 的 `graph` 插件按它认领。 */
export const GRAPH_BLOCK_ATTR = 'data-block';

/** 一个图块读出来的东西。`null` 表示这一块不是图块。 */
export interface GraphBlock {
  /** 哪个引擎画它。 */
  readonly engine: GraphEngine;
  /**
   * 围栏上写的语言，**原样**。
   *
   * 与代码块同一条口径（`code/chrome.ts` 的 `rawLanguage`）：用户写 `mmd` 就显示
   * `mmd`，不换成规范名 —— 界面上的标签是给作者认的，不是给引擎认的。
   */
  readonly language: string;
  /**
   * 源码。与渲染树里那个 `<code>` 的文本**同一个值**（含 `render.ts` 补的结尾换行）。
   *
   * 降级时界面把它**原样**写回去（红线 14），所以这里不做 trim、不重新拼。
   */
  readonly source: string;
}

/**
 * 这个节点是不是图块？是的话把素材交出来。
 *
 * 判据三段，缺一不可：
 *
 * 1. `pre` 且带 `data-block="code"` —— 与 `code` 插件**逐字相同**的判据。
 *    这是故意的：两个插件必须认**同一个块**，优先级才有意义（见文件头）。
 * 2. 有 `data-language`，且它的归一化结果落在引擎集合里（`graphEngineFor`）。
 * 3. `pre` 里有一个 `<code>` 子元素 —— 源码从它读。
 *
 * ⚠️ 第 2 条走 `graphEngineFor`，也就是走 `code/language.ts` 的**同一份**归一化：
 * `MMD` / `{.mermaid}` / `language-mermaid` 都认。自己再写一遍小写化就是两份口径，
 * 而分叉的症状是"某一种写法被认成图、另一种被认成代码"，**不报错**。
 */
export function readGraphBlock(node: RenderNode): GraphBlock | null {
  if (!isElement(node) || node.tag !== 'pre') {
    return null;
  }
  if (node.attrs[GRAPH_BLOCK_ATTR] !== 'code') {
    return null;
  }

  const code = node.children.find((child) => isElement(child) && child.tag === 'code');
  if (code === undefined || !isElement(code)) {
    return null;
  }

  const language = code.attrs['data-language'] ?? '';
  const engine = graphEngineFor(language);
  if (engine === null) {
    return null;
  }

  return { engine, language, source: flattenText([code]) };
}
