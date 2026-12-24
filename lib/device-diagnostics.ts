/**
 * Collect the diagnostics report from this device, for the signed-in account.
 *
 * Counts are per account: a shared browser must not show one person's record
 * counts to another, and unowned legacy rows are not counted at all.
 */
import { idb } from "./db";
import { collectDiagnostics, readBuildVersion, type DiagnosticsStore } from "./diagnostics";

const COUNTED_STORES = [
  { name: "Brains", store: "brains" },
  { name: "Posts", store: "posts" },
  { name: "Brain nodes", store: "nodes" },
  { name: "Practice scenarios", store: "daily_challenges" },
] as const;

async function countOwned(store: string, ownerId: string): Promise<number> {
  const rows = await idb.getAllStrict<{ localOwnerId?: string }>(store);
  return rows.filter((row) => row.localOwnerId === ownerId).length;
}

export async function collectDeviceDiagnostics(ownerId: string | null) {
  const storageAvailable =
    typeof navigator !== "undefined" && typeof navigator.storage?.estimate === "function";

  return collectDiagnostics({
    appVersion: readBuildVersion(),
    estimate: storageAvailable ? () => navigator.storage.estimate() : undefined,
    counts: ownerId
      ? async () => {
          const counts: DiagnosticsStore[] = [];
          for (const entry of COUNTED_STORES) {
            counts.push({ name: entry.name, count: await countOwned(entry.store, ownerId) });
          }
          return counts;
        }
      : undefined,
  });
}
