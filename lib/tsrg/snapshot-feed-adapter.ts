/**
 * Pure adapter normalizing persisted TSRG feed-snapshot page items into standard
 * HomeFeed `CloudPost` records without exposing internal snapshot bucket or
 * ranking diagnostics. Rejects invalid timestamps and strips unsafe URLs.
 */
import type { CloudPost } from "../api/feed";
import { safeHref } from "../safe-href";
import type { PostType } from "../types";

export interface SnapshotFeedPageItem {
  position: number;
  bucket: "top" | "rising" | "fairness" | "discovery";
  id: string;
  userId: string;
  topicId: string;
  content: string;
  tags: string[] | null;
  postType: string;
  event: unknown;
  mediaUrls: string[] | null;
  brainId: string | null;
  repostCount: number;
  createdAt: string;
  commentCount: number;
  topicName: string | null;
  authorDisplayName: string | null;
  authorAvatarUrl: string | null;
}

export interface SnapshotFeedPagePayload {
  snapshotId: string;
  expiresAt: string;
  items: SnapshotFeedPageItem[];
  nextCursor: string | null;
  hasMore: boolean;
  rankingMode: string;
  allocatorVersion: string;
}

const CLIENT_POST_TYPES = new Set<PostType>(["post", "question", "answer", "note"]);

function normalizePostType(raw: string): PostType {
  return CLIENT_POST_TYPES.has(raw as PostType) ? (raw as PostType) : "post";
}

function normalizeSafeUrls(raw: string[] | null): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const safe = raw.map((item) => safeHref(item)).filter((item): item is string => item !== null);
  return safe.length > 0 ? safe : undefined;
}

export function hydrateSnapshotFeedItem(item: SnapshotFeedPageItem): CloudPost {
  const createdAtMs = Date.parse(item.createdAt);
  if (!Number.isFinite(createdAtMs)) {
    throw new RangeError(`Invalid snapshot item timestamp for ${item.id}`);
  }

  return {
    id: item.id,
    userId: item.userId,
    topicId: item.topicId,
    content: item.content,
    tags: Array.isArray(item.tags) && item.tags.length > 0 ? [...item.tags] : undefined,
    postType: normalizePostType(item.postType),
    mediaUrls: normalizeSafeUrls(item.mediaUrls),
    brainId: item.brainId ?? undefined,
    repostCount: item.repostCount,
    createdAt: createdAtMs,
    commentCount: item.commentCount,
    reactions: {},
    topicName: item.topicName ?? undefined,
    authorName: item.authorDisplayName ?? undefined,
    authorAvatar: item.authorAvatarUrl ? safeHref(item.authorAvatarUrl) : null,
  };
}

export function hydrateSnapshotFeedPage(page: SnapshotFeedPagePayload): {
  snapshotId: string;
  expiresAt: string;
  posts: CloudPost[];
  nextCursor: string | null;
  hasMore: boolean;
} {
  if (!page || !Array.isArray(page.items) || typeof page.hasMore !== "boolean") {
    throw new RangeError("Invalid TSRG snapshot feed page payload");
  }
  return {
    snapshotId: page.snapshotId,
    expiresAt: page.expiresAt,
    posts: page.items.map(hydrateSnapshotFeedItem),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}
