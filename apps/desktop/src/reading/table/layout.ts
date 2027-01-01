import type { RenderNode } from '@markdownbuddy/md-render';

// Size the sheet from the document, never from the currently mounted window.
// Switching between a paragraph and a table must not move the page sideways.
export function needsWidePage(nodes: readonly RenderNode[], texts: readonly string[]): boolean {
  return nodes.some((node, i) => {
    if (node.kind !== 'element' || node.tag !== 'table') return false;
    const body = node.children.find(child => child.kind === 'element' && child.tag === 'tbody');
    if (body?.kind !== 'element') return false;
    const row = body.children[0];
    if (row?.kind !== 'element') return false;
    const columns = row.children.length;
    return columns >= 4 || (columns >= 2 && (texts[i]?.length ?? 0) > 44 * body.children.length);
  });
}
