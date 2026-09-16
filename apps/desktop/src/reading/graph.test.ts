/**
 * 图块接线的测试 —— 守的是"**接了，而且真的生效**"。
 *
 * 这一层最容易出的静默故障是"注册表里加了 `graph: GRAPH`，但 `match` 判据分叉，
 * 于是 ```mermaid 照旧被当代码块高亮"。那种状态下**每一道门禁都是绿的**：
 * 代码块本来就能渲染 mermaid 源码，看起来完全正常，只是永远不出图。
 *
 * 所以这里断言的是**解析结果**（谁被选出来），不是"我们传了个对象进去"。
 *
 * ## 三组用例各自的静默故障
 *
 * | 这一组 | 漏了它会长什么样 |
 * |---|---|
 * | 接线（谁认领 ```mermaid） | 图永远不出，代码块照旧高亮 —— 全绿 |
 * | `parseSvg`（第八条边界） | 解析失败被当成渲染结果挂上去：一块空白，而 `data-graph-state` 写着 `rendered` |
 * | `GRAPH_RUNTIME` / `GRAPH` | 换主题后还是旧配色（缓存键缺一维）；换字号时全篇的图重渲染一遍 |
 * | `resolveGraphTheme` | "跟随系统"的用户拿到反的主题，而属性、令牌、媒体查询三处各自都"对" |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { element, text, type RenderNode } from '@markdownbuddy/md-render';

import { BLOCKS } from './blocks.ts';
import {
  createGraphRuntime,
  GRAPH,
  GRAPH_RUNTIME,
  parseSvg,
  resolveGraphTheme,
  watchGraphTheme,
} from './graph.ts';
import { removeGlobal, stubDomParser, stubMatchMedia, stubMutationObserver } from './test-globals.ts';

/** 造一个 ```mermaid 围栏产出的块（形状与 `render.ts` 一致）。 */
function mermaidNode(language = 'mermaid'): RenderNode {
  return element('pre', { 'data-block': 'code' }, [
    element('code', { 'data-language': language, class: `language-${language}` }, [
      text('graph TD\n  A --> B\n'),
    ]),
  ]);
}

const blockOf = (node: RenderNode) => ({ id: 'b0', index: 0, node });

// ---------------------------------------------------------------------------
// 接线通了
// ---------------------------------------------------------------------------

test('BLOCKS 里图块插件在，且 ```mermaid 被它认领（不是被当代码块）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode())).name, 'graph');
});

test('```mmd 这个别名也认（归一化只有一份真源）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode('mmd'))).name, 'graph');
});

test('普通代码块仍然归代码块插件（图块插件不越界）', () => {
  assert.equal(BLOCKS.resolve(blockOf(mermaidNode('js'))).name, 'code');
});

test('图块是 isHeavy —— 这是"延迟挂载"声明（§4.2）', () => {
  assert.equal(BLOCKS.isHeavy(blockOf(mermaidNode())), true);
});

// ---------------------------------------------------------------------------
// parseSvg（第八条边界的真实现）
// ---------------------------------------------------------------------------

/** 一个最小的"文档"桩：只实现 `importNode`。 */
const docStub = (imported: unknown) =>
  ({ importNode: () => imported }) as unknown as Document;

test('parseSvg：解析失败（文档里带 parsererror）返回 null', () => {
  // ⚠️ 这是**最重要**的一条：`parseFromString` 解析失败时**不抛异常**，
  // 交回的是一个含 `<parsererror>` 的文档。不判的话它会被当成"渲染结果"挂上去，
  // 用户看到一块空白，而 `data-graph-state` 写着 `rendered` —— 红线 11 同款陷阱。
  const parser = stubDomParser(() => ({
    getElementsByTagName: () => [{}],
    documentElement: { tagName: 'svg' },
  }));
  try {
    assert.equal(parseSvg('<svg', docStub('不该被用到')), null);
  } finally {
    parser.restore();
  }
});

test('parseSvg：根节点不是 svg 也返回 null', () => {
  const parser = stubDomParser(() => ({
    getElementsByTagName: () => [],
    documentElement: { tagName: 'html' },
  }));
  try {
    assert.equal(parseSvg('<html></html>', docStub('不该被用到')), null);
  } finally {
    parser.restore();
  }
});

test('parseSvg：正常时走 importNode（不是直接 append 别的文档的节点）', () => {
  const root = { tagName: 'svg' };
  const imported = { kind: 'imported' };
  let received: unknown = null;
  const parser = stubDomParser(() => ({ getElementsByTagName: () => [], documentElement: root }));
  try {
    const doc = {
      importNode: (node: unknown, deep: unknown) => {
        received = { node, deep };
        return imported;
      },
    } as unknown as Document;

    assert.equal(parseSvg('<svg/>', doc), imported);
    // `importNode(node, true)` 的第二参必须是 `true`（深拷贝）——
    // 浅拷贝的话 SVG 子树是空的，图上什么都没有。
    assert.deepEqual(received, { node: root, deep: true });
  } finally {
    parser.restore();
  }
});

// ---------------------------------------------------------------------------
// GRAPH_RUNTIME：缓存 / 主题 / 重画登记表
// ---------------------------------------------------------------------------

test('createGraphRuntime：初值就是给的那个主题', () => {
  assert.equal(createGraphRuntime().theme(), 'light');
  assert.equal(createGraphRuntime('dark').theme(), 'dark');
});

test('setTheme：换值时返回 `true` 并落下新值', () => {
  const runtime = createGraphRuntime('light');
  assert.equal(runtime.setTheme('dark'), true);
  assert.equal(runtime.theme(), 'dark');
});

test('setTheme：同值时返回 `false`，且**不**重画、**不**清缓存', () => {
  // 这条是 `DocumentBody` 那个观察器的判据：它同时盯着 `<html>` 的 `style`
  // （字号变化），所以"主题没变"是绝大多数情况。而"没变也走一遍重画"的症状是
  // 每次改字号全篇的图都重渲染一遍 —— 没有报错，只是慢，且慢得很难归因。
  const runtime = createGraphRuntime('light');
  let redraws = 0;
  runtime.registerRedraw(() => {
    redraws += 1;
  });
  runtime.cache.set('k', '<svg/>');
  assert.equal(runtime.cache.size, 1, '前置没造出来：缓存里该有一条');

  assert.equal(runtime.setTheme('light'), false);

  assert.equal(redraws, 0, '同值也重画了');
  assert.equal(runtime.cache.size, 1, '同值也把缓存清了');
});

test('setTheme：真换主题时清掉旧缓存（旧条目按旧主题的键存的，再也命中不了）', () => {
  const runtime = createGraphRuntime('light');
  runtime.cache.set('k', '<svg/>');
  assert.equal(runtime.cache.size, 1, '前置没造出来：缓存里该有一条');

  runtime.setTheme('dark');

  assert.equal(runtime.cache.size, 0, '旧条目留着只是占内存，而且掩盖了"缓存没被清"这件事');
});

test('setTheme：逐个重画**已经挂着**的图，每块恰好一次', () => {
  // mermaid 把颜色**内联**在 SVG 里，换 CSS 对已经画出来的那张图毫无作用 ——
  // 所以"换主题"必须变成一次真的重渲染，而不是只清缓存、等下一次挂载。
  const runtime = createGraphRuntime('light');
  const calls: string[] = [];
  runtime.registerRedraw(() => calls.push('甲'));
  runtime.registerRedraw(() => calls.push('乙'));

  runtime.setTheme('dark');

  assert.deepEqual(calls, ['甲', '乙']);
});

test('registerRedraw 交回的注销函数把自己摘掉（mounter 的 `destroy` 会调它）', () => {
  const runtime = createGraphRuntime('light');
  let calls = 0;
  const unregister = runtime.registerRedraw(() => {
    calls += 1;
  });

  unregister();
  runtime.setTheme('dark');

  assert.equal(calls, 0, '注销之后还在重画 —— 那块图已经从 DOM 上摘掉了');
});

test('注销两次是安全的（`destroy` 可能被调两遍）', () => {
  const runtime = createGraphRuntime('light');
  const unregister = runtime.registerRedraw(() => {});
  unregister();
  assert.doesNotThrow(() => {
    unregister();
  });
});

test('重画回调里注销**别的**那块，不会让它被漏掉', () => {
  // 遍历一个正在被改的 `Set` 会漏项 —— 而这里删的还是**后面**那一项，
  // 于是迭代器直接走到头。症状是"换主题之后有几张图还是旧配色"，
  // 而**哪几张**取决于 Set 的迭代顺序（跟着挂载顺序变）。
  const runtime = createGraphRuntime('light');
  const calls: string[] = [];
  let unregisterSecond = (): void => {};
  runtime.registerRedraw(() => {
    calls.push('甲');
    unregisterSecond();
  });
  unregisterSecond = runtime.registerRedraw(() => calls.push('乙'));

  runtime.setTheme('dark');

  assert.deepEqual(calls, ['甲', '乙']);
});

// ---------------------------------------------------------------------------
// GRAPH 的四项注入：都接到同一个运行时上
// ---------------------------------------------------------------------------

test('`GRAPH.cache` 就是运行时那一个缓存（接线接的是**同一个对象**）', () => {
  // 各持一个的话，清缓存清的是没人用的那个 —— 换主题后旧条目还在，图还是旧配色。
  assert.equal(GRAPH.cache, GRAPH_RUNTIME.cache);
});

test('`GRAPH` 带齐四项新注入（少一项就是一个静默的坏法）', () => {
  assert.equal(typeof GRAPH.theme, 'function', '缺 `theme` ⇒ 缓存键缺一维 ⇒ 不缓存');
  assert.equal(typeof GRAPH.registerRedraw, 'function', '缺 `registerRedraw` ⇒ 换主题后旧图不重画');
  assert.equal(GRAPH.cache, GRAPH_RUNTIME.cache, '缺 `cache` ⇒ 每块都重新渲染');

  const viewer = GRAPH.openViewer;
  assert.notEqual(viewer, undefined, '缺 `openViewer` ⇒ 正文那块图上没有"放大查看"按钮');
  assert.equal(viewer?.label, '放大查看');
  assert.equal(typeof viewer?.open, 'function');
});

test('`GRAPH.registerRedraw` 与 `GRAPH.theme` 读的是运行时那一个（不是各记各的）', () => {
  const original = GRAPH_RUNTIME.theme();
  let calls = 0;
  const unregister = GRAPH.registerRedraw?.(() => {
    calls += 1;
  });
  try {
    assert.equal(typeof unregister, 'function', '没交回注销函数 —— mounter 的 `destroy` 就摘不掉自己');

    GRAPH_RUNTIME.setTheme(original === 'dark' ? 'light' : 'dark');

    assert.equal(calls, 1, '换了主题却没重画 —— 那块图会一直是旧配色');
    assert.equal(GRAPH.theme?.(), GRAPH_RUNTIME.theme(), '`GRAPH.theme()` 读的不是同一个运行时');
  } finally {
    unregister?.();
    GRAPH_RUNTIME.setTheme(original);
  }
});

test('`GRAPH.translate` 对每一条降级原因都有非空文案', () => {
  // 空文案在界面上是"降级了但什么都没说"：源码块照旧显示，而用户不知道为什么
  // 图没出来 —— §4.5 明令禁止的形态。`Record<GraphNoteKey, string>` 挡住了漏键，
  // 挡不住空串。
  const keys = [
    'graph.note.emptyOutput',
    'graph.note.engineMissing',
    'graph.note.engineThrew',
    'graph.note.errorMarker',
    'graph.note.notSvg',
  ] as const;

  for (const key of keys) {
    const text = GRAPH.translate({ key, params: {} });
    assert.ok(text.length > 0, `${key} 没有文案`);
  }
});

// ---------------------------------------------------------------------------
// resolveGraphTheme：`<html data-mb-theme>` → 真实主题
// ---------------------------------------------------------------------------

/**
 * 一个只实现 `getAttribute` 的"根元素"。
 *
 * 本函数**只问这一件事**，所以桩也只给这一件 —— 与替身 DOM 同一个口径。
 * `asked` 记下问的是哪个属性名（写错属性名在行为上完全没有区别）。
 */
function rootWith(theme: string | null, asked: string[] = []): Element {
  return {
    getAttribute: (name: string) => {
      asked.push(name);
      return theme;
    },
  } as unknown as Element;
}

test('显式 `light` 时**不看**媒体查询（属性在的时候媒体查询说了不算）', () => {
  const media = stubMatchMedia(true);
  try {
    assert.equal(resolveGraphTheme(rootWith('light')), 'light');
  } finally {
    media.restore();
  }
});

test('显式 `dark` 时**不看**媒体查询', () => {
  const media = stubMatchMedia(false);
  try {
    assert.equal(resolveGraphTheme(rootWith('dark')), 'dark');
  } finally {
    media.restore();
  }
});

test('属性不存在时跟媒体查询走，且问的是 `prefers-color-scheme` 那一条', () => {
  const media = stubMatchMedia(true);
  try {
    assert.equal(resolveGraphTheme(rootWith(null)), 'dark');
    assert.deepEqual(
      media.queries,
      ['(prefers-color-scheme: dark)'],
      '查询串写错了 —— 而写错的表现与"不匹配"完全一样（都是浅色）',
    );
  } finally {
    media.restore();
  }
});

test('属性不存在 + 媒体查询不匹配 → 浅色', () => {
  const media = stubMatchMedia(false);
  try {
    assert.equal(resolveGraphTheme(rootWith(null)), 'light');
  } finally {
    media.restore();
  }
});

test('属性是别的值（`system`）也跟媒体查询走', () => {
  // `data-mb-theme="system"` **不是**合法取值：令牌层的选择器是 `:not([data-mb-theme])`，
  // 写上去会让那一整套全部落空、主题卡在浅色（见 `app/preferences.ts` 的注）。
  // 所以这里不能"不是 dark 就当 light"，只能交回媒体查询。
  const media = stubMatchMedia(true);
  try {
    assert.equal(resolveGraphTheme(rootWith('system')), 'dark');
  } finally {
    media.restore();
  }
});

test('没有 `matchMedia`（裸 Node / 老 WebView）时不抛，按浅色', () => {
  // `mediaQueryMatches` 的契约就是"取不到返回 false"，而这里要钉住的是
  // **它被用对了**：`resolveGraphTheme` 不该自己再写一份读全局的代码 ——
  // 那一份不会判有没有 `matchMedia`，于是老 WebView 上打开文档就炸。
  const removed = removeGlobal('matchMedia');
  try {
    assert.equal(
      typeof (globalThis as { matchMedia?: unknown }).matchMedia,
      'undefined',
      '前置没造出来：这个全局还在',
    );
    assert.equal(resolveGraphTheme(rootWith(null)), 'light');
  } finally {
    removed.restore();
  }
});

// ---------------------------------------------------------------------------
// watchGraphTheme：把"主题变了"接到运行时上
// ---------------------------------------------------------------------------

/** 一个主题值**可改**的根元素桩。 */
interface MutableRoot {
  readonly element: Element;
  set(theme: string | null): void;
  /** 被问过的属性名，按顺序。 */
  readonly asked: readonly string[];
}

function mutableRoot(initial: string | null): MutableRoot {
  let current = initial;
  const asked: string[] = [];
  return {
    element: {
      getAttribute: (name: string) => {
        asked.push(name);
        return current;
      },
    } as unknown as Element,
    set(theme) {
      current = theme;
    },
    asked,
  };
}

test('watchGraphTheme：装的时候就推一次真值（运行时的初值是中性的 `light`）', () => {
  // 不推的话，"系统是暗色 + 跟随系统"的用户第一眼看到的是浅色图，切一下主题才好
  // —— 这种"重启才复现"的毛病最难查。
  //
  // 这一条同时是**降级路径**的用例：环境里既没有 `MutationObserver` 也没有
  // `matchMedia`（裸 Node 就是这样），照样要推那一次、且不抛。
  const runtime = createGraphRuntime('light');
  const stop = watchGraphTheme(rootWith('dark'), runtime);
  try {
    assert.equal(runtime.theme(), 'dark');
  } finally {
    stop();
  }
});

test('`<html data-mb-theme>` 变了会推新值', () => {
  const observers = stubMutationObserver();
  const root = mutableRoot('light');
  const runtime = createGraphRuntime('light');
  const stop = watchGraphTheme(root.element, runtime);
  try {
    assert.deepEqual(observers.targets, [root.element], '没盯上 `<html>`');
    assert.deepEqual(root.asked, ['data-mb-theme'], '属性名写错了 —— 盯的是一个永远不动的属性');

    // ⚠️ "盯上了"与"按对的**过滤条件**盯"是两件事，而后者错掉完全没有症状：
    // `attributeFilter` 里写一个不存在的属性名，观察器**永远**不会被叫醒
    // （`<html>` 上真正在变的那个属性被过滤掉了），而 `observe` 明明调过了。
    assert.deepEqual(
      observers.observations,
      [{ target: root.element, options: { attributes: true, attributeFilter: ['data-mb-theme'] } }],
      '过滤条件不对 —— 观察器永远收不到通知，主题变了图还是旧配色',
    );

    root.set('dark');
    observers.fire();

    assert.equal(runtime.theme(), 'dark');
  } finally {
    stop();
    observers.restore();
  }
});

test('系统配色变了也会推（跟随系统时它才是真值来源）', () => {
  // 少了这条的症状很具体：用户把系统切成暗色，整个界面跟着变了（令牌层是纯 CSS），
  // **只有图还是浅色**。而"跟随系统"是默认档位，所以这是主路径不是边角情况。
  const media = stubMatchMedia(false);
  const root = mutableRoot(null);
  const runtime = createGraphRuntime('light');
  const stop = watchGraphTheme(root.element, runtime);
  try {
    assert.equal(runtime.theme(), 'light', '前置没造出来：初始应当是浅色');
    // 去重之后只该剩一条：`resolveGraphTheme` 每次都会问一遍（解析真值），
    // `watchMediaQuery` 再订一遍 —— 两条都必须是**同一条**查询。两处写错任何一处
    // 都不会报错，只会让"系统配色变了"在一半的路径上不生效。
    assert.deepEqual(
      [...new Set(media.queries)],
      ['(prefers-color-scheme: dark)'],
      '问的不是系统配色那一条',
    );

    media.setMatches(true);

    assert.equal(runtime.theme(), 'dark');
  } finally {
    stop();
    media.restore();
  }
});

test('显式选了亮色时，系统配色变化**不**改主题（属性优先）', () => {
  const media = stubMatchMedia(false);
  const root = mutableRoot('light');
  const runtime = createGraphRuntime('dark');
  const stop = watchGraphTheme(root.element, runtime);
  try {
    media.setMatches(true);

    assert.equal(runtime.theme(), 'light', '系统配色盖过了用户显式选的档位');
  } finally {
    stop();
    media.restore();
  }
});

test('退订之后不再推，且属性观察器被断掉', () => {
  const observers = stubMutationObserver();
  const media = stubMatchMedia(false);
  const root = mutableRoot('light');
  const runtime = createGraphRuntime('light');
  const stop = watchGraphTheme(root.element, runtime);

  stop();

  assert.equal(observers.disconnects, 1, '没断开属性观察器 —— 组件都卸了还盯着 `<html>`');
  root.set('dark');
  observers.fire();
  media.setMatches(true);
  assert.equal(runtime.theme(), 'light', '退订之后还在推');
  observers.restore();
  media.restore();
});
