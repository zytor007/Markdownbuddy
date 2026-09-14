/**
 * 任务列表（GFM 扩展）：`- [ ] foo` / `- [x] bar` → 列表项前面加一个 checkbox。
 *
 * ## 为什么做成**渲染树上的一个纯数据工序**，而不是 markdown-it 插件
 *
 * markdown-it 不产任务列表的 token（它只认核心 Markdown + 表格 + 删除线）。
 * 补它的常见做法是写一个 core rule 去改 token 流，但那条路对**我们**是错的：
 *
 * * 任务的判定是"列表项的**第一个段落**以标记开头"，这是**树**上的位置关系；
 *   在 token 流里要自己维护 `list_item_open` / `paragraph_open` / `hidden` 三层嵌套状态。
 * * 改 token 流之后还得让 `render.ts` 认识一个新 token 类型 —— 判定逻辑就分散在
 *   两个文件里，而其中一半只能在真的跑 markdown-it 才能测。
 * * 树是纯数据。在这里做，判定与改写都能用**手造的树**逐条测，不必借助解析器。
 *
 * ## 精确规则来自上游源码，不是猜的
 *
 * 标记必须满足（`cmark-gfm` 的 `extensions/ext_scanners.re` 里 `scan_tasklist`：
 * `tasklist = spacechar*("-"|"+"|"*"|[0-9]+.)spacechar+("[ ]"|"[x]")spacechar+;`
 * 其中 `spacechar = [ \t\v\f]`）：
 *
 * 1. 方括号内**恰好一个**字符，且只能是 `空格` / `x`。（`[]` 与 `[ab]` 都不认）
 * 2. `]` 之后**必须**是空白（空格 / `\t` / `\v` / `\f`）。
 *    ⚠️ **`\n` 不算** —— 所以 `- [ ]` 单独一行**不是**任务项。
 * 3. 标记必须出现在列表项**第一个段落的最前面**。`- *[ ] foo*` 不是任务项。
 *
 * 列表标记是 `-` / `+` / `*` / `1.` 都可以 —— 但我们工作在**树**上，
 * 到这一步列表标记早被块解析器吃掉了，所以这一条不需要在这实现（也不必测）。
 *
 * ## `[X]`（大写）认不认 —— 这里有意**比上游自动机宽松**，且是实测过的
 *
 * 上面那条自动机写的是 `("[ ]"|"[x]")`，re2c 里**双引号字面量是大小写敏感**的，
 * 所以按字面读，`[X]` 不算任务项。但上游 `tasklist.c` 的 `open_tasklist_item`
 * 里判勾选写的是 `strstr(input, "[x]") || strstr(input, "[X]")` —— **自己就不一致**。
 *
 * 于是直接拿参考实现实测（GitHub 官方 `POST /markdown`，`mode: gfm`）：
 *
 * ```text
 * - [X] foo   → aria-label="Completed task"  checked   ← 认，且是勾选
 * - [x] bar   → 勾选
 * - [ ] baz   → 未勾选
 * - [y] qux   → 普通列表项
 * ```
 *
 * 所以**接受 `x` 与 `X`**。规范语料（GFM 0.29 的 2 条 + cmark-gfm 自带
 * `test/extensions.txt` 的 3 条）里一个大写样例都没有，两道门禁都覆盖不到这一格 ——
 * 正因如此才必须写在这儿：不然将来有人"照着自动机改严格"，或反过来"照着 GitHub 改宽松"，
 * 都是静默的。
 *
 * ## 标记之后的空白：**原样保留**（这一条是实测纠出来的）
 *
 * 第一版实现写的是"把标记后的空白全吃掉、再补回一个空格"，注释里还编了个理由。
 * **那是错的**，实测（同上）：
 *
 * ```text
 * - [ ] foo       → <input ...> foo        1 个空格（就是源码里那个）
 * - [ ]   foo     → <input ...>   foo      3 个空格，没被折叠
 * - [ ]\tfoo      → <input ...>\tfoo       制表符也原样留着
 * ```
 *
 * 正确的模型更简单：**只切掉标记本身那 3 个字符，后面的字节一个都不动**，
 * 并且 checkbox 后面**不额外补空格**。这样上面三条全部对上，规范门禁那两条
 * 也是逐字节对上的（`- [ ] foo` 里那个空格本来就来自源码）。
 *
 * 顺带把"吃掉空白"这套逻辑整个删掉了 —— 少一段逻辑，少一个能写错的地方。
 *
 * ## 三处已知的偏离（都写在这，别让它们悄悄存在）
 *
 * 1. **`- [ ] ` 末尾带一个空格时不认。** 上游认为它是任务项（`]` 后有空白），
 *    但 markdown-it 在我们看到它之前就把行尾空白去掉了 —— `- [ ] ` 与 `- [ ]`
 *    在树里完全一样，**已经无法区分**。要在这一层修只能自写块级规则，
 *    代价远大于收益。规范语料里没有这种写法。
 * 2. **不产出 `class="task-list-item"` / `class="contains-task-list"`。**
 *    GitHub 网页版会加（还会加 `aria-label`、`id=""`），但 GFM **规范**的期望输出
 *    里没有（`<li><input disabled="" type="checkbox"> foo</li>`），而规范门禁是
 *    逐字节比较。要加 class 就得改门禁的期望值，那是本末倒置。
 * 3. **松列表的形态跟 cmark-gfm，不跟 GitHub 网页版。**
 *    cmark-gfm 的 html 渲染器在 `<li>` 一开标签就写 `<input>`，段落再跟在后面
 *    （`<li><input ...>\n<p>foo</p>\n</li>`）；而 GitHub 网页版会把 checkbox
 *    **挪进第一个 `<p>` 里**（`<li>\n<p><input ...> foo</p>\n</li>`）。
 *    我们跟前者 —— 因为门禁的期望字节是 cmark-gfm 产的，而且 checkbox 作为
 *    `li` 的直接子节点更好选中（`li > input` 一个选择器同时管紧列表与松列表）。
 *    规范语料里没有松列表的任务项，这一格同样没有门禁覆盖。
 *
 * > 另外两处**属于参考实现、不是我们的偏离**，记着免得误判：
 * > GitHub 网页版对软换行输出 `<br>`（它是按评论的 `breaks: true` 口径渲染的），
 * > 而 GFM 规范的期望输出是普通换行 —— 我们的 `breaks: false` 是对的。
 * > 上游 `open_tasklist_item` 里那句 `strstr(input, "[x]")` 看着会在
 * > "括号里是空格、但行内后文出现 `[x]`"时误判勾选；实测没有这个表现
 * > （`- [ ] see [x] here` 是未勾选），所以这里按括号里那一个字符判定即可。
 */

import { type ElementNode, isElement, type RenderNode, text } from './node.ts';

/** 一个任务标记的语义。 */
export interface TaskMarker {
  /** `[x]` / `[X]` 是已完成。 */
  readonly checked: boolean;
  /** 标记占几个字符（恒为 3：`[` + 一个字符 + `]`）。 */
  readonly length: number;
}

/**
 * 标记本身占的字符数。**恒为 3**，是下面所有 `slice()` 的依据。
 *
 * 单独写成常量而不是散落的字面量：这个数在"判定"与"改写"两处都要用，
 * 两处写不一样的后果是**静默吃掉正文**（`slice(3)` 写成 `slice(2)` 会留下一个 `]`）。
 */
const MARKER_LENGTH = 3;

/**
 * 标记的匹配式。
 *
 * 用 `(?=...)` 前视而不是把空白也吃进匹配范围：匹配式只负责回答"这里是不是一个标记"，
 * **一个字节都不消费**。消费几个字符由 `MARKER_LENGTH` 统一决定 ——
 * 两处分头写"消费多少"，正是"吃掉正文"这类 bug 的温床。
 *
 * `\n` 不在字符类里：这是 `scan_tasklist` 第 2 条的直接翻译（所以 `- [ ]` 整行不是任务项）。
 * `.` 也不在：括号里恰好一个字符。
 */
const MARKER_PATTERN = /^\[([ xX])\](?=[ \t\v\f])/;

/**
 * 一个文本串的开头是不是任务标记。
 *
 * @param value 候选文本（列表项第一个段落里**第一个**文本节点的内容）。
 */
export function matchTaskMarker(value: string): TaskMarker | null {
  const matched = MARKER_PATTERN.exec(value);
  if (matched === null) {
    return null;
  }
  return { checked: (matched[1] ?? ' ') !== ' ', length: MARKER_LENGTH };
}

/**
 * checkbox 的属性。
 *
 * ⚠️ **顺序是契约，不是随手写的。** 顺序照 GFM 规范的期望字节 ——
 * 它按字母序（`checked` < `disabled` < `type`），因为上游的规范生成流程会把属性排序。
 * （cmark-gfm 自己写的是 `type` / `checked` / `disabled`，顺序不同、字节就不同。）
 * HTML 属性本来没有顺序语义，但我们的规范门禁是**逐字节**比较，
 * 所以这里排序错一位就会红（`serializeAttrs` 按插入顺序输出）。
 */
function checkboxAttrs(checked: boolean): Record<string, string> {
  return checked ? { checked: '', disabled: '', type: 'checkbox' } : { disabled: '', type: 'checkbox' };
}

/**
 * 造一个 checkbox 元素。每次都新建对象与属性表，不与别人共享。
 *
 * `input` 的收尾写法是 `>` 而不是 ` />`（见 `html.ts` 的 `VOID_TAILS`），
 * 也不是这里的职责 —— 这里只管造节点。
 */
export function checkbox(checked: boolean): ElementNode {
  return { kind: 'element', tag: 'input', attrs: checkboxAttrs(checked), children: [] };
}

/** 容器标签：只有它们的孩子才算"列表项"。 */
const LIST_TAGS: ReadonlySet<string> = new Set(['ul', 'ol']);

/**
 * 把一个列表项改写成任务列表项。不是任务项就**原样返回同一个对象**。
 *
 * 原样返回同一个对象是有意的：调用方（`mapElement`）用它做"这棵子树要不要重建"
 * 的判断，于是**不含任务标记的文档一个节点都不会被重建**。
 */
function markItem(item: ElementNode): ElementNode {
  const first = item.children[0];
  if (first === undefined) {
    return item;
  }

  // 松列表的段落是显式的；紧列表被渲染器拍平了，标记直接挂在 li 下。
  // 两种形态下"标记所在的那串行内节点"不一样，其余处理完全相同。
  const inline = isElement(first) && first.tag === 'p' ? first.children : item.children;

  const head = inline[0];
  if (head === undefined || head.kind !== 'text') {
    // 段落以元素开头（如 `- *[ ] foo*`）→ 标记不在段首，不是任务项。
    return item;
  }

  const marker = matchTaskMarker(head.text);
  if (marker === null) {
    return item;
  }

  // 只切掉标记那 3 个字符，**后面的字节一个都不动**（实测要求，见文件头）。
  // 因为匹配式要求 `]` 后必须有一个空白字符，所以 rest 一定非空 ——
  // 不会产出空文本节点。
  const rest = head.text.slice(marker.length);
  const rebuilt: RenderNode[] = [text(rest), ...inline.slice(1)];

  if (isElement(first) && first.tag === 'p') {
    // cmark-gfm 把 checkbox 写在 `<li>` 上、段落跟在后面（见文件头偏离 3）。
    return {
      kind: 'element',
      tag: item.tag,
      attrs: item.attrs,
      children: [checkbox(marker.checked), { ...first, children: rebuilt }, ...item.children.slice(1)],
    };
  }

  return {
    kind: 'element',
    tag: item.tag,
    attrs: item.attrs,
    children: [checkbox(marker.checked), ...rebuilt],
  };
}

/**
 * 走一棵树，改写成任务列表形态。**不改输入**，且**没有标记时原样返回同一批对象**。
 *
 * `insideList` 记的是"当前节点的父级是不是列表" —— 只有列表的孩子才是 `li`，
 * 而 `li` 才可能是任务项。传布尔值而不是在 `li` 上再判一次父级，是因为
 * 节点本身不记父指针（树要能序列化）。
 */
function mapNodes(nodes: readonly RenderNode[], insideList: boolean): readonly RenderNode[] {
  let changed = false;
  const out: RenderNode[] = [];

  for (const node of nodes) {
    const next = isElement(node) ? mapElement(node, insideList) : node;
    if (next !== node) {
      changed = true;
    }
    out.push(next);
  }

  return changed ? out : nodes;
}

function mapElement(node: ElementNode, insideList: boolean): RenderNode {
  const children = mapNodes(node.children, LIST_TAGS.has(node.tag));
  const isItem = insideList && node.tag === 'li';

  if (!isItem && children === node.children) {
    // 这棵子树里一个任务标记都没有 → 原样返回，不重建。
    return node;
  }

  const rebuilt: ElementNode = { kind: 'element', tag: node.tag, attrs: node.attrs, children };
  if (!isItem) {
    return rebuilt;
  }

  const marked = markItem(rebuilt);

  // `markItem` 原样返回了 rebuilt（这里不是任务项）**且**子树本身也没被改动，
  // 就把**原来那个对象**还回去。少了这一句，任何 `ul`/`li` 都会被重建一遍 ——
  // 于是"不含任务标记的文档一个节点都不会被重建"这句只对非列表部分成立，
  // 而且 `applyTaskLists` 不再幂等（对已处理过的树再跑一遍会换掉所有 li 对象）。
  return marked === rebuilt && children === node.children ? node : marked;
}

/**
 * 把整棵渲染树转成任务列表形态。
 *
 * 纯函数：不改输入；不含标记时返回的树与原树**共享全部节点**（所以渲染一份
 * 普通文档不会因为多了这道工序而多一份分配）。
 *
 * **幂等**：对已经处理过的树再跑一遍是空操作 —— 标记位置现在是一个 `input`
 * 元素（不是文本），`markItem` 会在"段落以元素开头"那一支直接返回。
 */
export function applyTaskLists(nodes: readonly RenderNode[]): readonly RenderNode[] {
  return mapNodes(nodes, false);
}
