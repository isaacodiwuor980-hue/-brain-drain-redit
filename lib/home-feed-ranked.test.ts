import { describe, expect, it } from "vitest";
import { selectRankedHomePosts } from "./home-feed-ranked";
import type { Post } from "./types";

const ranked = [
  { id: "quality-first", topicId: "t1", createdAt: 10 },
  { id: "recent-second", topicId: "t1", createdAt: 99 },
  { id: "third", topicId: "t2", createdAt: 5 },
] as Post[];

describe("server-ranked home feed selector", () => {
  it("preserves server rank order rather than sorting chronologically", () => {
    expect(selectRankedHomePosts(ranked, null, null, 10).map(post => post.id))
      .toEqual(["quality-first", "recent-second", "third"]);
  });

  it("applies topic filter and display limit without reordering", () => {
    expect(selectRankedHomePosts(ranked, "t1", null, 1).map(post => post.id))
      .toEqual(["quality-first"]);
  });

  it("supports a focused post route and rejects invalid limits", () => {
    expect(selectRankedHomePosts(ranked, null, "third", 5).map(post => post.id))
      .toEqual(["third"]);
    expect(selectRankedHomePosts(ranked, null, null, -1)).toEqual([]);
  });

  it("does not mutate its ranked input", () => {
    const before = structuredClone(ranked);
    selectRankedHomePosts(ranked, null, null, 2);
    expect(ranked).toEqual(before);
  });
});
