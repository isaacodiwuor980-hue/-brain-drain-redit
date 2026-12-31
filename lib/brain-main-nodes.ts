import type { Brain, Node } from "./types";

/**
 * A Brain's own nodes, without draft-branch copies or device-local branch IDs.
 * The main branch is identified by the Brain's starting node, so this also
 * repairs exports made before branch IDs were removed from them.
 */
export function mainBranchNodes(brain: Pick<Brain, "id" | "root_node_id">, nodes: readonly Node[]): Node[] {
  const own = nodes.filter((node) => node.brain_id === brain.id);
  const root = own.find((node) => node.id === brain.root_node_id);
  const branchIds = new Set(own.map((node) => node.branch_id));
  // With a single branch there is nothing to separate, even if the root is missing.
  const mainId = root ? root.branch_id : branchIds.size === 1 ? own[0]?.branch_id : undefined;
  return own
    .filter((node) => node.branch_id === mainId || !node.branch_id)
    .map(({ branch_id: _branch, forked_from_node_id: _origin, ...node }) => node);
}
