import type { Comment } from "../types";
import { api } from "../api-client";

export type SharedComment = Omit<Comment, "localOwnerId" | "isOptimistic">;

export interface SharedCommentsResponse {
  comments: SharedComment[];
  source: "firestore";
}

export async function listPostComments(
  postId: string,
  authToken?: string | null,
): Promise<SharedCommentsResponse> {
  const response = await api.get<SharedCommentsResponse>(
    `/api/posts/${encodeURIComponent(postId)}/comments`,
    {
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
      cache: "no-store",
      retries: 0,
    },
  );
  if (!response || !Array.isArray(response.comments) || response.source !== "firestore") {
    throw new Error("Invalid shared comments response");
  }
  return response;
}

export async function createPostComment(
  postId: string,
  input: { id: string; content: string; parentId: string | null },
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.post<{ comment: SharedComment }>(
    `/api/posts/${encodeURIComponent(postId)}/comments`,
    input,
    { headers: { Authorization: `Bearer ${authToken}` }, retries: 0 },
  );
  if (!response?.comment || response.comment.postId !== postId) {
    throw new Error("Invalid shared comment response");
  }
  return response;
}

export async function updatePostComment(
  postId: string,
  commentId: string,
  changes: { content?: string; isDeleted?: boolean },
  authToken: string,
): Promise<{ comment: SharedComment }> {
  const response = await api.request<{ comment: SharedComment }>(
    `/api/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: "PATCH",
      json: changes,
      headers: { Authorization: `Bearer ${authToken}` },
      retries: 0,
    },
  );
  if (!response?.comment || response.comment.id !== commentId) {
    throw new Error("Invalid shared comment response");
  }
  return response;
}
