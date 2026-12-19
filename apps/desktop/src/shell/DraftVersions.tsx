import { formatCount } from '../app/format.ts';
import { useMemo } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import type { Draft } from '../app/drafts.ts';
import { useT } from '../locales/useT.ts';
import { currentLanguage } from '../locales/i18n.ts';

function excerpt(text: string, at: number) {
  const start = Math.max(0, at - 24);
  return (start ? '…' : '') + text.slice(start, at + 96) + (at + 96 < text.length ? '…' : '');
}

export function DraftVersions({ drafts, selected, saved, disabled, onChoose }: {
  drafts: readonly Draft[]; selected: Draft; saved: string; disabled: boolean; onChoose: (copy: Draft) => void;
}) {
  const t = useT();
  const locale = currentLanguage();
  const labels = useMemo(() => drafts.map(copy => {
    const time = new Date(copy.updated).toLocaleString(locale);
    const old = Date.now() - copy.updated > 30 * 86400000;
    return time + ' · ' + t(MESSAGE_KEYS.draftSource, {
      owner: copy.owner.slice(0, 6), count: copy.text.length.toLocaleString(locale),
    }) + (old ? ' · ' + t(MESSAGE_KEYS.draftOlder) : '');
  }), [drafts, locale, t]);
  const at = useMemo(() => {
    let i = 0;
    while (i < saved.length && saved.charCodeAt(i) === selected.text.charCodeAt(i)) i++;
    return i;
  }, [saved, selected.text]);
  return (
    <div className="draft-versions">
      {drafts.length === 1 ? <span>{labels[0]}</span> :
        <label>{t(MESSAGE_KEYS.draftVersions, { count: formatCount(drafts.length) })}
          <select disabled={disabled} value={selected.revision} onChange={event => {
            const next = drafts[event.currentTarget.selectedIndex];
            if (next) onChoose(next);
          }}>
            {drafts.map((copy, i) => <option key={copy.revision} value={copy.revision}>{labels[i]}</option>)}
          </select>
        </label>}
      {!navigator.locks && <p>{t(MESSAGE_KEYS.draftUncertain)}</p>}
      <details>
        <summary>{t(MESSAGE_KEYS.draftCompare)}</summary>
        <div><b>{t(MESSAGE_KEYS.draftBefore)}</b> <code dir="auto">{excerpt(saved, at) || '∅'}</code></div>
        <div><b>{t(MESSAGE_KEYS.draftAfter)}</b> <code dir="auto">{excerpt(selected.text, at) || '∅'}</code></div>
      </details>
    </div>
  );
}
