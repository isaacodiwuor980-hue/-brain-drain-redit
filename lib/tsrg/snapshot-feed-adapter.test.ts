import { describe, expect, it } from "vitest";
import { hydrateSnapshotFeedPage } from "./snapshot-feed-adapter";

describe("snapshot-feed-adapter", () => {
  it("hydrates TSRG snapshot items into standard HomeFeed CloudPosts, strips unsafe URLs, and omits internal bucket metadata", () => {
    const page = hydrateSnapshotFeedPage({
      snapshotId: "00000000-0000-4000-8000-000000000010",
      expiresAt: "2026-12-18T12:10:00Z",
      nextCursor: "opaque-cursor",
      hasMore: true,
      rankingMode: "chronological_candidate_snapshot_v1",
      allocatorVersion: "multi_bucket_v1",
      items: [
        {
          position: 0,
          bucket: "rising",
          id: "post-1",
          userId: "00000000-0000-4000-8000-000000000001",
          topicId: "systems",
          content: "Hydrated insight",
          tags: ["tsrg"],
          postType: "legacy_unknown",
          event: null,
          mediaUrls: ["javascript:alert(1)", "https://cdn.example/img.webp"],
          brainId: null,
          repostCount: 2,
          createdAt: "2026-12-18T12:00:00.000Z",
          commentCount: 4,
          topicName: "Systems",
          authorDisplayName: "Alice",
          authorAvatarUrl: "data:text/html,<script>1</script>",
        },
      ],
    });

    expect(page.posts).toHaveLength(1);
    const post = page.posts[0];
    expect(post).toEqual({
      id: "post-1",
      userId: "00000000-0000-4000-8000-000000000001",
      topicId: "systems",
      content: "Hydrated insight",
      tags: ["tsrg"],
      postType: "post",
      mediaUrls: ["https://cdn.example/img.webp"],
      brainId: undefined,
      repostCount: 2,
      createdAt: Date.parse("2026-12-18T12:00:00.000Z"),
      commentCount: 4,
      reactions: {},
      topicName: "Systems",
      authorName: "Alice",
      authorAvatar: null,
    });
    expect("bucket" in post).toBe(false);
    expect("position" in post).toBe(false);
  });
});
