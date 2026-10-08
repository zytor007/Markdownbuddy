/**
 * 导出报告人话层的判据（P1-06）。
 *
 * ## 这一层守什么
 *
 * 1. **穷尽**：md-export 的每个 `DegradedKind`、每个 `MissingAsset.reason`、
 *    每个 `MissingAsset.where` 都必须能查到**非空**的三行文案 —— 漏一个是
 *    "界面上显示一串键名"，不报错。
 * 2. **不泄漏内部字段**：用户看到的三行里不许出现 `kind:` / `detail` /
 *    `where` / `reason` 或那四个 reason 的字面值 —— 它们只准出现在 `technicals`。
 *    ⚠️ 反向的判据同时在：`technicals` 里那些字段**必须还在**（换层 ≠ 删掉）。
 * 3. **合并与排序**：同档同三句话的条目合并成一组、`technicals` 逐条保序；
 *    组按 `failed` → `degraded` → `skipped` 排，同档内保序。
 * 4. **`css` 判跳过、`body` 判失败**：`missing` 不等于"出错了"（md-export 的
 *    `html.ts` 文件头）。这条判据按**字面值**写死，不走任何算出来的表。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEGRADED_KINDS, type DegradedKind, type MissingAsset } from '@markdownbuddy/md-export';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { EN_US } from '../locales/en-US.ts';
import { formatMessage } from '../locales/message.ts';
import { ZH_CN } from '../locales/zh-CN.ts';
import { exportReportGroups, reportCountMessage, severityLabel } from './report.ts';

const REASONS = ['no-resolver', 'not-found', 'not-data-uri', 'import'] as const;
const WHERES = ['css', 'body'] as const;

function degradedOf(kind: DegradedKind, n = 0): { kind: DegradedKind; detail: string } {
  return { kind, detail: `第 ${String(n)} 处的说明 ${kind}` };
}

function missingOf(reason: MissingAsset['reason'], where: MissingAsset['where']): MissingAsset {
  return { src: `assets/${reason}-${where}.png`, where, reason };
}

/**
 * 内部字段的**泄漏探针**。
 *
 * 列的是 md-export 那边诊断对象的**字段名与取值字面量** —— 它们可以出现在
 * `technicals` 里，但绝不许出现在给用户看的三行里。
 * ⚠️ `@import` **不**在名单里：它是用户自己写在文档里的 CSS 语法，
 * 结果那一行要说清"是哪一种引用没内联"，绕不开它。
 */
const INTERNAL_TOKENS = [
  'no-resolver',
  'not-data-uri',
  'not-found',
  'kind:',
  'detail',
  'where:',
  'reason:',
  'undefined',
  'report.',
];

function leaksIn(text: string): readonly string[] {
  return INTERNAL_TOKENS.filter((token) => text.includes(token));
}

/** 一条 `Message` 在两份语言表里渲染出来的字（两份都要，缺一份就等于漏翻）。 */
function rendered(message: { key: string; params: Readonly<Record<string, string>> }): readonly string[] {
  return [ZH_CN, EN_US].map((table) => {
    const template = table[message.key as keyof typeof table];
    assert.equal(typeof template, 'string', `语言表里查不到 ${message.key}`);
    return formatMessage(template, message.params);
  });
}

test('夹具自检：`DEGRADED_KINDS` 不是空的，而且探针真的抓得住泄漏', () => {
  // 少了这一条，下面那些"每个种类都有文案"的断言在**数组被掏空**时也会过。
  assert.ok(DEGRADED_KINDS.length >= 5, `只登记了 ${String(DEGRADED_KINDS.length)} 个种类`);
  assert.ok(DEGRADED_KINDS.includes('math'), '种类的名字变了？');
  assert.ok(DEGRADED_KINDS.includes('unreferenced-footnote'), '长名字那一条没了？');
  // ⚠️ 探针自检：它必须对一条**已知会泄漏**的文本报出东西来。没有这一条，
  // `assert.deepEqual(leaksIn(x), [])` 在探针整个失效（比如名单被清空）时恒真。
  assert.deepEqual(leaksIn('body: not-found'), ['not-found']);
  assert.ok(leaksIn('kind: math').includes('kind:'));
  assert.deepEqual(leaksIn('这一处显示为公式原文，不会被静默删掉。'), []);
});

test('⚠️ 每个降级种类都能查到非空的三行，且三行里不出现内部字段', () => {
  for (const kind of DEGRADED_KINDS) {
    const groups = exportReportGroups([degradedOf(kind)], []);
    assert.equal(groups.length, 1, `${kind}：一条降级应当只出一组`);
    const group = groups[0];
    assert.ok(group !== undefined);
    assert.equal(group.severity, 'degraded', `${kind}：降级项的严重度必须是 degraded`);

    for (const [name, message] of [['结果', group.result], ['影响', group.impact], ['动作', group.action]] as const) {
      assert.ok(message.key.startsWith('export.report.'), `${kind} 的${name}键跑出导出报告那一组了：${message.key}`);
      for (const text of rendered(message)) {
        assert.ok(text.trim().length > 0, `${kind} 的${name}是空的`);
        assert.deepEqual(leaksIn(text), [], `${kind} 的${name}把内部字段漏出来了：${text}`);
      }
    }
  }
});

test('⚠️ 每个 reason × 每个 where 都查得到；`css` 判跳过、`body` 判失败（按字面值写死）', () => {
  for (const reason of REASONS) {
    for (const where of WHERES) {
      const groups = exportReportGroups([], [missingOf(reason, where)]);
      assert.equal(groups.length, 1, `${reason}/${where}：一条缺失应当只出一组`);
      const group = groups[0];
      assert.ok(group !== undefined);

      // 严重度只由 `where` 决定 —— 两条都按**字面值**钉住，不经任何中间表。
      assert.equal(group.severity, where === 'css' ? 'skipped' : 'failed', `${reason}/${where} 的严重度`);

      for (const [name, message] of [['结果', group.result], ['影响', group.impact], ['动作', group.action]] as const) {
        for (const text of rendered(message)) {
          assert.ok(text.trim().length > 0, `${reason}/${where} 的${name}是空的`);
          assert.deepEqual(leaksIn(text), [], `${reason}/${where} 的${name}漏了内部字段：${text}`);
        }
      }
    }
  }
});

test('结果按 `reason` 分、影响按 `where` 分（两者不许互相顶掉）', () => {
  const bodies = REASONS.map((reason) => missingOf(reason, 'body'));
  const groups = exportReportGroups([], bodies);

  // 四个 reason 四条不同的话 ⇒ 四条互不相同的**结果**键。
  assert.equal(groups.length, REASONS.length, '四个 reason 的结果应当各不相同');
  assert.equal(new Set(groups.map((group) => group.result.key)).size, REASONS.length);

  // 换成 `css`：结果键一模一样（还是那四条），但影响键必须整体换掉。
  const cssGroups = exportReportGroups([], REASONS.map((reason) => missingOf(reason, 'css')));
  assert.deepEqual(
    cssGroups.map((group) => group.result.key).sort(),
    groups.map((group) => group.result.key).sort(),
    '结果只跟 reason 有关',
  );
  assert.equal(new Set(cssGroups.map((group) => group.impact.key)).size, 1, 'css 那一档只有一句话');
  assert.notEqual(cssGroups[0]?.impact.key, groups[0]?.impact.key, 'css 与 body 的影响必须不是同一句');
});

test('⚠️ 同档同三句话的条目合并成一组，`technicals` 逐条保序且原样', () => {
  const groups = exportReportGroups(
    [degradedOf('math', 1), degradedOf('html', 1), degradedOf('math', 2)],
    [],
  );
  // math 两条合并、html 一条自成一组 —— 共两组。
  assert.equal(groups.length, 2);
  const math = groups.find((group) => group.technicals.every((line) => line.includes('math')));
  assert.ok(math !== undefined, '找不到 math 那一组');
  assert.deepEqual(math.technicals, ['math: 第 1 处的说明 math', 'math: 第 2 处的说明 math']);
  // ⚠️ 反向：技术详情**必须原样带着内部字段**（换层 ≠ 删掉）。
  assert.match(math.technicals[0] ?? '', /^math: /);
});

test('⚠️ 合并键含四要素：结果一样但 where 不同**不**合并', () => {
  const byBody = exportReportGroups([], [missingOf('not-found', 'body'), missingOf('not-found', 'css')]);
  assert.equal(byBody.length, 2, 'css 与 body 的影响不同 ⇒ 不许合并成一组');
  assert.deepEqual(
    byBody.map((group) => group.severity),
    ['failed', 'skipped'],
    '失败那一条要排在跳过前面',
  );

  // 同一个 where 同一个 reason 的两条**要**合并。
  const same = exportReportGroups([], [missingOf('not-found', 'body'), missingOf('not-found', 'body')]);
  assert.equal(same.length, 1);
  assert.equal(same[0]?.technicals.length, 2);
  assert.deepEqual(same[0]?.technicals, [
    'assets/not-found-body.png (body: not-found)',
    'assets/not-found-body.png (body: not-found)',
  ]);
});

test('组按 failed → degraded → skipped 排，同档内保序', () => {
  const groups = exportReportGroups(
    [degradedOf('math', 1), degradedOf('graph', 1)],
    [missingOf('not-found', 'body'), missingOf('not-data-uri', 'css')],
  );
  assert.deepEqual(
    groups.map((group) => group.severity),
    ['failed', 'degraded', 'degraded', 'skipped'],
  );
  // 同档内保持输入顺序（降级那两条谁先来谁在前）。
  assert.deepEqual(
    groups.slice(1, 3).map((group) => group.technicals[0]),
    ['math: 第 1 处的说明 math', 'graph: 第 1 处的说明 graph'],
  );
});

test('三档徽标两两不同，且都落在导出报告那一组里', () => {
  const keys = (['failed', 'degraded', 'skipped'] as const).map((severity) => severityLabel(severity).key);
  assert.equal(new Set(keys).size, 3, '三档不许共用一条键');
  for (const key of keys) {
    assert.ok(key.startsWith('export.report.severity.'), `徽标键不在报告那一组：${key}`);
  }
  for (const severity of ['failed', 'degraded', 'skipped'] as const) {
    const [zh, en] = rendered(severityLabel(severity));
    assert.ok((zh ?? '').trim().length > 0 && (en ?? '').trim().length > 0, `${severity} 的徽标是空的`);
  }
});

test('`reportCountMessage`：数字进占位符，两份表都替换得上', () => {
  const message = reportCountMessage(40);
  assert.deepEqual(message, { key: 'export.report.count', params: { count: '40' } });
  assert.deepEqual(rendered(message), ['共 40 处', '40 places']);
});

test('空输入交回空数组（不是 `undefined`，也不是一组空报告）', () => {
  const groups = exportReportGroups([], []);
  assert.deepEqual(groups, []);
  assert.ok(Array.isArray(groups));
});

test('`severityLabel` 的键就是登记表里那三条（没有另写一份字符串）', () => {
  assert.equal(severityLabel('failed').key, MESSAGE_KEYS.exportReportSeverityFailed);
  assert.equal(severityLabel('degraded').key, MESSAGE_KEYS.exportReportSeverityDegraded);
  assert.equal(severityLabel('skipped').key, MESSAGE_KEYS.exportReportSeveritySkipped);
});
