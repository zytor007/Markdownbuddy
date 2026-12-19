import { formatCount } from '../app/format.ts';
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

import { flushSync } from 'react-dom';
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { Heading } from '@markdownbuddy/md-render';

import { scrollToHeading } from '../reading/scroll.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
import { IconOutline, IconSearch } from './icons.tsx';

interface OutlineProps {
  readonly headings: readonly Heading[];
  readonly activeId: string | null;
}

// Keep all heading links keyboard- and screen-reader-accessible. A change
// of active section only updates the two groups that contain the old and new link.
const GROUP_SIZE = 64;
const FILTER_THRESHOLD = 12;
const FOLLOW_DELAY_MS = 100;

const HeadingGroup = memo(function HeadingGroup({ headings, activeId, tabStop, offset }: OutlineProps & {
  readonly tabStop: string | null;
  readonly offset: number;
}) {
  return (
    <div className="app-outline-group" style={{ '--rows': headings.length } as CSSProperties}>
      {headings.map((heading, index) => (
        <button
          key={heading.id}
          type="button"
          className="app-outline-item"
          tabIndex={heading.id === tabStop ? 0 : -1}
          data-index={offset + index}
          data-level={heading.level}
          value={heading.id}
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

const compactOutline = window.matchMedia('(max-width: 52rem)');

function subscribeToWidth(listener: () => void) {
  compactOutline.addEventListener('change', listener);
  return () => compactOutline.removeEventListener('change', listener);
}

const CompactOptions = memo(function CompactOptions({ headings }: Pick<OutlineProps, 'headings'>) {
  return headings.map((heading) => (
    <option key={heading.id} value={heading.id}>
      {'  '.repeat(Math.max(0, heading.level - 1))}{heading.text}
    </option>
  ));
});

export const Outline = memo(function Outline({ headings, activeId }: OutlineProps) {
  const t = useT();
  const compact = useSyncExternalStore(subscribeToWidth, () => compactOutline.matches);
  const [viewport, setViewport] = useState({ first: 0, last: 1 });
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const selector = useRef<HTMLSelectElement>(null);
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => needle
    ? headings.filter(heading => heading.text.toLowerCase().includes(needle))
    : headings, [headings, needle]);
  const { groups, groupOf } = useMemo(() => {
    const groups: Heading[][] = [];
    const groupOf = new Map<string, number>();
    for (let start = 0; start < visible.length; start += GROUP_SIZE) {
      const group = visible.slice(start, start + GROUP_SIZE);
      for (const heading of group) groupOf.set(heading.id, groups.length);
      groups.push(group);
    }
    return { groups, groupOf };
  }, [visible]);
  const activeGroup = activeId === null ? undefined : groupOf.get(activeId);
  const selected = activeGroup === undefined ? null : activeId;
  const tabStop = focused && groupOf.has(focused) ? focused : selected ?? visible[0]?.id;
  const tabGroup = tabStop ? groupOf.get(tabStop) : undefined;

  const virtual = !compact && visible.length > 512;
  // Preserve the focused group across scroll. All other offscreen groups
  // reserve their exact height without keeping thousands of buttons alive.
  function updateViewport(nav: HTMLElement) {
    const step = nav.firstElementChild?.getBoundingClientRect().height;
    if (!step) return;
    const first = Math.max(0, Math.floor(nav.scrollTop / step) - 1);
    const last = Math.ceil((nav.scrollTop + nav.clientHeight) / step);
    setViewport(old => old.first === first && old.last === last ? old : { first, last });
  }
  useEffect(() => {
    const nav = list.current;
    if (!virtual || !nav) return;
    const observer = new ResizeObserver(() => updateViewport(nav));
    observer.observe(nav);
    updateViewport(nav);
    return () => observer.disconnect();
  }, [virtual, visible]);
  useEffect(() => {
    // Keep the current section visible without moving keyboard focus while browsing other headings.
    const nav = list.current;
    if (!nav || nav.contains(document.activeElement)) return;
    if (needle) {
      nav.scrollTop = 0;
      return;
    }
    if (activeGroup === undefined) return;
    // Keep aria-current immediate. During a fast drag WebKit otherwise lays
    // out a different offscreen group on every frame to reveal its button.
    const follow = () => {
      if (nav.contains(document.activeElement)) return;
      nav.children[activeGroup]?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
    };
    if (groups.length === 1) {
      follow();
      return;
    }
    const timer = window.setTimeout(follow, FOLLOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [selected, needle, compact, groups, activeGroup]);

  function focusItem(index: number) {
    if (virtual && visible[index]) {
      const id = visible[index].id;
      flushSync(() => setFocused(id));
    }
    const item = list.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"]`);
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <aside className="app-outline" aria-label={t(MESSAGE_KEYS.outlineTitle)}>
      <div className="workspace-outline-head">
        <IconOutline size={16} />
        <span>{t(MESSAGE_KEYS.outlineTitle)}</span>
        {headings.length >= FILTER_THRESHOLD && (
          <span className="workspace-outline-count" role="status">
            {needle ? `${formatCount(visible.length)} / ` : ''}{formatCount(headings.length)}
          </span>
        )}
      </div>
      {headings.length >= FILTER_THRESHOLD && (
        <label className="workspace-outline-filter">
          <IconSearch size={14} />
          <input
            ref={filter}
            type="search"
            aria-label={t(MESSAGE_KEYS.outlineFilter)}
            placeholder={t(MESSAGE_KEYS.outlineFilter)}
            value={query}
            onChange={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') setQuery('');
              if (!visible.length) return;
              if (event.key === 'Enter' && visible[0]) {
                event.preventDefault();
                scrollToHeading(visible[0].id);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (compact) selector.current?.focus();
                else focusItem(event.key === 'ArrowDown' ? 0 : visible.length - 1);
              }
            }}
          />
        </label>
      )}
      {headings.length === 0 ? (
        <p className="app-outline-empty">{t(MESSAGE_KEYS.outlineEmpty)}</p>
      ) : visible.length === 0 ? (
        <p className="app-outline-empty" role="status">{t(MESSAGE_KEYS.findNoResults)}</p>
      ) : compact ? (
        <select
          ref={selector}
          className="workspace-outline-select"
          aria-label={t(MESSAGE_KEYS.outlineTitle)}
          value={selected ?? ''}
          onChange={(event) => scrollToHeading(event.currentTarget.value)}
        >
          <option value="" disabled>{t(MESSAGE_KEYS.toolbarOutlineJump)}</option>
          <CompactOptions headings={visible} />
        </select>
      ) : (
        <nav
          ref={list}
          className="app-outline-list"
          data-count={visible.length}
          data-windowed={virtual || undefined}
          onScroll={virtual ? event => updateViewport(event.currentTarget) : undefined}
          data-short={visible.length <= GROUP_SIZE || undefined}
          aria-label={t(MESSAGE_KEYS.outlineTitle)}
          onFocus={event => {
            if (event.target instanceof HTMLButtonElement) setFocused(event.target.value);
          }}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
          }}
          onKeyDown={event => {
            if (!(event.target instanceof HTMLButtonElement)) return;
            const index = Number(event.target.dataset.index);
            switch (event.key) {
              case 'Home': focusItem(0); break;
              case 'End': focusItem(visible.length - 1); break;
              case 'ArrowUp': focusItem(Math.max(0, index - 1)); break;
              case 'ArrowDown': focusItem(Math.min(visible.length - 1, index + 1)); break;
              case 'Escape':
                if (!filter.current) return;
                setQuery('');
                filter.current.focus();
                break;
              default: return;
            }
            event.preventDefault();
          }}
        >
          {groups.map((group, index) => virtual && index !== activeGroup && index !== tabGroup &&
            (index < viewport.first || index > viewport.last) ? (
              <div key={group[0]?.id} className="app-outline-placeholder" aria-hidden="true"
                style={{ '--rows': group.length } as CSSProperties} />
            ) : (
            <HeadingGroup key={group[0]?.id} headings={group}
              offset={index * GROUP_SIZE}
              tabStop={index === tabGroup && tabStop ? tabStop : null}
              activeId={index === activeGroup ? activeId : null} />
          ))}
        </nav>
      )}
    </aside>
  );
});
