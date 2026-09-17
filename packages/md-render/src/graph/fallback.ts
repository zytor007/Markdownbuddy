/**
 * 图块失败时的**降级模型**。纯数据产出，界面只负责画。
 *
 * ## 降级的目标形态：源码块 + 一行小字
 *
 * 实施方案 §4.5 的原话：**错误态统一降级为原始代码块 + 一行小字说明。绝不显示
 * 红色报错框或空白。** 这条有三个具体后果，都落在本模块里：
 *
 * 1. **`source` 永远带着**，且与传进来的那个是同一个值。红线 14 说降级要
 *    **主动写回源码** —— 界面拿到 `kind: 'source'` 就得把源码写进块里。
 *    "什么都不做"在 `update()` 路径上是错的：上一次渲染成功留下的 SVG 会留在屏幕上，
 *    用户看到一张**旧的图**，而没有任何失败迹象（`math/paint.ts` 头注里那条同款）。
 * 2. **`kind` 是判别式的 `'source'`**，不是 `'error'`。界面据此选渲染路径，
 *    不需要"先看有没有错"—— 没有 `error` 这个分支，也就没有"红框"这条路可走。
 * 3. **`note` 不是一段写死的中文**，是 `{ key, params }`。理由见下。
 *
 * ## `note` 为什么是 `{ key, params }` 而不是字符串
 *
 * `code/chrome.ts` 里写死了中文文案（`复制` / `已复制` / `展开全部（还有 N 行）`），
 * 那是 T12 的 i18n 批要还的债（见 `docs/05-T12-交接提示词.md`）。图块是**新代码**，
 * 没有理由再造一处同样的债：渲染核心只产出**可翻译的键 + 参数**，
 * 应用层注入 `t` 去查表 —— 与 `onSort` / `onCopy` 那种"应用层注入"同款。
 *
 * 于是渲染核心保持零运行时依赖（没有语言表、没有当前语言状态），
 * 而 T12 要做的只是**加一张语言表**，不是**再改一遍渲染核心**。
 */

import { type GraphEngine } from './kind.ts';

/**
 * 失败原因。**这是这套原因的唯一定义处** —— 适配器产出它，界面按它选文案。
 *
 * 每一条都对应一类真实的坏法，没有"其它"这种兜不住的口袋：
 *
 * * `bad-config` —— 围栏里的**配置读不出来**：不是合法 JSON、顶层不是对象、
 *   或者是个空对象（画出来是空白）。⚠️ 它**只**在图表围栏上可能出现 ——
 *   mermaid 的源码是文本、没有"配置"这一层（见 `config.ts` 头注：只认严格 JSON
 *   是安全决策，不是风格偏好）。
 * * `engine-threw` —— 引擎抛了异常（最常见）。
 * * `error-marker` —— 引擎**没抛**，但交回来的产物里带着它自己的错误标记。
 *   ⚠️ 这是红线 11 的同款陷阱：MathJax 错误时画红框、照样返回**合法 HTML**，
 *   所以"没抛错"不等于"成功了"。Mermaid 也有对应物（见 `mermaid.ts`）。
 * * `empty-output` —— 交回来空白（渲染器忘了 `return`，`math/tex.ts` 头注里那一类）。
 * * `not-svg` —— 交回来的不是 SVG（引擎换了 API、或给回来一个 HTML 包装）。
 * * `engine-missing` —— 一条失败记录都没有。按红线 14 这**不该**发生
 *   （没注入渲染器时干脆不给 mounter、点名报错），留在这里是为了让
 *   "一条记录都没有"不落进"其它"那个口袋 —— 它自己就是一类状态。
 *
 * ⚠️ 这张表是**运行时数组**而不是只写成联合类型：类型在运行时就没了，
 * 于是"文案表漏了一个原因"这件事只能靠肉眼看。有了数组，门禁可以**穷举**
 * 每一个原因去查文案键（工作约定 19：共几处的数字要由脚本复算）。
 */
export const GRAPH_FAILURE_REASONS = [
  'bad-config',
  'empty-output',
  'engine-missing',
  'engine-threw',
  'error-marker',
  'not-svg',
] as const;

/** 失败原因。 */
export type GraphFailureReason = (typeof GRAPH_FAILURE_REASONS)[number];

/** 一次失败的记录。 */
export interface GraphFailure {
  /** 哪个引擎失败的。链路没接时是 `null`。 */
  readonly engine: GraphEngine | null;
  readonly reason: GraphFailureReason;
  /**
   * 给人看的原始细节：异常消息 / 命中的标记名 / 拿到的东西的类型。
   *
   * **不翻译**：它是排查线索（"mermaid 报了什么"），不是界面文案。
   * 界面要么把它放进 `title` / 详情里，要么根本不显示。
   */
  readonly detail: string;
}

/** 一行小字的文案键。应用层按它查语言表。 */
export const GRAPH_NOTE_KEYS = {
  'bad-config': 'graph.note.badConfig',
  'empty-output': 'graph.note.emptyOutput',
  'engine-missing': 'graph.note.engineMissing',
  'engine-threw': 'graph.note.engineThrew',
  'error-marker': 'graph.note.errorMarker',
  'not-svg': 'graph.note.notSvg',
} as const satisfies Readonly<Record<GraphFailureReason, string>>;

/** 文案键的取值类型。 */
export type GraphNoteKey = (typeof GRAPH_NOTE_KEYS)[GraphFailureReason];

/** 一行小字：文案键 + 参数（`{ engine }` / `{ detail }`）。 */
export interface GraphNote {
  readonly key: GraphNoteKey;
  readonly params: Readonly<Record<string, string>>;
}

/** 降级结果：一块**源码**。界面把 `source` 写进块里，把 `note` 画成一行小字。 */
export interface GraphSourceFallback {
  /** 判别式。固定 `'source'` —— 没有 `'error'` 这个取值（见文件头第 2 条）。 */
  readonly kind: 'source';
  /** 围栏上写的语言，**原样**（用户写 `mmd` 就显示 `mmd`，与代码块同一条口径）。 */
  readonly language: string;
  /** 源码原文。**与传进来的同一个值**，界面直接写回块里。 */
  readonly source: string;
  /** 一行小字的文案键 + 参数。 */
  readonly note: GraphNote;
}

/** 造一个降级结果。`failures` 按尝试顺序，取**第一条**作为文案依据。 */
export function graphFallback(input: {
  readonly language: string;
  readonly source: string;
  readonly failures: readonly GraphFailure[];
}): GraphSourceFallback {
  const first = input.failures[0];
  // 一条记录都没有 —— 按 `engine-missing` 记（见 `GraphFailureReason` 的说明）。
  // 注意这里**不**把 `detail` 编成"没有失败记录"这种话：`detail` 是排查线索，
  // 而"没有记录"这件事本身已经由 `reason` 表达了。
  const failure: GraphFailure = first ?? { engine: null, reason: 'engine-missing', detail: '' };

  return {
    kind: 'source',
    language: input.language,
    source: input.source,
    note: {
      key: GRAPH_NOTE_KEYS[failure.reason],
      params: {
        engine: failure.engine ?? '',
        detail: failure.detail,
      },
    },
  };
}
