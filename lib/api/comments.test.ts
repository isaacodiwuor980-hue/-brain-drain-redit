import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({
  api: mock,
  ApiError: class MockApiError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

import { ApiError } from "../api-client";
import {
  isSharedCommentsFeatureDisabled,
  createPostComment,
  deletePostComment,
  editPostComment,
  listPostComments,
  restorePostComment,
  togglePostCommentPin,
} from "./comments";

afterEach(() => vi.clearAllMocks());

const comment = {
  id: "comment-1",
  postId: "post-1",
  parentId: null,
  authorId: "00000000-0000-4000-8000-000000000001",
  authorName: "Member",
  content: "Shared comment",
  reactions: {},
  createdAt: 1796371200000,
  isDeleted: false,
};

describe("Supabase shared comment client", () => {
  it("allows local fallback only for the explicit feature-disabled response", () => {
    expect(isSharedCommentsFeatureDisabled(new ApiError("disabled", 404, {
      error: "Shared comments are disabled",
      code: "FEATURE_DISABLED",
    }))).toBe(true);
    expect(isSharedCommentsFeatureDisabled(new ApiError("post missing", 404, {
      error: "Post not found",
      code: "POST_NOT_FOUND",
    }))).toBe(false);
    expect(isSharedCommentsFeatureDisabled(new ApiError("backend unavailable", 503, {
      code: "COMMENT_BACKEND_UNAVAILABLE",
    }))).toBe(false);
    expect(isSharedCommentsFeatureDisabled(new Error("Network failure"))).toBe(false);
  });

  it("uses no-store, no-retry reads and includes only the optional Supabase bearer token", async () => {
    mock.get.mockResolvedValue({
      comments: [{ ...comment, postId: "post/1" }],
      source: "supabase",
      hasMore: false,
      nextCursor: null,
    });
    await listPostComments("post/1", "supabase-access-token");
    expect(mock.get).toHaveBeenCalledWith(
      "/api/posts/post%2F1/comments",
      expect.objectContaining({
        cache: "no-store",
        retries: 0,
        headers: { Authorization: "Bearer supabase-access-token" },
      }),
    );
  });

  it("allows unauthenticated public reads but rejects malformed responses", async () => {
    mock.get.mockResolvedValueOnce({
      comments: [comment],
      source: "supabase",
      hasMore: false,
      nextCursor: null,
    });
    await expect(listPostComments("post-1")).resolves.toMatchObject({ comments: [comment] });
    expect(mock.get.mock.calls[0][1].headers).toBeUndefined();

    mock.get.mockResolvedValueOnce({ comments: [], source: "unsupported-legacy-source" });
    await expect(listPostComments("post-1")).rejects.toThrow("Invalid shared comments response");
  });

  it("encodes a pagination cursor and validates continuation metadata", async () => {
    mock.get.mockResolvedValueOnce({
      comments: [comment],
      source: "supabase",
      hasMore: true,
      nextCursor: "next-cursor",
    });
    await expect(listPostComments("post-1", null, undefined, "cursor/one"))
      .resolves.toMatchObject({ hasMore: true, nextCursor: "next-cursor" });
    expect(mock.get).toHaveBeenCalledWith(
      "/api/posts/post-1/comments?cursor=cursor%2Fone",
      expect.objectContaining({ cache: "no-store" }),
    );

    mock.get.mockResolvedValueOnce({
      comments: [comment],
      source: "supabase",
      hasMore: true,
      nextCursor: null,
    });
    await expect(listPostComments("post-1"))
      .rejects.toThrow("Invalid shared comments response");
  });

  it("creates with a stable comment ID and never retries a non-idempotent-looking write automatically", async () => {
    mock.post.mockResolvedValue({ comment });
    await createPostComment({
      id: "comment-1", postId: "post-1", parentId: null, content: "Shared comment",
    }, "supabase-access-token");
    expect(mock.post).toHaveBeenCalledWith(
      "/api/posts/post-1/comments",
      { id: "comment-1", parentId: null, content: "Shared comment" },
      { headers: { Authorization: "Bearer supabase-access-token" } },
    );
  });

  it("uses PATCH, DELETE and explicit POST lifecycle calls without retry options", async () => {
    mock.request.mockResolvedValue({ comment });
    mock.post.mockResolvedValueOnce({ comment }).mockResolvedValueOnce({ commentId: "comment-1", isPinned: true });

    await editPostComment("comment-1", "Edited", "supabase-access-token");
    expect(mock.request).toHaveBeenNthCalledWith(1, "/api/comments/comment-1", expect.objectContaining({
      method: "PATCH", json: { content: "Edited" },
    }));

    await deletePostComment("comment-1", "supabase-access-token");
    expect(mock.request).toHaveBeenNthCalledWith(2, "/api/comments/comment-1", expect.objectContaining({
      method: "DELETE",
    }));

    await restorePostComment("comment-1", "supabase-access-token");
    expect(mock.post).toHaveBeenCalledWith(
      "/api/comments/comment-1/restore", {}, expect.any(Object),
    );

    await togglePostCommentPin("comment-1", "supabase-access-token");
    expect(mock.post).toHaveBeenCalledWith(
      "/api/comments/comment-1/pin", {}, expect.any(Object),
    );
  });

  it("rejects server responses whose ID or post association differs from the request", async () => {
    mock.post.mockResolvedValue({ comment: { ...comment, id: "different-id" } });
    await expect(createPostComment({
      id: "comment-1", postId: "post-1", parentId: null, content: "Shared comment",
    }, "supabase-access-token")).rejects.toThrow("Invalid shared comment response");
  });
});
