/**
 * Release Immutability — real freeze enforcement (Brain Settings).
 *
 * When a Brain is released with `releaseImmutability`, its content
 * (title, description, category, tags and node set) is frozen: the exact
 * content at freeze time is captured as a fingerprint and every later
 * content save is rejected unless the owner first turns Release
 * Immutability off. Turning the setting off is itself always allowed (the
 * unfreeze save carries `releaseImmutability: false`).
 *
 * Enforcement is device-local — labelled "on this device" in the UI
 * (AGENTS.md: offline/local state must be labelled local).
 */
import type { Brain, BrainData, Branch, Node } from "./types";
import { idb } from "./db";

export const FROZEN_MESSAGE =
  "This Brain is released and frozen on this device (Release Immutability). Turn the setting off in Brain Settings to edit it.";

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** Non-cryptographic FNV-1a — fingerprint integrity only, not a security hash. */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Fingerprint of the user-editable content of a Brain (identity-free). */
export function brainContentFingerprint(
  brain: Pick<Brain, "title" | "description" | "category" | "tags">,
  nodes: Array<
    Pick<
      Node,
      | "id"
      | "node_type"
      | "question_text"
      | "result_text"
      | "next_steps"
      | "if_true_node_id"
      | "if_false_node_id"
    >
  >,
): string {
  const content = {
    title: brain.title ?? "",
    description: brain.description ?? "",
    category: brain.category ?? "",
    tags: brain.tags ?? [],
    nodes: [...nodes]
      .map((n) => ({
        id: n.id,
        node_type: n.node_type,
        question_text: n.question_text ?? "",
        result_text: n.result_text ?? "",
        next_steps: n.next_steps ?? "",
        if_true_node_id: n.if_true_node_id ?? null,
        if_false_node_id: n.if_false_node_id ?? null,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
  return fnv1a(stableStringify(content));
}

/**
 * True when `incoming` is a content change against a frozen Brain.
 * The unfreeze save (incoming.releaseImmutability === false) is allowed.
 */
export function isFrozenEdit(
  existing: Pick<Brain, "releaseImmutability" | "releasedFingerprint">,
  incoming: Pick<Brain, "releaseImmutability">,
  incomingBrain: Pick<Brain, "title" | "description" | "category" | "tags">,
  incomingNodes: Array<
    Pick<
      Node,
      | "id"
      | "node_type"
      | "question_text"
      | "result_text"
      | "next_steps"
      | "if_true_node_id"
      | "if_false_node_id"
    >
  >,
): boolean {
  if (!existing.releaseImmutability) return false;
  if (incoming.releaseImmutability === false) return false;
  return brainContentFingerprint(incomingBrain, incomingNodes) !== existing.releasedFingerprint;
}

/**
 * Capture/clear the released fingerprint across freeze transitions.
 * Returns the Brain record to persist.
 */
export function applyReleasedFingerprint<T extends Brain>(
  existing: Pick<Brain, "releaseImmutability"> | null | undefined,
  incoming: T,
  incomingNodes: Array<
    Pick<
      Node,
      | "id"
      | "node_type"
      | "question_text"
      | "result_text"
      | "next_steps"
      | "if_true_node_id"
      | "if_false_node_id"
    >
  >,
): T {
  const wasFrozen = existing?.releaseImmutability === true;
  const nowFrozen = incoming.releaseImmutability === true;
  if (nowFrozen && !wasFrozen) {
    return { ...incoming, releasedFingerprint: brainContentFingerprint(incoming, incomingNodes) };
  }
  if (!nowFrozen && wasFrozen) {
    const { releasedFingerprint: _dropped, ...rest } = incoming;
    return rest as T;
  }
  return incoming;
}

/** Apply the freeze policy to an existing row without performing I/O. */
export function prepareBrainSave<T extends Brain>(
  existing: Brain | null | undefined,
  incoming: T,
  incomingNodes: Node[],
): T {
  if (existing && isFrozenEdit(existing, incoming, incoming, incomingNodes)) {
    throw new Error(FROZEN_MESSAGE);
  }
  return applyReleasedFingerprint(existing, incoming, incomingNodes);
}

/**
 * The single write gate for Brain content + settings: rejects edits to a
 * frozen Brain (releaseImmutability) unless the save unfreezes it, and
 * maintains the release fingerprint across freeze transitions. Every save
 * path (useDatabase's saveBrainData, Drawer settings) goes through here.
 */
export async function saveBrainGuarded(
  brain: Brain,
  nodes: Node[],
  ownerId: string | null,
): Promise<void> {
  if (!ownerId) {
    throw new Error("Brain ownership could not be verified for this account.");
  }
  await idb.saveBrainWithNodes(brain, nodes, ownerId, (existing, incomingBrain, incomingNodes) =>
    prepareBrainSave(existing, incomingBrain, incomingNodes),
  );
}

/**
 * Save a branch snapshot through the same transaction-local freeze policy.
 * Branch edits do not rewrite the Brain metadata; the policy checks the
 * current stored Brain and the exact detached node snapshot being replaced.
 */
export async function saveBrainGuardedBranch(
  brain: Brain,
  branchId: string,
  nodes: Node[],
  rootNodeId: string | null,
  ownerId: string | null,
): Promise<void> {
  if (!ownerId) {
    throw new Error("Brain ownership could not be verified for this account.");
  }
  await idb.saveLocalBrainBranchSnapshot<Brain, Branch, Node>(
    brain.id,
    branchId,
    ownerId,
    nodes,
    rootNodeId,
    (existing, incomingNodes) => prepareBrainSave(existing, existing, incomingNodes),
  );
}

/** Save an import batch with the same freeze policy in one transaction. */
export async function saveBrainGuardedBatch(data: BrainData[], ownerId: string): Promise<void> {
  const ownedData = data.map((item) => ({
    ...item,
    brain: { ...item.brain, localOwnerId: ownerId },
  }));
  await idb.saveBrainDataBatch(ownedData, ownerId, (existing, brain, nodes) =>
    prepareBrainSave(existing, brain, nodes),
  );
}
