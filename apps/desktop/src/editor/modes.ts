/**
 * 三态里"挂编辑器的那两档"的**纯数据**部分 —— 零 React、零 CodeMirror。
 *
 * ## 为什么这些判断要从 `App.tsx` 里搬出来
 *
 * "按了 `Mod+E` 之后下一档是哪一档"是个**决策**，而组件里那个 `switch`
 * 是**接线**。决策留在组件里，它就只能靠"真按一下看对不对"来验
 * （`docs/02` §4.3：判据先纯数据、后接线）。所以三条判断都搬到这里，
 * 组件只负责调用 —— 与 `mapping.ts` 把"某个种类渲染成什么"从
 * `livePreview.ts` 里抽出来是同一个动作。
 *
 * ## `EditorMode` 与 `ViewMode` 的关系
 *
 * `ViewMode` 有三档，其中阅读态显示 `DocumentBody`；编辑器实例从首次编辑起常驻，
 * 阅读态只隐藏它，以保留撤销历史和编辑滚动位置。`EditorMode` 就是另外两档。
 * 这个划分由 `isEditorMode` 的收窄守卫表达，
 * 而"划分对不对"由 `modes.test.ts` 的**分划断言**守着 —— 将来 `ViewMode`
 * 多一档而这里没跟上时，那条断言会红。
 *
 * ⚠️ `ViewMode` 是从 `app/preferences.ts` **借来的**，不是这里定义的。
 * 三态的取值、标签、顺序都是偏好层的资产（它们要进 localStorage、要跨会话），
 * 在这里再定义一份就是第二份口径 —— 而两份顺序表不一致的症状是
 * "按 `Mod+E` 跳到的档与工具栏上看到的顺序对不上"，两处各看一半都很正常。
 */

import { type ShortcutName } from '../app/accelerator.ts';
import { DEFAULT_PREFERENCES, VIEW_MODE_CHOICES, type ViewMode } from '../app/preferences.ts';

/** 挂编辑器的那两档。 */
export type EditorMode = 'edit' | 'source';

/**
 * `ViewMode` → 是不是"挂编辑器的那一档"。
 *
 * 写成**收窄守卫**（`mode is EditorMode`）而不是返回 `boolean`，是为了让
 * "已经判断过了"这件事进类型系统：`if (isEditorMode(mode))` 之后 `mode` 就是
 * `EditorMode`，`livePreviewEnabled(mode)` 才接得上。写成 `boolean` 的话
 * 每个调用点都得再写一次 `as EditorMode` —— 那等于把守卫的活推给调用方，
 * 而调用方会写错。
 */
export function isEditorMode(mode: ViewMode): mode is EditorMode {
  return mode === 'edit' || mode === 'source';
}

/**
 * 给常驻的 `EditorPane` 一个可用的内部档位。
 *
 * 阅读态没有自己的 CodeMirror 档位；它只显示阅读面板、隐藏编辑器。
 * 隐藏期间使用源码态，避免后台继续运行实时预览协调者；底座仍然保留，
 * 所以撤销历史和编辑滚动位置不会因为阅读态切换而销毁。
 */
export function mountedEditorMode(mode: ViewMode): EditorMode {
  return mode === 'edit' ? 'edit' : 'source';
}

/**
 * 这一档要不要挂**实时预览**（装饰 `StateField` + 协调者）。
 *
 * 这是"编辑器该带什么"那条口径的**唯一**出口，`editorExtensions` 是唯一调用方。
 *
 * ⚠️ 源码态**没有**实时预览，也就是源码态**一个字都不藏、一个部件都不插** ——
 * 这是"源码态"这三个字的全部含义。判据不能只靠"看着像"：
 * 装饰的 `StateField` 不在扩展里时，往 state 里派它的 effect **不抛、
 * 静默丢弃**（实测 `@codemirror/state` 6.7.5），所以症状是
 * "切到源码态看到的还是渲染后的样子"，**没有任何报错**。
 * 唯一能听见这件事的方式是问"那个 field 在不在"。
 */
export function livePreviewEnabled(mode: EditorMode): boolean {
  return mode === 'edit';
}

/**
 * 循环顺序 = 界面上三档的顺序（`VIEW_MODE_CHOICES`，由浅到深）。
 *
 * ⚠️ 这里**借用**偏好层那张表，不另立一份（理由见文件头注）。
 * 借用的代价是"改界面顺序会连带改循环方向"，而那**正是想要的**：
 * 两者本来就该一致。
 */
const CYCLE: readonly ViewMode[] = VIEW_MODE_CHOICES;

function step(mode: ViewMode, delta: 1 | -1): ViewMode {
  const index = CYCLE.indexOf(mode);
  if (index < 0) {
    // 运行时来的垃圾值（会话文件是用户可以手改的）。退回默认档，与
    // `normalizeViewMode` 认不出来时交回 `null` 是同一个立场：
    // 宁可回到阅读态，也别让工具栏与面板显示两个不同的档。
    return DEFAULT_PREFERENCES.mode;
  }
  return CYCLE[(index + delta + CYCLE.length) % CYCLE.length] ?? DEFAULT_PREFERENCES.mode;
}

/**
 * `Mod+E` —— 往前一档：阅读 → 编辑 → 源码 → 阅读。
 *
 * ## 为什么是循环，不是"阅读 ⇄ 编辑"两态互切
 *
 * 两态互切的话，源码态就**没有键能出去**（只能去点工具栏）。而循环让两条键
 * **永远都有意义**，并且从默认档出发正好是两条直达编辑器的路：
 * `Mod+E` → 编辑、`Mod+Shift+E` → 源码。这是 `SHORTCUTS` 里
 * `toggleEdit` / `toggleSource` 那两条名字的由来 —— 名字说的是"去哪一档"，
 * 实现是"往哪个方向走一格"。
 */
export function nextViewMode(mode: ViewMode): ViewMode {
  return step(mode, 1);
}

/** `Mod+Shift+E` —— 往后一档：阅读 → 源码 → 编辑 → 阅读。 */
export function previousViewMode(mode: ViewMode): ViewMode {
  return step(mode, -1);
}

/**
 * **从默认档（阅读）出发**，哪条快捷键能到这一档。
 *
 * 工具栏上的三态切换器用它给每一档标键位。这里交回的是**键名**而不是显示串 ——
 * 显示串由 `accelerator.ts` 的 `resolveAccelerator` 渲染。这正是那个文件头注
 * 说的"判定与显示必须从同一张表派生"：分开写的症状是提示里写着 `⌘E`
 * 而处理器在等 `Ctrl+E`，按下去没反应、也没有任何报错。
 *
 * ⚠️ 阅读态交回 `null`：它是默认档，**没有一条键"到"它**。两条键都是循环，
 * 从别的档按下去确实会绕回阅读态，但那是"循环的副产品"，不是"到阅读态的键" ——
 * 在它旁边标一个 `⌘E` 会让用户以为"按 ⌘E 总是回到阅读"，而实际上从编辑态按
 * `⌘E` 到的是源码态。
 *
 * ⚠️ 这条映射与 `nextViewMode` / `previousViewMode` 的一致性由 `modes.test.ts`
 * 里一条断言钉着。写错的症状是"工具栏上标的键位按下去到的是另一档"——
 * 而两处各看一半都很正常，没人会同时怀疑它们。
 */
export function shortcutForMode(mode: ViewMode): ShortcutName | null {
  if (mode === 'edit') {
    return 'toggleEdit';
  }
  if (mode === 'source') {
    return 'toggleSource';
  }
  return null;
}
