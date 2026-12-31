import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { fetchCirclePosts, sharedCirclePostsEnabled } from "@/lib/api/circle-posts";
import { idb } from "@/lib/db";
import type { Comment, Post } from "@/lib/types";

/**
 * This account's posts written into one Circle, plus how many replies it has on
 * device per post (check-ins are not rows in "posts", so their reply count has
 * to be counted from the comments themselves).
 *
 * The key starts with ["posts", owner] on purpose: publishing a post or a
 * comment already invalidates that prefix.
 */
export function useCirclePosts(circleId: string) {
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const { data } = useQuery({
    queryKey: ["posts", ownerId ?? "signed-out", "circle", circleId],
    enabled: Boolean(ownerId && circleId),
    queryFn: async () => {
      const [posts, comments] = await Promise.all([
        idb.getAll<Post>("posts"),
        idb.getAll<Comment>("comments"),
      ]);
      const replyCounts: Record<string, number> = {};
      for (const comment of comments) {
        if (comment.localOwnerId !== ownerId || comment.isDeleted) continue;
        replyCounts[comment.postId] = (replyCounts[comment.postId] ?? 0) + 1;
      }
      return {
        posts: posts
          .filter((post) => post.localOwnerId === ownerId && post.communityId === circleId)
          .sort((a, b) => b.createdAt - a.createdAt),
        replyCounts,
      };
    },
  });
  const shared = useQuery({
    queryKey: ["circle-posts", ownerId, circleId],
    enabled: Boolean(sharedCirclePostsEnabled() && ownerId && !ownerId.startsWith("guest") && circleId),
    queryFn: () => fetchCirclePosts(circleId, ownerId!),
    retry: 1,
  });

  // The server copy wins; a device copy remains only until it is published.
  const published = shared.data ?? [];
  const publishedIds = new Set(published.map((post) => post.id));
  const local = (data?.posts ?? []).filter((post) => !publishedIds.has(post.id));
  return {
    posts: [...published, ...local].sort((a, b) => b.createdAt - a.createdAt),
    replyCounts: data?.replyCounts ?? {},
    sharedFailed: shared.isError,
  };
}
