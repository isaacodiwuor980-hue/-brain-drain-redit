import type { Brain, Node } from "./types";
import { buildShareUrl } from "./share-link";

/**
 * Build an explicit portable export link from one locally owned Brain.
 * Account identifiers, cloud revision cursors and attachment references are
 * never copied into the URL. The receiver imports a new independent Brain.
 */
export function preparePortableBrainShare(
  brain: Brain,
  nodes: readonly Node[],
  ownerId: string | null | undefined,
  origin: string,
  pathname: string,
): string {
  if (!ownerId || !brain.localOwnerId || brain.localOwnerId !== ownerId) {
    throw new Error("Only the verified owner of this local Brain can create a portable share link.");
  }
  if (!Array.isArray(nodes) || nodes.some(node =>
    !node ||
    node.brain_id !== brain.id ||
    node.localOwnerId !== ownerId
  )) {
    throw new Error("This Brain contains nodes that are not owned by the active account. Sharing was blocked.");
  }
  if (nodes.some(node => (node.attachments?.length ?? 0) > 0)) {
    throw new Error("This Brain contains private file attachments. Portable sharing is paused until secure media sharing is available.");
  }

  const {
    localOwnerId: _localOwnerId,
    cloudRevision: _cloudRevision,
    repo_status: _repoStatus,
    ...shareableBrain
  } = brain;
  // A selected local branch is exported as an independent Brain. Strip local
  // branch IDs and fork lineage so an import cannot depend on this browser's
  // branch registry or attach to another local branch.
  const shareableNodes = nodes.map(({ localOwnerId: _nodeOwnerId, branch_id: _branchId, forked_from_node_id: _forkedFrom, ...node }) => node);

  return buildShareUrl(origin, pathname, {
    brain: { ...shareableBrain, repo_status: "private" },
    nodes: shareableNodes,
  });
}
