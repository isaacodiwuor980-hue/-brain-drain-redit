import { describe, expect, it } from "vitest";
import { Post } from "./types";
import { togglePostReaction } from "./post-votes";

const createPost = (overrides: Partial<Post> = {}): Post => ({
  id: "post-1",
  userId: "user-1",
  topicId: "topic-1",
  content: "A useful post",
  reactions: { upvote: 0, downvote: 0 },
  commentCount: 0,
  createdAt: Date.now(),
  ...overrides,
});

describe("togglePostReaction", () => {
  it("adds and removes an upvote for the current user", () => {
    const first = togglePostReaction(createPost(), "upvote");

    expect(first.active).toBe(true);
    expect(first.post.reactions).toMatchObject({ upvote: 1, downvote: 0 });
    expect(first.post.userReactions?.upvote).toEqual(["me"]);

    const second = togglePostReaction(first.post, "upvote");

    expect(second.active).toBe(false);
    expect(second.post.reactions).toMatchObject({ upvote: 0, downvote: 0 });
    expect(second.post.userReactions?.upvote).toEqual([]);
  });

  it("switches a user's upvote to a downvote", () => {
    const upvoted = togglePostReaction(createPost(), "upvote").post;
    const downvoted = togglePostReaction(upvoted, "downvote");

    expect(downvoted.active).toBe(true);
    expect(downvoted.post.reactions).toMatchObject({ upvote: 0, downvote: 1 });
    expect(downvoted.post.userReactions?.upvote).toEqual([]);
    expect(downvoted.post.userReactions?.downvote).toEqual(["me"]);
  });

  it("maps legacy love and like counts into the vote model", () => {
    const legacyPost = createPost({
      reactions: { love: 4, like: 6 },
      userReactions: { like: ["me"] },
    });
    const result = togglePostReaction(legacyPost, "downvote");

    expect(result.post.reactions).toMatchObject({ upvote: 9, downvote: 1 });
    expect(result.post.reactions.love).toBeUndefined();
    expect(result.post.reactions.like).toBeUndefined();
    expect(result.post.userReactions?.like).toBeUndefined();
    expect(result.post.userReactions?.upvote).toEqual([]);
    expect(result.post.userReactions?.downvote).toEqual(["me"]);
  });

  it("keeps repost behavior independent from voting", () => {
    const result = togglePostReaction(
      createPost({ reactions: { upvote: 3, downvote: 1, repost: 0 } }),
      "repost",
    );

    expect(result.active).toBe(true);
    expect(result.post.reactions).toMatchObject({ upvote: 3, downvote: 1, repost: 1 });
    expect(result.post.repostCount).toBe(1);
  });

  it("ignores prototype-polluting reaction keys without crashing", () => {
    const post = createPost();
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const result = togglePostReaction(post, key, "u1");
      expect(result.active).toBe(false);
      expect(result.post).toBe(post);
    }
    const toStringResult = togglePostReaction(post, "toString", "u1");
    expect(toStringResult.active).toBe(true);
    expect(toStringResult.post.reactions.toString).toBe(1);
    expect(toStringResult.post.userReactions?.toString).toEqual(["u1"]);
  });

  it("deduplicates custom reaction users and clamps negative/NaN legacy counts", () => {
    const dup = createPost({
      reactions: { upvote: 0, downvote: 0, repost: 2 },
      userReactions: { repost: ["u1", "u1"] },
    });
    const toggledOff = togglePostReaction(dup, "repost", "u1");
    expect(toggledOff.active).toBe(false);
    expect(toggledOff.post.userReactions?.repost).toEqual([]);
    expect(toggledOff.post.reactions.repost).toBe(1);

    const corrupt = createPost({
      reactions: { upvote: -5, downvote: Number.NaN },
      userReactions: {},
    });
    const fixed = togglePostReaction(corrupt, "upvote", "u1");
    expect(fixed.post.reactions).toMatchObject({ upvote: 1, downvote: 0 });
  });
});
