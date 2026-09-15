/**
 * `math/paint.ts` 的测试 —— 公式从"一段 HTML 字符串"变成"元素里的内容"这一步。
 *
 * ## 为什么这一层需要自己的测试
 *
 * `tex.test.ts` 守住的是"渲染器链选谁、失败怎么降级"，`katex.test.ts` 守住的是
 * "KaTeX 被喂了哪些选项"。但**用户看到的那一块**取决于这个文件：
 * 状态属性打对没有、成功时是替换还是叠加、**失败时有没有把上一次的产物清掉**。
 *
 * 最后一条尤其值得单独测：它是"看不到的失效"—— `update()` 时新公式渲染失败，
 * 若降级分支只留下旧产物，屏幕上就是一个**内容错误却毫无失败迹象**的公式。
 *
 * ## 用真 KaTeX，替身只负责 DOM
 *
 * 渲染器侧用真库（理由同 `katex.test.ts`：要防的是上游行为变了），
 * DOM 侧用 `fake-dom.ts` 的替身。两边都是"真的"，只有"浏览器怎么解析 HTML"
 * 那一段是替身不模拟的（见 `fake-dom.ts` 文件头）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import katex from 'katex';

import { createFakeDom, fakeElement, toRenderTree, type FakeDom, type FakeElement } from '../fake-dom.ts';
import { element, text } from '../node.ts';
import { createKatexRenderer, KATEX_RENDERER_NAME } from './katex.ts';
import {
  isInlineMath,
  MATH_STATE_ATTR,
  MATH_STATE_DEGRADED,
  MATH_STATE_RENDERED,
  paintMath,
} from './paint.ts';
import { mathElement } from './syntax.ts';
import { createMathRegistry, type MathRegistry } from './tex.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 一个只会抛错的渲染器 —— 用来在**不依赖 KaTeX 报错行为**的前提下造出降级。 */
const alwaysThrows = (request: { readonly source: string }): string => {
  throw new Error(`不支持的宏包：${request.source}`);
};

function kaTeX(): MathRegistry {
  return createMathRegistry([[KATEX_RENDERER_NAME, createKatexRenderer(katex)]]);
}

function mustElement(fake: FakeDom, tag: string): FakeElement {
  return fakeElement(fake, tag);
}

// ---------------------------------------------------------------------------
// 状态属性是跨模块契约
// ---------------------------------------------------------------------------

test('状态属性的名字与取值是跨模块契约 —— 改它等于让前端的 CSS 静默失效', () => {
  // 前端的"未能渲染的公式"样式会选 `[data-math-state="degraded"]`。
  // 这几个字符串没有任何类型系统在守，只有这条断言。
  assert.equal(MATH_STATE_ATTR, 'data-math-state');
  assert.equal(MATH_STATE_RENDERED, 'rendered');
  assert.equal(MATH_STATE_DEGRADED, 'degraded');
  assert.notEqual(MATH_STATE_RENDERED, MATH_STATE_DEGRADED);
});

// ---------------------------------------------------------------------------
// 行内 / 块级的分流判据
// ---------------------------------------------------------------------------

test('isInlineMath：行内为真、显示模式与普通节点为假', () => {
  assert.equal(isInlineMath(mathElement('x^2', false)), true);
  assert.equal(isInlineMath(mathElement('x^2', true)), false);
  assert.equal(isInlineMath(element('p', {}, [text('普通段落')])), false);
  assert.equal(isInlineMath({ kind: 'text', text: '$x$' }), false);
});

// ---------------------------------------------------------------------------
// 不是公式：一个字节都不动
// ---------------------------------------------------------------------------

test('非公式节点返回 null 且不碰元素 —— 判据不在我这儿就不该动手', () => {
  const fake = createFakeDom();
  const el = mustElement(fake, 'p');

  const result = paintMath(
    el as unknown as Element,
    element('p', { class: 'x' }, [text('正文')]),
    kaTeX(),
  );

  assert.equal(result, null);
  assert.deepEqual(fake.log, [], '不是公式时不该产生任何 DOM 调用');
  assert.equal(el.innerHTML, null);
  assert.equal(el.textContent, null);
  assert.deepEqual(el.attrs, {});
});

test('只有 data-math 而读不出源码时也返回 null（形态属性单独出现不算公式）', () => {
  // `readMath` 要求 `data-math` 是 inline / display 之一；这里给的是别的东西。
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');

  const result = paintMath(
    el as unknown as Element,
    element('span', { 'data-math': 'display-ish' }, [text('x')]),
    kaTeX(),
  );

  assert.equal(result, null, 'data-math 的取值只有 inline / display 两个口径');
  assert.deepEqual(fake.log, []);
});

// ---------------------------------------------------------------------------
// 渲染成功
// ---------------------------------------------------------------------------

test('行内公式渲染成功：子节点被替换成 KaTeX 产物，状态是 rendered', () => {
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');
  const node = mathElement('x^2', false);

  // `data-latex` / `data-math` 是**建树**时设上去的（`mount.ts` 按渲染树的属性逐条
  // `setAttribute`），不是 paint 的职责。这里手工设一份，验的是 paintMath **不碰它们** ——
  // 增量更新（`update()`）就是靠 `data-latex` 重读源码的，丢了就再也补不回来。
  el.setAttribute('data-latex', 'x^2');
  el.setAttribute('data-math', 'inline');

  const result = paintMath(el as unknown as Element, node, kaTeX());

  assert.equal(result?.renderer, KATEX_RENDERER_NAME);
  assert.equal(result?.degraded, false);
  assert.equal(result?.html, el.innerHTML, '返回的 html 就是写进去的那一份（同一个值，不是两次渲染）');

  assert.match(el.innerHTML ?? '', /class="katex"/);
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);
  assert.deepEqual(
    el.children,
    [],
    'innerHTML 会替换全部子节点；兜底的 `x^2` 文本不该还挂在下面',
  );
  assert.equal(el.textContent, null, '成功路径不该走 textContent');

  assert.equal(el.attrs['data-latex'], 'x^2', 'paintMath 不该动源码属性');
  assert.equal(el.attrs['data-math'], 'inline');
});

test('显示模式：从节点读出来，而不是从别处猜 —— 产物比行内多一层 katex-display', () => {
  const fake = createFakeDom();
  const inlineEl = mustElement(fake, 'span');
  const displayEl = mustElement(fake, 'div');

  paintMath(inlineEl as unknown as Element, mathElement('x^2', false), kaTeX());
  paintMath(displayEl as unknown as Element, mathElement('x^2', true), kaTeX());

  assert.doesNotMatch(inlineEl.innerHTML ?? '', /katex-display/);
  assert.match(
    displayEl.innerHTML ?? '',
    /katex-display/,
    '显示模式与行内模式的差别必须真的传到了渲染器（实测：显示模式多一层 katex-display）',
  );
});

test('源码优先取属性；属性缺了才回退可见文本', () => {
  // `readMath` 的既定口径。这里验的是它**接到了渲染器上**：
  // 拿到的 source 决定渲染结果，所以用"缺属性"的节点造一次。
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');

  const result = paintMath(
    el as unknown as Element,
    element('span', { 'data-math': 'inline' }, [text('a+b')]),
    kaTeX(),
  );

  assert.equal(result?.source, 'a+b', '没有 data-latex 时应当回退到可见文本');
  assert.match(el.innerHTML ?? '', /class="katex"/);
});

// ---------------------------------------------------------------------------
// 降级
// ---------------------------------------------------------------------------

test('整条链失败：内容换成**源码**，状态是 degraded，且元素仍能参与渲染树对账', () => {
  const fake = createFakeDom();
  const el = mustElement(fake, 'div');
  const node = mathElement('\\notacommand{x}', true);

  const result = paintMath(el as unknown as Element, node, createMathRegistry());

  assert.equal(result?.degraded, true);
  assert.equal(result?.html, null);
  assert.equal(result?.renderer, null);
  assert.equal(
    result?.failures.length,
    0,
    '一个渲染器都没注册时 failures 是空的 —— 那不是"失败"，是"链路还没接"',
  );

  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_DEGRADED);
  assert.equal(
    el.textContent,
    '\\notacommand{x}',
    '界面底线上显示的是**源码**（§3 T4 的验收原话：降级为可读源码而不是空白）',
  );
  assert.deepEqual(
    // 走 `toRenderTree` 而不是直接比 `el.children`：替身节点身上还有 `parentNode`
    // / `listeners` 这些**替身自己的**字段，直接比会把断言绑在替身的形状上 ——
    // 今后往替身里加一个字段就会让一批断言变红，而那些断言与"内容对不对"无关。
    toRenderTree(el.children),
    [{ kind: 'text', text: '\\notacommand{x}' }],
    '降级后的子树形状与渲染树里的兜底文本一致 —— 对账路径因此仍然成立',
  );
  assert.equal(el.innerHTML, null, '降级不该走 HTML 注入那条路');
});

test('渲染器抛错被接住：paintMath 不抛，元素照样拿到降级结果', () => {
  // 「一个公式的宏包不支持，不该让整篇文档白屏」—— 这条承诺的落点是这里。
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');

  const result = paintMath(
    el as unknown as Element,
    mathElement('\\weird', false),
    createMathRegistry([['boom', alwaysThrows]]),
  );

  assert.equal(result?.degraded, true);
  assert.equal(result?.failures.length, 1);
  assert.match(result?.failures[0]?.reason ?? '', /renderer-threw: 不支持的宏包/);
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_DEGRADED);
});

test('链上第一个失败、第二个成功 → 状态仍是 rendered（降级是"全链失败"）', () => {
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');

  const math = createMathRegistry([
    ['boom', alwaysThrows],
    [KATEX_RENDERER_NAME, createKatexRenderer(katex)],
  ]);
  const result = paintMath(el as unknown as Element, mathElement('x^2', false), math);

  assert.equal(result?.renderer, KATEX_RENDERER_NAME, '谁渲染的要说清楚');
  assert.equal(result?.degraded, false);
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);
  assert.match(el.innerHTML ?? '', /class="katex"/);
});

test('降级会**覆盖**上一次的成功产物 —— 否则 update() 时用户看到的是旧公式', () => {
  // 这是这个文件里最要紧的一条。形状："先成功、再失败"，而且第二次的源码
  // 和第一次不同（否则旧产物恰好等于新产物，缺陷被巧合掩盖）。
  const fake = createFakeDom();
  const el = mustElement(fake, 'span');

  const first = paintMath(el as unknown as Element, mathElement('x^2', false), kaTeX());
  assert.equal(first?.degraded, false);
  assert.equal(el.attrs[MATH_STATE_ATTR], MATH_STATE_RENDERED);
  assert.match(el.innerHTML ?? '', /class="katex"/);

  const second = paintMath(
    el as unknown as Element,
    mathElement('\\broken{y}', false),
    createMathRegistry([['boom', alwaysThrows]]),
  );

  assert.equal(second?.degraded, true);

  // 反向断言的两半：状态属性必须**变**，内容必须**换**。
  assert.equal(
    el.attrs[MATH_STATE_ATTR],
    MATH_STATE_DEGRADED,
    '状态属性没跟着变的话，界面会一直显示"渲染成功"的样式',
  );
  assert.deepEqual(
    toRenderTree(el.children),
    [{ kind: 'text', text: '\\broken{y}' }],
    '元素内容必须换成新源码 —— 留着上一次的 KaTeX 产物就是"显示着错误内容却不报错"',
  );
});
