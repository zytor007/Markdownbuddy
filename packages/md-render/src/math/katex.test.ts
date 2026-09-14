/**
 * KaTeX 适配器（`math/katex.ts`）的测试。
 *
 * ## 这里喂的是**真的 KaTeX**（0.18.7，devDependency）
 *
 * 用替身测适配器只能证明"我们照着替身写对了"。而适配器要防的恰恰是
 * **上游行为变了** —— 那类失效只有真库能发现：`throwOnError` 还会不会抛、
 * `trust: false` 还挡不挡得住 `\href`、输出里还有没有 `class="katex"`。
 * 所以正常路径、报错路径、安全选项、可访问性全部用真库跑。
 *
 * 只有**形态守卫本身会不会触发**那几条要用假 katex：真库不会突然改输出形态，
 * 那种失效必须人为造出来才能测。
 *
 * ## 期望值全部是实测的（不是查文档抄的）
 *
 * `\frac{1}{` → `ParseError`；`\notacommand{x}` → `Undefined control sequence`；
 * `\def\a{\a}\a` → `Too many expansions`；`trust: false` 时 `\href` 与 `\url`
 * 产出的 HTML 里**一个 `href=` 都没有**（但 URL 的**文本**还在）；显示模式比
 * 行内多一层 `katex-display`。上面每一条都是探针跑出来的，不是推的。
 *
 * ## 有一条是**反向断言**
 *
 * "`trust: false` 不产出 `href`"单独看是可以通过假绿的 —— 只要 KaTeX 从此
 * 不渲染任何链接，它也会绿。所以紧跟着有一条"把 `trust` 打开就能看到 `href`"，
 * 用来证明前一条真的测到了东西（`test-mutation-verify` 技能里那条
 * "断言要能区分'对'与'看起来对'"）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import katex from 'katex';

import {
  createKatexRenderer,
  KATEX_OPTIONS,
  KATEX_OUTPUT_MARKER,
  KATEX_RENDERER_NAME,
  type KatexLike,
} from './katex.ts';
import { createMathRegistry, type MathRenderer } from './tex.ts';

// ---------------------------------------------------------------------------
// 选项是决策，不是抄来的默认值
// ---------------------------------------------------------------------------

test('KATEX_OPTIONS 的四个值逐条都是决策 —— 改任何一个都必须先改这条断言', () => {
  assert.equal(
    KATEX_OPTIONS.throwOnError,
    true,
    'throwOnError: false 会让 KaTeX 把源码染色输出，我们就再也分不清"渲染成功"和"渲染失败"了',
  );
  assert.equal(KATEX_OPTIONS.strict, false, "strict: 'warn'（默认值）会往控制台刷噪声");
  assert.equal(
    KATEX_OPTIONS.trust,
    false,
    'trust: true 会让 \\href{javascript:…} 真的产出可点的 href',
  );
  assert.equal(
    KATEX_OPTIONS.output,
    'htmlAndMathml',
    'output 决定屏幕阅读器能不能读公式 —— 是个决策，不该是"碰巧没改"',
  );
});

test('不显式钉 maxExpand / maxSize：安全默认值跟着上游走，比冻结在某个数字上更安全', () => {
  assert.equal('maxExpand' in KATEX_OPTIONS, false, '我们不该覆盖上游的宏展开上限');
  assert.equal('maxSize' in KATEX_OPTIONS, false);
});

test('适配器只往 KaTeX 的选项里加 displayMode，不夹带别的', () => {
  const seen: Array<{ tex: string; options: unknown }> = [];
  const fake: KatexLike = {
    renderToString: (tex: string, options?: unknown) => {
      seen.push({ tex, options });
      return '<span class="katex">fake</span>';
    },
  };

  createKatexRenderer(fake)({ source: 'x + y', displayMode: true });

  assert.equal(seen.length, 1, '一次渲染只该调一次 KaTeX');
  assert.equal(seen[0]?.tex, 'x + y', '源码必须原样传给 KaTeX（不含定界符、不做转义）');
  // deepEqual 会抓到"多传了一项" —— 比逐项比 toString 强
  assert.deepEqual(seen[0]?.options, { ...KATEX_OPTIONS, displayMode: true });
});

// ---------------------------------------------------------------------------
// 真 KaTeX：正常路径
// ---------------------------------------------------------------------------

test('真 KaTeX：正常公式渲染成带 katex 类名的 HTML', () => {
  const render = createKatexRenderer(katex);
  const html = render({ source: 'x^2', displayMode: false });

  assert.equal(typeof html, 'string');
  assert.ok(html.includes(KATEX_OUTPUT_MARKER), `缺形态标记 ${KATEX_OUTPUT_MARKER}`);
});

test('真 KaTeX：输出里带 MathML —— 屏幕阅读器读得到（htmlAndMathml 的意义）', () => {
  const html = createKatexRenderer(katex)({ source: 'x^2', displayMode: false });

  assert.ok(html.includes('<math'), '没有 MathML 的话屏幕阅读器读不出公式');
  assert.ok(html.includes('annotation'), 'annotation 里装的是 TeX 源码，是 MathML 那条通道的兜底');
});

test('真 KaTeX：displayMode 真的传下去了（显示模式多一层 katex-display）', () => {
  const render = createKatexRenderer(katex);

  const inline = render({ source: 'x^2', displayMode: false });
  const display = render({ source: 'x^2', displayMode: true });

  assert.equal(inline.includes('katex-display'), false);
  assert.equal(display.includes('katex-display'), true);
});

test('真 KaTeX：空 TeX 源码不抛（记录真实行为，免得有人以为空串会走降级）', () => {
  // ⚠️ 语法层保证「行内 `$…$`」与「块级 `$$…$$`」不会给出空源码
  // （`$$$$` 直接不认）。但 ```` ```math ```` 围栏的空内容会走到这里 ——
  // 那时 KaTeX 正常产出一个空公式，**不是**失败。
  const html = createKatexRenderer(katex)({ source: '', displayMode: false });
  assert.ok(html.includes(KATEX_OUTPUT_MARKER));
});

test('真 KaTeX：中文与 \\text{} 也能渲染（用户文档里不稀奇）', () => {
  const html = createKatexRenderer(katex)({ source: '\\text{中文}', displayMode: false });
  assert.ok(html.includes(KATEX_OUTPUT_MARKER));
});

// ---------------------------------------------------------------------------
// 失败路径：throwOnError: true 的活证明
// ---------------------------------------------------------------------------

test('真 KaTeX：语法错的公式抛 ParseError（这就是 throwOnError: true 的效果）', () => {
  const render = createKatexRenderer(katex);

  assert.throws(
    () => render({ source: '\\frac{1}{', displayMode: false }),
    /KaTeX parse error/,
    '未闭合的花括号没让 KaTeX 抛错 —— throwOnError 许是被关了',
  );

  assert.throws(
    () => render({ source: '\\notacommand{x}', displayMode: false }),
    /Undefined control sequence/,
  );
});

test('真 KaTeX：宏炸弹被上游默认值挡住 —— 我们不覆盖它，但要知道它确实在起作用', () => {
  const render = createKatexRenderer(katex);

  assert.throws(
    () => render({ source: '\\def\\a{\\a}\\a', displayMode: false }),
    /Too many expansions/,
    '无限展开没被挡住 —— maxExpand 那层保护被谁关掉了',
  );
});

// ---------------------------------------------------------------------------
// 安全：trust 必须保持 false
// ---------------------------------------------------------------------------

test('trust: false 挡住可点链接 —— \\href 与 \\url 的 HTML 里一个 href= 都没有', () => {
  const render = createKatexRenderer(katex);

  const href = render({ source: '\\href{javascript:alert(1)}{x}', displayMode: false });
  assert.equal(href.includes('href='), false, '\\href 产出了 href —— trust 被打开了（用户的 .md 可能来自任何地方）');

  const url = render({ source: '\\url{https://example.com}', displayMode: false });
  assert.equal(url.includes('href='), false, '\\url 产出了 href —— trust 被打开了');
  // 链接不可点，但**文本还在**：信息不该因为安全设置而消失
  assert.ok(url.includes('https://example.com'), 'URL 的可见文本被一起吞了，那是另一个 bug');
});

test('反向断言：把 trust 打开就能看到 href —— 证明上一条真的在测东西', () => {
  // ⚠️ 少了这一条，上一条在"KaTeX 从此不渲染任何链接"时也会绿（假绿）。
  const withTrust = katex.renderToString('\\href{javascript:alert(1)}{x}', {
    ...KATEX_OPTIONS,
    trust: true,
    displayMode: false,
  });

  assert.ok(withTrust.includes('href='), 'trust: true 也没有 href —— 那上一条测不出任何东西');
});

// ---------------------------------------------------------------------------
// 形态守卫与构造校验（这里必须用假 katex）
// ---------------------------------------------------------------------------

test('形态守卫：输出里没有 class="katex" 就抛错（库换输出版式时当场失败）', () => {
  const noMarker: KatexLike = { renderToString: () => '<div class="math">x</div>' };
  assert.throws(
    () => createKatexRenderer(noMarker)({ source: 'x', displayMode: false }),
    /class="katex"/,
    '没有形态守卫的话，症状是"公式显示得很难看但没人报错"',
  );

  const blank: KatexLike = { renderToString: () => '' };
  assert.throws(() => createKatexRenderer(blank)({ source: 'x', displayMode: false }));

  const notString: KatexLike = { renderToString: () => 42 as unknown as string };
  assert.throws(() => createKatexRenderer(notString)({ source: 'x', displayMode: false }));
});

test('形态守卫抛的是普通 Error，消息里带标记名 —— 便于在 failures 里一眼认出是库变了', () => {
  const noMarker: KatexLike = { renderToString: () => '<div>x</div>' };

  assert.throws(
    () => createKatexRenderer(noMarker)({ source: 'x', displayMode: false }),
    (error: unknown) => error instanceof Error && error.message.includes(KATEX_OUTPUT_MARKER),
  );
});

test('传入的不是 KaTeX（或拿到模块命名空间而不是默认导出）→ 构造时当场 TypeError', () => {
  assert.throws(() => createKatexRenderer({} as unknown as KatexLike), TypeError);
  assert.throws(() => createKatexRenderer(null as unknown as KatexLike), TypeError);
  assert.throws(() => createKatexRenderer({ renderToString: 'nope' } as unknown as KatexLike), TypeError);

  // ⚠️ `import * as katex from 'katex'` 拿到的是命名空间对象，上面**没有**
  // renderToString。这条把"用错了导入形态"变成一句能看懂的报错，
  // 而不是每个公式渲染时都炸一次。
  assert.throws(
    () => createKatexRenderer({ default: katex } as unknown as KatexLike),
    /renderToString/,
  );
});

// ---------------------------------------------------------------------------
// 接进注册表：端到端
// ---------------------------------------------------------------------------

test('接进注册表：成功的公式 renderer === "katex"，failures 为空', () => {
  const registry = createMathRegistry([[KATEX_RENDERER_NAME, createKatexRenderer(katex)]]);

  const result = registry.render('x^2');

  assert.equal(result.renderer, KATEX_RENDERER_NAME);
  assert.equal(result.degraded, false);
  assert.deepEqual(result.failures, []);
  assert.ok(result.html?.includes(KATEX_OUTPUT_MARKER));
});

test('只有 KaTeX 时，坏公式降级成"显示源码"而不是空白（§3 T4 的验收原话）', () => {
  const registry = createMathRegistry([[KATEX_RENDERER_NAME, createKatexRenderer(katex)]]);

  const result = registry.render('\\frac{1}{');

  assert.equal(result.html, null);
  assert.equal(result.degraded, true);
  assert.equal(result.source, '\\frac{1}{', '界面拿它当兜底文本');
  assert.match(result.failures[0]?.reason ?? '', /KaTeX parse error/);
});

test('降级链真的会长出第二个渲染器：坏公式时链条降到"只画源码"的那一个', () => {
  // ⚠️ 这条给"KaTeX 默认 + 失败自动降级 MathJax"这个产品决策留下了活证据：
  // 机制已经在了，P2 接 MathJax 只是再 register 一次，不用改架构。
  const sourceOnly: MathRenderer = (request) => `<code>${request.source}</code>`;
  const registry = createMathRegistry([
    [KATEX_RENDERER_NAME, createKatexRenderer(katex)],
    ['source-only', sourceOnly],
  ]);

  const good = registry.render('x^2');
  assert.equal(good.renderer, KATEX_RENDERER_NAME);
  assert.deepEqual(good.failures, [], '好公式不该惊动第二个渲染器');

  const bad = registry.render('\\frac{1}{');
  assert.equal(bad.renderer, 'source-only');
  assert.equal(bad.html, '<code>\\frac{1}{</code>');
  assert.equal(
    bad.degraded,
    false,
    '降到链上第二个渲染器后**不算** degraded —— 有东西画出来了，只是它不是 KaTeX 画的',
  );
  assert.equal(bad.source, '\\frac{1}{');
  assert.equal(bad.failures.length, 1);
  assert.equal(bad.failures[0]?.renderer, KATEX_RENDERER_NAME);
  assert.match(bad.failures[0]?.reason ?? '', /KaTeX parse error/);
});
