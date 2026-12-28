import { useEffect, useSyncExternalStore } from "react";
import { idb } from "@/lib/db";
import type { Post } from "@/lib/types";

export const LOCAL_POSTS_CHANGED_EVENT = "bd:local-posts-changed";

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
  return () => { listeners.delete(listener); };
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

/** Concurrent readers for the same owner share one IndexedDB read. */
export async function loadMyPosts(ownerId: string, options: { force?: boolean } = {}): Promise<void> {
  if (!ownerId) return;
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

/** Delete only a post explicitly owned by the active account. */
export async function deleteMyLocalPost(ownerId: string, postId: string): Promise<void> {
  if (!ownerId) throw new Error("Your account is not available yet. Please try again.");
  const currentPosts = state.ownerId === ownerId ? state.posts : await loadOwned(ownerId);
  const target = currentPosts.find((post) => post.id === postId);
  if (!target || target.localOwnerId !== ownerId) {
    throw new Error("Only a post owned by the active account can be deleted here.");
  }
  const revision = ++storeRevision;
  emit({ ownerId, posts: currentPosts.filter((post) => post.id !== postId), isLoading: false });
  try {
    await idb.deleteStrict("posts", postId);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(LOCAL_POSTS_CHANGED_EVENT, { detail: { ownerId, postId } }));
    }
    if (storeRevision !== revision || activeLoadKey !== ownerId) return;
  } catch (error) {
    if (storeRevision === revision && activeLoadKey === ownerId) {
      emit({ ownerId, posts: currentPosts, isLoading: false });
    }
    throw error;
  }
}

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
      if (ownerId) await loadMyPosts(ownerId, { force: true });
    },
    remove: async (postId: string) => {
      if (!ownerId) throw new Error("Your account is not available yet. Please try again.");
      await deleteMyLocalPost(ownerId, postId);
    },
  };
}
