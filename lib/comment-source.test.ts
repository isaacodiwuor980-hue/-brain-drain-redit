import { describe, expect, it } from "vitest";
import { mergeCommentSources } from "./comment-source";
import type { Comment } from "./types";

function comment(overrides: Partial<Comment> & Pick<Comment, "id" | "postId">): Comment {
  return {
    id: overrides.id,
    postId: overrides.postId,
    parentId: null,
    authorName: "Member",
    authorId: "author",
    content: "A reply",
    reactions: {},
    createdAt: 1,
    ...overrides,
  };
}

describe("shared and device comment source merge", () => {
  it("prefers server rows and retains their server-derived permissions", () => {
    const shared = comment({
      id: "same-id",
      postId: "post-1",
      deliveryState: "shared",
      isOwn: true,
      isPostAuthor: false,
    });
    const localDuplicate = comment({
      id: "same-id",
      postId: "post-1",
      localOwnerId: "alice",
      content: "stale device duplicate",
    });
    const merged = mergeCommentSources([shared], [localDuplicate], "alice");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "same-id",
      content: "A reply",
      deliveryState: "shared",
      isOwn: true,
      isPostAuthor: false,
    });
  });

  it("includes only non-confidential device comments owned by the active account", () => {
    const local = [
      comment({ id: "alice", postId: "post-1", localOwnerId: "alice" }),
      comment({ id: "bob", postId: "post-1", localOwnerId: "bob" }),
      comment({ id: "secret", postId: "post-1", localOwnerId: "alice", isConfidential: true }),
      comment({ id: "legacy", postId: "post-1" }),
    ];
    expect(mergeCommentSources([], local, "alice").map((item) => item.id)).toEqual(["alice"]);
    expect(mergeCommentSources([], local, null)).toEqual([]);
  });

  it("orders mixed sources chronologically without exposing other owners", () => {
    const shared = comment({ id: "shared", postId: "post-1", createdAt: 20, deliveryState: "shared" });
    const local = comment({ id: "local", postId: "post-1", createdAt: 10, localOwnerId: "alice" });
    expect(mergeCommentSources([shared], [local], "alice").map((item) => item.id))
      .toEqual(["local", "shared"]);
  });
});
