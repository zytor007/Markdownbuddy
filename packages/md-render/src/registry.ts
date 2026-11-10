/**
 * 块组件注册表：回答"这一块归谁处理""它占多高""要不要优先挂载"。
 *
 * ## 这个模块**不碰 DOM**，而且是可验证地不碰
 *
 * 契约里确实有 `mount(el: HTMLElement, …)`，但 `HTMLElement` 只是**类型**，
 * 经类型剥离后运行时什么都不剩；本模块的每一行运行时代码都只做数据结构操作。
 *
 * 这句话不是注释里的自我声明，它有断言守着：`registry.test.ts` 里的
 * "DOM 哨兵"会把 `globalThis.document` / `window` 换成**抛异常的 getter**，
 * 然后在那种环境下把注册表的每一个公开 API 走一遍。将来谁在 `resolve()`
 * 或 `estimateHeight()` 里顺手读了一下 `document`，那条用例会当场炸。
 *
 * ## 三条判据都是"静默出错"的重灾区
 *
 * 1. **优先级冲突必须有确定解。** 两个插件都能接同一块、优先级又相同，
 *    若靠"谁先注册谁赢"，结果就取决于模块的 import 顺序 —— 一句无害的
 *    重排能让整篇文档换一套渲染，而且没有任何报错。这里定死：同优先级按
 *    `name` 字典序升序。
 * 2. **未匹配块必须有明确兜底**，不是"返回 undefined 让调用方自己看着办"。
 *    漏一块等于**页面上少一块内容**，而渲染器最不希望发生的就是内容的静默丢失。
 *    兜底是注册时**强制要求**的一条插件（名字固定），不是隐式默认值。
 * 3. **高度估算绝不返回非有限值。** `NaN` 会一路传进 Fenwick 高度索引，
 *    把整棵索引污染成 `NaN`，于是**滚动位置错乱且没有任何报错**。
 *    这个项目已经因为 `f64::clamp` 不处理 `NaN` 吃过一次同类的亏（见 §十）。
 *    所以估算结果在**唯一出口**处过 `Number.isFinite`。
 */

import { type Block, type BlockRange } from './block.ts';
import { type RenderNode } from './node.ts';

/** 兜底插件的固定名字。注册表必须恰好含有一个。 */
export const FALLBACK_BLOCK_NAME = 'fallback';

/** 插件没提供 `estimateHeight` 时用的占位高度（px）。 */
export const DEFAULT_BLOCK_HEIGHT = 24;

/** 任何块至少占这么高（px）。0 高的块会让高度索引退化。 */
export const MIN_BLOCK_HEIGHT = 1;

/** 挂载后拿到的手柄。`destroy` 必须清理定时器 / 监听 / 图表实例。 */
export interface BlockHandle {
  /** 窄失效时调用：只更新这一块，不重建。 */
  update?(node: RenderNode): void;
  /** 必须清理干净。虚拟化会频繁 destroy，漏一个监听就是一条泄漏。 */
  destroy(): void;
}

/**
 * 调用方（虚拟化）能给块插件的**额外能力**。
 *
 * 与 `block` 分开是因为来源不同：`block` 是"这一块是什么"（本模块自己就能给），
 * 而这里的每一样都得由**调用方**提供 —— 只有它知道挂载之后发生了什么。
 * 一律可选：插件必须能在没有它们的情况下工作，只是少了某一项行为。
 */
export interface BlockMountExtras {
  /**
   * 这一块**自己改了高度**（今天只有一处：用户展开了折叠的代码块）。
   *
   * 为什么必须由块上报，而不是让虚拟化自己发现：那件事**既不产生滚动事件、
   * 也不改变容器宽度**，`DocumentBody` 的两条触发源都收不到。收不到的后果是
   * 高度模型里那一块下面所有块的坐标全是旧的 —— 滚过去露出一片空白，
   * 而没有任何报错。
   *
   * 没注入就是"没人需要知道"（比如在裸 Node 里单测这一层），插件照旧工作。
   */
  readonly onHeightChange?: () => void;
  /**
   * 这一块**自己换了内容** —— 它的 DOM 子树被换掉了，而**高度不一定变**。
   *
   * 今天只有一个生产者：代码块的语法高亮（`makeCodeMounter`）。它是**异步**的，
   * 结果回来时 `paintHighlight` 会 `code.replaceChildren(...)` —— 也就是把原来
   * 那些文本节点换成一批新的。
   *
   * ## 为什么不能并进 `onHeightChange`
   *
   * 那一条的语义是"高度模型里这一块作废了，重新量一次"，而高亮**不改高度**
   * （`blocks.ts` 里那段"高度这件事要分三段看"）。并进去的代价不是"多量一次"
   * 那么简单：`onHeightChange` 会 `model.forget(index)`，于是每画完一块代码
   * 就作废一次实测高度、再走一遍补偿 —— 而补偿会去写 `scrollTop`，
   * 表现成"某块代码高亮画完的瞬间，视口自己挪了一下"。
   *
   * ## 谁需要它
   *
   * 叠在块上的**装饰**：它们拿着指向具体文本节点的 `Range`（逐字高亮就是这种，
   * 见 `apps/desktop/src/reading/find-paint.ts`），而节点一换，`Range` 就指着
   * 游离节点 —— 高亮**静默**消失（不报错，只是那一处不亮了）。
   * 收到这条通知的调用方该做的只有一件事：**重画一次**。
   *
   * 没注入就是"没人需要知道"（裸 Node 里单测这一层时就是这样），插件照旧工作。
   */
  readonly onContentChange?: () => void;
  /**
   * 表格"生成图表"（T10d）：把算好的 ` ```echarts ` 围栏插到该表格源码区间之后。
   *
   * 参数是**围栏串 + 表格源码区间**；算 option / 包围栏在 md-render（`table/chart.ts`），
   * 而"插进哪份源码 / 怎么标 dirty / 怎么保存"是应用层的事，故由调用方注入。
   * 没注入就是"没有落盘通路"（裸 Node 单测），表格 mounter 不建那颗按钮。
   */
  readonly onInsertChart?: (fence: string, range: BlockRange) => void;
}

/** 挂载时给的上下文。 */
export interface BlockMountContext extends BlockMountExtras {
  /** 这一块本身。 */
  readonly block: Block;
}

/**
 * 一条块插件。
 *
 * `mount` 是**可选**的，这是与实施方案 §4.2 的一处**已记录的偏离**：
 * §4.2 把 `mount` 画成必填，但那样一来"内置块插件表"就没法与 DOM 解耦 ——
 * 而 T1 的验收明确要求纯数据部分不碰 DOM。真实情况是：判定（`match`）、
 * 估算（`estimateHeight`）、重不重（`isHeavy`）三件事**今天就能用**，
 * 而各块真正的 DOM 渲染分别属于 T2（代码）/ T3（表格）/ T4（公式）。
 *
 * 于是约定：**没有 mounter 的插件是合法的**，`registry.mount()` 会给出
 * 一条点名的错误，而不是安静地挂出一块空白。等到各里程碑补上 mounter，
 * 它们会被填进 `blocks.ts` 的同一条记录里。
 */
export interface BlockPlugin {
  /** 唯一名字。也是 `resolve(block).name` 给出的"块类型"。 */
  readonly name: string;
  /** 冲突时高者胜。同优先级按 `name` 字典序升序（确定解，见头注）。 */
  readonly priority: number;
  /** 判定这一块归不归我处理。 */
  readonly match: (block: Block) => boolean;
  /** `true` → 视口优先 + 懒加载（图、表、图表这些重组件）。 */
  readonly isHeavy?: boolean;
  /** 虚拟化占位高度（px）。**出口会过非有限值守卫**。 */
  readonly estimateHeight?: (block: Block) => number;
  /** 把这一块挂到 `el` 上。没有它 = 这个里程碑还没实现真实渲染。 */
  readonly mount?: (el: HTMLElement, context: BlockMountContext) => BlockHandle;
}

/** 注册表。 */
export interface BlockRegistry {
  /** 解析出处理这一块的插件。**永远返回一条**（兜底也在里面）。 */
  resolve(block: Block): BlockPlugin;
  /** 这一块的估算高度（px）。永远是一个 ≥ `MIN_BLOCK_HEIGHT` 的有限数。 */
  estimateHeight(block: Block): number;
  /** 这一块要不要视口优先 / 懒加载。 */
  isHeavy(block: Block): boolean;
  /**
   * 把这一块挂到元素上。插件没有 mounter 时**抛错并点名**。
   *
   * @param extras 调用方能给的额外能力（见 `BlockMountExtras`）。
   */
  mount(block: Block, el: HTMLElement, extras?: BlockMountExtras): BlockHandle;
  /** 除兜底外的插件，按解析顺序（优先级降序、同优先级名字升序）。 */
  plugins(): readonly BlockPlugin[];
}

/** 注册表配置错误。名字重复、缺兜底这些都往这里归。 */
export class BlockRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockRegistryError';
  }
}

/** 解析顺序：优先级降序，同优先级按名字字典序升序。 */
function byResolutionOrder(a: BlockPlugin, b: BlockPlugin): number {
  if (a.priority !== b.priority) {
    // 降序。用减法而不是 `b.priority - a.priority`：减法在极大/极小值上会丢精度。
    return a.priority > b.priority ? -1 : 1;
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * 取出唯一那条兜底插件。
 *
 * 单独抽成函数的理由是类型：`noUncheckedIndexedAccess` 下 `list[0]` 是
 * `T | undefined`，而在闭包（`resolve`）里这个收窄是不成立的 —— 于是
 * `resolve` 的返回类型会退化成 `BlockPlugin | undefined`，把"永远返回一条"
 * 这个保证在类型层面丢掉。让这个函数的返回类型就是 `BlockPlugin`，
 * 保证才落得下去。
 */
function requireFallback(plugins: readonly BlockPlugin[]): BlockPlugin {
  const found = plugins.filter((plugin) => plugin.name === FALLBACK_BLOCK_NAME);
  const first = found[0];
  if (first === undefined || found.length !== 1) {
    throw new BlockRegistryError(
      `注册表必须恰好含有一条名为 "${FALLBACK_BLOCK_NAME}" 的兜底插件，实得 ${found.length} 条。` +
        `（漏一块等于页面上少一块内容 —— 兜底不允许靠"隐式默认值"。）`,
    );
  }
  return first;
}

/**
 * 建一张注册表。
 *
 * 配置错误一律**当场抛**，不留到运行时：名字重复会让一条插件静默失效，
 * 缺兜底会让"未匹配"变成一个 undefined。两者都属于"上线后才发现"的类型。
 */
export function createRegistry(plugins: readonly BlockPlugin[]): BlockRegistry {
  const seen = new Set<string>();
  for (const plugin of plugins) {
    if (seen.has(plugin.name)) {
      throw new BlockRegistryError(`块插件名重复：${plugin.name}（后面的会静默覆盖前面的，改掉其中一个）`);
    }
    seen.add(plugin.name);
  }

  const fallback = requireFallback(plugins);

  const ordered = plugins
    .filter((plugin) => plugin.name !== FALLBACK_BLOCK_NAME)
    .slice()
    .sort(byResolutionOrder);

  function resolve(block: Block): BlockPlugin {
    for (const plugin of ordered) {
      if (plugin.match(block)) {
        return plugin;
      }
    }
    return fallback;
  }

  return {
    resolve,
    estimateHeight(block) {
      const plugin = resolve(block);
      const estimate = plugin.estimateHeight?.(block);
      // 唯一出口处的守卫。三种坏值都落到默认高度上：
      //   undefined —— 插件没写估算
      //   非有限   —— NaN / ±Infinity（NaN 尤其危险：它会污染整棵高度索引）
      //   负数     —— 算错了
      if (estimate === undefined || !Number.isFinite(estimate) || estimate < 0) {
        return DEFAULT_BLOCK_HEIGHT;
      }
      return Math.max(MIN_BLOCK_HEIGHT, estimate);
    },
    isHeavy(block) {
      return resolve(block).isHeavy === true;
    },
    mount(block, el, extras) {
      const plugin = resolve(block);
      if (plugin.mount === undefined) {
        throw new BlockRegistryError(
          `块插件 "${plugin.name}" 还没有 mounter —— 不能安静地挂出一块空白。` +
            `各块的 DOM 渲染按里程碑补：代码 T2 · 表格 T3 · 公式 T4。`,
        );
      }
      // 展开而不是分支：`{ ...undefined }` 是合法的空展开，于是"调用方没提供"
      // 在上下文里就是"没有这个属性" —— 与 `exactOptionalPropertyTypes` 的
      // "缺席 ≠ 显式 undefined"那条区分正好对上。
      return plugin.mount(el, { block, ...extras });
    },
    plugins() {
      return ordered;
    },
  };
}
