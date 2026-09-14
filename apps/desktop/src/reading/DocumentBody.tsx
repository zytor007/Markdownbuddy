/**
 * 正文区域。
 *
 * 这个组件把三件事收在一个地方，因为它们互相依赖、分开写反而更绕：
 *
 * 1. **挂载渲染树**。走 `renderInto` 直接操作 DOM，而不是把节点交给 React
 *    渲染。理由见 `md-render/README.md`：块级虚拟化（M2）要由渲染器自己
 *    决定挂载时机，正文一旦进了 React 协调器，那件事就做不成了。
 *    React 管外壳，渲染器管正文 —— 分工在这儿划清。
 *
 * 2. **报告阅读位置**。滚动事件的频率是每帧好几次，所以用 rAF 合并、
 *    并且只在数值真的变了才写 store（`setProgress` 里有阈值判断）。
 *
 * 3. **拦截外链**。渲染器只负责把"这是外链"标出来（`data-external`），
 *    怎么处理是外壳的事。不拦的话，点一个 https 链接会让 WebView
 *    直接导航走 —— 应用整个消失，只剩一个网页。
 */

import { type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useEffect, useRef } from 'react';

import { mountDocument } from './blocks.ts';
import { scrollToHeading } from './scroll.ts';

/** 判定"当前章节"时，从容器顶部往下算的偏移量上限。 */
const ACTIVE_LINE_MAX_PX = 120;

interface DocumentBodyProps {
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /** 待恢复的滚动位置（0–1）。消费一次后由父级清空。 */
  readonly restoreTo: number | null;
  readonly onRestoreConsumed: () => void;
  readonly onProgress: (ratio: number) => void;
  readonly onActive: (id: string | null) => void;
}

export function DocumentBody({
  nodes,
  headings,
  restoreTo,
  onRestoreConsumed,
  onProgress,
  onActive,
}: DocumentBodyProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);

  // 回调每次渲染都是新函数（store 的 action 是稳定的，但包装它的箭头函数不是），
  // 用 ref 转一手，免得它们进 effect 依赖数组、把观察器反复拆了重建。
  const progressRef = useRef(onProgress);
  const activeRef = useRef(onActive);
  const consumedRef = useRef(onRestoreConsumed);
  progressRef.current = onProgress;
  activeRef.current = onActive;
  consumedRef.current = onRestoreConsumed;

  // ── 1. 挂载 ──────────────────────────────────────────────────────────
  useEffect(() => {
    const host = articleRef.current;
    if (!host) {
      return;
    }

    // 两件事都在 `mountDocument` 里：**建树**（行内公式在建树时同步渲染）与
    // **挂重块**（块级公式走 `registry.mount()`，将来虚拟化也走这条）。分开的
    // 理由见 `blocks.ts` —— 行内必须同步，块级要留给虚拟化决定时机。
    const handles = mountDocument(host, nodes);

    // 卸载时逐个 destroy：今天的公式是静态 DOM、destroy 是空操作，
    // 但契约要求"虚拟化频繁 destroy 也不漏东西"，这条路径现在就得是通的。
    return () => {
      for (const handle of handles) {
        handle.destroy();
      }
    };
  }, [nodes]);

  // ── 2. 测量 + 滚动上报 ────────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    const article = articleRef.current;
    if (!root || !article) {
      return;
    }

    /** 每个标题相对滚动容器内容顶部的距离。 */
    let offsets: { id: string; top: number }[] = [];
    let frame = 0;

    /**
     * 重新测量标题位置。
     *
     * 用 `getBoundingClientRect` 的差值而不是 `offsetTop`：后者是相对
     * **最近的定位祖先**，一旦将来有人给正文里加个 `position: relative`
     * 的包裹层，测量就会静默错位。`scrollTop` 的差值只依赖两件事，
     * 没有这种隐藏耦合。
     */
    const measure = (): void => {
      const rootTop = root.getBoundingClientRect().top;
      offsets = [];

      for (const heading of headings) {
        // 标题 id 来自 slugify，可能含汉字。`CSS.escape` 保证它作为选择器合法。
        const element = root.querySelector(`#${CSS.escape(heading.id)}`);
        if (element instanceof HTMLElement) {
          offsets.push({
            id: heading.id,
            top: element.getBoundingClientRect().top - rootTop + root.scrollTop,
          });
        }
      }
    };

    /** 二分找出"最后一个已经滚过的标题"。 */
    const activeAt = (scrollTop: number): string | null => {
      const line = scrollTop + Math.min(ACTIVE_LINE_MAX_PX, root.clientHeight * 0.2);
      let low = 0;
      let high = offsets.length - 1;
      let found: string | null = null;

      while (low <= high) {
        const middle = (low + high) >> 1;
        const candidate = offsets[middle];
        if (candidate && candidate.top <= line) {
          found = candidate.id;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }

      return found;
    };

    const report = (): void => {
      frame = 0;

      const scrollable = root.scrollHeight - root.clientHeight;
      progressRef.current(scrollable > 0 ? root.scrollTop / scrollable : 1);
      activeRef.current(activeAt(root.scrollTop));
    };

    const onScroll = (): void => {
      // 滚动事件一帧能来好几次；合并成一次上报。
      if (frame === 0) {
        frame = requestAnimationFrame(report);
      }
    };

    measure();
    // 首帧先报一次，免得空文档时进度条停在 0、状态栏也没有章节名。
    report();
    root.addEventListener('scroll', onScroll, { passive: true });

    // 内容尺寸变了（图片加载完、窗口缩放、字号调整）就得重新测量。
    // 观察正文本身而不是容器：容器尺寸不变时内容一样会长高。
    const observer = new ResizeObserver(() => {
      measure();
      report();
    });
    observer.observe(article);

    return () => {
      root.removeEventListener('scroll', onScroll);
      observer.disconnect();
      if (frame !== 0) {
        cancelAnimationFrame(frame);
      }
    };
  }, [headings, nodes]);

  // ── 3. 恢复上次的阅读位置 ────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    if (restoreTo === null || !root) {
      return;
    }

    const scrollable = root.scrollHeight - root.clientHeight;
    if (scrollable > 0) {
      root.scrollTop = scrollable * restoreTo;
    }
    consumedRef.current();
  }, [restoreTo, nodes]);

  // ── 4. 链接处理 ─────────────────────────────────────────────────────
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) {
      return;
    }

    const onClick = (event: MouseEvent): void => {
      const anchor = (event.target as Element | null)?.closest('a');
      if (!(anchor instanceof HTMLAnchorElement)) {
        return;
      }

      const href = anchor.getAttribute('href') ?? '';

      // 页内锚点：交给容器自己滚，避免修改 URL 的 hash（WebView 里那会把
      // 历史记录搞乱，而用户只是想跳个标题）。
      if (href.startsWith('#')) {
        event.preventDefault();
        scrollToHeading(href.slice(1));
        return;
      }

      if (anchor.dataset['external'] === 'true') {
        event.preventDefault();
        void openUrl(href).catch(() => undefined);
      }
    };

    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, []);

  return (
    <div className="app-doc-scroll" ref={scrollRef}>
      <article className="app-prose" ref={articleRef} />
    </div>
  );
}
