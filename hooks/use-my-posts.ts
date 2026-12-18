import { useEffect, useSyncExternalStore } from "react";
import { idb } from "@/lib/db";
import type { Post } from "@/lib/types";

/**
 * The reader for the active account's own on-device posts (F2).
 *
 * When shared posting is gated (the default build), `addPost` writes the post
 * to IndexedDB and returns `saved-locally` — the server-backed feed never
 * returns it. Without a reader the composer appeared to succeed and the post
 * was unreachable. This module store mirrors `hooks/use-saved-posts.ts`:
 * one owner-scoped read per account shared by every subscriber, never one
 * IndexedDB read per row.
 *
 * Ownership is `post.localOwnerId === ownerId`, the same rule `addPost`
 * writes and `clearOwnedLocalData` clears. Unowned legacy rows are excluded.
 */

interface MyPostsState {
  ownerId: string | null;
  posts: Post[];
  isLoading: boolean;
}

let state: MyPostsState = { ownerId: null, posts: [], isLoading: false };
let activeLoadKey: string | null = null;
let storeRevision = 0;
const listeners = new Set<() => void>();

function emit(next: MyPostsState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): MyPostsState {
  return state;
}

async function loadOwned(ownerId: string): Promise<Post[]> {
  const all = await idb.getAllStrict<Post>("posts");
  return all
    .filter((post) => post.localOwnerId === ownerId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Loads the active account's on-device posts. Concurrent callers share a read. */
export async function loadMyPosts(ownerId: string, options: { force?: boolean } = {}): Promise<void> {
  const key = ownerId;
  if (!options.force && activeLoadKey === key) return;
  activeLoadKey = key;
  const revision = ++storeRevision;
  const currentPosts = state.ownerId === ownerId ? state.posts : [];
  emit({ ownerId, posts: currentPosts, isLoading: true });
  try {
    const posts = await loadOwned(ownerId);
    if (activeLoadKey !== key || storeRevision !== revision) return;
    emit({ ownerId, posts, isLoading: false });
  } catch (error) {
    if (activeLoadKey !== key || storeRevision !== revision) return;
    console.error("Your on-device posts could not be loaded:", error);
    emit({ ownerId, posts: [], isLoading: false });
  }
}

/** Deletes one post the active account owns. Refuses another owner's row. */
export async function deleteMyLocalPost(ownerId: string, postId: string): Promise<void> {
  const currentPosts = state.ownerId === ownerId ? state.posts : await loadOwned(ownerId);
  const target = currentPosts.find((post) => post.id === postId);
  // Only an explicitly owned row can be deleted from this surface.
  if (!target || target.localOwnerId !== ownerId) {
    throw new Error("Only a post owned by the active account can be deleted here.");
  }
  storeRevision += 1;
  emit({ ownerId, posts: currentPosts.filter((post) => post.id !== postId), isLoading: false });
  try {
    await idb.deleteStrict("posts", postId);
  } catch (error) {
    emit({ ownerId, posts: currentPosts, isLoading: false });
    throw error;
  }
}

/** Test hook: forgets module state between cases. */
export function resetMyPostsStoreForTests(): void {
  state = { ownerId: null, posts: [], isLoading: false };
  activeLoadKey = null;
  storeRevision = 0;
  listeners.clear();
}

export interface UseMyPostsResult {
  posts: Post[];
  isLoading: boolean;
  refresh: () => Promise<void>;
  remove: (postId: string) => Promise<void>;
}

export function useMyPosts(ownerId: string | null | undefined): UseMyPostsResult {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!ownerId) return;
    void loadMyPosts(ownerId);
  }, [ownerId]);

  const posts = snapshot.ownerId === ownerId ? snapshot.posts : [];
  const isLoading = Boolean(ownerId) && (snapshot.ownerId !== ownerId || snapshot.isLoading);

  return {
    posts,
    isLoading,
    refresh: async () => {
      if (!ownerId) return;
      await loadMyPosts(ownerId, { force: true });
    },
    remove: async (postId: string) => {
      if (!ownerId) throw new Error("Your account is not available yet. Please try again.");
      await deleteMyLocalPost(ownerId, postId);
    },
  };
}
