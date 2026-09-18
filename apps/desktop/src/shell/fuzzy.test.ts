/**
 * 模糊匹配的用例。
 *
 * ## 这里为什么把**分数**写成字面量
 *
 * 权重是私有的（`HIT` / `CONSECUTIVE` / `BOUNDARY` / `PREFIX` 都没导出），
 * 所以下面的期望值是**手算出来再写死**的整数 —— 与 `styles/app.test.ts` 里
 * "阈值是 30 就写 30" 同一个立场（工作约定 18）：断言跟着常量一起动的话，
 * 怎么改都是绿的。
 *
 * 写死分数还有一个副作用，而它是**有意**的：权重的相对大小因此变成契约。
 * 想让"连续命中比词首命中更值钱"（今天 `4 > 2`）就得先改这里 —— 那正是
 * 该停下来想一秒的地方。
 *
 * ## 本文件里最值钱的一条是**代理对**
 *
 * `'🐛 修复 bug'` 里 emoji 占两个 UTF-16 码元。按码元切下标的话，命中位会
 * 落在半个字符上 —— 而那**不报错**，只是高亮歪一格、切出来是乱码。
 * 用例把"段拼回去逐字节等于原串"与"命中段正好是那几个字"两件事一起钉住。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fuzzyMatch, highlightSegments } from './fuzzy.ts';

// ---------------------------------------------------------------------------
// 匹配 / 不匹配
// ---------------------------------------------------------------------------

test('子序列：顺序对就命中，跳字符不影响', () => {
  const title = '切到下一档（阅读 → 编辑 → 源码）';
  assert.notEqual(fuzzyMatch('编源', title), null, '跳着打也要能命中');
  assert.equal(fuzzyMatch('源编', title), null, '顺序是硬要求 —— 反了就是没匹配');
  assert.equal(fuzzyMatch('源档', title), null, '隔着再远也要按顺序来');
  // ⚠️ 反面里挑的是**真的反了**的：`'档源'` 看着像倒序，其实档(4) 在 源(16) 之前，
  // 它**是**一个合法子序列 —— 拿它当"反例"会得到一条假绿（这条是修过的）。
  assert.notEqual(fuzzyMatch('档源', title), null, '档在源之前，所以这是正序');
});

test('空查询匹配一切（含空候选）—— 不是"没有匹配"', () => {
  // 面板打开的第一帧查询就是空的。交回 `null` 会让清单空着，而用户什么都没输入。
  assert.deepEqual(fuzzyMatch('', '任意标题'), { score: 0, positions: [] });
  assert.deepEqual(fuzzyMatch('', ''), { score: 0, positions: [] });
});

test('查询比候选长时交回 null（早退，不靠循环兜）', () => {
  assert.equal(fuzzyMatch('abcdef', 'abc'), null);
  assert.equal(fuzzyMatch('ab', 'a'), null);
});

test('大小写不敏感，且**大小写不同的写法同分同位**', () => {
  const lower = fuzzyMatch('open', 'openDocument');
  const upper = fuzzyMatch('OPEN', 'openDocument');
  const mixed = fuzzyMatch('OpEn', 'openDocument');
  assert.notEqual(lower, null);
  assert.deepEqual(upper, lower);
  assert.deepEqual(mixed, lower);
  // 分数也写死一次（见头注）：`open` 四个字全连续、首字在串首、无前缀代价。
  assert.deepEqual(lower, { score: 18, positions: [0, 1, 2, 3] });
});

test('⚠️ 刻意**不**做 Unicode 归一化 —— 跳过的是归一化，不是大小写折叠', () => {
  // 这一对断言要一起看：
  // ① `'e'` 不命中 `'É'` ⇒ 没有把 É 归一化成 E；
  // ② `'é'` 命中 `'É'` ⇒ 大小写折叠照旧生效。
  // 只写 ① 的话，"整个匹配器不认非 ASCII" 也能全绿 —— 那是另一回事。
  assert.equal(fuzzyMatch('e', 'É'), null, '归一化是一个产品决定，不该藏在这里');
  assert.notEqual(fuzzyMatch('é', 'É'), null, '大小写折叠仍然要生效');
});

// ---------------------------------------------------------------------------
// 打分
// ---------------------------------------------------------------------------

test('中文按字命中；词首加分只给串首那一个（每个汉字都不算词首）', () => {
  // 期望值手算：切(0) 换(1) 到(2)
  //   +1 +2(串首) = 3；+1 +4(连续) = 5；+1 +4(连续) = 5；前缀代价 0 ⇒ 13
  assert.deepEqual(fuzzyMatch('切换到', '切换到编辑态'), { score: 13, positions: [0, 1, 2] });

  // ⚠️ 反面：若 `isBoundary` 少了 `current !== lower` 那半句，中文会被判成
  // "小驼峰的大写字母"，于是每个字都拿 +2 —— 这条会红。
  assert.deepEqual(fuzzyMatch('切换', '切换到编辑态'), { score: 8, positions: [0, 1] });
});

test('小驼峰的大写字母算词首（`Document` 命中 `openDocument`）', () => {
  // 手算：D(4) +1 +2(词首) = 3；随后 7 个字各 +1 +4 = 35；前缀代价 4 ⇒ 34
  assert.deepEqual(fuzzyMatch('Document', 'openDocument'), {
    score: 34,
    positions: [4, 5, 6, 7, 8, 9, 10, 11],
  });
});

test('⚠️ 枚举起点取最优对齐 —— 贪心取最左会把 `store` 高亮成两截', () => {
  // 候选：s0 r1 c2 /3 a4 p5 p6 /7 s8 t9 o10 r11 e12 .13 t14 s15
  //
  // 贪心取最左（只从串首往后取每个字符的第一个）给的是 [0,9,10,11,12]：
  // 第一个 `s` 落在 `'src'` 里，白拿"串首算词首"那 2 分，却要为中间跳过的
  // 8 个码点付 8 分 ⇒ 命中 5 + 连续 16 + 词首 2 − 前缀 0 − 中间 8 = **11 分**。
  //
  // 手算（`[8..12]`）：5 个命中 = 5；4 次连续 = 16；词首（前面是 `/`）= 2；
  // 前缀代价 8；中间没跳 ⇒ 23 − 8 = 15。
  //
  // ⇒ 15 > 11，**分数自己**就把紧凑那个挑出来了 —— 跨度判据在这一格上**没有参与**。
  // 跨度的载荷在下面"同分取跨度更小"那条里。两件事别混进同一格：混了就是假绿。
  assert.deepEqual(fuzzyMatch('store', 'src/app/store.ts'), {
    score: 15,
    positions: [8, 9, 10, 11, 12],
  });
});

test('⚠️ 同分取跨度更小的那个 —— 这才是跨度判据的载荷', () => {
  // 查询 `' a'`（空格 + a）打 `'  ba'`（两个空格 + b + a）：
  // 候选是 c0=' ' c1=' ' c2='b' c3='a'。
  //   · 起点 0 ⇒ 命中 [0, 3]，跨度 3。第一个空格是**串首** ⇒ 词首 +2；
  //     中间跳过 c1、c2 两格 ⇒ 扣 2。命中 2 + 词首 2 − 前缀 0 − 中间 2 = **2 分**。
  //   · 起点 1 ⇒ 命中 [1, 3]，跨度 2。第二个空格**前面还是空格** ⇒ 也是词首 +2；
  //     前缀扣 1、中间没跳 ⇒ 命中 2 + 词首 2 − 前缀 1 = **2 分**。
  // 两处**分数相等**（一个多付一格前缀、少跳一格，正好抵消），
  // 只有跨度能分出高下 ⇒ 取 [1, 3]，也就是紧挨着 `a` 的那个空格。
  assert.deepEqual(fuzzyMatch(' a', '  ba'), { score: 2, positions: [1, 3] });
  // ⚠️ 这一格**必须**带位置断言：两处分数相等，所以"只断言分数"的写法
  // 在把跨度判据整个删掉之后**照样绿** —— 那正是本批突变验证第一次跑出来的假绿。
});

test('串首算词首 —— 以该字开头的候选压过"隔一格才出现"的候选', () => {
  // 真身的命令标题里没有"分隔符之后才是 `字`"这种候选，所以这条**只能**在单元层钉。
  // `'字某某某某'`：命中在下标 0 ⇒ 1 + 2（串首词首）− 前缀 0 = 3。
  assert.equal(fuzzyMatch('字', '字某某某某')?.score, 3);
  // `' 字'`：命中在下标 1，词首来自它前面那个空格 ⇒ 1 + 2 − 前缀 1 = 2。
  assert.equal(fuzzyMatch('字', ' 字')?.score, 2);
  assert.ok(
    (fuzzyMatch('字', '字某某某某')?.score ?? 0) > (fuzzyMatch('字', ' 字')?.score ?? 0),
    '串首那 2 分要是没了这两条就同分，排序会退回按长度 —— 短的那条跑到前面',
  );
});

test('⚠️ 连续命中比分散命中值钱（`4 > 2` 是契约，不是巧合）', () => {
  // `'ab'`：两个命中 + 一次连续 + 串首词首 ⇒ 1 + 1 + 4 + 2 = 8，无代价。
  assert.equal(fuzzyMatch('ab', 'ab')?.score, 8);
  // `'a-b'`：`a` 与 `b` 都算词首（串首 / 连字符后）⇒ 1 + 1 + 2 + 2 = 6，
  // 中间跳过一个码点 ⇒ 5。**低于**上面那个 —— 紧凑的更相关。
  assert.equal(fuzzyMatch('ab', 'a-b')?.score, 5);
  assert.ok(
    (fuzzyMatch('ab', 'ab')?.score ?? 0) > (fuzzyMatch('ab', 'a-b')?.score ?? 0),
    '连续那两个字该排更前',
  );
});

test('两处跳跃代价各扣 1：命中之前跳的、以及两次命中之间跳的', () => {
  // 前缀：命中在第 5 位 ⇒ 1 − 5
  assert.equal(fuzzyMatch('态', '切换到编辑态')?.score, -4, '命中在第 5 位：1 − 5');
  assert.equal(fuzzyMatch('切', '切换到编辑态')?.score, 3, '命中在第 0 位：1 + 2 − 0');

  // 中间：`'ac'` 在 `'ac'` 上是 1+1+4+2 = 8；在 `'aXc'` 上是 1+2 与 1 两截、
  // 中间跳了一个 ⇒ 4 − 1 = 3。前缀代价两边都是 0，所以差的只能是**中间那一项**。
  assert.equal(fuzzyMatch('ac', 'ac')?.score, 8);
  assert.equal(fuzzyMatch('ac', 'aXc')?.score, 3, '中间跳一个码点也要扣 —— 别顺手把这一项化简掉');
});

test('分数一定是整数 —— 排序要可复现，浮点权重会让先后抖动', () => {
  const pairs: readonly (readonly [string, string])[] = [
    ['切', '切换到编辑态'],
    ['编辑', '切到下一档（阅读 → 编辑 → 源码）'],
    ['open', 'openDocument'],
    ['oD', 'openDocument'],
    ['a', 'aaaaaaaa'],
  ];
  for (const [query, candidate] of pairs) {
    const match = fuzzyMatch(query, candidate);
    assert.notEqual(match, null, `前置：${query} 应当命中 ${candidate}`);
    assert.ok(
      Number.isInteger(match?.score),
      `${query} / ${candidate} 的分数不是整数：${String(match?.score)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 命中位的形状（扫一批语料）
// ---------------------------------------------------------------------------

/** 语料：真实文案 + 真实路径形状。 */
const CORPUS: readonly string[] = [
  '打开文件…',
  '保存到磁盘',
  '切换大纲侧栏',
  '增大正文字号',
  '字号复位为 100%',
  '切到下一档（阅读 → 编辑 → 源码）',
  'openDocument',
  'src/app/store.ts',
  'crates/md-fs/tests/roundtrip.rs',
  '🐛 修复 bug',
  '  ',
  '',
];

test('⚠️ 重复字符的查询：同一个位置不许被命中两次（命中位必须严格递增）', () => {
  // 这一条钉的是"下一个查询字符从哪里接着找"。写成从**上一次命中的位置**接着找
  // （而不是它后面一个），`'oo'` 就会在同一个 `o` 上命中两次 —— 命中位退化成
  // `[0, 0]`，而高亮段数、排序、`highlightSegments` 的守卫全都跟着错。
  // ⚠️ 语料扫描那条**盖不到**这个：那批查询里一个重复字符都没有。
  assert.deepEqual(fuzzyMatch('oo', 'oXo')?.positions, [0, 2]);
  assert.deepEqual(fuzzyMatch('aa', 'aa')?.positions, [0, 1]);
  assert.deepEqual(fuzzyMatch('ll', 'hello')?.positions, [2, 3], '连着的两个 l');
  assert.equal(fuzzyMatch('oo', 'oX'), null, '只有一个 o 时不该硬凑');
});

test('⚠️ 命中位永远是"严格递增的整数且在范围内"（扫语料，带哨兵）', () => {
  const queries = ['', '切', '档', 'e', 'o', 'oo', 'src', '🐛', '修复', 'zzz', '100'];
  let matched = 0;
  let positions = 0;

  for (const candidate of CORPUS) {
    const length = Array.from(candidate).length;
    for (const query of queries) {
      const match = fuzzyMatch(query, candidate);
      if (match === null) {
        continue;
      }
      matched += 1;
      positions += match.positions.length;

      let previous = -1;
      for (const position of match.positions) {
        assert.ok(Number.isInteger(position), `${query} / ${candidate}：命中位不是整数`);
        assert.ok(position > previous, `${query} / ${candidate}：命中位不是严格递增的`);
        assert.ok(position >= 0 && position < length, `${query} / ${candidate}：命中位越界`);
        previous = position;
      }
    }
  }

  // ⚠️ 哨兵：没有它，"全交回 null" 也能让上面整段扫描"全绿"（一条断言都没执行）。
  // 数字由脚本复算过（工作约定 19），不是手数的：空查询 12 组（命中位 0），
  // 其余十个查询 14 组（命中位 20）。
  assert.equal(matched, 26, `命中的组合数不对（实得 ${String(matched)}）—— 语料或查询变了就重新数`);
  assert.equal(positions, 20, `命中位总数不对（实得 ${String(positions)}）`);
});

// ---------------------------------------------------------------------------
// highlightSegments
// ---------------------------------------------------------------------------

test('⚠️ 代理对不许被劈开：命中位是**码点**下标', () => {
  const candidate = '🐛 修复 bug';
  const match = fuzzyMatch('修复', candidate);
  assert.notEqual(match, null);

  // 码点视角：🐛(0) ␠(1) 修(2) 复(3) ␠(4) b(5) u(6) g(7)
  assert.deepEqual(match?.positions, [2, 3]);

  const segments = highlightSegments(candidate, match?.positions ?? []);
  assert.deepEqual(segments, [
    { text: '🐛 ', hit: false },
    { text: '修复', hit: true },
    { text: ' bug', hit: false },
  ]);

  // 两条**后果**判据，比"位置对不对"更难糊弄过去：
  // ① 段拼回去必须逐字节等于原串（按码元切下标的话这里会拼出乱码）；
  // ② 命中段必须正好是那几个字（按码元切的话会变成 `'复 '`）。
  assert.equal(segments.map((segment) => segment.text).join(''), candidate);
  assert.equal(
    segments.filter((segment) => segment.hit).map((segment) => segment.text).join(''),
    '修复',
  );
});

test('相邻命中合并成一段（不逐字成段）', () => {
  const segments = highlightSegments('abcde', [1, 2, 3]);
  assert.deepEqual(segments, [
    { text: 'a', hit: false },
    { text: 'bcd', hit: true },
    { text: 'e', hit: false },
  ]);
  assert.equal(segments.length, 3, '合并之后只该有三段');
});

test('空命中位 ⇒ 一整段未命中；空候选 ⇒ 没有段', () => {
  assert.deepEqual(highlightSegments('abc', []), [{ text: 'abc', hit: false }]);
  assert.deepEqual(highlightSegments('', []), []);
});

test('⚠️ 非法命中位当场抛（越界 / 乱序 / 重复 / 非整数）', () => {
  // 这些是**编程错误**，不是用户输入。悄悄跳过会让高亮少一段而没有任何症状。
  assert.throws(() => highlightSegments('abc', [3]), /严格递增/);
  assert.throws(() => highlightSegments('abc', [2, 1]), /严格递增/);
  assert.throws(() => highlightSegments('abc', [1, 1]), /严格递增/);
  assert.throws(() => highlightSegments('abc', [0.5]), /严格递增/);
  assert.throws(() => highlightSegments('abc', [Number.NaN]), /严格递增/);
  assert.throws(() => highlightSegments('', [0]), /严格递增/);

  // ⚠️ 反向：合法输入**不许**抛 —— 否则上面那一片"都抛"也能全绿（夹具自检，
  // 工作约定 4）。这一条同时说明抛的不是"positions 非空"。
  assert.doesNotThrow(() => highlightSegments('abc', [0, 2]));
});
