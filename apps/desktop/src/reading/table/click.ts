/**
 * T9c 第六批 · **坐标通道 ②** 的 DOM 那一半：一次点击 → 是哪一格。
 *
 * ## 判据的分布
 *
 * | 判断 | 在哪 | 判据 |
 * |---|---|---|
 * | 两个坐标属性 → 一格 | `app/table-selection.ts` 的 `cellRefFrom` | 裸 Node，纯字符串 |
 * | 下标 → 源码偏移 | 同上的 `tableStartOf` | 裸 Node |
 * | **往上走找格 / 找表 / 数第几张顶层表** | 本文件 | 替身 DOM（`@markdownbuddy/md-render/fake-dom`） |
 *
 * 第三行本来是最该"写在组件里、靠真机点一下看"的一类，但它恰恰是**最容易错且
 * 不报错**的一段（数错一张表 ⇒ 光标跳到另一张表上）。所以这一段单独成模块，
 * 而且只用替身 DOM **真的支持**的那几个 API 走：
 *
 * * `parentNode`（逐级往上）
 * * `tagName`（**大写**，规范如此）
 * * `getAttribute` / `children`（⚠️ 替身的 `children` 含文本节点、真 DOM 的不含
 *   —— 所以这里只拿 `tagName` 比，两种实现下结论一致）
 *
 * **刻意不用** `closest` / `querySelectorAll` / `matches` / `dataset`：替身里
 * 一个都没有，用了就等于把这段判据挪回"只能靠真机验"。
 *
 * ## ⚠️ 链接优先
 *
 * 一格里可以放链接。点它的时候用户想的是"跟着链接走"，而正文里那条链接处理器
 * （`DocumentBody` 的 effect 4）**也**在同一个容器上听着同一个 `click` ——
 * 两个处理器会同时动手（它 `preventDefault` 但不 `stopPropagation`）。
 * 所以往上走的路上撞见 `<a>` 就整格放弃：一次点击只表达一件事。
 *
 * ## ⚠️ 只认**顶层**表
 *
 * 嵌套在引用块 / 列表项里的表不在 `RenderedDocument.tableStarts` 里（那边只收
 * 顶层块）。这里要是把它算进下标，后面每一张表都会**错位一位** —— 而症状是
 * 光标跳到另一张表上，不报错。判据就是 `parentNode === article`。
 */

import { COLUMN_ATTR, ROW_ATTR } from '@markdownbuddy/md-render';

import { cellSelectionFrom, type CellSelection } from '../../app/table-selection.ts';

/**
 * 往上走一次，把"这一格"与"它所属的表"一起收出来。
 *
 * ## 为什么是**一条**循环，不是两条
 *
 * 拆成 `cellOf` / `tableOf` 两个函数的话，后者那个"走到正文容器就停"的上界是
 * **运行期不可达**的：前者的结果已经保证格子在本容器内，它上面的表自然也在这个
 * 容器内 —— 于是那条守卫永远不生效，突变验证只会把它记成白名单，而下一个人
 * 以为这里有两道闸。一条循环只留一处判断，顺带把两次遍历并成一次。
 *
 * ## 也**不设**"往上走到哪儿为止"
 *
 * 试过 `cursor !== article` 那个上界，它同样不可达：真正决定"这张表算不算数"
 * 的是 `topLevelTableIndex` 里的 `table.parentNode === article` —— 无论往上走到
 * 多远，容器外那张表都过不了那一关。多写一道守卫就是多一条永远不生效的分支。
 *
 * ## 链接优先
 *
 * 一格里的链接被点中时，用户想的是"跟着链接走"，而正文里那条链接处理器
 * （`DocumentBody` 的 effect 4）**也**在同一个容器上听着同一个 `click` ——
 * 两个处理器会同时动手（它 `preventDefault` 但不 `stopPropagation`）。
 * 所以路上撞见 `<a>` 就整格放弃：一次点击只表达一件事。
 *
 * `<a>` 只会出现在格**里面**（markdown 里链接不能包住一个表格单元），所以往上
 * 走时先撞见的一定是它 —— 不需要再判"找到格了没有"。
 *
 * ⚠️ 假设 `target` 是**元素**。鼠标事件的目标本来就是元素（文本节点不会成为
 * 点击目标），`DocumentBody` 里那条既有的链接处理器也建立在同一条假设上
 * （它直接对 `event.target` 调 `closest`）。
 */
interface CellPath {
  readonly cell: Element;
  /** 往上找到的 `<table>`；形状异常时是 `null`（调用方放弃）。 */
  readonly table: Element | null;
}

function pathOf(target: Element | null): CellPath | null {
  let cursor: Element | null = target;
  let cell: Element | null = null;
  let table: Element | null = null;

  while (cursor !== null) {
    if (cursor.tagName === 'A') {
      return null;
    }
    if (cell === null && cursor.getAttribute(ROW_ATTR) !== null) {
      cell = cursor;
    }
    if (table === null && cursor.tagName === 'TABLE') {
      table = cursor;
    }
    cursor = cursor.parentNode as Element | null;
  }

  return cell === null ? null : { cell, table };
}

/**
 * 这张表是**顶层**表时，它前面还有几张顶层表；不是顶层表就交回 `null`。
 *
 * `null` 与"下标 0"是两件事：前者是"这张表根本不在 `tableStarts` 的账上"，
 * 后者是"它是第一张"。混成 `0` 的症状是点引用块里的表，光标跑到**正文第一张
 * 顶层表**上去。
 */
function topLevelTableIndex(table: Element, article: Element): number | null {
  if (table.parentNode !== article) {
    return null;
  }

  const siblings = article.children;
  let index = 0;

  for (let position = 0; position < siblings.length; position += 1) {
    const sibling = siblings[position];
    if (sibling === undefined) {
      continue;
    }
    if (sibling === table) {
      return index;
    }
    if (sibling.tagName === 'TABLE') {
      index += 1;
    }
  }

  // 形状上不可达（`parentNode` 那道判据已经保证它是子节点），但类型上要收窄
  // —— 与 `tableNavigation.ts` 里那些"理论不可达"的收窄同一个立场：不硬转。
  return null;
}

/**
 * 一次点击 → 该选中哪一格（`null` = 这一下不归我们管）。
 *
 * 纯"读 DOM"，没有任何副作用，所以替身 DOM 里可以直接喂一个元素进来问结论。
 */
export function cellSelectionAt(
  target: Element | null,
  article: Element,
  tableStarts: readonly number[],
): CellSelection | null {
  const path = pathOf(target);
  if (path === null || path.table === null) {
    return null;
  }

  return cellSelectionFrom(
    topLevelTableIndex(path.table, article),
    path.cell.getAttribute(ROW_ATTR),
    path.cell.getAttribute(COLUMN_ATTR),
    tableStarts,
  );
}

export interface TableClickOptions {
  /** 挂监听的地方（正文的滚动容器）。点击靠冒泡走到这儿。 */
  readonly root: Element;
  /** 正文容器 —— 往上走的上界，也是数顶层表的地方。 */
  readonly article: Element;
  /**
   * 当前的 `RenderedDocument.tableStarts`。
   *
   * 是个**取值器**而不是数组：换文档时它整条都换了，闭包捕获旧数组的症状是
   * "换了一份文档之后点击跳到上一份文档的偏移上"。
   */
  readonly tableStarts: () => readonly number[];
  readonly onSelect: (selection: CellSelection) => void;
}

/**
 * 挂上"点表格里的一格"这条监听。交回的是卸载函数。
 *
 * 委托在 `root` 上而不是逐格挂：正文是虚拟化的，格子会随滚动**反复挂上摘下**，
 * 逐格挂监听就得在每次窗口变化时重挂一遍（漏一处的症状是"某些格子点了没反应"，
 * 且只在滚动之后出现）。
 */
export function attachTableCellClicks(options: TableClickOptions): () => void {
  const onClick = (event: Event): void => {
    const selection = cellSelectionAt(
      event.target as Element | null,
      options.article,
      options.tableStarts(),
    );
    if (selection !== null) {
      options.onSelect(selection);
    }
  };

  options.root.addEventListener('click', onClick);
  return () => options.root.removeEventListener('click', onClick);
}
