/**
 * 任务列表（GFM 扩展）的测试。
 *
 * ## 分四块，各盯一件事
 *
 * 1. **判定表**（`matchTaskMarker`）—— 规则逐条正反各来一遍。规则来自上游
 *    自动机（见 `tasklist.ts` 文件头），不是照着实现反写的。
 * 2. **树形态**（`applyTaskLists`）—— 用手造的树测"checkbox 插在哪、标记后剩什么"，
 *    不借助解析器。顺带测纯函数性质：不改输入、不变就返回同一个对象、幂等。
 * 3. **字节**（`renderHtml`）—— 端到端，逐字节。**规范门禁已经在做这件事**
 *    （#279/#280），这里补的是门禁覆盖不到的那几格。
 * 4. **开关**（`RenderOptions.taskLists`）—— 关掉要真的回到字面文本，
 *    否则"这是个视图开关"就只是句注释。
 *
 * ## 标了「对照实测」的那些断言是什么
 *
 * 规范门禁只覆盖 2 条任务列表用例（`- [ ] foo` / `- [x] bar` 那种），
 * 而真实写法远不止这两种。这些**门禁覆盖不到的格子**，判据来自参考实现的实测
 * —— GitHub 官方 `POST https://api.github.com/markdown`，`mode: gfm`。
 *
 * ⚠️ 它们是**实测记录，不是自动门禁**：测试不联网，所以这些期望值是当时抄下来的。
 * 转发它们的人（或将来重跑一遍的人）要注意两件事：
 *
 * * GitHub 网页版**不是** cmark-gfm 的原样输出 —— 它会加 `class="task-list-item"`
 *   / `class="contains-task-list"` / `aria-label`，会把松列表的 checkbox 挪进 `<p>`，
 *   还按评论口径把软换行输出成 `<br>`。所以这里的期望值是**我们自己该有的字节**，
 *   不是 GitHub 的原始输出；对标的是它的**语义**（勾没勾上、空白留了几个）。
 * * 我们跟 cmark-gfm（门禁的期望字节是它产的），不跟 GitHub 网页版的形态。
 *   两处差别见 `tasklist.ts` 文件头的"偏离"一节。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { serializeHtml } from './html.ts';
import { element, type ElementNode, isElement, type RenderNode, text } from './node.ts';
import { renderDocument } from './render.ts';
import { renderForSpec, STRICT_PROFILE } from './spec-compare.ts';
import { applyTaskLists, checkbox, matchTaskMarker } from './tasklist.ts';

/** 递归冻结，用来证明 `applyTaskLists` 真的没改输入（改了会抛）。 */
function deepFreeze(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
}

/** 造一棵 `ul > li > li内节点` 的树（紧列表：标记直接挂在 li 下）。 */
function tightList(...items: string[]): RenderNode[] {
  return [element('ul', {}, items.map((item) => element('li', {}, [text(item)])))];
}

/** 造一棵 `ul > li > p` 的树（松列表：段落是显式的）。 */
function looseList(...items: string[]): RenderNode[] {
  return [
    element(
      'ul',
      {},
      items.map((item) => element('li', {}, [element('p', {}, [text(item)])])),
    ),
  ];
}

/** 取出树里所有 `input` 元素。 */
function checkboxes(nodes: readonly RenderNode[]): ElementNode[] {
  const found: ElementNode[] = [];
  const visit = (list: readonly RenderNode[]): void => {
    for (const node of list) {
      if (isElement(node)) {
        if (node.tag === 'input') {
          found.push(node);
        }
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return found;
}

// ── 1. 判定表 ────────────────────────────────────────────────────────────

test('判定表：括号里恰好一个 `空格` / `x` / `X`，且 `]` 后必须紧跟空白', () => {
  // 认的（第二个值是 checked）。前三条是规范语料里的形态，其余是上游自动机的
  // `spacechar = [ \t\v\f]` 与 GitHub 实测（大写 X）。
  const accepted: readonly (readonly [string, boolean])[] = [
    ['[ ] foo', false],
    ['[x] foo', true],
    ['[X] foo', true],
    ['[ ]\tfoo', false],
    ['[ ]\vfoo', false],
    ['[ ]\ffoo', false],
    ['[ ] ', false],
  ];

  for (const [value, checked] of accepted) {
    const marker = matchTaskMarker(value);
    assert.ok(marker, `${JSON.stringify(value)} 应当被判为任务标记`);
    assert.equal(marker.checked, checked, `${JSON.stringify(value)} 的勾选态错了`);
    // 长度恒为 3 —— 改写那一步的 `slice()` 全靠它，写成 2 会留下一个 `]`。
    assert.equal(marker.length, 3, '标记长度必须恒为 3');
  }

  // 不认的。每一条都对应规则里的一句话，不是凑数。
  const rejected: readonly string[] = [
    '[x]foo', // `]` 后没有空白（上游自动机要求 spacechar+）
    '[ ]', // 行尾 —— `\n` 不算 spacechar，所以 `- [ ]` 整行不是任务项
    '[ ]\nfoo', // 同上，显式写出来：换行不是空白
    '[] foo', // 括号里必须有恰好一个字符
    '[ab] foo', // 同上
    '[y] foo', // 只认空格与 x（实测 GitHub 也是普通列表项）
    '[ x ] foo', // 括号里恰好**一个**字符
    'x [ ] foo', // 标记必须在段首
    '',
  ];

  for (const value of rejected) {
    assert.equal(
      matchTaskMarker(value),
      null,
      `${JSON.stringify(value)} 不该被判为任务标记`,
    );
  }
});

// ── 2. checkbox 元素 ─────────────────────────────────────────────────────

test('checkbox 的属性顺序照 GFM 规范的期望字节（字母序）', () => {
  assert.deepEqual(checkbox(false), {
    kind: 'element',
    tag: 'input',
    attrs: { disabled: '', type: 'checkbox' },
    children: [],
  });
  assert.deepEqual(checkbox(true), {
    kind: 'element',
    tag: 'input',
    attrs: { checked: '', disabled: '', type: 'checkbox' },
    children: [],
  });
});

test('checkbox 每次都新建对象与属性表，不与别人共享', () => {
  const first = checkbox(false);
  const second = checkbox(false);

  assert.notEqual(first, second);
  assert.notEqual(first.attrs, second.attrs);
  // 值上相等，但**不是同一个对象** —— 否则将来有人给一个 checkbox 加个属性，
  // 别的 checkbox 会跟着变。
  assert.deepEqual(first, second);
});

test('空元素的收尾写法：input 是 `>`，br / hr / img 是 ` />`', () => {
  // 这一条钉的是 html.ts 的 VOID_TAILS。以前是"空元素集合 + 统一 ` />`"，
  // 任务列表一来就撞墙：规范期望的 input 不带斜杠。合并成一条规则会红，
  // 所以这里逐条写死。
  assert.equal(
    serializeHtml([element('input', { disabled: '', type: 'checkbox' }, [])]),
    '<input disabled="" type="checkbox">',
  );
  assert.equal(serializeHtml([element('br', {}, [])]), '<br />\n');
  assert.equal(serializeHtml([element('hr', {}, [])]), '<hr />\n');
  assert.equal(serializeHtml([element('img', { src: 'x', alt: '' }, [])]), '<img src="x" alt="" />');
});

// ── 3. 树形态 ────────────────────────────────────────────────────────────

test('紧列表：checkbox 插在 li 下，标记后剩下的文本原样保留', () => {
  const marked = applyTaskLists(tightList('[ ] foo'));
  assert.deepEqual(marked, [
    element('ul', {}, [
      element('li', {}, [
        element('input', { disabled: '', type: 'checkbox' }, []),
        // 注意是 ` foo`（带前导空格）—— 只切掉标记那 3 个字符，其余字节不动。
        text(' foo'),
      ]),
    ]),
  ]);
});

test('松列表：checkbox 在 li 下、段落仍是段落（cmark-gfm 的形态）', () => {
  const marked = applyTaskLists(looseList('[x] foo'));
  assert.deepEqual(marked, [
    element('ul', {}, [
      element('li', {}, [
        element('input', { checked: '', disabled: '', type: 'checkbox' }, []),
        element('p', {}, [text(' foo')]),
      ]),
    ]),
  ]);
});

test('段落以元素开头时不是任务项（`- *[ ] foo*`）', () => {
  const tree: RenderNode[] = [
    element('ul', {}, [
      element('li', {}, [element('em', {}, [text('[ ] foo')])]),
    ]),
  ];

  // 同一个对象原样返回 —— 判定没通过就不该重建。
  assert.equal(applyTaskLists(tree), tree);
});

test('`li` 不在列表里就不算列表项（`insideList` 这层判定真的在起作用）', () => {
  // 这棵树 Markdown 产不出来（`li` 只可能出现在 `ul`/`ol` 下），但 `applyTaskLists`
  // 是公开 API，接受的树是**任何**渲染树。这一条的存在理由一半是契约、一半是
  // 让 `insideList` 这个参数**承重** —— 没有它的话，把 `insideList &&` 整个删掉
  // 全部测试照样绿（那这个参数就是一句没人信的注释）。
  const tree: RenderNode[] = [element('div', {}, [element('li', {}, [text('[ ] foo')])])];

  assert.equal(applyTaskLists(tree), tree);
});

test('不改输入：整棵树深冻结之后跑一遍不抛', () => {
  const tree = looseList('[ ] foo', '[x] bar');
  deepFreeze(tree);
  const marked = applyTaskLists(tree);

  assert.equal(checkboxes(marked).length, 2);
  // 冻结的输入没被写过（写会抛），而输出是新对象。
  assert.notEqual(marked, tree);
});

test('没有任务标记时原样返回同一个数组（不重建、不多分配）', () => {
  const tree: RenderNode[] = [
    element('ul', {}, [
      element('li', {}, [text('普通项')]),
      element('li', {}, [element('p', {}, [text('松散项')])]),
    ]),
  ];

  assert.equal(applyTaskLists(tree), tree);
});

test('幂等：对已经处理过的树再跑一遍，连对象都是同一批', () => {
  const once = applyTaskLists(tightList('[ ] foo', '[x] bar'));
  const twice = applyTaskLists(once);

  // 不只是"值相等" —— 是同一个数组、同一批节点。第二次跑时 li 的首个子节点
  // 已经是个 `input` 元素（不是文本），走"段落以元素开头"那一支直接返回，
  // 上层再把它换回原对象。
  assert.equal(twice, once);
  assert.deepEqual(twice, once);
});

test('嵌套列表：只给带标记的那些项插 checkbox', () => {
  const tree: RenderNode[] = [
    element('ul', {}, [
      element('li', {}, [
        text('[x] 外层'),
        element('ul', {}, [element('li', {}, [text('[ ] 内层')]), element('li', {}, [text('普通')])]),
      ]),
    ]),
  ];

  const marked = applyTaskLists(tree);
  const boxes = checkboxes(marked);

  assert.equal(boxes.length, 2, '应当只有两个 checkbox（外层那个普通项不插）');
  assert.deepEqual(
    boxes.map((box) => 'checked' in box.attrs),
    [true, false],
    '外层是 [x]、内层是 [ ]',
  );
});

test('有序列表的列表项也是任务项（上游自动机认 `[0-9]+.`）', () => {
  const marked = applyTaskLists([
    element('ol', {}, [element('li', {}, [text('[ ] foo')])]),
  ]);

  assert.deepEqual(marked, [
    element('ol', {}, [
      element('li', {}, [element('input', { disabled: '', type: 'checkbox' }, []), text(' foo')]),
    ]),
  ]);
});

test('块引用里的任务列表一样处理（判定只看"父级是不是列表"）', () => {
  const marked = applyTaskLists([
    element('blockquote', {}, [element('ul', {}, [element('li', {}, [text('[ ] foo')])])]),
  ]);

  assert.equal(checkboxes(marked).length, 1);
});

// ── 4. 端到端字节 ────────────────────────────────────────────────────────

test('字节：规范语料那两条形态，逐字节', () => {
  // 这两条 GFM 语料里有（#279 / #280），门禁也在比 —— 这里放一份是为了
  // 单独改这个模块时能立刻看到，而不必跑整个规范门禁。
  assert.equal(
    serializeHtml(renderDocument('- [ ] foo\n- [x] bar\n').nodes),
    '<ul>\n<li><input disabled="" type="checkbox"> foo</li>\n' +
      '<li><input checked="" disabled="" type="checkbox"> bar</li>\n</ul>\n',
  );
});

test('字节：大写 X 认，且是勾选状态（对照实测）', () => {
  // 上游自动机按字面读只认小写 x（re2c 双引号字面量大小写敏感），
  // 但 GitHub 实测 `- [X] foo` 是 checked。见 tasklist.ts 文件头。
  assert.equal(
    serializeHtml(renderDocument('- [X] foo\n').nodes),
    '<ul>\n<li><input checked="" disabled="" type="checkbox"> foo</li>\n</ul>\n',
  );
});

test('字节：标记后的空白原样保留，不折叠也不补空格（对照实测）', () => {
  // 第一版实现是"全吃掉再补一个空格"，这三条里有两条会红。
  const cases: readonly (readonly [string, string])[] = [
    ['- [ ] foo', ' foo'], // 源码里有 1 个空格 → 就 1 个
    ['- [ ]   foo', '   foo'], // 3 个空格 → 还是 3 个
    ['- [ ]\tfoo', '\tfoo'], // 制表符 → 还是制表符
  ];

  for (const [markdown, after] of cases) {
    assert.equal(
      serializeHtml(renderDocument(markdown).nodes),
      `<ul>\n<li><input disabled="" type="checkbox">${after}</li>\n</ul>\n`,
      `${JSON.stringify(markdown)} 的标记后文本不对`,
    );
  }
});

test('字节：判定不通过的写法原样是字面文本（对照实测）', () => {
  const literal: readonly string[] = [
    '- [x]', // 行尾：`\n` 不算空白
    '- [ ]foo', // `]` 后没有空白
    '- [y] foo', // 只认空格与 x
    '- [] foo', // 括号里必须有恰好一个字符
  ];

  for (const markdown of literal) {
    const html = serializeHtml(renderDocument(markdown).nodes);
    assert.ok(!html.includes('<input'), `${JSON.stringify(markdown)} 不该产出 checkbox`);
  }

  assert.equal(serializeHtml(renderDocument('- [x]').nodes), '<ul>\n<li>[x]</li>\n</ul>\n');
});

test('字节：松列表的 checkbox 是 li 的直接子节点（跟 cmark-gfm，不跟 GitHub 网页版）', () => {
  // GitHub 网页版会把 input 挪进 `<p>`；cmark-gfm（门禁期望字节的来源）不会。
  // 同一个 `li > input` 选择器要能同时管紧列表与松列表，所以跟 cmark-gfm。
  assert.equal(
    serializeHtml(renderDocument('- [ ] foo\n\n- bar\n').nodes),
    '<ul>\n<li><input disabled="" type="checkbox">\n<p> foo</p>\n</li>\n<li>\n<p>bar</p>\n</li>\n</ul>\n',
  );
});

// ── 5. 开关 ──────────────────────────────────────────────────────────────

test('taskLists:false 回到 CommonMark 的字面理解（反向对照默认值）', () => {
  const markdown = '- [ ] foo\n- [x] bar\n';

  // 默认（阅读视图）开着。
  const on = serializeHtml(renderDocument(markdown).nodes);
  assert.equal(checkboxes(renderDocument(markdown).nodes).length, 2);

  // 关掉之后**一个字都没有 checkbox**，而且文本与源码完全一致。
  // 没有这一半，"这是个视图开关、不改文档"就只是句注释 ——
  // 它同时也是"上面那些字节断言不是恒定成立"的反证。
  const off = renderDocument(markdown, { taskLists: false }).nodes;
  assert.equal(checkboxes(off).length, 0);
  assert.equal(serializeHtml(off), '<ul>\n<li>[ ] foo</li>\n<li>[x] bar</li>\n</ul>\n');
  assert.notEqual(on, serializeHtml(off));
});

test('任务列表工序不影响标题结构（headingIds / 大纲）', () => {
  const document = renderDocument('# 标题\n\n- [ ] foo\n');

  assert.deepEqual(
    document.headings.map((heading) => heading.text),
    ['标题'],
  );
  assert.equal(checkboxes(document.nodes).length, 1);
});

test('规范门禁的 profile 真的能关掉这条扩展（`renderForSpec` 的透传）', () => {
  // 门禁那边是逐字节比较的：`SpecProfile.taskLists` 一旦没被透传下去，
  // 任务列表用例就会以一个"开了扩展"的引擎去比"关了扩展"的期望值。
  //
  // ⚠️ 这一条不是可有可无的补丁：**两份语料里含任务标记的用例，在严格 profile 下
  // 一条都没有**（CommonMark 0 条；GFM 那 2 条走的是 `taskLists: true` 的 profile）。
  // 也就是说，把 `renderForSpec` 里的 `taskLists: profile.taskLists` 写成写死 `true`
  // 或者写死 `false`，**两道门禁还是一样全绿**。唯一能盯住这个透传的地方就是这里。
  const markdown = '- [ ] foo\n';

  assert.equal(
    renderForSpec(markdown, STRICT_PROFILE),
    '<ul>\n<li>[ ] foo</li>\n</ul>\n',
    '严格 profile 下不该产出 checkbox',
  );
  assert.equal(
    renderForSpec(markdown, { linkify: false, taskLists: true }),
    '<ul>\n<li><input disabled="" type="checkbox"> foo</li>\n</ul>\n',
    '打开开关时应当产出 checkbox',
  );
});
