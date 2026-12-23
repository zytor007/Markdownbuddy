import { isDialogTab } from '../app/accelerator.ts';

// WebKit's system Tab preference can skip buttons. Keep modal traversal
// inside the currently focused dialog, including its first and last controls.
export function containDialogFocus(event: KeyboardEvent) {
  if (!isDialogTab(event) || event.defaultPrevented || event.isComposing) return;
  const active = document.activeElement;
  const dialog = active?.closest('dialog[open]') ?? Array.from(document.querySelectorAll('dialog[open]')).at(-1);
  if (!dialog || active?.closest('.cm-editor')) return;
  const items = Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, input, textarea, select, summary, a[href], [tabindex], [contenteditable=true]',
  )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible');
  if (!items.length) return;
  // A programmatically focused group (e.g. an update notice) is not in
  // the tab sequence. Continue at its first child, or the preceding control.
  let i = items.findIndex(el => el === active);
  if (i < 0 && active) {
    const first = items.findIndex(el => active.contains(el));
    if (first >= 0) i = event.shiftKey ? first : first - 1;
  }
  const next = event.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
  event.preventDefault();
  items[next]?.focus();
}
