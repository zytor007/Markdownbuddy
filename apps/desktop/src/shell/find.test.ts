/**
 * 文档内查找的用例。
 *
 * ## 每一条守的都是"不报错、只是找不到 / 找错地方"
 *
 * | 口径 | 破了之后长什么样 |
 * |---|---|
 * | 字面子串 | 查 `图` 跳出 `图书馆` —— 用户以为查找坏了 |
 * | 大小写不敏感 | 查 `readme` 找不到 `README` |
 * | **不做**归一化 | 查 `e` 命中 `é` —— 反过来也是一句谎话，所以正反都要钉 |
 * | 按码点算下标 | 正文里有一个 emoji 之后，后面**所有**命中位都偏一格 |
 * | 非重叠 | 在 `aaaa` 里查 `aa` 得到 3 处，"下一处"按三下才走过一个词 |
 * | 文档顺序 | 上一处 / 下一处在文中乱跳 |
 * | `truncated` 只在**真还有**时置位 | 恰好 200 处时界面写"还有更多"，撒一句谎 |
 * | 摘录的下标是**相对截断后那段**的 | 结果列表里的高亮整段错位 |
 * | 空格是**合法查询**（`findQuery` 不 trim） | 打了一个空格，计数那一格空着 —— 看起来像查找没在工作 |
 *
 * ## 与 `fuzzy.test.ts` 的分工
 *
 * 那个文件管"命令面板的模糊匹配"（子序列、打分、同分取跨度）；这里管
 * "字面查找"。两边的**码点口径**是同一份（`text.ts`），所以码点那一格只在
 * 那边钉一次口径、在这里钉一次"它真的被用上了"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FIND_LIMIT,
  findCountLabel,
  findInBlocks,
  rangePositions,
  SNIPPET_PADDING,
  snippetAround,
  type FindResults,
} from './find.ts';
import { highlightSegments } from './fuzzy.ts';
import { codePoints } from './text.ts';

// ---------------------------------------------------------------------------
// 匹配口径
// ---------------------------------------------------------------------------

test('空查询交回**空结果** —— 与命令面板的"匹配一切"正好相反', () => {
  // 面板第一帧的语义是"给我看全部命令"，所以那边空查询匹配一切。
  // 文档内查找的空查询没有"全部"这个语义（它等于"每一个字符位置"），
  // 所以这里必须是零处 —— 界面据此显示"输入以查找"。
  assert.deepEqual(findInBlocks('', ['abc', 'def']), { hits: [], truncated: false });
});

test('字面子串：顺序必须一致，`辑编` 找不到 `切换到编辑态`', () => {
  // 模糊匹配能命中的那一格（`fuzzy.test.ts` 里有正例）。这里必须**找不到** ——
  // 这就是"文档内查找不用打分器"这条口径的机器判据。
  assert.deepEqual(findInBlocks('辑编', ['切换到编辑态']).hits, []);
  // 反向：顺序对得上时必须找得到（「切换到编辑态」的第 3、4 个字）。
  assert.deepEqual(findInBlocks('编辑', ['切换到编辑态']).hits, [
    { block: 0, start: 3, end: 5 },
  ]);
});

test('大小写不敏感', () => {
  assert.deepEqual(findInBlocks('readme', ['见 README.md 一节']).hits, [
    { block: 0, start: 2, end: 8 },
  ]);
  // 反向：不敏感是**两边**都往下折，大写查询打小写正文同样要命中。
  assert.deepEqual(findInBlocks('README', ['见 readme.md 一节']).hits, [
    { block: 0, start: 2, end: 8 },
  ]);
});

test('⚠️ **不做** Unicode 归一化：`e` 不命中 `é`，`i` 不命中 `İ`', () => {
  // 正反并排：少了反面，"实现里偷偷做了一次归一化"这条也验不出来。
  assert.deepEqual(findInBlocks('e', ['café']).hits, []);
  assert.deepEqual(findInBlocks('é', ['café']).hits, [{ block: 0, start: 3, end: 4 }]);

  // `'İ'.toLowerCase()` 是**两个**码点（`i` + 组合用上加点）—— 这正是
  // `text.ts` 那条"逐码点小写化"存在的理由。命中的话说明有人把整串转小写了。
  assert.deepEqual(findInBlocks('i', ['İ']).hits, []);
  // 反向：它自己找自己必须命中（`a === b` 那条短路）。
  assert.deepEqual(findInBlocks('İ', ['İ']).hits, [{ block: 0, start: 0, end: 1 }]);
});

test('⚠️ 下标按**码点**算：emoji 在前时命中位不是 UTF-16 下标', () => {
  // `'🐛前'` 里 `'前'` 的码点下标是 **1**，而 UTF-16 下标是 **2**
  //（`'🐛'` 是一个代理对）。用 `indexOf` / `slice` 写的话这里会得到 2，
  // 于是正文里出现一个 emoji 之后，它**后面所有**的命中都偏一格。
  const text = '🐛前';
  assert.equal(text.indexOf('前'), 2, '前置自检：这一格必须真的能区分两种下标');
  assert.deepEqual(findInBlocks('前', [text]).hits, [{ block: 0, start: 1, end: 2 }]);
});

test('emoji 整体命中：代理对不会被劈成两半', () => {
  // 按码元切的话，`'🐛'` 会被当成两个字符，于是查询 `'🐛'` 根本对不上。
  assert.deepEqual(findInBlocks('🐛', ['a🐛b']).hits, [{ block: 0, start: 1, end: 2 }]);
});

test('⚠️ 非重叠：`aa` 在 `aaaa` 里是 **2** 处，不是 3 处', () => {
  // 重叠计数的症状是"下一处"每次只挪一个字 —— 用户按三下才走过一个词。
  assert.deepEqual(findInBlocks('aa', ['aaaa']).hits, [
    { block: 0, start: 0, end: 2 },
    { block: 0, start: 2, end: 4 },
  ]);
});

test('命中长度 = 查询的**码点**数（不是码元数）', () => {
  const hit = findInBlocks('🐛前', ['x🐛前y']).hits[0];
  assert.ok(hit !== undefined, '前置自检：该命中一处');
  assert.equal(hit.end - hit.start, codePoints('🐛前').length);
  assert.equal(hit.end - hit.start, 2, '两个码点、四个码元 —— 写 4 就说明按码元算了');
});

// ---------------------------------------------------------------------------
// 块与顺序
// ---------------------------------------------------------------------------

test('跨块：块号与块内偏移都对，且按**文档顺序**排', () => {
  const blocks = ['甲。甲。', '乙。甲。'];
  assert.deepEqual(findInBlocks('甲', blocks).hits, [
    { block: 0, start: 0, end: 1 },
    { block: 0, start: 2, end: 3 },
    { block: 1, start: 2, end: 3 },
  ]);
});

test('一块都没有、或块是空串时交回空结果（不抛）', () => {
  assert.deepEqual(findInBlocks('a', []), { hits: [], truncated: false });
  assert.deepEqual(findInBlocks('a', ['', '']), { hits: [], truncated: false });
});

test('查询比块还长时交回空结果（块内那个 while 的上界）', () => {
  assert.deepEqual(findInBlocks('abcd', ['abc']).hits, []);
  // 反面：等长时要命中 —— 上界写成 `<` 而不是 `<=` 的话这一条会红。
  assert.deepEqual(findInBlocks('abc', ['abc']).hits, [{ block: 0, start: 0, end: 3 }]);
});

test('查询命中整块、命中在块首、命中在块尾这三种边界都对', () => {
  assert.deepEqual(findInBlocks('abc', ['abc']).hits, [{ block: 0, start: 0, end: 3 }]);
  assert.deepEqual(findInBlocks('ab', ['abc']).hits, [{ block: 0, start: 0, end: 2 }]);
  assert.deepEqual(findInBlocks('bc', ['abc']).hits, [{ block: 0, start: 1, end: 3 }]);
});

// ---------------------------------------------------------------------------
// 上限与 truncated
// ---------------------------------------------------------------------------

test('⚠️ 上限到了就停扫，且交回的是**文档顺序里最前面的**那几处', () => {
  // 上限存在的理由是结果列表要一次画出来（1MB 文档里查高频字能有几万处）。
  const blocks = ['a a a', 'a'];
  assert.deepEqual(findInBlocks('a', blocks, 2), {
    hits: [
      { block: 0, start: 0, end: 1 },
      { block: 0, start: 2, end: 3 },
    ],
    truncated: true,
  });
});

test('⚠️ `truncated` 只在**真的还有下一处**时置位 —— 恰好等于上限时不许置位', () => {
  // 这一条是那个"扫到第 limit + 1 处才置位"的实现的载荷：写成"扫满 limit 就置位"
  // 的话，下面第一格会红 —— 而它在界面上是"共 2 处"变成了"还有更多"。
  assert.deepEqual(findInBlocks('a', ['a a'], 2), {
    hits: [
      { block: 0, start: 0, end: 1 },
      { block: 0, start: 2, end: 3 },
    ],
    truncated: false,
  });

  // 反面：多出哪怕一处也要置位（同一格上加一处而已，差一个字符）。
  assert.equal(findInBlocks('a', ['a a a'], 2).truncated, true);

  // 再反面：一处都没有时也不许置位。
  assert.deepEqual(findInBlocks('zz', ['a a'], 1), { hits: [], truncated: false });
});

test('上限是**总数**，跨块一起算', () => {
  const blocks = ['a', 'a', 'a'];
  assert.deepEqual(findInBlocks('a', blocks, 1), {
    hits: [{ block: 0, start: 0, end: 1 }],
    truncated: true,
  });
  assert.deepEqual(findInBlocks('a', blocks, 3), {
    hits: [
      { block: 0, start: 0, end: 1 },
      { block: 1, start: 0, end: 1 },
      { block: 2, start: 0, end: 1 },
    ],
    truncated: false,
  });
});

test('默认上限就是 `FIND_LIMIT`（少一处不置位、多一处才置位）', () => {
  // 拿一个刚好能撑满的语料来问"默认值是不是 200"，而不是去断言那个常数本身
  //（断言常数等于把自己的实现抄一遍）。一段 200 个 `a`、段间用空格隔开。
  const exact = Array.from({ length: FIND_LIMIT }, () => 'a').join(' ');
  assert.equal(findInBlocks('a', [exact]).hits.length, FIND_LIMIT);
  assert.equal(findInBlocks('a', [exact]).truncated, false);

  const oneMore = `${exact} a`;
  assert.equal(findInBlocks('a', [oneMore]).hits.length, FIND_LIMIT);
  assert.equal(findInBlocks('a', [oneMore]).truncated, true);
});

// ---------------------------------------------------------------------------
// 摘录
// ---------------------------------------------------------------------------

test('摘录：命中在中间时两头都裁，且下标是**相对截断后那段**的', () => {
  const text = '前面很长的一段文字命中了后面很长的一段文字';
  const start = text.indexOf('命中');
  assert.equal(start, 9, '前置自检：命中在原文里的位置（写死才能验下面那个减法）');
  const snippet = snippetAround(text, start, start + 2, 3);

  assert.equal(snippet.text, '段文字命中了后面', '前后各留 3 个字');
  assert.equal(snippet.clippedStart, true);
  assert.equal(snippet.clippedEnd, true);
  // ⚠️ 这是本组的载荷：忘了减 `from` 的话这里是 9（原文下标），
  // 而拿它去 `highlightSegments` 高亮的是另一段字 —— 不报错、只是错位。
  assert.equal(snippet.start, 3);
  assert.equal(snippet.end, 5);
});

test('摘录：文本比 `padding` 还短时两头都不裁（省略号不该出现）', () => {
  const snippet = snippetAround('短命中短', 1, 3, SNIPPET_PADDING);
  assert.equal(snippet.text, '短命中短');
  assert.deepEqual(
    { start: snippet.start, end: snippet.end, a: snippet.clippedStart, b: snippet.clippedEnd },
    { start: 1, end: 3, a: false, b: false },
  );
});

test('摘录：命中在串首 / 串尾时只裁另一头', () => {
  const head = snippetAround('命中后面还有很长一段文字', 0, 2, 4);
  assert.deepEqual(
    { text: head.text, a: head.clippedStart, b: head.clippedEnd },
    { text: '命中后面还有', a: false, b: true },
  );

  const tail = snippetAround('前面还有很长一段文字命中', 10, 12, 4);
  assert.deepEqual(
    { text: tail.text, a: tail.clippedStart, b: tail.clippedEnd, start: tail.start, end: tail.end },
    { text: '一段文字命中', a: true, b: false, start: 4, end: 6 },
  );
});

// ---------------------------------------------------------------------------
// 计数那一行
// ---------------------------------------------------------------------------

test('计数：还没输入时是空串（旁边就是空输入框，再写一句是噪音）', () => {
  assert.equal(findCountLabel('', 0, { hits: [], truncated: false }), '');
  // 反面：输入了但没找到，就不能再是空串 —— 那是两件不同的事。
  assert.equal(findCountLabel('zz', 0, { hits: [], truncated: false }), '没有找到');
});

test('⚠️ 空格是**合法查询** —— 不许把它当成"还没输入"', () => {
  // `store.findQuery` 的注里写着"**原样存、不 `trim`**"：空格是正文里真实存在的
  // 东西（缩进、代码里的对齐）。顺手 `trim()` 一下的症状是：用户打了一个空格，
  // 计数那一格**空着** —— 看起来像查找没在工作，而它其实在正常工作（零处）。
  //
  // 这一条是**突变验证跑出来的**：把 `query.length` 改成 `query.trim().length`，
  // 当时全套用例一条都不红（探针语料里也没有空格查询）。
  assert.equal(
    findCountLabel(' ', 0, { hits: [], truncated: false }),
    '没有找到',
    '空格查询没找到 → 该写"没有找到"，不是空串',
  );
  // 反面：真的是空串时才写空串 —— 上面那一格与它只差一个空格。
  assert.equal(findCountLabel('', 0, { hits: [], truncated: false }), '');

  // 正向：空格真的能找到东西（它是字面子串，不是"忽略空白"）。
  assert.deepEqual(findInBlocks(' ', ['a b']).hits, [{ block: 0, start: 1, end: 2 }]);
  // 反面：它找不到的地方就找不到 —— 否则上面那格可能来自"空查询匹配一切"。
  assert.deepEqual(findInBlocks(' ', ['ab']).hits, []);
});

test('计数：找到了写 `第 N / 共 M 处`，且 N 是**从 1 开始**的', () => {
  const results: FindResults = {
    hits: [
      { block: 0, start: 0, end: 1 },
      { block: 0, start: 2, end: 3 },
      { block: 1, start: 0, end: 1 },
    ],
    truncated: false,
  };
  assert.equal(findCountLabel('a', 0, results), '第 1 / 共 3 处');
  assert.equal(findCountLabel('a', 2, results), '第 3 / 共 3 处');
});

test('⚠️ 被上限截断时总数带一个 `+`（写 `共 200 处` 是谎话：正文里还有）', () => {
  const truncated: FindResults = {
    hits: [
      { block: 0, start: 0, end: 1 },
      { block: 0, start: 2, end: 3 },
    ],
    truncated: true,
  };
  assert.equal(findCountLabel('a', 0, truncated), '第 1 / 共 2+ 处');

  // 反面：没截断时**不许**出现那个加号 —— 上面那格与它只差一个布尔值。
  assert.equal(findCountLabel('a', 0, { ...truncated, truncated: false }), '第 1 / 共 2 处');
});

// ---------------------------------------------------------------------------
// 与高亮切段对账（跨模块）
// ---------------------------------------------------------------------------

test('`rangePositions`：区间 → 下标列表', () => {
  assert.deepEqual(rangePositions(2, 5), [2, 3, 4]);
  assert.deepEqual(rangePositions(0, 1), [0], '单字命中交回**一个**下标');
  assert.deepEqual(rangePositions(3, 3), [], '空区间交回空数组');
});

test('⚠️ 端到端：摘录 → 下标 → 切段，高亮出来的那一段**就是查询**', () => {
  // 这一条是这一组里最值钱的：它把三个函数的**端点约定**串起来对账。
  // `highlightSegments` 对越界 / 乱序 / 重复是**当场抛**，所以端点写错会红；
  // 而"高亮的那一段文字等于查询"又顺手钉住了 `snippetAround` 的 `- from`。
  const blocks = ['正文里有一处 Needle 藏在中间，还有一段尾巴。'];
  const hit = findInBlocks('needle', blocks).hits[0];
  assert.ok(hit !== undefined, '前置自检：该命中一处');

  const snippet = snippetAround(blocks[0] ?? '', hit.start, hit.end, 4);
  const segments = highlightSegments(snippet.text, rangePositions(snippet.start, snippet.end));

  const lit = segments
    .filter((segment) => segment.hit)
    .map((segment) => segment.text)
    .join('');
  assert.equal(lit.toLowerCase(), 'needle', `高亮出来的那一段是 ${JSON.stringify(lit)}`);
  // 反面：不许整段都算命中（`rangePositions` 交回空数组时上面那条也会绿）。
  assert.ok(segments.some((segment) => !segment.hit), '除了命中那一段，别的都该是未命中');
});
