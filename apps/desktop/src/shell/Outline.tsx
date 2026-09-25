/**
 * 大纲侧栏。
 *
 * 两条设计取舍：
 *
 * * **扁平列表 + 缩进**，而不是折叠树。折叠状态是"按可见行"维护的，
 *   嵌套结构反而要多做一次拍平；而大纲的项数通常在几十条量级，
 *   折叠带来的收益很小。
 * * **层级用内联样式表达**，因为层级是数据（1–6）而不是样式。写死六个
 *   类名意味着 `h7` 出现时要改 CSS；用 `--depth` 一个变量，
 *   缩进量跟着令牌走。
 */

import type { Heading } from '@markdownbuddy/md-render';

import { scrollToHeading } from '../reading/scroll.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
interface OutlineProps {
  readonly headings: readonly Heading[];
  readonly activeId: string | null;
}

export function Outline({ headings, activeId }: OutlineProps) {
  const t = useT();
  if (headings.length === 0) {
    return (
      <aside className="app-outline" aria-label={t(MESSAGE_KEYS.outlineTitle)}>
        <p className="app-outline-empty">{t(MESSAGE_KEYS.outlineEmpty)}</p>
      </aside>
    );
  }

  return (
    <aside className="app-outline" aria-label={t(MESSAGE_KEYS.outlineTitle)}>
      <nav className="app-outline-list">
        {headings.map((heading) => (
          <button
            key={heading.id}
            type="button"
            className="app-outline-item"
            // 缩进量 = (层级 - 1) × 一个步长。用 CSS 变量传，避免为 6 个层级
            // 各写一条规则。
            style={{ '--depth': heading.level - 1 } as React.CSSProperties}
            data-active={heading.id === activeId ? 'true' : undefined}
            // `aria-current="location"` 是无障碍上表达"当前所在章节"的正确语义，
            // 比只加个高亮色对屏幕阅读器友好得多。
            aria-current={heading.id === activeId ? 'location' : undefined}
            title={heading.text}
            onClick={() => scrollToHeading(heading.id)}
          >
            {heading.text}
          </button>
        ))}
      </nav>
    </aside>
  );
}
