/**
 * `@markdownbuddy/md-editor` —— 编辑内核的**纯数据层**。
 *
 * **零 CodeMirror、零 DOM 依赖。** 这一层回答"要在哪些区间上放哪种装饰"，
 * 不回答"装饰怎么画"。后者的接线在 `apps/desktop/src/editor/`。
 *
 * 分层的判据很硬：本包的 `package.json` **没有 `dependencies`**
 * （`@lezer/markdown` 只在 `devDependencies` 里，供 `kinds.test.ts` 用真语法树
 * 校验节点名表）。`pnpm licenses:js` 与 `pnpm test` 都会在有人加运行时依赖时
 * 立刻暴露出来。
 *
 * ## 为什么这层必须存在（而不是把装饰计划写进 CM 的 ViewPlugin 里）
 *
 * CodeMirror 的装饰系统几乎无法在无浏览器环境里断言：`EditorView` /
 * `DecorationSet` 都要真 DOM。把"区间计算"（纯算术）与"装饰渲染"（要 DOM）
 * 混在一起，等于让"区间算错了"这件事**只能在真机上被发现** —— 而它恰恰是
 * 最容易错、后果最静默的一类（错一格的症状是"某一行少藏了两个星号"）。
 *
 * 于是：**区间与合并规则全在这里**，接线层只剩"把中性形状转成 CM 类型"。
 */

export {
  rangeContains,
  rangesIntersect,
  walkSyntax,
  type SourceRange,
  type SyntaxNode,
} from './syntax.ts';

export { fromLezerTree, type TreeLikeNode } from './adapt.ts';

export {
  DECORATION_KINDS,
  DECORATION_SCOPES,
  decorationKindFor,
  decorationScopeOf,
  fenceInfoOf,
  hasLinkDestination,
  isBlockScope,
  isVisible,
  type DecorationKind,
  type DecorationScope,
} from './kinds.ts';

export {
  isLineAligned,
  lineEndAt,
  lineStartAt,
  lineStartsIn,
  normalizeToLines,
} from './lines.ts';

export {
  EMPTY_PLAN,
  MATH_BLOCKED_NODES,
  MATH_BLOCK_BLOCKED_NODES,
  compareSpecs,
  mergeDecorations,
  planDecorations,
  type DecorationPlan,
  type DecorationSpec,
  type PlanInput,
} from './plan.ts';

export {
  collectBlockLayout,
  type LineContentResolver,
} from './prefix.ts';

export {
  checkPlan,
  lineRanges,
  lineRoleProfile,
  sameLineRoles,
  type LineRange,
  type LineRole,
  type PlanViolation,
} from './invariants.ts';

export {
  diffPlans,
  initialGateState,
  planDistance,
  planGate,
  plansEqual,
  specKey,
  widgetKey,
  type GateState,
  type PlanDiff,
} from './diff.ts';

export {
  cellAt,
  cellAtOffset,
  nextCell,
  prevCell,
  readTableCells,
  tableAt,
  tableOnLine,
  type CellLookup,
  type CellRef,
  type TableCells,
  type TableRowCells,
} from './table.ts';

export {
  ANNOTATION_CLOSE,
  ANNOTATION_OPEN,
  buildAnnotation,
  insertAnnotation,
  parseAnnotations,
  removeAnnotations,
  selectionRejection,
  stripAnnotations,
  type Annotation,
  type AnnotationBuild,
  type AnnotationInsert,
  type AnnotationRejection,
  type SelectionRejection,
} from './annotate.ts';

export {
  definitionLabels,
  isDefinedReference,
  normalizeReferenceLabel,
  referenceLabelOf,
} from './references.ts';
