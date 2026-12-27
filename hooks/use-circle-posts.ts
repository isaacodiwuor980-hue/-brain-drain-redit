import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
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
          .filter((post) => post.localOwnerId === ownerId && post.communityId === circleId && post.localOnly === true)
          .sort((a, b) => b.createdAt - a.createdAt),
        replyCounts,
      };
    },
  });
  return { posts: data?.posts ?? [], replyCounts: data?.replyCounts ?? {} };
}
