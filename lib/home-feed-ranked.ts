import type { Post } from "./types";

/** Filters and limits server-ranked rows without re-sorting or changing rank order. */
export function selectRankedHomePosts(
  posts: readonly Post[],
  topicId: string | null,
  postId: string | null,
  limit: number,
): Post[] {
  if (!Number.isSafeInteger(limit) || limit < 0) return [];
  return posts.filter(post =>
    post &&
    typeof post.id === "string" &&
    post.id.length > 0 &&
    typeof post.createdAt === "number" &&
    Number.isFinite(post.createdAt) &&
    (!postId || post.id === postId) &&
    (!topicId || post.topicId === topicId),
  ).slice(0, limit);
}
