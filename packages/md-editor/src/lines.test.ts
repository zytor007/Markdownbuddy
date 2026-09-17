import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { lineRanges } from './invariants.ts';
import {
  isLineAligned,
  lineEndAt,
  lineStartAt,
  lineStartsIn,
  normalizeToLines,
} from './lines.ts';
import { findNode, parseMarkdown } from './test-syntax.ts';

describe('lineStartAt', () => {
  const source = 'aaa\nbbbb\ncc'; // 0..3 / 4..8 / 9..11

  it('行中 → 该行的行首', () => {
    assert.equal(lineStartAt(source, 1), 0);
    assert.equal(lineStartAt(source, 3), 0);
    assert.equal(lineStartAt(source, 6), 4);
    assert.equal(lineStartAt(source, 10), 9);
  });

  it('正好落在行首 → 返回自己（不是上一行）', () => {
    assert.equal(lineStartAt(source, 4), 4);
    assert.equal(lineStartAt(source, 9), 9);
  });

  it('偏移 0 → 0（`lastIndexOf` 找不到返回 -1，加一正好是 0）', () => {
    assert.equal(lineStartAt(source, 0), 0);
  });

  it('正好落在换行上 → 那个换行属于**前一行**（与 CM 的行口径一致）', () => {
    assert.equal(lineStartAt(source, 3), 0);
    assert.equal(lineStartAt(source, 8), 4);
  });

  it('CRLF：`\\r` 是行内字符，行首仍在 `\\n` 之后', () => {
    const crlf = 'aaa\r\nbbb\r\n'; // \n 在 4 与 9
    assert.equal(lineStartAt(crlf, 5), 5);
    assert.equal(lineStartAt(crlf, 6), 5);
    assert.equal(lineStartAt(crlf, 10), 10);
  });
});

describe('lineEndAt', () => {
  const source = 'aaa\nbbbb\ncc'; // 长度 11

  it('行中 → 该行的换行位置（**不含**换行）', () => {
    assert.equal(lineEndAt(source, 1), 3);
    assert.equal(lineEndAt(source, 5), 8);
  });

  it('正好落在换行上 → 返回那个位置（不跳到下一行）', () => {
    // 写反的症状：每个块级装饰都多含一个换行 ⇒ 两个相邻同类块被合并成一条。
    assert.equal(lineEndAt(source, 3), 3);
    assert.equal(lineEndAt(source, 8), 8);
  });

  it('最后一行（没有换行）→ 文件长度', () => {
    assert.equal(lineEndAt(source, 10), 11);
    assert.equal(lineEndAt(source, 11), 11);
  });

  it('以换行结尾的文档：末尾那个"空行"的起止都是文件长度', () => {
    const trailing = 'a\n';
    assert.equal(lineEndAt(trailing, 2), 2);
    assert.equal(lineStartAt(trailing, 2), 2);
  });
});

describe('normalizeToLines：撑到覆盖整行', () => {
  // 行边界：0..4 / 5..5(空行) / 6..23 / 24..34 / 35..35(末尾空行)
  const source = 'para\n\n    indented code\n    second\n';

  it('**缩进代码块**：语法树给的 from 在缩进之后 → 归一化后到行首', () => {
    // 这是本函数存在的**唯一理由**：实测 @lezer/markdown 给 CodeBlock 的 from
    // 是四个空格**之后**，直接用会让前四个空格留在块外。
    const raw = { from: 10, to: 34 };
    const normalized = normalizeToLines(source, raw);
    assert.equal(normalized.from, 6, '行首');
    assert.equal(normalized.to, 34);
    assert.equal(isLineAligned(source, raw), false, '原始区间**不**对齐 —— 否则这条用例是空操作');
    assert.equal(isLineAligned(source, normalized), true);
  });

  it('跨行区间：两端都撑到行边界', () => {
    const normalized = normalizeToLines(source, { from: 11, to: 30 });
    assert.equal(normalized.from, 6);
    assert.equal(normalized.to, 34);
  });

  it('已经对齐的区间原样（幂等）', () => {
    const aligned = { from: 6, to: 34 };
    assert.deepEqual(normalizeToLines(source, aligned), aligned);
    const once = normalizeToLines(source, { from: 10, to: 30 });
    assert.deepEqual(normalizeToLines(source, once), once);
  });

  it('`to` 落在文件尾 → 停在文件长度', () => {
    assert.deepEqual(normalizeToLines('abc', { from: 1, to: 3 }), { from: 0, to: 3 });
  });
});

describe('isLineAligned：块级装饰的合法性判据', () => {
  const source = 'para\n\n    indented\n'; // 0..4 / 5..5 / 6..18 / 19..19

  it('行首到行尾 → true', () => {
    assert.equal(isLineAligned(source, { from: 0, to: 4 }), true);
    assert.equal(isLineAligned(source, { from: 6, to: 18 }), true);
  });

  it('从行中间开始 → false（"缩进代码块直接用会出事"的那条）', () => {
    assert.equal(isLineAligned(source, { from: 10, to: 18 }), false);
  });

  it('到行中间结束 → false', () => {
    assert.equal(isLineAligned(source, { from: 6, to: 15 }), false);
  });

  it('多行区间只要两端对齐就算对齐', () => {
    assert.equal(isLineAligned(source, { from: 0, to: 18 }), true);
  });

  it('文件尾（`to === length`）算行尾', () => {
    assert.equal(isLineAligned('abc', { from: 0, to: 3 }), true);
  });

  it('空源码：`[0,0)` 算对齐（边界情形，不能崩）', () => {
    assert.equal(isLineAligned('', { from: 0, to: 0 }), true);
  });
});

describe('lineStartsIn：版式类块级拆成"每行一条 line 装饰"', () => {
  // 行边界：0..4 / 5..9 / 10..10(幻影空行)
  const source = '> q1\n> q2\n';

  it('单行区间 → 一个行首', () => {
    assert.deepEqual(lineStartsIn(source, { from: 0, to: 4 }), [0]);
  });

  it('多行区间 → 每行一个行首（引用一整段要挂两行的类）', () => {
    assert.deepEqual(lineStartsIn(source, { from: 0, to: 9 }), [0, 5]);
  });

  it('**不**含末尾那个幻影空行（以 `\\n` 结尾的文档，`lineRanges` 会多给一行）', () => {
    assert.deepEqual(lineStartsIn('# h\n', { from: 0, to: 3 }), [0]);
    assert.deepEqual(lineStartsIn('a\nb\n', { from: 0, to: 3 }), [0, 2]);
    assert.equal(lineRanges('a\nb\n').length, 3, '幻影空行确实存在，只是不算进来');
  });

  it('空区间 → 空数组（**不给**它所在的那一行 —— 那会凭空多挂一个类）', () => {
    assert.deepEqual(lineStartsIn(source, { from: 3, to: 3 }), []);
    assert.deepEqual(lineStartsIn(source, { from: 0, to: 0 }), []);
  });

  it('最后一行没有换行 → 不越界', () => {
    assert.deepEqual(lineStartsIn('a\nb', { from: 0, to: 3 }), [0, 2]);
  });

  it('结果与"拿真语法树算出来的块级装饰"对得上', () => {
    // 这条把纯算术与真语法树接起来：一个三行的引用，装饰区间是归一化后的整段，
    // 拆出来的行首必须正好覆盖那三行。
    const fixture = 'para\n\n> q1\n> q2\n> q3\n';
    const { source: text, root } = parseMarkdown(fixture);
    const quote = findNode(root, 'Blockquote');
    assert.notEqual(quote, null, '夹具里没有 Blockquote');
    const starts = lineStartsIn(text, { from: quote!.from, to: quote!.to });
    assert.equal(starts.length, 3, `拆出来的行首是 ${JSON.stringify(starts)}`);
    for (const start of starts) {
      assert.equal(text[start], '>', `行首 ${start} 不是引用行`);
    }
  });
});

describe('归一化的**真实来源**：拿真语法树确认"语法树给的区间确实不对齐"', () => {
  it('缩进代码块：原始区间不对齐，归一化后对齐（这条不依赖我手算偏移）', () => {
    const { source, root } = parseMarkdown('para\n\n    indented code\n    second\n');
    const block = findNode(root, 'CodeBlock');
    assert.notEqual(block, null, '夹具里没有 CodeBlock，这条用例就退化了');
    const raw = { from: block!.from, to: block!.to };
    assert.equal(
      isLineAligned(source, raw),
      false,
      '上游一旦改成行首，这条用例就失去意义 —— 那时要重新想归一化还有没有必要',
    );
    assert.equal(isLineAligned(source, normalizeToLines(source, raw)), true);
  });

  it('围栏代码块：原始区间**已经**对齐（所以归一化对它是幂等的）', () => {
    const { source, root } = parseMarkdown('text\n\n```js\nconst a = 1;\n```\n');
    const fenced = findNode(root, 'FencedCode');
    assert.notEqual(fenced, null);
    const raw = { from: fenced!.from, to: fenced!.to };
    assert.equal(isLineAligned(source, raw), true);
    assert.deepEqual(normalizeToLines(source, raw), raw);
  });

  it('标题 / 引用 / 列表 / 表格 / 分隔线 / HTML 块：全部已经对齐', () => {
    const { source, root } = parseMarkdown(
      '# h\n\n> q\n\n- a\n\n| a |\n| --- |\n| 1 |\n\n***\n\n<div>x</div>\n',
    );
    for (const name of [
      'ATXHeading1',
      'Blockquote',
      'BulletList',
      'ListItem',
      'Table',
      'HorizontalRule',
      'HTMLBlock',
    ]) {
      const found = findNode(root, name);
      assert.notEqual(found, null, `夹具里没有 ${name}`);
      assert.equal(
        isLineAligned(source, { from: found!.from, to: found!.to }),
        true,
        `${name} 的原始区间居然不对齐 —— 归一化的必要性不止缩进代码块一处`,
      );
    }
  });
});
