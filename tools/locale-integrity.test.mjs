import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTables, duplicateKeys } from './check-locale-keys.mjs';
import { currentLanguage, setLanguage, t, LOCALES, LANGUAGES } from '../apps/desktop/src/locales/i18n.ts';
import { MESSAGE_KEYS } from '../packages/md-render/src/i18n.ts';

test('detect a duplicate before JS silently overwrites the first value', () => {
  assert.deepEqual(duplicateKeys("const a = { [MESSAGE_KEYS.copyIdle]: 'a', 'copy.idle': 'b' }"), ['copy.idle']);
  assert.deepEqual(duplicateKeys("const a = { x: 'a' }, b = { x: 'b' }"), []);
});

test('reject missing, empty, substituted and positional placeholder changes', () => {
  const left = { x: 'File {name}', y: 'y', z: 'z', 'editor.phrase.n': '$' };
  const right = { x: '文件 {count}', z: ' ', 'editor.phrase.n': '项' };
  const failures = compareTables([{ id: 'en', table: left }, { id: 'zh', table: right }], new Set(Object.keys(left)));
  assert.deepEqual(failures.map(row => row.kind).sort(), ['empty', 'missing', 'placeholder', 'placeholder']);
});

test('invalid locale and inherited key must never select another catalog or prototype', () => {
  const saved = currentLanguage();
  try {
    for (const id of LANGUAGES) {
      setLanguage(id);
      setLanguage('__proto__');
      assert.equal(currentLanguage(), id);
      for (const key of ['missing.key', 'toString', 'constructor']) assert.equal(t({ key, params: {} }), key);
      for (const key of Object.values(MESSAGE_KEYS)) assert.equal(t(key), LOCALES[id].table[key]);
    }
  } finally { setLanguage(saved); }
});
