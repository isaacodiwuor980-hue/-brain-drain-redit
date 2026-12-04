import type { Post } from "./types";

/**
 * Display-only redaction for stale browser caches. Database permissions are
 * the actual privacy boundary; cached vote fields must never drive ranking.
 * Preserve the signed-in viewer vote and public repost count only.
 */
export function hideCachedVoteDetailsV1(posts: readonly Post[]): Post[] {
  return posts.map(post => {
    const { userReactions: _userReactions, upvotes: _upvotes, downvotes: _downvotes,
      voteCount: _voteCount, voteCounts: _voteCounts, voteScore: _voteScore, score: _score, ...rest
    } = post as Post & Record<string, unknown>;
    return { ...rest, reactions: { repost: post.reactions?.repost ?? 0 } } as Post;
  });
}