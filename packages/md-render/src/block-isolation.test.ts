/**
 * 块切片的自包含性 —— T14 ③ 的判据（跨块产物的失效边界）。2026-10-26。
 *
 * ## 这一批要回答的问题
 *
 * 增量解析要复用"没变的块"的渲染树。**前提是：一个块的渲染树是它自己源码的函数。**
 *
 * 这一批实测出来的答案是：**不是**，而且有**三种机制**让它不是 —— 三种都在
 * `md-render` 的渲染核里，都不是 bug，而是 Markdown 本身的语义：
 *
 * | # | 机制 | 谁在做 | 语料里有没有 |
 * |---|---|---|---|
 * | 1 | **引用式链接的定义**（`[k]: http://…`）在**别的块**里 | markdown-it 的 `reference` 规则，先把全文的定义收进 `env.references`，再解析行内 | **有**：11 份语料、**24** 个块 |
 * | 2 | **脚注编号按首次引用顺序**，回链 id 也是全局的 | `footnote.ts` | **有**：`global-state-lf.md`、**2** 个块 |
 * | 3 | **标题锚点要去重**（第二个同名标题变 `a-1`） | `slug.ts` 的 `Slugger`，`#seen` 是一份**跨块**的状态 | **有**：`global-state-lf.md`、**4** 个块 |
 *
 * ⚠️ **2 与 3 是 2026-10-27 才升到语料级的**（第五批补的 `global-state-lf.md`）。
 * 在那之前这份表上写的是"没有（语料里一份脚注都没有）"，而当时的第 4 条判据
 * 断言的是"**不同 ⟺ 含 `][`**"—— 那句话在只有机制 1 的语料上**碰巧成立**。
 * 补了语料之后它当场红了（22 → 30），红得正是地方：**`][` 不是"跨块"的同义词，
 * 它只是三种触发条件里的一种**。现在那两条判据按**三种触发条件**分开报。
 *
 * ## 结论（给下一个做 ② 变更检测的人）
 *
 * 一个块的渲染树 = `f(块自己的源码, 全局输入)`。全局输入至少三样：
 * **引用定义集合** / **脚注定义集合** / **标题锚点去重状态**。
 * 所以：
 *
 * * 缓存键**不能**只是"块自己的源码"（本文件第 11 条判据把这种坏缓存**跑给你看**：
 *   改一条定义，链接永远停在旧地址，而没有任何一处报错）；
 * * 定义**不在任何块里** —— 链接引用定义不产出节点，于是它落在块区间的**洞**里
 *   （第 9 条判据）。**块级 diff 永远看不见它。**
 * * 于是 ③ 的答案只能是"全局输入变了 ⇒ 消费它的块全部重算"，而不是
 *   "按块形状列一张不可缓存名单"。原计划里那张"不可缓存名单"是**错的方向**：
 *   今天 436 个块切片之后**没有一个**切出 0 块或 2 块（第 1 条判据），
 *   结构上块块自包含；不自包含的是**内容对全局状态的依赖**。
 *
 * ## 为什么判据分成这么多条
 *
 * 一条"切片都对"失败时说不清是：切出了别的块 / 切出了多个块 / 结构对了但
 * 锚点错了 / 只是链接退化了。四件事的修法完全不同。所以按"能分开报"拆，
 * 并且**两条方向都要**：
 *
 * * 有跨块触发的块**允许**不同（正向）
 * * 没有跨块触发的块**必须**相同（反向 —— 这条才有牙）
 *
 * 只有正向的话，"全都不同"也能让它绿。
 *
 * ⚠️ 2026-10-27 之前"跨块触发"被写成了单一的 `][`。补上 `global-state-lf.md`
 * 之后那两条判据从 22 变成 30，多出来的 8 个块里 **4 个是重名标题**（切片里
 * 拿到的是 `参数` 而不是 `参数-1`）、**2 个是脚注引用**（切片里没有定义 ⇒ 退化成
 * 字面文本）、另有 2 个是 `global-state-lf.md` 自己的引用式链接块。
 * 所以触发条件现在是**三种**，判据也按三种分开报。
 *
 * ## ⚠️ 这一批**没有生产代码**
 *
 * 交付物是**测量结果 + 判据**：`md-render` 今天没有任何缓存，`renderDocument`
 * 每次都全量重算，所以"失效边界"这件事在生产链路上还不存在。等 ② 的检测器
 * 落地时，本文件就是它的验收标准（`docs/05-T14-交接提示词.md` §3 第 3 条
 * 原话："要么重算、要么有判据证明不受影响"）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { blockTag, splitBlocks } from './block.ts';
import { flattenText, isElement, type RenderNode } from './node.ts';
import { renderDocument, type RenderOptions } from './render.ts';
import { CORPUS_SAMPLES } from './test-corpus.ts';

// ---------------------------------------------------------------------------
// 扫描：20 份语料 × 2 种行尾 × 每一块，切下来重渲染
// ---------------------------------------------------------------------------

/** 一个块的切片结果。`blockCount` 不是 1 时，`identical` 一定是 `false`。 */
interface BlockScan {
  readonly label: string;
  readonly index: number;
  readonly tag: string | undefined;
  /** 全文里那一块的节点 —— 判"标题锚点有没有变"要拿它比 `id`。 */
  readonly node: RenderNode;
  readonly slice: string;
  /** 切片自己渲染出几个顶层块。 */
  readonly blockCount: number;
  /** 切片恰好一个块时，那一个节点。用来比 `id`，省一次重渲染。 */
  readonly replayed: RenderNode | undefined;
  /** 与全文里那一块**逐字段**相同（含标题 id / 脚注编号这些跨块状态）。 */
  readonly identical: boolean;
}

/**
 * 逐块切下来重渲染。
 *
 * 切片用的是 `blockRanges[i]`，**不是**"按行数猜一个范围" —— 那会把
 * 第一批的成果绕过去，测的就不是同一件事了。
 */
function scanAll(options: RenderOptions = {}): readonly BlockScan[] {
  const scan: BlockScan[] = [];
  for (const { label, markdown } of CORPUS_SAMPLES) {
    const doc = renderDocument(markdown, options);
    const blocks = splitBlocks(doc.nodes);
    for (const [index, block] of blocks.entries()) {
      const range = doc.blockRanges[index] ?? null;
      if (range === null) {
        continue;
      }
      const slice = markdown.slice(range.from, range.to);
      const replayed = splitBlocks(renderDocument(slice, options).nodes);
      scan.push({
        label,
        index,
        tag: blockTag(block),
        node: block.node,
        slice,
        blockCount: replayed.length,
        replayed: replayed.length === 1 ? replayed[0]?.node : undefined,
        identical:
          replayed.length === 1 && isDeepStrictEqual(replayed[0]?.node, block.node),
      });
    }
  }
  return scan;
}

const SCAN = scanAll();

/** 切片里有**全引用式链接**的语法（`[text][label]` / `![alt][label]`）。 */
function hasReferenceLink(slice: string): boolean {
  // 只认全引用式（`][`）。折叠式 `[k][]` 与简写式 `[k]` 语料里没有 ——
  // 这是**针对语料的探测器**，不是一条 Markdown 谓词。真要泛化得先有语料。
  return slice.includes('][');
}

/**
 * 切片里**可能**有脚注引用（`[^x]`）。
 *
 * 同样是针对语料的探测器：`[^x]` 只有在**有定义**时才是脚注，否则是字面文本。
 * 而"切片里没有定义"正是这一条要抓的 —— 所以按**语法形状**判，不按渲染结果判。
 */
function hasFootnoteRef(slice: string): boolean {
  return slice.includes('[^');
}

/**
 * 这一块的**切片**拿到的标题 `id` 与全文里不一样。
 *
 * 这是机制 3 的精确判据：重名标题在切片里是**第一个**，于是拿到 `参数`；
 * 而全文里它是第二个，拿到 `参数-1`。**块里的字一个都没变**。
 */
function headingIdDiffers(entry: BlockScan): boolean {
  if (!isElement(entry.node)) return false;
  if (!/^h[1-6]$/.test(entry.node.tag)) return false;
  const replayed = entry.replayed;
  if (replayed === undefined || !isElement(replayed)) return true;
  return (replayed.attrs.id ?? '') !== (entry.node.attrs.id ?? '');
}

/** 三种跨块触发条件。**顺序固定**，判据按这个顺序报。 */
type CrossBlockReason = 'reference-link' | 'footnote-ref' | 'heading-anchor';

/**
 * 这一块**为什么**可能与全文不同（空数组 = 没有理由，它必须逐字段相同）。
 *
 * ⚠️ 写成"返回**全部**命中的理由"而不是"第一个命中的理由"：一块可以同时
 * 引用式链接 + 重名标题，只报一个会让"另一个也命中了"这件事消失。
 */
function crossBlockReasons(entry: BlockScan): readonly CrossBlockReason[] {
  const reasons: CrossBlockReason[] = [];
  if (hasReferenceLink(entry.slice)) reasons.push('reference-link');
  if (hasFootnoteRef(entry.slice)) reasons.push('footnote-ref');
  if (headingIdDiffers(entry)) reasons.push('heading-anchor');
  return reasons;
}

/** 按理由分组计数，写失败信息用。 */
function countByReason(entries: readonly BlockScan[]): Readonly<Record<CrossBlockReason, number>> {
  const counts: Record<CrossBlockReason, number> = {
    'reference-link': 0,
    'footnote-ref': 0,
    'heading-anchor': 0,
  };
  for (const entry of entries) {
    for (const reason of crossBlockReasons(entry)) counts[reason] += 1;
  }
  return counts;
}

/** 一次渲染的顶层块，`index` 那一块（越界就炸，别用 `!` 糊过去）。 */
function blockAt(markdown: string, index: number, options: RenderOptions = {}): RenderNode {
  const node = renderDocument(markdown, options).nodes[index];
  assert.ok(node !== undefined, `前置自检：${JSON.stringify(markdown)} 没有第 ${index} 块`);
  return node;
}

/** 元素的子节点（非元素直接炸 —— 用例里只对元素用）。 */
function childrenOf(node: RenderNode): readonly RenderNode[] {
  assert.ok(isElement(node), '前置自检：这一块是元素');
  return node.children;
}

/** 块里第一个指定标签的子元素（没有就 `undefined`）。 */
function childWithTag(node: RenderNode, tag: string): RenderNode | undefined {
  return childrenOf(node).find((child) => isElement(child) && child.tag === tag);
}

/** 元素的属性（非元素直接炸）。 */
function attrsOf(node: RenderNode): Readonly<Record<string, string>> {
  assert.ok(isElement(node), '前置自检：这一块是元素');
  return node.attrs;
}

// ---------------------------------------------------------------------------
// 判据
// ---------------------------------------------------------------------------

test('语料全量：每一块的切片都**恰好**产出一个块（436 块）', () => {
  // 这是"块级缓存"这件事的结构前提。它一旦不成立（切出 0 块 / 2 块），
  // 谈"复用这一块的渲染树"就没有意义了 —— 所以先钉住它，再谈内容。
  //
  // 实测 436 块（20 份 × 2 种行尾）里 **0 个**不满足。这条断言同时钉住规模：
  // 语料一改，这个数会变，**逼着人重新量一遍**，而不是让后面的比例悄悄失效。
  assert.equal(SCAN.length, 436, '语料变了就重新量一遍（20 份 × 2 行尾 = 436 块）');

  const broken = SCAN.filter((entry) => entry.blockCount !== 1).map(
    (entry) => `${entry.label} 第 ${entry.index} 块（${entry.tag ?? '#text'}）切出 ${entry.blockCount} 块：${JSON.stringify(entry.slice.slice(0, 60))}`,
  );
  assert.deepEqual(broken, [], '每一块切下来都必须恰好是一个块');
});

test('语料全量：切片重渲染后，**块标签**与全文那一块一致', () => {
  // 上一条只管"数量恰好一个"。数量对而**换了个块**（段落切出标题）同样坏，
  // 而且更隐蔽 —— 高度估算与装具全都按标签选。
  const changed = SCAN.filter((entry) => entry.blockCount === 1).filter((entry) => {
    const replayed = splitBlocks(renderDocument(entry.slice).nodes)[0];
    return replayed === undefined ? true : blockTag(replayed) !== entry.tag;
  });
  assert.deepEqual(
    changed.map((entry) => `${entry.label} 第 ${entry.index} 块：${entry.tag} → ${JSON.stringify(entry.slice.slice(0, 60))}`),
    [],
  );
});

test('语料全量：**没有**跨块触发的块，切片重渲染必须与全文逐字段相同（406 块）', () => {
  // 反向那条，也是唯一有牙的一条：正向"有触发的可以不同"在"全都不同"时
  // 照样绿。406 = 436 − 30。
  //
  // ⚠️ 先钉住**被检查的块数**：只写"没有一个不合格"的话，探测器哪天退化成
  // `return true`（"全都算跨块"），这一条会**空转着变绿** —— 0 个待检项，
  // 当然一个都不不合格。这类"判据恒真"是 `细节-工作约定.md` §二十 那一类。
  const checked = SCAN.filter((entry) => crossBlockReasons(entry).length === 0);
  assert.equal(checked.length, 406, '没有跨块触发的块应当是 406 个（436 − 30）');
  const suspicious = checked.filter((entry) => !entry.identical);
  assert.deepEqual(
    suspicious.map(
      (entry) => `${entry.label} 第 ${entry.index} 块 ${entry.tag ?? '#text'}：${JSON.stringify(entry.slice.slice(0, 80))}`,
    ),
    [],
    '没有三种触发条件的块，切片必须与全文逐字段相同（否则有第四种跨块机制没被记账）',
  );
});

test('⚠️ 语料全量：与全文不同的块恰好 **30** 个，且每一个都能说出理由', () => {
  // 上一条证明"没理由的都相同"；这一条证明"不同的**都有**理由"。
  // 两条合起来才是"不同 ⟺ 命中至少一种触发条件"。
  //
  // 数量钉死是为了让**第四种机制**无处藏身：2026-10-27 补上 `global-state-lf.md`
  // 时这个数从 22 变成 30，红得正是地方 —— 多出来的 8 个块里 4 个是重名标题、
  // 2 个是脚注引用、2 个是新语料自己的引用式链接。
  const differing = SCAN.filter((entry) => !entry.identical);
  assert.equal(differing.length, 30, '语料里"切片与全文不同"的块数变了 —— 先查是不是多了新的跨块机制');

  const unexplained = differing.filter((entry) => crossBlockReasons(entry).length === 0);
  assert.deepEqual(
    unexplained.map(
      (entry) => `${entry.label} 第 ${entry.index} 块 ${entry.tag ?? '#text'}：${JSON.stringify(entry.slice.slice(0, 80))}`,
    ),
    [],
    '这些块与全文不同，但三种触发条件一个都不命中 —— 有别的东西在跨块',
  );

  // 三种机制各自命中多少块。**分开报**是这一条的重点：合成一个"30 个都有理由"
  // 会让"某一种机制其实一个块都没命中"看不出来（例如脚注那条如果是 0，
  // 说明 `[^` 探测器坏了，而总数仍然是 30）。
  assert.deepEqual(
    countByReason(differing),
    { 'reference-link': 24, 'footnote-ref': 2, 'heading-anchor': 4 },
    '三种触发条件各自的命中数 —— 任何一个变成 0 都说明那个探测器退化了',
  );
});

test('语料全量：上面三条的结论与 `linkify` 取值无关（引擎按它缓存两个实例）', () => {
  // `renderDocument` 的引擎按 `linkify` 分成两个实例（构造选项，不是 `parse`
  // 的参数）。只测默认值的话，"另一个实例少装了一条规则"这类事故看不见 ——
  // 而它同样不报错。
  const other = scanAll({ linkify: false });
  assert.equal(other.length, SCAN.length, '两种取值下的块数必须一致');
  assert.deepEqual(
    other.map((entry) => entry.identical),
    SCAN.map((entry) => entry.identical),
    '`linkify: false` 下"哪些块不同"必须与默认值一致',
  );
});

test('⚠️ 重名标题：第二个同名标题的锚点是 `a-1`，切片里只有 `a`', () => {
  // 机制 3：`Slugger` 的 `#seen` 是**跨块**状态。语料里没有重名标题，
  // 所以这条只有合成用例能钉住。
  const markdown = '# A\n\n# A\n';
  const full = blockAt(markdown, 1);
  const slice = renderDocument(markdown.slice(0, 4)).nodes[0];
  assert.ok(slice !== undefined, '前置自检：切片切得出那一块');

  assert.equal(attrsOf(full).id, 'a-1', '全文里第二个 `# A` 必须被去重成 `a-1`');
  assert.equal(attrsOf(slice).id, 'a', '切片单独渲染时它是第一个 `A`');

  // 差别**只在 id 上**：正文一个字都没变。所以"比对文字"这种省事的缓存校验
  // 会认为这一块没变 —— 而大纲里的链接已经指向别处了。
  assert.equal(flattenText([full]), flattenText([slice]), '文字相同（所以文字比对抓不住它）');
  assert.deepEqual(childrenOf(full), childrenOf(slice), '子节点相同');
});

test('⚠️ 引用式链接：定义在**别的块**里 ⇒ 切片把链接退化成字面文本', () => {
  // 机制 1，也是语料里**唯一**被覆盖的那一种。两个方向都测：定义在后、定义在前。
  // 两种都必须坏 —— 说明"定义在哪一块"根本不重要，重要的是它**不在这一块**。
  for (const markdown of ['见 [x][k]。\n\n[k]: http://e\n', '[k]: http://e\n\n见 [x][k]。\n']) {
    // 两种写法里段落都是**第 0 块** —— 定义不产出节点，所以它在后也在 0
    // （"定义在前"时第一个节点仍然从定义之后开始，见第一批那条判据）。
    const full = blockAt(markdown, 0);
    const range = renderDocument(markdown).blockRanges[0];
    assert.ok(range !== undefined && range !== null, '前置自检：段落那一块有区间');

    const slice = renderDocument(markdown.slice(range.from, range.to)).nodes[0];
    assert.ok(slice !== undefined, '前置自检：切片切得出那一块');

    // 全文里：`见 ` + `<a href="http://e">x</a>` + `。` —— 三段，中间那个是链接。
    const fullChildren = childrenOf(full);
    assert.equal(fullChildren.length, 3, '前置自检：全文里是「文字 + 链接 + 文字」三段');
    const anchor = childWithTag(full, 'a');
    assert.ok(anchor !== undefined, '全文里有一个 `<a>`');
    assert.equal(attrsOf(anchor).href, 'http://e');

    // 切片里：整句退化成**一个文本节点**，`[x][k]` 原样留着。
    assert.deepEqual(
      childrenOf(slice).map((child) => (isElement(child) ? `<${child.tag}>` : flattenText([child]))),
      ['见 [x][k]。'],
      '切片里链接退化成了字面文本',
    );
  }
});

test('⚠️ 脚注：显示序号按**首次引用顺序**、id 按**标签** —— 两者都是全文状态', () => {
  // 机制 2。语料里一份脚注都没有，所以这条只有合成用例能钉住。
  //
  // ⚠️ 标签故意取 `b` / `a`，**与顺序相反** —— 用 `[^1]` 那种标签与序号同值的
  // 写法，会把"序号来自顺序"和"序号来自标签"这两件事混成一件，判据看起来绿、
  // 其实什么都没钉住（`细节-工作约定.md` §二十）。
  const markdown = '甲[^b] 乙[^a]。\n\n[^a]: A\n[^b]: B\n';
  const full = blockAt(markdown, 0);

  const sups = childrenOf(full).filter((child) => isElement(child) && child.tag === 'sup');
  assert.equal(sups.length, 2, '前置自检：两个引用');

  const refs = sups.map((sup) => {
    const ref = childrenOf(sup)[0];
    assert.ok(ref !== undefined && isElement(ref), '`<sup>` 里是 `<a>`');
    return ref;
  });

  // 显示序号 = **首次引用顺序**（0 起 + 1），与标签无关。
  assert.equal(flattenText([refs[0] as RenderNode]), '1', '先被引用的 `[^b]` 显示 1');
  assert.equal(flattenText([refs[1] as RenderNode]), '2', '后被引用的 `[^a]` 显示 2');
  // id 与 href = **标签**，与顺序无关。
  assert.equal(attrsOf(refs[0] as RenderNode).href, '#fn-b');
  assert.equal(attrsOf(refs[0] as RenderNode).id, 'fnref-b');
  assert.equal(attrsOf(refs[1] as RenderNode).href, '#fn-a');
  assert.equal(attrsOf(refs[1] as RenderNode).id, 'fnref-a');

  // 把引用顺序调个头 ⇒ 显示序号跟着换，id 不换。这才证明"序号是全文状态"。
  const swapped = blockAt('甲[^a] 乙[^b]。\n\n[^a]: A\n[^b]: B\n', 0);
  const swappedFirst = childrenOf(swapped).find((child) => isElement(child) && child.tag === 'sup');
  assert.ok(swappedFirst !== undefined, '前置自检：换序后仍有引用');
  const swappedRef = childrenOf(swappedFirst)[0];
  assert.ok(swappedRef !== undefined && isElement(swappedRef), '`<sup>` 里是 `<a>`');
  assert.equal(flattenText([swappedRef]), '1', '换成先引用 `[^a]` ⇒ 它显示 1');
  assert.equal(attrsOf(swappedRef).id, 'fnref-a', 'id 只跟标签走');

  // 切片里：两个引用都退化成字面文本 —— 没有定义就没有 `sup`。
  const range = renderDocument(markdown).blockRanges[0];
  assert.ok(range !== undefined && range !== null, '前置自检：段落那一块有区间');
  const slice = renderDocument(markdown.slice(range.from, range.to)).nodes[0];
  assert.ok(slice !== undefined, '前置自检：切片切得出那一块');
  assert.deepEqual(
    childrenOf(slice).map((child) => (isElement(child) ? `<${child.tag}>` : flattenText([child]))),
    ['甲[^b] 乙[^a]。'],
  );
});

test('正向对照：七种常见块的切片与全文**逐字段相同**', () => {
  // 没有这一条，"切片全都不同"也能让上面几条绿 —— 那测的是"全都坏"，
  // 不是"坏的只有那三种"。所以这里把七种**必须相同**的块排成一排。
  const markdown = [
    '一段话。', // 段落
    '',
    '## 标题', // 标题（不重名 ⇒ 锚点不受跨块状态影响）
    '',
    '```js\nconst a = 1;\n```', // 围栏代码
    '',
    '| a |\n| --- |\n| 1 |', // 表格
    '',
    '- 一\n- 二', // 列表
    '',
    '> [!NOTE]\n> 提示', // 提示框（第一道工序）
    '',
    '- [ ] 一\n- [x] 二', // 任务列表（第二道工序）
    '',
  ].join('\n');

  const doc = renderDocument(markdown);
  const blocks = splitBlocks(doc.nodes);
  assert.equal(blocks.length, 7, '前置自检：七块');

  for (const [index, block] of blocks.entries()) {
    const range = doc.blockRanges[index];
    assert.ok(range !== undefined && range !== null, `前置自检：第 ${index} 块有区间`);
    const replayed = renderDocument(markdown.slice(range.from, range.to)).nodes;
    assert.equal(replayed.length, 1, `第 ${index} 块（${blockTag(block)}）切片切出了 ${replayed.length} 块`);
    assert.deepEqual(replayed[0], block.node, `第 ${index} 块（${blockTag(block)}）切片与全文必须逐字段相同`);
  }
});

test('⚠️ 链接引用定义**不属于任何块**：它落在块区间的洞里，块级 diff 永远看不见它', () => {
  // 这是 ③ 的关键事实：定义是**全局输入**，而它自己**不产出节点** ⇒
  // 没有块、没有区间 ⇒ "哪一块变了"这个问题**问不到它头上**。
  // 增量解析若只做块级 diff，改一条定义会让全篇引用停在旧地址，**不报错**。
  const markdown = '[k]: http://e\n\n正文\n';
  const doc = renderDocument(markdown);
  assert.equal(doc.nodes.length, 1, '前置自检：定义不产出节点，只有正文一块');

  const range = doc.blockRanges[0];
  assert.ok(range !== undefined && range !== null, '前置自检：正文那一块有区间');
  assert.equal(
    markdown.slice(0, range.from),
    '[k]: http://e\n\n',
    '区间之前的那段（定义 + 空行）不属于任何块',
  );

  // 极端形态：整份文档只有定义 ⇒ **一个块都没有**，`blockRanges` 是空数组。
  // 于是"改一条定义"在这份文档里连一个可以失效的块都找不到。
  const onlyDefinitions = '[k]: http://e\n';
  assert.deepEqual(renderDocument(onlyDefinitions).blockRanges, []);
});

test('⚠️ 坏缓存演示：只按块自己的源码做键 ⇒ 改一条定义，链接永远停在旧地址', () => {
  // `docs/05-T14-交接提示词.md` §3 第 4 条要求"先写一条**故意坏掉**的用例，
  // 确认判据会红"。这里坏的不是判据，是**缓存**本身 —— 把它跑给你看：
  //
  // 1. 朴素缓存：键 = 块的源码切片，值 = 渲染树节点。
  // 2. 改一条引用定义 ⇒ 段落那一块的**源码一个字都没变** ⇒ 缓存命中。
  // 3. 命中的是旧节点（`http://old`），而全文渲染是 `http://new`。
  // 4. 全程**没有任何一处报错** —— 唯一的发现手段就是本文件那种"与全文对账"。
  const before = '见 [x][k]。\n\n[k]: http://old\n';
  const after = '见 [x][k]。\n\n[k]: http://new\n';

  /** 朴素缓存：只按块自己的源码做键。 */
  const cache = new Map<string, RenderNode>();
  const sliceOf = (markdown: string, index: number): string => {
    const range = renderDocument(markdown).blockRanges[index];
    assert.ok(range !== undefined && range !== null, '前置自检：这一块有区间');
    return markdown.slice(range.from, range.to);
  };
  const remember = (markdown: string): void => {
    for (const [index, node] of renderDocument(markdown).nodes.entries()) {
      cache.set(sliceOf(markdown, index), node);
    }
  };

  remember(before);
  assert.equal(sliceOf(after, 0), sliceOf(before, 0), '前置自检：改定义**没动**段落那一块的源码');

  const cached = cache.get(sliceOf(after, 0));
  const truth = blockAt(after, 0);
  assert.ok(cached !== undefined, '前置自检：缓存命中了（这正是坏事）');

  const hrefOf = (node: RenderNode): string | undefined => {
    const anchor = childWithTag(node, 'a');
    return anchor === undefined ? undefined : attrsOf(anchor).href;
  };
  assert.equal(hrefOf(cached), 'http://old', '缓存里还是旧地址');
  assert.equal(hrefOf(truth), 'http://new', '全文渲染是新的');

  // 这就是"半对的缓存比没有缓存更坏"的具体形态：**看起来命中率很高**，
  // 而且没有任何断言会红 —— 除非拿缓存与全文对账。
  assert.notDeepEqual(cached, truth, '缓存与全文不一致（唯一的发现手段）');
});
