import { idb } from "./db";
import type { Brain, Post } from "./types";
import { isVisibleLocalBrain } from "./local-brain-visibility";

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
 * Read only the active account's device-local Brains and posts.
 * Unowned legacy rows, cloud stubs and other accounts' rows are excluded.
 * Storage errors propagate so the UI can distinguish failure from no matches.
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
