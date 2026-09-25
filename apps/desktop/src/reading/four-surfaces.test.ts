/**
 * ⚠️ **切语言后四处都跟着变** —— 交接提示词点名的那条端到端判据。
 *
 * > 同一次切换里，**代码块装具 + 表格交互条 + 图块小字 + 外壳**四处全部换成目标语言
 * > （逐处断言，不是抽样）
 *
 * ## 为什么四处要分开断言
 *
 * 它们的**走法不一样**，所以"切了语言有一部分没变"会以四种不同的方式出现：
 *
 * | 处 | 谁建的 | 什么时候翻 | 不跟着变的症状 |
 * |---|---|---|---|
 * | 代码块装具 | mounter（渲染核心） | 建节点那一刻 | 折叠条停在旧语言 |
 * | 表格交互条 | mounter（渲染核心） | 建节点那一刻 | 表头菜单停在旧语言 |
 * | 图块小字 | 渲染核心出键、注入的 `t` 查表 | 同上 | 降级小字停在旧语言 |
 * | 外壳 | React（`useT()`） | 重渲染那一刻 | 工具栏/对话框停在旧语言 |
 *
 * 前两处与第三处都靠 `Translate` 注入（`reading/blocks.ts` 的 `translate: t`、
 * `reading/graph.ts` 的 `translate: t`），所以它们**必须整篇重挂**才会重翻 ——
 * 那正是 T12d2 决策第 1 条"切语言 = 整篇重挂"的来由。
 *
 * ## 每处为什么走这条路（而不是"都挂一遍 DOM"）
 *
 * 表格交互条**真的挂了一篇文档**，从 DOM 里读回来的字 —— 那是完整通路。
 * 另外两处走不了那条路，原因很具体（都是**裸 Node 的环境**，不是设计如此）：
 *
 * * **代码块装具**：复制按钮要注入剪贴板（`code/chrome.ts` 里 `clipboard === undefined`
 *   就整颗不建），而应用只在真宿主上才给得出剪贴板；折叠条还要块长过阈值。
 * * **图块小字**：要引擎真的失败才画得出来，而 ECharts / mermaid 在裸 Node 里加载不了，
 *   于是围栏退回普通代码块、根本不进图块那条路（实测：`mermaid` 围栏在两种语言下
 *   都只渲染出源码文本）。
 *
 * 所以这两处改成**驱动渲染核心自己那个"出键"的函数**（`foldToggleMessage` /
 * `graphFallback`），再用**应用注入的同一个 `t`** 去查表。这样钉住的仍然是同一条链：
 * 渲染核心出 `{ key, params }` → 应用查表 → 屏幕上的字。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MESSAGE_KEYS,
  foldToggleMessage,
  graphFallback,
  renderDocument,
  type FoldPlan,
  type GraphFailure,
  type RenderNode,
} from '@markdownbuddy/md-render';
import { type FakeElement, createFakeDom, fakeElement } from '@markdownbuddy/md-render/fake-dom';

import { LANGUAGES, setLanguage, t, type LanguageChoice } from '../locales/i18n.ts';
import { mountVirtualDocument } from './virtual.ts';

/** 整篇都在窗口里（与 `lightbox.test.ts` 同一个手法：短文的虚拟化没有意义）。 */
const WHOLE_DOCUMENT = 1e9;

/** 一篇同时带代码块与表格的文档。 */
const DOC = ['```js', 'const a = 1;', '```', '', '| A | B |', '| --- | --- |', '| 1 | 2 |', ''].join('\n');

/** 替身元素 → 真实元素类型（形式 cast，与 `fake-dom.ts` 的用法一致）。 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

/** 把一棵替身 DOM 里的文字全收上来（去掉空白项）。 */
function collectTexts(node: FakeElement, out: string[] = []): string[] {
  const children = (node as unknown as { readonly children?: readonly unknown[] }).children ?? [];
  for (const child of children) {
    const asNode = child as { kind?: string; text?: string };
    if (asNode.kind === 'text') {
      const text = (asNode.text ?? '').trim();
      if (text.length > 0) out.push(text);
      continue;
    }
    collectTexts(child as FakeElement, out);
  }
  return out;
}

/** 在某门语言下真的挂一遍文档，把窗口内所有可见文字收回来。 */
function mountTexts(language: LanguageChoice): readonly string[] {
  setLanguage(language);
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const controller = mountVirtualDocument(
    asElement(host),
    renderDocument(DOC, {}).nodes as readonly RenderNode[],
    fake.document,
  );
  const result = controller.sync(0, WHOLE_DOCUMENT);

  // 夹具自检：整篇都在窗口里，否则下面"找得到那句话"可能只是因为没挂上。
  assert.deepEqual(
    [result.window.start, result.window.end],
    [0, controller.count],
    '前置自检：夹具要的是整篇都在窗口里',
  );
  const texts = collectTexts(host);
  assert.ok(texts.length > 0, '前置自检：挂出来的 DOM 里一个字都没有');
  return texts;
}

/**
 * 在**指定语言**下算一个值，算完把语言留在那儿。
 *
 * ⚠️ 别写成连着两次 `t(key)` —— 那两次都在**同一个**当前语言下求值，
 * 于是两边永远相等，而断言会以"这一条没有两种写法"的样子红给你看。
 */
function inLanguage<T>(language: LanguageChoice, compute: () => T): T {
  setLanguage(language);
  return compute();
}

/** 表格交互条那一句（展开按钮的可见文字，也是那一组的无障碍名）。 */
const TABLE_BAR_KEY = MESSAGE_KEYS.tableMenuToggle;

/** 代码块折叠条：一个"够长到需要折叠、且当前收起"的块。 */
const FOLD: FoldPlan = {
  totalLines: 90,
  visibleLines: 20,
  hiddenLines: 70,
  foldable: true,
  collapsed: true,
};

/** 图块失败：引擎报了错（`detail` 是排查线索，不翻译）。 */
const FAILURES: readonly GraphFailure[] = [
  { engine: 'mermaid', reason: 'engine-threw', detail: 'boom' },
];

test('夹具自检：两门语言都在、默认那门是第一门、`t` 真的换表', () => {
  assert.ok(LANGUAGES.length >= 2, `只登记了 ${String(LANGUAGES.length)} 门语言`);
  setLanguage('zh-CN');
  const zh = t(MESSAGE_KEYS.copyIdle);
  setLanguage('en-US');
  const en = t(MESSAGE_KEYS.copyIdle);
  assert.notEqual(zh, en, '切换没生效 —— 下面四处断言会全部恒真');
  setLanguage('zh-CN');
});

test('① 表格交互条：真的挂一篇文档，DOM 里的字跟着语言变', () => {
  const zh = mountTexts('zh-CN');
  const en = mountTexts('en-US');

  const zhBar = inLanguage('zh-CN', () => t(TABLE_BAR_KEY));
  const enBar = inLanguage('en-US', () => t(TABLE_BAR_KEY));
  assert.notEqual(zhBar, enBar, '这一条本身没有两种写法 —— 换个键');

  assert.ok(zh.includes(zhBar), `中文那一遍的 DOM 里找不到「${zhBar}」`);
  assert.ok(en.includes(enBar), `英文那一遍的 DOM 里找不到「${enBar}」`);
  // 反面：旧语言那一句**不该**还在英文那一遍里。
  assert.equal(en.includes(zhBar), false, '切到英文之后中文那句还在 DOM 里');
});

test('① 表格交互条：列名跟着语言变（不是只有那一颗按钮）', () => {
  const zh = mountTexts('zh-CN');
  const en = mountTexts('en-US');
  // 表头那两列的"显示/筛选/比较"文案带 `{column}` 参数 —— 逐条按参数查表。
  const zhCol = inLanguage('zh-CN', () => t(MESSAGE_KEYS.tableMenuVisibility, { column: 'A' }));
  const enCol = inLanguage('en-US', () => t(MESSAGE_KEYS.tableMenuVisibility, { column: 'A' }));
  assert.notEqual(zhCol, enCol, '同一个参数在两门语言下应当给出不同的句子');
  assert.ok(zh.includes(zhCol), `中文那一遍找不到「${zhCol}」`);
  assert.ok(en.includes(enCol), `英文那一遍找不到「${enCol}」`);
});

test('② 代码块装具：折叠条那一句跟着语言变（渲染核心出键、应用查表）', () => {
  const message = foldToggleMessage(FOLD);
  assert.equal(message.key, MESSAGE_KEYS.codeFoldMore, '收起的块应当说"展开还藏着多少行"');
  assert.deepEqual(message.params, { count: '70' }, '参数必须是藏起来的行数');

  setLanguage('zh-CN');
  const zh = t(message);
  setLanguage('en-US');
  const en = t(message);

  assert.notEqual(zh, en, '折叠条没跟着语言变 —— 装具会停在旧语言上');
  assert.equal(zh, '展开全部（还有 70 行）', '中文那一句另写死一次（工作约定 18）');
  assert.equal(en, 'Show all (70 more lines)', '英文那一句另写死一次');
  setLanguage('zh-CN');
});

test('② 代码块装具：收起态那一句也跟着变', () => {
  setLanguage('zh-CN');
  const zh = t(foldToggleMessage({ ...FOLD, visibleLines: 90, hiddenLines: 0, collapsed: false }));
  setLanguage('en-US');
  const en = t(foldToggleMessage({ ...FOLD, visibleLines: 90, hiddenLines: 0, collapsed: false }));
  assert.notEqual(zh, en, '收起态没跟着语言变');
  setLanguage('zh-CN');
});

test('③ 图块小字：降级那句话跟着语言变（渲染核心出键、应用查表）', () => {
  const fallback = graphFallback({ language: 'mermaid', source: 'graph TD;', failures: FAILURES });
  assert.equal(fallback.kind, 'source');
  assert.equal(fallback.note.params['detail'], 'boom', '`detail` 是排查线索，原样带出去');

  setLanguage('zh-CN');
  const zh = t(fallback.note);
  setLanguage('en-US');
  const en = t(fallback.note);

  assert.notEqual(zh, en, '图块小字没跟着语言变 —— 正文里那行小字会停在旧语言上');
  assert.match(zh, /源码/, '中文那一句要说清"已显示源码"');
  assert.match(en, /source/i, '英文那一句要说清"showing source"');
  setLanguage('zh-CN');
});

test('③ 图块小字：没有失败记录那一档（`engine-missing`）也跟着变', () => {
  const note = graphFallback({ language: 'mermaid', source: 'x', failures: [] }).note;
  setLanguage('zh-CN');
  const zh = t(note);
  setLanguage('en-US');
  const en = t(note);
  assert.notEqual(zh, en, '这一档没跟着语言变');
  setLanguage('zh-CN');
});

test('④ 外壳：工具栏/设置/状态栏那些字跟着语言变', () => {
  // 外壳那一层是 React 渲染的，靠 `useT()` 订阅（`locales/useT.ts`）。
  // 这里钉的是它取词的**那一份表**：同一次切换里，外壳的键也得换。
  const shellKeys = [
    MESSAGE_KEYS.toolbarOpen,
    MESSAGE_KEYS.toolbarSettings,
    MESSAGE_KEYS.settingsTitle,
    MESSAGE_KEYS.statusSaved,
    MESSAGE_KEYS.paletteTitle,
    MESSAGE_KEYS.outlineTitle,
  ] as const;

  for (const key of shellKeys) {
    setLanguage('zh-CN');
    const zh = t(key);
    setLanguage('en-US');
    const en = t(key);
    assert.notEqual(zh, en, `外壳的 ${key} 没有两种写法`);
  }
  setLanguage('zh-CN');
});

test('⚠️ 同一次切换里，四处**全部**换成目标语言（合起来看，不是分开抽样）', () => {
  /** 把四处一次全取下来。 */
  function snapshot(language: LanguageChoice) {
    setLanguage(language);
    return {
      mounted: mountTexts(language),
      bar: t(TABLE_BAR_KEY),
      code: t(foldToggleMessage(FOLD)),
      graph: t(graphFallback({ language: 'mermaid', source: 'graph TD;', failures: FAILURES }).note),
      shell: t(MESSAGE_KEYS.settingsTitle),
    };
  }

  const before = snapshot('zh-CN');
  // —— 一次切换 ——
  const after = snapshot('en-US');

  // 逐处断言：四处都要变，一个都不许落下。
  assert.equal(before.mounted.includes(before.bar), true, '① 切换前：表格交互条没上屏');
  assert.equal(after.mounted.includes(after.bar), true, '① 切换后：表格交互条没换过来');
  assert.notEqual(after.bar, before.bar, '① 表格交互条没跟着变');
  assert.notEqual(after.code, before.code, '② 代码块装具没跟着变');
  assert.notEqual(after.graph, before.graph, '③ 图块小字没跟着变');
  assert.notEqual(after.shell, before.shell, '④ 外壳没跟着变');

  // 反面：中文那一遍里**不该**出现英文的表格交互条，反之亦然。
  assert.equal(after.mounted.includes('表格操作'), false, '切到英文后中文那句还在');

  setLanguage('zh-CN');
});
