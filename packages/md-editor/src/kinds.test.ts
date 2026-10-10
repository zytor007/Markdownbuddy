import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DECORATION_KINDS,
  DECORATION_SCOPES,
  decorationKindFor,
  decorationScopeOf,
  fenceInfoOf,
  isBlockScope,
  isVisible,
} from './kinds.ts';
import { collectNodeNames, findNode, parseFixture, parseMarkdown } from './test-syntax.ts';

describe('节点名表：拿真语法树校验（工作约定 14）', () => {
  it('表里的**每一个键**都在真解析结果里出现过 —— 这是"名字没写错"的唯一证据', () => {
    const { root } = parseFixture();
    const seen = collectNodeNames(root);

    const missing = Object.keys(DECORATION_KINDS).filter((name) => !seen.has(name));
    assert.deepEqual(
      missing,
      [],
      `这些节点名在 @lezer/markdown 的真解析结果里一次都没出现：${missing.join(', ')}。\n` +
        '要么上游改名了（那这一种构造就静默不装饰），要么夹具没覆盖那个构造。\n' +
        `实际出现过的节点名：${[...seen.keys()].sort().join(', ')}`,
    );
  });

  it('夹具确实覆盖了六档 ATX 标题与两档 setext 标题（否则上面那条会因为"没测到"而假绿）', () => {
    const { root } = parseFixture();
    const seen = collectNodeNames(root);
    for (const name of [
      'ATXHeading1',
      'ATXHeading2',
      'ATXHeading3',
      'ATXHeading4',
      'ATXHeading5',
      'ATXHeading6',
      'SetextHeading1',
      'SetextHeading2',
    ]) {
      assert.ok(seen.has(name), `夹具里没有 ${name} —— 表里那一行就没有被校验到`);
    }
  });

  it('夹具覆盖了两种代码块（围栏 + 缩进）与两种表格分隔符（行内 | 与整条分隔行）', () => {
    const { root } = parseFixture();
    const seen = collectNodeNames(root);
    assert.ok(seen.has('FencedCode'), '夹具缺围栏代码块');
    assert.ok(seen.has('CodeBlock'), '夹具缺缩进代码块 —— 那是"块级区间需要归一化"的唯一来源');
    assert.ok(
      (seen.get('TableDelimiter') ?? 0) >= 5,
      'TableDelimiter 至少要有"表头里的两个 + 数据行里的两个 + 整条分隔行"这几种',
    );
    assert.ok((seen.get('TaskMarker') ?? 0) >= 2, '夹具缺任务标记（[ ] 与 [x]）');
  });

  it('刻意**不在**表里的节点：查表返回 null（不是兜底成某个种类）', () => {
    const { root } = parseFixture();
    const seen = collectNodeNames(root);
    for (const name of [
      'Document',
      'Paragraph',
      'CodeInfo',
      'CodeText',
      'URL',
      'LinkTitle',
      'TableHeader',
      'TableRow',
      'TableCell',
      'Escape',
      'Entity',
      'Task',
      // ⚠️ `ListMark` 与 `TableDelimiter` 是**仅有的两个"刻意不藏"的语法标记**。
      // 藏掉之后没有东西接替它们：列表的圆点消失、编号（那是**内容**）丢失；
      // 表格的 `|` 消失、整条分隔行变空。接替它们需要 widget，那是 T9b/T9c 的活。
      // 见 `kinds.ts` 的"刻意不藏"那一节。
      // 放在这条用例里而不是"漏掉"，是为了让"不藏"是一个**有据可查的决定** ——
      // 否则下一个人看到标记露着，分不清是漏了还是故意的。
      'ListMark',
      'TableDelimiter',
    ]) {
      assert.ok(seen.has(name), `夹具里没有 ${name}，这条断言就退化了`);
      assert.equal(decorationKindFor(name), null, `${name} 不该产生装饰`);
    }
  });

  it('未知名字返回 null —— 上游加节点时是"不装饰"而不是"多出一块不知道是什么的装饰"', () => {
    assert.equal(decorationKindFor('SomeNodeThatDoesNotExist'), null);
    assert.equal(decorationKindFor(''), null);
  });

  it('表里的每个种类都有作用域 —— 漏一个 `tsc` 就红，这里再钉一次运行时', () => {
    const scopes = ['inline', 'block-layout', 'block-replace'];
    for (const kind of new Set(Object.values(DECORATION_KINDS))) {
      const scope = DECORATION_SCOPES[kind];
      assert.ok(scopes.includes(scope), `${kind} 的作用域是 ${String(scope)}`);
      assert.equal(decorationScopeOf(kind), scope);
    }
  });

  it('三个作用域都**真的被用到**（少一个就说明表分错了）', () => {
    const used = new Set(Object.values(DECORATION_SCOPES));
    assert.deepEqual([...used].sort(), ['block-layout', 'block-replace', 'inline']);
    assert.equal(isBlockScope('inline'), false);
    assert.equal(isBlockScope('block-layout'), true);
    assert.equal(isBlockScope('block-replace'), true);
  });

  it('`block-replace` 有三种：代码围栏 / 图围栏 / 块级公式', () => {
    // 这三个的共性是"整块换成别的东西"（渲染好的代码块 / 图 / 公式），
    // 所以光标进到里面时必须露回源码 —— 与版式类相反。
    // ⚠️ 块级公式进这一组是 **2026-10-09** 那批加的（在那之前它根本没有装饰）。
    // ⚠️ `html-block` **不在**这里：它要注入白名单后的 HTML，那要动 DOM 边界，
    // 不属于编辑内核地基。见 `DecorationScope` 头注。
    const replaced = Object.entries(DECORATION_SCOPES)
      .filter(([, scope]) => scope === 'block-replace')
      .map(([kind]) => kind)
      .sort();
    assert.deepEqual(replaced, ['code-fence', 'graph-fence', 'math-block']);
    assert.equal(DECORATION_SCOPES['html-block'], 'block-layout');
  });

  it('`block-layout` 一个字符都不替换，所以永不跳过（版式恒定）', () => {
    const layout = [
      'heading',
      'blockquote',
      'list',
      'table',
      'thematic-break',
      'html-block',
    ] as const;
    for (const kind of layout) {
      assert.equal(DECORATION_SCOPES[kind], 'block-layout', kind);
    }
  });

  it('`task` 必须是**行内** —— 这是实测定的，不是分类偏好', () => {
    // 实测：`Task` 节点区间是 [92,105)，而那一行的行首在 90（`- ` 的 `-`）。
    // 块级装饰要求覆盖整行，拿 `task` 当块级会当场违反不变量。
    // 真正渲染的是 `TaskMarker`（`[ ]` / `[x]`），那是个三字符的行内替换。
    assert.equal(DECORATION_SCOPES.task, 'inline');
    assert.equal(decorationScopeOf('task'), 'inline');
  });

  it('`task` 的映射落在 `TaskMarker` 上，**不**在 `Task` 外壳上', () => {
    assert.equal(decorationKindFor('TaskMarker'), 'task');
    assert.equal(decorationKindFor('Task'), null);
  });

  it('批注是**行内**，且两种形态（`Comment` / `CommentBlock`）都映到它', () => {
    // 实测两种形态：夹在正文里是 `Comment`（`'正文 <!-- a --> 正文'` ⇒ `[3,13)`），
    // 整行只有一条注释是 `CommentBlock`（`'<!-- a -->'` ⇒ `[0,10)`）。
    //
    // ⚠️ 作用域取 `inline` 而**不是**块级，理由是**块级会把区间归一化到整行**：
    // 那条夹在正文里的注释会让整行染上批注色 —— 而"只给这一小段注释上色"
    // 正是这条装饰的全部意义。代价（整行注释在光标压住时跟着跳过）见 `kinds.ts`。
    assert.equal(decorationScopeOf('comment'), 'inline');
    assert.equal(decorationKindFor('Comment'), 'comment');
    assert.equal(decorationKindFor('CommentBlock'), 'comment');

    // 夹具里两种都真的出现过 —— 否则上面两条里总有一条是在自问自答。
    const { root } = parseFixture();
    const seen = collectNodeNames(root);
    assert.ok(seen.has('Comment'), '夹具缺**夹在正文里**的注释（`Comment`）');
    assert.ok(seen.has('CommentBlock'), '夹具缺**整行**的注释（`CommentBlock`）');
  });

  it('`TableDelimiter` 刻意**不藏** —— 藏掉之后整条分隔行会变空、表格塌掉', () => {
    // 实测里 `TableDelimiter` 有两种形态：表头/数据行里的单个 `|`，
    // 以及**整条分隔行** `| --- | --- |`（一个节点）。前者藏掉只是"列没分隔"，
    // 后者藏掉**整行变空** —— 表格就读不出来了。
    // 接替它需要一个表格 widget（T9c 的"表格原地编辑"）。
    assert.equal(decorationKindFor('TableDelimiter'), null);
  });
});

describe('围栏信息串', () => {
  it('围栏代码块能读出信息串（` ```js ` → `js`）', () => {
    const { source, root } = parseMarkdown('```mermaid\ngraph TD;\n```\n');
    const fenced = findNode(root, 'FencedCode');
    assert.notEqual(fenced, null);
    assert.equal(fenceInfoOf(source, fenced!), 'mermaid');
  });

  it('**缩进**代码块没有信息串 → null（不是空串）', () => {
    const { source, root } = parseMarkdown('    indented\n');
    const block = findNode(root, 'CodeBlock');
    assert.notEqual(block, null);
    assert.equal(fenceInfoOf(source, block!), null);
  });

  it('信息串是**原文**（含语言之外的附加信息），不做归一化', () => {
    const { source, root } = parseMarkdown('```js title="a"\nconst a = 1;\n```\n');
    const fenced = findNode(root, 'FencedCode');
    assert.notEqual(fenced, null);
    // 归一化是应用层的活（复用 md-render 的 code/language.ts），这里原样交回。
    assert.equal(fenceInfoOf(source, fenced!), 'js title="a"');
  });

  it('没有信息串的围栏（` ``` `）返回 null', () => {
    const { source, root } = parseMarkdown('```\nplain\n```\n');
    const fenced = findNode(root, 'FencedCode');
    assert.notEqual(fenced, null);
    assert.equal(fenceInfoOf(source, fenced!), null);
  });
});

describe('可见范围判据：**相交**而不是**被包含**', () => {
  const visible = [{ from: 100, to: 200 }];

  it('完全在视口里 → 可见', () => {
    assert.equal(isVisible({ from: 120, to: 150 }, visible), true);
  });

  it('从视口上方开始、到视口里结束 → **仍然可见**（写反的症状是顶部那半行不装饰）', () => {
    assert.equal(isVisible({ from: 50, to: 150 }, visible), true);
  });

  it('包含整个视口的大节点 → **仍然可见**（跨几屏的代码围栏）', () => {
    assert.equal(isVisible({ from: 0, to: 1000 }, visible), true);
  });

  it('完全在视口外 → 不可见', () => {
    assert.equal(isVisible({ from: 0, to: 99 }, visible), false);
    assert.equal(isVisible({ from: 201, to: 300 }, visible), false);
  });

  it('紧贴着视口边界 → 不相交（半开区间）', () => {
    assert.equal(isVisible({ from: 200, to: 300 }, visible), false);
    assert.equal(isVisible({ from: 0, to: 100 }, visible), false);
  });

  it('可见范围为空数组 ⇒ 一律不可见（**不是**"全都可见"）', () => {
    assert.equal(isVisible({ from: 0, to: 1000 }, []), false);
  });
});
