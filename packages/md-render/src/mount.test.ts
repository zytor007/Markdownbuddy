/**
 * `mount.ts` 的契约测试 —— 渲染树落到 DOM 的那一步。
 *
 * ## 为什么要专门测这一层
 *
 * 两份 spec 语料（652 + 672）守住的是 `html.ts`：它们证明**渲染树是对的**。
 * 但用户看到的不是 HTML 字符串，是 `mount.ts` 建出来的真实 DOM 节点。
 * 这中间有一段此前没有任何断言覆盖的路：属性名写错、子节点顺序反了、
 * 文本忘了设、空元素被塞了子节点 —— `html.ts` 一条都测不出来，
 * 因为它是另一条独立的路径。
 *
 * 这个盲区的形状很具体：**1166 条规范断言全绿，而用户可能看到一片空白**。
 *
 * ## 没有 jsdom，用录制式替身（夹具在 `fake-dom.ts`）
 *
 * 替身实现的是落地层真正用到的那几个 DOM API，逐条语义与两条硬断言写在
 * [`./fake-dom.ts`] 的文件头。抽成独立模块是因为 `math/paint.test.ts` 要用同一套 ——
 * 两份替身一旦分叉，"两处验的是同一个 DOM 契约"就没人保证了。
 *
 * ## 核心那条断言
 *
 * 把替身攒出的树再喂回 `serializeHtml`，与直接用渲染树序列化的结果比 ——
 * **两条落地路径必须产出同一棵树**。因为 `html.ts` 已被 1166 条规范断言守住，
 * 这条等式成立就意味着 `mount.ts` 的正确性被**传递地**证明了，
 * 而不是靠"看起来没问题"。
 *
 * ⚠️ 这条对账只在**不注入公式渲染器**时成立：注入后行内公式会被画成 KaTeX 的
 * HTML 字符串，而替身不解析 HTML（见 `fake-dom.ts`）。替身对此**报错**而不是
 * 静默给出空子树 —— 有一条用例专门钉住这件事。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import katex from 'katex';

import { createFakeDom, fakeElement, mountAll, toRenderTree } from './fake-dom.ts';
import { serializeHtml } from './html.ts';
import { createNode, renderInto } from './mount.ts';
import { createKatexRenderer, KATEX_RENDERER_NAME } from './math/katex.ts';
import { createMathRegistry, type MathRegistry } from './math/tex.ts';
import { type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 真 KaTeX 的注册表 —— 行内公式的用例要的是"真的画出来了"，不是"调了渲染器"。 */
function realMath(): MathRegistry {
  return createMathRegistry([[KATEX_RENDERER_NAME, createKatexRenderer(katex)]]);
}

/**
 * 取第 0 块的第 `index` 个子元素，并断言它确实是那个公式节点。
 *
 * 前置断言不是啰嗦：样例文档的结构一旦变了（比如 `$x^2$` 不再被认成公式），
 * 后面所有断言都会在 `undefined` 上空转，而"空转绿"比"红"难发现得多。
 */
function nthChild(nodes: readonly RenderNode[], index: number): RenderNode {
  const parent = nodes[0];
  assert.equal(parent?.kind, 'element', '样例文档的第 0 块应当是元素');
  if (parent?.kind !== 'element') {
    throw new Error('不可达');
  }
  const child = parent.children[index];
  assert.equal(child?.kind, 'element', `第 0 块的第 ${index} 个子节点应当是元素`);
  if (child?.kind !== 'element') {
    throw new Error('不可达');
  }
  return child;
}

// ---------------------------------------------------------------------------
// 语料
// ---------------------------------------------------------------------------

interface SpecExample {
  readonly example: number;
  readonly markdown: string;
}

const corpora = [
  { label: 'CommonMark 0.31.2', file: '../spec/commonmark-0.31.2.json' },
  { label: 'GFM 0.29', file: '../spec/gfm-0.29.json' },
] as const;

const loaded = corpora.map((corpus) => ({
  label: corpus.label,
  examples: JSON.parse(
    readFileSync(fileURLToPath(new URL(corpus.file, import.meta.url)), 'utf8'),
  ) as readonly SpecExample[],
}));

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

test('两条落地路径产出同一棵树：整份语料逐条走 mount.ts 对账 html.ts', () => {
  const failures: string[] = [];
  let checked = 0;

  for (const { label, examples } of loaded) {
    for (const example of examples) {
      const { nodes } = renderDocument(example.markdown, {});
      const fake = createFakeDom();

      // 走真实路径：渲染树 → 替身 DOM → 读回渲染树。
      const mounted = toRenderTree(mountAll(nodes, fake.document));

      const viaDom = serializeHtml(mounted);
      const direct = serializeHtml(nodes);

      if (viaDom !== direct) {
        failures.push(
          `${label} #${example.example}\n` +
            `  markdown ${JSON.stringify(example.markdown)}\n` +
            `  走 DOM   ${JSON.stringify(viaDom)}\n` +
            `  直接     ${JSON.stringify(direct)}`,
        );
      }
      checked += 1;
    }
  }

  // 一次报全部失败：这类偏差通常是同一个原因在几十条上重复，
  // "差多少条、集中在哪"比"第一条是什么"有用。
  assert.deepEqual(failures.slice(0, 5), [], `有 ${failures.length} 条走 DOM 与直接序列化不一致`);
  assert.equal(failures.length, 0);

  console.log(`mount.ts：${checked} 条语料走 DOM 后与 html.ts 逐字节一致`);
});

test('文本不做实体转义 —— "没有转义层"这句话的可执行形式', () => {
  // 结构化建节点时转义层根本不存在。这是 M0 的一个卖点，写成断言比写在注释里强。
  const fake = createFakeDom();
  const htmlSpecial = '<b> & "引号" > \'单引号\'';

  const mounted = createNode({ kind: 'text', text: htmlSpecial }, fake.document) as unknown as {
    kind: string;
    text: string;
  };
  assert.equal(mounted.kind, 'text');
  assert.equal(mounted.text, htmlSpecial, '进 DOM 的文本必须是原文，一个实体都不该多');

  // 同一条内容走 `html.ts` 时**应当**转义 —— 那是字符串路径的职责，
  // 两条路径的差别正是"要不要转义"。
  const { nodes } = renderDocument('段落里有 <b> 和 & 和 "引号"。\n', {});
  const viaDom = toRenderTree(mountAll(nodes, fake.document));
  assert.match(serializeHtml(viaDom), /&lt;b&gt;/);

  const walkText = (list: readonly RenderNode[]): string =>
    list.map((n) => (n.kind === 'text' ? n.text : walkText(n.children))).join('');
  assert.match(
    walkText(viaDom),
    /<b> 和 & 和 "引号"。/,
    'DOM 路径上拿到的应当是未经转义的原文',
  );
});

test('renderInto 只碰容器一次：走 DocumentFragment，不是逐个 append', () => {
  // 这条把 `mount.ts` 里那句性能说明变成了可执行断言。
  // 逐个 append 会让浏览器反复重排，块一多就是肉眼可见的卡顿（§6.3）。
  const fake = createFakeDom();
  const container = fakeElement(fake, 'main');

  const { nodes } = renderDocument(
    Array.from({ length: 50 }, (_, i) => `## 第 ${i} 节\n\n正文段落 ${i}。\n`).join('\n'),
    {},
  );

  assert.ok(nodes.length > 50, '样例文档应当有几十个块，否则这条断言没有说服力');

  renderInto(container as unknown as Element, nodes, fake.document);

  assert.equal(
    fake.log.filter((line) => line === 'replaceChildren → <main>').length,
    1,
    '容器应当被 replaceChildren 恰好碰一次',
  );
  assert.deepEqual(
    fake.log.filter((line) => line === 'append → <main>'),
    [],
    '容器上不该有任何逐个 append —— 那会带来 N 次重排',
  );
  assert.equal(
    fake.log.filter((line) => line === 'createDocumentFragment').length,
    1,
    '应当恰好建一个碎片',
  );

  // 一次插入就装完了全部顶层块。
  const [replaceLine] = fake.log.filter((line) => line.startsWith('replaceChildren'));
  assert.match(replaceLine ?? '', /^replaceChildren → <main>$/);
  assert.equal(container.children.length, nodes.length);
});

test('renderInto 是替换不是追加：二次调用不留上一次的内容', () => {
  const fake = createFakeDom();
  const container = fakeElement(fake, 'main');

  renderInto(container as unknown as Element, renderDocument('# 一\n', {}).nodes, fake.document);
  const afterFirst = container.children.length;

  renderInto(container as unknown as Element, renderDocument('# 二\n', {}).nodes, fake.document);

  assert.equal(afterFirst, 1);
  assert.equal(container.children.length, 1);
  assert.match(serializeHtml(toRenderTree(container.children)), /二/);
  assert.doesNotMatch(serializeHtml(toRenderTree(container.children)), /一/);
});

test('属性值一律是字符串（有序列表的 start 是数字，最容易被漏掉）', () => {
  // `render.ts` 的 `attr()` 里那段强制转换，正是在这里被验证。
  // 替身的 setAttribute 见到非字符串会直接抛 —— 所以上面整份语料的遍历
  // 本身就是这条断言的覆盖面，这里只挑最典型的那个确认一遍。
  const fake = createFakeDom();
  const { nodes } = renderDocument('3. 三\n4. 四\n', {});
  const mounted = toRenderTree(mountAll(nodes, fake.document));

  const list = mounted[0];
  assert.equal(list?.kind === 'element' ? list.tag : '', 'ol');
  assert.equal(list?.kind === 'element' ? list.attrs.start : undefined, '3');
  assert.equal(
    typeof (list?.kind === 'element' ? list.attrs.start : undefined),
    'string',
    'start 必须是字符串，否则 setAttribute 会把它按 DOM 规则隐式转换',
  );
});

test('空元素不塞子节点', () => {
  const fake = createFakeDom();
  // 分割线 + 图片 + 硬换行，把三个空元素都招出来。
  const { nodes } = renderDocument('段落\n\n---\n\n![图](/a.png)\n\n行尾两空格  \n下一行\n', {});
  const mounted = toRenderTree(mountAll(nodes, fake.document));

  const find = (list: readonly RenderNode[], tag: string): RenderNode | undefined => {
    for (const node of list) {
      if (node.kind !== 'element') continue;
      if (node.tag === tag) return node;
      const hit = find(node.children, tag);
      if (hit) return hit;
    }
    return undefined;
  };

  for (const tag of ['hr', 'img', 'br']) {
    const node = find(mounted, tag);
    assert.equal(node?.kind, 'element', `样例文档里应当有 <${tag}>，否则这条断言是空转的`);
    if (node?.kind === 'element') {
      assert.deepEqual(node.children, [], `<${tag}> 应当没有子节点`);
    }
  }
});

// ---------------------------------------------------------------------------
// 行内公式：同步渲染（`MountOptions.math`）
// ---------------------------------------------------------------------------

test('行内公式在建树时同步渲染 —— 注入渲染器后 span 里是 KaTeX 的产物', () => {
  const fake = createFakeDom();
  const { nodes } = renderDocument('当 $x^2$ 时。\n', {});

  // 前置自检：`$x^2$` 真的被认成了行内公式，否则下面每一条都在空转。
  const before = nthChild(nodes, 1);
  assert.equal(before.kind === 'element' ? before.attrs['data-math'] : undefined, 'inline');

  const mounted = mountAll(nodes, fake.document, { math: realMath() });
  const span = mounted[0];
  assert.equal(span?.kind === 'element' ? span.tag : '', 'p');
  if (span?.kind !== 'element') {
    throw new Error('不可达');
  }

  const formula = span.children[1];
  assert.equal(formula?.kind, 'element', '段落里第 2 个子节点应当是公式 span');
  if (formula?.kind !== 'element') {
    throw new Error('不可达');
  }

  assert.equal(formula.tag, 'span', '行内公式应当是 <span>，不能是 <div>（那是块级）');
  assert.equal(
    formula.attrs['data-math-state'],
    'rendered',
    '画完之后必须留下状态属性 —— 界面据此判断要不要加"未能渲染"的样式',
  );
  assert.match(
    formula.innerHTML ?? '',
    /class="katex"/,
    'span 的内容应当被换成 KaTeX 的真实产物',
  );
  assert.deepEqual(
    formula.children,
    [],
    'innerHTML 会替换全部子节点 —— 兜底的 `x^2` 文本不该还挂在上面',
  );

  // 兜底文本**从未被建出来**（不是"建了又删"）。这条证明的是"提前 return"，
  // 而不是"先挂再覆盖" —— 后者会白白造一个文本节点，M2 上一乘块数就是浪费。
  assert.deepEqual(
    fake.log.filter((line) => line === 'createTextNode "x^2"'),
    [],
    '兜底源码文本不该被建出来再丢掉',
  );
});

test('不注入渲染器时行内公式原样保留源码 —— "没接链路"与"渲染失败"是两种状态', () => {
  const fake = createFakeDom();
  const { nodes } = renderDocument('当 $x^2$ 时。\n', {});

  const mounted = mountAll(nodes, fake.document);
  const span = mounted[0];
  if (span?.kind !== 'element') {
    throw new Error('不可达');
  }

  const formula = span.children[1];
  assert.equal(formula?.kind, 'element');
  if (formula?.kind !== 'element') {
    throw new Error('不可达');
  }

  assert.equal(
    formula.attrs['data-math-state'],
    undefined,
    '没注入渲染器时**不该**有状态属性 —— 那否则等于把"链路没接"谎报成"渲染过了"',
  );
  assert.deepEqual(
    toRenderTree(formula.children),
    [{ kind: 'text', text: 'x^2' }],
    '兜底文本必须原样留着，用户至少能看到自己写的是什么',
  );
});

test('块级公式不在这里渲染 —— 它属于 isHeavy 的延迟挂载路径', () => {
  // 这条是"行内同步 / 块级延迟"那处分流的**反向断言**。
  // 没有它的话，`createNode` 里那个 `isInlineMath` 条件被删掉也照样全绿 ——
  // 而删掉之后块级公式会被画**两次**（建树一次 + registry.mount 一次）。
  const fake = createFakeDom();
  const { nodes } = renderDocument('$$\nx^2 + y^2\n$$\n', {});

  const before = nodes[0];
  assert.equal(
    before?.kind === 'element' ? before.attrs['data-block'] : undefined,
    'math',
    '前置自检：样例应当产出一个公式块',
  );

  const mounted = mountAll(nodes, fake.document, { math: realMath() });
  const block = mounted[0];
  if (block?.kind !== 'element') {
    throw new Error('不可达');
  }

  assert.equal(
    block.attrs['data-math-state'],
    undefined,
    '块级公式的挂载由 registry.mount() 负责，建树时不该画',
  );
  assert.deepEqual(
    toRenderTree(block.children),
    [{ kind: 'text', text: 'x^2 + y^2' }],
    '块级公式的兜底源码文本必须还在（延迟挂载之前，用户看到的是它）',
  );
  assert.equal(block.innerHTML, null, '建树路径不该碰 innerHTML');
});

test('对账路径上注入渲染器会当场报错，而不是静默给出空子树', () => {
  // 替身不解析 HTML，所以设过 innerHTML 的元素没法参与"两条落地路径一致"的对账。
  // 这条钉住"报错"这个选择：静默传下去的话，对账会拿一棵空子树去比，
  // 结论会是"一致" —— 一个彻头彻尾的假绿。
  const { nodes } = renderDocument('当 $x^2$ 时。\n', {});
  const fake = createFakeDom();

  assert.throws(
    () => toRenderTree(mountAll(nodes, fake.document, { math: realMath() })),
    /innerHTML/,
    '设过 innerHTML 的替身节点进了对账路径必须报错',
  );
});

test('renderInto 把渲染器透传给每个块 —— 忘了透传，块内侧的公式就全不渲染', () => {
  // `renderInto` 是应用层真正的入口（建整篇文档）。它的第四个参数不往下传的话，
  // 单看 `createNode` 那一层什么都对，而整篇文档一个公式都没画。
  const fake = createFakeDom();
  const container = fakeElement(fake, 'main');
  const { nodes } = renderDocument('当 $x^2$ 时。\n', {});

  renderInto(container as unknown as Element, nodes, fake.document, { math: realMath() });

  const para = container.children[0];
  assert.equal(para?.kind === 'element' ? para.tag : '', 'p', '前置自检：根下应当是个段落');
  if (para?.kind !== 'element') {
    throw new Error('不可达');
  }
  const formula = para.children[1];
  assert.equal(formula?.kind === 'element' ? formula.attrs['data-math'] : undefined, 'inline');
  assert.equal(
    formula?.kind === 'element' ? formula.attrs['data-math-state'] : undefined,
    'rendered',
    'renderInto 必须把 options 透传下去',
  );
});
