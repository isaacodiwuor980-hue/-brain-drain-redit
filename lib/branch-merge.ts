/**
 * Local branch merge planning (Pull Requests settings → real behavior).
 *
 * Branch forks record provenance (`forked_from_node_id`), so merges are
 * computed accurately against that lineage — no invented commit history
 * (the app persists full-state snapshots, not commits; see use-brain-repo).
 *
 * Strategy semantics (snapshot-accurate):
 * - "squash": the branch's node set REPLACES main's set wholesale; main-only
 *   nodes are dropped. Recorded as a squashed PullRequest.
 * - "merge-commits": combined merge — main-only nodes kept, branch changes
 *   land on their original nodes, branch-only nodes appended (branch wins on
 *   the same node). Recorded as a merged PullRequest (the merge record).
 * - "rebase": the same combined content as merge-commits but WITHOUT a merge
 *   record — the linear-looking outcome, matching what rebase buys in Git.
 */
import type { Node } from "./types";

export type MergeStrategy = "merge-commits" | "squash" | "rebase";

export interface MergePlan {
  nodes: Node[];
  /** Branch-only nodes appended to main. */
  added: number;
  /** Main nodes replaced by their branch versions. */
  updated: number;
  /** Main-only nodes kept untouched (combined) or dropped (squash). */
  kept: number;
  /** Branch nodes that carried provenance to a main node. */
  matched: number;
}

export function computeMergePlan(
  mainNodes: Node[],
  branchNodes: Node[],
  strategy: MergeStrategy,
): MergePlan {
  const stripBranch = (node: Node): Node => {
    const { branch_id: _branchId, ...rest } = node;
    return rest as Node;
  };

  if (strategy === "squash") {
    const mainIds = new Set(mainNodes.map((n) => n.id));
    let matched = 0;
    let added = 0;
    for (const bn of branchNodes) {
      const origin = bn.forked_from_node_id;
      if (origin && mainIds.has(origin)) matched += 1;
      else added += 1;
    }
    return {
      nodes: branchNodes.map(stripBranch),
      added,
      updated: matched,
      kept: mainNodes.length - matched,
      matched,
    };
  }

  const byOrigin = new Map<string, Node>();
  for (const bn of branchNodes) {
    const origin = bn.forked_from_node_id;
    if (origin && !byOrigin.has(origin)) byOrigin.set(origin, bn);
  }

  const merged: Node[] = [];
  const usedBranchIds = new Set<string>();
  let updated = 0;
  let kept = 0;
  for (const mn of mainNodes) {
    const bn = byOrigin.get(mn.id);
    if (bn) {
      usedBranchIds.add(bn.id);
      merged.push(stripBranch({ ...bn, id: mn.id }));
      updated += 1;
    } else {
      merged.push(stripBranch(mn));
      kept += 1;
    }
  }
  let added = 0;
  for (const bn of branchNodes) {
    if (usedBranchIds.has(bn.id)) continue;
    merged.push(stripBranch(bn));
    added += 1;
  }
  return { nodes: merged, added, updated, kept, matched: updated };
}
