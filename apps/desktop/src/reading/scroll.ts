/**
 * 跳到某个标题。
 *
 * 抽成公共函数，是因为有两个入口要做同一件事：大纲侧栏的点击，以及正文里
 * 形如 `[看这里](#某标题)` 的页内锚点。写两遍就会出现"侧栏是平滑滚动、
 * 正文链接是瞬移"这类不一致。
 *
 * 用 `scrollIntoView` 而不是手算滚动位置：它会自动找最近的**可滚动祖先**
 * （也就是正文容器），不需要把容器的 ref 传进来，也就不会在大纲与正文之间
 * 多一条耦合。
 */

/** 平滑滚动到指定锚点。目标不存在时静默返回。 */
export function scrollToHeading(id: string): void {
  const target = window.document.getElementById(id);
  if (!target) {
    return;
  }

  // 前庭功能敏感的用户会被平滑滚动晃到；系统开了"减少动态效果"就瞬移。
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  target.scrollIntoView({
    behavior: reduceMotion ? 'auto' : 'smooth',
    block: 'start',
  });
}
