import { idb } from "./db";
import { env } from "./env";
import { getVerifiedAuthToken } from "./verified-auth-token";
import { getBrain } from "./api/brains";
import { isOwnedCloudBrain, isPublicCloudBrain } from "./cloud-brain-policy";
import type { BrainData } from "./types";
import {
  isOwnedLocalBrain,
  isStoredBrain,
  isStoredNode,
  type StoredBrain,
} from "./local-record-policy";
import { loadLocalBrainData } from "./local-brain-access";

/**
 * Load a locally owned brain only after checking its owner. Cloud items that
 * are not already local are fetched through the server's visibility-checked
 * detail endpoint and are not written into the local editable store.
 */
export async function loadBrainData(brainId: string, ownerId: string): Promise<BrainData | null> {
  if (!ownerId) throw new Error("Sign in or continue as a guest before opening a local brain.");
  const brain = await idb.getStrict<StoredBrain>("brains", brainId);

  // A non-metadata local row is editable data, not a cloud cache hint. Never
  // silently filter its foreign nodes or let it fall through to another
  // account's cloud response. Strict loading also rejects malformed rows.
  if (brain && !brain.__cloudMetadataOnly) {
    if (!isStoredBrain(brain) || brain.id !== brainId) {
      throw new Error("This brain record is malformed or does not match the requested Brain.");
    }
    if (!isOwnedLocalBrain(brain, ownerId)) {
      throw new Error("This brain belongs to another or unverified account.");
    }
    return loadLocalBrainData(brainId, ownerId);
  }
  if (brain && !isStoredBrain(brain)) {
    throw new Error("This cloud cache record is malformed.");
  }

  if (!env.apiEnabled) {
    if (brain) throw new Error("This brain belongs to another or unverified account.");
    return null;
  }
  const isGuestOwner = ownerId.startsWith("guest-") || ownerId.startsWith("guest:");
  const token = isGuestOwner ? null : await getVerifiedAuthToken(ownerId);
  const detail = await getBrain(brainId, undefined, token);

  // A local edit may complete while this network request is in flight. Recheck
  // ownership after the await so stale cloud data never wins. If another
  // account's local row appeared during the request, fail closed as well.
  const latestLocal = await idb.getStrict<StoredBrain>("brains", brainId);
  if (latestLocal && !latestLocal.__cloudMetadataOnly) {
    if (!isStoredBrain(latestLocal) || latestLocal.id !== brainId) {
      throw new Error("This brain record changed or became malformed while loading.");
    }
    if (!isOwnedLocalBrain(latestLocal, ownerId)) {
      throw new Error("This brain belongs to another or unverified account.");
    }
    return loadLocalBrainData(brainId, ownerId);
  }
  if (latestLocal && !isStoredBrain(latestLocal)) {
    throw new Error("This cloud cache record changed or became malformed while loading.");
  }

  if (detail?.source !== "supabase" || !detail.brain || detail.brain.id !== brainId || !Array.isArray(detail.nodes)) {
    if (brain || latestLocal) throw new Error("This brain belongs to another or unverified account.");
    return null;
  }
  if (
    !isStoredBrain(detail.brain) ||
    detail.nodes.some((node) => !isStoredNode(node) || node.brain_id !== brainId) ||
    new Set(detail.nodes.map((node) => node.id)).size !== detail.nodes.length
  ) {
    throw new Error("The cloud Brain response is malformed or does not match the requested Brain.");
  }
  const isPublic = isPublicCloudBrain(detail.brain);
  const isPrivateOwner = detail.brain.isPublic === false &&
    !isGuestOwner && isOwnedCloudBrain(detail.brain, ownerId);
  if (!isPublic && !isPrivateOwner) {
    throw new Error("The cloud Brain is not visible to the active account.");
  }

  // A server response is read-only evidence, never proof of device ownership.
  // Strip owner-like fields even if a upstream row contains them, and mark the
  // Brain so runtime/editor code cannot mistake it for a local branch owner.
  const cloudBrain: StoredBrain = { ...detail.brain };
  delete cloudBrain.localOwnerId;
  delete cloudBrain.__cloudMetadataOnly;
  const cloudNodes = detail.nodes.map((node) => {
    const cloudNode = { ...node };
    delete cloudNode.localOwnerId;
    return cloudNode;
  });
  cloudBrain.__cloudMetadataOnly = true;
  return { brain: cloudBrain, nodes: cloudNodes };
}
