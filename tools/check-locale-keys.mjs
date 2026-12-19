#!/usr/bin/env node
/**
 * 语言表门禁 —— 把"两份表的键集合一样、占位符也一样"这条规矩变成一条**跑得起来**的判据。
 *
 *     node tools/check-locale-keys.mjs
 *
 * ## 为什么要有它
 *
 * 两张表的类型都是 `Record<MessageKey | GraphNoteKey, string>`，所以"少一个键"在
 * `pnpm check` 那一步就是编译错 —— 那一条比这里更早、也更硬。这个门禁守的是
 * **类型守不住的那三件事**：
 *
 * 1. **有人用 `as` 绕过**：`{...} as Record<...>` 一句话就能把缺的键糊过去，而屏幕上
 *    的症状是**出现键名**（`code.fold.more` 这样一串）—— 看得见、能 grep，但不报错。
 * 2. **多余键没人用**：多写一个键不会红，只是永远查不到 —— 它会让"这份表覆盖了多少"
 *    这件事悄悄失真（工作约定 19：共几处要由脚本复算）。
 * 3. **占位符名字两边写岔**：中文表写 `{count}`、英文表写 `{n}`。替换用的是**键里那个名字**，
 *    所以英文表那一处替换不上，屏幕上**直接露出 `{count}`** —— 同样不报错。
 *
 * ## 判据只认两件东西（其余一概不管）
 *
 * * **键集合**：以渲染核心的两张登记表（`MESSAGE_KEYS` + `GRAPH_NOTE_KEYS`）为真源，
 *   逐张表比**双向**：缺的、多的都算问题。
 * * **占位符集合**：同一条键在所有表里的 `{名字}` 集合必须完全相同。
 *
 * ⚠️ 它**不**管"文案翻得好不好"（那要人眼），也不管"值是不是空的"（那条在
 * `apps/desktop/src/locales/locales.test.ts` 里，两边各司其职）。
 *
 * ## 表从哪来
 *
 * 从 `locales/i18n.ts` 的 `LOCALES` 注册表读 —— **新加一门语言 = 在那张表里加一行**，
 * 这个门禁自动把它纳进来。写成"只扫 zh-CN 与 en-US 两个文件"的话，第三门语言加进来时
 * 门禁会一声不吭地把它漏掉，而"漏掉"与"全绿"长得一模一样。
 *
 * ## 输出：**问题清单**，不是一个布尔
 *
 * 工作约定 25：判据要能**分开报** —— "会红"与"红在正确那一项上"是两件事。
 * 所以这里收集成一个列表再打印，每条都说清是哪张表、哪个键、缺还是多。
 */

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ⚠️ 这里**按相对路径**取渲染核心的两张登记表，而不是走包名
// `@markdownbuddy/md-render`：pnpm 的工作区只在**各自包的** `node_modules` 下建软链，
// 仓库根目录没有它 —— 而 `tools/` 跑在根上，包名解析不到。
// 两张语言表**可以**用包名（它们在 `apps/desktop` 里，那里解析得了），所以那不是分叉，
// 只是"从哪一层看"的差别。真源仍然是这两个文件本身。
import ts from 'typescript';
import { MESSAGE_KEYS } from '../packages/md-render/src/i18n.ts';
import { GRAPH_NOTE_KEYS } from '../packages/md-render/src/graph/fallback.ts';

import { LANGUAGES, LOCALES } from '../apps/desktop/src/locales/i18n.ts';
import { PLACEHOLDER_PATTERN } from '../apps/desktop/src/locales/message.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 渲染核心登记的全部键。
 *
 * ⚠️ 并起来之后要**自己查一遍有没有重复**：两个常量写了同一个串的话，
 * 集合会悄悄少一个成员，于是"两边都缺同一个键"这件事就查不出来了。
 */
export function expectedKeys() {
  const registered = [
    ...Object.entries(MESSAGE_KEYS),
    ...Object.entries(GRAPH_NOTE_KEYS),
  ];
  const keys = new Set();
  const duplicates = [];
  for (const [name, value] of registered) {
    if (keys.has(value)) {
      duplicates.push({ key: value, name });
      continue;
    }
    keys.add(value);
  }
  return { keys, duplicates, count: registered.length };
}

/** 一条模板里的占位符名字（去重、排序）。 */
export function placeholdersOf(template) {
  const found = new Set();
  // `matchAll` 要求 `g`；每调用一次都从头来过，所以先复制一份正则的 lastIndex 语义。
  for (const match of template.matchAll(new RegExp(PLACEHOLDER_PATTERN.source, 'g'))) {
    found.add(match[1]);
  }
  return [...found].sort();
}

/**
 * 逐张表比。`tables` 是 `[{ id, table }]`（顺序即报错顺序）。
 *
 * 收集成清单，不做短路 —— 一次跑完能看见全部问题，比"改一个再跑一次"省事得多。
 */
export function compareTables(tables, expected) {
  const problems = [];

  if (tables.length < 2) {
    problems.push({
      kind: 'fixture',
      message: `只登记了 ${String(tables.length)} 张表 —— 少于两张时这个门禁恒真`,
    });
    return problems;
  }

  for (const { id, table } of tables) {
    const actual = new Set(Object.keys(table));

    for (const key of expected) {
      if (!actual.has(key)) {
        problems.push({ kind: 'missing', id, key, message: `${id} 缺这条键` });
      }
    }
    for (const key of actual) {
      if (!expected.has(key)) {
        problems.push({ kind: 'extra', id, key, message: `${id} 多出这条键（没人会查它）` });
      }
    }
  }

  // 占位符：以**第一条**键在每张表里的形态为基准，逐条比。
  for (const key of expected) {
    const perTable = [];
    for (const { id, table } of tables) {
      const template = table[key];
      if (typeof template !== 'string') continue;
      const names = placeholdersOf(template);
      if (key.startsWith('editor.phrase.')) names.push(...(template.match(/\$/g) ?? []));
      if (!template.trim()) problems.push({ kind: 'empty', id, key, message: '空译文' });
      perTable.push({ id, names });
    }
    const [first, ...rest] = perTable;
    if (first === undefined) continue;
    for (const other of rest) {
      if (first.names.join(',') !== other.names.join(',')) {
        problems.push({
          kind: 'placeholder',
          id: other.id,
          key,
          message:
            `${key}：占位符不一样 —— ${first.id} 是 {${first.names.join('} {')}}，` +
            `${other.id} 是 {${other.names.join('} {')}}`,
        });
      }
    }
  }

  return problems;
}

function fail(problems) {
  const lines = problems.map((p) => `  · ${p.message}`);
  throw new Error(`语言表门禁没过（${String(problems.length)} 条）：\n${lines.join('\n')}`);
}

// Object evaluation erases duplicate keys. Resolve the computed names in
// the source first, including aliases expressed as string literals.
export function duplicateKeys(source) {
  const file = ts.createSourceFile('catalog.ts', source, ts.ScriptTarget.Latest);
  const repeated = [];
  const registries = { MESSAGE_KEYS, GRAPH_NOTE_KEYS };
  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const seen = new Set();
      for (const entry of node.properties) {
        if (!ts.isPropertyAssignment(entry)) continue;
        const name = ts.isComputedPropertyName(entry.name) ? entry.name.expression : entry.name;
        const key = ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.expression)
          ? registries[name.expression.text]?.[name.name.text] : name.text;
        if (!key) continue;
        if (seen.has(key)) repeated.push(key);
        seen.add(key);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return repeated;
}

export function main() {
  const { keys, duplicates, count } = expectedKeys();
  const tables = LANGUAGES.map((id) => ({ id, table: LOCALES[id]?.table }));

  const problems = [];
  for (const entry of tables) {
    const source = readFileSync(resolve(REPO_ROOT, 'apps/desktop/src/locales', entry.id + '.ts'), 'utf8');
    for (const key of duplicateKeys(source)) {
      problems.push({ kind: 'duplicate', id: entry.id, key, message: '同一张表重复登记' });
    }
    if (entry.table === undefined) {
      problems.push({ kind: 'fixture', message: `LOCALES 里没有 ${entry.id} 的表` });
    }
  }
  for (const dup of duplicates) {
    problems.push({
      kind: 'fixture',
      message: `登记表里有重复的键值：${dup.key}（${dup.name}）—— 集合会少一个成员`,
    });
  }
  if (keys.size === 0) {
    problems.push({ kind: 'fixture', message: '登记的键是空的 —— 下面那些比对会全部恒真' });
  }

  if (problems.length === 0) {
    problems.push(...compareTables(tables, keys));
  }
  if (problems.length > 0) {
    fail(problems);
  }

  const sample = readFileSync(
    resolve(REPO_ROOT, 'apps/desktop/src/locales/i18n.ts'),
    'utf8',
  ).length;
  console.log(
    `✅ ${String(tables.length)} 张语言表（${LANGUAGES.join(' · ')}）逐键对齐：` +
      `${String(keys.size)} 条键、占位符逐条相同（i18n.ts ${String(sample)} 字符）`,
  );
  return 0;
}

/** 见 `check-js-licenses.mjs` 里同名的那个 —— 包括"必须过 realpathSync"。 */
function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main();
}
