/**
 * 代码块的**装具**：一条头部条（语言标签 + 复制按钮）与一条折叠条。这是"这一块
 * 代码块有哪些控件、它们怎么响应"的唯一落点。
 *
 * ## 为什么与 `paint.ts` 分开
 *
 * `paint.ts` 干的是"把高亮结果画上去"（数据 → 节点，永不抛、只碰传进来的元素），
 * 本模块干的是交互与状态（点击、反馈、折叠）。混在一起的话，`paint.ts` 头注里
 * 那句契约就得为交互让路。
 *
 * ## 三条只在界面上才暴露的判据
 *
 * 1. **复制给的是全文**，与折叠状态无关（`fold.ts` 的 `copyText()`）。
 *    "复制了可见的那 30 行"是只在折叠态下才复现的坑。
 * 2. **标签显示用户写的那个词**（`rawLanguage`：```` ```c++ ```` 就显示 `c++`），
 *    不是归一化后的 id。抹掉用户写的东西属于"内容悄悄变了"。
 * 3. **折叠只裁渲染，不删内容**：DOM 里一个字符都不动，`code` 的文本永远等于全文。
 *    裁剪完全交给 CSS（`app.css` 的 `pre[data-code-fold='collapsed'] > code`）。
 *
 * ## 裁剪为什么落在 `code` 上而不是 `pre` 上（写反了会丢掉功能）
 *
 * 折叠条在 `code` **下面**。裁 `pre` 会把折叠条一起裁掉 —— 用户看到一个折起来的
 * 代码块，却点不到"展开"，于是那部分内容**再也拿不回来**（它还在 DOM 里，
 * 但没有任何路过去）。所以 `pre` 不裁，只给 `code` 一个 `max-height`。
 *
 * ## 折叠态的可见行数**不需要** JS 参与
 *
 * `pre` 是 `white-space: pre` + `text-wrap: nowrap`：一行就是一个行盒，永不折行；
 * 而 `--mb-leading-latin` 是**无单位**数字，`calc(30 * 1em * 1.5)` 因此与 30 个
 * 真实行盒逐像素相等。于是 CSS 直接写死那个 30（= `FOLD_THRESHOLD`）就够了，
 * 不必每个块各写一个行数 —— 折叠态的 `visibleLines` **恒等于**阈值
 * （见 `fold.ts` 里 `visibleLines = collapsed ? FOLD_THRESHOLD : total`）。
 * 两个 30 的一致性有门禁钉住（`apps/desktop/src/styles/app.test.ts`）。
 *
 * ## 没有注入剪贴板时**不出复制按钮**
 *
 * 与灯箱同一条立场（见 `blocks.ts` 的 `lightbox`）：缺了它，代码块本身仍是一个
 * 完整正确的形态（看得到、选得中、用户自己按快捷键也能复制）—— 所以它不该让
 * 挂载失败。这与 `highlight` / `math` 不同：那两样缺了，块就**不是它该有的样子**
 * （源码不是渲染结果），所以它们的缺席是"链路没接"，要点名报错。
 *
 * ## 复制反馈的两个状态与一个定时器
 *
 * 按钮文案就是反馈（`已复制` / `复制失败`），因此**状态写在属性上、文案由状态推
 * 出来** —— 两处各写一份文案迟早分叉。定时器在 `destroy()` 里清掉：块被拆掉之后
 * 再写文案，写的可能是**虚拟化重新挂出来的另一块**（同 `paint.ts` 的处境，
 * 只是那边异步回来的是高亮结果，这边是剪贴板结果，而它在同一帧里还回不来）。
 */

import {
  COPY_DONE,
  COPY_FAILED,
  COPY_IDLE,
  COPY_KEYS,
  COPY_RESET_MS,
  type ClipboardWriter,
  type CopyState,
} from '../copy.ts';
import { MESSAGE_KEYS, message, requireTranslator, type Message, type Translator } from '../i18n.ts';
import { foldPlanFor, type FoldPlan } from './fold.ts';
import { findCodeChild } from './paint.ts';
import { type CodeChrome } from './plan.ts';

// ── 属性（界面侧按这些名字挂样式、写断言） ──────────────────────────────

/** 折叠状态属性，打在 `pre` 上。**只有够长的块才有它** —— 属性缺席 = 没得折。 */
export const CODE_FOLD_ATTR = 'data-code-fold';

/** 折叠态：只显示前 `FOLD_THRESHOLD` 行。 */
export const FOLD_COLLAPSED = 'collapsed';

/** 展开态：显示全部。 */
export const FOLD_EXPANDED = 'expanded';

/** 头部条。 */
export const CODE_HEAD_ATTR = 'data-code-head';

/** 语言标签。**围栏没写语言时没有这个元素**（而不是给一个空标签）。 */
export const CODE_LABEL_ATTR = 'data-code-lang';

/** 复制按钮。属性值是当前状态（`idle` / `done` / `failed`），见 `CopyState`。 */
export const CODE_COPY_ATTR = 'data-code-copy';

/** 折叠条（`code` 下面那一条）。 */
export const CODE_FOLD_BAR_ATTR = 'data-code-fold-bar';

/**
 * 折叠按钮。展开/收起的**唯一**交互入口。
 *
 * 用真 `<button>` 而不是 `<span role="button">`：键盘（Tab / Enter / Space）、
 * 焦点环、禁用态全由浏览器给，一条都不用自己实现。
 */
export const CODE_TOGGLE_ATTR = 'data-code-fold-toggle';

/** 折叠按钮上的 `aria-expanded`。 */
export const ARIA_EXPANDED_ATTR = 'aria-expanded';

// ── 复制状态 ────────────────────────────────────────────────────────────

// ⚠️ 复制状态 / 文案 / 复位时长**不在这里定义** —— 它们住在 `../copy.ts`，
// 因为表格的交互条（`table/paint.ts`）也要用同一套（2026-09-20 T10c 抽出去）。
// 两处各写一份文案的分叉，在源码里已经写不出来。

/** 折叠按钮的文案（`{ key, params }`）。折叠态要说清"还有多少行没显示"。 */
export function foldToggleMessage(fold: FoldPlan): Message {
  return fold.collapsed
    ? message(MESSAGE_KEYS.codeFoldMore, { count: String(fold.hiddenLines) })
    : message(MESSAGE_KEYS.codeFoldLess);
}

/**
 * 写剪贴板。**失败必须 reject**（不许吞成"什么都没发生"）——
 * 按钮要能显示"复制失败"，否则用户按了没反应，只会以为是自己没点中。
 *
 * ⚠️ 这个接口**不在这里定义**：它在 `../copy.ts`（表格的交互条也用同一个，
 * 那个文件是"复制这件事"的公共词汇表）。本文件只是它的一个消费者，
 * 所以也不再从这里转出去 —— 转出去等于多一个"这个类型住哪儿"的答案。
 */

/** 建装具时要给的两样东西。都可以不给：不给就是"这一块没有那个控件/没人关心高度"。 */
export interface CodeChromeHooks {
  /**
   * 折叠状态变了 —— 这一块的**高度跟着变**。
   *
   * 虚拟化持有高度模型，它必须知道这件事：否则那一块下面的所有块在模型里的坐标
   * 全是旧的，滚过去会露出一片空白（而没有任何报错）。没注入就是"没人需要知道"
   * （比如在裸 Node 里单测这一层）。
   */
  readonly onHeightChange?: () => void;
  /** 剪贴板。见文件头"没有注入剪贴板时不出复制按钮"。 */
  readonly clipboard?: ClipboardWriter;
  /**
   * 翻译器（T12d）。**要用到文案时才点名报错**（`requireTranslator`）——
   * 不注入剪贴板、也没有可折的块时，这一层一个字符串都不需要，
   * 那种调用（比如裸 Node 里单测装具的属性）不该被迫给一只 `t`。
   */
  readonly translate?: Translator;
}

/** 装具的句柄。只用来收尾。 */
export interface CodeChromeHandle {
  /** 取消在途的复制反馈。**不碰 DOM** —— 这个块可能已经被拆掉了。 */
  destroy(): void;
}

/** 把节点的文字换成 `text`。用 `replaceChildren` 而不是 `textContent`：与 `paint.ts` 同一形态。 */
function setText(element: Element, text: string): void {
  element.replaceChildren(element.ownerDocument.createTextNode(text));
}

/**
 * 建头部条。标签缺席时不建那个 `span`；没有剪贴板时不建按钮。
 *
 * 返回 `{ element, destroy }` 而不是只给元素：复制按钮带一个定时器，而它是
 * **每个块各一份**的资源 —— 挂在模块级会跨块互相清掉（那种写法看着能跑，
 * 症状是"两块代码块挨着时，先点的那块反馈消失"）。
 */
function buildHead(
  doc: Document,
  chrome: CodeChrome,
  hooks: CodeChromeHooks,
): { readonly element: Element; readonly destroy: () => void } {
  const head = doc.createElement('div');
  head.setAttribute(CODE_HEAD_ATTR, '');

  if (chrome.label !== '') {
    const label = doc.createElement('span');
    label.setAttribute(CODE_LABEL_ATTR, chrome.label);
    label.append(doc.createTextNode(chrome.label));
    head.append(label);
  }

  const clipboard = hooks.clipboard;
  if (clipboard === undefined) {
    return { element: head, destroy: () => undefined };
  }

  const button = doc.createElement('button');
  button.setAttribute('type', 'button');
  button.setAttribute(CODE_COPY_ATTR, COPY_IDLE);
  // 文案由状态推出来（`COPY_KEYS`），字由语言表给（T12d：渲染核心不出字符串）。
  // ⚠️ 取名在**建按钮之前**：没注入 `t` 就当场点名报错，而不是先挂一颗没字的按钮。
  const t = requireTranslator(hooks.translate, '代码块的复制按钮');
  const copyText = (state: CopyState): string => t(message(COPY_KEYS[state]));
  button.append(doc.createTextNode(copyText(COPY_IDLE)));

  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  // 拆掉之后一律不动 DOM：那个按钮可能已经被摘出文档，而**下标会被复用** ——
  // 同一个下标下一次挂出来的是另一个元素。这与高亮结果那条异步路径同一个处境
  // （见 `blocks.ts` 的 `makeCodeMounter`）。
  let cancelled = false;

  const show = (state: CopyState): void => {
    if (cancelled) {
      return;
    }
    button.setAttribute(CODE_COPY_ATTR, state);
    setText(button, copyText(state));
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
    }
    resetTimer = setTimeout(() => {
      resetTimer = null;
      button.setAttribute(CODE_COPY_ATTR, COPY_IDLE);
      setText(button, copyText(COPY_IDLE));
    }, COPY_RESET_MS);
  };

  button.addEventListener('click', () => {
    // 两参 `then(ok, err)` 而不是 `.catch()`：后者会把 `ok` 抛出的异常也吸进失败
    // 分支，于是"复制明明成功了却显示复制失败"（同 `blocks.ts` 的高亮那段）。
    void clipboard.writeText(chrome.copyText).then(
      () => {
        show(COPY_DONE);
      },
      () => {
        show(COPY_FAILED);
      },
    );
  });

  head.append(button);

  return {
    element: head,
    destroy() {
      cancelled = true;
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
    },
  };
}

/**
 * 把 `fold` 画到 `pre` 上：状态属性 + 按钮文案 + `aria-expanded`。
 *
 * 调用方保证**可折**（`buildCodeChrome` 在 `!fold.foldable` 时提前返回，两个调用点
 * 都在那道判断之后）—— 所以这里**不再**重复判一次。曾经有过一道
 * `if (!fold.foldable) return;`：突变验证（去掉它，全部套件照样绿）证明它**不可达**，
 * 而"写一道谁也走不到的守卫"会让读者以为那个分支存在。
 *
 * 不折叠的块**什么都不写**（属性缺席就是"没得折"）—— 与 `paint.ts` 里
 * "还没画完时没有 `pending` 值"同一条立场：多一个状态值就多一个 CSS 分支。
 */
function paintFold(pre: Element, toggle: Element, fold: FoldPlan, t: Translator): void {
  pre.setAttribute(CODE_FOLD_ATTR, fold.collapsed ? FOLD_COLLAPSED : FOLD_EXPANDED);
  toggle.setAttribute(ARIA_EXPANDED_ATTR, fold.collapsed ? 'false' : 'true');
  setText(toggle, t(foldToggleMessage(fold)));
}

/**
 * 给 `pre` 装上头部条与折叠条，并把初始折叠态画好。
 *
 * 调用方（`blocks.ts` 的 `makeCodeMounter`）只调一次；之后折叠的开关由这一层
 * 自己管（它记着展开没展开）。
 */
export function buildCodeChrome(
  pre: Element,
  chrome: CodeChrome,
  hooks: CodeChromeHooks = {},
): CodeChromeHandle {
  const doc = pre.ownerDocument;

  // 展开状态由这一层持有：它是这个按钮的私有状态，别处谁都不需要知道。
  // （代价写在 `README.md` 的"已知偏离"里：块滚出视口再滚回来，块会重新挂一次，
  // 于是它回到折叠态。要做成跨卸载的，得把状态挪到应用层的 store。）
  //
  // `!fold.collapsed` 就等于调用方传进来的 `expanded`：这块能走到这里必然
  // `foldable`，而 `collapsed === foldable && expanded !== true`，两者严格互补。
  let expanded = !chrome.fold.collapsed;

  const head = buildHead(doc, chrome, hooks);
  // 头部条要插在 `code` **之前**（它是"头"）。`code` 的下标不能靠"先建谁"来保证：
  // 建树（`mount.ts`）已经把 `code` 放好了，装具是后到的。
  //
  // 找 `code` 的判据从 `paint.ts` 借 —— 同一个问题只有一份答案（`tagName` 小写比较）。
  // 找不到时 `insertBefore(_, null)` 就是"追加到末尾"（DOM 规范如此，替身也照做），
  // 于是没有 `code` 的畸形元素也走同一条路，不必分两个分支。
  pre.insertBefore(head.element, findCodeChild(pre));

  // ⚠️ **这是"能不能折"的唯一判据**（`paintFold` 不再重复判一次，理由见那边）。
  // 不可折的块：不建折叠条、不建按钮、不写状态属性 —— 属性缺席就是"没得折"。
  if (!chrome.fold.foldable) {
    return { destroy: head.destroy };
  }

  const bar = doc.createElement('div');
  bar.setAttribute(CODE_FOLD_BAR_ATTR, '');
  // 折叠条的文案也要查表 —— 与复制按钮同一条口径（T12d）。
  const t = requireTranslator(hooks.translate, '代码块的折叠条');
  const toggle = doc.createElement('button');
  toggle.setAttribute('type', 'button');
  toggle.setAttribute(CODE_TOGGLE_ATTR, '');
  toggle.addEventListener('click', () => {
    expanded = !expanded;
    paintFold(pre, toggle, foldPlanFor(chrome.source, { expanded }), t);
    // 高度变了，模型必须知道（见 `CodeChromeHooks.onHeightChange`）。
    hooks.onHeightChange?.();
  });
  bar.append(toggle);
  // **追加到末尾**（`code` 之后）：折叠条必须落在裁剪区之外，见文件头。
  pre.append(bar);

  paintFold(pre, toggle, chrome.fold, t);

  return {
    destroy() {
      // 只清定时器（+ 头部条自己的那份）：监听挂在会被整块丢弃的元素上，跟着
      // 元素一起没了。与 `paint.ts` 那份"只置标志、不动 DOM"同一个理由 ——
      // 这时候块可能已经被拆掉，DOM 不再是我们的了。
      head.destroy();
    },
  };
}
