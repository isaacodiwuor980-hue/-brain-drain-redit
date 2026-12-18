import { idb } from "./db";

/**
 * Refreshes local content for one account.
 *
 * F6: this used to clear 18 object stores device-wide, which wiped *every*
 * account's local data on a shared browser behind nothing but the
 * `im admin` phrase. It now routes through the owner-scoped primitive:
 * only rows explicitly owned by `ownerId` (plus nodes/branches of that
 * account's Brains) are removed, so other accounts on this browser and
 * unowned legacy rows are preserved. Profile and settings stores were never
 * in scope and stay untouched.
 */
export async function refreshLocalData(ownerId: string): Promise<Record<string, number>> {
  if (!ownerId) throw new Error("An active account owner is required to refresh local data.");
  return idb.clearOwnedLocalData(ownerId);
}
