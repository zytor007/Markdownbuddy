/**
 * 增量解析的**全局输入指纹** —— T14 ② 的第二块，也是 ③ 的答案。
 *
 * ## 它回答什么
 *
 * 一次解析里，**有哪些跨块的状态**？把它们摊成四个**可比较**的数组。
 * 两份源码各算一次，比一比就知道"这次编辑动没动到别的块"。
 *
 * ## 为什么是四样，不是"一个全局状态"
 *
 * 因为它们**失效方式不一样**，合成一个就没法分开报：
 *
 * | 输入 | 谁在用它 | 顺序有关？ | 变了会怎样 |
 * |---|---|---|---|
 * | `references` | 引用式链接 `[k]` | **无关**（先定义者胜，见下） | 用到 `[k]` 的块，链接目标换掉 |
 * | `footnoteDefs` | `[^x]` 算不算数 | **无关** | 一个引用从"上标"变回"字面文本"，或反之 |
 * | `footnoteRefs` | 脚注编号 / 脚注区顺序 | **有关**（首次引用顺序） | 正文里的数字与文末顺序**整个对调** |
 * | `headingIds` | 标题的 `id` 属性 | **有关**（`Slugger` 去重按顺序） | 一个标题改名，**后面同名标题的 id 跟着变** |
 *
 * 后两样是"顺序有关"的，这一点最容易写错：把 `footnoteRefs` 排序、或者把
 * `headingIds` 当集合，都会让"顺序变了但集合没变"这种改动**看起来没变**，
 * 症状是"改了引用顺序、编号没跟着换"，**不报错**。
 *
 * ## 三条实测（本文件的口径全部来自跑，不来自读文档）
 *
 * 1. **`env.references` 的键是大写**。`[k]: http://a` 在 `env.references` 里是
 *    `K` —— markdown-it 的 `normalizeReference` 会 `toUpperCase()`。所以
 *    `[K]` 与 `[k]` 是同一个标签，指纹里也只有一条。
 * 2. **同一个标签定义两次时，先定义者胜**：`[k]: http://first` +
 *    `[k]: http://second` ⇒ `env.references.K.href === 'http://first'`。
 *    ⇒ 改**第二条**定义的地址，指纹**一个字都不变**，而没有任何块的树会变
 *    （定义本身不产出节点）。这不是漏，这是对的 —— 一条"看起来改了、其实
 *    什么都不影响"的编辑，指纹本来就该说"没变"。
 * 3. **脚注定义不进 `env.references`**。`footnote.ts` 的块规则在 markdown-it
 *    的 `reference` 规则之前把 `[^x]:` 认领掉了，所以脚注的"定义集合"必须
 *    单独取（`footnoteInputsOf`）。
 *
 * ## ⚠️ 它**不**覆盖脚注定义的**正文**
 *
 * `甲[^a]\n\n[^a]: 旧` → `甲[^a]\n\n[^a]: 新`：`footnoteDefs` 与 `footnoteRefs`
 * 一个字都不变，而文末脚注区的内容**真的变了**。
 *
 * 这一条由**区间**兜住，不是由指纹兜住：`footnote_tail` 一步产出多个节点
 * （`section` + `ol` + …），`render.ts` 对"一步多节点"一律给 `range: null`
 * ⇒ 脚注区永远进 `mapChange` 的 `unknown`，永远不参与复用。
 * **改 `render.ts` 里那条"一步多节点就给 null"的规矩之前，先回来读这一段。**
 * 给它编一个区间，等于把这里唯一的一层保险拆掉。
 *
 * ## 健全性：一句话 + 一次实测
 *
 * **一个块的树可以照搬上一次的** ⇔ ① 它的源码字节没变；② 两边的
 * `GlobalInputs` 相等；③ 它的区间**不是 `null`**（有区间才谈得上"字节没变"）。
 *
 * 实测（`globals.test.ts` 最后一条）：20 份语料 × 2 种行尾 × 8 种编辑，
 * **2943 次块比对、0 个反例**。反例的定义是"指纹相同、字节相同，树却不同"。
 *
 * 这三条**缺一不可**，而且各自挡的是不同的东西：
 *
 * * 少了 ①，`touched` 之外什么都复用 —— 那连编辑本身都丢了。
 * * 少了 ②，22/412 个引用式链接的块会停在旧地址（`block-isolation.test.ts`
 *   实测：这些块**字节一个字都没变**，树却不同）。
 * * 少了 ③，脚注区会照搬旧内容 —— 见上面那一段。
 *
 * ## 为什么这一层**不**做"只重渲染几块"
 *
 * 它只说"哪些旧块的树可以照搬"。把可复用的块拼成新文档还要求
 * "块的新区间" —— 而 `mapChange` 对**碰到的块**给的是 `null`（新长度要等
 * 重解析才知道）。所以真正接线时，调用方还得回答"复用的块挂在新文档的哪个位置"。
 * 那是下一批的事，这一层不假装知道。
 */

import type { Env } from 'markdown-it';

import type { BlockRange } from '../block.ts';
import { footnoteInputsOf } from '../footnote.ts';
import { type ChangeMap, mapChange, type SourceChange } from './change.ts';

/** 一条链接引用定义。`label` 是 markdown-it 归一化之后的**大写**标签。 */
export interface ReferenceEntry {
  readonly label: string;
  readonly href: string;
  readonly title: string;
}

/**
 * 一次解析里的全部跨块状态。
 *
 * 四个数组**都不含"位置"**：位置由 `BlockRange` 管（`incremental/change.ts`）。
 * 这里只回答"值变了没有"。
 */
export interface GlobalInputs {
  /** 按 `label` 排序 ⇒ 与定义出现的顺序无关。 */
  readonly references: readonly ReferenceEntry[];
  /** 排序 ⇒ 与定义顺序无关。 */
  readonly footnoteDefs: readonly string[];
  /** **不排序** ⇒ 顺序就是编号顺序（规则 1）。 */
  readonly footnoteRefs: readonly string[];
  /** **不排序** ⇒ 顺序就是 `Slugger` 的去重顺序。 */
  readonly headingIds: readonly string[];
}

/** 什么都没有的那一份。空文档 / 纯正文文档都是它。 */
export const EMPTY_GLOBAL_INPUTS: GlobalInputs = {
  references: [],
  footnoteDefs: [],
  footnoteRefs: [],
  headingIds: [],
};

/** 四样输入里的一样的名字。用来**分开报**"到底哪一样变了"。 */
export type GlobalInputName = 'references' | 'footnoteDefs' | 'footnoteRefs' | 'headingIds';

/** 按顺序列出四样，给 `differingInputs` 用。顺序就是表里的顺序。 */
const INPUT_NAMES: readonly GlobalInputName[] = [
  'references',
  'footnoteDefs',
  'footnoteRefs',
  'headingIds',
];

/**
 * 从解析后的 `env` 与标题 id 序列拼出指纹。
 *
 * `headingIds` 由调用方传：它来自 `context.headings`（`render.ts` 里那一趟），
 * 而不是 `env`。**不在这里重算 slug** —— 重算就是第二份口径，两份迟早分叉。
 */
export function globalInputsOf(env: Env, headingIds: readonly string[]): GlobalInputs {
  const footnote = footnoteInputsOf(env);

  return {
    references: referencesOf(env),
    footnoteDefs: footnote.defs,
    footnoteRefs: footnote.refs,
    // 复制一份：`headingIds` 可能是调用方还要继续用的数组，
    // 共享引用会让"指纹"跟着那边一起变。
    headingIds: [...headingIds],
  };
}

/**
 * `env.references` → 排好序的数组。
 *
 * 写成"读不出就跳过"而不是抛：`env` 是 markdown-it 自己的结构，形状不对
 * 只可能是升级了依赖。那时宁可指纹少一条（保守：多算一次），也不要
 * 让整份文档渲染不出来。
 */
function referencesOf(env: Env): readonly ReferenceEntry[] {
  const raw: unknown = env.references;
  if (raw === null || typeof raw !== 'object') {
    return [];
  }

  const entries: ReferenceEntry[] = [];
  for (const [label, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || typeof value !== 'object') continue;
    const record = value as Record<string, unknown>;
    entries.push({
      label,
      href: typeof record.href === 'string' ? record.href : '',
      title: typeof record.title === 'string' ? record.title : '',
    });
  }

  // `Object.entries` 的顺序是**定义出现的顺序** —— 不排序的话，
  // "两条定义换个位置"会被当成"全局输入变了"，白丢一次复用机会。
  entries.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return entries;
}

/** 逐项比较两个数组（长度 + 每项），不比引用。 */
function sameArray<T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T) => boolean): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined || right === undefined) return false;
    if (!equal(left, right)) return false;
  }
  return true;
}

function sameReference(a: ReferenceEntry, b: ReferenceEntry): boolean {
  return a.label === b.label && a.href === b.href && a.title === b.title;
}

/**
 * 哪几样变了（**升序、按 `INPUT_NAMES` 的顺序**）。
 *
 * 存在这个函数而不是只给一个布尔值，是为了让"为什么不能复用"能**分开报**：
 * 接线之后打点、或者写文档里的表，都要能说清"这次是被 `headingIds` 挡住的"，
 * 而不是只有一句"全局变了"。
 */
export function differingInputs(
  before: GlobalInputs,
  after: GlobalInputs,
): readonly GlobalInputName[] {
  const differing: GlobalInputName[] = [];
  for (const name of INPUT_NAMES) {
    const same =
      name === 'references'
        ? sameArray(before.references, after.references, sameReference)
        : sameArray(before[name], after[name], (a, b) => a === b);
    if (!same) differing.push(name);
  }
  return differing;
}

/** 四样输入**全部**相等。等价于 `differingInputs(before, after).length === 0`。 */
export function sameGlobalInputs(before: GlobalInputs, after: GlobalInputs): boolean {
  return differingInputs(before, after).length === 0;
}

/**
 * 一次编辑之后，上一轮的每个块**该怎么办**。
 *
 * 四列**互不重叠、并起来正好是全部旧块**（`globals.test.ts` 有一条判据钉住）。
 * 分开四列而不是一个"要不要重算"的布尔，理由同 `differingInputs`：四种原因
 * 的处理方式不同，混在一起就没法验证。
 */
export interface ReusePlan {
  /** 全局输入有没有变。`false` 时 `reusable` 一定是空数组。 */
  readonly globalsEqual: boolean;
  /** 哪几样变了（`globalsEqual` 为真时是空数组）。 */
  readonly differing: readonly GlobalInputName[];
  /**
   * 旧块序号：**字节没变 + 全局输入没变 + 区间可信** ⇒ 树可以照搬。
   *
   * ⚠️ "可以照搬树"**不等于**"位置也照搬" —— 新位置要等重解析（见文件头末段）。
   */
  readonly reusable: readonly number[];
  /** 字节没变、但全局输入变了 ⇒ 必须重算。这一列是本批唯一能说清"为什么"的。 */
  readonly staleByGlobals: readonly number[];
  /** 字节被这次编辑碰过（`mapChange.touched`）。 */
  readonly touched: readonly number[];
  /** 区间是 `null`，连"字节变没变"都问不出来（`mapChange.unknown`）。 */
  readonly unknown: readonly number[];
  /**
   * 每个**旧块**挪到新源码的哪儿，与 `previous` 等长（原样转交 `mapChange.shifted`）。
   *
   * ## 为什么它必须在返回值里（2026-10-27 第七批补的）
   *
   * 前四列说的都是**旧块号**，而"树能照搬"之后紧接着要问的是"**挂到新文档的哪个
   * 位置**"。那件事**不能**按序号推：
   *
   * | 编辑 | 旧块号 | 新块号 |
   * |---|---|---|
   * | 中间插一个段落 | 4、5、6 | **5、6、7** |
   * | 删掉中间一个段落 | 4、5、6 | **3、4、5** |
   *
   * 两种情况下那些块的**字节一个字都没变**（`touched` 里没有它们），但序号整体
   * 平移了。按序号照搬的症状是"复用了**别人**的树" —— 而且它不报错，因为两边
   * 都是合法的树。
   *
   * 唯一可靠的认法就是**按区间认**：`shifted[i]` 是旧块 `i` 的新区间，拿它到新
   * 文档的区间列里找，找到的那一格才是它。找不到（块被合并 / 劈开）就不复用。
   *
   * 碰到的块是 `null`（新长度要等重解析才知道），原本是 `null` 的还是 `null`。
   */
  readonly shifted: readonly (BlockRange | null)[];
}

/**
 * 把"位置映射"与"全局输入"合成一次决定。
 *
 * `change` 是**调用方翻译好的**（`incremental/change.ts` 的 `SourceChange`）；
 * 本函数不算 diff，也不碰渲染树。
 *
 * ⚠️ `mapChange` 的 `hole` **没有**出现在返回值里，是刻意的：洞里的改动会不会
 * 影响别处，**完全由指纹回答**（在空行上加一条定义 ⇒ `references` 变）。
 * 把 `hole` 也带上，读的人会以为"`hole` 为真就一定要全量重算"—— 那对
 * "在空行上加一个换行"这种改动是白丢一次复用机会。
 */
export function planReuse(
  previous: readonly (BlockRange | null)[],
  change: SourceChange,
  before: GlobalInputs,
  after: GlobalInputs,
): ReusePlan {
  const map: ChangeMap = mapChange(previous, change);
  const differing = differingInputs(before, after);
  const globalsEqual = differing.length === 0;

  const touchedSet = new Set(map.touched);
  const unknownSet = new Set(map.unknown);

  const reusable: number[] = [];
  const staleByGlobals: number[] = [];

  for (let index = 0; index < previous.length; index += 1) {
    // 区间为 null 的块一律不参与复用 —— 顺序很重要：先排掉它，
    // 否则它会掉进 `staleByGlobals`（全局没变时那一列是空的）。
    if (unknownSet.has(index)) continue;
    if (touchedSet.has(index)) continue;
    if (globalsEqual) reusable.push(index);
    else staleByGlobals.push(index);
  }

  return {
    globalsEqual,
    differing,
    reusable,
    staleByGlobals,
    touched: map.touched,
    unknown: map.unknown,
    shifted: map.shifted,
  };
}
