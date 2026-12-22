import { idb } from "./db";

/**
 * Remove only local records explicitly owned by the active account.
 * Shared browser settings, unowned legacy rows and other accounts are retained.
 */
export async function refreshLocalData(ownerId: string): Promise<Record<string, number>> {
  if (!ownerId.trim()) throw new Error("An active account owner is required.");
  return idb.clearOwnedLocalData(ownerId);
}
