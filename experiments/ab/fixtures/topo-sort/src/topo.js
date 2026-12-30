/**
 * Topological sort for string nodes with [from, to] ordering constraints.
 *
 * Current implementation is a plain FIFO Kahn traversal: ready nodes are
 * queued in the order they become ready.
 */
export function topoSort(nodes, edges) {
  const indegree = new Map(nodes.map((node) => [node, 0]));
  const outgoing = new Map(nodes.map((node) => [node, new Set()]));

  for (const [from, to] of edges) {
    if (!indegree.has(from) || !indegree.has(to)) continue;
    indegree.set(to, indegree.get(to) + 1);
    outgoing.get(from).add(to);
  }

  const queue = nodes.filter((node) => indegree.get(node) === 0);
  const order = [];
  while (queue.length > 0) {
    const node = queue.shift();
    order.push(node);
    for (const next of outgoing.get(node)) {
      const remaining = indegree.get(next) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  return order;
}
