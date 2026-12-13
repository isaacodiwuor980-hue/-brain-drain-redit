import { idb } from "./db";
import { env } from "./env";
import { getVerifiedAuthToken } from "./verified-auth-token";
import { getBrain } from "./api/brains";
import type { Brain, BrainData, Node } from "./types";

type CachedBrain = Brain & { __cloudMetadataOnly?: boolean };

/**
 * Load a locally owned brain only after checking its owner. Cloud items that
 * are not already local are fetched through the server's visibility-checked
 * detail endpoint and are not written into the local editable store.
 */
export async function loadBrainData(brainId: string, ownerId: string): Promise<BrainData | null> {
  if (!ownerId) throw new Error("Sign in or continue as a guest before opening a local brain.");
  const brain = await idb.getStrict<CachedBrain>("brains", brainId);
  const isLegacyDevelopmentSample = brain?.title === "Solar Panel Installation Expert" ||
    brain?.title === "Medical Triage - Fever Pathway";
  if (!import.meta.env.DEV && (brain?.isDevelopmentSample === true || isLegacyDevelopmentSample)) {
    throw new Error("Development sample Brains are not available in production.");
  }
  if (brain && !brain.__cloudMetadataOnly && brain.localOwnerId === ownerId) {
    const nodes = (await idb.getAllStrict<Node>("nodes"))
      .filter((node) => node.brain_id === brainId && node.localOwnerId === ownerId);
    return { brain, nodes };
  }

  // A cloud response may be public or belong to the current account. The
  // server performs the visibility and identity checks; never trust an
  // unowned local cache record as evidence that the active account owns it.
  if (!env.apiEnabled) {
    if (brain) throw new Error("This brain belongs to another or unverified account.");
    return null;
  }
  const isGuestOwner = ownerId.startsWith("guest-") || ownerId.startsWith("guest:");
  const token = isGuestOwner ? null : await getVerifiedAuthToken(ownerId);
  const detail = await getBrain(brainId, undefined, token);
  // A local edit may complete while this network request is in flight.
  // Recheck ownership after the await so stale cloud data never wins.
  const latestLocal = await idb.getStrict<CachedBrain>("brains", brainId);
  if (latestLocal && !latestLocal.__cloudMetadataOnly && latestLocal.localOwnerId === ownerId &&
      (import.meta.env.DEV || (latestLocal.isDevelopmentSample !== true &&
        latestLocal.title !== "Solar Panel Installation Expert" &&
        latestLocal.title !== "Medical Triage - Fever Pathway"))) {
    const localNodes = (await idb.getAllStrict<Node>("nodes"))
      .filter((node) => node.brain_id === brainId && node.localOwnerId === ownerId);
    return { brain: latestLocal, nodes: localNodes };
  }
  if (!detail?.brain || detail.brain.id !== brainId || !Array.isArray(detail.nodes)) {
    if (brain) throw new Error("This brain belongs to another or unverified account.");
    return null;
  }
  return { brain: detail.brain, nodes: detail.nodes };
}
