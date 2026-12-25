import { describe, expect, it } from "vitest";
import type { Post, SavedPost } from "./types";
import {
  availableSavedTypes,
  createSavedPost,
  filterSavedByType,
  groupSavedByTime,
  projectSavedPost,
  savedExcerpt,
  savedPostKey,
  savedTimeBucket,
  savedTypeLabel,
} from "./saved-posts";

const NOW = new Date("2026-12-17T12:00:00Z").getTime();
const DAY = 24 * 60 * 60 * 1000;

function post(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    userId: "user-1",
    topicId: "topic-1",
    title: "A title",
    content: "  Line one.\nLine two.  ",
    postType: "post",
    reactions: {},
    commentCount: 0,
    createdAt: NOW - DAY,
    authorName: "Isaac Aura",
    ...overrides,
  } as Post;
}

function saved(
  postId: string,
  savedAt: number,
  postType: SavedPost["snapshot"]["postType"] = "post",
): SavedPost {
  return {
    id: `owner:${postId}`,
    ownerId: "owner",
    postId,
    savedAt,
    snapshot: { content: "content", postType, createdAt: savedAt },
  };
}

describe("saved post identity and snapshots", () => {
  it("keys one row per account per post", () => {
    expect(savedPostKey("owner-a", "post-9")).toBe("owner-a:post-9");
  });

  it("captures a bounded display snapshot", () => {
    const row = createSavedPost("owner", post(), NOW);
    expect(row.id).toBe("owner:post-1");
    expect(row.snapshot.title).toBe("A title");
    expect(row.snapshot.authorName).toBe("Isaac Aura");
    expect(row.snapshot.postType).toBe("post");
    expect(row.snapshot.content.length).toBeLessThanOrEqual(2000);
  });

  it("falls back to the legacy `type` field", () => {
    const row = createSavedPost("owner", post({ postType: undefined, type: "question" }), NOW);
    expect(row.snapshot.postType).toBe("question");
  });
});

describe("saved snapshot authorization", () => {
  it("withholds owner-local and legacy snapshots when cache evidence is missing", () => {
    const row = createSavedPost("owner", post({ localOwnerId: "owner", audience: "private" }), NOW, "owner-local");
    const projected = projectSavedPost(row, "owner", undefined);
    expect(projected?.snapshot).toEqual({ content: "", createdAt: NOW - DAY });
    expect(projected?.snapshot.title).toBeUndefined();
    expect(projected?.snapshot.authorName).toBeUndefined();

    const legacy = saved("post-1", NOW);
    legacy.snapshot = { ...legacy.snapshot, title: "foreign title", authorName: "foreign author" };
    expect(projectSavedPost(legacy, "owner", undefined)?.snapshot.content).toBe("");
    expect(projectSavedPost(legacy, "owner", undefined)?.snapshot.title).toBeUndefined();
  });

  it("allows only an explicitly public snapshot without cache evidence", () => {
    const row = createSavedPost("owner", post({ localOwnerId: "other", audience: "public" }), NOW, "explicit-public");
    expect(projectSavedPost(row, "owner", undefined)?.snapshot.content).toBe("  Line one.\nLine two.  ");
  });

  it("withholds foreign private and conflicting cached rows", () => {
    const row = createSavedPost("owner", post({ localOwnerId: "owner" }), NOW, "owner-local");
    const foreign = post({ id: "post-1", localOwnerId: "other", audience: "private" });
    const projected = projectSavedPost(row, "owner", foreign);
    expect(projected?.snapshot.content).toBe("");
    expect(projected?.snapshot.title).toBeUndefined();
    expect(projected?.snapshot.authorName).toBeUndefined();
  });

  it("fails closed on malformed snapshot data", () => {
    const row = saved("post-1", NOW);
    row.snapshot = { content: "secret", createdAt: NOW, title: 42 } as never;
    const projected = projectSavedPost(row, "owner", post({ localOwnerId: "owner" }));
    expect(projected?.snapshot.content).toBe("");
    expect(projected?.snapshot.title).toBeUndefined();
  });
});

describe("recency buckets", () => {
  it("uses local calendar days", () => {
    expect(savedTimeBucket(NOW, NOW)).toBe("today");
    expect(savedTimeBucket(NOW - DAY, NOW)).toBe("past_week");
    expect(savedTimeBucket(NOW - 7 * DAY, NOW)).toBe("past_week");
    expect(savedTimeBucket(NOW - 8 * DAY, NOW)).toBe("past_month");
    expect(savedTimeBucket(NOW - 30 * DAY, NOW)).toBe("past_month");
    expect(savedTimeBucket(NOW - 31 * DAY, NOW)).toBe("earlier");
  });

  it("groups newest-first and omits empty buckets", () => {
    const groups = groupSavedByTime(
      [
        saved("a", NOW),
        saved("b", NOW - 2 * DAY),
        saved("c", NOW - 2 * DAY),
        saved("d", NOW - 60 * DAY),
      ],
      NOW,
    );
    expect(groups.map((group) => group.label)).toEqual(["Today", "Past Week", "Earlier"]);
    expect(groups[0].items.map((item) => item.postId)).toEqual(["a"]);
    expect(groups[1].items.map((item) => item.postId)).toEqual(["b", "c"]);
  });

  it("returns nothing for an empty list", () => {
    expect(groupSavedByTime([], NOW)).toEqual([]);
  });
});

describe("type filters", () => {
  it("only offers types that are present", () => {
    expect(availableSavedTypes([saved("a", NOW, "question")])).toEqual(["all", "question"]);
    expect(availableSavedTypes([])).toEqual(["all"]);
  });

  it("filters and treats a missing type as a plain post", () => {
    const items = [saved("a", NOW, "question"), saved("b", NOW, undefined as never)];
    expect(filterSavedByType(items, "all")).toHaveLength(2);
    expect(filterSavedByType(items, "question").map((item) => item.postId)).toEqual(["a"]);
    expect(filterSavedByType(items, "post").map((item) => item.postId)).toEqual(["b"]);
  });

  it("labels types for row metadata", () => {
    expect(savedTypeLabel("question")).toBe("Question");
    expect(savedTypeLabel(undefined)).toBe("Post");
  });
});

describe("row preview", () => {
  it("collapses whitespace and truncates", () => {
    expect(savedExcerpt("  Line one.\nLine two.  ")).toBe("Line one. Line two.");
    expect(savedExcerpt("x".repeat(200), 20)).toBe(`${"x".repeat(19)}…`);
    expect(savedExcerpt("")).toBe("");
  });
});
