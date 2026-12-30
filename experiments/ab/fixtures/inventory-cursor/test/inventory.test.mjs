import test from 'node:test';
import assert from 'node:assert/strict';
import { listItems } from '../src/inventory.js';

const items = [
  { id: 'a', category: 'x', createdAt: 100 },
  { id: 'b', category: 'x', createdAt: 300 },
  { id: 'c', category: 'y', createdAt: 200 },
];

test('sorts newest first and defaults to limit 2', () => {
  assert.deepEqual(listItems(items).items.map((item) => item.id), ['b', 'c']);
});

test('empty input returns empty page', () => {
  assert.deepEqual(listItems([]), { items: [], nextCursor: null });
});

test('filters category and returns remaining page via cursor', () => {
  const first = listItems(items, { category: 'x', limit: 1 });
  assert.deepEqual(first.items.map((item) => item.id), ['b']);
  assert.equal(typeof first.nextCursor, 'string');
  const second = listItems(items, { category: 'x', limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.items.map((item) => item.id), ['a']);
  assert.equal(second.nextCursor, null);
});

test('rejects invalid limit and cursor', () => {
  assert.throws(() => listItems(items, { limit: 0 }), RangeError);
  assert.throws(() => listItems(items, { limit: 6 }), RangeError);
  assert.throws(() => listItems(items, { cursor: 'not-a-valid-cursor' }), /invalid cursor/i);
});
