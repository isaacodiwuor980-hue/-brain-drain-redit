import { describe, expect, it, vi, afterEach } from "vitest";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({ api: apiMock }));

import { createPostComment, listPostComments, updatePostComment } from "./comments";

afterEach(() => vi.clearAllMocks());

describe("shared comments API client", () => {
  it("uses no-store for comment reads and supports public reads without a token", async () => {
    apiMock.get.mockResolvedValue({ comments: [], source: "firestore" });
    await listPostComments("post-1");
    expect(apiMock.get).toHaveBeenCalledWith("/api/posts/post-1/comments", expect.objectContaining({
      cache: "no-store",
      retries: 0,
    }));
    expect(apiMock.get.mock.calls[0][1].headers).toBeUndefined();
  });

  it("sends creates with a verified Firebase bearer token", async () => {
    const comment = { id: "c1", postId: "post-1" };
    apiMock.post.mockResolvedValue({ comment });
    await createPostComment("post-1", { id: "c1", content: "hello", parentId: null }, "firebase-token");
    expect(apiMock.post).toHaveBeenCalledWith(
      "/api/posts/post-1/comments",
      { id: "c1", content: "hello", parentId: null },
      { headers: { Authorization: "Bearer firebase-token" }, retries: 0 },
    );
  });

  it("uses a non-retried PATCH for updates and soft deletion", async () => {
    apiMock.request.mockResolvedValue({ comment: { id: "c1" } });
    await updatePostComment("post-1", "c1", { isDeleted: true }, "firebase-token");
    expect(apiMock.request).toHaveBeenCalledWith(
      "/api/posts/post-1/comments/c1",
      expect.objectContaining({ method: "PATCH", retries: 0, json: { isDeleted: true } }),
    );
  });
});
