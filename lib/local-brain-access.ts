import { idb } from "./db";
import type { BrainData, Node } from "./types";
import {
  isOwnedLocalBrain,
  isOwnedLocalNode,
  isStoredBrain,
  isStoredNode,
  type StoredBrain,
} from "./local-record-policy";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one device-local Brain and its nodes without consulting the cloud.
 * Foreign, unowned, cloud-metadata-only and hidden sample records fail closed.
 * The caller must handle a storage error; it is never converted to an empty Brain.
 */
export async function loadLocalBrainData(
  brainId: string,
  ownerId: string | null | undefined,
): Promise<BrainData | null> {
  if (!ownerId) throw new Error("Sign in or continue as a guest before opening a local brain.");
  if (!brainId) return null;

  const brain = await idb.getStrict<StoredBrain>("brains", brainId);
  if (!brain) return null;
  if (!isStoredBrain(brain) || brain.id !== brainId) {
    throw new Error("This brain record is malformed or does not match the requested Brain.");
  }
  if (!isOwnedLocalBrain(brain, ownerId)) {
    throw new Error("This brain belongs to another or unverified account.");
  }

  const storedNodes = await idb.getAllStrict<unknown>("nodes");
  if (!Array.isArray(storedNodes)) {
    throw new Error("The local node cache has an invalid shape.");
  }
  // Only rows explicitly associated with the requested Brain are authorization
  // evidence. Ignore unrelated accounts' rows, but never silently omit a
  // malformed or foreign row that claims to belong to this Brain.
  const relatedNodes = storedNodes.filter((node) =>
    isObject(node) && node.brain_id === brainId,
  );
  if (relatedNodes.some((node) =>
    !isStoredNode(node) || !isOwnedLocalNode(node, ownerId, brainId))) {
    throw new Error("This Brain contains nodes that are not available to the active account.");
  }
  const nodes = relatedNodes as Node[];

  // Re-read the Brain after the node read. If ownership, visibility or identity
  // changed during the transaction boundary, never return the earlier projection.
  const latest = await idb.getStrict<StoredBrain>("brains", brainId);
  if (!latest || !isStoredBrain(latest) || latest.id !== brainId ||
      !isOwnedLocalBrain(latest, ownerId)) {
    throw new Error("This brain changed ownership or visibility while it was being loaded.");
  }
  if (nodes.some((node) => !isOwnedLocalNode(node, ownerId, brainId))) {
    throw new Error("This Brain's nodes changed ownership while it was being loaded.");
  }
  return { brain: latest, nodes };
}
