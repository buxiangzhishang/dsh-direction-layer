import test from 'node:test';
import assert from 'node:assert/strict';
import { topoSort } from '../src/topo.js';

test('empty input returns empty order', () => {
  assert.deepEqual(topoSort([], []), []);
});

test('orders a simple chain', () => {
  assert.deepEqual(topoSort(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]), ['a', 'b', 'c']);
});

test('orders a diamond graph', () => {
  const nodes = ['a', 'b', 'c', 'd'];
  const edges = [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']];
  assert.deepEqual(topoSort(nodes, edges), ['a', 'b', 'c', 'd']);
});

test('deduplicates repeated edges', () => {
  const nodes = ['a', 'b', 'c'];
  const edges = [['a', 'b'], ['a', 'b'], ['b', 'c'], ['b', 'c']];
  assert.deepEqual(topoSort(nodes, edges), ['a', 'b', 'c']);
});

test('prefers the earliest node in input order whenever several are ready', () => {
  assert.deepEqual(topoSort(['a', 'b', 'c'], [['b', 'a']]), ['b', 'a', 'c']);
});

test('rejects cycles', () => {
  const nodes = ['a', 'b', 'c'];
  const edges = [['a', 'b'], ['b', 'c'], ['c', 'a']];
  assert.throws(() => topoSort(nodes, edges), /cycle detected/i);
});
