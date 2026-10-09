/**
 * 装饰**形态表**的测试 —— 守的是"18 个种类每一个都有归宿，且两张表不打架"。
 *
 * ## 这一层最容易出的静默故障
 *
 * 漏掉一个种类**不会报错**：那一种构造在编辑态什么都不发生（照旧显示源码），
 * 而 `tsc` 只在表是 `Record<DecorationKind, …>` 时才拦得住 ——
 * 所以"表齐了"这件事本身也要有一条判据。
 *
 * 更隐蔽的是**两张表分叉**：`RENDER_MODES` 说 `heading` 是 `line`，
 * 而 `CLASSES` 里 `heading` 写成 `null`。症状是"标题那一行没有类、没有任何样式"，
 * 而两处各自的代码都"对"。所以有一条用例逐种类交叉检查。
 *
 * ## 三组用例各自的静默故障
 *
 * | 这一组 | 漏了它会长什么样 |
 * |---|---|
 * | 两张表的形状 | 某一种构造永远不装饰（照旧源码）；或某一种挂了空类（没样式），全绿 |
 * | `headingLevelAt` | 引用里的标题、列表项里的标题**拿不到档位**，六档标题全长一样 |
 * | `lineAttributesFor` | `data-md-level` 被写成数字 ⇒ CM 静默丢掉它（属性表只收 `string`） |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECORATION_SCOPES, type DecorationKind } from '@markdownbuddy/md-editor';

import {
  CLASSES,
  RENDER_MODES,
  classOf,
  headingLevelAt,
  lineAttributesFor,
  renderModeOf,
} from './mapping.ts';
import { findNodes, treeOf } from './test-doc.ts';

/** 全部种类。取自 `DECORATION_SCOPES` —— 它才是"种类有哪些"的真源。 */
const KINDS = Object.keys(DECORATION_SCOPES) as DecorationKind[];

// ---------------------------------------------------------------------------
// 两张表的形状
// ---------------------------------------------------------------------------

test('两个形态表都覆盖全部种类，一个不漏', () => {
  assert.deepEqual(Object.keys(RENDER_MODES).sort(), [...KINDS].sort());
  assert.deepEqual(Object.keys(CLASSES).sort(), [...KINDS].sort());
});

test('种类数是 18（加一个种类时这条会红，提醒你顺手补两个表）', () => {
  assert.equal(KINDS.length, 18);
});

test('line 与 mark 必须有类；hide 与 widget 必须没有类', () => {
  for (const kind of KINDS) {
    const mode = RENDER_MODES[kind];
    const className = CLASSES[kind];
    if (mode === 'line' || mode === 'mark') {
      assert.notEqual(
        className,
        null,
        `${kind} 是 ${mode} 形态，必须有类 —— 没有类等于那一处没有任何样式`,
      );
    } else {
      assert.equal(
        className,
        null,
        `${kind} 是 ${mode} 形态，不该有类 —— 挂了也不会被用上，只是让人以为它在生效`,
      );
    }
  }
});

test('类名都以 cm-md- 开头且互不相同', () => {
  const seen = new Map<string, DecorationKind>();
  for (const kind of KINDS) {
    const className = CLASSES[kind];
    if (className === null) {
      continue;
    }
    assert.match(className, /^cm-md-[a-z-]+$/, `${kind} 的类名不合命名约定`);
    const owner = seen.get(className);
    assert.equal(owner, undefined, `${kind} 与 ${owner ?? ''} 共用了类名 ${className}`);
    seen.set(className, kind);
  }
});

test('renderModeOf 与 classOf 就是查表（没有第二套逻辑）', () => {
  for (const kind of KINDS) {
    assert.equal(renderModeOf(kind), RENDER_MODES[kind]);
    assert.equal(classOf(kind), CLASSES[kind]);
  }
});

test('版式类块级（line）与整块替换类（widget）都不替换行内文字之外的形态', () => {
  // 这条判据看着像废话，但它钉住的是**表里那个分界**：
  // `line` 只能出现在 block-layout 的种类上，`widget` 只能出现在 block-replace
  // 或行内（`task` / `image`）。写反的症状是"引用被整块换掉"或"围栏只挂了个类"。
  for (const kind of KINDS) {
    const mode = RENDER_MODES[kind];
    const scope = DECORATION_SCOPES[kind];
    if (mode === 'line') {
      assert.equal(scope, 'block-layout', `${kind} 是 line 形态，作用域必须是 block-layout`);
    }
    if (scope === 'block-layout') {
      assert.equal(mode, 'line', `${kind} 是 block-layout，形态必须是 line`);
    }
    // ⚠️ 判据写成"**不是行内**的 widget 必须 block-replace"，**不是**
    // "除了 `task` 之外的 widget 必须 block-replace"。后者是一张白名单，
    // 加第二颗行内 widget（`image`，2026-10-08）时它会红 —— 而红的原因
    // 与它想守的事情（"块级 widget 走不了别的形态"）毫无关系，
    // 于是下一个人会去改白名单，而不是想清楚那颗新 widget 的作用域对不对。
    if (mode === 'widget' && scope !== 'inline') {
      assert.equal(scope, 'block-replace', `${kind} 是块级 widget，作用域必须是 block-replace`);
    }
  }
});

// ---------------------------------------------------------------------------
// headingLevelAt
// ---------------------------------------------------------------------------

test('六档 ATX 标题都认', () => {
  const cases: readonly (readonly [string, number])[] = [
    ['# a', 1],
    ['## a', 2],
    ['### a', 3],
    ['#### a', 4],
    ['##### a', 5],
    ['###### a', 6],
  ];
  for (const [source, level] of cases) {
    assert.equal(headingLevelAt(treeOf(source), source, 0), level, source);
  }
});

test('两档 setext 标题都认', () => {
  assert.equal(headingLevelAt(treeOf('title\n=====\n'), 'title\n=====\n', 0), 1);
  assert.equal(headingLevelAt(treeOf('title\n-----\n'), 'title\n-----\n', 0), 2);
});

test('setext 标题的**两行**都拿到同一个档位', () => {
  // 装饰计划把标题归一化到覆盖两行（`#` 那一行与 `===` 那一行），
  // 于是接线层会为两行各问一次档位。第二行问不到的话，标题的下划线那一行
  // 会突然变回正文字号 —— 症状是"标题看起来只有一半大"。
  const source = 'title\n=====\n';
  const root = treeOf(source);
  const secondLine = source.indexOf('=====');
  assert.equal(headingLevelAt(root, source, 0), 1);
  assert.equal(headingLevelAt(root, source, secondLine), 1);
});

test('⚠️ 引用里的标题也认（判据是"同一行"，不是"节点包含 pos"）', () => {
  const source = '> # hi\n';
  const root = treeOf(source);
  const heading = findNodes(root, 'ATXHeading1')[0];
  assert.notEqual(heading, undefined);
  // 先把"为什么这条用例存在"钉在断言里：标题节点的起点**不在**行首。
  assert.equal(heading?.from, 2, '前提变了：`> ` 之后才是标题节点');
  // 而块级装饰的 from 已经归一化到行首 0 ⇒ "包含 pos" 口径在这里必然落空。
  assert.equal(headingLevelAt(root, source, 0), 1);
});

test('列表项里的标题也认', () => {
  const source = '- # hi\n';
  assert.equal(headingLevelAt(treeOf(source), source, 0), 1);
});

test('相邻两行不串档', () => {
  const source = '# a\n## b\n';
  const root = treeOf(source);
  assert.equal(headingLevelAt(root, source, 0), 1);
  assert.equal(headingLevelAt(root, source, 4), 2);
});

test('不是标题的行返回 null', () => {
  for (const source of ['plain text\n', '', '> quoted\n', '- item\n']) {
    assert.equal(headingLevelAt(treeOf(source), source, 0), null, source);
  }
});

test('空行之后没有标题时也返回 null（不越界乱认）', () => {
  const source = 'plain\n\n# later\n';
  // 第二行（空行，偏移 6）不是标题 —— 第三行的 `# later` 不能被认到。
  assert.equal(headingLevelAt(treeOf(source), source, 6), null);
});

// ---------------------------------------------------------------------------
// lineAttributesFor
// ---------------------------------------------------------------------------

test('标题带 data-md-level，且值是**字符串**', () => {
  const source = '### a\n';
  const attributes = lineAttributesFor('heading', treeOf(source), source, 0);
  assert.equal(attributes.class, 'cm-md-heading');
  // ⚠️ CM 的属性表只收 `string`。写成数字的话 `tsc` 会拦（这里）——
  // 但如果哪天有人在别处绕过类型，CM 会**静默丢掉**这个属性。
  assert.deepEqual(attributes.attributes, { 'data-md-level': '3' });
  assert.equal(typeof attributes.attributes['data-md-level'], 'string');
});

test('非标题的版式类种类不带额外属性', () => {
  const source = '> quoted\n';
  const attributes = lineAttributesFor('blockquote', treeOf(source), source, 0);
  assert.equal(attributes.class, 'cm-md-blockquote');
  assert.deepEqual(attributes.attributes, {});
});

test('⚠️ 同一行上有标题、但种类不是 heading 时，**不带**档位', () => {
  // `> # hi` 这一行同时有 `Blockquote` 与 `ATXHeading1` 两个节点，于是计划里
  // 会出现**两条** line 形态的装饰（引用一条、标题一条），而它们问的是同一行。
  // 没有 `kind !== 'heading'` 那道闸的话，引用那条也会带上 `data-md-level` ——
  // 症状是"引用的字号跟着标题一起变"，而单看两张表谁都没错。
  const source = '> # hi\n';
  const root = treeOf(source);
  // 前提：这一行上**真的**有标题节点，否则这条用例什么都没验。
  assert.equal(findNodes(root, 'ATXHeading1').length, 1, '前提变了：这一行上没有标题节点');

  const quote = lineAttributesFor('blockquote', root, source, 0);
  assert.equal(quote.class, 'cm-md-blockquote');
  assert.deepEqual(quote.attributes, {}, '引用不该继承标题的档位');
  // 而同一个位置问"标题"时**要**有档位 —— 否则上一条会因为它压根没实现而通过。
  assert.deepEqual(lineAttributesFor('heading', root, source, 0).attributes, {
    'data-md-level': '1',
  });
});

test('⚠️ 档位按 `pos` **所在的那一行**算，不是恒按文件开头', () => {
  // 接线层是逐行调它的（一条跨行的块级装饰会拆成每行一条 line 装饰），
  // 所以"恒按 pos 0 算"的症状是：除第一行之外所有标题都显示成**第一档**。
  const source = '# a\n\n### c\n\n## b\n';
  const root = treeOf(source);
  const posOfC = source.indexOf('### c');
  const posOfB = source.indexOf('## b');
  assert.ok(posOfC > 0 && posOfB > posOfC, '夹具变了：三个标题的顺序不对');

  assert.deepEqual(lineAttributesFor('heading', root, source, posOfC).attributes, {
    'data-md-level': '3',
  });
  assert.deepEqual(lineAttributesFor('heading', root, source, posOfB).attributes, {
    'data-md-level': '2',
  });
  // 三档各不相同，才说明"是按行算的"，而不是"恒返回某一档"。
  assert.deepEqual(lineAttributesFor('heading', root, source, 0).attributes, {
    'data-md-level': '1',
  });
});

test('找不到对应标题时**照常挂类**，不抛（降级成统一字号）', () => {
  // 场景：增量解析中途的树、或者 pos 落在一个已经不是标题的位置上。
  // 抛会让编辑器崩，而"少一个档位"只是字号不对 —— 选后者。
  const source = 'plain\n';
  const attributes = lineAttributesFor('heading', treeOf(source), source, 0);
  assert.equal(attributes.class, 'cm-md-heading');
  assert.deepEqual(attributes.attributes, {});
});

test('每个 line 形态的种类都能真的产出属性（两张表没有分叉）', () => {
  const source = '# h\n\n> q\n\n- i\n\n| a |\n| --- |\n\n***\n\n<div>x</div>\n';
  const root = treeOf(source);
  const lineKinds = KINDS.filter((kind) => RENDER_MODES[kind] === 'line');
  assert.ok(lineKinds.length >= 6, 'line 形态的种类不该只有一两个');
  for (const kind of lineKinds) {
    const attributes = lineAttributesFor(kind, root, source, 0);
    assert.notEqual(attributes.class, null, kind);
    assert.match(attributes.class, /^cm-md-/, kind);
  }
});

test('没有类的种类调 lineAttributesFor 会抛（不是悄悄挂空类）', () => {
  // ⚠️ 判据是"**没有类**"，不是"不是 line 形态"。
  // `strong` 是 `mark` 形态，但它**有类**（`cm-md-strong`），所以走这条路
  // 会老老实实返回那个类 —— 不抛。只有 `CLASSES[kind] === null` 的
  // 那几个（`hide-mark` / `task` / `image` / `math-inline` / 三个整块替换类）才该抛。
  const source = '# h\n';
  const root = treeOf(source);
  const withoutClass = KINDS.filter((kind) => CLASSES[kind] === null);
  assert.deepEqual(
    [...withoutClass].sort(),
    ['code-fence', 'graph-fence', 'hide-mark', 'image', 'math-block', 'math-inline', 'task'],
    '没有类的种类变了 —— 这条用例的前提要重想',
  );
  for (const kind of withoutClass) {
    assert.throws(
      () => lineAttributesFor(kind, root, source, 0),
      /两张表分叉了/,
      `${kind} 没有类，不该能走 line 那条路`,
    );
  }
});

test('有类的种类调 lineAttributesFor 都不抛', () => {
  const source = '# h\n';
  const root = treeOf(source);
  for (const kind of KINDS) {
    if (CLASSES[kind] === null) {
      continue;
    }
    assert.doesNotThrow(() => lineAttributesFor(kind, root, source, 0), kind);
  }
});
