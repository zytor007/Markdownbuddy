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
 * ## 排序：四个判据，最后一条**依赖 `sort` 是稳定的**
 *
 * 1. 分数降序（`fuzzy` 给的）
 * 2. 标题短者优先 —— 只是**次序**判据，不是"短的更好"
 * 3. 完全同分同长时，保持 `COMMANDS` 的声明顺序
 *
 * 第 3 条不是靠 `sort` 的实现细节：`Array.prototype.sort` **自 ES2019 起
 * 规范要求稳定**。用例里有一条真的同分同长的组合（两条三态命令）钉着它 ——
 * 换成不稳定的排序，那一条会红。
 */

import {
  type Platform,
  resolveAccelerator,
  SHORTCUTS,
  type ShortcutName,
} from '../app/accelerator.ts';
import { fuzzyMatch, type FuzzyMatch } from './fuzzy.ts';

/** 面板上的一条命令。 */
export interface CommandEntry {
  /** 与 `SHORTCUTS` 的键同一个标识符 —— 见文件头注。 */
  readonly id: ShortcutName;
  /** 面板上那一行字。用户搜的就是它，所以**标题要写得能被搜到**。 */
  readonly title: string;
}

/**
 * 命令清单。
 *
 * 顺序即"空查询时的展示顺序"，按**用途分组**排（组内按常用程度）：
 * 文档（打开 / 保存）→ 视图（大纲 / 字号）→ 编辑（三态）。
 * ⚠️ 今天**没有**分组标题这个字段：8 条命令还看不出需要它，
 * 而一个没有读者的字段等于一句谎话（真加了分组，再连标题一起加）。
 *
 * ⚠️ 三态那两条的标题写成"往前 / 往后一档"而不是"切到编辑态"：
 * 这两条是**循环**的（阅读 → 编辑 → 源码 → 阅读），写成"切到编辑态"会在
 * 源码态上撒谎。标题里带箭头就是把循环写出来 —— 面板比工具栏宽，写得起。
 */
export const COMMANDS: readonly CommandEntry[] = [
  { id: 'openDocument', title: '打开文件…' },
  { id: 'saveDocument', title: '保存到磁盘' },
  { id: 'toggleOutline', title: '切换大纲侧栏' },
  { id: 'zoomIn', title: '增大正文字号' },
  { id: 'zoomOut', title: '减小正文字号' },
  { id: 'resetZoom', title: '字号复位为 100%' },
  { id: 'toggleEdit', title: '切到下一档（阅读 → 编辑 → 源码）' },
  { id: 'toggleSource', title: '切到上一档（阅读 → 源码 → 编辑）' },
];

/**
 * 有快捷键、但**不列进面板**的命令。
 *
 * 今天只有一条：面板不该把自己列进去 —— 在面板里选中"打开命令面板"
 * 只能是把面板关掉，而那不是用户点它的意图。
 */
export const NOT_IN_PALETTE: readonly ShortcutName[] = ['openPalette'];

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
  return a.command.title.length - b.command.title.length;
}

/**
 * 按查询过滤并排序。
 *
 * 空查询（含只打了空格 —— 见下面那条 `trim`）交回**全部**，按声明顺序。
 * 一条都没匹配上时交回**空数组**，而不是"全都交回来"：面板据此显示一行
 * "没有匹配的命令"，那比给一份不相关的清单诚实。
 */
export function filterCommands(query: string): readonly CommandHit[] {
  // ⚠️ 先 `trim`：只打了空格时按"什么都没输入"处理。不 trim 的话清单会瞬间
  // 空掉（空格在标题里几乎不出现），而用户只是手滑按了一下空格键。
  const wanted = query.trim();

  if (wanted.length === 0) {
    return COMMANDS.map((command) => ({ command, match: { score: 0, positions: [] } }));
  }

  const hits: CommandHit[] = [];
  for (const command of COMMANDS) {
    const match = fuzzyMatch(wanted, command.title);
    if (match !== null) {
      hits.push({ command, match });
    }
  }

  // 稳定的排序（规范保证）⇒ 完全同分同长的两条保持声明顺序。
  return hits.sort(compareCommandHits);
}

/**
 * 把选中项夹进 `[0, count)`；没有可选项（`count <= 0`）时交回 `0`。
 *
 * ⚠️ 它存在的理由是**一个真实的静默故障**：用户打了两个字，清单从 8 条变成 2 条，
 * 而选中项还是 5 —— 于是回车什么都不发生（`hits[5]` 是 `undefined`），
 * 界面看起来"按了没反应"。所以渲染与判定一律用夹取后的值，
 * 而不是去维护"列表一变就把选中项改一遍"（那是两处状态必须同时改对）。
 */
export function clampSelection(index: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  return Math.min(Math.max(index, 0), count - 1);
}

/**
 * 上下键移动选中项。**环绕**：最后一格再往下回到第一格。
 *
 * 环绕而不是夹取，是因为"到底了"在一份 8 条的清单上没有任何反馈 ——
 * 用户按了三下发现没动，会以为键盘坏了。而清单短的时候，从头再来一下很便宜。
 *
 * ⚠️ 先夹一次再算模：`index` 可能是**上一份更长的清单**留下的值
 *（见 `clampSelection` 那条），不夹的话模出来的位置会跳到一个想不到的地方。
 */
export function moveSelection(index: number, delta: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  const from = clampSelection(index, count);
  return ((from + delta) % count + count) % count;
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
