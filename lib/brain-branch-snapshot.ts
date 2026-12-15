import type { Brain, Branch, Node } from "./types";

/**
 * Validate an in-memory branch snapshot again when RuntimeEngine mounts.
 * The drawer snapshot is only a convenience for unsaved edits; it is never
 * proof that the active account still owns the Brain or its branch.
 */
export function assertLocalBrainBranchSnapshotAccess(
  snapshot: { brainId: string; branchId: string; nodes: Node[]; rootNodeId: string | null },
  ownerId: string,
  brain: Brain & { __cloudMetadataOnly?: boolean },
  branch: Branch,
): void {
  if (!ownerId || brain.id !== snapshot.brainId || brain.localOwnerId !== ownerId || brain.__cloudMetadataOnly) {
    throw new Error("This local Brain snapshot is not owned by the active account.");
  }
  if (branch.id !== snapshot.branchId || branch.brain_id !== brain.id) {
    throw new Error("The selected local Brain branch is no longer available.");
  }
  if (snapshot.nodes.some((node) => {
    if (node.brain_id !== brain.id || node.localOwnerId !== ownerId) return true;
    if (node.branch_id === undefined || node.branch_id === null) return !branch.isMain;
    return node.branch_id !== branch.id && node.branch_id !== branch.name;
  })) {
    throw new Error("The selected Brain snapshot contains data outside the authorized branch.");
  }
  if (snapshot.rootNodeId !== null && !snapshot.nodes.some((node) => node.id === snapshot.rootNodeId)) {
    throw new Error("The selected Brain snapshot root is outside the authorized branch.");
  }
}

