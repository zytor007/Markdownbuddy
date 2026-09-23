/**
 * 代码块装具（头部条 / 语言标签 / 复制 / 折叠）的测试。
 *
 * 跑法：`node --test src/code/*.test.ts`。
 *
 * 这一层的失败形态都是**界面上看得见、而代码里没有报错**的那一类：
 *
 * * 标签显示成归一化后的 id（```c++ 显示成 `cpp`）—— 用户写的东西被改掉了；
 * * 折叠时把可见的那 30 行**复制**出去（而不是全文）—— 只在折叠态下复现；
 * * 折叠把内容从 DOM 里删掉 —— 剪贴板与搜索都拿不到它了；
 * * 折叠状态翻了但没上报高度 —— 虚拟化里那一段下面的坐标全是旧的，滚过去一片空白。
 *
 * 所以下面每条断言都尽量钉在"用户看到/拿到的是什么"，而不是"调了哪个函数"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks, type Block } from '../block.ts';
import { createFakeDom, type FakeDom, type FakeElement, type FakeNode } from '../fake-dom.ts';
import { flush, manualClipboard } from '../test-clipboard.ts';
import { installTimerHarness as installTimerHarnessFor, type TimerHarness } from '../test-timers.ts';
import { createNode } from '../mount.ts';
import { renderDocument } from '../render.ts';
import {
  ARIA_EXPANDED_ATTR,
  buildCodeChrome,
  CODE_COPY_ATTR,
  CODE_FOLD_ATTR,
  CODE_FOLD_BAR_ATTR,
  CODE_HEAD_ATTR,
  CODE_LABEL_ATTR,
  CODE_TOGGLE_ATTR,
  FOLD_COLLAPSED,
  FOLD_EXPANDED,
  type CodeChromeHandle,
  type CodeChromeHooks,
} from './chrome.ts';
import { TEST_TRANSLATE } from '../test-translate.ts';
import { COPY_DONE, COPY_FAILED, COPY_IDLE, COPY_RESET_MS } from '../copy.ts';
import { FOLD_THRESHOLD } from './fold.ts';
import { codeChrome, type CodeChrome } from './plan.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/**
 * 建装具 + 注入测试查表器（T12d）。
 *
 * 渲染核心不出字符串 ⇒ 没有 `translate` 时会**点名报错**（红线 14 的口径：
 * "链路没接"与"渲染失败"是两件事）。所以这一层的夹具必须给一只 `t` ——
 * 这也是"装配漏了一项"那种错在测试里报得出来的原因。
 */
const buildChrome = (
  pre: FakeElement,
  chrome: CodeChrome,
  hooks: CodeChromeHooks = {},
): CodeChromeHandle => buildCodeChrome(asElement(pre), chrome, { translate: TEST_TRANSLATE, ...hooks });

/** 拿一篇样例的第一个块。 */
function firstBlock(markdown: string): Block {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');
  return block;
}

/** 走**真实建树路径**造 `pre`：装具的入参本来就是它。 */
function buildElement(block: Block, fake: FakeDom): FakeElement {
  return createNode(block.node, fake.document) as unknown as FakeElement;
}

function chromeOf(block: Block): CodeChrome {
  const chrome = codeChrome(block);
  assert.ok(chrome !== null, '前置自检：样例应当是代码块');
  return chrome;
}

/** 直接子元素里带这个属性的那个。 */
function childWith(element: FakeElement, attr: string): FakeElement | null {
  for (const child of element.children) {
    if (child.kind === 'element' && attr in child.attrs) {
      return child;
    }
  }
  return null;
}

/**
 * 整棵子树里带这个属性的第一个元素。
 *
 * 装具是**嵌套**的（复制按钮在头部条里、折叠按钮在折叠条里），所以"找控件"必须
 * 往深处找 —— 只扫直接子节点的话，`复制按钮不存在` 这类断言会因为"它本来就不是
 * 直接子节点"而恒真（假绿），这正是这个替身最容易被用错的地方。
 */
function deepWith(element: FakeElement, attr: string): FakeElement | null {
  const direct = childWith(element, attr);
  if (direct !== null) {
    return direct;
  }
  for (const child of element.children) {
    if (child.kind === 'element') {
      const found = deepWith(child, attr);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/** 必须存在的控件（找不到就红，省得后面拿着 `null` 一路错下去）。 */
function requireDeep(element: FakeElement, attr: string): FakeElement {
  const found = deepWith(element, attr);
  assert.ok(found !== null, `前置自检：<${element.tag}> 子树里应当有 ${attr}`);
  return found;
}

/** 复制按钮（在头部条里）。 */
function copyButton(pre: FakeElement): FakeElement {
  return requireDeep(pre, CODE_COPY_ATTR);
}

/** 折叠按钮（在折叠条里）。 */
function toggleButton(pre: FakeElement): FakeElement {
  return requireDeep(pre, CODE_TOGGLE_ATTR);
}

/**
 * 三条装具子元素的排列（按 DOM 顺序）。
 *
 * 只数个数抓不住顺序：把头部条 append 到末尾，三条仍然是三条，而界面上就是
 * "语言标签与复制按钮显示在代码**下面**"。所以这里把顺序变成可断言的值。
 */
function layoutOf(pre: FakeElement): string[] {
  return pre.children
    .filter((child): child is FakeElement => child.kind === 'element')
    .map((child) => {
      if (child.attrs[CODE_HEAD_ATTR] !== undefined) {
        return 'head';
      }
      if (child.attrs[CODE_FOLD_BAR_ATTR] !== undefined) {
        return 'bar';
      }
      return child.tag;
    });
}

/**
 * 收窄到 `Element`。与 `blocks.test.ts` 里那个同名帮手同一个理由：
 * 替身实现的就是落地层用到的那几个成员，这个 cast 是唯一的形式谎言。
 */
function asElement(element: FakeElement): HTMLElement {
  return element as unknown as HTMLElement;
}

/** 替身子树里的纯文本。折叠只裁 CSS，所以这个值在任何折叠状态下都不该变。 */
function textOf(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map(textOf).join('');
}

/** `n` 行的代码围栏内容。尾换行不算一行，所以这是精确的 `n` 行。 */
function fence(n: number): string {
  return `\`\`\`js\n${Array.from({ length: n }, (_, i) => `const v${String(i)} = ${String(i)};`).join('\n')}\n\`\`\`\n`;
}

// ---------------------------------------------------------------------------
// 只接管**复制反馈**那一只定时器
// ---------------------------------------------------------------------------

/**
 * 复制反馈 2 秒后复位。替身在 `../test-timers.ts`（表格交互条那边也用同一只，
 * 两处各写一份必然分叉）。
 */
function installTimerHarness(): TimerHarness {
  return installTimerHarnessFor(COPY_RESET_MS);
}

// ---------------------------------------------------------------------------
// 头部条：语言标签
// ---------------------------------------------------------------------------

test('标签显示**用户写的那个词**，围栏没写语言时压根没有标签', () => {
  // ```c++ → 界面上必须是 `c++`，不是归一化后的 `cpp`。
  // 抹掉用户写的东西属于"内容悄悄变了"，而这一条只在界面上才看得出来。
  const cpp = firstBlock('```c++\nint x = 0;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(cpp, fake);
  buildChrome(pre, chromeOf(cpp));

  const label = childWith(requireDeep(pre, CODE_HEAD_ATTR), CODE_LABEL_ATTR);
  assert.ok(label !== null, '有语言的块必须有标签');
  assert.equal(label.attrs[CODE_LABEL_ATTR], 'c++', '属性值与显示的文字是同一个来源');
  assert.equal(textOf(label), 'c++', '显示的是原文，不是归一化后的 id');

  // 未知语言同样原样显示（不许被改写成 `plaintext`）。
  const unknown = firstBlock('```brainfuck\n++++\n```\n');
  const unknownPre = buildElement(unknown, createFakeDom());
  buildChrome(unknownPre, chromeOf(unknown));
  const unknownLabel = childWith(requireDeep(unknownPre, CODE_HEAD_ATTR), CODE_LABEL_ATTR);
  assert.ok(unknownLabel !== null);
  assert.equal(textOf(unknownLabel), 'brainfuck');

  // 围栏没写语言 → **没有**那个元素（而不是给一个空标签）。
  const bare = firstBlock('```\n没有语言标注\n```\n');
  const barePre = buildElement(bare, createFakeDom());
  buildChrome(barePre, chromeOf(bare));
  assert.equal(
    childWith(requireDeep(barePre, CODE_HEAD_ATTR), CODE_LABEL_ATTR),
    null,
    '没有语言就不该有标签元素',
  );
  // 反向：头部条本身还在（否则上面那条会因为"压根没建头部条"而假绿）。
  assert.equal(childWith(barePre, CODE_HEAD_ATTR) !== null, true);
});

test('没注入剪贴板就不出复制按钮 —— 缺了它代码块仍然是完整的', () => {
  const block = firstBlock('```js\nconst a = 1;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  buildChrome(pre, chromeOf(block));

  // 与灯箱同一条立场：剪贴板是"多一样能力"，不是"块该不该存在"。
  assert.equal(childWith(pre, CODE_COPY_ATTR), null);
  assert.equal(deepWith(pre, CODE_TOGGLE_ATTR), null, '3 行的块也不该有折叠按钮');
  // 反向：头部条在，所以"没有复制按钮"不是因为整条都没建。
  assert.equal(childWith(pre, CODE_HEAD_ATTR) !== null, true);
});

// ---------------------------------------------------------------------------
// 复制：全文，与折叠无关
// ---------------------------------------------------------------------------

test('复制给的是**全文** —— 折叠时也不许只给可见的那 30 行', async () => {
  const block = firstBlock(fence(100));
  const chrome = chromeOf(block);
  // 前置自检：这条用例的前提是它确实处于折叠状态、而且确实藏了行。
  assert.equal(chrome.fold.collapsed, true);
  assert.ok(chrome.fold.hiddenLines > 0);

  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  const clipboard = manualClipboard();
  buildChrome(pre, chrome, { clipboard });

  const head = requireDeep(pre, CODE_HEAD_ATTR);
  const copy = copyButton(pre);
  assert.equal(copy.parentNode, head, '复制按钮要在头部条里，不是漂在 pre 上');

  fake.click(copy);
  assert.deepEqual(clipboard.written, [chrome.source]);
  // ⚠️ 这条断言才是重点：拿到的是**全部** 100 行，而不是可见的 30 行。
  assert.equal(clipboard.written[0]?.split('\n').length, 101, '100 行 + 结尾换行');
  assert.ok(
    (clipboard.written[0] ?? '').split('\n').length > chrome.fold.visibleLines,
    '复制的内容必须多于可见行数，否则就是"复制了可见部分"',
  );

  clipboard.settle(true);
  await flush();
  assert.equal(requireDeep(pre, CODE_COPY_ATTR).attrs[CODE_COPY_ATTR], COPY_DONE);
  assert.equal(textOf(requireDeep(pre, CODE_COPY_ATTR)), 'copy.done');
});

test('复制成功与失败各有一个反馈 —— 失败不许被吞成"什么都没发生"', async () => {
  const block = firstBlock('```js\nconst a = 1;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  const clipboard = manualClipboard();
  buildChrome(pre, chromeOf(block), { clipboard });

  // 失败那一路：`navigator.clipboard` 在 webview 里真的会 reject（权限 / 非安全
  // 上下文）。吞掉它的话用户按了没反应，只会以为自己没点中。
  fake.click(requireDeep(pre, CODE_COPY_ATTR));
  clipboard.settle(false);
  await flush();
  assert.equal(requireDeep(pre, CODE_COPY_ATTR).attrs[CODE_COPY_ATTR], COPY_FAILED);
  assert.equal(textOf(requireDeep(pre, CODE_COPY_ATTR)), 'copy.failed');
});

test('反馈会自己复位；而且只接管了这一只定时器', async () => {
  const timers = installTimerHarness();
  try {
    const block = firstBlock('```js\nconst a = 1;\n```\n');
    const fake = createFakeDom();
    const pre = buildElement(block, fake);
    const clipboard = manualClipboard();
    buildChrome(pre, chromeOf(block), { clipboard });

    // 别的时长原样交给真定时器（否则会连 `node:test` 自己的超时机制一起改）。
    let otherFired = false;
    setTimeout(() => {
      otherFired = true;
    }, 1);
    assert.equal(timers.pending.size, 0, '只接管 COPY_RESET_MS 这一个时长');
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
    assert.equal(otherFired, true, '别的时长仍然走真定时器');

    fake.click(requireDeep(pre, CODE_COPY_ATTR));
    clipboard.settle(true);
    await flush();
    assert.equal(timers.pending.size, 1, '成功反馈排了一次复位');

    timers.fire();
    assert.equal(requireDeep(pre, CODE_COPY_ATTR).attrs[CODE_COPY_ATTR], COPY_IDLE);
    assert.equal(textOf(requireDeep(pre, CODE_COPY_ATTR)), 'copy.idle');
  } finally {
    timers.restore();
  }
});

test('destroy 之后在途的复制反馈不许再写 —— 那块元素已经不是我们的了', async () => {
  const block = firstBlock('```js\nconst a = 1;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  const clipboard = manualClipboard();
  const handle = buildChrome(pre, chromeOf(block), { clipboard });

  fake.click(requireDeep(pre, CODE_COPY_ATTR));
  // 前置自检：还没收尾，文案仍是初始那个 —— 否则下面那条会在"已经写过"的前提下通过。
  assert.equal(textOf(requireDeep(pre, CODE_COPY_ATTR)), 'copy.idle');
  handle.destroy();
  clipboard.settle(true);
  await flush();

  assert.equal(
    textOf(requireDeep(pre, CODE_COPY_ATTR)),
    'copy.idle',
    '拆掉之后回来的复制结果不许碰元素',
  );
});

test('两个块的反馈互不干扰：拆掉 B 不许清掉 A 的复位定时器', async () => {
  const timers = installTimerHarness();
  try {
    const block = firstBlock('```js\nconst a = 1;\n```\n');
    const fake = createFakeDom();
    const a = buildElement(block, fake);
    const b = buildElement(block, fake);
    const clipboardA = manualClipboard();
    const handleA = buildChrome(a, chromeOf(block), { clipboard: clipboardA });
    const handleB = buildChrome(b, chromeOf(block), { clipboard: manualClipboard() });

    fake.click(requireDeep(a, CODE_COPY_ATTR));
    clipboardA.settle(true);
    await flush();
    assert.equal(timers.pending.size, 1);

    // 每个块的定时器是**每个块各一份**的：挂在模块级的话，B 的 destroy 会把
    // A 那一只一起清掉 —— 症状是"两块代码块挨着时，A 的反馈永远不复位"。
    handleB.destroy();
    assert.equal(timers.pending.size, 1, 'B 的 destroy 只该清自己的');

    timers.fire();
    assert.equal(requireDeep(a, CODE_COPY_ATTR).attrs[CODE_COPY_ATTR], COPY_IDLE);
    handleA.destroy();
  } finally {
    timers.restore();
  }
});

// ---------------------------------------------------------------------------
// 折叠
// ---------------------------------------------------------------------------

test('长块一上来就是折叠态；DOM 里一个字符都没少', () => {
  const block = firstBlock(fence(100));
  const chrome = chromeOf(block);
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  buildChrome(pre, chrome);

  assert.equal(pre.attrs[CODE_FOLD_ATTR], FOLD_COLLAPSED);
  // 折叠是**视图**：内容一个字符都不许丢（只由 CSS 裁）。
  const code = requireDeep(pre, 'data-language');
  assert.equal(textOf(code), chrome.source, '折叠不该动 DOM 里的字符');

  // 顺序是**载荷性**的，两条都写错过：头部条排到 `code` 后面 → 语言标签与复制
  // 按钮显示在代码**下方**；折叠条排到 `code` 前面 → "展开全部"出现在代码上方。
  assert.deepEqual(layoutOf(pre), ['head', 'code', 'bar']);
});

test('点折叠按钮：状态 / 文案 / aria 一起翻，并**上报一次**高度变化', () => {
  const block = firstBlock(fence(100));
  const chrome = chromeOf(block);
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  let changes = 0;
  buildChrome(pre, chrome, {
    onHeightChange: () => {
      changes += 1;
    },
  });

  const toggle = toggleButton(pre);
  // 100 行的块折叠着 → 藏了 70 行。
  assert.equal(textOf(toggle), 'code.fold.more[count=70]');
  assert.equal(toggle.attrs[ARIA_EXPANDED_ATTR], 'false');

  fake.click(toggle);
  assert.equal(pre.attrs[CODE_FOLD_ATTR], FOLD_EXPANDED);
  assert.equal(textOf(toggle), 'code.fold.less');
  assert.equal(toggle.attrs[ARIA_EXPANDED_ATTR], 'true');
  assert.equal(changes, 1, '高度变了必须上报（虚拟化据此重量那一块）');
  assert.equal(textOf(requireDeep(pre, 'data-language')), chrome.source, '展开也不动内容');

  fake.click(toggle);
  assert.equal(pre.attrs[CODE_FOLD_ATTR], FOLD_COLLAPSED);
  assert.equal(textOf(toggle), 'code.fold.more[count=70]');
  assert.equal(toggle.attrs[ARIA_EXPANDED_ATTR], 'false');
  assert.equal(changes, 2, '收回去同样是一次数变化');
});

test('没注入 onHeightChange 也能折 —— 只是"没人需要知道"', () => {
  const block = firstBlock(fence(100));
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  buildChrome(pre, chromeOf(block));

  assert.doesNotThrow(() => {
    fake.click(toggleButton(pre));
  });
  assert.equal(pre.attrs[CODE_FOLD_ATTR], FOLD_EXPANDED, '前置自检：它确实折了');
});

test('阈值两侧：恰好 30 行没有折叠条，31 行才有', () => {
  const atThreshold = firstBlock(fence(FOLD_THRESHOLD));
  const overThreshold = firstBlock(fence(FOLD_THRESHOLD + 1));

  const short = buildElement(atThreshold, createFakeDom());
  buildChrome(short, chromeOf(atThreshold));
  assert.equal(short.attrs[CODE_FOLD_ATTR], undefined, '属性缺席 = 没得折');
  assert.equal(childWith(short, CODE_FOLD_BAR_ATTR), null);
  assert.equal(deepWith(short, CODE_TOGGLE_ATTR), null);

  const long = buildElement(overThreshold, createFakeDom());
  buildChrome(long, chromeOf(overThreshold));
  assert.equal(long.attrs[CODE_FOLD_ATTR], FOLD_COLLAPSED);
  assert.notEqual(childWith(long, CODE_FOLD_BAR_ATTR), null);
});

test('装具只往 `pre` 上挂，`code` 的属性一个都不碰（那是 paint.ts 的地盘）', () => {
  const block = firstBlock('```c++\nint x = 0;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  const code = requireDeep(pre, 'data-language');
  const before = { ...code.attrs };

  buildChrome(pre, chromeOf(block), { clipboard: manualClipboard() });

  // 高亮状态属性（`data-highlight-state`）由 `paint.ts` 在异步回来时打 ——
  // 装具抢着打一个就会让"还没画完"与"画完了"分不出来。
  assert.deepEqual(code.attrs, before);
  // 而 `pre` 上确实多了东西（否则上面那条只是因为整块都没建）。
  assert.notEqual(childWith(pre, CODE_HEAD_ATTR), null);
});

test('⚠️ 没注入查表器时**点名报错**（不许画一颗没有字的按钮）', () => {
  // 红线 14："链路没接"与"渲染失败"是两种状态。装配层漏给 `translate` 时，
  // 悄悄用空串顶上的后果是**一颗没有字的按钮**——看起来像样式没写完，
  // 而真因在装配层（`makeBuiltinPlugins` 少一项）。
  const block = firstBlock('```js\nconst a = 1;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  const before = pre.children.length;

  // ⚠️ 这里直接调 `buildCodeChrome`（不走 `buildChrome` 那个夹具 —— 它默认注入 `t`）。
  assert.throws(
    () => buildCodeChrome(asElement(pre), chromeOf(block), { clipboard: manualClipboard() }),
    /代码块的复制按钮/,
    '给了剪贴板却没给 `translate` ⇒ 建按钮那一步必须点名报错',
  );
  assert.equal(pre.children.length, before, '报错之前不许往 `pre` 里插东西（别留半块装具）');
});

test('⚠️ 既没有剪贴板、也不可折时**不需要**查表器（一行文案都用不上）', () => {
  // "按需点名"的另一半：那种调用不该被迫给一只 `t`（裸 Node 里单测装具属性就是
  // 这种用法）。少了这一条，`requireTranslator` 的调用点会被挪到函数入口，
  // 于是所有"只要建个头"的调用都开始抛 —— 那是一次没人发现的收紧。
  const block = firstBlock('```js\nconst a = 1;\n```\n');
  const fake = createFakeDom();
  const pre = buildElement(block, fake);
  assert.equal(chromeOf(block).fold.foldable, false, '前置：这块短到折不了');
  assert.doesNotThrow(() => buildCodeChrome(asElement(pre), chromeOf(block)));
});
