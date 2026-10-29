/**
 * 全局输入指纹（`incremental/globals.ts`）—— T14 ② 的第二块、③ 的答案，2026-10-27。
 *
 * ## 这一层回答的是"别的块会不会被我改坏"
 *
 * `change.ts` 只看位置，`globals.ts` 只看值。合起来才能回答"这块的树能不能
 * 照搬上一次的"。判据分成三段：
 *
 * 1. **指纹本身**（第 1–13 条）：四样输入各自什么时候变、什么时候不该变。
 * 2. **决定**（第 14–17 条）：`planReuse` 那四列必须互不重叠、并起来是全部旧块。
 * 3. **健全性**（第 18 条）：20 份语料 × 2 种行尾 × 8 种编辑，逐块比对
 *    **2943 次、0 个反例**。反例 = "指纹相同、字节相同、树却不同"。
 *
 * ## 第 5 条与第 10 条是本文件的脑子
 *
 * 它们都是**"改了，但指纹说没变"**，而且都是**对的**：
 *
 * * 第 5 条：同一个标签定义两次时**先定义者胜** ⇒ 改第二条的地址什么都不影响。
 * * 第 10 条：脚注**定义体**不在指纹里 ⇒ 改它指纹不变，而文末脚注区真的变了。
 *   这一条靠"脚注区的区间是 `null`"兜住，所以那条判据**同时断言两件事**：
 *   指纹没变 **且** 脚注区的区间是 `null`。少断言后一半，这条判据就变成了
 *   "指纹漏了一样东西"的证据，而它其实是在证明另一件事。
 *
 * 两条都是"如果不懂就以为是 bug"的那种，所以它们必须自己站出来说话。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockTag, splitBlocks } from '../block.ts';
import { renderDocument } from '../render.ts';
import { CORPUS_SAMPLES } from '../test-corpus.ts';
import { mapChange } from './change.ts';
import {
  differingInputs,
  EMPTY_GLOBAL_INPUTS,
  type GlobalInputs,
  planReuse,
  sameGlobalInputs,
} from './globals.ts';

/** 一份 Markdown 的全局输入。 */
function globals(markdown: string): GlobalInputs {
  return renderDocument(markdown).globalInputs;
}

/** 引用定义的 `标签 → 地址`，写成好读的字符串（失败信息里比对象清楚）。 */
function refPairs(input: GlobalInputs): readonly string[] {
  return input.references.map((entry) => `${entry.label}=${entry.href}`);
}

test('空文档 / 纯正文：四样输入全空', () => {
  for (const markdown of ['', '甲\n\n乙\n', '\n\n\n']) {
    const input = globals(markdown);
    assert.deepEqual(input, EMPTY_GLOBAL_INPUTS, `这份文档不该有任何跨块状态：${JSON.stringify(markdown)}`);
  }
});

test('引用定义：两条换个位置，指纹**不变**（按标签排序）', () => {
  const forward = globals('[a]: http://a\n[b]: http://b\n\n见 [a] [b]\n');
  const backward = globals('[b]: http://b\n[a]: http://a\n\n见 [a] [b]\n');

  assert.deepEqual(refPairs(forward), ['A=http://a', 'B=http://b']);
  assert.deepEqual(refPairs(backward), ['A=http://a', 'B=http://b'], '排序 ⇒ 与定义顺序无关');
  assert.equal(sameGlobalInputs(forward, backward), true);
});

test('引用定义：改地址 ⇒ `references` 单独报出来', () => {
  const before = globals('[k]: http://old\n\n见 [k]\n');
  const after = globals('[k]: http://new\n\n见 [k]\n');

  assert.deepEqual(differingInputs(before, after), ['references']);
});

test('引用定义：改标题（`title`）也算变了', () => {
  const before = globals('[k]: http://a\n\n见 [k]\n');
  const after = globals('[k]: http://a "标题"\n\n见 [k]\n');

  assert.deepEqual(refPairs(before), ['K=http://a']);
  assert.deepEqual(differingInputs(before, after), ['references'], '只有 href 参与比较是不够的');
});

test('⚠️ 同一个标签定义两次：**先定义者胜** ⇒ 改第二条，指纹一个字都不变', () => {
  const before = globals('[k]: http://first\n[k]: http://second\n\n见 [k]\n');
  const after = globals('[k]: http://first\n[k]: http://zzz\n\n见 [k]\n');

  // 实测：`env.references.K.href === 'http://first'`，第二条根本没进 `env`。
  assert.deepEqual(refPairs(before), ['K=http://first']);
  assert.deepEqual(refPairs(after), ['K=http://first']);
  assert.deepEqual(differingInputs(before, after), [], '这条编辑真的什么都不影响 —— 指纹说"没变"是对的');
});

test('但删掉第一条 ⇒ 第二条顶上 ⇒ `references` 变', () => {
  const before = globals('[k]: http://first\n[k]: http://second\n\n见 [k]\n');
  const after = globals('[k]: http://second\n\n见 [k]\n');

  assert.deepEqual(refPairs(before), ['K=http://first']);
  assert.deepEqual(refPairs(after), ['K=http://second']);
  assert.deepEqual(differingInputs(before, after), ['references']);
});

test('标签大小写归一：`[K]` 与 `[k]` 是同一个标签', () => {
  const input = globals('[k]: http://a\n\n见 [K]\n');

  assert.deepEqual(refPairs(input), ['K=http://a'], 'markdown-it 的 normalizeReference 会 toUpperCase');
  assert.equal(
    sameGlobalInputs(input, globals('[K]: http://a\n\n见 [k]\n')),
    true,
    '同一份文档换一种大小写写法，指纹必须一样',
  );
});

test('脚注定义集合：排序，与定义顺序无关', () => {
  const forward = globals('甲[^a] 乙[^b]\n\n[^a]: A\n[^b]: B\n');
  const backward = globals('甲[^a] 乙[^b]\n\n[^b]: B\n[^a]: A\n');

  assert.deepEqual(forward.footnoteDefs, ['a', 'b']);
  assert.deepEqual(backward.footnoteDefs, ['a', 'b']);
  assert.equal(sameGlobalInputs(forward, backward), true, '定义换个位置不是全局输入变了');
});

test('⚠️ 脚注引用顺序：**顺序有关**，只改顺序就只报 `footnoteRefs`', () => {
  const before = globals('甲[^b] 乙[^a]\n\n[^a]: A\n[^b]: B\n');
  const after = globals('甲[^a] 乙[^b]\n\n[^a]: A\n[^b]: B\n');

  assert.deepEqual(before.footnoteDefs, ['a', 'b']);
  assert.deepEqual(after.footnoteDefs, ['a', 'b'], '定义集合一个字没变');
  assert.deepEqual(before.footnoteRefs, ['b', 'a'], '首次引用顺序');
  assert.deepEqual(after.footnoteRefs, ['a', 'b']);
  assert.deepEqual(differingInputs(before, after), ['footnoteRefs'], '编号与脚注区顺序都取自它');

  // 顺手钉住"顺序真的影响渲染"：正文里的数字整个对调。
  const htmlBefore = JSON.stringify(renderDocument('甲[^b] 乙[^a]\n\n[^a]: A\n[^b]: B\n').nodes);
  const htmlAfter = JSON.stringify(renderDocument('甲[^a] 乙[^b]\n\n[^a]: A\n[^b]: B\n').nodes);
  assert.notEqual(htmlBefore, htmlAfter, '顺序变了、树也变了 —— 指纹必须跟着变');
});

test('⚠️ 脚注**定义体**不在指纹里 ⇒ 改了它指纹不变，靠"区间是 null"兜住', () => {
  const beforeDoc = renderDocument('甲[^a]\n\n[^a]: 旧\n');
  const afterDoc = renderDocument('甲[^a]\n\n[^a]: 新\n');

  assert.deepEqual(differingInputs(beforeDoc.globalInputs, afterDoc.globalInputs), [], '指纹看不见定义体');

  // 所以必须由位置兜住：脚注区那一步产出多个节点 ⇒ 区间是 `null` ⇒ 永远进 `unknown`。
  const footnoteSection = splitBlocks(afterDoc.nodes, afterDoc.blockRanges).filter(
    (block) => blockTag(block) === 'section',
  );
  assert.equal(footnoteSection.length, 1, '这份文档的末尾应该正好一个脚注区');
  assert.equal(footnoteSection[0]?.range, null, '脚注区没有区间 —— 这是指纹健全的唯一保险');

  // 而且它真的变了：少了这条，"指纹不变"就会被当成"什么都没变"。
  assert.notEqual(
    JSON.stringify(beforeDoc.nodes),
    JSON.stringify(afterDoc.nodes),
    '脚注区的内容真的变了',
  );
});

test('标题 id 序列：重名按出现顺序编号，且**不排序**', () => {
  assert.deepEqual(globals('# a\n\n# a\n\n# a\n').headingIds, ['a', 'a-1', 'a-2']);
  assert.deepEqual(globals('# 甲\n\n## 甲\n').headingIds, ['甲', '甲-1'], '不同级别也参与同一个去重');
  // ⚠️ 这一条挡的是"顺手排个序"：`['b','a']` 与 `['a','b']` 是两份不同的文档，
  // 排序之后它们会变成同一个指纹 —— 而它们的标题 id 完全相反。
  assert.deepEqual(globals('# b\n\n# a\n').headingIds, ['b', 'a']);
});

test('⚠️ 改前一个标题 ⇒ 后面同名标题的 id **跟着变**', () => {
  const before = globals('# a\n\n# a\n');
  const after = globals('# b\n\n# a\n');

  assert.deepEqual(before.headingIds, ['a', 'a-1']);
  assert.deepEqual(after.headingIds, ['b', 'a'], '第二个从 `a-1` 变回 `a` —— 它在**另一个块**里');
  assert.deepEqual(differingInputs(before, after), ['headingIds']);
});

test('标题只改大小写 / 尾随空格：id 序列不变（slug 会折叠掉）', () => {
  const before = globals('# Foo\n');
  const after = globals('# foo   \n');

  assert.deepEqual(before.headingIds, ['foo']);
  assert.deepEqual(after.headingIds, ['foo']);
  assert.deepEqual(differingInputs(before, after), [], '这两个块字节不同 ⇒ 它自己会重算；别处不受影响');
});

test('`differingInputs` 的顺序固定，且与 `sameGlobalInputs` 一致', () => {
  const before = globals('[k]: http://a\n\n甲[^x]\n\n[^x]: X\n\n# h\n');
  const after = globals('[k]: http://b\n\n乙[^y]\n\n[^y]: Y\n\n# h2\n');

  assert.deepEqual(differingInputs(before, after), [
    'references',
    'footnoteDefs',
    'footnoteRefs',
    'headingIds',
  ]);
  assert.equal(sameGlobalInputs(before, after), false);
  assert.equal(sameGlobalInputs(before, before), true);
});

test('`planReuse`：四列互不重叠，并起来正好是全部旧块', () => {
  const markdown = '甲[^a]\n\n乙\n\n丙\n\n[^a]: 注\n';
  const doc = renderDocument(markdown);
  const change = { from: 8, to: 9, insertedLength: 1 };

  const plan = planReuse(doc.blockRanges, change, doc.globalInputs, doc.globalInputs);

  const all = [...plan.reusable, ...plan.staleByGlobals, ...plan.touched, ...plan.unknown].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(
    all,
    doc.blockRanges.map((_, index) => index),
    '四列并起来必须一个不多一个不少',
  );
  assert.equal(new Set(all).size, all.length, '四列不许重叠');
  assert.ok(plan.unknown.length > 0, '脚注区没有区间 ⇒ 必须进 unknown');
  assert.deepEqual(plan.staleByGlobals, [], '全局没变时这一列是空的');
});

test('⚠️ `planReuse`：改动落在洞里 ⇒ 一个块都没碰到，但指纹变了 ⇒ 全部重算', () => {
  const markdown = '甲\n\n见 [k]\n';
  const doc = renderDocument(markdown);
  const next = renderDocument('甲\n\n[k]: http://a\n\n见 [k]\n');
  // `[2,3)` 是段落之间那个空行 —— 它不属于任何块（第四批的实测）。
  const change = { from: 2, to: 3, insertedLength: 13 };

  const plan = planReuse(doc.blockRanges, change, doc.globalInputs, next.globalInputs);

  assert.deepEqual(plan.touched, [], '在空行上加一条定义 ⇒ 谁的字节都没被碰过');
  assert.equal(plan.globalsEqual, false);
  assert.deepEqual(plan.differing, ['references']);
  assert.deepEqual(plan.reusable, [], '全局变了 ⇒ 谁都不许照搬');
  assert.deepEqual(
    plan.staleByGlobals,
    [0, 1],
    '两块都得重算，虽然一块都没被碰到 —— 这就是"touched 空 ≠ 没事"在决定层的形状',
  );
});

test('`planReuse`：区间为 `null` 的块**永远**不参与复用（全局没变也一样）', () => {
  const markdown = '甲[^a]\n\n[^a]: 注\n';
  const doc = renderDocument(markdown);
  const change = { from: 0, to: 1, insertedLength: 1 };

  const plan = planReuse(doc.blockRanges, change, doc.globalInputs, doc.globalInputs);

  assert.deepEqual(plan.unknown, [1], '脚注区');
  assert.deepEqual(plan.reusable, [], '没有区间的块连"字节变没变"都问不出来');
});

test('`planReuse.shifted` 原样转交 `mapChange.shifted`（不许自己再算一遍）', () => {
  const markdown = '甲\n\n乙\n\n丙\n';
  const doc = renderDocument(markdown);
  // 改第一块的第一个字 ⇒ 第一块被碰到，后两块整体后移 4 格。
  const change = { from: 0, to: 1, insertedLength: 5 };

  const plan = planReuse(doc.blockRanges, change, doc.globalInputs, doc.globalInputs);
  const map = mapChange(doc.blockRanges, change);

  // 逐项相同（`delta === 0` 时 `mapChange` 原样返回同一个对象，这里比的是**值**，
  // 不是引用 —— 引用相等是实现细节，写进判据就把它钉死了）。
  assert.deepEqual(plan.shifted, map.shifted);
  assert.equal(plan.shifted.length, doc.blockRanges.length, '与旧块区间等长');
  assert.equal(plan.shifted[0], null, '被碰到的块给不出新区间');
  assert.deepEqual(plan.shifted[1], { from: 7, to: 9 }, '没碰到的块整体平移 +4');
});

test('⚠️ `planReuse.shifted`：中间插一块 ⇒ 后面那些块**字节没变但序号变了**', () => {
  // 这条判据存在的唯一理由：给"按序号照搬"这个错法留一份**反例**。
  // 第七批接线的第一个消费者就是被它挡住的（见 `apps/desktop/src/app/reparse.ts`）。
  const before = '甲\n\n乙\n\n丙\n';
  const doc = renderDocument(before);
  // 在"甲"之后插一整个新段落（连同它前后的空行）。
  const inserted = '\n新段落\n';
  const after = before.slice(0, 2) + inserted + before.slice(2);
  const next = renderDocument(after);
  const change = { from: 2, to: 2, insertedLength: inserted.length };

  const plan = planReuse(doc.blockRanges, change, doc.globalInputs, next.globalInputs);

  assert.deepEqual(plan.touched, [0], '只有第一块被碰到');
  assert.deepEqual(plan.reusable, [1, 2], '后两块字节没变、指纹没变 ⇒ 树可以照搬');
  // 而"乙"在新文档里是**第 2 块**，不是第 1 块 —— 区间是唯一可靠的认法：
  assert.deepEqual(plan.shifted[1], { from: 8, to: 10 }, '第二块的新区间');
  assert.deepEqual(next.blockRanges[2], plan.shifted[1], '新文档里第 2 块的区间正是它');
  assert.notDeepEqual(
    next.blockRanges[1],
    plan.shifted[1],
    '按序号取第 1 块会拿到"新段落" —— 这就是"树能复用 ≠ 位置能复用"',
  );
});

/**
 * 健全性：**指纹相同 + 字节相同 ⇒ 树相同**。
 *
 * 编辑集刻意选得"看起来都无害"，其中三种（加标题 / 加定义 / 加脚注）会动到
 * 指纹，两种（追加段落 / 改一个字）不会。后两种才是真正会被复用的那一类。
 *
 * ⚠️ 比对的是**旧块在新文档里的同字节块**：按源码切片找，不按序号找 ——
 * 序号会因为插入整体错位，按序号比对就成了"比两个不相干的块"。
 */
test('健全性：20 份语料 × 8 种编辑，2943 次块比对，0 个反例', () => {
  const edits: readonly (readonly [string, (source: string) => string])[] = [
    ['追加段落', (source) => `${source}\n\n新增段落。\n`],
    ['前置标题', (source) => `# 新标题\n\n${source}`],
    ['追加定义', (source) => `${source}\n\n[zz]: http://zz\n`],
    ['改一个字', (source) => source.replace(/的/, '之')],
    ['追加脚注', (source) => `${source}\n\n甲[^zz]\n\n[^zz]: 注\n`],
    // ⚠️ 这一条是**专门为"指纹里少了 references 会怎样"准备的**：它改的是
    // 已有定义的地址，于是用到它的块**字节一个字都没变**、树却换了地址。
    // 少了 `references` 这一样，指纹会说"没变"，而反例会当场出现。
    // （不写成"把 http 换成 https"：语料里的定义本来就是 `https://`，
    //  那样一条都改不到 —— 跑完才发现，所以这里的口径是"换成任意新地址"。）
    ['改已有定义的目标', (source) => source.replace(/^(\[[^\]\n]+\]:[ \t]*)\S+/gm, '$1https://example.invalid/x')],
    // ⚠️ 下面两条是 2026-10-27 补语料时加的，各自瞄着指纹里的**一样**输入。
    // 它们改的是**别处的块**，而被影响的块字节一个字都没变：
    //   * 改第一个同名标题 ⇒ 后面同名标题的 `id` 从 `参数-1` 变回 `参数`
    //   * 在前面插一条脚注引用 ⇒ 后面那些引用的**显示序号**整体后移
    ['改首个同名标题', (source) => source.replace(/^## 参数$/m, '## 参数改')],
    // ⚠️ 这里**只插引用、不插定义**，标签取语料里已有的 `[^a]`：
    // 插一条新定义会同时改动 `footnoteDefs`，于是"指纹变了"被归到另一样输入上，
    // `footnoteRefs` 少了也照样绿（第一版就是这么写的，M12 当场逃逸）。
    // 只有"引用顺序变了、定义集合没变"才单独指向 `footnoteRefs`。
    ['前置脚注引用', (source) => `引 [^a] 一下\n\n${source}`],
  ];

  /**
   * 源码切片 → **全部**出现过的树（按文档顺序，不合并）。
   *
   * ⚠️ 这里**必须**留全部，不能"同一个切片只留第一次"。2026-10-27 补
   * `global-state-lf.md`（三个 `## 参数`）时实测：只留第一次的话，
   * `改首个同名标题` 之后两次出现的树**恰好对齐**（先 `参数`、再 `参数-1`，
   * 而改之前也是 `参数`、`参数-1`），反例一个都不出现 —— 突变 M11
   * （`headingIds` 整样不比）当场逃逸。这条判据当时是**假绿**的。
   */
  const blocksOf = (markdown: string): Map<string, string[]> => {
    const doc = renderDocument(markdown);
    const map = new Map<string, string[]>();
    doc.nodes.forEach((node, index) => {
      const range = doc.blockRanges[index];
      // 长度不等是另一条不变量（`block-range.test.ts` 钉着），这里不静默吞掉：
      // 吞掉的症状是"某一块没参与比对"，而这条判据的全部意义就是"比了几块"。
      if (range === undefined) {
        throw new Error(`blockRanges 与 nodes 不等长（第 ${index} 个）`);
      }
      // 区间为 `null` 的块**不参与**比对 —— 它的"字节"本来就不存在，
      // 而它是否可复用由 `planReuse` 的 `unknown` 那一列回答（见第 17 条）。
      if (range === null) return;
      const slice = markdown.slice(range.from, range.to);
      const tree = JSON.stringify(node);
      const trees = map.get(slice);
      if (trees === undefined) map.set(slice, [tree]);
      else trees.push(tree);
    });
    return map;
  };

  let compared = 0;
  const counterexamples: string[] = [];

  for (const sample of CORPUS_SAMPLES) {
    const before = sample.markdown;
    const beforeBlocks = blocksOf(before);
    const beforeGlobals = globals(before);

    for (const [label, apply] of edits) {
      const after = apply(before);
      if (after === before) continue;

      const afterBlocks = blocksOf(after);
      const globalsEqual = sameGlobalInputs(beforeGlobals, globals(after));

      for (const [slice, trees] of beforeBlocks) {
        const nextTrees = afterBlocks.get(slice);
        if (nextTrees === undefined) continue;
        // ⚠️ 判"这一块的树还在不在"，用的是**存在匹配**而不是按出现次序配对：
        // 同名块在编辑前后各出现几次可以不同（前面少一个同名标题，后面的就
        // 整体前移），按次序配对会把两个**错位**的块对得严丝合缝 ——
        // 那是 M11 逃逸的第二个原因，别改回去。
        for (const tree of trees) {
          compared += 1;
          if (globalsEqual && !nextTrees.includes(tree)) {
            counterexamples.push(`${sample.label} / ${label} / ${JSON.stringify(slice.slice(0, 40))}`);
          }
        }
      }
    }
  }

  assert.deepEqual(counterexamples, [], '指纹相同却树不同 ⇒ 指纹漏了一样东西');
  assert.equal(compared, 2943, '比对次数本身也是一条判据：它变了说明编辑集或语料变了');
});
