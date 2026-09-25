/**
 * 阅读进度条。
 *
 * 一条 2px 的细线贴在正文区顶部，用强调色。不用动画过渡：
 * 进度是滚动事件的直接反映，加过渡会让人感觉"慢半拍"。
 *
 * 用 `transform: scaleX()` 而不是 `width`：改宽度会触发布局，改 transform
 * 只走合成层。滚动时这条线每帧都在动，这一点差别是实打实的（§6.3 要求
 * 10MB 文档下滚动 ≥ 55fps）。
 */

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { useT } from '../locales/useT.ts';
interface ReadingProgressProps {
  /** 0–1。 */
  readonly ratio: number;
}

export function ReadingProgress({ ratio }: ReadingProgressProps) {
  const t = useT();
  return (
    <div
      className="app-progress"
      role="progressbar"
      aria-label={t(MESSAGE_KEYS.progressLabel)}
      // 无障碍工具读的是百分比整数，不是三位小数。
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="app-progress-fill"
        // 从左侧开始缩放，所以要配合 transform-origin: left。
        style={{ transform: `scaleX(${ratio})` }}
      />
    </div>
  );
}
