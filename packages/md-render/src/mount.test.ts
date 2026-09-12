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
 * ## 没有 jsdom，用一个"录制式替身"
 *
 * `mount.ts` 一共只用 6 个 DOM API：`createElement` / `createTextNode` /
 * `setAttribute` / `append` / `createDocumentFragment` / `replaceChildren`。
 * 替身把这 6 个实现成"记录调用 + 攒出一棵结构相同的树"，于是不需要浏览器、
 * 不需要 jsdom，也不用往依赖里加任何东西。
 *
 * 替身不是 mock：它是一个最小的 `Document` 实现，`mount.ts` 一行都不用改，
 * 也拿不到"这是测试"的信号。**它验证的是"我们调了哪些 API、参数是什么、
 * 什么顺序"**；不验证"浏览器的 `append` 语义确实是那个语义" —— 那是 DOM
 * 规范保证的，不属于我们该测的东西。
 *
 * 替身自带的两个硬断言（不是记录，是直接抛）：
 *
 * * `setAttribute` 的值必须是 `string`。`render.ts` 的 `attr()` 刻意做了
 *   强制转换（markdown-it 会给有序列表塞数字型的 `start`），这里让它在
 *   **整份语料**上被验证，而不是只测一个样例。
 * * `DocumentFragment` 必须被展开。它要是漏进了树里，浏览器不会渲染它的内容。
 *
 * ## 核心那条断言
 *
 * 把替身攒出的树再喂回 `serializeHtml`，与直接用渲染树序列化的结果比 ——
 * **两条落地路径必须产出同一棵树**。因为 `html.ts` 已被 1166 条规范断言守住，
 * 这条等式成立就意味着 `mount.ts` 的正确性被**传递地**证明了，
 * 而不是靠"看起来没问题"。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { serializeHtml } from './html.ts';
import { createNode, renderInto } from './mount.ts';
import { type RenderNode } from './node.ts';
import { renderDocument } from './render.ts';

// ---------------------------------------------------------------------------
// 录制式 DOM 替身
// ---------------------------------------------------------------------------

interface FakeText {
  readonly kind: 'text';
  readonly text: string;
}

interface FakeFragment {
  readonly kind: 'fragment';
  readonly children: FakeNode[];
  append(...nodes: FakeNode[]): void;
}

interface FakeElement {
  readonly kind: 'element';
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: FakeNode[];
  setAttribute(name: string, value: string): void;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
}

type FakeNode = FakeFragment | FakeElement | FakeText;

/** 一次替身 DOM 会话：掏出一个 `Document` 替身和一份调用日志。 */
interface FakeDom {
  readonly document: Document;
  readonly log: string[];
}

function createFakeDom(): FakeDom {
  const log: string[] = [];

  /** `append` / `replaceChildren` 的共有语义：碎片要被展开，不能整体塞进去。 */
  const expand = (target: FakeNode[], nodes: readonly FakeNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'fragment') {
        target.push(...node.children);
      } else {
        target.push(node);
      }
    }
  };

  const makeElement = (tag: string): FakeElement => {
    const attrs: Record<string, string> = {};
    const children: FakeNode[] = [];

    return {
      kind: 'element',
      tag,
      attrs,
      children,

      setAttribute(name, value) {
        // 见文件头：这不是记录，是断言。
        if (typeof value !== 'string') {
          throw new TypeError(`<${tag}> 的 ${name} 属性不是字符串（拿到 ${typeof value}）`);
        }
        log.push(`setAttribute <${tag}> ${name}=${JSON.stringify(value)}`);
        attrs[name] = value;
      },

      append(...nodes) {
        log.push(`append → <${tag}>`);
        expand(children, nodes);
      },

      replaceChildren(...nodes) {
        log.push(`replaceChildren → <${tag}>`);
        children.length = 0;
        expand(children, nodes);
      },
    };
  };

  const doc = {
    createTextNode(text: string): FakeText {
      log.push(`createTextNode ${JSON.stringify(text)}`);
      return { kind: 'text', text };
    },

    createElement: makeElement,

    createDocumentFragment(): FakeFragment {
      log.push('createDocumentFragment');
      const children: FakeNode[] = [];
      return {
        kind: 'fragment',
        children,
        append(...nodes) {
          expand(children, nodes);
        },
      };
    },
  };

  // 这个 cast 是**类型形式**，不是"绕过检查"：替身实现的就是 mount.ts 用到的
  // 那 6 个方法，其余 Document 成员 mount.ts 从不触碰（真碰了就是这里报
  // undefined，而不是静默通过）。
  return { document: doc as unknown as Document, log };
}

/** 替身攒出的树 → 渲染树。碎片出现即为缺陷。 */
function toRenderTree(nodes: readonly FakeNode[]): RenderNode[] {
  return nodes.map((node): RenderNode => {
    if (node.kind === 'text') {
      return { kind: 'text', text: node.text };
    }
    if (node.kind === 'fragment') {
      throw new Error('DocumentFragment 漏进了树里 —— 它的内容不会被渲染出来');
    }
    return {
      kind: 'element',
      tag: node.tag,
      attrs: { ...node.attrs },
      children: toRenderTree(node.children),
    };
  });
}

function fakeElement(fake: FakeDom, tag: string): FakeElement {
  return (fake.document.createElement as (tag: string) => FakeElement)(tag);
}

/**
 * 把一批渲染节点挂进替身文档，并收窄回替身类型。
 *
 * `createNode` 的签名返回 DOM 标准的 `Node`，而我们明知替身给的是 `FakeNode`。
 * 这个 cast 是整个测试里**唯一**的类型谎言，并且有运行时兜底：真拿到不是替身的
 * 对象，`toRenderTree` 立刻会炸，而不是静默放过。
 */
function mountAll(nodes: readonly RenderNode[], doc: Document): FakeNode[] {
  return nodes.map((node) => createNode(node, doc) as unknown as FakeNode);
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
