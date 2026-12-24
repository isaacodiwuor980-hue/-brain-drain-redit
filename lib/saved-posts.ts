/**
 * Pure helpers for the Saved screen.
 *
 * Storage lives in IndexedDB (store `saved_posts`, added in DB v22); this module
 * only decides identity, snapshots, recency buckets and type labels, so the
 * grouping rules can be tested without a browser.
 */
import type { Post, PostType, SavedPost } from "./types";
import {
  canReadCachedPost,
  isExplicitlyPublicCachedPost,
  isOwnedLocalPost,
} from "./local-record-policy";

export const SAVED_POST_STORE = "saved_posts";

/** Snapshots are bounded so one saved post cannot bloat IndexedDB. */
export const SAVED_SNAPSHOT_LIMIT = 2000;

export type SavedTimeBucket = "today" | "past_week" | "past_month" | "earlier";

export const SAVED_BUCKET_LABELS: Record<SavedTimeBucket, string> = {
  today: "Today",
  past_week: "Past Week",
  past_month: "Past Month",
  earlier: "Earlier",
};

const BUCKET_ORDER: SavedTimeBucket[] = ["today", "past_week", "past_month", "earlier"];

const TYPE_LABELS: Record<PostType, string> = {
  post: "Post",
  question: "Question",
  answer: "Answer",
  note: "Note",
};

export function savedPostKey(ownerId: string, postId: string): string {
  return `${ownerId}:${postId}`;
}

export function savedTypeLabel(postType: PostType | undefined): string {
  return (postType && TYPE_LABELS[postType]) || "Post";
}

/** Builds the durable row for one saved post. */
export function createSavedPost(
  ownerId: string,
  post: Post,
  savedAt = Date.now(),
  source: "owner-local" | "explicit-public" = "owner-local",
): SavedPost {
  return {
    id: savedPostKey(ownerId, post.id),
    ownerId,
    postId: post.id,
    savedAt,
    snapshot: {
      content: (post.content ?? "").slice(0, SAVED_SNAPSHOT_LIMIT),
      title: post.title,
      authorName: post.authorName,
      postType: post.postType ?? post.type,
      createdAt: post.createdAt,
      source,
    },
  };
}

function isValidSnapshot(snapshot: SavedPost["snapshot"] | undefined): snapshot is SavedPost["snapshot"] {
  if (!snapshot || typeof snapshot !== "object") return false;
  if (typeof snapshot.content !== "string" || typeof snapshot.createdAt !== "number" ||
      !Number.isFinite(snapshot.createdAt)) return false;
  if (snapshot.title !== undefined && typeof snapshot.title !== "string") return false;
  if (snapshot.authorName !== undefined && typeof snapshot.authorName !== "string") return false;
  if (snapshot.source !== undefined && snapshot.source !== "owner-local" && snapshot.source !== "explicit-public") {
    return false;
  }
  return snapshot.postType === undefined || ["post", "question", "answer", "note"].includes(snapshot.postType);
}

/** Remove every potentially sensitive field, not just the visible body. */
export function withholdSavedPost(item: SavedPost): SavedPost {
  const createdAt = typeof item.snapshot?.createdAt === "number" && Number.isFinite(item.snapshot.createdAt)
    ? item.snapshot.createdAt
    : 0;
  return {
    ...item,
    snapshot: { content: "", createdAt },
  };
}

/**
 * Project one owner-scoped saved row without trusting a stale or missing cache.
 * A newly authorized public snapshot remains usable offline; owner-local and
 * legacy snapshots require current owned cache evidence.
 */
export function projectSavedPost(
  item: SavedPost,
  ownerId: string,
  cached: Post | undefined,
): SavedPost | null {
  if (!item || typeof item !== "object" || item.ownerId !== ownerId ||
      typeof item.id !== "string" || typeof item.postId !== "string" ||
      typeof item.savedAt !== "number" || !Number.isFinite(item.savedAt)) return null;
  if (!isValidSnapshot(item.snapshot)) return withholdSavedPost(item);

  const source = item.snapshot.source;
  if (!cached) {
    // Public content was explicitly authorized when this row was created. A
    // missing cache cannot be used to reauthorize private/legacy content.
    return source === "explicit-public" ? item : withholdSavedPost(item);
  }
  if (!canReadCachedPost(cached, ownerId)) return withholdSavedPost(item);
  if (source === "owner-local") {
    return isOwnedLocalPost(cached, ownerId) ? item : withholdSavedPost(item);
  }
  if (source === "explicit-public") {
    return isExplicitlyPublicCachedPost(cached) ? item : withholdSavedPost(item);
  }
  // Legacy snapshots have no provenance marker. Only an owned local row is
  // safe to re-expose; foreign public cache rows are not enough.
  return isOwnedLocalPost(cached, ownerId) ? item : withholdSavedPost(item);
}

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Recency buckets by *save* date, matching the reference screen's grouping:
 * Today, Past Week (1–7 days), Past Month (8–30 days), Earlier.
 */
export function savedTimeBucket(savedAt: number, now = Date.now()): SavedTimeBucket {
  const dayDelta = Math.round((startOfLocalDay(now) - startOfLocalDay(savedAt)) / DAY_MS);
  if (dayDelta <= 0) return "today";
  if (dayDelta <= 7) return "past_week";
  if (dayDelta <= 30) return "past_month";
  return "earlier";
}

export interface SavedGroup {
  bucket: SavedTimeBucket;
  label: string;
  items: SavedPost[];
}

/**
 * Groups saved posts newest-first and drops empty buckets, so the screen only
 * renders headings that have content.
 */
export function groupSavedByTime(items: SavedPost[], now = Date.now()): SavedGroup[] {
  const buckets = new Map<SavedTimeBucket, SavedPost[]>();
  for (const item of [...items].sort((a, b) => b.savedAt - a.savedAt)) {
    const bucket = savedTimeBucket(item.savedAt, now);
    const existing = buckets.get(bucket);
    if (existing) existing.push(item);
    else buckets.set(bucket, [item]);
  }
  return BUCKET_ORDER.filter((bucket) => buckets.has(bucket)).map((bucket) => ({
    bucket,
    label: SAVED_BUCKET_LABELS[bucket],
    items: buckets.get(bucket) as SavedPost[],
  }));
}

export type SavedTypeFilter = "all" | PostType;

export function filterSavedByType(items: SavedPost[], filter: SavedTypeFilter): SavedPost[] {
  if (filter === "all") return items;
  return items.filter((item) => (item.snapshot.postType ?? "post") === filter);
}

/** Type filters that actually occur in the current list, in a stable order. */
export function availableSavedTypes(items: SavedPost[]): SavedTypeFilter[] {
  const present = new Set<PostType>();
  for (const item of items) present.add(item.snapshot.postType ?? "post");
  return ["all", ...(Object.keys(TYPE_LABELS) as PostType[]).filter((type) => present.has(type))];
}

/** One-line preview used in list rows. */
export function savedExcerpt(content: string, max = 96): string {
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}
