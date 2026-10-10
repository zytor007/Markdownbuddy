/**
 * 批注**落点**判据的测试 —— 本仓用得最多的那种形状：**差分探针**。
 *
 * ## 这一层最容易出的静默故障
 *
 * 落点错了不会抛、不会红，只会**悄悄改掉渲染**：强调掉了、围栏里多出一段可见文本、
 * 表格塌成段落。而"批注不改变渲染结果"正是 `docs/05-T11` 给 T11e 定的**唯一**那句话
 * —— 所以这一层不能只验"函数返回了一个数"，要验**那个数是不是真的安全**。
 *
 * ## 三组判据，各自守一件事
 *
 * | 这一组 | 漏了它会长什么样 |
 * |---|---|
 * | **守卫表零漏放** | 表漏掉一类节点 ⇒ 每个候选落点都要多渲染一次才认出来（**只是慢**，不会错 —— 但慢到某一天有人把对拍删了，就变成会错了） |
 * | **结论永远安全** | 这是**判据本身**：拿语料里每一段选区跑一遍，断言结论要么拒绝、要么给出的落点**真的**不改渲染 |
 * | **形状 / 闸门 / 成本** | 落点往回退、跨行、占位内容没被选中、或守卫表退化成一个空集合 ⇒ 用户看到的是"批注挂在了别处"或者"功能变慢了" |
 *
 * ⚠️ 语料里每一条都是**实测**过有反例的构造（见 `CORPUS` 里的注释）。少一条，
 * 它守的那一类反例就悄悄回来了 —— 而这正是"判据表本身也要有牙"那条约定。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ANNOTATION_CLOSE, ANNOTATION_OPEN, buildAnnotation } from '@markdownbuddy/md-editor';
import { renderDocument } from '@markdownbuddy/md-render';

import {
  annotationEdit,
  annotationMissCopy,
  guardRanges,
  guardedAt,
  insertKeepsRendering,
  MAX_RENDER_PROBES,
  planAnnotation,
  planAnnotationRun,
  sameTree,
  type AnnotationMiss,
} from './annotation-placement.ts';
import { treeOf } from './test-doc.ts';

/**
 * 语料里统一用这一条 —— 落点的安全性**与内容无关**（剥注释是渲染侧的事）。
 *
 * ⚠️ 这两个常量是**两样东西**，别混（第一版就混过，见 `annotationText` 的注）：
 *
 * * `CONTENT` 是占位**内容**（两个定界符之间那几个字）—— `planAnnotation` /
 *   `annotationEdit` / `planAnnotationRun` 收的都是它；
 * * `TEXT` 是**整条注释文本**（真插进源码的那一串）—— 只有
 *   `insertKeepsRendering` 收它（它要的就是"插这一串会不会改渲染"）。
 */
const CONTENT = '注';
const TEXT = '<!-- 注 -->';

/**
 * 语料。**每一条都对应一类实测出来的反例，或一处必须放行的正常位置**。
 *
 * ⚠️ 不要为了"让探针过"而删条目：删掉一条 = 它守的那类反例从此无人看。
 */
const CORPUS: readonly string[] = [
  // ── 普通正文：绝大多数落点都该放行 ──
  '这是一段普通的正文，后面还有别的字。',
  '甲 乙 丙',
  '正文\n\n第二段',
  '第一行\n第二行',
  '正文A<!-- a --> 正文B<!-- b -->',
  // ── 强调 / 删除线：闭合定界符的 `from` 是**实测**的破口 ──
  '**加粗**普通字',
  '**加粗文字**普通字',
  '*斜*',
  '***粗斜***',
  '~~删~~',
  '**a *b* c**',
  'a *b* c **d** e',
  // ── 行内代码 / 围栏 / 缩进代码：剥完注释会多一个空文本节点 ──
  '`代码`',
  '``a`b``',
  '`代码`后',
  '```js\ncode\n```\n',
  '```\n<!-- 围栏里 -->\n```\n',
  // ⚠️ **缩进**的围栏（实测：`'  ```js'` 的 `FencedCode` 从 **2** 起）。这一条守的是
  // `BLOCK_GUARD` 里 `FencedCode` 那一半 —— 围栏的 `from` 在缩进**之后**，而往那
  // 两个空格里插注释会让围栏**认不出来**（整块塌成一段带反引号的正文）。没有这一条，
  // 把 `FencedCode` 从 `BLOCK_GUARD` 里删掉是**全绿**的（突变验证抓出来的）。
  '  ```js\n  code\n  ```\n',
  '    indented\n',
  // ── 链接四形态：引用式 / 快捷式 / 脚注引用都是 `Link` 且**没有 `URL`** ──
  '[文字](http://a.b)',
  '[文字](http://a.b "标题")',
  '[文字][ref]\n\n[ref]: http://a.b\n',
  '[文字]\n\n[文字]: http://a.b\n',
  '<http://a.b>',
  '![alt](a.png)',
  '正文[^1]\n\n[^1]: 脚注\n',
  // ── 块结构：行首标记与"行与行的关系" ──
  '# 标题',
  '## 二级标题',
  '标题\n===\n',
  '> 引用',
  '> [!NOTE]\n> 提示内容',
  '- 项',
  '1. 项',
  '- [ ] 待办',
  '- [x] 待办',
  '- 一层\n  - 二层\n',
  '---',
  '***',
  '甲  \n乙',
  // ── 表格：分隔行是整行一个节点 ──
  '| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |',
  // ── 公式（注入的扫描器画的，守卫表认不出 —— 靠对拍） ──
  '$x$ 与 $$y$$',
  // ── 转义 / HTML 块（`html: false`：HTML 就是普通文字） ──
  '\\*转义\\*',
  '<div>x</div>',
  '<!-- 整行 -->',
];

// ---------------------------------------------------------------------------
// 一、差分探针：守卫表零漏放
// ---------------------------------------------------------------------------

/**
 * 守卫表**今天已知漏掉**的位置 —— 两向核对：多一条要红，少一条也要红。
 *
 * ## 为什么"允许漏"而不是"必须完备"
 *
 * 因为完备是**做不到**的：决定"插一个字符会不会改解析"的东西里，至少有三类
 * 不在语法树上 —— 注入的 `$` 扫描器、行内 token 的边界（`token.type` 的事，
 * 树里没有）、以及"这一行末尾与下一行开头的关系"。要把它们全收进来，
 * 守卫表就得再实现一遍解析器。
 *
 * 而漏掉的代价**只是多渲染一次**（扫描会接着往右找，对拍是权威）——
 * 所以正确的做法是**如实列出来**、并给成本判据一个上界，而不是假装完备。
 *
 * ⚠️ 这张表**不是白名单**：多出一条（比如上游加了个新构造）要红，
 * 少一条（有人把某一类补进守卫表了）也要红 —— 少那一条的提示是"把它从表里删掉"，
 * 否则这张表会慢慢变成一份没人看的化石。
 */
const KNOWN_LOOSE: readonly string[] = [
  // 行尾紧后面是一个**块级**构造（这里嵌了一层 `BulletList`）。插一条注释到第二行
  // **缩进那两个空格里**（`@5` / `@6`），下一行的嵌套列表被当成**懒续行**吞进上一段。
  // 要挡住它得判"下一行的第一个非空白位置有没有节点起步"—— 而那条判据会
  // **过拒**一整个正常用法（`'正文\n# 标题'` 的行尾其实安全）。
  // 代价：这两个位置各多一次对拍。
  '"- 一层\\n  - 二层\\n" @5',
  '"- 一层\\n  - 二层\\n" @6',
  // `$` 是**注入的扫描器**画的，语法树里就是一个普通 `Paragraph`
  // （实测 `'$x$ 与 $$y$$'` 的树只有 `Document > Paragraph`）。要在这里挡住它，
  // 就得把 `plan-injections.ts` 那套注入面也接进来 —— 而那一份注入面的意义是
  // "编辑态装饰"与"审计矩阵"两处同源，批注落点不是它的第三个读者。
  // 代价：这几个位置各多一次对拍。
  '"$x$ 与 $$y$$" @0',
  '"$x$ 与 $$y$$" @1',
  '"$x$ 与 $$y$$" @2',
  '"$x$ 与 $$y$$" @7',
  '"$x$ 与 $$y$$" @10',
];

test('差分探针：守卫表漏放的位置，**逐条**与 `KNOWN_LOOSE` 对上（两向）', () => {
  // 这一条守的是**便宜那一半**。守卫表漏掉一类位置时，扫描会多做几次对拍
  // （结论仍然对，因为对拍是权威），但"多几次"没有一个上界 —— 而
  // `MAX_RENDER_PROBES` 是硬的。所以漏放要**记账**，不能"反正能跑"。
  const loose: string[] = [];

  for (const source of CORPUS) {
    const ranges = guardRanges(source, treeOf(source));
    const baseline = renderDocument(source).nodes;

    for (let at = 0; at <= source.length; at += 1) {
      if (guardedAt(ranges, at)) {
        continue;
      }
      if (!insertKeepsRendering(source, baseline, at, TEXT)) {
        loose.push(`${JSON.stringify(source)} @${at}`);
      }
    }
  }

  // ⚠️ 比的是**集合**，不是序列：这条判据要说的是"哪些位置漏了"，
  // 而 `CORPUS` 的排列顺序与"漏了哪些"无关。按序列比会让"往语料里插一条
  // 无关条目"这种无害改动报红（假警报），而假警报的症状是有人把这条判据删掉。
  const sorted = (entries: readonly string[]): string[] => [...entries].sort();
  assert.deepEqual(
    sorted(loose),
    sorted(KNOWN_LOOSE),
    '漏放清单变了 —— 多出来的是"上游加了新构造"，少掉的要把那一条从 KNOWN_LOOSE 里删掉',
  );
});

// ---------------------------------------------------------------------------
// 二、差分探针：结论永远安全
// ---------------------------------------------------------------------------

test('差分探针：`planAnnotation` 给出的落点**永远**不改渲染', () => {
  // 这是本模块的**判据本身**。语料上每一段"一个字"的选区都跑一遍：
  // 结论要么是拒绝（四种选区理由），要么给出的 `at` 必须真的安全。
  const broken: string[] = [];
  let placed = 0;
  let blank = 0;
  let nowhere = 0;

  for (const source of CORPUS) {
    const root = treeOf(source);
    const baseline = renderDocument(source).nodes;

    for (let from = 0; from < source.length; from += 1) {
      const selection = { from, to: from + 1 };
      const placement = planAnnotation({ source, root, selection, content: CONTENT });

      if (placement.kind === 'rejected') {
        // 单字选区里唯一说得通的拒绝理由是"选中的那一个字是换行"。
        assert.equal(
          placement.reason,
          'blank-selection',
          `${JSON.stringify(source)} @${from}：单字选区不该给出别的理由`,
        );
        blank += 1;
        continue;
      }
      if (placement.kind === 'no-safe-spot') {
        nowhere += 1;
        continue;
      }

      placed += 1;
      if (!insertKeepsRendering(source, baseline, placement.at, TEXT)) {
        broken.push(`${JSON.stringify(source)} @${from} ⇒ at=${placement.at}`);
      }
    }
  }

  assert.deepEqual(broken, [], '这些落点插进去之后渲染变了');
  // 自检（工作约定 4）：三种收场**都要出现过**，否则上面那条可能什么都没验。
  // 下界取实测值（174）往下留一点余量 —— 它守的是"语料被人悄悄改小"，
  // 不是"样本数必须精确等于多少"（精确值会让每一次往语料里加条目都要改这里）。
  assert.ok(placed > 150, `放行的样本太少（${placed}）—— 语料是不是被改小了`);
  assert.ok(blank > 0, '一条 `blank-selection` 都没有 —— 语料里没有多行文档？');
  assert.ok(nowhere > 0, '一条 `no-safe-spot` 都没有 —— 语料里那几条"不该能插"的构造呢');
});

test('整行选区也能落点（最常见的用法），且落点**只可能**在行尾', () => {
  let placed = 0;
  for (const source of CORPUS) {
    const root = treeOf(source);
    const breakAt = source.indexOf('\n');
    const firstLine = breakAt < 0 ? source : source.slice(0, breakAt);
    if (firstLine.trim() === '') {
      continue;
    }

    const placement = planAnnotation({
      source,
      root,
      selection: { from: 0, to: firstLine.length },
      content: CONTENT,
    });

    if (placement.kind !== 'at') {
      continue;
    }
    placed += 1;
    // 选区右端**就是**行尾 ⇒ 往右没有地方可挪，落点只能是它自己。
    assert.equal(placement.at, firstLine.length, `${JSON.stringify(source)}：整行选区只能落在行尾`);
    assert.equal(placement.shifted, 0, `${JSON.stringify(source)}：不该有位移`);
  }
  assert.ok(placed > 15, `整行选区放行的样本太少（${placed}）`);
});

// ---------------------------------------------------------------------------
// 三、闸门与形状
// ---------------------------------------------------------------------------

test('四种选区理由**逐个**转交，一个都不许被吃掉', () => {
  const source = '正文第一行\n正文第二行';
  const root = treeOf(source);

  const cases: readonly (readonly [{ from: number; to: number }, string])[] = [
    [{ from: 2, to: 2 }, 'empty-selection'],
    [{ from: 5, to: 6 }, 'blank-selection'], // 那个字符是 `\n` ⇒ 全空白
    [{ from: 0, to: 6 }, 'selection-spans-lines'], // 跨过换行
    [{ from: 0, to: 999 }, 'out-of-range'],
  ];

  for (const [selection, reason] of cases) {
    const placement = planAnnotation({ source, root, selection, content: CONTENT });
    assert.equal(placement.kind, 'rejected', `${reason}：该被拒`);
    assert.equal(
      placement.kind === 'rejected' ? placement.reason : '',
      reason,
      `${reason}：理由不对`,
    );
  }
});

test('⚠️ 落点**只往右挪**，从不往左退，也从不跨行', () => {
  for (const source of CORPUS) {
    const root = treeOf(source);
    for (let from = 0; from < source.length; from += 1) {
      const to = from + 1;
      const placement = planAnnotation({ source, root, selection: { from, to }, content: CONTENT });
      if (placement.kind !== 'at') {
        continue;
      }
      assert.ok(placement.at >= to, `${JSON.stringify(source)} @${from}：落点往回退了`);
      assert.equal(placement.shifted, placement.at - to, 'shifted 与实际位移不符');
      // 行尾之内（含行尾）：锚点是行级的，落点跑到下一行就挂到别的文字上了。
      const lineEnd = source.indexOf('\n', to);
      const bound = lineEnd < 0 ? source.length : lineEnd;
      assert.ok(
        placement.at <= bound,
        `${JSON.stringify(source)} @${from}：落点跨到了下一行`,
      );
    }
  }
});

test('⚠️ 围栏代码块**里面**没有安全落点 —— 如实说找不到', () => {
  // `parseAnnotations` 是词法扫描，它会**认**围栏里的注释；而渲染侧**不剥**它们
  // （围栏是单个 `fence` token，里面没有文本节点让状态机启动）。两边各自都对，
  // 合起来就是"批注落进代码里会被渲染出来" ⇒ 落点判据必须挡住。
  const source = '```\ncode\n```\n';
  const root = treeOf(source);
  const at = source.indexOf('code');
  const to = at + 'code'.length;

  const placement = planAnnotation({
    source,
    root,
    selection: { from: at, to },
    content: CONTENT,
  });

  assert.equal(placement.kind, 'no-safe-spot');
  if (placement.kind !== 'no-safe-spot') {
    return;
  }
  // 交回来的是**试过的候选位置的范围**：从选区右端到行尾。
  // ⚠️ 它**不是**整行 —— `from` 是选区右端，不是行首（这个字段曾经叫 `line`，
  // 而这条判据自己就照着那个错名字把 `from` 当行首写过一次）。
  assert.equal(placement.searched.from, to, '搜索起点该是选区右端');
  assert.equal(placement.searched.to, source.indexOf('\n', to), '搜索终点该是行尾');
  // 分开报：**一个候选都没去对拍**说明整块被守卫表一次挡掉了。
  // 否则（比如 probes 很多）就是"扫到行尾没找到"，那是另一回事。
  assert.equal(placement.probes, 0, '围栏整块都在守卫表里 —— 不该有候选走到对拍那一步');
});

test('紧贴强调闭合定界符时**往右挪**，落点不破格式（`docs/04` §3 T11e 的破口）', () => {
  // 实测破口：`**加粗<!-- 注 -->**` 里闭合的 `**` 前面变成 `>`（标点），
  // 按 CommonMark 的 flanking 规则**不再是右翼** ⇒ 强调当场掉。
  const source = '**加粗**普通字';
  const root = treeOf(source);
  const at = source.indexOf('加粗');

  const placement = planAnnotation({
    source,
    root,
    selection: { from: at, to: at + 2 },
    content: CONTENT,
  });

  assert.equal(placement.kind, 'at');
  if (placement.kind !== 'at') {
    return;
  }
  assert.ok(placement.shifted > 0, '该挪的时候没挪 —— 那条破口又回来了');

  // 钉住**为什么**要挪：不挪的那种写法确实会掉强调。
  assert.equal(source.slice(0, at + 2) + TEXT + source.slice(at + 2), '**加粗<!-- 注 -->**普通字');
  assert.equal(
    insertKeepsRendering(source, renderDocument(source).nodes, at + 2, TEXT),
    false,
    '不挪也安全？那这条缺口已经不存在了，请改文档',
  );
});

// ---------------------------------------------------------------------------
// 四、便宜那一半的形状
// ---------------------------------------------------------------------------

test('守卫表按**闭区间**判：节点两端都算碰到', () => {
  const ranges = [{ from: 4, to: 6 }];
  assert.equal(guardedAt(ranges, 3), false);
  assert.equal(guardedAt(ranges, 4), true);
  assert.equal(guardedAt(ranges, 5), true);
  assert.equal(guardedAt(ranges, 6), true);
  assert.equal(guardedAt(ranges, 7), false);
});

test('守卫表收的是"不许碰"的区间，且**不**把容器收进来', () => {
  // `**加粗文字**普通字`：两个 `EmphasisMark` 与里面的文字。
  // 容器（`Paragraph` / `StrongEmphasis`）**不在**表里 —— 收进来等于整行都不许插。
  const source = '**加粗文字**普通字';
  const ranges = guardRanges(source, treeOf(source));
  const hit = (at: number): boolean => guardedAt(ranges, at);

  assert.equal(hit(0), true, '开头的 `**` 该被挡');
  assert.equal(hit(2), true, '`**` 的右端也该被挡（闭区间）');
  assert.equal(hit(3), false, '标签内部是合法落点');
  assert.equal(hit(5), false, '标签内部是合法落点');
  assert.equal(hit(6), true, '闭合的 `**` 左端必须被挡');
  assert.equal(hit(8), true, '闭合的 `**` 右端必须被挡');
  assert.equal(hit(9), false, '定界符之后是合法落点');
});

test('没有 `URL` 子节点的 `Link` 外壳整段被挡，有的那种只挡定界符', () => {
  const inline = '[文字](http://a.b)';
  // `文字` 那两个字符的内部（偏移 2）是合法落点。
  assert.equal(
    guardedAt(guardRanges(inline, treeOf(inline)), 2),
    false,
    '行内链接的标签内部该放行',
  );

  const reference = '[文字][ref]\n\n[ref]: http://a.b\n';
  assert.equal(
    guardedAt(guardRanges(reference, treeOf(reference)), 2),
    true,
    '引用式链接的标签内部必须被挡 —— 标签原文要拿去查定义',
  );

  const footnote = '正文[^1]\n\n[^1]: 脚注\n';
  assert.equal(
    guardedAt(guardRanges(footnote, treeOf(footnote)), 4),
    true,
    '脚注引用也被 Lezer 收成 Link，同样要挡',
  );
});

test('⚠️ 守卫表**不是**一张"什么都挡"的表 —— 普通正文的绝大多数位置要放行', () => {
  // 挡太狠的症状很具体：一整行都判成"没有安全落点"，批注在正常正文上直接不可用。
  // 而它与"这一行真的不能插"长得一模一样，所以要有条判据把两者分开。
  const prose = '这是一段普通的正文，后面还有别的字。';
  const ranges = guardRanges(prose, treeOf(prose));
  let free = 0;
  for (let at = 0; at <= prose.length; at += 1) {
    if (!guardedAt(ranges, at)) {
      free += 1;
    }
  }
  assert.equal(free, prose.length + 1, '纯正文里一个位置都不该被守卫表挡住');
});

// ---------------------------------------------------------------------------
// 五、`sameTree` 自己的牙（判据要能红）
// ---------------------------------------------------------------------------

test('⚠️ `sameTree` 判得出差别 —— 否则上面那些绿都不算数', () => {
  const base = renderDocument('正文').nodes;
  assert.equal(sameTree(base, renderDocument('正文').nodes), true);
  // 差一个字符
  assert.equal(sameTree(base, renderDocument('正丈').nodes), false);
  // 差一个节点（多一个空文本节点）—— 这正是"行内 token 边界"那一类破口的形状
  assert.equal(
    sameTree(renderDocument('`代码`').nodes, renderDocument('<!-- 注 -->`代码`').nodes),
    false,
    '多出的空文本节点没被判出来 —— 那"守卫表零漏放"那条会失去意义',
  );
  // 差一个**顶层**节点（少一段）—— 上面那一对是"同一层里多一个节点"，走的是
  // 逐项比较；而这一对只有**长度**那一句看得见：`a` 比 `b` 短时循环根本走不到
  // `b` 末尾多出来的东西。少了它，`sameTree` 里那道长度闸删掉是**全绿**的
  // （突变验证抓出来的）。
  assert.equal(
    sameTree(renderDocument('甲').nodes, renderDocument('甲\n\n乙').nodes),
    false,
    '顶层节点数不同没被判出来 —— 长度闸是空的',
  );
  // 差一个属性
  assert.equal(sameTree(renderDocument('[a](x)').nodes, renderDocument('[a](y)').nodes), false);
  // 差一层嵌套
  assert.equal(sameTree(renderDocument('*a*').nodes, renderDocument('a').nodes), false);
});

test('⚠️ `sameTree` 不靠键序 —— 属性写法顺序不同不算变', () => {
  const left = [
    { kind: 'element' as const, tag: 'a', attrs: { href: 'x', title: 'y' }, children: [] },
  ];
  const right = [
    { kind: 'element' as const, tag: 'a', attrs: { title: 'y', href: 'x' }, children: [] },
  ];
  assert.equal(
    sameTree(left, right),
    true,
    '键序变了就报"渲染变了"是假警报 —— 症状是批注插不进去，且不指向真因',
  );
});

// ---------------------------------------------------------------------------
// 六、`annotationEdit`：插完之后占位内容要被选中
// ---------------------------------------------------------------------------

test('`annotationEdit` 给出插入点、源码、以及占位内容在新文档里的区间', () => {
  const edit = annotationEdit(5, '批注');
  const built = buildAnnotation('批注');

  assert.equal(edit.from, 5);
  assert.equal(built.ok, true);
  assert.equal(edit.insert, built.ok ? built.text : '');
  assert.equal(edit.insert, `${ANNOTATION_OPEN} 批注 ${ANNOTATION_CLOSE}`);

  // 占位内容必须**逐字**是那两个字，且落在 `insert` 里的正确位置。
  assert.equal(edit.insert.slice(edit.content.from - edit.from, edit.content.to - edit.from), '批注');
  // 而且它在新文档里的偏移 = 插入点 + 在 `insert` 里的相对位置。
  assert.equal(edit.content.from, 5 + edit.insert.indexOf('批注'));
});

test('占位内容里**没有**定界符 —— 否则用户一打字就把注释拆了', () => {
  const edit = annotationEdit(0, '批注');
  const content = edit.insert.slice(edit.content.from, edit.content.to);
  assert.equal(content, '批注');
  assert.ok(!content.includes(ANNOTATION_OPEN));
  assert.ok(!content.includes(ANNOTATION_CLOSE));
});

test('占位内容不合法时**抛**（编程错误，不是运行时状况）', () => {
  assert.throws(() => annotationEdit(0, '   '), /编程错误/);
  assert.throws(() => annotationEdit(0, 'a --> b'), /编程错误/);
});

// ---------------------------------------------------------------------------
// 七、成本：守卫表确实在挡
// ---------------------------------------------------------------------------

test('⚠️ `probes` 能分开报"对拍了几次" —— 守卫表退化成空集合时这条会红', () => {
  // 这一条是**性能判据**。删掉守卫表之后**正确性仍然成立**（对拍是权威），
  // 所以上面那些差分探针一条都不会红 —— 只有 `probes` 会变。
  //
  // 夹具刻意选"第一个候选就被守卫表挡住、要挪三格"的那种：
  //   `**加粗**普通字` 选 `加粗`（`to=4`）⇒ 候选 4/5/6 都在 `EmphasisMark` 里。
  //   * 有守卫表：4/5/6 被跳过，`at=7` 一次对拍就成 ⇒ `probes === 1`
  //   * 没有守卫表：4/5/6 各对拍一次都失败，`at=7` 第四次才成 ⇒ `probes === 4`
  const source = '**加粗**普通字';
  const placement = planAnnotation({
    source,
    root: treeOf(source),
    selection: { from: 2, to: 4 },
    content: CONTENT,
  });

  assert.equal(placement.kind, 'at');
  if (placement.kind !== 'at') {
    return;
  }
  assert.equal(placement.shifted, 3, '落点该挪三格（4 → 7）');
  assert.equal(
    placement.probes,
    1,
    '对拍次数不是 1 —— 守卫表没在挡（正确性看不出来，只有这一条能看见）',
  );
  assert.ok(placement.probes < MAX_RENDER_PROBES);
});

test('⚠️ 一张全是表格分隔行的语料上，`probes` 也不会失控', () => {
  // 表格的分隔行是**整行一个 `TableDelimiter` 节点**，所以守卫表能一次挡掉一整行。
  // 这条钉住"挡得住"：整行扫下来最多只有几次对拍。
  const source = '| 甲 | 乙 | 丙 |\n| --- | --- | --- |\n| 一 | 二 | 三 |\n';
  const root = treeOf(source);

  let worst = 0;
  for (let from = 0; from < source.length; from += 1) {
    const placement = planAnnotation({ source, root, selection: { from, to: from + 1 }, content: CONTENT });
    if (placement.kind === 'at' || placement.kind === 'no-safe-spot') {
      worst = Math.max(worst, placement.probes);
    }
  }

  assert.ok(worst <= 4, `最坏一次对拍了 ${worst} 次 —— 守卫表在表格上没挡住`);
  assert.ok(worst < MAX_RENDER_PROBES, '已经贴近上限了 —— 大文档上会变成"找不到安全位"');
});

// ---------------------------------------------------------------------------
// 八、接线层：一次按键摊成"要做什么"
// ---------------------------------------------------------------------------

test('阅读态如实说"要切到编辑态"，不猜一个偏移', () => {
  // 选区本身**完全合法**（正文里、单行、非空）—— 唯一挡住它的是"这一档做不了"。
  // 这一条钉住的是"阅读态不许试着插"：猜一个偏移的症状是批注挂在另一段文字上，
  // 而它不报错、也不指向真因。
  const source = '这是一段普通的正文。';
  const run = planAnnotationRun({
    source,
    root: treeOf(source),
    selection: { from: 0, to: 2 },
    content: CONTENT,
    editable: false,
  });

  assert.equal(run.kind, 'miss');
  assert.equal(run.kind === 'miss' ? run.miss : '', 'read-mode');
});

test('⚠️ 判档在判选区**之前** —— 阅读态听到的是"切到编辑态"，不是"先选中文字"', () => {
  // 两句话都对，但只有一句是用户此刻该听的：他在阅读态，连"选中"这件事都
  // 还没有源码坐标可言。顺序反过来的症状很具体 —— 阅读态按一下、被叫去选文字，
  // 选完再按**还是那句话**，于是用户以为功能坏了。
  const source = '正文';
  const run = planAnnotationRun({
    source,
    root: treeOf(source),
    selection: { from: 1, to: 1 }, // 空选区 ⇒ 编辑态下会得到 `empty-selection`
    content: CONTENT,
    editable: false,
  });

  assert.equal(run.kind === 'miss' ? run.miss : '', 'read-mode');
});

test('编辑态：合法选区 ⇒ 派一次插入事务，且占位内容真的落在注释里面', () => {
  const source = '这是一段普通的正文，后面还有别的字。';
  const root = treeOf(source);
  const run = planAnnotationRun({
    source,
    root,
    selection: { from: 0, to: 3 },
    content: CONTENT,
    editable: true,
  });

  assert.equal(run.kind, 'edit');
  if (run.kind !== 'edit') {
    return;
  }
  const { edit } = run;

  // ① 把这次编辑**真的应用一遍**，占位内容在新文档里那一段必须逐字是注释内容。
  //    这一条守的是"用户一打字就把它替换掉"那个机制 —— 区间算错一格的症状是
  //    他打的第一个字把 `-->` 拆了，而注释当场失效。
  const next = source.slice(0, edit.from) + edit.insert + source.slice(edit.from);
  assert.equal(next.slice(edit.content.from, edit.content.to), '注');

  // ② 这条链路**端到端**也是安全的：接线层真正调的就是这个函数，
  //    所以这里再对拍一次（与第 2 组同源，但那一组走的是 `planAnnotation`）。
  assert.equal(
    insertKeepsRendering(source, renderDocument(source).nodes, edit.from, TEXT),
    true,
  );
});

test('编辑态：四种选区理由**原样**转交（不许在接线层被吃掉或改写）', () => {
  const source = '正文第一行\n正文第二行';
  const root = treeOf(source);

  const cases: readonly (readonly [{ from: number; to: number }, AnnotationMiss])[] = [
    [{ from: 2, to: 2 }, 'empty-selection'],
    [{ from: 5, to: 6 }, 'blank-selection'],
    [{ from: 0, to: 6 }, 'selection-spans-lines'],
    [{ from: 0, to: 999 }, 'out-of-range'],
  ];

  for (const [selection, reason] of cases) {
    const run = planAnnotationRun({ source, root, selection, content: CONTENT, editable: true });
    assert.equal(run.kind, 'miss', `${reason}：该被拒`);
    assert.equal(run.kind === 'miss' ? run.miss : '', reason, `${reason}：理由不对`);
  }
});

test('编辑态：围栏里 ⇒ `no-safe-spot` —— "批注不许落在代码里"那道闸走通整条链路', () => {
  // 这是本批点名要接上的那一件（`docs/04` §2.3："接线时必须**同时**接上
  // '批注不许落在代码里'那道闸"）。上面第 6 条验的是 `planAnnotation`，
  // 这一条验的是**接线层真正会调的那个入口**也认这件事 —— 两处都要有，
  // 因为"接线层绕过了判据"正是那种两边各自都对、合起来是错的故障。
  const source = '```\ncode\n```\n';
  const at = source.indexOf('code');
  const run = planAnnotationRun({
    source,
    root: treeOf(source),
    selection: { from: at, to: at + 4 },
    content: CONTENT,
    editable: true,
  });

  assert.equal(run.kind, 'miss');
  assert.equal(run.kind === 'miss' ? run.miss : '', 'no-safe-spot');
});

// ---------------------------------------------------------------------------
// 九、失败理由的清册与文案
// ---------------------------------------------------------------------------

/**
 * `AnnotationMiss` 的**全部**取值，以及每一条的收场。
 *
 * ⚠️ 写成 `Record<AnnotationMiss, …>` 而不是数组：漏一个取值是 **`tsc` 的事**，
 * 不是"靠人记得往数组里补一行"。这与 `mapping.ts` 那两张穷尽表同一条纪律 ——
 * 而它在这里尤其重要：漏掉的那一条恰好就是"用户按了键、什么都没说"。
 */
const MISS_ROSTER: Readonly<Record<AnnotationMiss, 'copy' | 'unreachable'>> = {
  'read-mode': 'copy',
  'empty-selection': 'copy',
  'blank-selection': 'copy',
  'selection-spans-lines': 'copy',
  'out-of-range': 'unreachable',
  'no-safe-spot': 'copy',
};

test('⚠️ 五条能发生的理由**每一条**都有两段文案（少一条 = 按了键什么都没说）', () => {
  const problems: string[] = [];

  for (const [miss, verdict] of Object.entries(MISS_ROSTER) as readonly [
    AnnotationMiss,
    'copy' | 'unreachable',
  ][]) {
    const copy = annotationMissCopy(miss);

    if (verdict === 'unreachable') {
      // 反向：被声明为"到不了"的那一条**不许**偷偷有文案 —— 给一条不可达的
      // 分支编人话，等于把"这里应该什么都不发生"改写成"这里会显示一句话"，
      // 而下一个人会以为它真的会出现（`tableReveal.ts` 那条同款）。
      if (copy !== null) {
        problems.push(`${miss} 被声明为到不了，却给了文案 —— 声明过期了`);
      }
      continue;
    }

    if (copy === null) {
      problems.push(`${miss} 没有文案 —— 用户按了键、什么都没发生、也没有解释`);
      continue;
    }
    if (copy.label.trim() === '' || copy.detail.trim() === '') {
      problems.push(`${miss} 的文案是空的`);
    }
    // `label` 是状态栏上那一小段、`detail` 是悬停时的完整解释。
    // 两段写成同一句话的症状是"悬停看了半天，得到的还是那一小段"。
    if (copy.label === copy.detail) {
      problems.push(`${miss} 的 label 与 detail 是同一句`);
    }
  }

  assert.deepEqual(problems, []);
});

test('⚠️ 清册本身要有牙：删掉一条"到不了"的声明，上面那条会红', () => {
  // 工作约定：判据要能红。上面那条遍历的是 `MISS_ROSTER`，所以它会不会漏，
  // 取决于那张表全不全 —— 而"全不全"由类型守着（`Record<AnnotationMiss, …>`）。
  // 这一条把那个守护**显式**验一次：清册的键数必须等于联合的取值数。
  const kinds = Object.keys(MISS_ROSTER);
  assert.equal(kinds.length, 6, `清册只有 ${kinds.length} 条 —— 是不是漏了一种理由`);
  assert.ok(kinds.includes('out-of-range'), '`out-of-range` 那条声明不见了？');
  // 顺带：`no-safe-spot` 与 `read-mode` 是**本层**新加的两条（不来自 `SelectionRejection`），
  // 它们最容易在"照抄选区那四种"时被漏掉。
  assert.ok(kinds.includes('no-safe-spot'));
  assert.ok(kinds.includes('read-mode'));
});
