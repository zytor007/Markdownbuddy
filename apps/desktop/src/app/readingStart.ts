import { renderDocument, type RenderNode } from '@markdownbuddy/md-render';

// Use the same parser as the final view. Stop before a link reference, footnote,
// media or widget that might depend on a definition outside the opening text.
const previewTags = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'em', 'strong', 's', 'code',
  'br', 'ul', 'ol', 'li', 'blockquote', 'hr',
]);

function standalone(node: RenderNode): boolean {
  if (node.kind === 'text') return !node.text.includes('[');
  return previewTags.has(node.tag) && node.children.every(standalone);
}

export function openingBlocks(text: string): readonly RenderNode[] {
  const start = text.slice(0, 8192);
  const boundary = start.lastIndexOf('\n\n');
  if (boundary <= 0) return [];
  const { nodes } = renderDocument(start.slice(0, boundary));
  const visible: RenderNode[] = [];
  for (const node of nodes) {
    if (!standalone(node) || visible.length >= 16) break;
    visible.push(node);
  }
  return visible;
}

// A hidden WebView may suspend animation frames. Never make opening a file
// depend on the window being visible.
export function yieldForReadingStart(): Promise<void> {
  return new Promise((resolve) => {
    const fallback = setTimeout(resolve, 120);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(fallback);
      resolve();
    }));
  });
}
