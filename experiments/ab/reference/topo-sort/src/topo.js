function heapPush(heap, value) {
  heap.push(value);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent] <= heap[index]) break;
    [heap[parent], heap[index]] = [heap[index], heap[parent]];
    index = parent;
  }
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < heap.length && heap[left] < heap[smallest]) smallest = left;
      if (right < heap.length && heap[right] < heap[smallest]) smallest = right;
      if (smallest === index) break;
      [heap[index], heap[smallest]] = [heap[smallest], heap[index]];
      index = smallest;
    }
  }
  return top;
}

export function topoSort(nodes, edges) {
  if (!Array.isArray(nodes)) throw new TypeError('nodes must be an array of strings');
  for (const node of nodes) {
    if (typeof node !== 'string') throw new TypeError('nodes must be an array of strings');
  }
  if (!Array.isArray(edges)) throw new TypeError('edges must be an array of [from, to] pairs');
  for (const edge of edges) {
    if (
      !Array.isArray(edge) ||
      edge.length !== 2 ||
      typeof edge[0] !== 'string' ||
      typeof edge[1] !== 'string'
    ) {
      throw new TypeError('each edge must be a [from, to] pair of strings');
    }
  }

  const indexByNode = new Map();
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (indexByNode.has(node)) throw new Error(`duplicate node: ${node}`);
    indexByNode.set(node, index);
  }

  const outgoing = new Map(nodes.map((node) => [node, new Set()]));
  const indegree = new Array(nodes.length).fill(0);
  for (const [from, to] of edges) {
    if (!indexByNode.has(from)) throw new Error(`unknown node: ${from}`);
    if (!indexByNode.has(to)) throw new Error(`unknown node: ${to}`);
    const targets = outgoing.get(from);
    if (targets.has(to)) continue;
    targets.add(to);
    indegree[indexByNode.get(to)] += 1;
  }

  const ready = [];
  for (let index = 0; index < nodes.length; index += 1) {
    if (indegree[index] === 0) heapPush(ready, index);
  }
  const order = [];
  while (ready.length > 0) {
    const index = heapPop(ready);
    const node = nodes[index];
    order.push(node);
    for (const next of outgoing.get(node)) {
      const nextIndex = indexByNode.get(next);
      indegree[nextIndex] -= 1;
      if (indegree[nextIndex] === 0) heapPush(ready, nextIndex);
    }
  }
  if (order.length !== nodes.length) throw new Error('cycle detected');
  return order;
}
