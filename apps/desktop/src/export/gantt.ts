// Mermaid's default Gantt width comes from the live webview, even during
// export. Set local diagram options only, never the shared renderer config.
const breaks = /<br\s*\/?>|&lt;br\s*\/?&gt;/i;
export function ganttSource(source: string) {
  const lines = source.split(/\r?\n/);
  const count = lines.reduce((n, line) => Math.max(n, line.split(breaks).length), 1);
  const barHeight = Math.max(28, Math.min(count, 12) * 18 + 8);
  const options = { gantt: { useWidth: 640, barHeight, barGap: 8, fontSize: 15, sectionFontSize: 14 } };
  const axis = /^\s*axisFormat\s/im.test(source) ? '' : '\n    axisFormat %m-%d';
  const directive = /^\s*(?:---|%%\{)/.test(source) ? '' : '%%{init: ' + JSON.stringify(options) + '}%%\n';
  return directive + source.replace(/^([ \t]*gantt)[ \t]*$/im, '$1' + axis);
}

export function formatGantt(svg: Element, autoAxis: boolean) {
  let previousDate: string | undefined;
  for (const tick of svg.querySelectorAll<SVGTextElement>('.tick text')) {
    const date = tick.textContent ?? '';
    if (autoAxis && previousDate === date) tick.remove();
    else {
      previousDate = date;
      tick.style.fontSize = '13px';
    }
  }
  for (const label of svg.querySelectorAll<SVGTextElement>(
    '.taskText, .taskTextOutsideLeft, .taskTextOutsideRight, .sectionTitle',
  )) {
    label.style.fontSize = '15px';
    label.setAttribute('font-size', '15');
    const lines = label.textContent?.trim().split(breaks);
    if (!lines || lines.length < 2 || label.children.length) continue;
    const x = label.getAttribute('x');
    const y = Number(label.getAttribute('y'));
    if (!x || !Number.isFinite(y)) continue;
    // Typst's SVG renderer and WebKit agree on absolute tspan coordinates.
    label.replaceChildren(...lines.map((line, i) => {
      const span = label.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'tspan');
      span.setAttribute('x', x);
      span.setAttribute('y', String(y + (i - (lines.length - 1) / 2) * 18));
      span.textContent = line.trim();
      return span;
    }));
  }
}
