import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { Comment, Post } from "@/lib/types";
import { countSourceLinks } from "@/lib/hive-mind";
import { votingAvailable } from "@/lib/vote-availability";
import { useAuth } from "../auth/AuthContext";
import { isGuestUser } from "@/lib/user-data";
import { getAuthSession } from "@/lib/auth-token";
import { api } from "@/lib/api-client";

const STORE = "comments";

const uuidv4 = () => {
  // Prefer the platform-provided UUID when available; fall back to a
  // Math.random-based v4 for very old browsers / non-secure contexts.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export interface CommentWithChildren extends Comment {
  children: CommentWithChildren[];
}

export function useComments(postId?: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = [STORE, "post", postId, ownerId ?? "signed-out"];

  const { data: comments = [], isLoading: isLoadingComments } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!postId || !ownerId || !user) return [];
      if (!isGuestUser(user)) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        const response = await api.get<{ comments: Comment[] }>("/api/posts/" + encodeURIComponent(postId) + "/comments", {
          headers: { Authorization: "Bearer " + session.token },
          cache: "no-store",
        });
        return response.comments;
      }
      const records = await idb.getAllStrict<Comment>(STORE);
      return records.filter((comment) => comment.postId === postId && comment.localOwnerId === ownerId);
    },
    enabled: Boolean(postId && ownerId),
  });

  const buildCommentTree = (sourceComments: Comment[]): CommentWithChildren[] => {
    const commentMap: Record<string, CommentWithChildren> = {};
    const roots: CommentWithChildren[] = [];

    sourceComments.forEach((comment) => {
      commentMap[comment.id] = { ...comment, children: [] };
    });

    sourceComments.forEach((comment) => {
      const node = commentMap[comment.id];
      if (comment.parentId && commentMap[comment.parentId]) {
        commentMap[comment.parentId].children.push(node);
      } else {
        roots.push(node);
      }
    });

    const sortNodes = (nodes: CommentWithChildren[]) => {
      // Pinned reply always floats to the top of its sibling list so the
      // "definitive" answer is the first thing readers see in long threads.
      nodes.sort((a, b) => {
        if (!!a.isPinned !== !!b.isPinned) return a.isPinned ? -1 : 1;
        return b.createdAt - a.createdAt;
      });
      nodes.forEach((node) => sortNodes(node.children));
    };
    sortNodes(roots);

    return roots;
  };

  const { mutateAsync: addCommentMutation } = useMutation({
    // Optimistic UI: pre-write the new comment into the React Query cache so
    // it appears in the thread BEFORE the IDB write resolves.
    onMutate: async (variables: {
      postId: string;
      parentId: string | null;
      content: string;
      authorName: string;
      isConfidential?: boolean;
    }) => {
      const queryKey = [STORE, "post", variables.postId, ownerId ?? "signed-out"];
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Comment[]>(queryKey);
      const sourceLinks = countSourceLinks(variables.content);
      const optimisticComment: Comment = {
        id: `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        postId: variables.postId,
        parentId: variables.parentId,
        content: variables.content,
        authorName: variables.authorName,
        authorId: ownerId ?? "me",
        localOwnerId: ownerId ?? undefined,
        reactions: {},
        createdAt: Date.now(),
        isConfidential: variables.isConfidential,
        isOptimistic: true,
        sourceLinks,
      };
      queryClient.setQueryData<Comment[]>(queryKey, (old = []) => [...old, optimisticComment]);
      return { previous, queryKey };
    },
    mutationFn: async ({
      postId: targetPostId,
      parentId,
      content,
      authorName,
      isConfidential = false,
    }: {
      postId: string;
      parentId: string | null;
      content: string;
      authorName: string;
      isConfidential?: boolean;
    }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before replying.");
      if (isConfidential) throw new Error("Confidential replies are unavailable");
      if (user && !isGuestUser(user)) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        const response = await api.post<{ comment: Comment }>(
          "/api/posts/" + encodeURIComponent(targetPostId) + "/comments",
          { parentId, content },
          { headers: { Authorization: "Bearer " + session.token } },
        );
        return response.comment;
      }
      const sourceLinks = countSourceLinks(content);
      const newComment: Comment = {
        id: uuidv4(),
        postId: targetPostId,
        parentId,
        content,
        authorName,
        authorId: ownerId ?? "me",
        localOwnerId: ownerId,
        reactions: {},
        createdAt: Date.now(),
        isConfidential,
        sourceLinks,
      };
      await idb.putStrict(STORE, newComment);

      // Increment the post's commentCount. This is a denormalized counter
      // — if it fails (rare IDB error), the comment is already persisted
      // so we must NOT let this failure trigger onError (which would
      // roll back the optimistic cache and hide the comment from the UI).
      // Wrap in its own try/catch so the mutation still succeeds (B.4 fix).
      try {
        const post = await idb.get<Post>("posts", targetPostId);
        if (post) {
          await idb.putStrict("posts", {
            ...post,
            commentCount: (post.commentCount || 0) + 1,
          });
        }
      } catch {
        // Best-effort — the comment is already saved; the counter
        // will be reconciled on the next refetch.
      }

      // Local comment persistence is authoritative in this mode. Analytics
      // is disabled during privacy remediation and must not turn a successful
      // local write into a failed/rolled-back UI mutation.
      void trackEvent("comment_created", {
        postId: targetPostId,
        isReply: Boolean(parentId),
        contentLength: content.length,
        isConfidential,
        sourceLinks,
      }).catch(() => undefined);

      return newComment;
    },
    onError: (_err, _variables, context) => {
      // Rollback the optimistic comment on error.
      if (context?.previous !== undefined && context.queryKey) {
        queryClient.setQueryData(context.queryKey, context.previous);
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [STORE, "post", variables.postId, ownerId ?? "signed-out"] });
      queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });

  /**
   * Vote on a comment (upvote / downvote / unvote). Reddit/Quora parity.
   *
   * Behavior (matching Reddit):
   *  - If the user hasn't voted, clicking "up" sets myVote="up" and upvotes++.
   *  - If the user already upvoted, clicking "up" again REMOVES the vote (toggle off).
   *  - If the user already downvoted, clicking "up" switches to upvote
   *    (downvotes--, upvotes++).
   *  - Same logic for "down" (mirrored).
   *
   * The `myVote` field on the comment tracks the current viewer's vote
   * so the UI can show the active state. In a multi-user deployment this
   * would be a per-user map; in this local-first build it's a single
   * field (the "me" user).
   */
  const { mutateAsync: voteCommentMutation } = useMutation({
    onMutate: async ({ id, direction, tier, postId: targetPostId }) => {
      const queryKey = [STORE, "post", targetPostId, ownerId ?? "signed-out"] as const;
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Comment[]>(queryKey);
      queryClient.setQueryData<Comment[]>(queryKey, (old = []) => old.map(comment => {
        if (comment.id !== id) return comment;
        const same = comment.myVote === direction && comment.myVoteTier === tier;
        return { ...comment, myVote: same ? null : direction, myVoteTier: same ? undefined : tier };
      }));
      return { previous, queryKey };
    },
    mutationFn: async ({ id, direction, tier, postId: targetPostId }: {
      id: string; postId: string; direction: "up" | "down"; tier: "mouth" | "lunch" | "house" | "life";
    }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before reacting.");
      if (user && !isGuestUser(user)) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        await api.post("/api/comments/" + encodeURIComponent(id) + "/react", {
          reactionType: direction === "up" ? "upvote" : "downvote", tier,
        }, { headers: { Authorization: "Bearer " + session.token } });
        return;
      }
      const comment = await idb.getStrict<Comment>(STORE, id);
      if (!comment || comment.localOwnerId !== ownerId) throw new Error("Comment not found for the active guest session.");
      const same = comment.myVote === direction && comment.myVoteTier === tier;
      await idb.putStrict(STORE, { ...comment, myVote: same ? null : direction, myVoteTier: same ? undefined : tier });
      void trackEvent("comment_reaction", { postId: targetPostId, commentId: id, reactionType: direction, tier, active: !same }).catch(() => undefined);
    },
    onError: (_error, _vars, context) => {
      if (context?.previous !== undefined && context.queryKey) queryClient.setQueryData(context.queryKey, context.previous);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [STORE, "post", variables.postId, ownerId ?? "signed-out"] });
    },
  });

  const voteComment = (args: { id: string; postId: string; direction: "up" | "down"; tier?: "mouth" | "lunch" | "house" | "life" }) =>
    votingAvailable() ? voteCommentMutation({ ...args, tier: args.tier ?? "mouth" }) : Promise.reject(new Error("Voting temporarily unavailable"));
  const voteHouse = (args: { id: string; postId: string }) => voteCommentMutation({ ...args, direction: "up", tier: "house" });
  const voteMouth = (args: { id: string; postId: string }) => voteCommentMutation({ ...args, direction: "up", tier: "mouth" });
  /**
   * Pin a single reply per thread — the post author anchors the "definitive"
   * answer that drives long-running engagement. Pinning a new reply in a
   * thread automatically un-pins any previously pinned sibling so each
   * thread has at most one pinned reply.
   */
  const { mutateAsync: pinReply } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, parentId }: { id: string; postId: string; parentId: string | null }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before pinning a reply.");
      if (user && !isGuestUser(user)) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        await api.post("/api/comments/" + encodeURIComponent(id) + "/pin", {}, { headers: { Authorization: "Bearer " + session.token } });
        return;
      }
      // Guest replies are scoped to this local browser account.
      const siblings = (await idb.getAllStrict<Comment>(STORE)).filter((comment) => comment.postId === targetPostId);
      for (const sib of siblings) {
        if (sib.localOwnerId === ownerId && sib.parentId === parentId && sib.isPinned && sib.id !== id) {
          await idb.putStrict(STORE, { ...sib, isPinned: false });
        }
      }
      const target = await idb.getStrict<Comment>(STORE, id);
      if (target?.localOwnerId === ownerId) {
        await idb.putStrict(STORE, { ...target, isPinned: !target.isPinned });
      }
      await trackEvent("comment_pinned", { postId: targetPostId, commentId: id, parentId });
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [STORE, "post", variables.postId] });
    },
  });

  /**
   * Edit a reply authored by the current user. Fossilized comments are
   * immutable — the edit is rejected (the UI also hides the Edit button
   * for fossilized comments, but this is the data-layer guard).
   */
  const { mutateAsync: editComment } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, content }: { id: string; postId: string; content: string }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before editing a comment.");
      if (user && !isGuestUser(user)) {
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        await api.request("/api/comments/" + encodeURIComponent(id), { method: "PATCH", json: { content }, headers: { Authorization: "Bearer " + session.token } });
        return;
      }
      const target = await idb.getStrict<Comment>(STORE, id);
      if (!target || target.localOwnerId !== ownerId) throw new Error("Comment not found");
      // Fossilized comments are immutable — the 30-day Consensus Summary
      // Block is locked down per the Hive-Mind spec.
      if (target.isFossilized) return;
      await idb.putStrict(STORE, {
        ...target,
        content,
        editedAt: Date.now(),
      });
      await trackEvent("comment_edited", { postId: targetPostId, commentId: id });
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [STORE, "post", variables.postId] });
    },
  });

  /**
   * Soft-delete a reply authored by the current user. Fossilized comments
   * are immutable and cannot be deleted. The reply is hidden from the
   * tree but kept in IDB so the author can restore it later.
   */
  const { mutateAsync: deleteComment } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, restore = false }: { id: string; postId: string; restore?: boolean }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a comment.");
      if (user && !isGuestUser(user)) {
        if (restore) throw new Error("Deleted server comments cannot be restored yet.");
        const session = await getAuthSession();
        if (!session?.token || session.uid !== user.uid) throw new Error("Your Supabase session is unavailable.");
        await api.request("/api/comments/" + encodeURIComponent(id), { method: "DELETE", headers: { Authorization: "Bearer " + session.token } });
        return;
      }
      const target = await idb.getStrict<Comment>(STORE, id);
      if (!target || target.localOwnerId !== ownerId) throw new Error("Comment not found");
      // Fossilized comments are immutable — cannot be deleted.
      if (target.isFossilized) return;
      await idb.putStrict(STORE, { ...target, isDeleted: !restore });
      await trackEvent("comment_deleted", { postId: targetPostId, commentId: id, restored: restore });
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: [STORE, "post", variables.postId] });
    },
  });

  /**
   * REMOVED with the river UI — comments are no longer grouped into
   * streams; classification now happens via reader votes (voteHouse /
   * voteMouth). Old records may still carry a `stream` property in
   * local data; it is ignored everywhere.
   */

  // Reject before React Query's optimistic callbacks, IndexedDB or analytics.
  const addComment = (args: { postId: string; parentId: string | null; content: string; authorName: string; isConfidential?: boolean }) =>
    !ownerId
      ? Promise.reject(new Error("Sign in or continue as a guest before replying."))
      : args.isConfidential
        ? Promise.reject(new Error("Confidential replies are unavailable"))
        : addCommentMutation(args);

  return {
    comments,
    isLoadingComments,
    buildCommentTree,
    addComment,
    voteComment,
    voteHouse,
    voteMouth,
    pinReply,
    editComment,
    deleteComment,
  };
}
