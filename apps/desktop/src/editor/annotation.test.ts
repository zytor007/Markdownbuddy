/**
 * 行内批注的**跨包**判据 —— 只有这个文件能同时 import `md-editor` 与 `md-render`。
 *
 * ## 为什么这条判据必须放在外壳里
 *
 * `docs/05-T11` 给 T11e 定的判据是"**批注不改变渲染结果**"。这句话的左边（批注的
 * 构造与解析）住在 `md-editor`，右边（渲染）住在 `md-render`，而 `md-editor` 的
 * `package.json` **没有 `dependencies`**（分层判据守着，见 `md-editor/index.ts` 头注）。
 * 两个包各自只能验自己那一半：
 *
 * * `md-render/comment.test.ts` 用**手打的**参照验"渲染侧剥得对"；
 * * `md-editor/annotate.test.ts` 验"构造与解析对称"。
 *
 * 两边都绿，仍然可以整条链路是断的（比如两边的定界符常量分叉了）。所以这里做三件事：
 *
 * 1. **常量逐字比对** —— `md-editor` 拷了一份 `md-render` 的定界符，拷贝就要有判据。
 * 2. **两套独立扫描器对账** —— `parseAnnotations`（词法）与 `commentSpans`（渲染侧）
 *    在同一份语料上必须给出同一批区间。
 * 3. **端到端判据** —— 拿一份**普通文档**，用 `insertAnnotation` 真的插进去，
 *    再断言渲染树与原文**逐字节相同**。这条不是"比两篇不同的文章"：
 *    参照就是原文本身，带批注的那份是我们的构造器产出的。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ANNOTATION_CLOSE,
  ANNOTATION_OPEN,
  insertAnnotation,
  parseAnnotations,
  stripAnnotations,
} from '@markdownbuddy/md-editor';
import { COMMENT_CLOSE, COMMENT_OPEN, commentSpans, renderDocument } from '@markdownbuddy/md-render';

// ────────────────────────── 一、常量不许分叉 ──────────────────────────

test('⚠️ 两个包的定界符常量逐字一致 —— 拷了一份就要有判据', () => {
  // `md-editor` 不能 import `md-render`（没有运行时依赖），所以它**拷**了一份常量。
  // 拷贝一旦分叉，症状是：界面上插进去的批注，渲染侧**一条都不认**
  // —— 批注原样显示成可见文本，而两个包自己的套件全绿。
  assert.equal(ANNOTATION_OPEN, COMMENT_OPEN, '开始定界符');
  assert.equal(ANNOTATION_CLOSE, COMMENT_CLOSE, '结束定界符');
});

// ────────────────────────── 二、两套扫描器对账 ──────────────────────────

/** 一份专门喂给两套扫描器的语料（含各种畸形输入）。 */
const CORPUS: readonly string[] = [
  '',
  '没有注释的普通文档',
  '<!-- a -->',
  '正文 <!-- a --> 正文',
  '<!-- a --><!-- b -->',
  '<!-- <!-- 嵌套 --> -->',
  '<!-- 未闭合',
  '正文 <!-- 未闭合',
  '正文<!-- a -->后面 <!-- 未闭合',
  '`<!-- 行内代码 -->`',
  '```\n<!-- 围栏里 -->\n```',
  '# 标题 <!-- a -->',
  '<!-- 跨\n行 -->',
  '<!---->',
  '<!-- a --> 和 <!-- b --> 和 <!-- c -->',
  '正文 <!-- a -->\n\n<!-- b -->',
];

test('`parseAnnotations` 与 `commentSpans` 在同一份语料上给出同一批区间', () => {
  // 两套实现是**各自写的**（词法扫描 vs 渲染树工序），刻意不共用代码。
  // 它们对"哪一段是注释"必须完全一致 —— 不一致的症状是：
  // 编辑器里高亮出来的批注范围与渲染时真正被剥掉的范围**错位**，
  // 而两边各自的套件都不会红。
  for (const text of CORPUS) {
    const lexical = parseAnnotations(text).map((annotation) => ({
      start: annotation.from,
      end: annotation.to,
    }));
    assert.deepEqual(lexical, commentSpans(text), `扫描口径不一致：${JSON.stringify(text)}`);
  }
});

// ────────────────────────── 三、端到端判据 ──────────────────────────

/** `[普通文档, 要批注的那段文字, 批注内容, 说明]`。 */
const CASES: readonly (readonly [string, string, string, string])[] = [
  ['这是一段普通的正文，后面还有别的字。', '普通的正文', '这里想改一下', '句中'],
  ['这是一段普通的正文。', '这是一段普通的正文。', '整句要核', '整行（批注落在段尾）'],
  ['# 标题文字', '标题文字', '标题要改', '标题里（锚点不许被污染）'],
  ['## 二级标题', '二级标题', '这级标题有问题', '二级标题'],
  ['- 列表项文字', '列表项文字', '这条要补', '列表项里'],
  ['1. 有序项文字', '有序项文字', '顺序要调', '有序列表项里'],
  ['- [ ] 待办事项', '待办事项', '这条做完了', '任务列表里'],
  ['> 引用文字', '引用文字', '引文有疑问', '引用块里'],
  ['> [!NOTE]\n> 提示内容', '提示内容', '提示要改', '提示框里'],
  ['**加粗文字**普通字', '加粗', '前缀要改', '强调容器内部（**不紧贴**闭合定界符）'],
  ['**加粗**普通字', '**加粗**', '整块加粗', '强调容器**整体**（批注落在 `**` 之后）'],
  ['甲 乙 丙', '乙', '中间那个字', '句中单字'],
  ['| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |', '一', '这格要核', '表格单元格里'],
  ['```\ncode\n```\n\n正文', '正文', '后面的正文', '代码块**之后**的正文'],
  ['正文\n\n第二段', '第二段', '第二段要改', '第二段'],
  ['正文[^1]\n\n[^1]: 脚注内容', '脚注内容', '脚注要补', '脚注定义里（返回链接是追加的）'],
  ['第一行\n第二行', '第二行', '第二行要改', '软换行的后一行'],
];

test('端到端：插进去一条批注之后，渲染树与原文**逐字节相同**', () => {
  for (const [plain, target, comment, note] of CASES) {
    const at = plain.indexOf(target);
    assert.ok(at >= 0, `${note}：夹具里找不到「${target}」`);
    assert.equal(plain.indexOf(target, at + 1), -1, `${note}：夹具里的「${target}」不唯一`);

    const inserted = insertAnnotation(plain, { from: at, to: at + target.length }, comment);
    assert.equal(inserted.ok, true, `${note}：应当插得进去`);
    if (!inserted.ok) {
      continue;
    }

    const before = renderDocument(plain);
    const after = renderDocument(inserted.text);

    assert.deepEqual(after.nodes, before.nodes, `${note}：渲染树变了\n  ${inserted.text}`);
    // 锚点也必须一样 —— 批注曾经会污染标题 id（实测 `id="标题----批注"`），
    // 那会让大纲里的链接跳错地方，而它**不报错**。
    assert.deepEqual(after.headings, before.headings, `${note}：标题结构变了`);

    // 反向也要成立：剥掉批注必须逐字节回到原文（否则"去批注文档"这个参照不成立）。
    assert.equal(stripAnnotations(inserted.text), plain, `${note}：往返不一致`);
  }
});

test('⚠️ 判据表本身要能红 —— 把批注内容换成一个可见字符就必须不一致', () => {
  // 上面那条如果被写坏成恒真（比如误把 `before` 与 `after` 弄成同一个变量），
  // 整张表会一起变绿。这里放一条**故意不相等**的对照。
  const plain = '这是一段普通的正文。';
  const at = plain.indexOf('普通');
  const inserted = insertAnnotation(plain, { from: at, to: at + 2 }, '批注');

  assert.equal(inserted.ok, true);
  if (!inserted.ok) {
    return;
  }
  assert.notDeepEqual(
    renderDocument(inserted.text).nodes,
    renderDocument('这是一段XX的正文。').nodes,
    '判据恒真了 —— 上面那些绿不可信',
  );
});

// ────────────────────────── 四、如实记下的缺口 ──────────────────────────

test('⚠️ 已知缺口：批注落在**代码围栏里**，渲染结果会变 —— 调用方必须拦', () => {
  // `md-editor` 的 `parseAnnotations` 是**词法**扫描，它不知道哪一段是代码；
  // 而渲染侧**不**剥围栏里的注释（围栏是单个 `fence` token，里面没有文本节点
  // 让状态机启动）—— 那是**对**的，"代码是内容"这条更要紧。
  //
  // 两边都没错，但合起来意味着：**界面层必须保证批注不落在代码里**
  // （它手上有语法树 `SyntaxNode`，该在那里拦）。这条缺口写进
  // `docs/04` §3 T11e 的"仍欠"，并用这条用例钉住**它确实会变**。
  const plain = '```\ncode\n```';
  const at = plain.indexOf('code');
  const inserted = insertAnnotation(plain, { from: at, to: at + 4 }, '注');

  assert.equal(inserted.ok, true, '构造侧拦不住这个 —— 它没有语法树');
  if (!inserted.ok) {
    return;
  }

  const before = renderDocument(plain);
  const after = renderDocument(inserted.text);
  assert.notDeepEqual(after.nodes, before.nodes, '围栏里的注释被剥掉了？那说明渲染侧越权了');
  // 批注文本原样出现在代码块里 —— 这正是"调用方必须拦"的理由。
  assert.equal(after.nodes[0]?.kind === 'element' && after.nodes[0].tag, 'pre');
});

test('⚠️ 已知缺口：选区右端**紧贴强调的闭合定界符**时，强调会掉', () => {
  // 这条是本批**实测发现的真破口**，而且不是实现的缺口 —— 是"往源码里插字符
  // 会改变 markdown 的解析"这件事本身：
  //
  // ```
  // **加粗<!-- 批注 -->**
  //          └─ 闭合的 `**` 现在前面是 `>`（标点）、后面是 `普`（字母）
  //             ⇒ 按 CommonMark 的 flanking 规则**不再是右翼** ⇒ 不构成强调
  // ```
  //
  // 于是用户加粗的那两个字**当场掉粗**。对比上表里"前缀要改"那条：
  // `'**加粗<!-- x -->文字**'` 里闭合的 `**` 前面是 `字`，照样成立 ——
  // 所以破口只在**选区右端紧贴闭合定界符**时出现。
  //
  // 修法在界面层（它手上有语法树）：发现插入点右边紧跟一个闭合定界符，
  // 就把批注挪到那个定界符**之后**（`'**加粗**<!-- 批注 -->'` 是好的）。
  // 写进 `docs/04` §3 T11e 的"仍欠"。
  const plain = '**加粗**普通字';
  const at = plain.indexOf('加粗');
  const inserted = insertAnnotation(plain, { from: at, to: at + 2 }, '注');

  assert.equal(inserted.ok, true);
  if (!inserted.ok) {
    return;
  }
  assert.equal(inserted.text, '**加粗<!-- 注 -->**普通字');

  // 钉住**实际**行为：强调掉了，整行退化成可见文本。
  const after = renderDocument(inserted.text);
  const text = JSON.stringify(after.nodes);
  assert.ok(!text.includes('"strong"'), '强调居然还在？那这条缺口已经不存在了，请改文档');

  // 而**往返仍然是对的** —— 剥掉批注逐字节回到原文。
  // 这正说明破口在"渲染"而不在"持久化"。
  assert.equal(stripAnnotations(inserted.text), plain);
});
