/**
 * lib/related.ts — tag-based related content discovery.
 *
 * This utility finds related local content by tag intersection. All reads
 * are scoped to an explicit, verified local owner because IndexedDB is shared
 * by every account using this browser origin.
 */
import { idb } from "@/lib/db";
import type { Brain, Post } from "@/lib/types";
import { isOwnedLocalBrain } from "@/lib/brain-connections-access";

/** Brains record their tags in `category`; `tags` is only set by some imports. */
export function brainTags(brain: Pick<Brain, "tags" | "category">): string[] {
  if (brain.tags?.length) return brain.tags;
  return (brain.category ?? "").split(",").map((tag) => tag.trim()).filter(Boolean);
}

/**
 * Returns owned local Brains that share at least one tag.
 * Unowned legacy records and cloud metadata-only stubs are excluded.
 */
export async function getRelatedBrains(
  tags: string[],
  ownerId: string | null | undefined,
  excludeBrainId?: string,
  limit = 5,
): Promise<Brain[]> {
  if (!ownerId || !tags || tags.length === 0) return [];
  const allBrains = await idb.getAllStrict<Brain>("brains");
  const tagSet = new Set(tags.map((tag) => tag.toLowerCase()));
  return allBrains
    .filter((brain) => isOwnedLocalBrain(brain, ownerId) && brain.id !== excludeBrainId)
    .map((brain) => ({
      brain,
      sharedCount: brainTags(brain).filter((tag) => tagSet.has(tag.toLowerCase())).length,
    }))
    .filter((item) => item.sharedCount > 0)
    .sort((a, b) => b.sharedCount - a.sharedCount)
    .slice(0, Math.max(0, limit))
    .map((item) => item.brain);
}

/**
 * Returns only the active account's locally owned posts that share at least
 * one tag. The owner argument is mandatory; there is no unscoped fallback.
 */
export async function getRelatedPosts(
  tags: string[],
  ownerId: string | null | undefined,
  excludePostId?: string,
  limit = 5,
): Promise<Post[]> {
  if (!ownerId || !tags || tags.length === 0) return [];
  const allPosts = await idb.getAllStrict<Post>("posts");
  const tagSet = new Set(tags.map((tag) => tag.toLowerCase()));
  return allPosts
    .filter((post) => post.localOwnerId === ownerId && post.id !== excludePostId)
    .map((post) => ({
      post,
      sharedCount: (post.tags ?? []).filter((tag) => tagSet.has(tag.toLowerCase())).length,
    }))
    .filter((item) => item.sharedCount > 0)
    .sort((a, b) => b.sharedCount - a.sharedCount)
    .slice(0, Math.max(0, limit))
    .map((item) => item.post);
}
