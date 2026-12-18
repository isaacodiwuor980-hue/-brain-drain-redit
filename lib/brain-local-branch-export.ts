import type { Brain, Branch, Node } from "./types";

/**
 * Prepare exactly one verified, device-local branch as a portable JSON export.
 * Local branch IDs, lineage IDs, owner IDs and cloud revision cursors are not
 * portable and must not be embedded in the imported independent Brain.
 */
export function createLocalBrainBranchExport(
  brain: Brain,
  nodes: readonly Node[],
  ownerId: string,
  rootNodeId: string | null,
  branch: Pick<Branch, "id" | "name" | "brain_id" | "isMain">,
) {
  if (!ownerId || brain.localOwnerId !== ownerId || (brain as Brain & { __cloudMetadataOnly?: boolean }).__cloudMetadataOnly) {
    throw new Error("Only the verified owner of a local Brain can export this branch.");
  }
  if (!branch?.id || branch.brain_id !== brain.id || !branch.name) {
    throw new Error("The selected local branch could not be verified for this Brain.");
  }
  if (!Array.isArray(nodes) || nodes.some((node) =>
    !node ||
    !node.id ||
    node.brain_id !== brain.id ||
    node.localOwnerId !== ownerId ||
    !(node.branch_id === branch.id ||
      node.branch_id === branch.name ||
      (branch.isMain && !node.branch_id))
  )) {
    throw new Error("The selected branch contains nodes outside its owner or branch boundary.");
  }
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length) {
    throw new Error("The selected branch contains duplicate node identifiers.");
  }
  if (rootNodeId !== null && !nodes.some((node) => node.id === rootNodeId)) {
    throw new Error("The selected branch root does not belong to the branch being exported.");
  }

  const {
    localOwnerId: _localOwnerId,
    cloudRevision: _cloudRevision,
    ...portableBrain
  } = brain;
  const portableNodes = nodes.map(({
    localOwnerId: _nodeOwnerId,
    branch_id: _branchId,
    forked_from_node_id: _forkedFromNodeId,
    ...node
  }) => node);

  return {
    brains: [{
      ...portableBrain,
      root_node_id: rootNodeId,
      repo_status: "private" as const,
    }],
    nodes: portableNodes,
    notice: "This export contains only the selected local branch owned by the active account on this browser. It excludes other local branches, cloud data, unowned legacy records and other local stores. It is not a complete backup.",
  };
}
