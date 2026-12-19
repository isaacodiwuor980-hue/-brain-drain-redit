import { idb } from "./db";
import type { Brain, Node, Reputation } from "./types";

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
  "branches",
  "skills",
  "realtime_sessions",
  "library_entries",
  "boards",
  "pins",
  "pathways",
  "daily_challenges",
  "user_challenge_attempts",
] as const;

type OwnerRecord = {
  id?: string;
  localOwnerId?: string;
  authorId?: string;
  userId?: string;
  ownerId?: string;
  hostUserId?: string;
  curatedBy?: string;
  brain_id?: string;
  isDevelopmentSample?: boolean;
  title?: string;
  description?: string;
  missionId?: string;
  conversationId?: string;
};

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
  const ownedBrainIds = new Set(brains.map((brain) => brain.id));

  const developmentMissionIds = new Set<string>();
  const legacySampleMissionTitles = new Set(["Master React Architecture", "Build a SaaS Product"]);
  const legacySampleCommunityIds = new Set(["c1", "c2", "c3", "c4", "c5"]);
  const legacySampleConversationIds = new Set(["conv-1", "conv-2"]);

  for (const store of LOCAL_EXPORT_STORES) {
    const records = await idb.getAllStrict<OwnerRecord & Record<string, unknown>>(store);
    const owned = records.filter((record) => {
      if (store === "habits" || store === "pathways") return record.authorId === ownerId;
      if (store === "stories" || store === "user_challenge_attempts") return record.userId === ownerId;
      if (store === "realtime_sessions") return record.hostUserId === ownerId;
      if (store === "library_entries") return record.curatedBy === ownerId;
      if (store === "boards" || store === "pins") return record.ownerId === ownerId;
      if (store === "branches") {
        return ownedBrainIds.has(String(record.brain_id)) &&
          (record.localOwnerId === undefined || record.localOwnerId === ownerId);
      }
      return record.localOwnerId === ownerId;
    });

    if (store === "missions") {
      for (const record of owned) {
        if (
          record.isDevelopmentSample === true ||
          legacySampleMissionTitles.has(String(record.title ?? "")) ||
          String(record.description ?? "").startsWith("Development sample:")
        ) {
          if (typeof record.id === "string") developmentMissionIds.add(record.id);
        }
      }
    }

    data[store] = owned.filter((record) => {
      if (record.isDevelopmentSample === true) return false;
      if (store === "missions") {
        return !legacySampleMissionTitles.has(String(record.title ?? "")) &&
          !String(record.description ?? "").startsWith("Development sample:");
      }
      if (store === "milestones") return !developmentMissionIds.has(String(record.missionId ?? ""));
      if (store === "communities") return !legacySampleCommunityIds.has(String(record.id ?? ""));
      if (store === "conversations") return !legacySampleConversationIds.has(String(record.id ?? ""));
      if (store === "messages") {
        return !["msg-1", "msg-2"].includes(String(record.id ?? "")) &&
          !legacySampleConversationIds.has(String(record.conversationId ?? ""));
      }
      if (store === "notifications") return !/^notif-[1-5]$/.test(String(record.id ?? ""));
      return true;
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
