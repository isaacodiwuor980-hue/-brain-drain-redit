import { idb } from "./db";
import type { Brain, Post } from "./types";
import { isVisibleLocalBrain } from "./local-brain-visibility";

/**
 * Owner-scoped local search reader (F1).
 *
 * The local-only build has no shared search. The Search screen previously
 * kept two empty arrays, so a user could never find their own Brains or
 * posts. This module is the replacement read path — and it is deliberately a
 * *reader*: it never writes to IndexedDB, so it is not part of the
 * single-writer registry.
 *
 * Ownership is the same rule the Library and Saved stores use: a record is
 * returned only when `localOwnerId === ownerId`. Brains also drop
 * cloud-metadata stubs and preview samples; posts drop legacy rows that carry
 * no owner, so another account on this browser (or an unowned legacy row) can
 * never appear in the active account's results.
 */

type StoredBrain = Brain & { __cloudMetadataOnly?: boolean };

export function isOwnedLocalBrain(brain: StoredBrain, ownerId: string): boolean {
  return brain.localOwnerId === ownerId && !brain.__cloudMetadataOnly && isVisibleLocalBrain(brain);
}

export function isOwnedLocalPost(post: Post, ownerId: string): boolean {
  return post.localOwnerId === ownerId;
}

export interface LocalSearchRecords {
  brains: Brain[];
  posts: Post[];
}

/**
 * Read the active account's local Brains and posts for on-device search.
 * Returns empty lists when there is no owner. Storage failures propagate so
 * the caller can show a "could not read" state instead of a false empty result.
 */
export async function loadLocalSearchRecords(ownerId: string | null | undefined): Promise<LocalSearchRecords> {
  if (!ownerId) return { brains: [], posts: [] };
  const [storedBrains, storedPosts] = await Promise.all([
    idb.getAllStrict<StoredBrain>("brains"),
    idb.getAllStrict<Post>("posts"),
  ]);
  return {
    brains: storedBrains
      .filter((brain) => isOwnedLocalBrain(brain, ownerId))
      .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)),
    posts: storedPosts
      .filter((post) => isOwnedLocalPost(post, ownerId))
      .sort((a, b) => b.createdAt - a.createdAt),
  };
}
