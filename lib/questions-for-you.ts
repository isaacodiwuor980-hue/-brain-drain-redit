import type { Post } from "@/lib/types";

/**
 * Open questions from other people on tags or Circles the reader has written
 * in. Least answered first. Uses only the posts already loaded.
 */
export function questionsForYou(posts: readonly Post[], userId: string, limit = 3): Post[] {
  const mine = posts.filter((post) => post.userId === userId && post.postType !== "question");
  const tags = new Set(mine.flatMap((post) => post.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean));
  const circles = new Set(mine.map((post) => post.communityId).filter(Boolean));
  if (!tags.size && !circles.size) return [];
  return posts
    .filter((post) =>
      post.postType === "question" && post.userId !== userId && !post.isSolved &&
      ((post.communityId && circles.has(post.communityId)) ||
        (post.tags ?? []).some((tag) => tags.has(tag.trim().toLowerCase()))))
    .sort((a, b) => (a.commentCount || 0) - (b.commentCount || 0) || b.createdAt - a.createdAt)
    .slice(0, limit);
}
