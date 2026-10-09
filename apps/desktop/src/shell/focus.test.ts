/**
 * 焦点状态机的判据（P1-02）。
 *
 * ## 分两半，都是"能留在纯数据一侧就不留到 DOM 一侧"
 *
 * | 判据 | 撑在什么上 |
 * |---|---|
 * | 规则①（同层幂等）、规则②（只有关栈顶才还焦点） | **纯数据** —— `createFocusStack<string>()` 用字符串驱动，裸 Node 跑 |
 * | `activeElementOf` / `restoreFocus` 的行为 | `md-render` 导出的**替身 DOM**（`reading/lightbox.test.ts` 用的是同一份） |
 * | 五处**接线** | 读源码当文本 —— 本仓没有 `.test.tsx`、也不引 jsdom（`docs/04` §1.1 偏离 1），`styles/app.test.ts` 对"接线"用的是同一条路 |
 *
 * ## 为什么"接线"也值得一条判据
 *
 * 纯数据层全绿而组件没接上，症状是**关掉浮层后焦点照样丢** —— 而它在裸 Node 里
 * 无论如何都看不出来。这一层能测的只有"那几行代码在不在、名字对不对"，
 * 所以本文件对它的断言是**文本级**的，并且每条都带一句前置自检（路径写错时
 * 不许安静地全绿）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createFakeDom, fakeElement, type FakeElement } from '@markdownbuddy/md-render/fake-dom';

import {
  activeElementOf,
  createFocusStack,
  FOCUS_LAYERS,
  restoreFocus,
  type FocusLayer,
} from './focus.ts';

// ---------------------------------------------------------------------------
// 助手
// ---------------------------------------------------------------------------

/** 读同目录下的一个源文件。⚠️ 过 `fileURLToPath` —— 本仓路径含非 ASCII（工作约定 10）。 */
function readSibling(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
}

/** 见 `styles/app.test.ts` 里同名的那个。 */
function escapeForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 源码里有没有 `name('层名'` 这样的调用。
 *
 * ⚠️ 末尾那个 `(?![\w-])` 是必需的：只比子串的话，`capture('palette-x', …)` 也会
 * 被当成 `capture('palette'` 命中（工作约定 29 —— T11e / T12b 都是这个形状）。
 */
function hasCall(source: string, name: string, layer: string): boolean {
  return new RegExp(`${escapeForRegex(name)}\\(\\s*'${escapeForRegex(layer)}'(?![\\w-])`).test(source);
}

/** 替身元素 → 真实元素类型。形式 cast，与 `reading/lightbox.test.ts` 里那份同一个理由。 */
function asHTMLElement(element: FakeElement): HTMLElement {
  return element as unknown as HTMLElement;
}

/** 当前聚焦的替身元素 —— `fake.document.activeElement` 的真身。 */
function focused(fake: { readonly document: Document }): FakeElement | null {
  return fake.document.activeElement as FakeElement | null;
}

/** 每一层的接线点。⚠️ `Record<FocusLayer, …>` 是**穷尽表** —— 漏一层 `tsc` 就红。 */
const WIRED_IN: Readonly<Record<FocusLayer, string>> = {
  diff: 'DiffView.tsx',
  export: 'ExportDialog.tsx',
  find: 'FindBar.tsx',
  palette: 'CommandPalette.tsx',
  settings: 'Settings.tsx',
};

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('⚠️ 夹具自检：`hasCall` 分得开"前缀兄弟"，也不是恒假', () => {
  // 三句一起看才有意义：第一句防"正则写死了匹配不上"，后两句防"比子串，
  // 于是 `'palette-x'` 也命中 `'palette'`、而 `dismiss` 也命中 `capture`"。
  assert.equal(hasCall("focusStack.capture('palette', x)", 'capture', 'palette'), true);
  assert.equal(hasCall("focusStack.capture('palette-x', x)", 'capture', 'palette'), false);
  assert.equal(hasCall("focusStack.dismiss('palette')", 'capture', 'palette'), false);
  // 带点的名字：那个 `.` 必须被转义（否则 `focusStackXcapture` 也算命中）。
  assert.equal(hasCall("focusStack.capture('palette', x)", 'focusStack.capture', 'palette'), true);
  assert.equal(hasCall("focusStackXcapture('palette', x)", 'focusStack.capture', 'palette'), false);
});

// ---------------------------------------------------------------------------
// 规则①：同层幂等
// ---------------------------------------------------------------------------

test('规则①：同一层第二次 capture 不覆盖 opener（`FindBar` 每按一次 Mod+F 都会重跑那段效果）', () => {
  const stack = createFocusStack<string>();

  stack.capture('find', '工具栏的查找按钮');
  // 第二遍记的是**栏自己的输入框** —— 那正是关栏时绝不能还回去的东西
  // （它马上就要被卸载，`focus()` 在游离节点上是空操作，于是焦点悄悄丢到 `<body>`）。
  stack.capture('find', '栏自己的输入框');

  const back = stack.dismiss('find');
  assert.notEqual(back, null, '前置自检：这一层应当还在栈上，否则下面那条断言恒真');
  assert.equal(back, '工具栏的查找按钮');
});

// ---------------------------------------------------------------------------
// 规则②：只有关掉栈顶才还焦点
// ---------------------------------------------------------------------------

test('规则②：关掉**非栈顶**时不还焦点，但那一层真的被弹掉了', () => {
  const stack = createFocusStack<string>();
  stack.capture('diff', '横幅上的「查看差异」');
  stack.capture('palette', '编辑器');

  // `DiffView` 在命令面板**下面**被关掉：焦点该留给面板，不该被抢回横幅。
  assert.equal(stack.dismiss('diff'), null, '关掉非栈顶时不许还焦点');

  // ⚠️ 上面那一句**区分不了**两种实现："真的弹掉了"与"非栈顶就原样留着"都会交回
  // `null`。要分开得看**之后**：留着的话，重新打开这一层会被规则①幂等吞掉，
  // 于是它不但拿不回自己，还会一直压着下面那层。
  stack.capture('diff', '横幅上的「查看差异」（关掉又打开的那一次）');
  assert.equal(
    stack.dismiss('diff'),
    '横幅上的「查看差异」（关掉又打开的那一次）',
    '旧的那一条应当已经随着上一次关闭被弹掉了',
  );
  assert.equal(stack.dismiss('palette'), '编辑器', '前置自检：面板是剩下的那一层');
});

test('`opener` 是 `null` 的那一层**照样占栈位** —— 否则它会白送一个栈顶给下面那层', () => {
  // `activeElementOf` 的类型就是 `HTMLElement | null`（开浮层时可能没有任何元素
  // 持有焦点），所以这一支是真实可达的。
  const stack = createFocusStack<string | null>();
  stack.capture('settings', '工具栏的设置按钮');
  stack.capture('palette', null);

  // ⚠️ 判据打在**关掉下面那层**上：把"`null` 不入栈"写成那样的话，面板不在栈里，
  // 设置就成了栈顶 —— 于是这一句会交回 `'工具栏的设置按钮'`、把焦点从**仍然盖在
  // 屏幕上**的面板手里抢走。
  assert.equal(stack.dismiss('settings'), null, '上面还盖着一层，关下面那层不许还焦点');
  assert.equal(stack.dismiss('palette'), null, '面板自己也没有 opener 可还');
});

test('叠两层（设置开着时按 `Mod+K`）：关上面还给设置里的控件，再关设置还给工具栏', () => {
  // 这是真实可达的组合：`<dialog>.showModal()` 只让文档其余部分 inert，
  // 而 `Mod+K` 的监听挂在 `window` 上，所以面板照样能叠在设置上面。
  // ⚠️ 它也是"谁是栈顶"这件事有意义的原因 —— 每个组件各持一份实现的话，
  // 两层会各自认为自己是栈顶，于是关下面那层时把焦点从上面那层手里抢走。
  const stack = createFocusStack<string>();
  stack.capture('settings', '工具栏的设置按钮');
  stack.capture('palette', '设置面板里的语言按钮');

  assert.equal(stack.dismiss('palette'), '设置面板里的语言按钮');
  assert.equal(stack.dismiss('settings'), '工具栏的设置按钮');
});

test('`dismiss` 幂等：从没开过 / 重复关都交回 `null`', () => {
  const stack = createFocusStack<string>();

  assert.equal(stack.dismiss('settings'), null, '从没开过');

  stack.capture('settings', '工具栏的设置按钮');
  assert.equal(stack.dismiss('settings'), '工具栏的设置按钮');

  // ⚠️ 重复关必须交回 `null` 而**不是**"再还一次"：`Settings` 的那段效果在
  // `open` 从 true 变 false 之后还可能因为别的依赖再跑一遍。
  assert.equal(stack.dismiss('settings'), null, '重复关不该把上一次的 opener 再交一次');
  assert.equal(stack.dismiss('settings'), null);
});

test('关掉一个**不在栈上**的层，不许动栈里别的层', () => {
  // ⚠️ 这一条防的是"`index === -1` 那个早退被顺手删掉"：`findIndex` 交回 -1，
  // 而 `splice(-1, 1)` **是合法的** —— 它删掉的是**最后一个**元素。
  //
  // 这一支真实可达：`CommandPalette` / `DiffView` / `ExportDialog` 都在
  // "不是打开状态"的那一支里无条件调 `dismiss`（那是刻意的，见 `DiffView.tsx`），
  // 而 `DiffView` 的依赖里带着 `document?.path` —— 切标签就会再跑一次。
  const stack = createFocusStack<string>();
  stack.capture('find', '工具栏的查找按钮');
  assert.equal(stack.dismiss('settings'), null, '这一层从没开过');
  assert.equal(stack.dismiss('find'), '工具栏的查找按钮', '别的层被顺手删掉了');
});

// ---------------------------------------------------------------------------
// `activeElementOf`
// ---------------------------------------------------------------------------

test('⚠️ `activeElementOf` 用 cast 不用 `instanceof HTMLElement` —— 后者在裸 Node 里当场抛', () => {
  // ⚠️ **这条前置自检就是这条用例的牙**：本仓的测试跑在裸 Node 里，那里没有
  // `HTMLElement` 这个全局构造器。哪一天它被别处装上了，这条自检会红，
  // 提醒"下面那句断言已经不再能区分两种写法了"（工作约定 4：夹具要先自检）。
  assert.equal(
    (globalThis as { readonly HTMLElement?: unknown }).HTMLElement,
    undefined,
    '本测试环境里不该有 HTMLElement —— 有的话这条用例就失去区分能力了',
  );

  const element = { focus: () => undefined };
  // 最小文档桩：`activeElementOf` 只读 `activeElement` 这一个字段。
  const doc = { activeElement: element } as unknown as Document;

  // ⚠️ 直接调用，**刻意不包 `assert.doesNotThrow`**：用 `instanceof` 的写法在这里会抛
  // `ReferenceError: HTMLElement is not defined`，那句话本身就指得很准；
  // 而包一层 `doesNotThrow` 只会多出一个可以空转的壳（工作约定 21）。
  const returned = activeElementOf(doc);
  assert.equal(returned, element, '交回的应当是同一个对象（不是它的拷贝）');

  assert.equal(activeElementOf({ activeElement: null } as unknown as Document), null);
});

// ---------------------------------------------------------------------------
// `restoreFocus`
// ---------------------------------------------------------------------------

test('`restoreFocus` 真的把焦点交过去；`null` 时**焦点不动**（判据打在"动没动"上，不是"抛没抛"）', () => {
  const fake = createFakeDom();
  const opener = fakeElement(fake, 'button');
  const other = fakeElement(fake, 'input');

  other.focus();
  assert.equal(focused(fake), other, '前置自检：焦点应当先落在别的元素上');

  restoreFocus(asHTMLElement(opener));
  assert.equal(focused(fake), opener, '焦点应当被交给 opener');

  // 反面：`null` 表示"没有该还的"，此时不许碰焦点。
  // ⚠️ 断言的是 `activeElement` **没变** —— `assert.doesNotThrow` 在这里是不够的，
  // 因为"什么都不做"与"聚焦到自己身上"都不抛。
  other.focus();
  restoreFocus(null);
  assert.equal(focused(fake), other, '`null` 时不该动焦点');
});

test('归还焦点时的 `preventScroll: true` 就写在 `focus.ts` 里（这条口径只有一处）', () => {
  const RETURN_FOCUS = /\.focus\(\s*\{\s*preventScroll:\s*true\s*\}\s*\)/;

  // 前置自检：这条正则在"该中的"与"不该中的"上分得开。
  assert.equal(RETURN_FOCUS.test('opener?.focus({ preventScroll: true });'), true);
  assert.equal(RETURN_FOCUS.test('opener?.focus();'), false);

  // 少了它，关掉一个 modal 会把页面滚回那个按钮上 —— 用户刚读到的一段正文被滚走，
  // 而屏幕上没有任何报错。
  assert.equal(RETURN_FOCUS.test(readSibling('focus.ts')), true);
});

// ---------------------------------------------------------------------------
// 五处接线
// ---------------------------------------------------------------------------

test('五处浮层各自接上了自己那一层，且不再留第二份 opener 记录', () => {
  // 表级不变量：层清单与接线表必须是同一批名字（**两个方向都核**）。
  // 漏一个，`Record` 那一步 `tsc` 就红了；多一个，这一步红。
  assert.deepEqual(
    Object.keys(WIRED_IN).sort(),
    [...FOCUS_LAYERS].sort(),
    '`FOCUS_LAYERS` 与 WIRED_IN 必须一一对应',
  );

  for (const [layer, file] of Object.entries(WIRED_IN) as readonly (readonly [FocusLayer, string])[]) {
    const source = readSibling(file);

    // 前置自检：读到的确实是那个组件的源码。路径写错时不许安静地全绿。
    assert.ok(source.includes('export function'), `${file} 看起来不是组件的源码`);

    // ⚠️ 必须走**模块级单例** `focusStack`，不是各组件自己 `createFocusStack()`。
    // 各持一份的话，规则②所依赖的"谁是栈顶"就没有答案了 —— 两层会各自认为
    // 自己是栈顶，于是关下面那层时把焦点从上面那层手里抢走（`focus.ts` 那条注释）。
    assert.ok(hasCall(source, 'focusStack.capture', layer), `${file} 里没有 focusStack.capture('${layer}')`);
    assert.ok(hasCall(source, 'focusStack.dismiss', layer), `${file} 里没有 focusStack.dismiss('${layer}')`);
    assert.ok(
      source.includes('restoreFocus('),
      `${file} 调了 dismiss 却没把结果交给 restoreFocus —— 记了账但没还`,
    );
    assert.ok(source.includes("from './focus.ts'"), `${file} 没有从 ./focus.ts 取值`);

    // ⚠️ 顺序：**先记账、再搬焦点**。反过来的话 `activeElement` 读到的就是浮层
    // 自己的控件，于是 `capture` 记下一个关掉时马上会被卸载的元素 —— 正是规则①
    // 那个坏法。这一条**别的判据都看不见**（组件里没有测试，两种写法的差别只体现
    // 在真实 WebView 里"关掉浮层之后焦点在哪"），所以这里用源码位置关系盯住它。
    const captureAt = source.indexOf(`focusStack.capture('${layer}'`);
    const focusAt = source.indexOf('.focus(');
    assert.ok(captureAt !== -1, `${file} 前置自检：应当找得到 capture 那一行`);
    assert.ok(focusAt !== -1, `${file} 前置自检：应当找得到一次 .focus(（否则下面那条恒真）`);
    assert.ok(
      captureAt < focusAt,
      `${file} 里 capture 排在了第一次 .focus( 之后 —— 记下的会是浮层自己的控件`,
    );

    // 反面：旧的写法（组件自己持一份 opener 记录）必须删干净。
    // 留着就是两份记录，而其中一份**永远不会被读到** —— 死代码，且改行为时
    // 会有人照着一份没用的东西推演出错的结论。
    assert.equal(
      /(?<![\w-])openerRef(?![\w-])/.test(source),
      false,
      `${file} 里还留着组件自己的 opener 记录`,
    );
  }
});
