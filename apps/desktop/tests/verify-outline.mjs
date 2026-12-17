import assert from 'node:assert/strict';

// Check every navigable label and its actual position, including the last
// partially filled group. These checks run outside the timing interval.
export async function verifyOutline(page, sections) {
  const labels = await page.locator('.app-outline-list').evaluate(async nav => {
    const result = new Map();
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    for (let group = 0; group < nav.children.length; group++) {
      nav.scrollTop = nav.children[group].offsetTop - nav.children[0].offsetTop;
      for (let i = 0; i < 30 && !nav.children[group].querySelector('button'); i++) await next();
      for (const button of nav.querySelectorAll('.app-outline-item')) {
        result.set(Number(button.dataset.index), button.textContent);
      }
    }
    nav.scrollTop = 0;
    await next();
    return [...result].sort(([a], [b]) => a - b);
  });
  assert.equal(labels.length, sections);
  labels.forEach(([index, label], i) => {
    assert.equal(index, i);
    assert.equal(label, `第 ${i + 1} 节 · 压测语料`);
  });
}
