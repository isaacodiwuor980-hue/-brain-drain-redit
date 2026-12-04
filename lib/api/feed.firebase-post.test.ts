import { describe, expect, it, vi, afterEach } from "vitest";
const mock = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../api-client", () => ({ api: { post: mock.post } }));
import { createPost, toCreatePostInput } from "./feed";
import type { Post } from "../types";

afterEach(() => vi.clearAllMocks());

describe("Firebase post serialization", () => {
  it("preserves title and question details when converting a local post", () => {
    const post = {
      id: "p1",
      userId: "u1",
      topicId: "c1",
      content: "Question body",
      title: "Question title",
      questionDetails: "Additional details",
      postType: "question",
      tags: ["typescript"],
      createdAt: 100,
      reactions: {},
    } as Post;
    expect(toCreatePostInput(post)).toMatchObject({
      id: "p1",
      audience: "public",
      title: "Question title",
      questionDetails: "Additional details",
      postType: "question",
      tags: ["typescript"],
    });
  });

  it("disables automatic retries for non-idempotent post creation", async () => {
    mock.post.mockResolvedValue({ post: { id: "p1" } });
    await createPost({ id: "p1", topicId: "c1", content: "Body", audience: "public" }, "token");
    expect(mock.post).toHaveBeenCalledWith(
      "/api/posts",
      expect.objectContaining({ id: "p1", audience: "public" }),
      expect.objectContaining({ retries: 0, headers: { Authorization: "Bearer token" } }),
    );
  });
});
