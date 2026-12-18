import { idb } from "./db";

/**
 * Refresh only local records explicitly owned by the active account.
 * Other accounts, unowned legacy records, profile/settings preferences and
 * cloud data are retained. The database operation is transactional.
 */
export async function refreshLocalData(ownerId: string): Promise<Record<string, number>> {
  if (!ownerId) throw new Error("An active account owner is required.");
  return idb.clearOwnedLocalData(ownerId);
}
