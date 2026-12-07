import type { Comment } from "../types";
import { ApiError, api } from "../api-client";

export type SharedComment = Omit<Comment, "localOwnerId" | "isOptimistic">;

export interface SharedCommentsResponse {
  comments: SharedComment[];
  source: "supabase";
  hasMore: boolean;
  nextCursor: string | null;
}

/** Only an explicit server feature-off response permits local-only fallback. */
export function isSharedCommentsFeatureDisabled(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 404) return false;
  const body = error.body;
  return Boolean(
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    (body as Record<string, unknown>).code === "FEATURE_DISABLED",
  );
}

function authHeaders(token?: string | null) {
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}

function assertComment(value: unknown, expectedId?: string, expectedPostId?: string): asserts value is SharedComment {
  if (!value || typeof value !== "object") throw new Error("Invalid shared comment response");
  const comment = value as Record<string, unknown>;
  if (typeof comment.id !== "string" ||
      (expectedId && comment.id !== expectedId) ||
      (expectedPostId && comment.postId !== expectedPostId) ||
      typeof comment.content !== "string" ||
      typeof comment.authorId !== "string" ||
      typeof comment.createdAt !== "number" ||
      !Number.isFinite(comment.createdAt)) {
    throw new Error("Invalid shared comment response");
  }
}

export async function listPostComments(
  postId: string,
  authToken?: string | null,
  signal?: AbortSignal,
  cursor?: string | null,
): Promise<SharedCommentsResponse> {
  const basePath = `/api/posts/${encodeURIComponent(postId)}/comments`;
  const path = cursor ? `${basePath}?cursor=${encodeURIComponent(cursor)}` : basePath;
  const response = await api.get<SharedCommentsResponse>(
    path,
    { headers: authHeaders(authToken), cache: "no-store", retries: 0, signal },
  );
  if (
    !response ||
    response.source !== "supabase" ||
    !Array.isArray(response.comments) ||
    typeof response.hasMore !== "boolean" ||
    !(response.nextCursor === null || typeof response.nextCursor === "string") ||
    (response.hasMore && !response.nextCursor) ||
    (!response.hasMore && response.nextCursor !== null)
  ) {
    throw new Error("Invalid shared comments response");
  }
  for (const comment of response.comments) assertComment(comment, undefined, postId);
  return response;
}

export async function createPostComment(
  input: { id: string; postId: string; parentId: string | null; content: string },
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.post<{ comment: SharedComment }>(
    `/api/posts/${encodeURIComponent(input.postId)}/comments`,
    { id: input.id, parentId: input.parentId, content: input.content },
    { headers: authHeaders(authToken) },
  );
  assertComment(response?.comment, input.id, input.postId);
  return response;
}

export async function editPostComment(
  commentId: string,
  content: string,
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.request<{ comment: SharedComment }>(
    `/api/comments/${encodeURIComponent(commentId)}`,
    { method: "PATCH", json: { content }, headers: authHeaders(authToken) },
  );
  assertComment(response?.comment, commentId);
  return response;
}

export async function deletePostComment(
  commentId: string,
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.request<{ comment: SharedComment }>(
    `/api/comments/${encodeURIComponent(commentId)}`,
    { method: "DELETE", headers: authHeaders(authToken) },
  );
  assertComment(response?.comment, commentId);
  return response;
}

export async function restorePostComment(
  commentId: string,
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.post<{ comment: SharedComment }>(
    `/api/comments/${encodeURIComponent(commentId)}/restore`,
    {},
    { headers: authHeaders(authToken) },
  );
  assertComment(response?.comment, commentId);
  return response;
}

export async function togglePostCommentPin(
  commentId: string,
  authToken: string,
): Promise<{ commentId: string; isPinned: boolean }> {
  const response = await api.post<{ commentId: string; isPinned: boolean }>(
    `/api/comments/${encodeURIComponent(commentId)}/pin`,
    {},
    { headers: authHeaders(authToken) },
  );
  if (response?.commentId !== commentId || typeof response.isPinned !== "boolean") {
    throw new Error("Invalid comment pin response");
  }
  return response;
}
