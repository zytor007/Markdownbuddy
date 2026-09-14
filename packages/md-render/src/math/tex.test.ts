/**
 * 公式契约层（`math/tex.ts`）的测试。
 *
 * ## 这一层测什么、不测什么
 *
 * `tex.ts` 是**纯数据**：一条有序渲染器链 + 一套降级规则。它不认识 KaTeX，
 * 也不认识 markdown-it。所以这里的渲染器**全部是替身** —— 恰好是好事：
 * 契约层的失效（顺序搞反、失败没接住、降级结果把源码丢了）都与库无关，
 * 用替身才能把它们一条条单独摆出来。
 *
 * 真 KaTeX 的行为在 `katex.test.ts` 里用真库跑。
 *
 * ## 三条"只是声明过"的性质，在这里变成可执行断言
 *
 * 1. **`degraded === (html === null)`** —— `tex.ts` 的 `MathResult` 注释里
 *    写了"两者必须一致"，但写下来不等于有人核对。有一条测试遍历成功 /
 *    失败 / 空注册表三条路径逐一比对。
 * 2. **`source` 在降级时仍是输入的源码** —— §3 T4 的验收原话是"解析失败时
 *    降级为可读源码而不是空白"，界面拿 `source` 当兜底文本。它一旦丢了，
 *    这条验收就没有实现，而页面上只是"公式不见了"。
 * 3. **`failures` 为空不等于成功** —— "一个渲染器都没注册"（链路还没接）
 *    与"全链失败"（真的试过）都返回 `html: null`，只有 `failures.length`
 *    能区分。这个区分太容易在实现里丢掉，所以两种情形都钉住。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkMathHtml,
  createMathRegistry,
  MathRegistryError,
  type MathRenderer,
} from './tex.ts';

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

/** 一个永远成功的渲染器。 */
function ok(html: string): MathRenderer {
  return () => html;
}

/** 一个永远抛错的渲染器。 */
function boom(message: string): MathRenderer {
  return () => {
    throw new Error(message);
  };
}

/**
 * 一个"忘了 return"的渲染器。
 *
 * 这不是假想的失误：`(request) => { … }` 少写一个 `return` 时，每个公式都会
 * 渲染成**空白**，而页面上看起来只是"这段公式没显示"。`checkMathHtml`
 * 的两条契约级校验正是为它准备的。
 */
function forgotReturn(): string {
  return undefined as unknown as string;
}

/** 一个返回数字的渲染器（类型说谎，运行时才会暴露）。 */
function returnsNumber(): string {
  return 42 as unknown as string;
}

/** 一个返回空白字符串的渲染器。 */
function returnsBlank(): MathRenderer {
  return () => '   ';
}

// ---------------------------------------------------------------------------
// checkMathHtml：契约级校验
// ---------------------------------------------------------------------------

test('checkMathHtml：只看"非字符串"与"空白"，不管形态', () => {
  assert.deepEqual(checkMathHtml('<b>x</b>'), { ok: true, html: '<b>x</b>' });

  // 形态**不**在契约层判 —— 那是"什么算合法输出"，是那个库的知识，
  // 摆在这里就成了一份迟早过期的手抄本（`KATEX_OUTPUT_MARKER` 在适配器里）。
  assert.deepEqual(checkMathHtml('随便一段文字，根本不是 HTML'), {
    ok: true,
    html: '随便一段文字，根本不是 HTML',
  });
});

test('checkMathHtml：非字符串一律挡下，且原因里说清拿到了什么类型', () => {
  const bad: readonly unknown[] = [undefined, null, 42, {}, [], true];

  for (const value of bad) {
    const got = checkMathHtml(value);
    assert.equal(got.ok, false, `${String(value)} 不该通过`);
    if (!got.ok) {
      assert.match(got.reason, /没返回字符串/);
      // 原因里带类型，"拿到了什么"是排查的第一手信息
      assert.ok(got.reason.includes(typeof value), got.reason);
    }
  }
});

test('checkMathHtml：空白字符串挡下（空串 / 纯空格 / 纯换行都算）', () => {
  for (const blank of ['', ' ', '\t', '\n', '  \n\t ']) {
    const got = checkMathHtml(blank);
    assert.equal(got.ok, false, `${JSON.stringify(blank)} 不该通过`);
    if (!got.ok) {
      assert.match(got.reason, /空白/);
    }
  }
});

// ---------------------------------------------------------------------------
// 注册表：注册与记账
// ---------------------------------------------------------------------------

test('注册表：空表可建；names 按注册顺序；has 认名字', () => {
  const empty = createMathRegistry();
  assert.deepEqual(empty.names(), []);
  assert.equal(empty.has('katex'), false);

  const registry = createMathRegistry([
    ['katex', ok('<i>k</i>')],
    ['mathjax', ok('<i>m</i>')],
  ]);
  assert.deepEqual(registry.names(), ['katex', 'mathjax'], '顺序即优先级，不能被排序');
  assert.equal(registry.has('mathjax'), true);
  assert.equal(registry.has('katex'), true);

  registry.register('tectonic', ok('<i>t</i>'));
  assert.deepEqual(registry.names(), ['katex', 'mathjax', 'tectonic'], 'register 追加在末尾');
});

test('names() 返回的是快照 —— 调用方改它不影响注册表', () => {
  const registry = createMathRegistry([['a', ok('<a>')]]);

  const snapshot = registry.names() as string[];
  snapshot.push('b');
  snapshot[0] = 'mutated';

  assert.deepEqual(registry.names(), ['a'], '内部状态不该被外部数组别名改到');
});

// ---------------------------------------------------------------------------
// 有序链：第一个成功者胜
// ---------------------------------------------------------------------------

test('有序链：第一个成功的胜出，之前的失败原因全部留在 failures 里', () => {
  const registry = createMathRegistry([
    ['broken', boom('宏包不支持')],
    ['blank', returnsBlank()],
    ['good', ok('<span class="katex">x</span>')],
    ['never', boom('永远轮不到')],
  ]);

  const result = registry.render('x');

  assert.equal(result.html, '<span class="katex">x</span>');
  assert.equal(result.renderer, 'good');
  assert.equal(result.degraded, false);

  assert.equal(result.failures.length, 2, '只有 good 之前那两个被试过');
  assert.equal(result.failures[0]?.renderer, 'broken');
  assert.match(result.failures[0]?.reason ?? '', /renderer-threw: 宏包不支持/);
  assert.equal(result.failures[1]?.renderer, 'blank');
  assert.match(result.failures[1]?.reason ?? '', /空白/);
});

test('顺序即优先级：两个都能渲染时，先注册的赢（不是"最后一个"也不是"最快的"）', () => {
  const registry = createMathRegistry([
    ['first', ok('<b>1</b>')],
    ['second', ok('<b>2</b>')],
  ]);

  const result = registry.render('x');

  assert.equal(result.html, '<b>1</b>');
  assert.equal(result.renderer, 'first');
  assert.deepEqual(result.failures, [], '先注册的赢了 ⇒ 后面那个根本没被调用 ⇒ 没有失败记录');
});

test('失败要抛错 vs 返回空白：两种都被记下，但只有抛错带得住"为什么"', () => {
  const registry = createMathRegistry([['thrower', boom('表达式里有个没闭合的括号')]]);
  const thrown = registry.render('x');
  assert.match(thrown.failures[0]?.reason ?? '', /renderer-threw: 表达式里有个没闭合的括号/);

  const blanked = createMathRegistry([['blank', returnsBlank()]]).render('x');
  assert.doesNotMatch(blanked.failures[0]?.reason ?? '', /renderer-threw/, '空白不是"抛错"，别给它套抛错的前缀');
  assert.match(blanked.failures[0]?.reason ?? '', /空白/);
});

test('render 永不抛 —— 渲染器抛出的任何东西都被接住', () => {
  const throwString: MathRenderer = () => {
    throw 'just a string';
  };
  const throwNumber: MathRenderer = () => {
    throw 42;
  };
  const throwPlainObject: MathRenderer = () => {
    throw { code: 'ENOENT' };
  };

  const registry = createMathRegistry([
    ['str', throwString],
    ['num', throwNumber],
    ['obj', throwPlainObject],
  ]);

  const result = registry.render('x');

  assert.equal(result.degraded, true);
  assert.equal(result.failures.length, 3);
  assert.match(result.failures[0]?.reason ?? '', /renderer-threw: just a string/);
  assert.match(result.failures[1]?.reason ?? '', /renderer-threw: 42/);
  assert.match(result.failures[2]?.reason ?? '', /renderer-threw: \[object Object\]/);
});

test('忘了 return（undefined）与返回数字：都归到"没返回字符串"这一类', () => {
  const registry = createMathRegistry([
    ['forgot', forgotReturn as unknown as MathRenderer],
    ['number', returnsNumber as unknown as MathRenderer],
    ['good', ok('<i>x</i>')],
  ]);

  const result = registry.render('x');

  assert.equal(result.renderer, 'good', '两个坏渲染器之后仍该轮到好的那个');
  assert.equal(result.failures.length, 2);
  assert.match(result.failures[0]?.reason ?? '', /拿到 undefined/);
  assert.match(result.failures[1]?.reason ?? '', /拿到 number/);
});

// ---------------------------------------------------------------------------
// 降级：全链失败时返回"能读的源码"
// ---------------------------------------------------------------------------

test('全链失败：返回带源码的降级结果，而不是抛错、也不是空白', () => {
  const registry = createMathRegistry([['broken', boom('坏了')]]);

  const result = registry.render('\\frac{1}{');

  assert.equal(result.html, null);
  assert.equal(result.renderer, null);
  assert.equal(result.degraded, true);
  assert.equal(result.source, '\\frac{1}{', '界面拿它当兜底文本 —— 丢了这条，"降级为可读源码"就没实现');
  assert.equal(result.failures.length, 1);
});

test('空注册表与全链失败**都是降级**，但靠 failures 区分（一个是没接链路，一个是真的试过）', () => {
  const notWired = createMathRegistry().render('x');
  assert.equal(notWired.html, null);
  assert.equal(notWired.renderer, null);
  assert.equal(notWired.degraded, true);
  assert.deepEqual(notWired.failures, [], '一个渲染器都没注册 ⇒ 没有失败记录');

  const allFailed = createMathRegistry([['broken', boom('坏了')]]).render('x');
  assert.equal(allFailed.html, null);
  assert.equal(allFailed.renderer, null);
  assert.equal(allFailed.degraded, true);
  assert.equal(allFailed.failures.length, 1, '试过了 ⇒ 有失败记录');
});

test('degraded 恒等于 html === null，且 renderer 与 html 同时有值 / 同时为 null', () => {
  const cases: ReadonlyArray<readonly [string, ReturnType<ReturnType<typeof createMathRegistry>['render']>]> = [
    ['空注册表', createMathRegistry().render('x')],
    ['全链失败', createMathRegistry([['broken', boom('a')]]).render('x')],
    [
      '先失败后成功',
      createMathRegistry([
        ['broken', boom('a')],
        ['good', ok('<i>x</i>')],
      ]).render('x'),
    ],
    ['一次成功', createMathRegistry([['good', ok('<i>x</i>')]]).render('x')],
  ];

  for (const [label, result] of cases) {
    assert.equal(result.degraded, result.html === null, `degraded 与 html === null 分叉了（${label}）`);
    assert.equal(
      result.renderer === null,
      result.html === null,
      `renderer 与 html 必须同时有值 / 同时为 null（${label}）`,
    );
    if (result.renderer !== null) {
      assert.equal(
        result.failures.some((failure) => failure.renderer === result.renderer),
        false,
        `成功渲染的那一个不该同时出现在 failures 里（${label}）`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 透传与隔离
// ---------------------------------------------------------------------------

test('source 原样透传；displayMode 传给渲染器并由结果带回', () => {
  const seen: Array<{ source: string; displayMode: boolean }> = [];
  const spy: MathRenderer = (request) => {
    seen.push({ source: request.source, displayMode: request.displayMode });
    return '<i>x</i>';
  };

  const registry = createMathRegistry([['spy', spy]]);
  const inline = registry.render('a + b');
  const display = registry.render('a + b', { displayMode: true });

  assert.deepEqual(seen, [
    { source: 'a + b', displayMode: false },
    { source: 'a + b', displayMode: true },
  ]);
  assert.equal(inline.displayMode, false);
  assert.equal(display.displayMode, true);
  assert.equal(inline.source, 'a + b');
  assert.equal(display.source, 'a + b');
});

test('不传 options 就是行内（displayMode 默认 false，不靠"undefined 恰好 falsy"）', () => {
  const seen: boolean[] = [];
  const registry = createMathRegistry([
    [
      'spy',
      (request) => {
        seen.push(request.displayMode);
        return '<i>x</i>';
      },
    ],
  ]);

  registry.render('x');
  registry.render('x', {});
  registry.render('x', { displayMode: false });

  assert.deepEqual(seen, [false, false, false]);
});

test('displayMode 只在**真的是 true** 时才算显示模式（非布尔值一律挡在入口）', () => {
  // `options.displayMode === true` 是严格判断。写成 truthy 判断的话，
  // `1` / `'true'` / `{}` 都会开显示模式 —— 症状是"某些公式莫名其妙变成块级"，
  // 而且只在调用方传了非布尔值时出现。
  // （项目在别处也守这条：`Math.min(1, Math.max(0, NaN))` 还是 NaN，
  // 所以非有限值 / 非布尔值一律在入口挡掉，不靠下 —— 也不靠上。）
  const seen: boolean[] = [];
  const registry = createMathRegistry([
    [
      'spy',
      (request) => {
        seen.push(request.displayMode);
        return '<i>x</i>';
      },
    ],
  ]);

  for (const value of [1, 'yes', 'true', {}, [], '']) {
    registry.render('x', { displayMode: value as unknown as boolean });
  }

  assert.deepEqual(seen, [false, false, false, false, false, false], '只有字面量 true 才算显示模式');
});

test('降级时 source 仍是输入的源码（不是空串、不是 undefined、不是 HTML）', () => {
  const registry = createMathRegistry([['broken', boom('坏了')]]);

  const result = registry.render('E = mc^2', { displayMode: true });

  assert.equal(result.source, 'E = mc^2');
  assert.equal(result.displayMode, true);
  assert.equal(result.html, null);
});

test('跨调用不泄漏：每次 render 的 failures 是新的，上一次的失败不污染下一次', () => {
  let shouldFail = true;
  const flaky: MathRenderer = () => {
    if (shouldFail) {
      throw new Error('这次坏了');
    }
    return '<i>ok</i>';
  };

  const registry = createMathRegistry([['flaky', flaky]]);

  const first = registry.render('x');
  assert.equal(first.degraded, true);
  assert.equal(first.failures.length, 1);

  shouldFail = false;
  const second = registry.render('x');
  assert.equal(second.degraded, false);
  assert.deepEqual(second.failures, [], '上一次的原因不该出现在这一次里');
  assert.equal(second.html, '<i>ok</i>');

  // 第一次拿到的那个结果也不该被后续渲染改写（它是普通对象，不是活视图）
  assert.equal(first.failures.length, 1);
  assert.equal(first.degraded, true);
});

// ---------------------------------------------------------------------------
// register 的守卫
// ---------------------------------------------------------------------------

test('register：空名字、全空白名字、非函数都当场抛 MathRegistryError', () => {
  const registry = createMathRegistry();

  assert.throws(() => registry.register('', ok('<i>x</i>')), MathRegistryError);
  assert.throws(() => registry.register('   ', ok('<i>x</i>')), MathRegistryError);
  assert.throws(() => registry.register('bad', 42 as unknown as MathRenderer), MathRegistryError);
  assert.throws(() => registry.register('bad', null as unknown as MathRenderer), MathRegistryError);

  assert.deepEqual(registry.names(), [], '被拒的注册不该留下痕迹');
});

test('register：重名当场抛，而且**原来那个渲染器必须还在**', () => {
  const registry = createMathRegistry([['katex', ok('<b>1</b>')]]);

  assert.throws(() => registry.register('katex', ok('<b>2</b>')), MathRegistryError);

  // ⚠️ 这条是关键：防静默覆盖的实现很容易顺手把原来那个删掉，
  // 于是"防止覆盖"变成了"静默删除"，比原来更糟。
  const result = registry.render('x');
  assert.equal(result.html, '<b>1</b>');
  assert.equal(result.renderer, 'katex');
});

test('MathRegistryError 的 name 是它自己，便于调用方按类型区分', () => {
  const registry = createMathRegistry();

  try {
    registry.register('katex', ok('a'));
    registry.register('katex', ok('b'));
    assert.fail('重名注册该抛错');
  } catch (error) {
    assert.ok(error instanceof MathRegistryError);
    assert.equal((error as Error).name, 'MathRegistryError');
    assert.ok((error as Error).message.includes('katex'), '消息里该有重名者的名字');
  }
});

test('构造时的初始 entries 走同一条守卫（重名当场抛）', () => {
  assert.throws(
    () =>
      createMathRegistry([
        ['dup', ok('a')],
        ['dup', ok('b')],
      ]),
    /已经注册过/,
  );
});
