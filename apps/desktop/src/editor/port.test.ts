/**
 * 渲染端口的测试 —— 守的是"**一段源码该变成什么 DOM**"。
 *
 * 分两段，界线很清楚：
 *
 * | 段 | 要 DOM 吗 | 守什么 |
 * |---|---|---|
 * | `widgetPlan` / `taskChecked` | **不要** | 该造什么（五档决策、降级、穷尽性） |
 * | `createEditorPort` | 要（`md-render` 的替身 DOM） | 怎么造（共用 `checkbox()`、句柄接到 `__cancel`、行内图不走块注册表） |
 *
 * 第一段是本文件的大头：`EditorPane` 是 React 组件而本仓没有 `.test.tsx`
 * （也没有 jsdom），所以凡是留在"怎么造"里的判断，都只能靠真机上看
 * —— 而"该造什么"搬到这里之后是**逐条可断言**的。
 *
 * ## ⚠️ 这一层最容易漏的六件事（每条都有用例）
 *
 * 1. `task` 的文本只有三个字符（`[x]`），而 `matchTaskMarker` 要一个后视空白
 *    ⇒ 直接喂进去恒 `null` ⇒ **任务列表在编辑态不显示复选框**，不报错。
 * 2. 块挂载的句柄不接到 `__cancel` 上 ⇒ `MarkdownWidget.destroy()` 退化成空实现
 *    ⇒ 图块实例 / 监听 / 定时器全泄漏，**不报错**（工作约定 21）。
 * 3. 造不出东西时返回空元素 ⇒ 那一块在编辑态是**一片空白**。
 * 4. **`image` 拿不到解析器时必须降级** —— 交一张 `src` 是相对路径的 `<img>`
 *    出去，屏幕上就是一颗**破图**，而它与"这张图真的坏了"分不开（2026-10-08）。
 * 5. **`math-inline` 建节点时必须带 `MOUNT_OPTIONS`** —— 漏了的后果不是报错，
 *    而是屏幕上多出一段**纯文本 LaTeX**（2026-10-09）。
 * 6. **块级公式（`math-block`）与围栏共用"渲染块"那一档，但真正画它的是
 *    `registry.mount()`** —— `createNode` 只给出兜底源码。少挂一次的后果与第 5 条
 *    同款（屏幕上是一段纯文本 LaTeX），只是它发生在一个**块**上（2026-10-09）。
 */

import { ensureMath } from '../reading/math.ts';
await ensureMath();

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECORATION_SCOPES, type DecorationKind } from '@markdownbuddy/md-editor';
import {
  checkbox,
  createNode,
  createRegistry,
  DEFAULT_BLOCK_METRICS,
  FALLBACK_BLOCK_NAME,
  findAll,
  makeBuiltinPlugins,
  matchTaskMarker,
  MATH_STATE_DEGRADED,
  MATH_STATE_RENDERED,
  renderDocument,
  splitBlocks,
  type Block,
  type BlockRegistry,
} from '@markdownbuddy/md-render';
import { createFakeDom, type FakeElement } from '@markdownbuddy/md-render/fake-dom';

import { MATH } from '../reading/math.ts';
import { IMAGE_WIDGET_CLASS, MATH_WIDGET_CLASS, RENDER_MODES } from './mapping.ts';
import { createEditorPort, taskChecked, widgetPlan } from './port.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 全部装饰种类。取自 `DECORATION_SCOPES` —— 它才是"种类有哪些"的真源。 */
const KINDS = Object.keys(DECORATION_SCOPES) as DecorationKind[];

/** 一段代码围栏（`text` 的真形状：带围栏行与尾换行）。 */
const CODE_FENCE = ['```js', 'const a = 1;', '```', ''].join('\n');

/** 一段图围栏。 */
const MERMAID_FENCE = ['```mermaid', 'graph TD; A-->B;', '```', ''].join('\n');

/**
 * 一张行内图片（`text` 的真形状：装饰区间的原文，含结尾换行）。
 *
 * 三个字段都选得**有区分度**：`alt` 与 `title` 都不是空串（空串时"属性丢了"
 * 与"本来就没有"分不开），`src` 是相对路径（正是要解析的那种）。
 */
const IMAGE = '![图注](figure.png "图 1")\n';

/**
 * 一段行内公式（`text` 的真形状：装饰区间的原文，**含定界符、不含换行**）。
 *
 * 刻意不用 `$x$`：内容太短时"`data-latex` 有没有过解析"与"它就是 `x`"分不开。
 * 这里用一段有区分度的内容，`data-latex` 的断言才有内容可断。
 */
const INLINE_MATH = '$E = mc^2$';

/**
 * 一段**两档渲染器都不认**的行内公式（`\notacommand` 是 KaTeX 与 MathJax 都没有的宏）。
 *
 * 用它而不是"随便造一段"是因为降级那条路**必须真的被走到**：只有全链失败时
 * `paintMath` 才写 `degraded`。实测过（探针，2026-10-09）：`\notacommand{x}` 在应用
 * 那两档下 `failures` 恰好是 `['katex', 'mathjax']`、`html === null`。
 */
const BAD_MATH = '$\\notacommand{x}$';

/**
 * 一段块级公式（`text` 的真形状：装饰区间**归一化到整行**之后的原文）。
 *
 * ⚠️ 两处形状都不是随意的，每一处都对应一条会静静失效的写法：
 *
 * * **不含尾换行** —— 块级装饰归一化到整行之后 `to` 落在闭合 `$$` 那一行的行尾，
 *   于是 `text` 是 `$$\n…\n$$` 而**不是** `$$\n…\n$$\n`。多一个换行不会报错，
 *   只会让 `renderDocument` 多出一块 ⇒ 落到"降级成源码"那一支（看起来像
 *   "块级公式在编辑态不渲染"）。
 * * **内容不是 `x`** —— 与 `INLINE_MATH` 同一条理由：太短的话
 *   "`data-latex` 有没有过解析"与"它本来就是这个"分不开。
 */
const BLOCK_MATH = '$$\nE = mc^2\n$$';

/**
 * 一段**两档渲染器都不认**的块级公式。与 `BAD_MATH` 同款（同一个 `\notacommand`），
 * 只是换成块级形态 —— 块级那条路由 `math` 插件的 `mount()` 写 `degraded`。
 */
const BAD_BLOCK_MATH = '$$\n\\notacommand{x}\n$$';

/**
 * 图片地址解析器。**只在测试里**长这样 —— 应用传的是
 * `assetUrl(src, 文档所在目录)`（`App.tsx`）。
 *
 * 前缀刻意取一个不可能与源码里任何字符撞上的串：这样"`src` 到底过没过解析器"
 * 在断言里是**看得见**的（`assert.equal(attrs.src, ...)` 与
 * `assert.notEqual(attrs.src, 'figure.png')` 两向都能写）。
 */
const ASSET_PREFIX = 'asset://localhost/';
const resolveAsset = (src: string): string => `${ASSET_PREFIX}${src}`;

/** 替身元素 → 真实元素类型（形式 cast，与 `virtual.test.ts` 同款）。 */
function asFake(element: HTMLElement): FakeElement {
  return element as unknown as FakeElement;
}

/** 一次挂载留下的记录。 */
interface Spy {
  readonly mounted: Block[];
  destroyed: number;
}

/**
 * 一张**只有间谍插件**的注册表。
 *
 * 用真的 `createRegistry` 而不是手搭一个对象：注册表的解析顺序（优先级降序、
 * 同优先级名字升序）与兜底要求都是**判据**，替身实现一份就等于绕过它们。
 * 间谍插件的 `match` 恒真、优先级最高，所以 `resolve()` 一定落到它身上。
 *
 * `withMounter: false` 用来造"这一块没有 mounter"那条路径 —— 端口必须**跳过**
 * 挂载（判据是"有没有 mounter"，不是"重不重"），而不是去调 `registry.mount()`
 * 让它抛。
 */
function spyRegistry(spy: Spy, withMounter = true): BlockRegistry {
  return createRegistry([
    {
      name: 'spy',
      priority: 100,
      match: () => true,
      ...(withMounter
        ? {
            mount: (_el: HTMLElement, context: { readonly block: Block }): { destroy: () => void } => {
              spy.mounted.push(context.block);
              return {
                destroy: (): void => {
                  spy.destroyed += 1;
                },
              };
            },
          }
        : {}),
    },
    // 兜底必须**恰好**一条（`createRegistry` 强制），这里不需要它被走到。
    { name: FALLBACK_BLOCK_NAME, priority: Number.NEGATIVE_INFINITY, match: () => false },
  ]);
}

/**
 * 一张**真的**内置注册表，但只注入公式渲染器 —— 用来验"端口把块级公式交给了
 * 真的 `math` 插件"。
 *
 * ## 为什么不直接用 `reading/blocks.ts` 的 `BLOCKS`
 *
 * 那一份还绑着高亮 Worker 池 / 图块引擎 / 灯箱 / 剪贴板。本文件要验的是
 * "块级公式那一段接线"，不是它们 —— 把它们拉进来只会让这一条用例的失败
 * 有多种原因（而"红在哪一项上"是本仓明确要守住的东西，工作约定 25）。
 *
 * ## 为什么不自己手写一个假插件
 *
 * 那就等于把"块注册表按 `data-block="math"` 认领"这条**跨包契约**换成假的，
 * 而它恰恰是这一段最容易错、且错了不报错的地方（落进兜底块的症状是
 * "块级公式在编辑态只显示源码"）。所以这里用真的 `makeBuiltinPlugins`，
 * 与 `blocks.ts` 走同一个工厂、同一份默认尺寸。
 *
 * ⚠️ **传的是 `MATH`（应用唯一那份渲染器注册表）**，而不是另建一份：与
 * `reading/math.ts` 里"用哪个 TeX 引擎"那个唯一决定同源 —— 两份的话，
 * "同一个公式阅读态画得出、编辑态画不出"要靠人肉对比才发现。
 */
const MATH_BLOCKS: BlockRegistry = createRegistry(
  makeBuiltinPlugins(DEFAULT_BLOCK_METRICS, { math: MATH }),
);

// ---------------------------------------------------------------------------
// 决策：任务标记
// ---------------------------------------------------------------------------

test('⚠️ `taskChecked`：`[x]` / `[X]` / `[ ]` 三态，认不出来交回 `null`', () => {
  assert.equal(taskChecked('[x]'), true);
  assert.equal(taskChecked('[X]'), true);
  assert.equal(taskChecked('[ ]'), false);

  // 认不出来必须交回 `null`（而不是"当成未勾选"）—— 后者会凭空造出一个
  // 用户没写过的状态：源码里明明是 `[y]`，界面上却是个空复选框。
  for (const bad of ['', '[', '[]', '[y]', '[xx]', 'x']) {
    assert.equal(taskChecked(bad), null, `${JSON.stringify(bad)} 不该被认成任务标记`);
  }

  // 反面：喂**长一点**的切片也对。匹配式锚在开头（`^`），所以整段正文
  // （阅读态那条路的形状：`[x] foo`）与裸标记（编辑态那条路：`[x]`）
  // 走的是同一条判定 —— 这正是"不写第二份正则"换来的性质。
  assert.equal(taskChecked('[x] foo'), true);
  assert.equal(taskChecked('[ ] foo'), false);
});

test('⚠️ 裸标记喂进 `matchTaskMarker` 恒得 `null` —— 这就是要补那个空格的原因', () => {
  // 这一条守的是**前提**，不是行为：如果哪天 `tasklist.ts` 的匹配式去掉了末尾那个
  // 后视空白，`taskChecked` 里补空格那一句就变成了多余的，而这条会红 —— 那时
  // 该重新想的是"任务标记的判定到底以谁为准"，不是把这条删掉。
  assert.equal(
    matchTaskMarker('[x]'),
    null,
    '`matchTaskMarker` 的入参是"列表项段落开头往后一整段"，裸标记（`[x]`）不在它的口径里',
  );
  assert.notEqual(matchTaskMarker('[x] '), null, '补一个空白之后它才是它认识的那个形状');
});

// ---------------------------------------------------------------------------
// 决策：五档
// ---------------------------------------------------------------------------

test('`task` → 复选框，勾选状态跟着源码走', () => {
  assert.deepEqual(widgetPlan({ kind: 'task', text: '[x]', showsSource: false }), {
    kind: 'checkbox',
    checked: true,
  });
  assert.deepEqual(widgetPlan({ kind: 'task', text: '[ ]', showsSource: false }), {
    kind: 'checkbox',
    checked: false,
  });
});

test('⚠️ `task` 认不出来时降级成源码，**不是**当成未勾选', () => {
  const plan = widgetPlan({ kind: 'task', text: '[y]', showsSource: false });
  assert.equal(plan.kind, 'source');
});

test('⚠️ 围栏源码被解析成**恰好一个**渲染块，且落到对的插件上', () => {
  // 落到哪个插件上是**跨包契约**（`blocks.ts` 的优先级表）：图块插件的优先级
  // 必须严格高于代码块插件，否则 ` ```mermaid ` 会渲染成代码块 —— 不报错。
  const code = widgetPlan({ kind: 'code-fence', text: CODE_FENCE, showsSource: false });
  assert.equal(code.kind, 'block');

  const graph = widgetPlan({ kind: 'graph-fence', text: MERMAID_FENCE, showsSource: false });
  assert.equal(graph.kind, 'block');
});

test('图表替换内部节点时保留编辑器部件根，卸载时取消排队和已挂载的图表', async () => {
  const fake = createFakeDom();
  let mounts = 0;
  let destroys = 0;
  const registry = createRegistry([
    {
      name: 'graph', priority: 100, match: () => true,
      mount(el) {
        assert.ok(el.parentNode);
        mounts++;
        el.parentNode.replaceChild(fake.document.createElement('figure'), el);
        return { destroy() { destroys++; } };
      },
    },
    { name: FALLBACK_BLOCK_NAME, priority: 0, match: () => false },
  ]);
  const port = createEditorPort(fake.document, registry);
  const input = { kind: 'graph-fence', text: MERMAID_FENCE, showsSource: false } as const;
  const create = () => port.create(input) as HTMLElement & { __cancel(): void };
  const mounted = create();
  const removed = create();
  removed.__cancel();
  await Promise.resolve();
  assert.equal(mounts, 1);
  const figure = asFake(mounted).firstChild;
  assert.ok(figure?.kind === 'element');
  assert.equal(figure.tagName, 'FIGURE');
  mounted.__cancel();
  assert.equal(destroys, 1);
});

test('⚠️ 块级公式走**同一个渲染块档**，块坐标是 `div[data-block="math"]`', () => {
  // 与围栏共用一档是**设计**（`port.ts` 那个分支的注）：三者在端口这一层要做的事
  // 逐字相同，差别只在渲染树节点长什么样 —— 而那已经是数据了。
  const plan = widgetPlan({ kind: 'math-block', text: BLOCK_MATH, showsSource: false });
  assert.equal(plan.kind, 'block');
  if (plan.kind !== 'block') {
    return; // 上一句已经红了；这里只是为了收窄类型。
  }

  const node = plan.block.node;
  assert.ok(node.kind === 'element', '块级公式在渲染树里该是一个元素（不是裸文本）');
  assert.equal(node.tag, 'div');
  // ⚠️ 这一条是**跨包契约**：块注册表按 `data-block` 的值认领（`md-render` 的
  // `blocks.ts`）。写错一个字母的症状不是报错，而是它落进**兜底块** ——
  // 编辑态只剩一段源码，看起来像"本批的块级公式没做完"。
  assert.equal(node.attrs['data-block'], 'math');
  // 源码文本必须留在节点上：`math` 插件在 `mount()` 时才靠它去问渲染器。
  assert.equal(node.attrs['data-latex'], 'E = mc^2');
});

test('⚠️ 块级公式：文本解析出**多于一块**时同样降级成源码', () => {
  // 与围栏那条同一条防御。块级公式按定义就是一个块（`mathBlockRule` 见到空行
  // 整体放弃），所以多于一块意味着 `text` 不是一段公式 —— 装饰区间算错了，
  // 或者上游换了口径。降级成源码是唯一不吞内容的落点。
  const twoBlocks = `${BLOCK_MATH}\n\n第二个段落。\n`;
  assert.equal(
    splitBlocks(renderDocument(twoBlocks).nodes).length,
    2,
    '前置自检：这段该解析出两块',
  );

  assert.equal(
    widgetPlan({ kind: 'math-block', text: twoBlocks, showsSource: false }).kind,
    'source',
  );
  assert.equal(widgetPlan({ kind: 'math-block', text: '', showsSource: false }).kind, 'source');
});

// ---------------------------------------------------------------------------
// 决策：行内图片
// ---------------------------------------------------------------------------

test('⚠️ `image`：拿到解析器时交回一个 `<img>` 节点，`src` 是**解析后**的地址', () => {
  const plan = widgetPlan({
    kind: 'image',
    text: IMAGE,
    showsSource: false,
    resolveImage: resolveAsset,
  });

  assert.equal(plan.kind, 'image');
  if (plan.kind !== 'image') {
    return; // 上一句已经红了；这个 return 只是为了让下面几行能类型收窄。
  }

  assert.equal(plan.node.tag, 'img');
  assert.equal(plan.node.attrs.src, `${ASSET_PREFIX}figure.png`, '`src` 必须过解析器');
  // 反面：交回**原样**的相对路径就等于编辑态一张破图 —— 而"破图"与
  // "这张图真的坏了"在用户眼里分不开，所以这一句要单独说。
  assert.notEqual(plan.node.attrs.src, 'figure.png');
  assert.equal(plan.node.attrs.alt, '图注');
  assert.equal(plan.node.attrs.class, IMAGE_WIDGET_CLASS, '样式钩子必须挂在节点上');
});

test('⚠️ `image` 没有解析器时降级成源码，**不是**一张一定加载不出来的 `<img>`', () => {
  assert.equal(widgetPlan({ kind: 'image', text: IMAGE, showsSource: false }).kind, 'source');

  // ⚠️ 前置自检：**同一段文本**给了解析器时必须是 `image`。
  // 少了它，上面那一句在"`image` 这一档根本没实现"的世界里照样绿 —— 而
  // "降级成源码"与"压根不会渲染"是两件完全不同的事。
  assert.equal(
    widgetPlan({ kind: 'image', text: IMAGE, showsSource: false, resolveImage: resolveAsset })
      .kind,
    'image',
  );
});

test('⚠️ `image`：认不出恰好一个 `img` 就降级；空地址**刻意不额外判**', () => {
  const base = { kind: 'image' as const, showsSource: false, resolveImage: resolveAsset };

  // 一段文字 —— 一个 `img` 都没有。
  assert.equal(widgetPlan({ ...base, text: '就是一段文字\n' }).kind, 'source');

  // 两个 `img`：一个 widget 只有一个 DOM 根（与围栏那条同理）。
  const two = '![a](x.png) ![b](y.png)\n';
  assert.equal(
    findAll(renderDocument(two).nodes, (node) => node.tag === 'img').length,
    2,
    '前置自检：这一段该解析出两个 img',
  );
  assert.equal(widgetPlan({ ...base, text: two }).kind, 'source');

  // ⚠️ **空地址照样画**（`![]()`）。实测 `renderDocument('![]()')` 交回的就是
  // 一个 `src` 为空的 `img`，而**阅读态画的就是它** —— 编辑态在这里多判一次，
  // 换来的不是"少一张破图"，而是"同一段源码在两种模式下产出不同的树"。
  // 要改这条之前，先回答"阅读态那边也判吗"。
  //
  // ⚠️ 这一句必须用**恒等**解析器才抓得住"多判一条空 `src`"那种写法：换成上面
  // 那个加前缀的 `resolveAsset`，`src` 会变成 `asset://localhost/` —— 于是
  // "`src` 是不是空串"这个条件**永远不成立**，这一句就成了摆设（突变验证
  // 第一轮就是这么红出来的：那条突变 17 处里唯一没被抓住的一处）。
  // 恒等解析器不是凑数：应用里的 `assetUrl` 在拿不到 Tauri 转换函数时
  // **就是原样交回**（`ipc/index.test.ts` 钉着这一支）。
  assert.equal(
    widgetPlan({
      kind: 'image',
      text: '![]()\n',
      showsSource: false,
      resolveImage: (src: string): string => src,
    }).kind,
    'image',
  );
});

// ---------------------------------------------------------------------------
// 决策：行内公式
// ---------------------------------------------------------------------------

test('⚠️ `math-inline`：整段源码就是一段公式时交回那个节点，`data-math` 与类名都在', () => {
  const plan = widgetPlan({ kind: 'math-inline', text: INLINE_MATH, showsSource: false });

  assert.equal(plan.kind, 'math');
  if (plan.kind !== 'math') {
    return; // 上一句已经红了；这个 return 只是为了让下面几行能类型收窄。
  }

  assert.equal(plan.node.tag, 'span');
  assert.equal(plan.node.attrs['data-math'], 'inline', '这一档要的**就是**行内公式节点');
  assert.equal(plan.node.attrs['data-latex'], 'E = mc^2', '`data-latex` 必须是**解开定界符之后**的内容');
  assert.equal(plan.node.attrs.class, MATH_WIDGET_CLASS, '样式钩子必须挂在节点上');
});

test('⚠️ `math-inline`：公式只是整段**一部分**时降级 —— 只挂那个 `span` 会把兄弟文本吃掉', () => {
  // ⚠️ 这条是**判据的形状**本身。`image` 那一档数"恰好一个 `img`"就够，
  // 公式不行：`$a$$b$` 在渲染树里也**恰好**有一个行内公式节点，但它是
  // `p > [span("a"), text("$b$")]` —— 只把 `span` 挂上去，`$b$` 那三个字符
  // 就**没了**，而且不报错。（真实现今天不会给出这种区间：`findInlineMath`
  // 在 `$a$$b$` 上给的是**两条**相邻区间。但端口把"不丢内容"押在另一个模块上
  // 是不划算的 —— 所以这里问的是**整棵树的形状**。）
  const two = '$a$$b$';
  const tree = renderDocument(two).nodes;
  assert.equal(
    findAll(tree, (node) => node.attrs['data-math'] === 'inline').length,
    1,
    '前置自检：这一段渲染树里**确实只有**一个行内公式节点（所以"数节点"那种判据抓不住）',
  );
  const paragraph = tree[0];
  assert.ok(paragraph !== undefined && paragraph.kind === 'element');
  assert.equal(
    paragraph.children.length,
    2,
    '前置自检：它有一个兄弟文本节点 —— 那条判据的全部意义就在这',
  );

  assert.equal(widgetPlan({ kind: 'math-inline', text: two, showsSource: false }).kind, 'source');
});

test('⚠️ `math-inline`：不是"一段公式"的一律降级（块级 `$$…$$` 与 alt 里的 `$x$` 都在内）', () => {
  const base = { kind: 'math-inline' as const, showsSource: false };

  for (const [label, text] of [
    ['普通段落', '就是一段文字。\n'],
    ['空文本', ''],
    // 块级公式在渲染树里是 `div[data-block="math"][data-math="display"]` ——
    // 它**不是** `MATH_INLINE_VALUE`，所以这一档认不出来。⚠️ 那不是缺口：
    // 它归 `math-block` 那一档（见上面「块级公式走同一个渲染块档」那条），
    // 而**两档的产出区间在 `md-editor` 那一侧是不相交的**（行内那条扫描器
    // 不认 `$$`，块级那条只看行首 `$$`）—— 这一句钉的是"别在这里顺手把手伸过去"。
    ['块级公式', '$$\n\\int_0^1 x^2\\,dx\n$$\n'],
    // 图片 alt 里的 `$x$`：渲染树里被压成纯文本，**没有**行内公式节点（探针实测）。
    // 这一条与 `md-editor` 的 `MATH_BLOCKED_NODES` 里 `Image` 那一行是同一件事的两端。
    ['图片 alt 里的公式', '![$x$](a.png)\n'],
  ] as const) {
    assert.equal(
      widgetPlan({ ...base, text }).kind,
      'source',
      `${label} 被当成了一个行内公式 widget`,
    );
  }

  // 对照：同一份 `kind` 喂**真**公式时必须是 `math` —— 否则上面那一圈是空操作。
  assert.equal(widgetPlan({ ...base, text: INLINE_MATH }).kind, 'math');
});

test('⚠️ `text` 解析出多于一块时降级成源码（一个 widget 只有一个 DOM 根）', () => {
  // 真围栏按定义就是一个块，所以这是**防御**：`text` 不是一段围栏时（装饰区间
  // 算错了、上游换了口径），把三块塞进一个 widget 是不可能的。降级成源码是
  // 唯一不会更坏的落点 —— 它至少把内容显示出来了。
  const twoBlocks = ['```js', 'x', '```', '', '第二个段落。', ''].join('\n');
  assert.equal(splitBlocks(renderDocument(twoBlocks).nodes).length, 2, '前置自检：这段该解析出两块');

  assert.equal(widgetPlan({ kind: 'code-fence', text: twoBlocks, showsSource: false }).kind, 'source');
  // 空的也一样（`renderDocument('')` 一个节点都没有）。
  assert.equal(widgetPlan({ kind: 'code-fence', text: '', showsSource: false }).kind, 'source');
});

test('⚠️ `showsSource` 一律走源码档（今天没有生产者）', () => {
  // `livePreview.ts` 恒传 `false`；T9c 的表格 widget 是第一个生产者，届时
  // "显源码"对表格的含义要重新确认一次（大概是"显示可编辑表单"而不是源码）。
  for (const kind of KINDS) {
    const plan = widgetPlan({ kind, text: CODE_FENCE, showsSource: true });
    assert.equal(plan.kind, 'source', `${kind} 在 showsSource 下该显源码`);
  }
});

test('⚠️ 穷尽性：非源码档只可能出现在 `RENDER_MODES` 说是 `widget` 的那几种上', () => {
  // 这条把 `mapping.ts` 的形态表与端口**对上**：形态表说 `line` / `mark` / `hide`
  // 的种类，端口那边不可能给出 DOM（那三种根本不该走到 `WidgetPort`）。
  // 分叉的症状是"某一类构造在编辑态被整段替换成别的东西"，而形态表那边看不出来。
  const widgetKinds = KINDS.filter((kind) => RENDER_MODES[kind] === 'widget');
  assert.deepEqual(
    widgetKinds.slice().sort(),
    ['code-fence', 'graph-fence', 'image', 'math-block', 'math-inline', 'task'],
    '形态表里 widget 形态的种类变了 —— 端口的穷尽性要跟着重新想',
  );

  for (const kind of KINDS) {
    const plan = widgetPlan({ kind, text: CODE_FENCE, showsSource: false });
    // 判据与 `port.ts` 那一支**同形**（三个 `block-replace` 的种类）；`math-block`
    // 在这里喂的是**围栏文本**，它照样走 block 档 —— 端口不做第二次种类判定
    // （下面那条用例专门钉这件事）。真正"围栏文本喂给块级公式"的降级路径
    // 是**解析层**的事：`splitBlocks` 数出恰好一块 ⇒ 照挂。
    const expected =
      kind === 'code-fence' || kind === 'graph-fence' || kind === 'math-block'
        ? 'block'
        : 'source';
    assert.equal(plan.kind, expected, `${kind}（形态 ${RENDER_MODES[kind]}）的档位不对`);
  }
  // ⚠️ `image` 与 `math-inline` 在这一轮里**恒判** `source`（围栏文本里既没有
  // `img` 也没有公式），所以这两档不是被这条用例守着的 —— 它们各由自己那几条
  // 夹具守（见上面两节）。写出来免得下一个人以为这里的 `source` 就是
  // "图片 / 公式在编辑态不渲染"的证据。
});

test('⚠️ `widgetPlan` **不**检查 `kind` 与 `text` 配不配 —— 那是调用方的责任', () => {
  // 值得写成断言：种类的判定在**装饰计划**那一层（`md-editor` 的 `plan.ts` 问
  // 语法树），端口只负责"给定种类，造什么"。端口再判一次就是第二份口径，
  // 而两份口径会一起错。
  // 所以喂一个说不通的组合（`code-fence` 配一段普通文本）时，端口照旧当围栏渲染。
  const plan = widgetPlan({ kind: 'code-fence', text: '就是一个段落。\n', showsSource: false });
  assert.equal(plan.kind, 'block', '端口不该在这里做第二次种类判定');
  assert.equal(
    widgetPlan({ kind: 'task', text: CODE_FENCE, showsSource: false }).kind,
    'source',
    '反过来：围栏文本喂给 task，`taskChecked` 认不出来 ⇒ 源码档',
  );
});

// ---------------------------------------------------------------------------
// 组装：要 DOM
// ---------------------------------------------------------------------------

test('⚠️ `task` 造的复选框与阅读态是**同一个** `checkbox()` 节点（属性表只有一份）', () => {
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, spyRegistry({ mounted: [], destroyed: 0 }));

  const dom = asFake(port.create({ kind: 'task', text: '[x]', showsSource: false }));

  assert.equal(dom.tagName, 'INPUT');
  // 逐项对上 `checkbox(true)` 的产物 —— 包括 `checked` / `disabled` / `type`
  // 的**插入顺序**（那个顺序是逐字节比对 GFM 规范用的，不能在这里另写一份）。
  assert.deepEqual(dom.attrs, checkbox(true).attrs);

  const unchecked = asFake(port.create({ kind: 'task', text: '[ ]', showsSource: false }));
  assert.deepEqual(unchecked.attrs, checkbox(false).attrs);
});

test('⚠️ 围栏走 `createNode` + `registry.mount`，并把句柄接到 `__cancel` 上', () => {
  const fake = createFakeDom();
  const spy: Spy = { mounted: [], destroyed: 0 };
  const port = createEditorPort(fake.document, spyRegistry(spy));

  const dom = port.create({ kind: 'code-fence', text: CODE_FENCE, showsSource: false });
  const element = asFake(dom);

  assert.equal(spy.mounted.length, 1, '这一块该被挂一次');
  assert.equal(spy.destroyed, 0, '还没人清理');

  // ⚠️ 这一句是整条用例的重点：`MarkdownWidget.destroy()` 的**全部职责**就是调它。
  // 不接的话 `destroy()` 退化成空实现，而症状是内存泄漏 —— **不报错**。
  const cancel = (element as unknown as { __cancel?: () => void }).__cancel;
  assert.equal(typeof cancel, 'function', '端口必须往 DOM 上挂 __cancel，否则 destroy 是空实现');
  cancel?.();
  assert.equal(spy.destroyed, 1, '__cancel 该把块句柄 destroy 掉');
});

test('⚠️ 块级公式走 `createNode` + `registry.mount`，公式真的被 `math` 插件画出来', () => {
  // 这条守的是"块级公式这一档**接对了**"。它与行内那一档的差别很具体：
  // 行内公式在建树时就画完（`MOUNT_OPTIONS` → `paintMath`），块级公式**不是** ——
  // `createNode` 只挂上兜底源码，真正画它的是 `registry.mount()`。
  // 少了那一步的症状不是报错，而是屏幕上多出一段**纯文本 LaTeX**。
  //
  // 用**真的**内置注册表（只注入公式渲染器）而不是间谍：这一段要验的正是
  // "块注册表按 `data-block="math"` 认领 → `math` 插件 → 渲染器"这条链，
  // 换成替身就等于把这条跨包契约换成假的。
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, MATH_BLOCKS);

  const element = asFake(port.create({ kind: 'math-block', text: BLOCK_MATH, showsSource: false }));

  // ① 元素还是渲染树建出来的那个：`div[data-block="math"]`，属性一个不少。
  assert.equal(element.tagName, 'DIV');
  assert.equal(element.attrs['data-block'], 'math');
  assert.equal(element.attrs['data-latex'], 'E = mc^2', 'data-latex 要留着 —— 增量更新靠它重读源码');

  // ② 状态是 `rendered`，且真的写进了 KaTeX 产物。
  //    ⚠️ 只断 `rendered` 不够：那个属性是 `paintMath` 自己写的，写完之后
  //    什么都不塞也可以写 `rendered`。所以连"元素里真的有 KaTeX 的 DOM"一起断。
  assert.equal(element.attrs['data-math-state'], MATH_STATE_RENDERED);
  assert.match(element.innerHTML ?? '', /class="katex"/, '块级公式没有真的画出来');
});

test('⚠️ 两端全链失败时，块级公式那个元素带 `degraded` —— 编辑态那条降级样式才**打得到**', () => {
  // 与行内那条同款（见上面 §`math-inline` 那一条），守的是 `app.css` 里
  // `.cm-editor [data-block='math'][data-math-state='degraded']` 的**链末端**。
  // CSS 侧的用例只能证明"那段文本在文件里"，它证明不了端口真会产出这个属性组合 ——
  // 而这条链断掉的症状是典型的静默：公式没渲染出来、屏幕上是一段 LaTeX，
  // 却**没有**那条告警底色（"渲染失败"与"它本来就长这样"分不开）。
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, MATH_BLOCKS);

  const element = asFake(
    port.create({ kind: 'math-block', text: BAD_BLOCK_MATH, showsSource: false }),
  );

  assert.equal(element.attrs['data-block'], 'math', '选择器要 `data-block` 与 `data-math-state` **同时**命中');
  assert.equal(element.attrs['data-math-state'], MATH_STATE_DEGRADED);
  // 降级时写回的是**源码**（`paintMath` 的纪律：必须主动写回，否则 `update()`
  // 路径上用户看到的是上一次的旧产物）。这里连"没有 `$$` 定界符"一起钉住 ——
  // 渲染器拿到的是公式体，不是整段。
  assert.equal(element.textContent, '\\notacommand{x}', '降级要显示**源码**，而不是空白');
  assert.equal(element.innerHTML, null, '降级不该走 HTML 注入那条路');
});

test('⚠️ 没有 mounter 的块**不调** `mount`，也不留 `__cancel`', () => {
  // 判据是"有没有 mounter"，**不是**"重不重"（`isHeavy`）。拿 `isHeavy` 筛会抛
  // "还没有 mounter"这种看起来像 bug 的配置错误，而且出现在合法文档上。
  const fake = createFakeDom();
  const spy: Spy = { mounted: [], destroyed: 0 };
  const port = createEditorPort(fake.document, spyRegistry(spy, false));

  const element = asFake(port.create({ kind: 'code-fence', text: CODE_FENCE, showsSource: false }));

  assert.deepEqual(spy.mounted, []);
  assert.equal(
    (element as unknown as { __cancel?: () => void }).__cancel,
    undefined,
    '没挂过就不该有句柄 —— 留一个空 __cancel 会让 destroy 看起来实现了',
  );
  // 但元素本身还是造出来了（源码可读），不是空白。
  assert.ok(element.children.length > 0 || element.textContent !== null, '不该返回一个空元素');
});

test('降级档造出来的是 `pre`（块）/ `span`（行内），内容就是源码原文', () => {
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, spyRegistry({ mounted: [], destroyed: 0 }));

  // 块级：`code-fence` 的 `showsSource`。
  const block = asFake(port.create({ kind: 'code-fence', text: CODE_FENCE, showsSource: true }));
  assert.equal(block.tagName, 'PRE');
  assert.equal(block.textContent, CODE_FENCE, '降级要**原样**显示源码，不做任何加工');

  // 行内：`task` 认不出来时。行内不能用块元素（塞进一行会撑坏版式）。
  const inline = asFake(port.create({ kind: 'task', text: '[y]', showsSource: false }));
  assert.equal(inline.tagName, 'SPAN');
  assert.equal(inline.textContent, '[y]');

  // 行内：公式读不出来时（这里拿一段普通文本喂给 `math-inline`）。
  // ⚠️ 这一句守的是"新加的**行内**种类别落进 `pre`"—— 判据是 `decorationScopeOf`
  // 报的是不是 `inline`（`port.ts` 里那一行），写错时症状是"源码把整行撑断"。
  const math = asFake(
    port.create({ kind: 'math-inline', text: '就是一段文字。\n', showsSource: false }),
  );
  assert.equal(math.tagName, 'SPAN');
  assert.equal(math.textContent, '就是一段文字。\n');
});

test('⚠️ `image` 造出来的是 `<img>`（不是 `<span>` / `<pre>`），属性与渲染树逐项一致', () => {
  const fake = createFakeDom();
  const port = createEditorPort(
    fake.document,
    spyRegistry({ mounted: [], destroyed: 0 }),
    resolveAsset,
  );

  const dom = asFake(port.create({ kind: 'image', text: IMAGE, showsSource: false }));

  assert.equal(dom.tagName, 'IMG');
  // 逐项对上面 `widgetPlan` 给出的那条决策 —— 这一句守的是"决策真的落到了 DOM 上"，
  // 而那两句之间隔着 `createNode`（属性名与插入顺序都是它的事）。
  assert.equal(dom.attrs.src, `${ASSET_PREFIX}figure.png`);
  assert.equal(dom.attrs.alt, '图注');
  assert.equal(dom.attrs.class, IMAGE_WIDGET_CLASS);
  // 行内图**不该**被挂进块注册表：它没有 mounter 可调，也不该有 `__cancel`
  // （`destroy()` 那一路只认块句柄）。
  assert.equal(
    (dom as unknown as { __cancel?: () => void }).__cancel,
    undefined,
    '行内 widget 不经过块注册表，不该留块句柄',
  );
});

test('⚠️ `image` 降级时走**行内**那个元素（`<span>`）—— 块元素插在一行中间会把后面的字挤下去', () => {
  const fake = createFakeDom();
  // ⚠️ 这里**不给**解析器：那条路才是降级（给了就变成 `<img>` 了）。
  const port = createEditorPort(fake.document, spyRegistry({ mounted: [], destroyed: 0 }));

  const dom = asFake(port.create({ kind: 'image', text: IMAGE, showsSource: false }));

  assert.equal(dom.tagName, 'SPAN');
  assert.equal(dom.textContent, IMAGE, '降级要**原样**显示源码，不做任何加工');
});

test('⚠️ `math-inline` 走 `createNode` + `MOUNT_OPTIONS`，公式在**建树时**就画好了', () => {
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, spyRegistry({ mounted: [], destroyed: 0 }));

  const dom = asFake(port.create({ kind: 'math-inline', text: INLINE_MATH, showsSource: false }));

  assert.equal(dom.tagName, 'SPAN');
  assert.equal(dom.attrs.class, MATH_WIDGET_CLASS);
  assert.equal(dom.attrs['data-math'], 'inline');
  // ⚠️ 这一句是整条用例的重点：`data-math-state` / `innerHTML` 只有**真的调过**
  // `paintMath` 才会有，而 `paintMath` 只在 `MountOptions.math` 传进来时才会被调
  // —— 所以它**就是**"端口把那第三个参数带上了"的判据。少了它，屏幕上是一段
  // 纯文本 LaTeX，而"公式没渲染"与"它本来就长这样"分不开。
  assert.equal(
    dom.attrs['data-math-state'],
    MATH_STATE_RENDERED,
    '公式没被渲染 —— 端口建节点时漏了 `MOUNT_OPTIONS`',
  );
  assert.notEqual(dom.innerHTML, null, 'KaTeX 的产物没写进元素 —— 上游换渲染器了？');
  // 行内 widget 不该被挂进块注册表（理由与 `image` 那条相同）：它没有 mounter
  // 可调，也不该留块句柄 —— `MarkdownWidget.destroy()` 那一路只认块句柄。
  assert.equal(
    (dom as unknown as { __cancel?: () => void }).__cancel,
    undefined,
    '行内 widget 不经过块注册表，不该留块句柄',
  );
});

test('⚠️ 反例：同一棵渲染树节点**不带** `MOUNT_OPTIONS` 建出来，就是一段纯文本 LaTeX', () => {
  // 把上面那句"漏了就静默"当场演示出来：`createNode(node, doc)` 少了第三个参数，
  // 元素里就只剩渲染树的**兜底文本**（`data-latex` 那段），没有任何报错。
  // 这两条**成对**才有意义 —— 只有上面那条的话，"`data-math-state` 是 `rendered`"
  // 也可能来自别的地方（比如渲染树自己带的属性）。
  const fake = createFakeDom();
  const plan = widgetPlan({ kind: 'math-inline', text: INLINE_MATH, showsSource: false });
  assert.equal(plan.kind, 'math');
  if (plan.kind !== 'math') {
    return;
  }

  const bare = asFake(createNode(plan.node, fake.document) as unknown as HTMLElement);
  assert.equal(bare.attrs['data-math-state'], undefined, '没传 options 时不该有渲染状态');
  assert.equal(bare.innerHTML, null, '没传 options 时不该写 HTML');
  assert.equal(
    bare.children.length,
    1,
    '兜底文本那个子节点会照常挂上 —— 这就是"屏幕上是一段纯文本 LaTeX"的形状',
  );
});

test('⚠️ 两端全链失败时，端口交出的元素带 `degraded` —— 编辑态那条降级样式才**打得到**', () => {
  // 这条守的是 `app.css` 里那条规则的**链末端**。CSS 侧的用例只能证明
  // 「`.cm-md-math-widget[data-math-state='degraded']` 那段文本在文件里」，
  // 它证明不了**端口真会产出**这个属性组合 —— 两句话之间隔着
  // `MOUNT_OPTIONS` → `paintMath` → `setAttribute` 三跳。
  // 而这条链断掉的症状是典型的静默：公式没渲染出来、screen 上是一段 LaTeX，
  // 却**没有**那条告警底色（"渲染失败"与"它本来就长这样"分不开）。
  const fake = createFakeDom();
  const port = createEditorPort(fake.document, spyRegistry({ mounted: [], destroyed: 0 }));

  const dom = asFake(port.create({ kind: 'math-inline', text: BAD_MATH, showsSource: false }));

  // 两个条件必须挂在**同一个元素**上：CSS 里那条选择器要的是
  // `.cm-md-math-widget` 与 `[data-math-state='degraded']` **同时**命中。
  assert.equal(dom.attrs.class, MATH_WIDGET_CLASS, '类名丢了 —— 选择器只命中一半，样式照样不生效');
  assert.equal(dom.attrs['data-math-state'], MATH_STATE_DEGRADED);
  assert.equal(dom.tagName, 'SPAN', '行内公式降级后也必须是行内元素');
  // 降级时写回的是**源码**（`paintMath` 的纪律：必须主动写回，否则 `update()` 路径
  // 上用户看到的是上一次的旧产物）。这里连"没有定界符"一起钉住 —— 渲染器拿到的
  // 是公式体，不是 `$…$` 整段。
  assert.equal(dom.textContent, '\\notacommand{x}', '降级要显示**源码**，而不是空白');
  assert.equal(dom.innerHTML, null, '降级不该走 HTML 注入那条路');
});

test('`widgetPlan` 交回的对象是**可辨识**的：五档互斥、没有"兼有"', () => {
  // 用可辨识联合而不是"几个可选字段"就是为了这一条：后者允许
  // "既是复选框又是渲染块"这种说不通的状态存在，而它在类型层就挡住了。
  const plans = [
    widgetPlan({ kind: 'task', text: '[x]', showsSource: false }),
    widgetPlan({ kind: 'image', text: IMAGE, showsSource: false, resolveImage: resolveAsset }),
    widgetPlan({ kind: 'math-inline', text: INLINE_MATH, showsSource: false }),
    widgetPlan({ kind: 'code-fence', text: CODE_FENCE, showsSource: false }),
    widgetPlan({ kind: 'code-fence', text: CODE_FENCE, showsSource: true }),
  ];
  assert.deepEqual(
    plans.map((plan) => plan.kind),
    ['checkbox', 'image', 'math', 'block', 'source'],
  );
});
