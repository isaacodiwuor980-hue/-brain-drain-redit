import { idb } from "./db";
import type { Brain, Post } from "./types";
import {
  isOwnedLocalBrain,
  isOwnedLocalPost,
  type StoredBrain,
} from "./local-record-policy";

export { isOwnedLocalBrain, isOwnedLocalPost } from "./local-record-policy";

export interface LocalSearchRecords {
  brains: Brain[];
  posts: Post[];
}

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
