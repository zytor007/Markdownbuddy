/**
 * `Mod` 抽象层 —— 全应用**唯一**一处判"平台惯用的命令键是哪个"。
 *
 * ## 为什么必须有这一层（`docs/02` §3.2 W10）
 *
 * 快捷键在 Windows 上是 `Ctrl+X`，在 macOS 上是 `⌘X`。没有抽象层时的写法是
 * 在每个组件里各写一遍 `event.metaKey || event.ctrlKey` —— 那是**两份没人测过的口径**，
 * 而且它们分叉的症状不是"报错"，是"某个平台上某个键位没反应，另一个平台上多触发一次"。
 *
 * 这一层把两件事绑在**同一张表**上：
 *
 * | 用途 | 函数 |
 * |---|---|
 * | **判定**（这个事件是不是这条快捷键） | `matchesAccelerator` |
 * | **显示**（工具提示 / 菜单 / 命令面板上写什么） | `resolveAccelerator` |
 *
 * ⚠️ **两者必须从同一条 `Accelerator` 派生**，不能各写一份。分开写的症状很具体：
 * 提示里写着 `⌘E`，而处理器在等 `Ctrl+E` —— 用户按下去什么都没发生，**且没有任何报错**。
 * 所以 `SHORTCUTS` 这张表也放在本文件里：表是唯一的真源，判定与显示都从它读。
 *
 * ## `event.key` 给的是**字符**，不是**物理键**
 *
 * 这是本模块最容易写错的一处，也是 `SHIFTED` 那张表存在的唯一理由：按住 Shift 按 `=`，
 * `event.key` 拿到的是 `'+'` 而不是 `'='`。于是"`Mod+=` 放大字号"这条绑定如果不认 `'+'`，
 * 用户在 Windows 上按 `Ctrl` `Shift` `=`（`Ctrl++`，肌肉记忆里"放大"的手势）会**什么都不发生**。
 *
 * 同理，按住 Shift 按字母键拿到的是**大写**字母 —— 所以比较一律 `toLowerCase()`。
 * 这一条还顺手修掉了 Caps Lock：开着大写锁时 `event.key` 是 `'E'` 而 `shiftKey` 是 `false`，
 * 大小写不敏感的比较让它照旧命中。
 *
 * ## `shift` / `alt` 省略 = **不关心**
 *
 * 三个字段的语义：
 *
 * * `key` —— **必填**，单个字符、小写。`'o'` / `'='` / `'0'`。
 * * `shift` —— 省略表示"按不按 Shift 都算"。**`Mod+X` 与 `Mod+Shift+X` 同时存在时，
 *   两条都必须把 `shift` 写清楚**，否则前者会把后者的按键也吃掉
 *   （`shortcutTable.test.ts` 里有一条专门钉这件事的用例）。
 * * `alt` —— 同上。今天没有一条绑定用到它。
 *
 * ## 平台判定先判 mac
 *
 * ⚠️ `/win/i` 会**匹配 `'darwin'`** —— 而 `'darwin'` 正是 Node / Rust 侧对 macOS 的写法。
 * 顺序写反的症状是"macOS 上拿到了 Ctrl 键位"，而它在 macOS 上**看起来像"快捷键全坏了"**。
 * `detectPlatform` 的用例里有一条专门喂 `'darwin'`。
 *
 * ## 这一层有门禁守着
 *
 * `tools/check-mod-keys.mjs` 扫 `apps/desktop/src/`，**只放行本文件**：
 * 别处出现 `metaKey` / `ctrlKey`，或出现 `navigator.platform` / `userAgent` 这类
 * 平台探测，一律报错。理由与 DOM 注入那条一样 —— 一行代码就能绕过抽象层，
 * 而绕过之后没有任何症状。
 */

/** 平台三档。**只有这三档** —— `resolveAccelerator` 的用例也是三份。 */
export type Platform = 'macos' | 'windows' | 'linux';

/**
 * 探测不出来时按哪个平台算。
 *
 * 选 Windows 不是"随手挑一个"：本项目 **Windows 优先**（`MEMORY.md`），
 * 而 Windows 与 Linux 用的是**同一套键位**（都是 `Ctrl`）。于是"猜错"只可能在
 * 一种情况下真的错 —— 在 macOS 上探测失败 —— 而 macOS 恰恰是三者里最好认的
 * （UA 里一定有 `Macintosh` / `Mac OS X`）。反过来默认 macOS 则会在两个平台上都错。
 */
export const DEFAULT_PLATFORM: Platform = 'windows';

/**
 * 平台探测的输入。
 *
 * 三种形态都能收：一个裸字符串（`process.platform` 那种）、一个 `navigator` 形状的对象、
 * 或 `navigator.userAgentData`（新版 Chromium 的 `'Windows'` / `'macOS'` / `'Linux'`）。
 * 收成一个联合是为了让**测试能直接喂字符串**，而生产代码不必先自己拍平。
 */
export type PlatformSource =
  | string
  | {
      readonly platform?: string | undefined;
      readonly userAgent?: string | undefined;
      readonly userAgentData?: { readonly platform?: string | undefined } | null | undefined;
    };

/** 一个加速键：主键 + 可选修饰。 */
export interface Accelerator {
  /** 单个字符，**小写**。`'o'` / `'='` / `'0'`。 */
  readonly key: string;
  /** `true` / `false` 是**要求**；省略 = 不关心。 */
  readonly shift?: boolean;
  /** 同上。 */
  readonly alt?: boolean;
}

/**
 * 判定要用到的事件形状。
 *
 * 刻意**不**收 `KeyboardEvent` —— 那样测试就得造一个 DOM 事件，而这一层要能裸 Node 测。
 * 真机上 `KeyboardEvent` 结构上满足这个接口，直接传得进来。
 */
export interface AcceleratorEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * 同一物理键**按住 Shift** 时产出的另一个字符。
 *
 * ⚠️ 见文件头注：`event.key` 是字符不是物理键。这张表只列我们**真的会绑**的键 ——
 * 列全了是一份没人验的键盘布局表，而它错一格的症状是"某个键位在某个布局下不灵"。
 * 加新绑定时如果那个键有 Shift 变体，记得往这里加一行（`'-'` 的变体是 `'_'`，
 * 但今天没人绑 `Mod+Shift+-`，所以它不在表里）。
 */
const SHIFTED: Readonly<Record<string, string>> = {
  '=': '+',
};

/**
 * 平台符号（macOS 用符号、Windows / Linux 用文字）。
 *
 * ⚠️ macOS 的修饰键顺序是 Apple 定死的 **`⌃⌥⇧⌘`**（Control / Option / Shift / Command），
 * 而 Windows / Linux 侧定的是 **`Ctrl+Alt+Shift+`**。两处都是**约定**，不是随便排的 ——
 * 所以各有用例把它钉死。以后有人"顺手"换顺序时，用例会先红，
 * 而不是等用户在截图里发现提示写反了。
 *
 * ⚠️ 这里**没有 `⌃`**，不是漏了：macOS 上我们的命令键是 `⌘`，而 `Mod` 的定义就是
 * "那个平台惯用的命令键" —— 没有任何一条绑定能表达出"macOS 上的 Control"。
 * 留一个表达不出来的符号，只会让下一个人以为它有用。
 */
const MAC_SYMBOLS = { alt: '⌥', shift: '⇧', mod: '⌘' } as const;

/** 把任意输入拍平成一个用于正则匹配的字符串。 */
function flatten(source: PlatformSource): string {
  if (typeof source === 'string') {
    return source;
  }

  // `userAgentData.platform` 最准（`'Windows'` / `'macOS'` / `'Linux'`），
  // 但它在旧 WebView 上不存在，所以三个都收、拼在一起判 —— 任一字段说是什么就算什么。
  return [source.platform, source.userAgentData?.platform, source.userAgent]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
}

/**
 * 从平台信息里判出三档之一。
 *
 * **mac 必须先判**：`'darwin'` 里含 `win`，`/win/i` 会把它吃成 Windows。
 */
export function detectPlatform(source: PlatformSource): Platform {
  const text = flatten(source);

  // ⚠️ `mac ?os` 那个空格是**可选**的，不是手滑：`navigator.userAgentData.platform`
  // 交回的就是 `'macOS'`（没有空格），而 UA 里写的是 `'Mac OS X'`（有空格）。
  // 第一版只写了 `mac os`，于是**最权威的那个来源**（userAgentData）判不出来 ——
  // 而这正是本文件头注里说的那类"不报错、只是拿到另一套键位"的错。
  if (/darwin|macintosh|macintel|mac ?os|iphone|ipad|ipod/i.test(text)) {
    return 'macos';
  }
  if (/win/i.test(text)) {
    return 'windows';
  }
  if (/linux|x11|android|cros/i.test(text)) {
    return 'linux';
  }

  return DEFAULT_PLATFORM;
}

/**
 * 当前平台。
 *
 * 从 `globalThis` 上按**可选成员**取，而不是写 `navigator.xxx` —— 与
 * `reading/media.ts` 同一个理由：`pnpm test` 跑在裸 Node 里，那里 `navigator`
 * 只是个空壳（Node 22 有 `navigator.userAgent`，但**没有** `platform`），
 * 而直接写 `navigator.platform` 会在别的运行环境里以 `ReferenceError` 炸掉。
 */
export function currentPlatform(): Platform {
  const nav = (globalThis as { navigator?: PlatformSource }).navigator;
  return nav === undefined ? DEFAULT_PLATFORM : detectPlatform(nav);
}

/**
 * 这条加速键在界面上该怎么写。
 *
 * macOS：`⌘O` / `⇧⌘E`（符号连写、无分隔）。
 * Windows / Linux：`Ctrl+O` / `Ctrl+Shift+E`。
 *
 * ⚠️ 多字符的键名（`'ArrowUp'` / `'Escape'`）**当场抛**。
 * 今天的绑定全是单字符，而一个没人验的键名表渲染出 `'ARROWUP'` 这种东西时，
 * 症状是"工具提示里写着 ARROWUP"—— 不报错、不影响功能，于是它会一直留在那儿。
 * 抛出来能让第一个绑 `ArrowUp` 的人停下来把键名表补上（并且补它的用例）。
 */
export function resolveAccelerator(platform: Platform, accelerator: Accelerator): string {
  const { key } = accelerator;
  if (key.length !== 1) {
    throw new Error(
      `加速键的 key 必须是单个字符，收到 ${JSON.stringify(key)} —— ` +
        '要绑多字符键名（ArrowUp / Escape 之类）得先给 resolveAccelerator 补一张键名表。',
    );
  }

  const upper = key.toUpperCase();

  if (platform === 'macos') {
    // Apple 的顺序：⌃⌥⇧⌘，然后是键。
    const prefix =
      (accelerator.alt === true ? MAC_SYMBOLS.alt : '') +
      (accelerator.shift === true ? MAC_SYMBOLS.shift : '') +
      MAC_SYMBOLS.mod;
    return `${prefix}${upper}`;
  }

  // Windows / Linux 的顺序：Ctrl+Alt+Shift+，然后是键。
  const parts: string[] = ['Ctrl'];
  if (accelerator.alt === true) parts.push('Alt');
  if (accelerator.shift === true) parts.push('Shift');
  parts.push(upper);

  return parts.join('+');
}

/** 这条事件是不是按下了"命令键"（macOS 的 ⌘，其余平台的 Ctrl），且**没按另一个**。 */
function modHeld(event: AcceleratorEvent, platform: Platform): boolean {
  return platform === 'macos'
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * 判定一条事件是否命中某条加速键。
 *
 * 修饰键是**精确**匹配：写了 `shift: false` 就不接受按住 Shift 的按键。
 * 这一条不是洁癖 —— 没有它，`Mod+E`（切编辑）会把 `Mod+Shift+E`（切源码）也吃掉，
 * 而"两条绑定里有一条永远不触发"这件事在界面上完全看不出来。
 */
export function matchesAccelerator(
  event: AcceleratorEvent,
  platform: Platform,
  accelerator: Accelerator,
): boolean {
  if (!modHeld(event, platform)) {
    return false;
  }
  if (accelerator.shift !== undefined && event.shiftKey !== accelerator.shift) {
    return false;
  }
  if (accelerator.alt !== undefined && event.altKey !== accelerator.alt) {
    return false;
  }

  const wanted = accelerator.key.toLowerCase();
  const actual = event.key.toLowerCase();

  if (actual === wanted) {
    return true;
  }

  // 见文件头注：`event.key` 是字符。按 Shift 时 `=` 变成 `'+'`，
  // 而"放大字号"在用户手里就是 Ctrl Shift = —— 不认它等于把这个手势弄丢。
  return event.shiftKey && SHIFTED[wanted] === actual;
}

/**
 * 本应用的快捷键表 —— 判定与显示**唯一的真源**。
 *
 * 加一条绑定时要一起做的三件事：① 这里加一行；② `App.tsx` 的 `switch` 里加一个分支；
 * ③ 有 Shift 变体的话往 `SHIFTED` 里看一眼。
 *
 * ⚠️ 第 ② 步**漏了会红**，不是靠自觉：`App.tsx` 的 `default` 分支调的是一个
 * 参数类型为 `never` 的函数（`unwired`），表里多一条而那里没接上时，
 * `pnpm check` 当场报"这个字符串不能赋给 never"。
 *
 * ⚠️ 第 ③ 步的守卫在 `accelerator.test.ts` 的表级不变量里（"同键多条绑定必须写清 shift"、
 * "每一条都能被自己生成的事件命中"）。
 */
export const SHORTCUTS = {
  /** 打开文件对话框。 */
  openDocument: { key: 'o' },
  createDocument: { key: 'n' },
  /**
   * 把当前正文写回磁盘（编辑态唯一一条落盘的路）。
   *
   * ⚠️ `shift: false` 是**刻意写出来**的，不是顺手抄的：
   *
   * `Mod+Shift+S` 是各平台通用的"另存为"，而今天还没有那条绑定。省略 `shift`
   * 表示"按不按 Shift 都算"，于是这一条会**把 `Mod+Shift+S` 也吃掉** ——
   * 用户按着"另存为"的肌肉记忆，得到的是**原地覆盖原文件**。
   * 那是一次静默的、方向危险的错（`Mod+X` 与 `Mod+Shift+X` 同时存在时两条都要
   * 写清 `shift`，`accelerator.test.ts` 里有专门钉这件事的用例）。
   *
   * 写成 `false` 之后 `Mod+Shift+S` 什么都不做 —— 用户会知道"另存为还没做"，
   * 而不是被骗着覆盖了一次。
   */
  saveDocument: { key: 's', shift: false },
  /** 放大正文字号。Shift 变体 `'+'` 由 `SHIFTED` 认。 */
  zoomIn: { key: '=' },
  /** 缩小正文字号。 */
  zoomOut: { key: '-' },
  /** 字号回到 100%。 */
  resetZoom: { key: '0' },
  /** 大纲侧栏开关。 */
  toggleOutline: { key: 'b' },
  /**
   * 阅读 ⇄ 编辑。
   *
   * ⚠️ `shift: false` 是**必须写出来**的：省略表示"不关心"，那样它会把
   * `toggleSource` 的 `Mod+Shift+E` 也吃掉（表里两条绑定抢同一个键时，
   * 先命中的那条赢，而"后一条永远不触发"没有任何症状）。
   */
  toggleEdit: { key: 'e', shift: false },
  /** 编辑 ⇄ 源码。 */
  toggleSource: { key: 'e', shift: true },
  /**
   * 命令面板（T9d 第一批）。
   *
   * ⚠️ 它是**唯一**一条"面板开着时还能走"的快捷键 —— 用来把面板关掉
   *（`shell/commands.ts` 的 `shortcutWhilePaletteOpen`，那条性质有用例遍历着验）。
   * 其余快捷键在面板开着时一律让路：面板里有一个输入框，用户在打字，
   * 而全局处理器认的是"命令键 + 字母"、**不认焦点在哪** —— 不让路的话
   * `Mod+S` 会在他搜索的时候把文档存盘。
   *
   * ⚠️ `shift: false` 是**必须写出来**的，而且这条是**跑门禁跑出来的**，不是想出来的：
   * 第一版省略了 `shift`（= 不关心），`editorExtensions.test.ts` 那条
   * "全局键位与编辑器键位一条都不撞"当场红 —— 因为 CodeMirror 的 `defaultKeymap`
   * 把 **`Shift-Mod-k` 绑给了"删除行"**。省略 `shift` 会让面板把 `Mod+Shift+K`
   * 一起吃掉：用户在编辑器里按删除行，得到的是**弹出命令面板**，
   * 而"删除行没生效"没有任何提示。写成 `false` 之后那条键留在 CM 手里。
   *
   * 与 `saveDocument` 的 `Mod+Shift+S` 是同一个形状、同一个理由（那条挡的是"另存为"）。
   */
  openPalette: { key: 'k', shift: false },
  /**
   * 文档内查找（T9d 第二批）。
   *
   * ⚠️ 阅读态由外壳查找栏消费；编辑 / 源码态由 `@codemirror/search` 的
   * `searchKeymap` 消费。两者必然共享这一条键位，所以 `editorExtensions.test.ts`
   * 用显式豁免守住"只有这一个重叠"，而 `App.tsx` 在事件已被 CodeMirror 消费时让路。
   *
   * ⚠️ `shift: false` 是**刻意写出来**的，理由与 `saveDocument` 同一个形状：
   * `Mod+Shift+F` 是各编辑器里通用的"在**文件之间**查找"，今天还没有那条绑定，
   * 省略 `shift`（= 不关心）会让这一条把它一起吃掉 —— 将来那条绑定加进来时
   * **永远不触发**，而没有任何症状。写成 `false` 之后 `Mod+Shift+F` 今天什么都不做。
   */
  findInDocument: { key: 'f', shift: false },
  /**
   * 给选中的文字插一条行内批注（T11e 的接线批）。
   *
   * ## 为什么键位是 `Mod+Shift+R`
   *
   * `Mod+R` 在浏览器里是"重新加载"，在编辑器里是"重命名"——两个都不该被我们抢。
   * 加 `Shift` 之后它与任何已有绑定都不撞（表里今天没有 `Mod+R`，
   * 也没有别的 `Mod+Shift+字母` 是 R），而"批注"（Remark / annotate）与 R 的
   * 联想还算顺。`editorExtensions.test.ts` 那条"全局键位与编辑器键位一条都不撞"
   * 会拿这张表与 CodeMirror 的 `keymap` facet 对拍。
   *
   * ## ⚠️ `shift: true` 是**必须写出来**的（虽然省略也能工作）
   *
   * 省略 `shift` 的语义是"按不按 Shift 都算"（见文件头注），于是这一条会**把
   * `Mod+R` 也吃掉**。今天没有那条绑定，所以症状还看不见 —— 但 `Mod+R` 是
   * 各编辑器通用的"重命名"、也是浏览器里的"重新加载"，将来大概率会有主。
   * 与 `saveDocument` 的 `Mod+Shift+S` 是同一个形状：**先把它写清楚**，
   * 免得下一个人加 `Mod+R` 时发现"加了但永远不触发"。
   */
  insertAnnotation: { key: 'r', shift: true },
  /**
   * 在新标签里打开一个文件（T9d 第三批）。
   *
   * ⚠️ `shift: false` 是**刻意写出来**的，理由与 `saveDocument` 同一个形状：
   * `Mod+Shift+T` 是各浏览器里通用的"重新打开刚关掉的那个标签"。本批**没有**
   * 已关闭标签的历史（关掉就是关掉，缓存也丢了），所以那条键今天什么都不做 ——
   * 而省略 `shift`（= 不关心）会让这一条把它一起吃掉，将来真做"重开"时
   * 那条绑定**永远不触发**且没有任何症状。写成 `false` 之后，
   * 今天按 `Mod+Shift+T` 什么都不发生，将来它有主。
   */
  newTab: { key: 't', shift: false },
  /**
   * 关掉当前标签（T9d 第三批）。
   *
   * ⚠️ `shift: false` 同上：`Mod+Shift+W` 是浏览器里的"关闭窗口"。
   *
   * ⚠️ **真机待验**：Tauri 在 macOS 上会给一个默认菜单，而那份菜单里
   * "Close Window" 通常就是 `⌘W`。原生菜单的键位在 WebView 之前处理，
   * 所以 macOS 上按 `⌘W` 有可能**关掉整个窗口**而不是关掉标签。
   * 本仓 Windows 优先，这一条不影响 Windows / Linux（那里没有默认菜单）；
   * 记在 `docs/04` §2.3 的真机项里，验到之后要么给菜单换键位、要么显式
   * 声明"macOS 上关标签用别的键"。**不猜**：没有真机结果之前不写任何
   * 绕过逻辑（写了就是一段没有判据的分支）。
   */
  closeTab: { key: 'w', shift: false },
  /**
   * 跳到第 1 个标签（`Mod+1`）—— 九条数字键的第一条，**共用说明写在这里**。
   *
   * ## 为什么是九条，不是"一条带参数"
   *
   * `Accelerator.key` 只能是**单个字符**（`resolveAccelerator` 对别的长度当场抛），
   * 而 `SHORTCUTS` 是一张扁平的表 —— 所以"`Mod+1` 到 `Mod+9`"在表里**必然是九行**，
   * 躲不掉。名字与数字的对应住在 `shell/tabs.ts` 的 `TAB_SHORTCUT_NAMES`，
   * 而"那份清单与这里九行字面一致"有用例钉着（`tabs.test.ts`）。
   *
   * ## 为什么只到 9
   *
   * `Mod+0` 已经是"字号回到 100%"（`resetZoom`，它比这一批早得多）。跳到第 10 个
   * 标签在物理上也没有一个顺手的键位 —— 而 `MAX_TABS` 是 12，多出来的那两三个
   * 用鼠标点，或者先关掉几个。这不是缺口，是取舍：**九条够用，而把 `Mod+0`
   * 抢过来会让一个已经形成的肌肉记忆失效**。
   *
   * ## `shift: false` 的理由
   *
   * 与 `saveDocument` 同一个形状，而这一组是**最容易被误读**的一处：`event.key`
   * 是字符，按 `Shift` 再按 `1` 拿到的是 `'!'`（美式布局），于是"没写 `shift`"
   * 看起来无害。但布局不止一种（有些布局上 `Shift+1` 还是 `'1'`），而
   * `Mod+Shift+1` 在浏览器里另有含义（"在新窗口打开第 1 个标签"）。写成 `false`
   * 之后那条手势明确什么都不做，将来它要有主时不会被这一条吃掉。
   *
   * ⚠️ 超界（按了 `Mod+5` 而只有 3 个标签）**什么都不做**，判据在
   * `shell/tabs.ts` 的 `tabIndexForNumber`（它交回 `null`）。
   */
  activateTab1: { key: '1', shift: false },
  /** 跳到第 2 个标签。 */
  activateTab2: { key: '2', shift: false },
  /** 跳到第 3 个标签。 */
  activateTab3: { key: '3', shift: false },
  /** 跳到第 4 个标签。 */
  activateTab4: { key: '4', shift: false },
  /** 跳到第 5 个标签。 */
  activateTab5: { key: '5', shift: false },
  /** 跳到第 6 个标签。 */
  activateTab6: { key: '6', shift: false },
  /** 跳到第 7 个标签。 */
  activateTab7: { key: '7', shift: false },
  /** 跳到第 8 个标签。 */
  activateTab8: { key: '8', shift: false },
  /** 跳到第 9 个标签（说明见 `activateTab1`）。 */
  activateTab9: { key: '9', shift: false },
} as const satisfies Readonly<Record<string, Accelerator>>;

/** 快捷键表里的一格键名。 */
export type ShortcutName = keyof typeof SHORTCUTS;

/**
 * 命中了哪条快捷键；一条都没命中交回 `null`。
 *
 * 遍历顺序即 `SHORTCUTS` 的声明顺序 —— 所以**重叠的绑定是前一条赢**。
 * 今天表里没有重叠项（`toggleEdit` / `toggleSource` 的 `shift` 都写清楚了），
 * 但这条规则得写下来：将来有人加了重叠项，症状是"后加的那条不生效"。
 */
export function matchShortcut(
  event: AcceleratorEvent,
  platform: Platform,
): ShortcutName | null {
  for (const name of Object.keys(SHORTCUTS) as ShortcutName[]) {
    if (matchesAccelerator(event, platform, SHORTCUTS[name])) {
      return name;
    }
  }
  return null;
}
