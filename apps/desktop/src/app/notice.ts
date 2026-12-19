import type { MessageKey } from '@markdownbuddy/md-render';
import { t } from '../locales/i18n.ts';

// Retain the message, not a callback over the document that produced it.
export function noticeFor(key: MessageKey, params: Record<string, string> = {}) {
  return { notice: t(key, params), noticeMessage: { key, params } };
}
