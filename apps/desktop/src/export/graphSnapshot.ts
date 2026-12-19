import { isElement, readGraphBlock, type RenderNode } from '@markdownbuddy/md-render';
import { yieldToUi } from './yield.ts';

let graphId = 0;

// Render in isolation. Never insert diagram markup in the active document.
export async function snapshotSvg(node: RenderNode, doc: Document, signal?: AbortSignal) {
  const graph = readGraphBlock(node);
  if (!graph) throw new Error('Not a graph');
  const { renderExportGraph, parseSvg } = await import('../reading/graph.ts');
  signal?.throwIfAborted();
  // A daily Gantt at print width should not show two overlapping dates per day.
  // Preserve the author's explicit scale and format.
  const gantt = /^\s*gantt\s*$/im.test(graph.source);
  const source = gantt && !/^\s*axisFormat\s/im.test(graph.source)
    ? graph.source.replace(/^(\s*gantt)[ \t]*$/im, '$1\n    axisFormat %m-%d') : graph.source;
  const result = await renderExportGraph({
    id: 'mb-export-' + ++graphId, engine: graph.engine, source, viewport: { width: gantt ? 720 : 900, height: 420 },
  });
  signal?.throwIfAborted();
  const svg = result.ok && parseSvg(result.svg, doc);
  if (!svg) throw new Error('No static image');
  if (gantt) {
    for (const label of svg.querySelectorAll<SVGTextElement>('.taskText, .taskTextOutsideLeft, .taskTextOutsideRight, .sectionTitle')) {
      label.style.fontSize = '14px';
    }
  }
  return svg;
}

// Typst ignores foreignObject. Convert plain text labels and explicit line breaks. Prefer
// intact source to an image with missing labels, links or unsupported media.
function printableSvg(svg: Element) {
  if (svg.querySelector('script, image, iframe, object, video, audio, embed')) return null;
  for (const label of svg.querySelectorAll('foreignObject')) {
    if (label.querySelector('img, svg, math, a, p + p, input, canvas')) return null;
    const copy = label.cloneNode(true) as Element;
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    const value = copy.textContent?.trim() ?? '';
    if (!value && !label.childElementCount) { label.remove(); continue; }
    const width = Number(label.getAttribute('width'));
    const height = Number(label.getAttribute('height'));
    const lines = value.split(/\r?\n/);
    const lineHeight = height / lines.length;
    if (!value || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 ||
        lineHeight <= 0 || lineHeight > 34 || lines.length > 12) return null;
    const ns = 'http://www.w3.org/2000/svg';
    const text = svg.ownerDocument.createElementNS(ns, 'text');
    const x = Number(label.getAttribute('x') ?? 0) + width / 2;
    const y = Number(label.getAttribute('y') ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    text.setAttribute('text-anchor', 'middle');
    const size = Math.min(15, Math.max(10, lineHeight * 0.8));
    text.setAttribute('font-size', String(size));
    text.setAttribute('fill', '#25252b');
    lines.forEach((line, index) => {
      // Explicit coordinates work in both SVG viewers and Typst's SVG backend.
      const span = lines.length === 1 ? text : svg.ownerDocument.createElementNS(ns, 'tspan');
      span.setAttribute('x', String(x));
      span.setAttribute('y', String(y + (index + 0.5) * lineHeight + size / 3));
      span.textContent = line.trim();
      if (span !== text) text.append(span);
    });
    label.replaceWith(text);
  }
  for (const text of svg.querySelectorAll('text')) {
    text.style.fontFamily = 'Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif';
  }
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of [...element.attributes]) {
      if (/^on/i.test(attr.name) || (attr.localName === 'href' && !attr.value.startsWith('#'))) return null;
    }
  }
  const data = new XMLSerializer().serializeToString(svg);
  if (/@import|url\(\s*['"]?(?!#)[a-z]+:/i.test(data)) return null;
  return data;
}

export async function typstPictures(nodes: readonly RenderNode[], signal: AbortSignal) {
  const pictures = new Map<RenderNode, string>();
  const failed: string[] = [];
  // Keep enough space for ordinary content under the native PDF source limit.
  let budget = 8 * 1024 * 1024;
  function* graphs(items: readonly RenderNode[]): Generator<RenderNode> {
    for (const node of items) {
      signal.throwIfAborted();
      if (!isElement(node)) continue;
      if (readGraphBlock(node)) yield node;
      else yield* graphs(node.children);
    }
  }
  for (const node of graphs(nodes)) {
    const graph = readGraphBlock(node)!;
    try {
      const data = budget > 0 && printableSvg(await snapshotSvg(node, document, signal));
      if (data) {
        const size = new TextEncoder().encode(JSON.stringify(data)).byteLength;
        if (size <= budget) {
          budget -= size;
          pictures.set(node, data);
        }
      }
    } catch {
      signal.throwIfAborted();
    }
    if (!pictures.has(node)) failed.push(graph.engine);
    await yieldToUi();
  }
  signal.throwIfAborted();
  return { pictures, failed };
}
