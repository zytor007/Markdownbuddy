/**
 * 图块读取的测试（纯数据层）。
 *
 * 守的是**与代码块插件的交叉判据**：`readGraphBlock` 与 `code` 插件的 `match`
 * 必须认**同一个块** —— 这不是巧合，而是"优先级能决定胜负"的前提。
 * 两个判据一分叉，```mermaid 就会稳定地落到其中一个上，而**没有任何报错**：
 * 要么永远被当代码块高亮、要么图块插件收到一个读不出源码的节点。
 *
 * 四组断言：
 *
 * 1. **认**：引擎名与它的别名都读得出来，`engine` 是规范名。
 * 2. **不认**：普通代码语言、没有 `data-language`、结构不对的 `pre` 一律 `null`。
 * 3. **素材**：`source` 与 `code` 的文本**同一个值**（含 `render.ts` 补的结尾换行）、
 *    `language` 是围栏上写的**原样**（`mmd` 不换成 `mermaid`）。
 * 4. **交叉**：同一个块，`code/plan.ts` 的 `codeChrome` 也读得出 —— 且两者的源码一致。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codeChrome } from '../code/plan.ts';
import { element, text, type ElementNode } from '../node.ts';
import { GRAPH_BLOCK_ATTR, readGraphBlock } from './plan.ts';

/** 源码刻意**不以换行结尾**：`render.ts` 的 `codeLiteral` 会补一个，
 *  于是"读出来的比写的多一个 `\n`"这件事会被下面那条断言看见。 */
const SOURCE = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]';

/** `render.ts` 的 `codeLiteral` 补过结尾换行之后的样子 —— **夹具要模拟的是产物**，
 *  不是我们写的那段字面量。`readGraphBlock` 既不补也不 trim，所以两者的差别
 *  必须由夹具如实体现，否则那条断言验的是一个真实产物里不存在的形状。 */
const SOURCE_AS_PRODUCED = `${SOURCE}\n`;

/** 造一个块：`pre[data-block="code"] > code[data-language]`，形状与 `render.ts` 一致。 */
function blockOf(language: string | null, body: string = SOURCE_AS_PRODUCED): ElementNode {
  const attrs: Record<string, string> = {};
  if (language !== null) {
    attrs['data-language'] = language;
    attrs.class = `language-${language}`;
  }
  return element('pre', { [GRAPH_BLOCK_ATTR]: 'code' }, [
    element('code', attrs, [text(body)]),
  ]);
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：造出来的块确实长得像 render.ts 的产物', () => {
  const pre = blockOf('mermaid');
  assert.equal(pre.tag, 'pre');
  assert.equal(pre.attrs[GRAPH_BLOCK_ATTR], 'code');
  const code = pre.children[0];
  assert.ok(code !== undefined && code.kind === 'element');
  assert.equal(code.tag, 'code');
  assert.equal(code.attrs['data-language'], 'mermaid');
  // 源码里必须有换行 —— 没有的话"行数"之类的判据会失去意义。
  assert.ok(SOURCE.includes('\n'), '夹具源码不含换行');
});

// ---------------------------------------------------------------------------
// 认
// ---------------------------------------------------------------------------

test('引擎名与它的别名都读得出来（大小写 / 别名 / attribute 写法 / 尾随词）', () => {
  // 归一化的口径只有一个真源（`code/language.ts`），这里逐个走一遍是**故意的**：
  // 它证明本模块没有自己写第二份小写化。
  const cases: readonly (readonly [string, string])[] = [
    ['mermaid', 'mermaid'],
    ['mmd', 'mermaid'],
    ['MMD', 'mermaid'],
    ['Mermaid', 'mermaid'],
    ['{.mermaid}', 'mermaid'],
    ['language-mermaid', 'mermaid'],
    ['mermaid extra info', 'mermaid'],
    ['chartjs', 'chartjs'],
    ['echarts', 'echarts'],
  ];

  for (const [written, engine] of cases) {
    const block = readGraphBlock(blockOf(written));
    assert.ok(block !== null, `\`\`\`${written} 没被认成图块`);
    assert.equal(block.engine, engine, `\`\`\`${written} 的引擎判错了`);
  }
});

// ---------------------------------------------------------------------------
// 不认
// ---------------------------------------------------------------------------

test('普通代码语言不是图块', () => {
  for (const language of ['js', 'ts', 'python', 'json', 'text', 'd2', 'vega-lite']) {
    assert.equal(readGraphBlock(blockOf(language)), null, `\`\`\`${language} 不该被认成图块`);
  }
});

test('没有 data-language 的 pre 不是图块', () => {
  assert.equal(readGraphBlock(blockOf(null)), null);
});

test('结构不对的 pre 一律不是图块（判据三段缺一不可）', () => {
  // ① 不是 pre。
  // ⚠️ 这一条**必须带 `code` 子元素**：突变验证抓到过这个洞 —— 早先那个 `div`
  // 里只有裸文本，于是它返回 `null` 的原因是"没有 code 子元素"（第 ③ 条判据），
  // 而**不是** pre 判据。把 `node.tag !== 'pre'` 整条删掉，那条用例照旧绿。
  assert.equal(
    readGraphBlock(
      element('div', { [GRAPH_BLOCK_ATTR]: 'code' }, [
        element('code', { 'data-language': 'mermaid' }, [text(SOURCE)]),
      ]),
    ),
    null,
    'div 不该被认成图块（哪怕它有 data-block=code 与 code 子元素）',
  );
  // ② data-block 不是 code
  assert.equal(
    readGraphBlock(
      element('pre', { [GRAPH_BLOCK_ATTR]: 'chart' }, [
        element('code', { 'data-language': 'mermaid' }, [text(SOURCE)]),
      ]),
    ),
    null,
    'data-block=chart 是图表围栏（T8d），不是本模块的图块',
  );
  // ③ pre 里没有 code 子元素
  assert.equal(
    readGraphBlock(element('pre', { [GRAPH_BLOCK_ATTR]: 'code' }, [text(SOURCE)])),
    null,
    'pre 里没有 code，读不出源码',
  );
});

// ---------------------------------------------------------------------------
// 素材
// ---------------------------------------------------------------------------

test('source 是 code 的文本，一个字都不改（含 render.ts 补的结尾换行）', () => {
  const block = readGraphBlock(blockOf('mermaid'));
  assert.ok(block !== null);
  // `render.ts` 的 `codeLiteral` 会给不以换行结尾的源码补一个 —— 本模块**不**去补、
  // 也不去 trim：降级时要把这个值**原样**写回去（红线 14）。
  assert.equal(block.source, SOURCE_AS_PRODUCED);
  assert.notEqual(block.source, SOURCE, '夹具没模拟出 codeLiteral 补的那个换行');
});

test('language 是围栏上写的原样，不是规范名', () => {
  // 与代码块同一条口径：界面上的标签是给作者认的（他写 `mmd` 就显示 `mmd`）。
  const block = readGraphBlock(blockOf('mmd'));
  assert.ok(block !== null);
  assert.equal(block.language, 'mmd');
  assert.equal(block.engine, 'mermaid');
});

// ---------------------------------------------------------------------------
// 交叉：同一个块，代码块插件也认得出
// ---------------------------------------------------------------------------

test('交叉判据：同一个块 codeChrome 也读得出，且两边源码一致', () => {
  // ⚠️ 这条是**优先级有意义的前提**。如果 readGraphBlock 认的块 codeChrome 读不出来
  // （或反过来），那"图块插件优先级必须严格高于代码块插件"这条不变量就是空的 ——
  // 两个插件根本不会 match 同一个块，优先级永远不起作用。
  const node = blockOf('mermaid');
  const graph = readGraphBlock(node);
  const chrome = codeChrome({ id: 'b0', index: 0, node, range: null });

  assert.ok(graph !== null, 'readGraphBlock 没认出来');
  assert.ok(chrome !== null, 'codeChrome 没认出来 —— 交叉判据分叉了');
  assert.equal(chrome.source, graph.source, '两处读出来的源码不是同一个值');
  assert.equal(chrome.rawLanguage, graph.language, '两处读出来的语言不是同一个值');
});
