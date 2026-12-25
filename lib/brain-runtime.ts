import type { Node } from "./types";

export type BranchResolution =
  | { status: "ok"; nextNodeId: string; nextNode: Node }
  | { status: "unwired"; nextNodeId: null }
  | { status: "missing_target"; nextNodeId: string };

/**
 * Resolves the starting node ID for a decision-tree runtime.
 * Prefers `preferredRootId` only when that node exists in `nodes`; otherwise
 * falls back to the first question node or the first available node.
 */
export function resolveStartNodeId(
  nodes: readonly Node[],
  preferredRootId?: string | null,
): string | null {
  if (nodes.length === 0) return null;
  if (preferredRootId && nodes.some((node) => node.id === preferredRootId)) {
    return preferredRootId;
  }
  const firstQuestion = nodes.find((node) => node.node_type === "question");
  return firstQuestion?.id ?? nodes[0]?.id ?? null;
}

/**
 * Resolves the target node of a YES/NO branch before mutating traversal history.
 */
export function resolveBranchDecision(
  nodes: readonly Node[],
  currentNode: Node,
  decision: boolean,
): BranchResolution {
  const nextNodeId = decision ? currentNode.if_true_node_id : currentNode.if_false_node_id;
  if (!nextNodeId) {
    return { status: "unwired", nextNodeId: null };
  }
  const nextNode = nodes.find((node) => node.id === nextNodeId);
  if (!nextNode) {
    return { status: "missing_target", nextNodeId };
  }
  return { status: "ok", nextNodeId, nextNode };
}
