export class CycleError extends Error {}

/**
 * Given a map of nodeId -> the nodeIds it directly depends on (must be
 * created first), returns a valid creation order — dependencies before
 * dependents, i.e. leaves first (DESIGN.md §6 step 4) — or throws
 * CycleError if the graph isn't a DAG.
 *
 * Item schemas for everyday entities are shallow, so in practice this
 * operates on a handful of nodes; the algorithm itself handles arbitrary
 * nesting depth and arbitrary (non-tree) sharing via `$ref`.
 */
export function topologicalOrder(deps: Map<string, string[]>): string[] {
  const UNVISITED = 0;
  const IN_PROGRESS = 1;
  const DONE = 2;
  const state = new Map<string, number>();
  const order: string[] = [];

  function visit(nodeId: string, path: string[]): void {
    const status = state.get(nodeId) ?? UNVISITED;
    if (status === DONE) return;
    if (status === IN_PROGRESS) {
      throw new CycleError(`Cycle detected in inline item creation: ${[...path, nodeId].join(' -> ')}`);
    }

    state.set(nodeId, IN_PROGRESS);
    for (const dep of deps.get(nodeId) ?? []) {
      visit(dep, [...path, nodeId]);
    }
    state.set(nodeId, DONE);
    order.push(nodeId);
  }

  for (const nodeId of deps.keys()) {
    visit(nodeId, []);
  }
  return order;
}
