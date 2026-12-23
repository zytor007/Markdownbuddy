import {
  isElement,
  readGraphBlock,
  readMath,
  renderDocument,
  type RenderNode,
} from '@markdownbuddy/md-render';
import {
  exportTypst,
  type DegradedItem,
  type LayoutId,
  type TypstTier,
  type TypstExport,
} from '@markdownbuddy/md-export';

import { publicationLanguage } from '../locales/languages.ts';

export interface TypstOptions {
  readonly mathAlt?: boolean;
  readonly layout: LayoutId;
  readonly tier: TypstTier;
  readonly pictures?: ReadonlyMap<RenderNode, string>;
  readonly title: string;
  readonly language?: string;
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
    mathAlt: options.mathAlt ?? false,
    layout: options.layout,
    pictures: options.pictures,
    tier: options.tier,
    template: { title: options.title, language: publicationLanguage(options.language) },
    resolveImage: (source) => {
      if (/^(?:data:|https?:)/i.test(source)) {
        return null;
      }
      const prepared = availableImages.get(source);
      return prepared ?? null;
    },
  });
}

/** Read the parsed snapshot so code examples cannot masquerade as diagrams. */
export function exportInventory(nodes: readonly RenderNode[]) {
  const graphs: string[] = [];
  let formulas = 0;
  function visit(items: readonly RenderNode[]) {
    for (const node of items) {
      if (!isElement(node)) continue;
      const graph = readGraphBlock(node);
      if (graph) graphs.push(graph.engine);
      if (readMath(node)) formulas++;
      visit(node.children);
    }
  }
  visit(nodes);
  return { graphs, formulas, images: localImageReferences(nodes) };
}
