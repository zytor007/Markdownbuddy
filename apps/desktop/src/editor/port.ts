/**
 * 编辑态的**渲染端口** —— `WidgetPort` 的真生产者。
 *
 * `livePreview.ts` 把 widget 的 DOM 造法留成了一个口子（`WidgetPort.create`），
 * 这里就是那个口子的唯一实现。它回答一个问题：
 *
 * > 一段 Markdown 源码，怎么变成 DOM？
 *
 * ## 答案：和阅读态**一模一样**的那条路
 *
 * `renderDocument` → `splitBlocks` → `createNode` → `BLOCKS.mount`。
 * 与 `reading/virtual.ts` 的 `attachBlocks` 是同一套，而且用的是**同一个**
 * `BLOCKS` 常量（`reading/blocks.ts` 里那份"应用唯一的块注册表"）与同一个
 * `MOUNT_OPTIONS`（`reading/math.ts`）。
 *
 * 不共用的话，编辑态的代码块与阅读态的代码块会**各自演化**：复制按钮的文案、
 * 折叠阈值、高亮的降级形态、图块的主题重绘 —— 每一处都要改两遍，而漏掉一遍
 * 的症状是"切到编辑态看起来是另一个应用"。
 *
 * ## 为什么决策与组装分开
 *
 * 本仓没有 `.test.tsx`、也没有 jsdom（`session.ts` 头注里那张表数过这件事）。
 * 所以凡是写在 `create` 里的判断，都只能靠真机上看。而"该造什么"是**决策**，
 * 可以在裸 Node 里断言；"怎么造"才是机制。于是：
 *
 * | 导出 | 是什么 | 判据在哪 |
 * |---|---|---|
 * | `widgetPlan(input)` | 该造什么：显源码 / 复选框 / 一个渲染块 | `port.test.ts`，**零 DOM** |
 * | `taskChecked(marker)` | `[x]` → `true` | 同上 |
 * | `createEditorPort(doc, registry)` | 怎么造（薄） | `port.test.ts`，走 `md-render` 的替身 DOM |
 *
 * 这与 `mapping.ts` 把"某个种类渲染成什么"从 `livePreview.ts` 里抽出来是同一个动作。
 *
 * ## ⚠️ 三个容易写错、且**不报错**的地方
 *
 * 1. **`task` 的文本只有三个字符。** lezer 的 `TaskMarker` 节点覆盖的正好是
 *    `[x]`（实测 `- [x] foo` → `[2, 5)`），而 `md-render` 的 `matchTaskMarker`
 *    是为"列表项段落开头"写的 —— 它的匹配式末尾带一个**后视空白**
 *    （`(?=[ \t\v\f])`，因为 `- [x]` 单独一行按 GFM **不是**任务项）。
 *    直接把 `[x]` 喂进去恒得 `null`，而症状是"任务列表在编辑态不显示复选框"。
 *    见 `taskChecked` 里那三行。
 * 2. **块挂载的手柄要接到 `__cancel` 上。** `MarkdownWidget.destroy()` 的全部职责
 *    就是调端口挂在 DOM 上的那个 `__cancel`；不接的话，图块实例、代码块的
 *    监听、定时器都不会被清理 —— 那是内存泄漏，**不报错**（工作约定 21）。
 * 3. **造不出东西时要**如实降级**成源码，不能返回一个空元素。**
 *    空元素的症状是"那一块在编辑态是**一片空白**"，看起来像渲染器坏了。
 *
 * ## ⚠️ 已知缺口（记在 `docs/04` §2.3）
 *
 * * **挂载那一刻元素还没进文档。** CM 是先调 `toDOM()`、再把结果插进去的，
 *   所以 `BLOCKS.mount` 里任何 `getBoundingClientRect()` 读到的都是 0×0。
 *   今天只有图块吃这个（`graphViewport` 会退回 `GRAPH_FALLBACK_VIEWPORT`），
 *   症状是"编辑态里的图按兜底尺寸画"。修法要用上 `__cancel` 那条推迟挂载的路
 *   （`livePreview.ts` 的注里已经预告过它），但**先要在真机上确认症状**——
 *   本批没有编辑器接线（#35 才有），现在改等于照猜写代码。
 * * **`reading/` 这个目录名已经不准确**：`blocks.ts` 与 `math.ts` 现在是
 *   两种模式共用的。改名会动十几个文件，是独立一批。
 */

import {
  checkbox,
  createNode,
  matchTaskMarker,
  renderDocument,
  splitBlocks,
  type Block,
  type BlockHandle,
  type BlockRegistry,
} from '@markdownbuddy/md-render';
import { decorationScopeOf, type DecorationKind } from '@markdownbuddy/md-editor';

import { BLOCKS } from '../reading/blocks.ts';
import { MOUNT_OPTIONS } from '../reading/math.ts';
import { type WidgetPort } from './livePreview.ts';

// ---------------------------------------------------------------------------
// 决策（零 DOM）
// ---------------------------------------------------------------------------

/**
 * 这个 widget 该造什么。
 *
 * 三档互斥，没有"兼有"的情况 —— 所以用可辨识联合而不是"三个可选字段"：
 * 后者允许"一个 widget 既是复选框又是渲染块"这种说不通的状态存在。
 */
export type WidgetPlan =
  /** 显源码（`showsSource`，或降级）。 */
  | { readonly kind: 'source' }
  /** 一个复选框（`task`）。 */
  | { readonly kind: 'checkbox'; readonly checked: boolean }
  /** 一个渲染块（围栏）。**恰好一个** —— 见 `widgetPlan` 里那段。 */
  | { readonly kind: 'block'; readonly block: Block };

export interface WidgetPlanInput {
  readonly kind: DecorationKind;
  readonly text: string;
  readonly showsSource: boolean;
}

/**
 * `TaskMarker` 节点的文本（`[x]`）→ 勾没勾。认不出来交回 `null`。
 *
 * ## 为什么末尾要补一个空格
 *
 * 因为两边的**位置**不同：
 *
 * | | 覆盖范围 | 语义 |
 * |---|---|---|
 * | lezer 的 `TaskMarker` 节点 | 正好 `[x]` 三个字符 | "这里有个任务标记" |
 * | `matchTaskMarker` 的入参 | 列表项段落开头**往后一整段** | "这一项是不是任务项" |
 *
 * 后者的匹配式（`tasklist.ts` 的 `MARKER_PATTERN`）末尾是 `(?=[ \t\v\f])` ——
 * 那个后视是**有意义**的：GFM 规定 `- [x]` 单独一行（后面什么都没有）
 * **不算**任务项。所以直接把 `[x]` 喂进去恒得 `null`。
 *
 * 补一个空格就是在还原那个位置。判定规则本身仍然只有 `tasklist.ts` 那一份
 * —— 这里不写第二份正则（两份口径会一起错，工作约定 7）。
 *
 * ## ⚠️ 为什么"lezer 认了、md-render 未必认"这件事不需要额外处理
 *
 * 实测九种写法（`- [x] foo` / `- [x]` / `- [x]foo` / `-[x] foo` / `- [x]  foo` /
 * `1. [x] a` / `- [y] a` / `- [xx] a` / `- [ ] foo`）：lezer 有没有 `TaskMarker`
 * 节点，与 md-render 有没有渲染出 `<input>`，**逐条一致、零分叉**。
 * 所以"两套解析器在任务列表边界上是否同口径"这一条是**验过的**，不是假设。
 * （这条对照属于 T9b §36 的清单。）
 */
export function taskChecked(marker: string): boolean | null {
  return matchTaskMarker(`${marker} `)?.checked ?? null;
}

/**
 * 这个 widget 该造什么。**这是本模块唯一的决策点。**
 *
 * 三档的判据各自对应一种坏法：
 *
 * * `showsSource` → 显源码。今天**没有生产者**（`livePreview.ts` 恒传 `false`），
 *   T9c 的表格 widget 是第一个。届时它的含义要重新确认一次：对表格来说，
 *   "显源码"大概不是"显示 `| a | b |`"，而是"显示可编辑表单"。
 * * `task` → 复选框。`taskChecked` 认不出来就降级成源码，**不是**当成未勾选
 *   —— 后者会凭空造出一个用户没写过的状态。
 * * 围栏 → 渲染块。**只接受恰好一块**：围栏按定义就是一个块，多于一块说明
 *   `text` 不是一段围栏（比如装饰区间算错了）。那时降级成源码，因为"把三块
 *   塞进一个 widget"是不可能的（一个 widget 一个 DOM 根）。
 * * 其余 13 个种类 → 源码。它们在 `mapping.ts` 的 `RENDER_MODES` 里本来就不是
 *   `widget` 形态，走不到这里；真走到了说明那张表与调用方分叉了，而"显源码"
 *   是唯一不会更坏的落点（不会静默丢内容）。
 */
export function widgetPlan(input: WidgetPlanInput): WidgetPlan {
  if (input.showsSource) {
    return { kind: 'source' };
  }

  if (input.kind === 'task') {
    const checked = taskChecked(input.text);
    return checked === null ? { kind: 'source' } : { kind: 'checkbox', checked };
  }

  if (input.kind === 'code-fence' || input.kind === 'graph-fence') {
    const blocks = splitBlocks(renderDocument(input.text).nodes);
    const only = blocks[0];
    return blocks.length === 1 && only !== undefined
      ? { kind: 'block', block: only }
      : { kind: 'source' };
  }

  return { kind: 'source' };
}

// ---------------------------------------------------------------------------
// 组装（要 DOM）
// ---------------------------------------------------------------------------

/**
 * 造一个端口。
 *
 * @param doc 建节点用的文档。默认取全局 `document`；测试传替身
 *   （`@markdownbuddy/md-render/fake-dom`）—— 与 `md-render` 的
 *   `createNode(node, doc, options)` 同一个口径。
 * @param registry 块注册表。默认就是应用唯一那一份 `BLOCKS` —— 编辑态与阅读态
 *   共用它是**设计**（见文件头注），测试注入替身是为了不把代码高亮 / 图块引擎
 *   整条链拉进来。
 */
export function createEditorPort(
  doc: Document = document,
  registry: BlockRegistry = BLOCKS,
): WidgetPort {
  return {
    create(input): HTMLElement {
      const plan = widgetPlan(input);

      if (plan.kind === 'checkbox') {
        // 与阅读态**同一个** `checkbox()` —— 属性表（含 `checked` / `disabled` /
        // `type` 的顺序）只有一份，那个顺序是逐字节比对 GFM 规范用的。
        return createNode(checkbox(plan.checked), doc) as unknown as HTMLElement;
      }

      if (plan.kind === 'block') {
        // 与 `virtual.ts` 的 `attachBlocks` 逐字一致的两步：建树、有 mounter 才挂。
        // ⚠️ 判据是"有没有 mounter"，**不是**"重不重"（`isHeavy`）——
        // 拿 `isHeavy` 筛会抛"还没有 mounter"这种看起来像 bug 的配置错误。
        const element = createNode(plan.block.node, doc, MOUNT_OPTIONS) as unknown as HTMLElement;
        if (registry.resolve(plan.block).mount !== undefined) {
          const handle: BlockHandle = registry.mount(plan.block, element);
          // 见文件头注第 2 条：不接这一句，`MarkdownWidget.destroy()` 就是空实现。
          (element as { __cancel?: () => void }).__cancel = (): void => {
            handle.destroy();
          };
        }
        return element;
      }

      // 降级 / `showsSource`：把源码原样显示出来。
      // 块级用 `<pre>`（换行有意义）、行内用 `<span>`（块元素塞进一行会撑坏版式）。
      // 判据复用 `md-editor` 的 `decorationScopeOf`，不在这里另写一张表。
      const element = doc.createElement(decorationScopeOf(input.kind) === 'inline' ? 'span' : 'pre');
      element.textContent = input.text;
      return element;
    },
  };
}
