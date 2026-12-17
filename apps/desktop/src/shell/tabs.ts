/**
 * 标签列表 —— **纯数据、零 DOM**（T9d 第三批）。
 *
 * ## 为什么单独一个文件
 *
 * 多标签有三处判断，每一处都有一种**不报错**的错法：
 *
 * | 判断 | 写错的症状 |
 * |---|---|
 * | 「新开的文件该插在哪儿 / 已经在列表里了怎么办」 | 同一个文件在标签栏里出现两次，点哪个都对不上 |
 * | 「关掉活动标签之后该激活谁」 | 关掉最后一个标签后**一个都不激活**，正文空着而标签栏还亮着一个 |
 * | 「某个标签有没有未保存的改动」 | 切走再切回来，那个标签的未保存标记**没了** —— 用户以为存过了 |
 *
 * 三处都不住在 React 里，所以它们能裸 Node 断言 —— 本仓没有 `.test.tsx`、
 * 也没有 jsdom（`docs/02` §4.3：判据先纯数据、后接线）。
 *
 * ## 一个标签 = 一个**打开的文件**，不是"一份草稿"
 *
 * 本批不做"新建空白标签"：那需要"没有路径的文档"这个概念，而
 * `DocumentSnapshot` 的 `path` / `directory` / `byteLen` / `modifiedMs`
 * 全都来自磁盘上那个文件（`md-fs` 的乐观并发令牌也在里面）。
 * 硬造一份没有路径的文档，等于让保存那条通路多出一个"还没定路径"的分支 ——
 * 那是"另存为"要解决的问题，不是多标签的。
 *
 * 于是**每个标签都对应一个真实文件**，`TabRef.path` 就是它的身份。
 * 这也让"重复打开同一个文件"有了明确答案：不是新开一个，而是**激活已有的那个**。
 *
 * ## `dirty` 为什么存在这里、又为什么只在**离开活动状态**时可信
 *
 * 活动标签的脏不该看这个字段 —— 它由 `document.text` 与 `savedText` 现算
 * （`app/save.ts` 的 `isDirty`，那份注释解释了为什么脏必须是**派生**的）。
 * 而**非活动**标签的正文根本不在 store 里（只有一份 `document`，属于活动标签），
 * 现算不出来 —— 所以它必须在**切走那一刻**被记下来。
 *
 * 两者合起来的规则只有一条（`tabDirtyOf`）：**是活动标签就现算，不是就看这个字段**。
 * 写反了（比如一律看字段）的症状是：用户在当前标签打字，标签栏上的未保存点
 * **不出现** —— 因为他打字时这个字段没人更新。
 */

/**
 * 标签栏上的一项。
 *
 * ⚠️ 刻意**不带**滚动位置。那个数每秒会变几十次（`setProgress` 里有阈值判断），
 * 放进这里会让整棵标签栏跟着重渲染；它住在 `store.ts` 的 `tabStash` 里，
 * 只在切换那一刻读写一次。
 */
export interface TabRef {
  readonly saveError?: import('../ipc/index.ts').MarkdownBuddyError;
  /** 绝对路径。**这是标签的身份**，不是文件名（两个目录下可以有同名文件）。 */
  readonly path: string;
  /** 文件名。存下来是为了让标签栏不必为了显示去读磁盘。 */
  readonly fileName: string;
  /**
   * **离开活动状态那一刻**记下的脏标记。
   *
   * 见文件头注：活动标签的脏不看它。所以这个值可能是"过时"的 ——
   * 而它过时的范围恰好只有"活动的那一个"，而那一个不看它。
   */
  readonly dirty: boolean;
}

/**
 * 标签数的上限。
 *
 * 12 与 `MAX_RECENT` 取同一个数，理由也一样（"够用"与"永远刷不到底"之间的折中）——
 * 但**这里多一条**：每个标签在 `store.ts` 的 `tabStash` 里留着一份快照
 * （正文 + 渲染树）。不设上限就是让内存跟着用户的点击无界增长，而
 * "开了 200 个标签"这件事没有任何人受益。
 *
 * ⚠️ 到顶之后的策略是**明确拒绝**，不是"悄悄挤掉最旧的"：挤掉一个用户没在看的标签，
 * 等于**关掉一份可能还有未保存改动的文档**，而那个改动会连同它的标签一起消失。
 * 拒绝要吵，挤掉要静。
 */
export const MAX_TABS = 12;

/** 从一份文档快照造一个标签项。新打开的文档永远是干净的。 */
export function tabOf(snapshot: { readonly path: string; readonly fileName: string }): TabRef {
  return { path: snapshot.path, fileName: snapshot.fileName, dirty: false };
}

/** 路径里最后那一段。`/` 与 `\` 都认 —— Windows 上两种都会出现。 */
function fileNameOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut === -1 ? path : path.slice(cut + 1);
}

/**
 * 从**路径**造一个标签项（除了文件名以外什么都不知道）。
 *
 * 启动恢复标签时用它：会话里只存了路径，而这时**不该**为了拿文件名去读盘 ——
 * 12 个标签就是 12 次读 + 12 次解析，而用户只看得到其中一个。
 * 其余标签的内容按需读（切过去的时候）。
 *
 * ⚠️ 这里自己算文件名，而不是等 `DocumentSnapshot.fileName`（那是 Rust 侧的
 * `file_name()`）。两份口径在"路径末尾有分隔符"这种边角上可能不同 ——
 * 而那种路径本来就打不开，所以差别只体现在**错误提示里显示什么名字**。
 * 为一个打不开的路径去同步两套取文件名的规则，不值。
 */
export function tabFromPath(path: string): TabRef {
  return { path, fileName: fileNameOf(path), dirty: false };
}

/** 这个路径已经在标签列表里了没有。 */
export function hasTab(tabs: readonly TabRef[], path: string): boolean {
  return tabs.some((tab) => tab.path === path);
}

/**
 * 标签栏该不该出现在屏幕上。
 *
 * ## 为什么是"两个及以上"而不是"有一个就显示"
 *
 * 这个产品首先是一个阅读器，而正文是主角（`Toolbar.tsx` 头注那条立场）。
 * 一个标签的标签栏是一条约 30px 高的横条，里面写着的文件名**状态栏已经在写了**
 *（`StatusBar.tsx` 第一个 `app-status-item`）—— 净收益是零，代价是正文
 * 永久少 30px。
 *
 * ## 代价（写在代码里，不是写在文档里）
 *
 * 打开第二个文件时正文会**往下跳一次**。接受它：那一次跳对应的是用户刚做完的
 * 一件事，而新出现的那块界面**本身**就是反馈。反过来"永远显示"的代价是
 * 每一天都少 30px 正文 —— 前者一次，后者每次。
 *
 * ## 为什么这条判据要住在纯数据里
 *
 * 它是一条**规则**（"什么时候该显示"），而本仓没有 `.test.tsx` ——
 * 写在组件里的话它唯一的验证方式是"真机上开两个文件看一眼"。
 * 住在这里就有用例，而且 `TabStrip.tsx` 只是如实执行它。
 */
export function tabStripVisible(tabs: readonly TabRef[]): boolean {
  return tabs.length >= 2;
}

/**
 * 现在能不能再开一个标签。
 *
 * ⚠️ 已经在列表里的路径**总是**能开 —— 那不是"新开"，是"激活已有的那个"
 * （见 `openTab`）。把这条和上限混在一起写的话，标签满时点一个**已经打开**的文件
 * 也会被拒绝，而用户会以为"这个文件打不开了"。
 */
export function canOpenTab(tabs: readonly TabRef[], path: string): boolean {
  return hasTab(tabs, path) || tabs.length < MAX_TABS;
}

/**
 * 追加一个标签。
 *
 * 两条口径：
 *
 * * **已经在列表里**（按 `path`）→ 原样交回，什么都不做。调用方要先问 `hasTab`
 *   并改成"激活那一个" —— 这里不替它决定，因为"激活"是 store 的事。
 * * **到上限了** → 原样交回。调用方要先问 `canOpenTab`（它把"已在列表里"
 *   那一支单独放行了）。
 *
 * 插入位置是**末尾**而不是"当前标签之后"：后者看起来更聪明，但"当前标签"
 * 这个参数一旦传进来，这个函数就不再是"列表 + 一项"的纯函数了 ——
 * 而它错一格的症状（标签顺序与用户预期差一位）没有任何报错。
 */
export function openTab(tabs: readonly TabRef[], tab: TabRef): readonly TabRef[] {
  if (hasTab(tabs, tab.path) || tabs.length >= MAX_TABS) {
    return tabs;
  }

  return [...tabs, tab];
}

/**
 * 把列表里 `path` 那一项**换成**另一项，位置不变。
 *
 * 给"在当前标签里打开另一个文件"用（`Mod+O`）。`path` 不在列表里时交回**原引用**
 * （与 `openTab` 同一条纪律：没有变化就别造新数组，`set` 那边能据此短路）。
 *
 * ⚠️ 换上去的那一项**一律是干净的**（`tabOf` 造的 `dirty: false`）——
 * 它是一份刚从磁盘读上来的文档，还没被改过。把旧项的 `dirty` 带过去的话，
 * 症状是"打开一个没动过的新文件，标签上却有一个未保存点"。
 */
export function replaceTab(
  tabs: readonly TabRef[],
  path: string,
  tab: TabRef,
): readonly TabRef[] {
  const index = tabs.findIndex((existing) => existing.path === path);
  if (index < 0) {
    return tabs;
  }

  return tabs.map((existing, at) => (at === index ? tab : existing));
}

/** `closeTab` 的结果：新列表 + 关完之后该激活谁。 */
export interface CloseResult {
  /** 关掉之后剩下的标签。 */
  readonly tabs: readonly TabRef[];
  /** 关完之后该激活谁；`null` = 一个都不剩。 */
  readonly activePath: string | null;
}

/**
 * 关掉一个标签，并算出**接下来该显示谁**。
 *
 * 三条口径：
 *
 * * `path` 不在列表里 → 原样交回（含 `activePath`）。重复关同一个标签
 *   （比如快捷键连按两下）不该有第二次效果。
 * * **关的不是活动标签** → 活动标签**不动**。这是最容易写错的一处：
 *   无条件"取右边那个"会让用户关掉一个后台标签时，**当前正在读的文档被换掉**。
 * * **关的是活动标签** → 取它原来位置上的那一个（也就是"右边那个"）；
 *   关的是最后一个（没有右边了）就取左边那个。这与浏览器的行为一致。
 *
 * 全部关完交回 `null` —— 正文面板会因此退回空状态（`App.tsx` 的 `ready`）。
 */
export function closeTab(
  tabs: readonly TabRef[],
  path: string,
  activePath: string | null,
): CloseResult {
  const index = tabs.findIndex((tab) => tab.path === path);
  if (index < 0) {
    return { tabs, activePath };
  }

  const remaining = tabs.filter((tab) => tab.path !== path);

  // 关的不是活动标签：活动标签原样留着（见上面第二条口径）。
  if (path !== activePath) {
    return { tabs: remaining, activePath };
  }

  // `remaining[index]` 就是"原来那个位置上的下一个"；越界说明关的是最后一个。
  const next = remaining[index] ?? remaining[index - 1] ?? null;
  return { tabs: remaining, activePath: next?.path ?? null };
}

/**
 * `Mod+N`（1–9）该跳到第几个标签；跳不到交回 `null`。
 *
 * `n` 是**人按的那个数字**（1 起），不是下标 —— 换算放在这里，
 * 免得每个调用点各减一次 1（而漏减的那一处会跳到"第 N 个的右边一个"，
 * 且不报错）。
 *
 * 超界交回 `null` 而不是夹到最后一个：用户按 `Mod+5` 而只有 3 个标签时，
 * 跳到一个他没要求的标签比什么都不做更让人困惑。
 */
export function tabIndexForNumber(tabs: readonly TabRef[], n: number): number | null {
  if (!Number.isInteger(n) || n < 1 || n > tabs.length) {
    return null;
  }

  return n - 1;
}

/**
 * `Mod+1`…`Mod+9` 那九条绑定的名字，按数字顺序。
 *
 * ## 为什么这九条要有一个清单
 *
 * `SHORTCUTS` 是一张扁平的表，一条绑定一个名字，而 `Accelerator.key` 只能是
 * **单个字符** —— 所以"`Mod+1` 到 `Mod+9`"在表里**必然是九行**，
 * `accelerator.ts` 那边躲不掉。而 `App.tsx` 的 `switch` 里也要有九个 `case`
 * （`unwired(never)` 那道闸门逼着接），于是同一个数字概念会出现在三个地方。
 *
 * 这份清单就是那三处的**共同真源**：`App.tsx` 用它的成员当 `case` 标签、
 * 用 `tabNumberOf` 把名字换回数字（而不是在九个分支里各写一遍 `1`…`9`），
 * `commands.ts` 用整份清单说明"这九条不进命令面板"。
 *
 * ⚠️ 它与 `SHORTCUTS` 里那九行的**字面一致**由用例钉着
 * （`tabs.test.ts` 里拿 `SHORTCUTS` 的键现比一遍）—— 少一条、多一条、
 * 拼错一条都会红，而不是变成"某个数字键没反应"。
 */
export const TAB_SHORTCUT_NAMES = [
  'activateTab1',
  'activateTab2',
  'activateTab3',
  'activateTab4',
  'activateTab5',
  'activateTab6',
  'activateTab7',
  'activateTab8',
  'activateTab9',
] as const;

/** 上面那份清单的成员类型。 */
export type TabShortcutName = (typeof TAB_SHORTCUT_NAMES)[number];

/**
 * 这条绑定对应**人按的那个数**（1 起，与 `tabIndexForNumber` 同一个口径）。
 *
 * 名字里的数字是**载荷**：`tabNumberOf('activateTab3') === 3` 有用例，
 * 所以"名字里的数与它实际跳的那一格"不可能对不上 —— 而这两件事分开写的话，
 * 错一位的症状是"按 `Mod+3` 跳到第四个标签"，不报错，而且很容易被当成
 * "标签顺序乱了"去查别处。
 */
export function tabNumberOf(shortcut: TabShortcutName): number {
  return Number(shortcut.slice('activateTab'.length));
}

/**
 * 某个标签现在是不是脏的。
 *
 * ⚠️ 两条分支**不能合并**（见文件头注）：活动标签的脏要现算
 * （`activeDirty` 由调用方用 `isDirty(document, savedText)` 算出来），
 * 其余标签看它自己那个字段。
 *
 * `activePath` 传 `null`（没有活动标签）时一律走字段那一支 —— 此时
 * `activeDirty` 也没有意义（没有文档）。
 */
export function tabDirtyOf(
  tab: TabRef,
  activePath: string | null,
  activeDirty: boolean,
): boolean {
  return tab.path === activePath ? activeDirty : tab.dirty;
}

/**
 * 把某一项的脏标记改成 `dirty`（其余项一个字不动）。
 *
 * 调用点是"离开活动标签"那一刻：那时才第一次知道它脏不脏（`store.ts` 的
 * `leaveActiveTab`）。
 *
 * ⚠️ 值没变时交回**原引用**：`set` 那边能据此短路，免得"切到一个本来就不脏的
 * 标签"也让整棵标签栏重渲染一次。
 */
export function withTabDirty(
  tabs: readonly TabRef[],
  path: string,
  dirty: boolean,
): readonly TabRef[] {
  const index = tabs.findIndex((tab) => tab.path === path);
  if (index < 0 || tabs[index]?.dirty === dirty) {
    return tabs;
  }

  return tabs.map((tab, at) => (at === index ? { ...tab, dirty } : tab));
}

/** 同名文件使用最短唯一父路径后缀，在标签栏中可见地区分。 */
export function displayTabName(tab: TabRef, tabs: readonly TabRef[]): string {
  const matches = tabs.filter((candidate) => candidate.fileName === tab.fileName);
  if (matches.length < 2) return tab.fileName;
  const parents = (path: string) =>
    path.replace(/\\/g, '/').split('/').filter(Boolean).slice(0, -1);
  const allParents = matches.map((candidate) => parents(candidate.path));
  const index = matches.indexOf(tab);
  const maxDepth = Math.max(1, ...allParents.map((parts) => parts.length));
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const label = allParents[index]?.slice(-depth).join('/') ?? '';
    if (
      label !== '' &&
      allParents.every((parts, other) =>
        other === index || parts.slice(-depth).join('/') !== label,
      )
    ) {
      return tab.fileName + ' · ' + label;
    }
  }
  return tab.fileName + ' · ' + tab.path;
}
