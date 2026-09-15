/**
 * 跳到某个标题。
 *
 * 抽成公共函数，是因为有两个入口要做同一件事：大纲侧栏的点击，以及正文里
 * 形如 `[看这里](#某标题)` 的页内锚点。写两遍就会出现"侧栏是平滑滚动、
 * 正文链接是瞬移"这类不一致。
 *
 * ## 虚拟化之后多出来的那一条路
 *
 * `getElementById` 只找得到**已经挂在 DOM 里**的标题。块级虚拟化只挂视口附近
 * 那几块，于是"点目录跳到第三章"在第三章还没进窗口时**静默没反应** ——
 * 按钮点了、什么都不发生、没有报错。
 *
 * 所以顺序是：
 *
 * 1. 先按字面查 id。查得到就用原生 `scrollIntoView` —— 它自动找最近的可滚动
 *    祖先，还会算上 `scroll-margin-top`（标题不该正好顶在窗口边缘），是最准的一条。
 * 2. 查不到（在窗口外，不在 DOM 里）交给注册的**定位器**。正文组件按高度模型
 *    算出目标位置，再把容器滚过去 —— 见 `setHeadingLocator`。
 */

/** 窗口外锚点的定位器。没这个锚点时**什么都不做**（静默，与原生路径一致）。 */
export type HeadingLocator = (id: string) => void;

let locator: HeadingLocator | null = null;

/**
 * 注册 / 注销"窗口外标题的定位器"。
 *
 * 用模块级单例，理由与 `lightbox.ts` 相同：同一时刻界面上只有一篇正文，而调用方
 * （大纲侧栏）长在另一棵子树里 —— 把它当属性一路穿下去，只会在两者之间多出两条
 * 与它们都无关的接口。传 `null` 注销（正文组件卸载时），这只影响"窗口外的标题"，
 * 窗口内的标题照旧走原生路径。
 */
export function setHeadingLocator(next: HeadingLocator | null): void {
  locator = next;
}

/**
 * 该用哪种滚动行为。
 *
 * 单独抽出来是因为它有**两个**调用点（原生路径与定位器路径），而"尊重
 * `prefers-reduced-motion`"这条必须两边一致 —— 各写一遍，迟早只改一处，
 * 而症状是"从目录跳转平滑、从正文链接跳转瞬移"这种没人会写成用例的差异。
 */
export function preferredScrollBehavior(): ScrollBehavior {
  // 前庭功能敏感的用户会被平滑滚动晃到；系统开了"减少动态效果"就瞬移。
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

/** 平滑滚动到指定锚点。目标不存在、且没有定位器时静默返回。 */
export function scrollToHeading(id: string): void {
  const target = window.document.getElementById(id);

  if (target) {
    target.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
    return;
  }

  // 窗口外的标题不在 DOM 里。注意这里**不去问动效偏好**：定位器自己会问
  // （它可能已经挂过一次了，再问一次等于每次点击多一次 `matchMedia`）。
  locator?.(id);
}

/**
 * 正文内容原点在**滚动坐标**里的位置 —— 高度模型的坐标（"第 i 块顶边 = 前 i 块之和"）
 * 与滚动容器的 `scrollTop` 之间，只差这一段。
 *
 * ## 为什么用矩形差值量
 *
 * 写死 `.app-prose` 的上内边距也能得到同一个数，但那条路是**跨文件耦合**：
 * 改一次 CSS，这里就静默错位，而症状是"当前章节高亮慢半拍""点目录差一点到位" ——
 * 没人会想到去查内边距。两个矩形相减只依赖"正文在滚动内容里的位置"这一个事实。
 *
 * ## 为什么参数是结构类型
 *
 * 调用方传的是真 DOM 元素，测试传的是两个只有这两个成员的对象。这个函数需要的
 * 就是"能读 `top`"和"能读 `scrollTop`"，写成 `HTMLElement` 只会逼测试去搬一整套
 * DOM 替身来验一条减法。
 *
 * ⚠️ 三个量缺一不可：少掉 `scrollTop` 那一项，算出来的就是**视口坐标**，而它要跟
 * `scrollTop` 比大小 —— 于是除了滚到顶部以外，"当前章节"永远只认第一个标题。
 * 这种错法不报错，只是高亮一直停在开头。
 */
export function contentOrigin(
  root: { readonly scrollTop: number; getBoundingClientRect(): { readonly top: number } },
  article: { getBoundingClientRect(): { readonly top: number } },
): number {
  return article.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
}
