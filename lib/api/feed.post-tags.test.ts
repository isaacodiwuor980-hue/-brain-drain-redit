import { describe, expect, it } from "vitest";
import { toCreatePostInput } from "./feed";
import type { Post } from "../types";
describe("post creation payload for online and offline replay", () => {
  it("preserves post tags and existing fields", () => {
    const post: Post = { id: "p1", userId: "u1", topicId: "coding", content: "Hello", tags: ["coding", "typescript"], postType: "post", reactions: {}, commentCount: 0, createdAt: 1700000000000 };
    expect(toCreatePostInput(post)).toMatchObject({ id: "p1", topicId: "coding", content: "Hello", tags: ["coding", "typescript"], postType: "post", createdAt: 1700000000000 });
  });

  it("defaults legacy and offline posts to private and maps Circle audience explicitly", () => {
    const legacy: Post = { id: "legacy", userId: "u1", topicId: "general", content: "Draft", reactions: {}, commentCount: 0, createdAt: 1 };
    expect(toCreatePostInput(legacy)).toMatchObject({ audience: "private", circleId: undefined });

    const circle: Post = { ...legacy, id: "circle-post", audience: "circle", communityId: "circle-1" };
    expect(toCreatePostInput(circle)).toMatchObject({ audience: "circle", circleId: "circle-1" });

    const publicPost: Post = { ...legacy, id: "public-post", audience: "public", communityId: "legacy-topic" };
    expect(toCreatePostInput(publicPost)).toMatchObject({ audience: "public", circleId: undefined });
  });
});
