import { useEffect, useMemo, useSyncExternalStore } from "react";
import { idb } from "@/lib/db";
import type { Post, SavedPost } from "@/lib/types";
import {
  SAVED_POST_STORE,
  createSavedPost,
  projectSavedPost,
  savedPostKey,
} from "@/lib/saved-posts";
import {
  isExplicitlyPublicCachedPost,
  isOwnedLocalPost,
  isStoredPost,
} from "@/lib/local-record-policy";

/**
 * The single reader/writer for saved posts.
 *
 * Why a module store instead of one hook per component: `PostCard` is mounted
 * once per feed row, so a per-instance loader would issue N IndexedDB reads and
 * N migration attempts for a single screen. This store loads once per
 * (account, legacy-ids) pair, keeps every card subscribed to the same snapshot,
 * and makes the Saved page and the bookmark buttons agree instantly.
 *
 * Nothing here talks to the API: `profiles` has no bookmark column, and the
 * release gates keep shared-post surfaces closed. Saves are device-local and
 * the UI says so.
 */

const MIGRATION_MARKER_PREFIX = "mindspool-saved-migrated:";

interface SavedStoreState {
  ownerId: string | null;
  items: SavedPost[];
  isLoading: boolean;
}

let state: SavedStoreState = { ownerId: null, items: [], isLoading: false };
let activeLoadKey: string | null = null;
const listeners = new Set<() => void>();

function emit(next: SavedStoreState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SavedStoreState {
  return state;
}

async function loadOwned(ownerId: string): Promise<SavedPost[]> {
  const [all, cachedPosts] = await Promise.all([
    idb.getAllStrict<SavedPost>(SAVED_POST_STORE),
    idb.getAllStrict<Post>("posts"),
  ]);
  const cachedById = new Map(cachedPosts.map((post) => [post.id, post]));
  return all
    .filter((item) => item.ownerId === ownerId)
    .map((item) => projectSavedPost(item, ownerId, cachedById.get(item.postId)))
    .filter((item): item is SavedPost => item !== null)
    .sort((a, b) => b.savedAt - a.savedAt);
}

function migrationMarker(ownerId: string): string {
  return `${MIGRATION_MARKER_PREFIX}${ownerId}`;
}

function hasMigrated(ownerId: string): boolean {
  try {
    return Boolean(globalThis.localStorage?.getItem(migrationMarker(ownerId)));
  } catch {
    return false;
  }
}

function markMigrated(ownerId: string): void {
  try {
    globalThis.localStorage?.setItem(migrationMarker(ownerId), "1");
  } catch {
    /* storage is optional */
  }
}

/**
 * Imports the legacy `profile.bookmarkedPostIds` array exactly once per account.
 *
 * Ids whose post is no longer in the local cache are kept as snapshot-less rows
 * so nothing the user saved disappears; the Saved screen labels those "not
 * available on this device" instead of inventing content. The marker stops a
 * re-import from resurrecting a save the user deliberately removed.
 */
async function migrateLegacyBookmarks(ownerId: string, legacyIds: string[]): Promise<void> {
  if (legacyIds.length === 0 || hasMigrated(ownerId)) return;
  const posts = await idb.getAllStrict<Post>("posts");
  const byId = new Map(posts.map((post) => [post.id, post]));
  const now = Date.now();
  const rows: SavedPost[] = [];
  legacyIds.forEach((postId, index) => {
    if (!postId) return;
    const cached = byId.get(postId);
    // Cached public/private state is not current visibility evidence. Only
    // explicitly owned local records may be copied into a legacy snapshot.
    const post = cached && isOwnedLocalPost(cached, ownerId) ? cached : undefined;
    const savedAt = now - index * 1000;
    rows.push(
      post
        ? createSavedPost(ownerId, post, savedAt, "owner-local")
        : {
            id: savedPostKey(ownerId, postId),
            ownerId,
            postId,
            savedAt,
            snapshot: { content: "", createdAt: 0 },
          },
    );
  });
  if (rows.length > 0) await idb.putAllStrict(SAVED_POST_STORE, rows);
  markMigrated(ownerId);
}

/**
 * Loads (and if needed migrates) one account's saved posts.
 * Safe to call repeatedly: concurrent callers share the same in-flight load.
 */
export async function loadSavedPosts(
  ownerId: string,
  legacyIds: string[] = [],
  options: { force?: boolean } = {},
): Promise<void> {
  const key = `${ownerId}|${[...legacyIds].sort().join(",")}`;
  if (!options.force && activeLoadKey === key) return;
  activeLoadKey = key;

  const currentItems = state.ownerId === ownerId ? state.items : [];
  emit({ ownerId, items: currentItems, isLoading: true });

  try {
    await migrateLegacyBookmarks(ownerId, legacyIds);
    const items = await loadOwned(ownerId);
    if (activeLoadKey !== key) return;
    emit({ ownerId, items, isLoading: false });
  } catch (error) {
    if (activeLoadKey !== key) return;
    console.error("Saved posts could not be loaded:", error);
    emit({ ownerId, items: [], isLoading: false });
  }
}

async function readOwnedSavedRow(ownerId: string, postId: string): Promise<SavedPost | null> {
  const stored = await idb.getStrict<SavedPost>(SAVED_POST_STORE, savedPostKey(ownerId, postId));
  if (!stored || stored.ownerId !== ownerId || stored.postId !== postId ||
      stored.id !== savedPostKey(ownerId, postId)) return null;
  return stored;
}

/** Saves or unsaves a post. Returns the new saved state. */
export async function toggleSavedPost(ownerId: string, post: Post): Promise<boolean> {
  if (!isStoredPost(post)) throw new Error("This post is malformed or unavailable to save.");
  const currentItems = state.ownerId === ownerId ? state.items : await loadOwned(ownerId);
  const existing = currentItems.find((item) => item.postId === post.id);

  if (existing) {
    const stored = await readOwnedSavedRow(ownerId, post.id);
    if (!stored) throw new Error("This saved row is not available to the active account.");
    emit({
      ownerId,
      items: currentItems.filter((item) => item.postId !== post.id),
      isLoading: false,
    });
    try {
      await idb.deleteStrict(SAVED_POST_STORE, stored.id);
      return false;
    } catch (error) {
      emit({ ownerId, items: currentItems, isLoading: false });
      throw error;
    }
  }

  // The UI object is only a hint. A cache row, when present, is authoritative;
  // otherwise only an explicitly public non-owned snapshot may be saved.
  const cached = await idb.getStrict<Post>("posts", post.id);
  if (cached && (!isStoredPost(cached) || cached.id !== post.id)) {
    throw new Error("This post has conflicting or malformed cache data.");
  }
  const candidate = cached ?? post;
  if (!cached && isOwnedLocalPost(candidate, ownerId)) {
    throw new Error("This local post must be verified in the device cache before saving.");
  }
  const source = cached && isOwnedLocalPost(cached, ownerId)
    ? "owner-local"
    : isExplicitlyPublicCachedPost(candidate) && (!cached || isExplicitlyPublicCachedPost(cached))
      ? "explicit-public"
      : null;
  if (!source) {
    throw new Error("This post is not available to save for the active account.");
  }
  const row = createSavedPost(ownerId, candidate, Date.now(), source);
  emit({ ownerId, items: [row, ...currentItems], isLoading: false });
  try {
    await idb.putStrict(SAVED_POST_STORE, row);
    return true;
  } catch (error) {
    emit({ ownerId, items: currentItems, isLoading: false });
    throw error;
  }
}

/** Removes a saved post by id (Saved screen row action). */
export async function removeSavedPost(ownerId: string, postId: string): Promise<void> {
  const currentItems = state.ownerId === ownerId ? state.items : [];
  const existing = currentItems.find((item) => item.postId === postId);
  if (!existing) return;
  const stored = await readOwnedSavedRow(ownerId, postId);
  if (!stored) throw new Error("This saved row is not available to the active account.");
  emit({
    ownerId,
    items: currentItems.filter((item) => item.postId !== postId),
    isLoading: false,
  });
  try {
    await idb.deleteStrict(SAVED_POST_STORE, stored.id);
  } catch (error) {
    emit({ ownerId, items: currentItems, isLoading: false });
    throw error;
  }
}

/** Test hook: forgets module state between cases. */
export function resetSavedPostsStoreForTests(): void {
  state = { ownerId: null, items: [], isLoading: false };
  activeLoadKey = null;
  listeners.clear();
}

export interface UseSavedPostsResult {
  items: SavedPost[];
  isLoading: boolean;
  isSaved: (postId: string) => boolean;
  toggleSaved: (post: Post) => Promise<boolean>;
  remove: (postId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useSavedPosts(
  ownerId: string | undefined,
  legacyIds?: string[],
): UseSavedPostsResult {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  // Joining the ids keeps the effect dependency stable across renders while
  // still reloading when the legacy set actually changes.
  const legacyKey = useMemo(() => (legacyIds ?? []).join(","), [legacyIds]);

  useEffect(() => {
    if (!ownerId) return;
    const ids = legacyKey ? legacyKey.split(",") : [];
    void loadSavedPosts(ownerId, ids);
  }, [ownerId, legacyKey]);

  const items = snapshot.ownerId === ownerId ? snapshot.items : [];
  const isLoading = Boolean(ownerId) && (snapshot.ownerId !== ownerId || snapshot.isLoading);

  return {
    items,
    isLoading,
    isSaved: (postId: string) => items.some((item) => item.postId === postId),
    toggleSaved: async (post: Post) => {
      if (!ownerId) throw new Error("Your profile is not available yet. Please try again.");
      return toggleSavedPost(ownerId, post);
    },
    remove: async (postId: string) => {
      if (!ownerId) throw new Error("Your profile is not available yet. Please try again.");
      await removeSavedPost(ownerId, postId);
    },
    refresh: async () => {
      if (!ownerId) return;
      const ids = legacyKey ? legacyKey.split(",") : [];
      await loadSavedPosts(ownerId, ids, { force: true });
    },
  };
}
