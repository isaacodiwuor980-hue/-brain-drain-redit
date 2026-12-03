import { idb } from "./db";
import type { Brain, Node, Reputation, XPEvent } from "./types";

/** Stores containing an explicit local owner field; unowned rows are excluded. */
export const LOCAL_EXPORT_STORES = [
  "missions",
  "milestones",
  "comments",
  "conversations",
  "messages",
  "notifications",
  "communities",
  "checkins",
  "habits",
  "xp_events",
] as const;

type OwnerRecord = { localOwnerId?: string; authorId?: string };

/**
 * Export the supported owner-scoped browser records for the active account.
 * Legacy records without ownership markers are retained but excluded.
 * This is not a complete account export or backup.
 */
export async function collectLocalExport(ownerId: string) {
  if (!ownerId) throw new Error("An active account owner is required for local export.");
  const data: Record<string, unknown[]> = {};

  const { brains, nodes } = await idb.readBrainExportSnapshot<Brain, Node>(ownerId);
  data.brains = brains;
  data.nodes = nodes;

  for (const store of LOCAL_EXPORT_STORES) {
    const records = await idb.getAllStrict<OwnerRecord & Record<string, unknown>>(store);
    data[store] = records.filter((record) => {
      if (store === "habits") return record.authorId === ownerId;
      return record.localOwnerId === ownerId;
    });
  }

  const reputation = await idb.getStrict<Reputation>("reputation", "me");
  data.reputation = reputation?.localOwnerId === ownerId ? [reputation] : [];

  return {
    exportedAt: new Date().toISOString(),
    scope: "active-account-owned-local-records-only",
    notice: "This export contains only supported local records with an explicit owner match for the active account. It excludes unowned legacy data, cloud data, posts, private settings and unlisted stores. It is not a complete account export or backup.",
    includedStores: ["brains", "nodes", ...LOCAL_EXPORT_STORES, "reputation"],
    data,
  };
}
