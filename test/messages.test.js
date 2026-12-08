import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_MESSAGES, createMessages, format } from '../src/messages.js';

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('format fills known placeholders and leaves unknown ones', () => {
  assert.equal(format('a {x} b {y}', { x: 1 }), 'a 1 b {y}');
});

test('createMessages ignores unknown keys and non-string values', () => {
  const m = createMessages({ MESSAGES: { noImage: 'None.', bogus: 'x', neutral: 5 } });
  assert.equal(m.t('noImage'), 'None.');
  assert.equal(m.t('neutral'), DEFAULT_MESSAGES.neutral);
  assert.equal(m.table.bogus, undefined);
});

test('invalid MESSAGES JSON falls back to the defaults', () => {
  assert.equal(createMessages({ MESSAGES: '{broken' }).t('noImage'), DEFAULT_MESSAGES.noImage);
});

test('the Turkish example uses only known keys and the same placeholders', () => {
  const tr = JSON.parse(readFileSync(new URL('../examples/messages.tr.json', import.meta.url), 'utf8'));
  for (const [key, value] of Object.entries(tr)) {
    assert.ok(key in DEFAULT_MESSAGES, `unknown key ${key}`);
    assert.deepEqual(placeholders(value), placeholders(DEFAULT_MESSAGES[key]), key);
  }
});
