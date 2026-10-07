import {
  isElement,
  readGraphBlock,
  renderDocument,
  type RenderNode,
} from '@markdownbuddy/md-render';
import {
  exportTypst,
  type DegradedItem,
  type LayoutId,
  type TemplateTier,
  type TypstExport,
} from '@markdownbuddy/md-export';

export interface TypstOptions {
  readonly layout: LayoutId;
  readonly tier: TemplateTier;
  readonly title: string;
}

export function exportNodes(markdown: string): readonly RenderNode[] {
  return renderDocument(markdown, { linkify: false }).nodes;
}

export function localImageReferences(nodes: readonly RenderNode[]): readonly string[] {
  const found = new Set<string>();
  const visit = (items: readonly RenderNode[]): void => {
    for (const node of items) {
      if (isElement(node)) {
        if (node.tag === 'img' && node.attrs.src) {
          found.add(node.attrs.src);
        }
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return [...found];
}

export function htmlSourceDegradations(nodes: readonly RenderNode[]): readonly DegradedItem[] {
  const degraded: DegradedItem[] = [];
  const visit = (items: readonly RenderNode[]): void => {
    for (const node of items) {
      if (!isElement(node)) {
        continue;
      }
      const graph = readGraphBlock(node);
      if (graph !== null) {
        degraded.push({
          kind: 'graph',
          detail: `${graph.engine} 图表未绘制，Markdown 源码已保留`,
        });
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return degraded;
}

export function typstSource(
  nodes: readonly RenderNode[],
  options: TypstOptions,
  availableImages: ReadonlyMap<string, string>,
): TypstExport {
  return exportTypst(nodes, {
    layout: options.layout,
    tier: options.tier,
    template: { title: options.title },
    resolveImage: (source) => {
      if (/^(?:data:|https?:)/i.test(source)) {
        return null;
      }
      const prepared = availableImages.get(source);
      return prepared ?? null;
    },
  });
}
