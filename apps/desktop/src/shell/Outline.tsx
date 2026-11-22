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

import { memo, useMemo, type CSSProperties } from 'react';
import type { Heading } from '@markdownbuddy/md-render';

import { scrollToHeading } from '../reading/scroll.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
interface OutlineProps {
  readonly headings: readonly Heading[];
  readonly activeId: string | null;
}

// Keep all heading links keyboard- and screen-reader-accessible. A change
// of active section only updates the two groups that contain the old and new link.
const GROUP_SIZE = 64;

const HeadingGroup = memo(function HeadingGroup({ headings, activeId }: OutlineProps) {
  return (
    <div className="app-outline-group" style={{ '--rows': headings.length } as CSSProperties}>
      {headings.map((heading) => (
        <button
          key={heading.id}
          type="button"
          className="app-outline-item"
          style={{ '--depth': heading.level - 1 } as CSSProperties}
          data-active={heading.id === activeId ? 'true' : undefined}
          aria-current={heading.id === activeId ? 'location' : undefined}
          title={heading.text}
          onClick={() => scrollToHeading(heading.id)}
        >
          {heading.text}
        </button>
      ))}
    </div>
  );
});

export const Outline = memo(function Outline({ headings, activeId }: OutlineProps) {
  const t = useT();
  const { groups, groupOf } = useMemo(() => {
    const groups: Heading[][] = [];
    const groupOf = new Map<string, number>();
    for (let start = 0; start < headings.length; start += GROUP_SIZE) {
      const group = headings.slice(start, start + GROUP_SIZE);
      for (const heading of group) groupOf.set(heading.id, groups.length);
      groups.push(group);
    }
    return { groups, groupOf };
  }, [headings]);
  const activeGroup = activeId === null ? undefined : groupOf.get(activeId);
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
        {groups.map((group, index) => (
          <HeadingGroup key={group[0]?.id} headings={group} activeId={index === activeGroup ? activeId : null} />
        ))}
      </nav>
    </aside>
  );
});
