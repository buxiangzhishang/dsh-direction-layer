import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/topo.js')).href}?t=${Date.now()}`);
const topoSort = mod.topoSort;

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

const errorMatching = (pattern, extra) => (error) => {
  assert.ok(error instanceof Error, 'must throw an Error');
  assert.match(String(error.message), pattern);
  if (extra !== undefined) {
    assert.ok(String(error.message).includes(extra), `message should include ${JSON.stringify(extra)}`);
  }
  return true;
};

function assertValidOrder(nodes, edges, actual) {
  assert.ok(Array.isArray(actual), 'result must be an array');
  assert.equal(actual.length, nodes.length, 'result must contain every node exactly once');
  const position = new Map();
  actual.forEach((node, index) => {
    assert.equal(typeof node, 'string', 'result must contain strings');
    assert.ok(!position.has(node), `duplicate node in result: ${node}`);
    position.set(node, index);
  });
  for (const node of nodes) assert.ok(position.has(node), `missing node in result: ${node}`);
  for (const [from, to] of edges) {
    assert.ok(position.get(from) < position.get(to), `edge ${from} -> ${to} is violated`);
  }
}

function assertDag(nodes, edges, expected) {
  const snapshotNodes = [...nodes];
  const snapshotEdges = edges.map((edge) => [...edge]);
  const actual = topoSort(nodes, edges);
  assertValidOrder(nodes, edges, actual);
  assert.deepEqual(actual, expected, 'order must follow the stable rule');
  assert.notEqual(actual, nodes, 'result must be a new array');
  assert.deepEqual(nodes, snapshotNodes, 'nodes must not be mutated');
  assert.deepEqual(edges, snapshotEdges, 'edges must not be mutated');
}

check('empty input returns an empty array', () => {
  const result = topoSort([], []);
  assert.ok(Array.isArray(result));
  assert.deepEqual(result, []);
});

check('single node without edges', () => {
  assertDag(['solo'], [], ['solo']);
});

check('no edges keeps input order and returns a fresh array', () => {
  const nodes = ['c', 'a', 'b'];
  const result = topoSort(nodes, []);
  assert.deepEqual(result, ['c', 'a', 'b']);
  assert.notEqual(result, nodes);
});

check('simple chain with shuffled node input', () => {
  assertDag(['c', 'b', 'a'], [['a', 'b'], ['b', 'c']], ['a', 'b', 'c']);
});

check('chain whose only valid order reverses the node input', () => {
  assertDag(['d', 'c', 'b', 'a'], [['a', 'b'], ['b', 'c'], ['c', 'd']], ['a', 'b', 'c', 'd']);
});

check('diamond graph in natural node order', () => {
  const nodes = ['a', 'b', 'c', 'd'];
  const edges = [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']];
  assertDag(nodes, edges, ['a', 'b', 'c', 'd']);
});

check('diamond graph follows node input order among ready middle nodes', () => {
  const nodes = ['a', 'c', 'b', 'd'];
  const edges = [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']];
  assertDag(nodes, edges, ['a', 'c', 'b', 'd']);
});

check('newly ready node with smaller input index jumps ahead', () => {
  assertDag(['a', 'b', 'c'], [['b', 'a']], ['b', 'a', 'c']);
  assertDag(['a', 'b', 'c', 'd'], [['b', 'a']], ['b', 'a', 'c', 'd']);
});

check('stable priority across multiple releases', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e', 'f'];
  const edges = [['d', 'a'], ['e', 'b'], ['a', 'f'], ['b', 'f']];
  assertDag(nodes, edges, ['c', 'd', 'a', 'e', 'b', 'f']);
});

check('several independent components picked by input index', () => {
  const nodes = ['d', 'b', 'a', 'c', 'e'];
  const edges = [['d', 'c'], ['b', 'a']];
  assertDag(nodes, edges, ['d', 'b', 'a', 'c', 'e']);
});

check('duplicate edges are deduplicated and do not cause a false cycle', () => {
  const nodes = ['a', 'b', 'c'];
  const edges = [['a', 'b'], ['a', 'b'], ['a', 'b'], ['b', 'c'], ['b', 'c']];
  assertDag(nodes, edges, ['a', 'b', 'c']);
  assertDag(['a', 'b'], [['a', 'b'], ['a', 'b']], ['a', 'b']);
});

check('duplicate edges do not change the stable order', () => {
  const nodes = ['a', 'b', 'c', 'd'];
  const edges = [['a', 'c'], ['b', 'c'], ['a', 'c'], ['c', 'd'], ['b', 'c'], ['b', 'c']];
  assertDag(nodes, edges, ['a', 'b', 'c', 'd']);
});

check('edge list order does not affect the result', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'];
  const edgesOne = [['a', 'b'], ['b', 'c'], ['c', 'e'], ['d', 'b'], ['a', 'e'], ['a', 'b']];
  const edgesTwo = [['a', 'b'], ['a', 'e'], ['d', 'b'], ['a', 'b'], ['c', 'e'], ['b', 'c']];
  assertDag(nodes, edgesOne, ['a', 'd', 'b', 'c', 'e']);
  assertDag(nodes, edgesTwo, ['a', 'd', 'b', 'c', 'e']);
});

check('node names may contain arbitrary characters', () => {
  const nodes = ['a->b', '节点 1', 'a'];
  const edges = [['节点 1', 'a->b'], ['a', 'a->b']];
  assertDag(nodes, edges, ['节点 1', 'a', 'a->b']);
});

check('self loop throws Error mentioning cycle detected', () => {
  assert.throws(
    () => topoSort(['a', 'b'], [['a', 'a'], ['a', 'b']]),
    errorMatching(/cycle detected/i),
  );
  assert.throws(() => topoSort(['a', 'b', 'c'], [['b', 'b']]), errorMatching(/cycle detected/i));
  assert.throws(() => topoSort(['only'], [['only', 'only']]), errorMatching(/cycle detected/i));
});

check('two-node cycle throws Error mentioning cycle detected', () => {
  assert.throws(
    () => topoSort(['a', 'b'], [['a', 'b'], ['b', 'a']]),
    errorMatching(/cycle detected/i),
  );
});

check('longer cycle after an acyclic prefix throws instead of returning partial order', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'];
  const edges = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'b']];
  assert.throws(() => topoSort(nodes, edges), errorMatching(/cycle detected/i));
});

check('cycle with independent nodes still throws', () => {
  assert.throws(
    () => topoSort(['a', 'b', 'c'], [['a', 'b'], ['b', 'a']]),
    errorMatching(/cycle detected/i),
  );
  assert.throws(
    () => topoSort(['x', 'y', 'z'], [['y', 'z'], ['z', 'y']]),
    errorMatching(/cycle detected/i),
  );
});

check('duplicate edges in both directions still form a cycle', () => {
  assert.throws(
    () => topoSort(['a', 'b'], [['a', 'b'], ['b', 'a'], ['a', 'b']]),
    errorMatching(/cycle detected/i),
  );
});

check('unknown node as edge target throws Error naming the node', () => {
  assert.throws(
    () => topoSort(['a', 'b'], [['a', 'ghost']]),
    errorMatching(/unknown node/i, 'ghost'),
  );
  assert.throws(
    () => topoSort(['a', 'b'], [['a', 'missing target']]),
    errorMatching(/unknown node/i, 'missing target'),
  );
});

check('unknown node as edge source throws Error naming the node', () => {
  assert.throws(
    () => topoSort(['a', 'b'], [['phantom', 'a']]),
    errorMatching(/unknown node/i, 'phantom'),
  );
});

check('edges with an empty node list report unknown node', () => {
  assert.throws(() => topoSort([], [['a', 'b']]), errorMatching(/unknown node/i));
});

check('duplicate node names throw Error mentioning duplicate node', () => {
  assert.throws(() => topoSort(['a', 'b', 'a'], []), errorMatching(/duplicate node/i));
  assert.throws(() => topoSort(['x', 'x'], []), errorMatching(/duplicate node/i));
  assert.throws(
    () => topoSort(['a', 'b', 'a'], [['a', 'b']]),
    errorMatching(/duplicate node/i),
  );
});

check('invalid argument types throw TypeError', () => {
  const badNodes = ['abc', null, undefined, 42, { 0: 'a' }, ['a', 1], ['a', null], [['a']]];
  for (const nodes of badNodes) {
    assert.throws(() => topoSort(nodes, []), TypeError, `nodes=${String(nodes)}`);
  }
  const badEdges = [
    null,
    undefined,
    'a->b',
    42,
    {},
    [['a']],
    [['a', 'b', 'c']],
    [['a', 1]],
    [[1, 'b']],
    [['a', null]],
    ['a->b'],
  ];
  for (const edges of badEdges) {
    assert.throws(() => topoSort(['a', 'b'], edges), TypeError, `edges=${String(edges)}`);
  }
});

check('inputs are not mutated and frozen inputs are accepted', () => {
  const nodes = ['a', 'b', 'c', 'd'];
  const edges = [['a', 'b'], ['a', 'b'], ['b', 'c'], ['c', 'd']];
  const nodesSnapshot = [...nodes];
  const edgesSnapshot = edges.map((edge) => [...edge]);
  const result = topoSort(nodes, edges);
  assert.deepEqual(result, ['a', 'b', 'c', 'd']);
  assert.notEqual(result, nodes);
  assert.deepEqual(nodes, nodesSnapshot);
  assert.deepEqual(edges, edgesSnapshot);
  const frozenNodes = Object.freeze(['x', 'y']);
  const frozenEdges = Object.freeze([Object.freeze(['y', 'x'])]);
  assert.deepEqual(topoSort(frozenNodes, frozenEdges), ['y', 'x']);
});

check('large chain with shuffled input and duplicate/shortcut edges', () => {
  const count = 300;
  const numeric = Array.from({ length: count }, (_, index) => `n${index}`);
  const nodes = [
    ...numeric.filter((_, index) => index % 2 === 0),
    ...numeric.filter((_, index) => index % 2 === 1),
  ];
  const edges = [];
  for (let index = 0; index < count - 1; index += 1) {
    edges.push([`n${index}`, `n${index + 1}`]);
    if (index % 7 === 0) edges.push([`n${index}`, `n${index + 1}`]);
    if (index % 5 === 0 && index + 3 < count) edges.push([`n${index}`, `n${index + 3}`]);
  }
  assertDag(nodes, edges, numeric);
});

check('large reverse chain with independent tail follows stable rule', () => {
  const count = 200;
  const nodes = Array.from({ length: count }, (_, index) => `v${index}`);
  const edges = [];
  for (let index = 1; index < 100; index += 1) edges.push([`v${index}`, `v${index - 1}`]);
  const expected = [];
  for (let index = 99; index >= 0; index -= 1) expected.push(`v${index}`);
  for (let index = 100; index < count; index += 1) expected.push(`v${index}`);
  assertDag(nodes, edges, expected);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof topoSort, 'function', 'topoSort must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'topo-sort', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
