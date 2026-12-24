/**
 * Three-way merge for device-local Brain branches.
 *
 * A local fork copies every node and records `forked_from_node_id`, so a branch
 * node can be traced back to the node it came from. Merging needs more than that
 * mapping, though: to tell "the branch edited this node" apart from "both sides
 * edited it differently", the merge needs to know what the node looked like when
 * the fork was taken. That is the `baseline` recorded at fork time — a map of
 * fork-node id to a content fingerprint.
 *
 * Rules, in order:
 *   * a node only the branch has is added;
 *   * a node only main has is kept (main may have grown after the fork);
 *   * a mapped node whose branch content equals main's content is unchanged;
 *   * a mapped node the branch edited, and main did not, takes the branch version;
 *   * a mapped node both sides edited differently is a conflict — the merge does
 *     not guess;
 *   * when a branch has no baseline (it was forked before baselines were
 *     recorded), a mapped node whose content differs is reported as a review
 *     item rather than silently overwritten;
 *   * edges are remapped through the same lineage; an edge that cannot be
 *     resolved, an id collision, or a missing root is a conflict;
 *   * any conflict means nothing is written;
 *   * deletions are not merged: a node the branch dropped is indistinguishable
 *     from one main gained after the fork, so main-only nodes are always kept.
 */

/** Fields that describe where a node lives rather than what it says. */
const METADATA_KEYS = new Set([
  "id",
  "brain_id",
  "branch_id",
  "localOwnerId",
  "forked_from_node_id",
  "position",
  "__cloudMetadataOnly",
]);

export type MergeNode = {
  id: string;
  if_true_node_id?: string | null;
  if_false_node_id?: string | null;
  forked_from_node_id?: string;
  [key: string]: unknown;
};

export type MergeConflictKind = "both_changed" | "id_collision" | "dangling_edge" | "missing_root";

export interface MergeConflict {
  kind: MergeConflictKind;
  /** The node the conflict belongs to (fork node id for `both_changed`). */
  nodeId: string;
  detail: string;
  /** Both versions, for the review dialog. Never merged automatically. */
  branchValue?: string;
  mainValue?: string;
}

export type MergeChangeKind = "added" | "updated" | "unchanged" | "kept-from-main";

export interface MergeChange {
  kind: MergeChangeKind;
  nodeId: string;
  /** Main-branch node id this maps to, when there is one. */
  targetId?: string;
  fields?: string[];
}

export interface MergePlan<T extends MergeNode> {
  /** Nodes to persist on the target branch. Empty when `conflicts` is non-empty. */
  nodes: T[];
  rootNodeId: string | null;
  conflicts: MergeConflict[];
  changes: MergeChange[];
  summary: { added: number; updated: number; unchanged: number; keptFromMain: number };
}

/**
 * Stable fingerprint of a node, ignoring where it lives and normalising its
 * answer edges through the fork lineage.
 *
 * Normalising matters: a fork rewires `if_true_node_id` to the forked copy's id,
 * so a raw comparison would report every question as edited the moment it was
 * forked. Mapping an edge back to the node it was forked from makes an untouched
 * fork fingerprint identically to its origin.
 */
export function nodeFingerprint(node: MergeNode, lineage?: ReadonlyMap<string, string>): string {
  const content: Record<string, unknown> = {};
  for (const key of Object.keys(node).sort()) {
    if (METADATA_KEYS.has(key)) continue;
    if (key === "if_true_node_id" || key === "if_false_node_id") {
      const raw = node[key];
      const id = typeof raw === "string" && lineage?.has(raw) ? lineage.get(raw)! : (raw ?? null);
      content[key] = id ?? null;
      continue;
    }
    content[key] = node[key];
  }
  return JSON.stringify(content);
}

function changedFields(a: MergeNode, b: MergeNode): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const fields: string[] = [];
  for (const key of [...keys].sort()) {
    if (key === "id" || METADATA_KEYS.has(key)) continue;
    if (JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null)) fields.push(key);
  }
  return fields;
}

export type LocalBranchMergeStrategy = "merge-commits" | "squash" | "rebase";

export interface MergeInput<T extends MergeNode> {
  mainNodes: readonly T[];
  mainRootId: string | null;
  branchNodes: readonly T[];
  branchRootId: string | null;
  /**
   * Fork baseline: fork node id → fingerprint of the node it was copied from.
   * Absent for branches created before baselines were recorded, which turns
   * differing nodes into review items instead of silent overwrites.
   */
  baseline?: Record<string, string> | null;
  /**
   * Allocate the id for a node the branch added. Defaults to keeping the branch
   * node's id, which suits a comparison; persisting a merge into another branch
   * passes a generator so one node id never lives on two branches.
   */
  idFactory?: () => string;
  /**
   * Local snapshot strategy. The combined/rebase plans use the three-way
   * result above. Squash still runs the same conflict checks first, then
   * replaces target-only nodes with the branch snapshot; it never bypasses a
   * conflict to make the older snapshot behavior possible.
   */
  strategy?: LocalBranchMergeStrategy;
}

export function mergeBranchSnapshots<T extends MergeNode>(input: MergeInput<T>): MergePlan<T> {
  const { mainNodes, branchNodes, mainRootId, branchRootId, baseline, idFactory } = input;
  const strategy = input.strategy ?? "merge-commits";
  if (strategy !== "merge-commits" && strategy !== "squash" && strategy !== "rebase") {
    throw new Error("Unknown local Brain branch merge strategy.");
  }

  const conflicts: MergeConflict[] = [];
  const changes: MergeChange[] = [];
  const mainById = new Map(mainNodes.map((node) => [node.id, node] as const));
  const branchIds = new Set<string>();
  const hasBaseline = Boolean(baseline && Object.keys(baseline).length > 0);

  // fork node id → main node id
  const lineage = new Map<string, string>();
  for (const node of branchNodes) {
    if (branchIds.has(node.id)) {
      conflicts.push({
        kind: "id_collision",
        nodeId: node.id,
        detail: "The branch contains the same node id more than once.",
      });
    }
    branchIds.add(node.id);
    const origin = node.forked_from_node_id;
    if (origin && mainById.has(origin)) {
      lineage.set(node.id, origin);
      continue;
    }
    // A node that was never copied (written straight onto the branch) keeps its
    // own id unless main already uses it.
    if (mainById.has(node.id)) {
      conflicts.push({
        kind: "id_collision",
        nodeId: node.id,
        detail: "This branch node has the same id as a different node on the target.",
      });
    }
  }

  const resolvedMainIds = new Set(lineage.values());
  const merged = new Map<string, T>();
  /** Fork/added node id → id used on the target branch. */
  const additionIds = new Map<string, string>();

  // Main nodes survive unless the branch changed them.
  for (const node of mainNodes) {
    if (!resolvedMainIds.has(node.id)) merged.set(node.id, node);
  }

  for (const branchNode of branchNodes) {
    const targetId = lineage.get(branchNode.id);

    if (!targetId) {
      const addedId = idFactory ? idFactory() : branchNode.id;
      const alreadyAllocated = [...additionIds.values()].includes(addedId);
      if (
        !addedId || mainById.has(addedId) || alreadyAllocated ||
        (branchIds.has(addedId) && addedId !== branchNode.id)
      ) {
        conflicts.push({
          kind: "id_collision",
          nodeId: branchNode.id,
          detail: "A fresh node id collides with an existing target or branch node.",
        });
        continue;
      }
      additionIds.set(branchNode.id, addedId);
      merged.set(addedId, {
        ...branchNode,
        id: addedId,
        forked_from_node_id: undefined,
      } as T);
      changes.push({ kind: "added", nodeId: branchNode.id });
      continue;
    }

    const mainNode = mainById.get(targetId);
    if (!mainNode) continue;

    const branchFingerprint = nodeFingerprint(branchNode, lineage);
    const mainFingerprint = nodeFingerprint(mainNode);
    const baselineFingerprint = baseline?.[branchNode.id];

    if (branchFingerprint === mainFingerprint) {
      merged.set(targetId, mainNode);
      changes.push({ kind: "unchanged", nodeId: branchNode.id, targetId });
      continue;
    }

    if (!hasBaseline || baselineFingerprint === undefined) {
      // Without a baseline there is no way to prove which side edited what, so
      // the difference is surfaced for review instead of being applied.
      conflicts.push({
        kind: "both_changed",
        nodeId: branchNode.id,
        detail:
          "This branch was forked before merge baselines were recorded. Review the difference before merging.",
        branchValue: branchFingerprint,
        mainValue: mainFingerprint,
      });
      continue;
    }

    if (branchFingerprint === baselineFingerprint) {
      // The branch still holds the pre-fork copy; main moved on.
      merged.set(targetId, mainNode);
      changes.push({ kind: "unchanged", nodeId: branchNode.id, targetId });
      continue;
    }

    if (mainFingerprint !== baselineFingerprint) {
      conflicts.push({
        kind: "both_changed",
        nodeId: branchNode.id,
        detail: "Both the branch and the target changed this node.",
        branchValue: branchFingerprint,
        mainValue: mainFingerprint,
      });
      continue;
    }

    merged.set(targetId, {
      ...branchNode,
      id: targetId,
      forked_from_node_id: undefined,
    } as T);
    changes.push({
      kind: "updated",
      nodeId: branchNode.id,
      targetId,
      fields: changedFields(mainNode, branchNode),
    });
  }

  const keptFromMain = mainNodes.filter((node) => !resolvedMainIds.has(node.id)).length;
  const summary = {
    added: changes.filter((change) => change.kind === "added").length,
    updated: changes.filter((change) => change.kind === "updated").length,
    unchanged: changes.filter((change) => change.kind === "unchanged").length,
    keptFromMain,
  };

  // A conflict in the node pass already decides the outcome: report it without
  // walking edges, which can only add noise about nodes that were never merged.
  if (conflicts.length > 0) {
    return { nodes: [], rootNodeId: null, conflicts, changes, summary };
  }

  // Remap edges branch id → target id, then check every edge resolves.
  const remap = (id: string | null | undefined): string | null => {
    if (!id) return null;
    const added = additionIds.get(id);
    if (added && merged.has(added)) return added;
    if (merged.has(id)) return id;
    const mapped = lineage.get(id);
    if (mapped && merged.has(mapped)) return mapped;
    return null;
  };

  for (const node of merged.values()) {
    const next = { ...node } as T;
    for (const key of ["if_true_node_id", "if_false_node_id"] as const) {
      const current = node[key] as string | null | undefined;
      if (!current) {
        (next as Record<string, unknown>)[key] = null;
        continue;
      }
      const resolved = remap(current);
      if (!resolved) {
        conflicts.push({
          kind: "dangling_edge",
          nodeId: node.id,
          detail: `An answer points at a node that is not in the merged result (${current}).`,
        });
        continue;
      }
      (next as Record<string, unknown>)[key] = resolved;
    }
    merged.set(node.id, next);
  }

  const requestedRoot = branchRootId ?? mainRootId;
  const rootNodeId = requestedRoot ? remap(requestedRoot) : null;
  if (requestedRoot && !rootNodeId) {
    conflicts.push({
      kind: "missing_root",
      nodeId: requestedRoot,
      detail: "The starting question of this branch is not part of the merged result.",
    });
  }

  const combined: MergePlan<T> = {
    // A conflict means the caller must not write anything.
    nodes: conflicts.length > 0 ? [] : [...merged.values()],
    rootNodeId: conflicts.length > 0 ? null : rootNodeId,
    conflicts,
    changes,
    summary,
  };
  if (strategy !== "squash" || conflicts.length > 0) return combined;

  // Squash is a deliberate snapshot replacement, not a second conflict
  // resolver. Reuse the lineage and fresh-id allocations from the three-way
  // pass, but discard target-only nodes and validate the resulting graph.
  const squashIds = new Map<string, string>();
  for (const branchNode of branchNodes) {
    const targetId = lineage.get(branchNode.id) ?? additionIds.get(branchNode.id);
    if (targetId) squashIds.set(branchNode.id, targetId);
  }
  const squashNodes = new Map<string, T>();
  const squashChanges: MergeChange[] = [];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const branchNode of branchNodes) {
    const targetId = squashIds.get(branchNode.id);
    if (!targetId) continue;
    squashNodes.set(targetId, {
      ...branchNode,
      id: targetId,
      forked_from_node_id: undefined,
    } as T);
    const mainNode = lineage.has(branchNode.id) ? mainById.get(lineage.get(branchNode.id)!) : undefined;
    if (!mainNode) {
      added += 1;
      squashChanges.push({ kind: "added", nodeId: branchNode.id });
    } else if (nodeFingerprint(branchNode, lineage) === nodeFingerprint(mainNode)) {
      unchanged += 1;
      squashChanges.push({ kind: "unchanged", nodeId: branchNode.id, targetId });
    } else {
      updated += 1;
      squashChanges.push({
        kind: "updated",
        nodeId: branchNode.id,
        targetId,
        fields: changedFields(mainNode, branchNode),
      });
    }
  }

  const squashConflicts: MergeConflict[] = [];
  const squashRemap = (id: string | null | undefined): string | null => {
    if (!id) return null;
    const mapped = squashIds.get(id) ?? lineage.get(id);
    if (mapped && squashNodes.has(mapped)) return mapped;
    if (squashNodes.has(id)) return id;
    return null;
  };
  for (const node of [...squashNodes.values()]) {
    const next = { ...node } as T;
    for (const key of ["if_true_node_id", "if_false_node_id"] as const) {
      const current = node[key] as string | null | undefined;
      if (!current) {
        (next as Record<string, unknown>)[key] = null;
        continue;
      }
      const resolved = squashRemap(current);
      if (!resolved) {
        squashConflicts.push({
          kind: "dangling_edge",
          nodeId: node.id,
          detail: `An answer points at a node that is not in the squashed result (${current}).`,
        });
        continue;
      }
      (next as Record<string, unknown>)[key] = resolved;
    }
    squashNodes.set(node.id, next);
  }

  const squashRequestedRoot = branchRootId ?? mainRootId;
  const squashRootNodeId = squashRequestedRoot ? squashRemap(squashRequestedRoot) : null;
  if (squashRequestedRoot && !squashRootNodeId) {
    squashConflicts.push({
      kind: "missing_root",
      nodeId: squashRequestedRoot,
      detail: "The starting question of this branch is not part of the squashed result.",
    });
  }

  return {
    nodes: squashConflicts.length > 0 ? [] : [...squashNodes.values()],
    rootNodeId: squashConflicts.length > 0 ? null : squashRootNodeId,
    conflicts: squashConflicts,
    changes: squashChanges,
    summary: { added, updated, unchanged, keptFromMain },
  };
}

/** What merging would change — used by the compare view. */
export function compareBranchWithMain<T extends MergeNode>(
  mainNodes: readonly T[],
  branchNodes: readonly T[],
): { added: string[]; changed: string[]; onlyOnTarget: string[] } {
  const mainById = new Map(mainNodes.map((node) => [node.id, node] as const));
  const lineage = new Map<string, string>();
  for (const node of branchNodes) {
    if (node.forked_from_node_id && mainById.has(node.forked_from_node_id)) {
      lineage.set(node.id, node.forked_from_node_id);
    }
  }

  const lineageTargets = new Set(lineage.values());
  const branchIds = new Set(branchNodes.map((node) => node.id));

  const added = branchNodes
    .filter((node) => !node.forked_from_node_id || !mainById.has(node.forked_from_node_id))
    .map((node) => node.id);
  const changed = branchNodes
    .filter((node) => {
      const target = node.forked_from_node_id ? mainById.get(node.forked_from_node_id) : undefined;
      if (!target) return false;
      return nodeFingerprint(node, lineage) !== nodeFingerprint(target);
    })
    .map((node) => node.id);
  const onlyOnTarget = mainNodes
    .filter((node) => !lineageTargets.has(node.id) && !branchIds.has(node.id))
    .map((node) => node.id);

  return { added, changed, onlyOnTarget };
}
