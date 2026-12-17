/**
 * 命令面板的**清单与排序**（纯数据）。
 *
 * ## 清单的 `id` 就是 `SHORTCUTS` 的键 —— 这是刻意的
 *
 * 面板上每一条命令都对应一条已有的快捷键，所以这里**不另造一套命令名**：
 * `id` 的类型就是 `ShortcutName`。于是三件事从同一个真源派生，不可能分叉：
 *
 * | 用途 | 从哪儿来 |
 * |---|---|
 * | 键盘判定 | `SHORTCUTS`（`matchShortcut`） |
 * | 面板上显示的键位 | `commandHint` → `resolveAccelerator(SHORTCUTS[id])` |
 * | 执行 | `App.tsx` 的**同一个** `runCommand`（键盘与面板共用一条路） |
 *
 * ⚠️ 分叉的症状很具体：面板里点一下"保存"，而它和 `Mod+S` 走的不是同一条路 ——
 * 于是"面板里能存、快捷键存不了"或者反过来，而两边都没有报错。
 *
 * ## 穷尽性：清单 ∪ 排除 = **全部**快捷键
 *
 * 新加一条快捷键时只有两种收场：进面板，或者被显式写进 `NOT_IN_PALETTE`
 * 并说明理由。**没有第三种**（漏掉一条 = 面板上少一条命令，而它看起来只是"没做"）。
 * 这条由 `commands.test.ts` 里的表级不变量守着，不靠自觉。
 *
 * ## 空查询：**原样照抄声明顺序**，不过打分器、也不排序
 *
 * 面板打开的第一帧查询是空的。此时按分数排没有意义（全是 0），
 * 而按标题长度排会让清单看起来是随机的 —— 用户要的是"我熟悉的那个排布"。
 * 声明顺序就是那个排布：文档 → 视图 → 编辑（见 `COMMANDS` 里的注释）。
 *
 * ## 排序：三个判据，最后一条**依赖 `sort` 是稳定的**
 *
 * 1. 分数降序（`fuzzy` 给的）
 * 2. 标题短者优先 —— 只是**次序**判据，不是"短的更好"
 * 3. 完全同分同长时，保持 `COMMANDS` 的声明顺序
 *
 * 第 3 条不是靠 `sort` 的实现细节：`Array.prototype.sort` **自 ES2019 起
 * 规范要求稳定**。用例里有一条真的同分同长的组合（两条三态命令）钉着它 ——
 * 换成不稳定的排序，那一条会红。
 *
 * ## ⚠️ 选中项的夹取与环绕**不在本文件**
 *
 * 它们在 `shell/selection.ts`。T9d 第二批的查找栏要同一件事，于是把它们
 * 搬到了那份共用的纯数据里（理由见那个文件的头注）。本文件只剩
 * "清单是什么、怎么过滤排序、面板开着时谁让路"。
 */

import { MESSAGE_KEYS, type MessageKey } from '@markdownbuddy/md-render';

import {
  type Platform,
  resolveAccelerator,
  SHORTCUTS,
  type ShortcutName,
} from '../app/accelerator.ts';
import { t } from '../locales/i18n.ts';
import { fuzzyMatch, type FuzzyMatch } from './fuzzy.ts';
import { TAB_SHORTCUT_NAMES } from './tabs.ts';

/** 面板上的一条命令。 */
export interface CommandEntry {
  /** 与 `SHORTCUTS` 的键同一个标识符 —— 见文件头注。 */
  readonly id: ShortcutName;
  /** 面板上那一行字。用户搜的就是它，所以**标题要写得能被搜到**。 */
  /**
   * 面板上那一行字的**键**。
   *
   * ⚠️ T12d2：这里存**键**而不是字 —— 它是一张模块级的常量表，
   * 写死一个字符串的话会在 import 那一刻就把字翻好，切语言时永远不会变。
   * 用户搜的就是它，所以搜索那一步必须**现取现查**（见 `filterCommands`）。
   */
  readonly titleKey: MessageKey;
}

/**
 * 命令清单。
 *
 * 顺序即"空查询时的展示顺序"，按**用途分组**排（组内按常用程度）：
 * 文档（打开 / 保存）→ 标签（新开 / 关闭）→ 视图与导航（查找 / 大纲 / 字号）→ 编辑（三态）。
 * ⚠️ 今天**没有**分组标题这个字段：十几条命令还看不出需要它，
 * 而一个没有读者的字段等于一句谎话（真加了分组，再连标题一起加）。
 *
 * ⚠️ 三态那两条的标题写成"往前 / 往后一档"而不是"切到编辑态"：
 * 这两条是**循环**的（阅读 → 编辑 → 源码 → 阅读），写成"切到编辑态"会在
 * 源码态上撒谎。标题里带箭头就是把循环写出来 —— 面板比工具栏宽，写得起。
 */
export const COMMANDS: readonly CommandEntry[] = [
  { id: 'openDocument', titleKey: MESSAGE_KEYS.commandOpen },
  { id: 'createDocument', titleKey: MESSAGE_KEYS.commandCreate },
  { id: 'saveDocument', titleKey: MESSAGE_KEYS.commandSave },
  { id: 'saveAs', titleKey: MESSAGE_KEYS.saveAs },
  /**
   * ⚠️ 标题里写"**在新标签中**"而不是"新建标签"：本批的标签**必然**对应一个
   * 真实文件（`shell/tabs.ts` 头注讲了为什么不做空白草稿），所以这一条点下去
   * 弹的是文件对话框，不是造一个空标签。写成"新建标签"会让用户期待一个空白页。
   */
  { id: 'newTab', titleKey: MESSAGE_KEYS.commandNewTab },
  /**
   * ⚠️ 标题写"当前标签页"而不是"当前文件"：这条命令在**标签栏只有一个**时
   * 也照样能按（那就是关掉这份文档、退回空状态），而"关闭当前文件"读起来
   * 像是"把文件删了"。同理它不叫"关闭窗口" —— 那是另一件事，本批没做。
   */
  { id: 'closeTab', titleKey: MESSAGE_KEYS.commandCloseTab },
  /**
   * ⚠️ 这一条在**阅读态**打开外壳查找栏；编辑 / 源码态由
   * `@codemirror/search` 在编辑器自己的目标阶段接管同一个键位。全局派发器
   * 看到 CodeMirror 已消费事件后会让路，不会再把阅读态栏的状态带进来。
   */
  { id: 'findInDocument', titleKey: MESSAGE_KEYS.commandFind },
  { id: 'toggleOutline', titleKey: MESSAGE_KEYS.commandToggleOutline },
  { id: 'zoomIn', titleKey: MESSAGE_KEYS.commandZoomIn },
  { id: 'zoomOut', titleKey: MESSAGE_KEYS.commandZoomOut },
  { id: 'resetZoom', titleKey: MESSAGE_KEYS.commandResetZoom },
  /**
   * 行内批注（T11e 的接线批）。放在"编辑"这一组的最前面 ——
   * 它是**改文档**的动作，与下面两条"切档"不是一类（那两条只改你看见什么）。
   *
   * ⚠️ 面板里点它**与按 `Mod+Shift+R` 走同一条路**（`App.tsx` 的 `runCommand`），
   * 而它只对"编辑器里当前选中的那一段"有意义：阅读态点它会得到一句
   * "批注要在编辑态插入"。这正是 `NOT_IN_PALETTE` 那三条拒绝理由里
   * **不适用**于它的地方 —— 它的效果取决于选区，而选区是用户此刻手上的东西，
   * 不是面板能替他决定的（那三条拒的是"点了没反应的常驻项"）。
   */
  { id: 'insertAnnotation', titleKey: MESSAGE_KEYS.commandInsertAnnotation },
  { id: 'toggleEdit', titleKey: MESSAGE_KEYS.commandNextMode },
  { id: 'toggleSource', titleKey: MESSAGE_KEYS.commandPrevMode },
];

/**
 * 有快捷键、但**不列进面板**的命令。
 *
 * ## 面板不该把自己列进去
 *
 * 在面板里选中"打开命令面板"只能是把面板关掉，而那不是用户点它的意图。
 *
 * ## `Mod+1`…`Mod+9` 那九条也不进（T9d 第三批）
 *
 * 三条理由，缺一条都不足以拒绝它们：
 *
 * 1. **它们只有在标签够多时才有意义**，而面板**不反映这个状态** —— 只有 3 个
 *    标签时清单里照样列着"跳到第 7 个标签"，点下去什么都不发生。一个按了没反应的
 *    菜单项比没有这一项更糟（`Toolbar.tsx` 头注对编辑态那个灰掉的大纲按钮
 *    说的是同一件事：留着"按下去没反应"的东西不如不留）。
 * 2. **九条同形命令会把清单淹掉**：清单从 11 条变成 20 条，而"打开文件"这种
 *    真正高频的命令会被挤到下面 —— 面板的第一屏是最贵的空间。
 * 3. **它们的入口不是"找命令"，是肌肉记忆**：用户按 `Mod+3` 之前就知道自己要
 *    第 3 个标签，不会先在面板里搜"跳到第 3 个标签"。
 *
 * ⚠️ 名字清单从 `shell/tabs.ts` 的 `TAB_SHORTCUT_NAMES` 来（不在这里再抄九遍）——
 * 那份清单同时是 `App.tsx` 的 `case` 标签的来源，三处因此只有一个真源。
 */
export const NOT_IN_PALETTE: readonly ShortcutName[] = [
  'openPalette',
  ...TAB_SHORTCUT_NAMES,
];

/**
 * 这条命令的键位在界面上该怎么写。
 *
 * 从 `SHORTCUTS` 派生（`resolveAccelerator` 认平台），所以面板上的提示与
 * 真正生效的键位**必然**是同一件事。写死 `'⌘K'` 的症状是 Windows 用户看到
 * macOS 的键位，而提示里那串字按下去什么都不会发生、也不报错。
 */
export function commandHint(id: ShortcutName, platform: Platform): string {
  return resolveAccelerator(platform, SHORTCUTS[id]);
}

/** 一条命中的命令，带着它是怎么被命中的。 */
export interface CommandHit {
  readonly command: CommandEntry;
  readonly match: FuzzyMatch;
}

/**
 * 两条命中谁排前面。
 *
 * ⚠️ 最后那个 `title.length` 用的是 **UTF-16 长度**，不是码点数。它是次序判据
 * 而不是度量：我们的文案全是 BMP 字符，两者相等；真出现代理对时，它最多让两条
 * **同分**命令的先后不合直觉，不会出错。为它引入一次 `Array.from` 不值得。
 */
export function compareCommandHits(a: CommandHit, b: CommandHit): number {
  if (a.match.score !== b.match.score) {
    return b.match.score - a.match.score;
  }
  return t(a.command.titleKey).length - t(b.command.titleKey).length;
}

/**
 * 按查询过滤并排序。
 *
 * 空查询（含只打了空格 —— 见下面那条 `trim`）交回**全部**，按声明顺序。
 * 一条都没匹配上时交回**空数组**，而不是"全都交回来"：面板据此显示一行
 * "没有匹配的命令"，那比给一份不相关的清单诚实。
 */
interface CommandContext { file: boolean; trial: boolean; editing: boolean }

export function available(id: ShortcutName, context: CommandContext) {
  switch (id) {
    case 'saveDocument': return context.file || context.trial;
    case 'saveAs':
    case 'closeTab':
    case 'findInDocument':
    case 'zoomIn':
    case 'zoomOut':
    case 'resetZoom': return context.file;
    case 'insertAnnotation': return context.file && context.editing;
    case 'toggleOutline': return context.file && !context.editing;
    default: return true;
  }
}

export function filterCommands(query: string, context?: CommandContext): readonly CommandHit[] {
  const commands = context ? COMMANDS.filter(command => available(command.id, context)).map(command =>
    !context.file && command.id === 'saveDocument' ? { ...command, titleKey: MESSAGE_KEYS.startDemoSave } : command)
    : COMMANDS;
  // ⚠️ 先 `trim`：只打了空格时按"什么都没输入"处理。不 trim 的话清单会瞬间
  // 空掉（空格在标题里几乎不出现），而用户只是手滑按了一下空格键。
  const wanted = query.trim();

  if (wanted.length === 0) {
    return commands.map((command) => ({ command, match: { score: 0, positions: [] } }));
  }

  const hits: CommandHit[] = [];
  for (const command of commands) {
    const match = fuzzyMatch(wanted, t(command.titleKey));
    if (match !== null) {
      hits.push({ command, match });
    }
  }

  // 稳定的排序（规范保证）⇒ 完全同分同长的两条保持声明顺序。
  return hits.sort(compareCommandHits);
}

/**
 * 面板开着的时候，这条快捷键还能不能走。
 *
 * **只有它自己**（用来把面板关掉）。其余一律让路 —— 理由不是洁癖：
 * 面板里有一个输入框，用户正在打字，而全局处理器认的是"命令键 + 字母"、
 * **不认焦点在哪**。不让路的话，用户在搜索框里按 `Mod+S` 会**把文档存盘**、
 * 按 `Mod+O` 会**弹出文件对话框**，而他以为自己在搜索。
 *
 * 写成函数而不是在 `App.tsx` 里写一句 `if`：这一条是**整张表的性质**
 *（"除它自己以外全让路"），用例可以拿 `SHORTCUTS` 遍历着验，
 * 而写在组件里就只能靠真机按。
 */
export function shortcutWhilePaletteOpen(shortcut: ShortcutName): boolean {
  return shortcut === 'openPalette';
}
