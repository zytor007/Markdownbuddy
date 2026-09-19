/**
 * 画高亮那一层的用例 —— **拿替身 DOM + 替身 `CSS.highlights` 跑**。
 *
 * ## 这一层为什么值得单独测
 *
 * `find-range.ts` 判"该不该画、画在哪"（那边有 33 条用例），而这里做的是
 * **把结论翻译成 DOM 调用**。翻译错的三种形态都不报错：
 *
 * | 口径 | 破了之后长什么样 |
 * |---|---|
 * | 先擦 `previous` 再画 `current` | 换到下一处时，**上一个块的标记留在屏幕上**，同时亮着两处 |
 * | 降级时把原因写进 `data-find-current` | "为什么这一处只是整块亮了一下"变成一句无从查起的话 |
 * | 块不在窗口时什么都不做（**但照样擦**） | 擦那一半漏了，于是窗口外的旧标记在滚回来时还在 |
 *
 * ## 两个替身从哪来
 *
 * * **DOM**：`md-render` 的 `fake-dom.ts`（全仓唯一一份）。
 * * **`CSS.highlights` / `Highlight`**：`test-globals.ts` 的 `stubGlobal` ——
 *   裸 Node 里两样都没有，而那正好是**真实降级路径**（旧 WKWebView）的形状，
 *   所以"不装桩"本身也是一条用例。
 *
 * ⚠️ `Range` 的桩**补在这个文件里**，不补进 `fake-dom.ts`：`Range` 是应用层
 * （`find-paint.ts`）才用的东西，`md-render` 一行都不碰它 —— 塞进那份共享替身
 * 会让"md-render 能用哪些 DOM API"那张表多一条它自己不需要的项。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createFakeDom,
  fakeElement,
  type FakeDom,
  type FakeElement,
  type FakeNode,
  type FakeText,
} from '@markdownbuddy/md-render/fake-dom';

import { FIND_CURRENT_ATTR, FIND_HIGHLIGHT_NAME, paintFindHighlight } from './find-paint.ts';
import { stubGlobal, type GlobalStub } from './test-globals.ts';
import { type VirtualDocument } from './virtual.ts';

// ---------------------------------------------------------------------------
// 桩
// ---------------------------------------------------------------------------

/** 一次 `Range.setStart` / `setEnd` 记下来的东西。 */
interface FakeRange {
  start: { readonly node: FakeNode; readonly offset: number } | null;
  end: { readonly node: FakeNode; readonly offset: number } | null;
  setStart(node: FakeNode, offset: number): void;
  setEnd(node: FakeNode, offset: number): void;
}

/** 注册表里那一条（名字 + 构造出来的对象）。 */
interface SetCall {
  readonly name: string;
  readonly highlight: { readonly ranges: readonly FakeRange[] };
}

interface Harness {
  readonly fake: FakeDom;
  /** 建出来的每一条 `Range`，按顺序。 */
  readonly ranges: FakeRange[];
  /** 注册表收到的每一次 `set` / `delete`。 */
  readonly registryLog: string[];
  readonly setCalls: SetCall[];
  /** 一个只实现 `blockElement` 的控制器 —— `paintFindHighlight` 只用这一个方法。 */
  readonly controller: VirtualDocument;
  /** 块号 → 元素。用例自己往里放（不放 = 那一块不在窗口里）。 */
  readonly blocks: Map<number, FakeElement>;
  /** 装桩；不装就是"环境没有 Custom Highlight API"。 */
  stubApi(): GlobalStub;
}

function harness(): Harness {
  const fake = createFakeDom();
  const ranges: FakeRange[] = [];
  const registryLog: string[] = [];
  const setCalls: SetCall[] = [];
  const blocks = new Map<number, FakeElement>();

  // `Range` 的桩（见文件头注：补在这里，不补进共享替身）。
  (fake.document as unknown as { createRange(): FakeRange }).createRange = () => {
    const range: FakeRange = {
      start: null,
      end: null,
      setStart(node, offset) {
        range.start = { node, offset };
      },
      setEnd(node, offset) {
        range.end = { node, offset };
      },
    };
    ranges.push(range);
    return range;
  };

  const controller = {
    blockElement: (index: number): FakeElement | null => blocks.get(index) ?? null,
  } as unknown as VirtualDocument;

  return {
    fake,
    ranges,
    registryLog,
    setCalls,
    controller,
    blocks,
    stubApi() {
      const registry = {
        set(name: string, highlight: object): void {
          registryLog.push(`set ${name}`);
          setCalls.push({
            name,
            highlight: highlight as { readonly ranges: readonly FakeRange[] },
          });
        },
        delete(name: string): boolean {
          registryLog.push(`delete ${name}`);
          return true;
        },
      };
      const css = stubGlobal('CSS', { highlights: registry });
      const ctor = stubGlobal(
        'Highlight',
        class {
          readonly ranges: readonly FakeRange[];
          constructor(...given: readonly FakeRange[]) {
            this.ranges = given;
          }
        },
      );

      return {
        restore(): void {
          ctor.restore();
          css.restore();
        },
      };
    },
  };
}

/** 建一个替身元素，子节点按参数顺序挂上去。 */
function el(fake: FakeDom, tag: string, ...children: readonly FakeNode[]): FakeElement {
  const node = fakeElement(fake, tag);
  node.append(...children);
  return node;
}

/** 建一个替身文本节点。 */
function t(fake: FakeDom, data: string): FakeText {
  return (fake.document.createTextNode as unknown as (value: string) => FakeText)(data);
}

// ---------------------------------------------------------------------------
// 逐字：真的建了 Range，而且偏移就是算出来的那个
// ---------------------------------------------------------------------------

test('⚠️ 逐字高亮：`Range` 的 `(节点, 偏移)` 就是 `find-range.ts` 算出来的那一对', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const target = t(h.fake, 'abcde');
    h.blocks.set(0, el(h.fake, 'p', target));

    paintFindHighlight(h.controller, ['abcde'], null, { block: 0, start: 1, end: 3 });

    assert.equal(h.ranges.length, 1, '一个文本节点里的区间 → 一条 Range');
    assert.equal(h.ranges[0]?.start?.node, target, '起点指着**那个**文本节点');
    assert.equal(h.ranges[0]?.start?.offset, 1);
    assert.equal(h.ranges[0]?.end?.offset, 3, '终点是**不含**的那个下标');

    assert.deepEqual(h.registryLog, [`delete ${FIND_HIGHLIGHT_NAME}`, `set ${FIND_HIGHLIGHT_NAME}`]);
    assert.equal(h.setCalls[0]?.name, FIND_HIGHLIGHT_NAME);
    assert.deepEqual(
      h.setCalls[0]?.highlight.ranges,
      h.ranges,
      '注册进去的 `Highlight` 拿到的正是那几条 Range',
    );
  } finally {
    api.restore();
  }
});

test('⚠️ 逐字成功时**不写**整块属性（属性缺席就是"精确画上了"）', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const block = el(h.fake, 'p', t(h.fake, 'abcde'));
    h.blocks.set(0, block);

    paintFindHighlight(h.controller, ['abcde'], null, { block: 0, start: 0, end: 2 });

    assert.equal(block.attrs[FIND_CURRENT_ATTR], undefined);
  } finally {
    api.restore();
  }
});

test('⚠️ 跨节点：命中跨行内标记边界时建**两条** Range', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const before = t(h.fake, '前');
    const after = t(h.fake, '粗');
    h.blocks.set(0, el(h.fake, 'p', before, el(h.fake, 'strong', after)));

    paintFindHighlight(h.controller, ['前粗'], null, { block: 0, start: 0, end: 2 });

    assert.equal(h.ranges.length, 2);
    assert.deepEqual(
      h.ranges.map((range) => [range.start?.node, range.start?.offset, range.end?.offset]),
      [
        [before, 0, 1],
        [after, 0, 1],
      ],
    );
  } finally {
    api.restore();
  }
});

// ---------------------------------------------------------------------------
// 降级：留痕，不静默
// ---------------------------------------------------------------------------

test('⚠️ 找不到块文字时**整块降级**，而属性值就是降级的原因', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const block = el(h.fake, 'p', t(h.fake, '前'), t(h.fake, '后'));
    h.blocks.set(0, block);

    // 块级公式那种：DOM 里根本没有那段文字。
    paintFindHighlight(h.controller, ['x^2'], null, { block: 0, start: 0, end: 3 });

    assert.equal(block.attrs[FIND_CURRENT_ATTR], 'missing', '原因要写在属性上，devtools 里一眼可见');
    assert.equal(h.ranges.length, 0, '降级时一条 Range 都不建');
    assert.deepEqual(
      h.registryLog,
      [`delete ${FIND_HIGHLIGHT_NAME}`],
      '降级时注册表里不该留下任何东西',
    );
  } finally {
    api.restore();
  }
});

test('⚠️ 环境没有 `CSS.highlights` 时也降级 —— 而且理由是 `no-api`', () => {
  // 这一条同时是**真实路径**：macOS 的旧 WKWebView 就是这种环境。
  //
  // ⚠️ 两样都**显式摘掉**，而不是"裸 Node 里本来就没有"：依赖运行时的用例会在
  // 环境变好（哪天 Node 补上了 `CSS`）时静默变味 —— 那时它测的不再是降级路径，
  // 却照样绿。`stubGlobal(name, undefined)` 的语义就是"这个全局不存在"。
  const h = harness();
  const noCss = stubGlobal('CSS', undefined);
  const noHighlight = stubGlobal('Highlight', undefined);
  try {
    const block = el(h.fake, 'p', t(h.fake, 'abcde'));
    h.blocks.set(0, block);

    paintFindHighlight(h.controller, ['abcde'], null, { block: 0, start: 0, end: 2 });

    assert.equal(block.attrs[FIND_CURRENT_ATTR], 'no-api');
    assert.equal(h.ranges.length, 0, '连 Range 都不该建（建了也没人接）');
  } finally {
    noHighlight.restore();
    noCss.restore();
  }
});

// ---------------------------------------------------------------------------
// 擦：换一处、块不在窗口、什么都不画
// ---------------------------------------------------------------------------

test('⚠️ 换到下一处时，**上一个块上的标记必须被擦掉**', () => {
  // 不擦的症状：屏幕上同时亮着两处，而用户以为自己只选中了一处。
  const h = harness();
  const api = h.stubApi();
  try {
    const first = el(h.fake, 'p', t(h.fake, '前'));
    const second = el(h.fake, 'p', t(h.fake, '后'));
    h.blocks.set(0, first);
    h.blocks.set(1, second);

    // 先在第一处整块降级（找不到文字），于是它身上带着属性。
    paintFindHighlight(h.controller, ['找不到'], null, { block: 0, start: 0, end: 1 });
    assert.equal(first.attrs[FIND_CURRENT_ATTR], 'missing', '前置：第一处亮着');

    paintFindHighlight(
      h.controller,
      ['找不到', '后'],
      { block: 0, start: 0, end: 1 },
      { block: 1, start: 0, end: 1 },
    );

    assert.equal(first.attrs[FIND_CURRENT_ATTR], undefined, '上一个块上的标记必须没了');
    assert.equal(second.attrs[FIND_CURRENT_ATTR], undefined, '这一处是逐字画的，不挂属性');
    assert.equal(h.ranges.length, 1, '第二处精确画上了');
  } finally {
    api.restore();
  }
});

test('⚠️ 命中块**不在窗口里**：什么都不画，但 `previous` 照样擦', () => {
  // 虚拟化只挂窗口附近那几块 —— "命中块此刻不在 DOM 里"是**常态，不是异常**。
  // 擦那一半漏了的话，旧标记会在那一块滚回来时还挂在新节点上……
  // 而实际上它挂在**被丢掉的那个旧节点**上，所以更要紧的是**注册表要清干净**。
  const h = harness();
  const api = h.stubApi();
  try {
    const visible = el(h.fake, 'p', t(h.fake, '看得见'));
    h.blocks.set(0, visible);

    paintFindHighlight(h.controller, ['看不见'], null, { block: 9, start: 0, end: 3 });

    assert.equal(visible.attrs[FIND_CURRENT_ATTR], undefined, '窗口外的块不该影响到在窗口里的');
    assert.deepEqual(h.registryLog, [`delete ${FIND_HIGHLIGHT_NAME}`], '注册表照样清一次');
    assert.equal(h.ranges.length, 0);
  } finally {
    api.restore();
  }
});

test('⚠️ `current` 是 `null`（关栏 / 查不到）：把上一次画的整个擦掉', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const block = el(h.fake, 'p', t(h.fake, '前'));
    h.blocks.set(0, block);

    paintFindHighlight(h.controller, ['找不到'], null, { block: 0, start: 0, end: 1 });
    assert.equal(block.attrs[FIND_CURRENT_ATTR], 'missing', '前置：先亮着');

    h.registryLog.length = 0;
    paintFindHighlight(h.controller, ['找不到'], { block: 0, start: 0, end: 1 }, null);

    assert.equal(block.attrs[FIND_CURRENT_ATTR], undefined);
    assert.deepEqual(h.registryLog, [`delete ${FIND_HIGHLIGHT_NAME}`]);
  } finally {
    api.restore();
  }
});

test('从没画过时也能安全地"画一次空"（幂等，可以每帧调）', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    // 三个空组合都该安静地什么都不做。
    paintFindHighlight(h.controller, [], null, null);
    paintFindHighlight(h.controller, [], null, { block: 0, start: 0, end: 1 });
    paintFindHighlight(h.controller, [], { block: 0, start: 0, end: 1 }, null);

    assert.equal(h.ranges.length, 0);
    assert.deepEqual(
      h.registryLog,
      [`delete ${FIND_HIGHLIGHT_NAME}`, `delete ${FIND_HIGHLIGHT_NAME}`, `delete ${FIND_HIGHLIGHT_NAME}`],
    );
  } finally {
    api.restore();
  }
});

test('⚠️ 块号落在 `blockTexts` 之外（上一份文档留下的）：降级成 `empty`，不抛', () => {
  const h = harness();
  const api = h.stubApi();
  try {
    const block = el(h.fake, 'p', t(h.fake, '新文档的内容'));
    h.blocks.set(0, block);

    // `blockTexts` 是空的（正文刚重解析过、块号还是上一版的）—— 查不到就传空串，
    // 于是判据把它归成 `empty`。⚠️ 这一支**不许抛**：高亮是纯装饰。
    paintFindHighlight(h.controller, [], null, { block: 0, start: 0, end: 3 });

    assert.equal(block.attrs[FIND_CURRENT_ATTR], 'empty');
    assert.equal(h.ranges.length, 0);
  } finally {
    api.restore();
  }
});
