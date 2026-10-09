/**
 * 结构对照矩阵的**观测器** —— 把"某个结构在四列上真实发生了什么"取出来。
 *
 * ## 这个文件为什么存在（而不是把观测写进测试里）
 *
 * `docs/06` §P1-03 要的是一张**对照矩阵**：≥20 个结构 × 阅读 / 编辑 / 保存 / HTML / Typst。
 * 矩阵有两个消费者 —— `structures.test.ts`（判据）与 `tools/gen-structure-matrix.mjs`
 * （文档）。两边各自跑一遍链路的话，**文档上的数字与判据盯的数字会分叉**，
 * 而分叉的症状是"文档说 A、门禁验 B"，两边都绿。所以观测只写一份，两个消费者都吃它。
 *
 * ## 四列分别走哪条**生产**路径
 *
 * | 列 | 入口 | 为什么是它 |
 * |---|---|---|
 * | 阅读 | `renderDocument(md, { linkify: false })` | 阅读态真源就是 markdown-it 那条链 |
 * | 编辑 | `planDecorations({ source, root: treeOf(source), …PLAN_INJECTIONS })` | `treeOf` 走 `fromEditorState`（真 Lezer 树），不是手搭的假树；注入面与编辑态**共用同一个常量** |
 * | 保存 | `docState(source).doc.toString()` | "编辑态装载逐字不变"——保存列在**这一层**能验的那一半 |
 * | HTML | `serializeHtml(nodes)` → `buildHtmlDocument(…)` + `externalRefs(…)` | 见下 |
 * | Typst | `typstSource(nodes, …)` | 复用 `export/prepare.ts` 那道**既有接缝**，不另起一套 |
 *
 * ⚠️ **`renderHtmlBody` / `inlineHtmlAssets` 故意不在这里** —— 它们不是"漏了"：
 *
 * * `apps/desktop/src/export/html.ts` 第一行就是 `import katexCss from 'katex/dist/katex.min.css?inline'`
 *   —— `?inline` 是 Vite 的语法，`node --test` 里**根本 import 不进来**；
 * * 它还要一个真 `document`（`createElement` / `append` / `outerHTML` / `querySelectorAll`），
 *   而全仓唯一那份替身（`@markdownbuddy/md-render/fake-dom`）没有后两项。
 *
 * 所以 HTML 列在本层只覆盖**纯数据的那一段**（节点 → 字符串 → 自包含单文件），
 * 而"DOM 挂载后的正文 + 资源内联"这一段的证据等级是 **L3（真实 WebView）**，
 * 在矩阵里如实标成**未验证**。把 L1 写成 L3 是本仓明令禁止的（`docs/04` §0）。
 *
 * ## 独立读回器
 *
 * `readHtmlFacts` **不复用** `md-export` 的重写正则 —— 用它读自己的产物等于自问自答。
 * 它按标签扫一遍成品，只回答三个问题：还有没有外链、占位符出现几次、
 * 原地址落在哪个属性里。写得"笨"是有意的。
 *
 * ## 它不进产物
 *
 * 没有任何生产模块 import 本文件（`vite build` 里没有它）；放在 `src/` 下是为了让
 * `pnpm check` 一起类型检查它 —— 与 `reading/test-globals.ts` 同一个立场。
 */

import {
  findAll,
  flattenText,
  isElement,
  renderDocument,
  serializeHtml,
} from '@markdownbuddy/md-render';
import {
  MISSING_ATTR,
  MISSING_PLACEHOLDER,
  buildHtmlDocument,
  externalRefs,
  type DegradedKind,
} from '@markdownbuddy/md-export';
import { planDecorations, type DecorationKind } from '@markdownbuddy/md-editor';

import { docState, fullViewport, treeOf } from '../editor/test-doc.ts';
import { PLAN_INJECTIONS } from '../editor/plan-injections.ts';
import { exportNodes, htmlSourceDegradations, localImageReferences, typstSource } from '../export/prepare.ts';

/** 一个结构在四列上的真实行为。**声明式期望盯的就是这一份**。 */
export interface Observation {
  /** 阅读态：**顶层**元素的标签序列（按文档顺序）。 */
  readonly readTopTags: readonly string[];
  /** 阅读态：整棵子树里出现过的元素标签（去重排序）。 */
  readonly readAllTags: readonly string[];
  /** 阅读态：整棵子树的纯文本（`\n` 已折成 `\\n`，便于逐字比对）。 */
  readonly readText: string;
  /** 阅读态：`<img>` 的 `src`（去重排序）—— 图片结构靠它证明"被认出来了"。 */
  readonly readImageSrcs: readonly string[];

  /** 编辑态：**产出**的装饰种类（去重排序）。 */
  readonly editKinds: readonly DecorationKind[];
  /**
   * 编辑态：**光标压住整篇**时仍然留在 `decorations` 里的种类（去重排序）。
   *
   * 按 `kinds.ts` 的三分表，这里应该**只**剩版式类块级（`block-layout`）——
   * 那一条是"永不跳过"的落点，判据拿 `DECORATION_SCOPES` 当规格逐条核对。
   */
  readonly editHeldKinds: readonly DecorationKind[];
  /** 编辑态：**光标压住整篇**时被挪进 `skipped` 的种类（去重排序）。 */
  readonly editSkippedKinds: readonly DecorationKind[];
  /**
   * 保存态：编辑态装载后的文本是否与源码**逐字相同**。
   *
   * ⚠️ 这不是废话：编辑态在装载时会**归一化行尾**（CodeMirror 的
   * `EditorState.create` 默认把 `\r\n` / `\r` 折成 `\n`）。所以对含 CR 行尾的
   * 语料它**应当**为 `false` —— 那是真的、也是 `md-fs` 那边"逐字节写回"
   * 必须兜住的那一半（本表用法语料给的都是 LF，所以逐行都必须为 `true`）。
   */
  readonly editorVerbatim: boolean;

  /** HTML：cmark 对齐的序列化产物。 */
  readonly html: string;
  /** HTML：自包含单文件产物。 */
  readonly htmlDocument: string;
  /** HTML：独立读回器扫出的**外链**（**必须为空** —— 单文件产物零外链是结构性保证）。 */
  readonly htmlExternalRefValues: readonly string[];
  /** HTML：降级台账（`htmlSourceDegradations` + 正文资源拿不到时记的那一条）。 */
  readonly htmlDegraded: readonly DegradedKind[];
  /** HTML：`<img>` 被换成占位符的次数。 */
  readonly htmlPlaceholders: number;
  /** HTML：`data-export-missing` 里读回的原地址（去重排序）。 */
  readonly htmlMissingSrcs: readonly string[];

  /** Typst：正文。 */
  readonly typstBody: string;
  /** Typst：降级台账的种类（去重排序）。 */
  readonly typstDegraded: readonly DegradedKind[];
}

/** `readHtmlFacts` 的产物 —— 只回答三件事。 */
interface HtmlFacts {
  readonly placeholders: number;
  readonly missingSrcs: readonly string[];
}

/**
 * 独立读回器：按标签扫成品，读出占位符与原地址。
 *
 * ⚠️ **刻意不复用 `md-export` 的正则**（工作约定：不用被测代码读自己的产物）。
 * 这里只需要"数出现次数"与"抠一个属性值"，写得笨一点反而更可信。
 */
function readHtmlFacts(html: string): HtmlFacts {
  const placeholders = html.split(MISSING_PLACEHOLDER).length - 1;
  const missingSrcs: string[] = [];
  const pattern = new RegExp(`${MISSING_ATTR}="([^"]*)"`, 'g');
  for (const match of html.matchAll(pattern)) {
    const value = match[1];
    if (value !== undefined) {
      missingSrcs.push(value);
    }
  }
  return { placeholders, missingSrcs: [...new Set(missingSrcs)].sort() };
}

/** 去重排序 —— 判据里到处要用，且必须与声明表的排序口径一致。 */
function sorted<T extends string>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort();
}

/**
 * 跑一遍四列，取回一个结构的真实行为。
 *
 * 纯函数：同一个源码每次得到完全相同的观测（`serializeHtml` 与 `planDecorations`
 * 都是确定性的，属性顺序也是）。
 */
export function observeSource(source: string): Observation {
  // ── 阅读 ────────────────────────────────────────────────────────────────
  const document = renderDocument(source, { linkify: false });
  const nodes = document.nodes;
  const elements = findAll(nodes, () => true);
  const imageSrcs = findAll(nodes, (node) => node.tag === 'img')
    .map((node) => node.attrs.src ?? '')
    .filter((src) => src !== '');

  // ── 编辑 ────────────────────────────────────────────────────────────────
  // 两个选区口径。**必须两个都跑**：只跑 `selection: null` 的话，
  // "版式类块级永不跳过"这条规格在判据里**永远看不到反例** ——
  // 没有选区就没有跳过，于是"跳过了没有"是一句恒真的话（工作约定 23）。
  const root = treeOf(source);
  const visibleRanges = fullViewport(source);
  // ⚠️ `...PLAN_INJECTIONS` 不是可有可无的：漏了它，编辑态在**这一列**就与真机
  // 分叉（举例：公式在真机上有 `math-inline`、在矩阵里没有），而矩阵是 `docs/07`
  // 的唯一数据源 —— 于是文档开始撒谎，且两边各自的用例全绿。
  // 注入面只有一份真源，见 `../editor/plan-injections.ts`。
  const planFree = planDecorations({
    source,
    root,
    visibleRanges,
    selection: null,
    ...PLAN_INJECTIONS,
  });
  const planHeld = planDecorations({
    source,
    root,
    visibleRanges,
    selection: { from: 0, to: source.length },
    ...PLAN_INJECTIONS,
  });
  // 保存列：编辑态把源码装进文档之后，取回来必须逐字相同。
  // ⚠️ 编辑态的文本模型是 **LF-only**（实测：CRLF / CR / 混合行尾在装载时折成 LF），
  // 所以本表的夹具一律用 LF —— 非 LF 的那一半只能由 `md-fs` 的逐字节写回兜住。
  const editorVerbatim = docState(source).doc.toString() === source;

  // ── HTML ────────────────────────────────────────────────────────────────
  const html = serializeHtml(nodes);
  // `resolveAsset: () => null` 建模的是"读不到这个资源"（`not-found`），
  // 也就是生产里 `readLocalAsset` 返回 `null` 的那一支 —— 比不传解析器更接近真机。
  const packaged = buildHtmlDocument({
    body: html,
    css: '',
    meta: { title: '结构对照', lang: 'zh-CN' },
    resolveAsset: () => null,
  });
  const bodyMissing = packaged.assets.missing.filter((item) => item.where === 'body');
  const facts = readHtmlFacts(packaged.html);

  // ── Typst ───────────────────────────────────────────────────────────────
  // 走 `export/prepare.ts` 的接缝（与生产同一个函数），空图集 = 所有本地图都拿不到。
  const typst = typstSource(
    exportNodes(source),
    { layout: 'technical', tier: 'good', title: '结构对照' },
    new Map(),
  );

  return {
    // 顶层 = 渲染树的直接子节点；`findAll` 是**深度**遍历，拿它筛顶层要靠身份比对，
    // 而身份比对一旦漏掉一个（比如将来给某个节点包一层壳）会**静默少一行**。
    readTopTags: nodes.filter(isElement).map((node) => node.tag),
    readAllTags: sorted(elements.map((node) => node.tag)),
    readText: flattenText(nodes).replaceAll('\n', '\\n'),
    readImageSrcs: sorted(imageSrcs),

    editKinds: sorted(planFree.decorations.map((spec) => spec.kind)),
    editHeldKinds: sorted(planHeld.decorations.map((spec) => spec.kind)),
    editSkippedKinds: sorted(planHeld.skipped.map((spec) => spec.kind)),

    editorVerbatim,

    html,
    htmlDocument: packaged.html,
    // 记**值**不记个数：个数非零时，"是哪一条"才是唯一有用的信息。
    htmlExternalRefValues: externalRefs(packaged.html).map((ref) => ref.value),
    htmlDegraded: sorted([
      ...htmlSourceDegradations(nodes).map((item) => item.kind),
      ...(bodyMissing.length > 0 ? (['image'] as const) : []),
    ]),
    htmlPlaceholders: facts.placeholders,
    htmlMissingSrcs: facts.missingSrcs,

    typstBody: typst.body,
    typstDegraded: sorted(typst.degraded.map((item) => item.kind)),
  };
}

/** 图片结构的资源清单（`export/prepare.ts` 的生产入口，矩阵用它证明图没被丢掉）。 */
export function imageReferences(source: string): readonly string[] {
  return localImageReferences(exportNodes(source));
}
