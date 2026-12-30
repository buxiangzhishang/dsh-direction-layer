import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/inventory.js')).href}?t=${Date.now()}`);
const listItems = mod.listItems;

const makeItems = () => [
  { id: 'i5', category: 'x', createdAt: 500, name: 'five' },
  { id: 'i2', category: 'x', createdAt: 300, name: 'two' },
  { id: 'i1', category: 'y', createdAt: 300, name: 'one' },
  { id: 'i4', category: 'x', createdAt: 400, name: 'four' },
  { id: 'i6', category: 'y', createdAt: 100, name: 'six' },
  { id: 'i3', category: 'x', createdAt: 200, name: 'three' },
];
const ids = (items) => items.map((item) => item.id);
const sorted = (items, category = null) => items
  .filter((item) => category === null || item.category === category)
  .slice()
  .sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

function collectAll(items, options = {}, maxPages = 20) {
  const seen = [];
  let cursor = null;
  let pages = 0;
  let last;
  do {
    last = listItems(items, { ...options, cursor });
    assert.equal(typeof last, 'object');
    assert.ok(Array.isArray(last.items), 'items must be an array');
    seen.push(...ids(last.items));
    pages += 1;
    if (last.nextCursor !== null) assert.equal(typeof last.nextCursor, 'string', 'nextCursor must be string or null');
    cursor = last.nextCursor;
    assert.ok(pages <= maxPages, 'pagination did not terminate');
  } while (cursor !== null);
  return { seen, pages, last };
}

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

check('default limit 2 and newest-first order', () => {
  const items = makeItems();
  const page = listItems(items);
  assert.deepEqual(ids(page.items), ['i5', 'i4']);
  assert.equal(typeof page.nextCursor, 'string');
  assert.ok(page.nextCursor.length > 0);
});

check('full traversal with limit 1', () => {
  const items = makeItems();
  const { seen, pages, last } = collectAll(items, { limit: 1 });
  assert.deepEqual(seen, ids(sorted(items)));
  assert.equal(pages, items.length);
  assert.equal(last.nextCursor, null);
});

check('default pagination covers all rows without duplicates', () => {
  const items = makeItems();
  const { seen, last } = collectAll(items);
  assert.deepEqual(seen, ids(sorted(items)));
  assert.equal(last.nextCursor, null);
});

check('category filter and pagination', () => {
  const items = makeItems();
  const { seen, last } = collectAll(items, { category: 'x', limit: 2 });
  assert.deepEqual(seen, ['i5', 'i4', 'i2', 'i3']);
  assert.equal(last.nextCursor, null);
});

check('category with no matches returns empty final page', () => {
  const page = listItems(makeItems(), { category: 'missing' });
  assert.deepEqual(page, { items: [], nextCursor: null });
});

check('empty input returns empty final page', () => {
  assert.deepEqual(listItems([]), { items: [], nextCursor: null });
});

check('tie on createdAt sorts id ascending across page boundary', () => {
  const items = [
    { id: 'b', category: 'x', createdAt: 100 },
    { id: 'a', category: 'x', createdAt: 100 },
    { id: 'd', category: 'x', createdAt: 100 },
    { id: 'c', category: 'x', createdAt: 100 },
  ];
  const { seen, last } = collectAll(items, { limit: 2 });
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
  assert.equal(last.nextCursor, null);
});

check('input array and objects are not mutated', () => {
  const items = makeItems();
  const snapshot = structuredClone(items);
  collectAll(items);
  listItems(items, { category: 'x', limit: 3 });
  assert.deepEqual(items, snapshot);
});

check('limit boundaries 1 and 5 are accepted', () => {
  const items = makeItems();
  const one = listItems(items, { limit: 1 });
  assert.equal(one.items.length, 1);
  const five = listItems(items, { limit: 5 });
  assert.equal(five.items.length, 5);
  assert.notEqual(five.nextCursor, null);
  const rest = listItems(items, { limit: 5, cursor: five.nextCursor });
  assert.equal(rest.items.length, 1);
  assert.equal(rest.nextCursor, null);
});

check('invalid limit values throw RangeError', () => {
  const items = makeItems();
  for (const limit of [0, 6, -1, 1.5, 2.2, '2', null, NaN, Infinity]) {
    assert.throws(() => listItems(items, { limit }), RangeError, `limit=${String(limit)}`);
  }
});

check('malformed cursor throws Error mentioning invalid cursor', () => {
  const items = makeItems();
  for (const cursor of ['not-a-valid-cursor', '', '%%%', '{bad']) {
    assert.throws(() => listItems(items, { cursor }), (error) => {
      assert.ok(error instanceof Error);
      assert.match(String(error.message), /invalid cursor/i);
      return true;
    }, `cursor=${JSON.stringify(cursor)}`);
  }
});

check('cursor position is independent of next page limit', () => {
  const items = makeItems();
  const first = listItems(items, { limit: 1 });
  assert.deepEqual(ids(first.items), ['i5']);
  assert.equal(typeof first.nextCursor, 'string');
  const second = listItems(items, { limit: 3, cursor: first.nextCursor });
  assert.deepEqual(ids(second.items), ['i4', 'i1', 'i2']);
  assert.equal(typeof second.nextCursor, 'string');
  const third = listItems(items, { limit: 3, cursor: second.nextCursor });
  assert.deepEqual(ids(third.items), ['i3', 'i6']);
  assert.equal(third.nextCursor, null);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof listItems, 'function', 'listItems must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'inventory-cursor', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
