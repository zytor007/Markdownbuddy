/**
 * 把一块代码块整理成"界面需要的一切"，**纯数据**。
 *
 * ## 为什么要有这一层
 *
 * 代码块组件要四样东西：源码、语言标签、折叠账本、高亮结果。这四样各自都有
 * 一块逻辑（读属性、归一化、算行数、调 tokenizer），如果散在 React 组件里：
 *
 * * 组件就得碰 `RenderNode` 的形状 —— 而这正是 `mount.ts` 之外的层不该知道的事；
 * * 四块逻辑都没法单测（要么引 jsdom，要么只能靠肉眼看界面）；
 * * "标签用原始写法还是归一化后的"这类决定会在两处各写一遍，然后分叉。
 *
 * 现在组件只做一件事：把 `CodePlan` 画出来。决定全在这里，且有断言。
 *
 * ## 一处刻意的区分：`rawLanguage` 与 `language`
 *
 * 用户写的是 ```c++，界面上就必须显示 `c++`；而查 tokenizer 要用 `cpp`。
 * 两个字段分别承载，**不是**一个字段的两种用法（见 `language.ts` 头注）。
 */

import { type Block } from '../block.ts';
import { type ElementNode, flattenText, isElement, type RenderNode } from '../node.ts';
import { copyText, foldPlanFor, type FoldPlan } from './fold.ts';
import { type HighlightRegistry, type HighlightResult } from './highlight.ts';
import { normalizeLanguage } from './language.ts';

/** 代码块的原始素材：源码原文与围栏上写的语言。 */
export interface CodeBlockSource {
  /** 代码原文。**含 `render.ts` 补齐的结尾换行**，与剪贴板要给的完全一致。 */
  readonly source: string;
  /** 围栏上写的语言，**原样**。没写就是空串。界面显示用这个。 */
  readonly rawLanguage: string;
}

/** 界面画一块代码块需要的一切。 */
export interface CodePlan extends CodeBlockSource {
  /** 归一化后的语言 id。**查 tokenizer 用**，不是显示用的。 */
  readonly language: string;
  /** 语言标签（= `rawLanguage`）。空串表示围栏没写语言。 */
  readonly label: string;
  /** 折叠账本。 */
  readonly fold: FoldPlan;
  /** 高亮结果。失败 / 未知语言时是降级过的纯文本，**永不抛**。 */
  readonly highlight: HighlightResult;
  /** 复制到剪贴板的内容。**永远是全文**，与折叠状态无关。 */
  readonly copyText: string;
}

/** 代码块插件认领的标签与属性，与 `blocks.ts` 的 `code` 插件保持一致。 */
const CODE_TAG = 'pre';
const CODE_BLOCK_ATTR = 'data-block';
const CODE_BLOCK_VALUE = 'code';

/**
 * 从块里读出源码与语言。**不是代码块就返回 `null`**。
 *
 * 返回 `null` 而不是硬凑一个结果：调用方（注册表解析出的 `code` 插件）只会
 * 把它用在真的匹配上的块上，所以 `null` 在今天不可达 —— 真出现了说明
 * `blocks.ts` 的匹配与这里不一致，那是要修的不一致，不该被静默糊过去。
 */
export function readCodeBlock(block: Block): CodeBlockSource | null {
  const node = block.node;
  if (!isElement(node) || node.tag !== CODE_TAG || node.attrs[CODE_BLOCK_ATTR] !== CODE_BLOCK_VALUE) {
    return null;
  }

  const code = findCodeElement(node);
  // 正常路径一定有 `code` 子元素（`render.ts` 的 `pre > code > text`）。
  // 少了它就用整个 `pre` 的文字兜底 —— 内容不许消失。
  const source = flattenText(code === null ? [node] : [code]);
  const rawLanguage = code?.attrs['data-language'] ?? '';

  return { source, rawLanguage };
}

/** 找 `pre` 里的 `code` 子元素。 */
function findCodeElement(pre: RenderNode): ElementNode | null {
  if (!isElement(pre)) {
    return null;
  }
  for (const child of pre.children) {
    if (isElement(child) && child.tag === 'code') {
      return child;
    }
  }
  return null;
}

/**
 * 整理出一整块代码块的说明。**不是代码块返回 `null`**。
 *
 * @param options.expanded 用户是否手动展开过（折叠账本用）。
 */
export function codePlan(
  block: Block,
  registry: HighlightRegistry,
  options: { expanded?: boolean } = {},
): CodePlan | null {
  const read = readCodeBlock(block);
  if (read === null) {
    return null;
  }

  const { source, rawLanguage } = read;

  return {
    source,
    rawLanguage,
    language: normalizeLanguage(rawLanguage),
    label: rawLanguage,
    fold: foldPlanFor(source, options),
    // 传**原始**语言：归一化是 highlight() 自己的事，把职责留在一处。
    // 这样降级理由里的语言也是用户写的那一个，便于排查。
    highlight: registry.highlight(source, rawLanguage),
    copyText: copyText(source),
  };
}
