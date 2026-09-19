/**
 * 把一块正文的 DOM 按**文档顺序**摊成文本节点 —— 逐字高亮的坐标系入口。
 *
 * ## 为什么单独一个文件、而不是写在 `DocumentBody.tsx` 里
 *
 * 它是整条逐字高亮链路里**唯一**一段"遍历 DOM"的代码，而遍历写错的症状是
 * 静默的：漏掉一个文本节点，后面所有偏移都往前串一格（高亮画在**别的字**上，
 * 长度还对）；顺序错了（比如先遍历属性、或按 `children` 遍历而丢掉裸文本），
 * 偏移整体错位。本仓没有 `.test.tsx`、也不引 jsdom —— 写在组件里，
 * 这段代码**只能靠真机看**。
 *
 * 抽出来之后它能拿替身 DOM 跑（`dom-text.test.ts`），而那正是这一层能有的
 * 最强判据。为此替身补了 `nodeType` / `childNodes` / `Text.data` 三项
 * （见 `fake-dom.ts` 上的注）。
 *
 * ## 为什么用 `childNodes` 而**不是** `children`
 *
 * 真 DOM 的 `Element.children` **只含元素**，文本节点不在里面 —— 而这一层的
 * 全部目的就是收集文本节点。用 `children` 的话，`<p>纯文字</p>` 会一块文字都
 * 收不到（而"收不到"在这里看起来就是"这一块没有可高亮的内容"）。
 * 替身的 `children` 恰好含文本节点（它建模的是 `childNodes`），所以那个写法
 * **在替身上是对的、在真机上是错的** —— `fake-dom.ts` 上专门为这件事写了注。
 *
 * ## 不跳任何子树（包括装具）
 *
 * 代码块的语言标签、折叠条，表格的排序按钮 —— 它们的文字**也要收进来**。
 * 理由不是"省事"：逐字高亮要判断"块文字在 DOM 串里的哪一段"，而那件事
 * **必须**看到装具占了多长（实测：短代码块的 DOM 串是 `rust` + 代码，
 * 长到折叠的是 `rust` + 代码 + `展开全部（还有 6 行）`）。
 * 跳掉装具的话，"块文字在不在里面"这条判据会**看起来更干净**，
 * 而偏移会整体错位 —— 比不做还糟。
 *
 * ## 一个已知边界
 *
 * 收的是**渲染树产出的子树**，所以不区分"可见 / 不可见"。今天没有哪一类块
 * 会把文字藏起来（`display: none` 的折叠是 `max-height` 裁剪，文字仍在），
 * 真出现时这里会多收一段文字 —— 症状是高亮偏移，而不是报错。
 */

/** 一个文本节点，以及它此刻的文字。 */
export interface TextRun {
  /**
   * 那个节点本身 —— 建 `Range` 要用它（`Range.setStart(node, offset)`）。
   *
   * ⚠️ 存的是**引用**，不是下标：虚拟化会把整块摘掉再挂回来，那时旧引用就
   * 指向一个游离节点。所以每次画高亮都要**重新**调 `collectTextRuns`
   * （见 `find-paint.ts` 的注），不要缓存这份结果。
   */
  readonly node: Text;
  /** 它的文字。与 `node.data` 同一个串。 */
  readonly text: string;
}

/**
 * `Node.nodeType` 里"文本"那一档。
 *
 * 写成常量而不是 `Node.TEXT_NODE`：后者是浏览器全局，**裸 Node 里没有**
 * （而这一层要能在裸 Node 里跑）。3 是规范里定死的值。
 */
const TEXT_NODE = 3;

/**
 * 深度优先、按**文档顺序**收集 `root` 子树里的全部文本节点。
 *
 * `root` 自己就是文本节点时收它一个（顶层裸文本块是这种形状 —— `block.ts`
 * 的兜底路径真的会产出它）。
 *
 * 空文字的文本节点**照样收**：它的长度是 0，对偏移没有影响，而"收不收它"
 * 一旦变成一条判断，`ranges` 里的 `node` 下标就会与调用方数的下标对不上。
 * 长度 0 的段在 `locateTextRange` 里天然被跳过。
 */
export function collectTextRuns(root: Node): readonly TextRun[] {
  const runs: TextRun[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === TEXT_NODE) {
      const text = node as Text;
      runs.push({ node: text, text: text.data });
      return;
    }

    for (const child of node.childNodes) {
      walk(child);
    }
  };

  walk(root);
  return runs;
}
