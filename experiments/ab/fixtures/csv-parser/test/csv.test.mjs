import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';

test('parses simple rows', () => {
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('empty input returns empty array', () => {
  assert.deepEqual(parseCsv(''), []);
});

test('keeps trailing empty field', () => {
  assert.deepEqual(parseCsv('a,b,'), [['a', 'b', '']]);
});

test('quoted comma stays in one field', () => {
  assert.deepEqual(parseCsv('"a,b",c\n1,2'), [['a,b', 'c'], ['1', '2']]);
});
