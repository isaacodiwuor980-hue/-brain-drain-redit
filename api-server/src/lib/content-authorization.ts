import { supabase, SupabaseError } from "./supabase";

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_USER_BLOCK_ROWS = 1000;

export type PostVisibility = "private" | "public" | "circle";

export interface AuthorizedPostTarget {
  postId: string;
  authorId: string;
  visibility: PostVisibility;
  communityId: string | null;
}

export interface AuthorizedCommentTarget {
  commentId: string;
  postId: string;
  commentAuthorId: string;
  postAuthorId: string;
  visibility: PostVisibility;
  communityId: string | null;
  isDeleted: boolean;
}

export class ContentAuthorizationError extends Error {
  status: number;
  code: string;

  constructor(
    message = "Content authorization is temporarily unavailable",
    status = 503,
    code = "CONTENT_AUTHORIZATION_UNAVAILABLE",
  ) {
    super(message);
    this.name = "ContentAuthorizationError";
    this.status = status;
    this.code = code;
  }
}

function normalizeSafeId(value: unknown): string | null {
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) return null;
  return value;
}

function normalizeUuid(value: unknown): string | null {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) return null;
  return value.toLowerCase();
}

function normalizeVisibility(value: unknown): PostVisibility | null {
  if (value === "private" || value === "public" || value === "circle") return value;
  return null;
}

function extractPgCode(error: unknown): string {
  if (!(error instanceof SupabaseError)) return "";
  if (typeof error.body === "string") {
    try {
      const parsed: unknown = JSON.parse(error.body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const code = (parsed as Record<string, unknown>).code;
        if (typeof code === "string") return code;
      }
    } catch {
      return "";
    }
  } else if (error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const code = (error.body as Record<string, unknown>).code;
    if (typeof code === "string") return code;
  }
  return "";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseAuthorizedPostResult(value: unknown, expectedPostId: string): AuthorizedPostTarget | null {
  if (!isPlainRecord(value) || typeof value.authorized !== "boolean") {
    throw new ContentAuthorizationError();
  }
  if (!value.authorized) return null;

  const postId = normalizeSafeId(value.postId);
  const authorId = normalizeUuid(value.authorId);
  const visibility = normalizeVisibility(value.visibility);
  const communityId = value.communityId === null || value.communityId === undefined
    ? null
    : normalizeSafeId(value.communityId);

  if (
    postId !== expectedPostId ||
    !authorId ||
    !visibility ||
    (value.communityId !== null && value.communityId !== undefined && !communityId) ||
    (visibility === "circle") !== (communityId !== null)
  ) {
    throw new ContentAuthorizationError();
  }

  return { postId, authorId, visibility, communityId };
}

function parseAuthorizedCommentResult(value: unknown, expectedCommentId: string): AuthorizedCommentTarget | null {
  if (!isPlainRecord(value) || typeof value.authorized !== "boolean") {
    throw new ContentAuthorizationError();
  }
  if (!value.authorized) return null;

  const commentId = normalizeSafeId(value.commentId);
  const postId = normalizeSafeId(value.postId);
  const commentAuthorId = normalizeUuid(value.commentAuthorId);
  const postAuthorId = normalizeUuid(value.postAuthorId);
  const visibility = normalizeVisibility(value.visibility);
  const communityId = value.communityId === null || value.communityId === undefined
    ? null
    : normalizeSafeId(value.communityId);

  if (
    commentId !== expectedCommentId ||
    !postId ||
    !commentAuthorId ||
    !postAuthorId ||
    !visibility ||
    typeof value.isDeleted !== "boolean" ||
    (value.communityId !== null && value.communityId !== undefined && !communityId) ||
    (visibility === "circle") !== (communityId !== null)
  ) {
    throw new ContentAuthorizationError();
  }

  return {
    commentId,
    postId,
    commentAuthorId,
    postAuthorId,
    visibility,
    communityId,
    isDeleted: value.isDeleted,
  };
}

/**
 * Centralized fail-closed post authorization gate for privileged service-role
 * reads and writes. Returns null when the post does not exist or the viewer is
 * not authorized (never distinguishing private/blocked/moderated/Circle denial
 * from non-existence). Throws ContentAuthorizationError (503) if the check
 * itself cannot be verified.
 */
export async function authorizePostAccess(
  postId: string,
  viewerId: string | null,
): Promise<AuthorizedPostTarget | null> {
  const safePostId = normalizeSafeId(postId);
  if (!safePostId) return null;

  let safeViewerId: string | null = null;
  if (viewerId !== null) {
    safeViewerId = normalizeUuid(viewerId);
    if (!safeViewerId) throw new ContentAuthorizationError();
  }

  try {
    const result = await supabase.rpc<unknown>("authorize_post_access_v1", {
      p_post_id: safePostId,
      p_viewer_id: safeViewerId,
    });
    return parseAuthorizedPostResult(result, safePostId);
  } catch (error) {
    if (error instanceof ContentAuthorizationError) throw error;
    const pgCode = extractPgCode(error);
    if (pgCode === "P0002" || (error instanceof SupabaseError && error.status === 404)) {
      return null;
    }
    throw new ContentAuthorizationError();
  }
}

/**
 * Centralized fail-closed comment authorization gate for privileged
 * service-role comment reads, lifecycle writes, and comment votes.
 * Checks parent post authorization (visibility, Circle membership, moderation,
 * bilateral blocks, standing) plus bilateral blocks against the comment author.
 */
export async function authorizeCommentAccess(
  commentId: string,
  viewerId: string,
): Promise<AuthorizedCommentTarget | null> {
  const safeCommentId = normalizeSafeId(commentId);
  if (!safeCommentId) return null;

  const safeViewerId = normalizeUuid(viewerId);
  if (!safeViewerId) throw new ContentAuthorizationError();

  try {
    const result = await supabase.rpc<unknown>("authorize_comment_access_v1", {
      p_comment_id: safeCommentId,
      p_viewer_id: safeViewerId,
    });
    return parseAuthorizedCommentResult(result, safeCommentId);
  } catch (error) {
    if (error instanceof ContentAuthorizationError) throw error;
    const pgCode = extractPgCode(error);
    if (pgCode === "P0002" || (error instanceof SupabaseError && error.status === 404)) {
      return null;
    }
    throw new ContentAuthorizationError();
  }
}

/**
 * Exclude rows authored by users with a bidirectional block edge to viewerId.
 * Fails closed (503) if the block graph exceeds the bounded check window or
 * returns malformed user IDs, so silent truncation cannot expose blocked content.
 */
export async function filterBlockedAuthorRows<T extends { user_id: string }>(
  viewerId: string | null,
  rows: readonly T[],
): Promise<T[]> {
  if (viewerId === null || rows.length === 0) return [...rows];

  const safeViewerId = normalizeUuid(viewerId);
  if (!safeViewerId) throw new ContentAuthorizationError();

  let blockRows: Array<{ blocker_id: string; blocked_id: string }>;
  try {
    blockRows = await supabase.get<{ blocker_id: string; blocked_id: string }>("user_blocks", {
      select: "blocker_id,blocked_id",
      filters: {
        or: `(blocker_id.eq.${safeViewerId},blocked_id.eq.${safeViewerId})`,
      },
      limit: MAX_USER_BLOCK_ROWS + 1,
    });
  } catch {
    throw new ContentAuthorizationError();
  }

  if (!Array.isArray(blockRows) || blockRows.length > MAX_USER_BLOCK_ROWS) {
    throw new ContentAuthorizationError();
  }

  const blockedIds = new Set<string>();
  for (const edge of blockRows) {
    if (!isPlainRecord(edge)) throw new ContentAuthorizationError();
    const blockerId = normalizeUuid(edge.blocker_id);
    const blockedId = normalizeUuid(edge.blocked_id);
    if (!blockerId || !blockedId) throw new ContentAuthorizationError();
    if (blockerId === safeViewerId) {
      blockedIds.add(blockedId);
    } else if (blockedId === safeViewerId) {
      blockedIds.add(blockerId);
    } else {
      throw new ContentAuthorizationError();
    }
  }

  const visible: T[] = [];
  for (const row of rows) {
    const authorId = normalizeUuid(row.user_id);
    if (!authorId) throw new ContentAuthorizationError();
    if (authorId === safeViewerId || !blockedIds.has(authorId)) {
      visible.push(row);
    }
  }
  return visible;
}
