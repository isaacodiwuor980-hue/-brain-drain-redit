import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { Comment, Post } from "@/lib/types";
import { countSourceLinks } from "@/lib/hive-mind";
import { votingAvailable } from "@/lib/vote-availability";
import { useAuth } from "../auth/AuthContext";
import { getAuthSession } from "@/lib/auth-token";
import { env } from "@/lib/env";
import { ApiError } from "@/lib/api-client";
import { listPostComments, createPostComment, updatePostComment } from "@/lib/api/comments";

const STORE = "comments";

export interface CommentsQueryData {
  comments: Comment[];
  source: "shared" | "device_only" | "unavailable";
}

function isUncertainWrite(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

/** Bind every thread cache operation to the active post and account. */
export function commentQueryKey(postId: string | undefined, ownerId: string | null | undefined) {
  return [STORE, "post", postId, ownerId ?? "signed-out"] as const;
}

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
  const queryKey = commentQueryKey(postId, ownerId);

  const { data: commentsQuery = { comments: [], source: "unavailable" as const }, isLoading: isLoadingComments } = useQuery<CommentsQueryData>({
    queryKey,
    queryFn: async () => {
      if (!postId) return { comments: [], source: "unavailable" as const };
      const records = await idb.getAllStrict<Comment>(STORE).catch(() => []);
      // Existing unsent work is retained and visible only to the account that created it.
      const localComments = records
        .filter((comment) => comment.postId === postId && Boolean(ownerId) && comment.localOwnerId === ownerId)
        .map((comment) => ({
          ...comment,
          deliveryState: comment.deliveryState ?? "device_only" as const,
        }));

      if (!env.apiEnabled) {
        return { comments: localComments, source: localComments.length ? "device_only" as const : "unavailable" as const };
      }

      try {
        const session = await getAuthSession().catch(() => null);
        const token = ownerId && session?.uid === ownerId ? session.token : null;
        // Shared public comments can be read anonymously. Firestore Rules
        // verify that their parent post is public before returning any rows.
        const response = await listPostComments(postId, token);
        const sharedComments: Comment[] = response.comments
          .filter((comment) => comment.isConfidential !== true)
          .map((comment) => ({
            ...comment,
            reactions: {},
            localOwnerId: comment.authorId === ownerId ? ownerId : undefined,
            deliveryState: "shared" as const,
          }));
        const sharedIds = new Set(sharedComments.map((comment) => comment.id));
        return {
          comments: [
            ...sharedComments,
            ...localComments.filter((comment) => !sharedIds.has(comment.id)),
          ],
          source: "shared" as const,
        };
      } catch {
        // Never discard or auto-replay local drafts when the cloud is unavailable.
        return {
          comments: localComments,
          source: localComments.length ? "device_only" as const : "unavailable" as const,
        };
      }
    },
    enabled: Boolean(postId),
  });
  const comments = commentsQuery.comments;
  const commentsSource = commentsQuery.source;
  const deviceOnlyCommentCount = comments.filter((comment) => comment.deliveryState !== "shared").length;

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
      const queryKey = commentQueryKey(variables.postId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<CommentsQueryData>(queryKey);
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
      queryClient.setQueryData<CommentsQueryData>(queryKey, (old) => ({
        comments: [...(old?.comments ?? []), optimisticComment],
        source: old?.source ?? "device_only",
      }));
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
      const sourceLinks = countSourceLinks(content);
      const createdAt = Date.now();
      let newComment: Comment = {
        id: uuidv4(),
        postId: targetPostId,
        parentId,
        content,
        authorName,
        authorId: ownerId,
        localOwnerId: ownerId,
        reactions: {},
        createdAt,
        isConfidential: false,
        sourceLinks,
        deliveryState: "device_only",
      };

      const session = await getAuthSession().catch(() => null);
      if (env.apiEnabled && session?.uid === ownerId && session.token) {
        try {
          const response = await createPostComment(targetPostId, { id: newComment.id, content, parentId }, session.token);
          newComment = {
            ...response.comment,
            reactions: {},
            localOwnerId: ownerId,
            deliveryState: "shared",
          };
        } catch (error) {
          // A timeout/server failure may happen after Firestore committed.
          // Keep the exact local copy for review and never auto-retry it.
          newComment.deliveryState = isUncertainWrite(error) ? "pending_verification" : "device_only";
        }
      }

      if (newComment.deliveryState === "shared") {
        // The server has confirmed the write. A blocked local cache must not
        // turn a successful shared reply into a failed mutation; the next
        // query can retrieve it again from Firestore.
        await idb.putStrict(STORE, newComment).catch(() => undefined);
      } else {
        // Device-only and uncertain drafts must be durable locally before
        // the UI can report that the draft was retained.
        await idb.putStrict(STORE, newComment);
      }
      try {
        const post = await idb.get<Post>("posts", targetPostId);
        if (post && (post.localOwnerId === ownerId || post.userId === ownerId)) {
          await idb.putStrict("posts", {
            ...post,
            commentCount: Math.max(0, post.commentCount || 0) + 1,
          });
        }
      } catch {
        // The comment itself is already persisted; a local counter is optional.
      }

      void trackEvent("comment_created", {
        postId: targetPostId,
        isReply: Boolean(parentId),
        contentLength: content.length,
        isConfidential: false,
        sourceLinks,
        deliveryState: newComment.deliveryState,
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
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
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
    onMutate: async ({ id, direction, postId: targetPostId }) => {
      const queryKey = commentQueryKey(targetPostId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<CommentsQueryData>(queryKey);
      if (previous) {
        queryClient.setQueryData<CommentsQueryData>(queryKey, (old) => !old ? old : ({
          ...old,
          comments: old.comments.map((comment) => {
            if (comment.id !== id) return comment;
            const currentVote = comment.myVote ?? null;
            const upvotes = comment.upvotes ?? 0;
            const downvotes = comment.downvotes ?? 0;
            if (direction === "up") {
              if (currentVote === "up") return { ...comment, upvotes: Math.max(0, upvotes - 1), myVote: null };
              if (currentVote === "down") return { ...comment, downvotes: Math.max(0, downvotes - 1), upvotes: upvotes + 1, myVote: "up" as const };
              return { ...comment, upvotes: upvotes + 1, myVote: "up" as const };
            }
            if (currentVote === "down") return { ...comment, downvotes: Math.max(0, downvotes - 1), myVote: null };
            if (currentVote === "up") return { ...comment, upvotes: Math.max(0, upvotes - 1), downvotes: downvotes + 1, myVote: "down" as const };
            return { ...comment, downvotes: downvotes + 1, myVote: "down" as const };
          }),
        }));
      }
      return { previous, queryKey };
    },
    mutationFn: async ({ id, direction, postId: targetPostId }: { id: string; direction: "up" | "down"; postId: string }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before reacting to a local comment.");
      const comment = await idb.getStrict<Comment>(STORE, id);
      if (!comment || comment.localOwnerId !== ownerId) throw new Error("Comment not found");

      const currentVote = comment.myVote ?? null;
      const upvotes = comment.upvotes ?? 0;
      const downvotes = comment.downvotes ?? 0;

      let newUpvotes = upvotes;
      let newDownvotes = downvotes;
      let newMyVote: "up" | "down" | null;

      if (direction === "up") {
        if (currentVote === "up") {
          newUpvotes = Math.max(0, upvotes - 1);
          newMyVote = null;
        } else if (currentVote === "down") {
          newDownvotes = Math.max(0, downvotes - 1);
          newUpvotes = upvotes + 1;
          newMyVote = "up";
        } else {
          newUpvotes = upvotes + 1;
          newMyVote = "up";
        }
      } else {
        if (currentVote === "down") {
          newDownvotes = Math.max(0, downvotes - 1);
          newMyVote = null;
        } else if (currentVote === "up") {
          newUpvotes = Math.max(0, upvotes - 1);
          newDownvotes = downvotes + 1;
          newMyVote = "down";
        } else {
          newDownvotes = downvotes + 1;
          newMyVote = "down";
        }
      }

      await idb.putStrict(STORE, {
        ...comment,
        upvotes: newUpvotes,
        downvotes: newDownvotes,
        myVote: newMyVote,
      });
      void trackEvent("comment_reaction", {
        postId: targetPostId,
        commentId: id,
        reactionType: direction,
        active: newMyVote !== null,
      }).catch(() => undefined);
    },
    onError: (_err, _vars, context) => {
      // Rollback on failure.
      if (context?.previous !== undefined && context.queryKey) {
        queryClient.setQueryData(context.queryKey, context.previous);
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
    },
  });

  /**
   * Classification votes — replace the 4-river author self-selection with
   * reader votes. The community classifies each comment as either:
   *  - "house" → House view: institutional / verifiable evidence
   *              (facts, official sources, expert consensus)
   *  - "mouth" → Word of mouth: crowd sentiment / lived experience
   *
   * Mutually exclusive (voting one clears the other), toggle-off on
   * re-click, optimistic cache update (same instant feel as voteComment).
   */
  const { mutateAsync: voteClassification } = useMutation({
    onMutate: async ({ id, classification, postId: targetPostId }) => {
      const queryKey = commentQueryKey(targetPostId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<CommentsQueryData>(queryKey);
      if (previous) {
        queryClient.setQueryData<CommentsQueryData>(queryKey, (old) => !old ? old : ({
          ...old,
          comments: old.comments.map((comment) => {
            if (comment.id !== id) return comment;
            const isHouse = classification === "house";
            const active = isHouse ? (comment.myHouseVote ?? false) : (comment.myMouthVote ?? false);
            if (isHouse) {
              return {
                ...comment,
                houseVotes: Math.max(0, (comment.houseVotes ?? 0) + (active ? -1 : 1)),
                myHouseVote: !active,
                mouthVotes: !active && (comment.myMouthVote ?? false) ? Math.max(0, (comment.mouthVotes ?? 0) - 1) : (comment.mouthVotes ?? 0),
                myMouthVote: !active ? false : comment.myMouthVote,
              };
            }
            return {
              ...comment,
              mouthVotes: Math.max(0, (comment.mouthVotes ?? 0) + (active ? -1 : 1)),
              myMouthVote: !active,
              houseVotes: !active && (comment.myHouseVote ?? false) ? Math.max(0, (comment.houseVotes ?? 0) - 1) : (comment.houseVotes ?? 0),
              myHouseVote: !active ? false : comment.myHouseVote,
            };
          }),
        }));
      }
      return { previous, queryKey };
    },
    mutationFn: async ({ id, classification, postId: targetPostId }: { id: string; classification: "house" | "mouth"; postId: string }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before classifying a local comment.");
      const comment = await idb.getStrict<Comment>(STORE, id);
      if (!comment || comment.localOwnerId !== ownerId) throw new Error("Comment not found for the active account.");
      const isHouse = classification === "house";
      const active = isHouse ? (comment.myHouseVote ?? false) : (comment.myMouthVote ?? false);
      const next: Comment = { ...comment };
      if (isHouse) {
        next.houseVotes = Math.max(0, (comment.houseVotes ?? 0) + (active ? -1 : 1));
        next.myHouseVote = !active;
        if (!active && (comment.myMouthVote ?? false)) {
          next.mouthVotes = Math.max(0, (comment.mouthVotes ?? 0) - 1);
          next.myMouthVote = false;
        }
      } else {
        next.mouthVotes = Math.max(0, (comment.mouthVotes ?? 0) + (active ? -1 : 1));
        next.myMouthVote = !active;
        if (!active && (comment.myHouseVote ?? false)) {
          next.houseVotes = Math.max(0, (comment.houseVotes ?? 0) - 1);
          next.myHouseVote = false;
        }
      }
      await idb.putStrict(STORE, next);
      void trackEvent("comment_classified", { postId: targetPostId, commentId: id, classification, active: !active }).catch(() => undefined);
    },
    onError: (_err, _vars, context) => {
      if (context?.previous !== undefined && context.queryKey) {
        queryClient.setQueryData(context.queryKey, context.previous);
      }
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
    },
  });

  // The old local vote fields are neither account-scoped nor synchronized;
  // do not run optimistic mutations or analytics while voting is disabled.
  const voteComment = (args: { id: string; postId: string; direction: "up" | "down" }) =>
    votingAvailable() ? voteCommentMutation(args) : Promise.reject(new Error("Voting temporarily unavailable"));
  const voteHouse = (args: { id: string; postId: string }) =>
    votingAvailable() ? voteClassification({ ...args, classification: "house" as const }) : Promise.reject(new Error("Voting temporarily unavailable"));
  const voteMouth = (args: { id: string; postId: string }) =>
    votingAvailable() ? voteClassification({ ...args, classification: "mouth" as const }) : Promise.reject(new Error("Voting temporarily unavailable"));

  /**
   * Pin a single reply per thread — the post author anchors the "definitive"
   * answer that drives long-running engagement. Pinning a new reply in a
   * thread automatically un-pins any previously pinned sibling so each
   * thread has at most one pinned reply.
   */
  const { mutateAsync: pinReply } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, parentId }: { id: string; postId: string; parentId: string | null }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before pinning a local comment.");
      // Only this account's local replies can be modified.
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
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
    },
  });

  /**
   * Edit a reply authored by the current user. Fossilized comments are
   * immutable — the edit is rejected (the UI also hides the Edit button
   * for fossilized comments, but this is the data-layer guard).
   */
  const { mutateAsync: editComment } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, content }: { id: string; postId: string; content: string }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before editing a reply.");
      const cached = queryClient.getQueryData<CommentsQueryData>(commentQueryKey(targetPostId, ownerId))
        ?.comments.find((comment) => comment.id === id);
      const stored = await idb.getStrict<Comment>(STORE, id).catch(() => undefined);
      const target = cached?.deliveryState === "shared" ? cached : stored?.localOwnerId === ownerId ? stored : cached;
      if (!target || target.authorId !== ownerId) throw new Error("Comment not found");
      if (target.isFossilized) throw new Error("This reply is locked and cannot be edited.");

      if (target.deliveryState === "shared") {
        const session = await getAuthSession().catch(() => null);
        if (session?.uid !== ownerId || !session.token) throw new Error("Sign in again to edit this shared reply.");
        const response = await updatePostComment(targetPostId, id, { content }, session.token);
        const updated = { ...response.comment, reactions: {}, localOwnerId: ownerId, deliveryState: "shared" as const };
        await idb.putStrict(STORE, updated).catch(() => undefined);
      } else {
        if (!stored || stored.localOwnerId !== ownerId) throw new Error("Device-only reply is not available on this device.");
        await idb.putStrict(STORE, { ...target, content, editedAt: Date.now(), deliveryState: target.deliveryState ?? "device_only" });
      }
      await trackEvent("comment_edited", { postId: targetPostId, commentId: id }).catch(() => undefined);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
    },
  });

  /**
   * Soft-delete a reply authored by the current user. Fossilized comments
   * are immutable and cannot be deleted. The reply is hidden from the
   * tree but kept in IDB so the author can restore it later.
   */
  const { mutateAsync: deleteComment } = useMutation({
    mutationFn: async ({ id, postId: targetPostId, restore = false }: { id: string; postId: string; restore?: boolean }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a reply.");
      const cached = queryClient.getQueryData<CommentsQueryData>(commentQueryKey(targetPostId, ownerId))
        ?.comments.find((comment) => comment.id === id);
      const stored = await idb.getStrict<Comment>(STORE, id).catch(() => undefined);
      const target = cached?.deliveryState === "shared" ? cached : stored?.localOwnerId === ownerId ? stored : cached;
      if (!target || target.authorId !== ownerId) throw new Error("Comment not found");
      if (target.isFossilized) throw new Error("This reply is locked and cannot be deleted.");

      if (target.deliveryState === "shared") {
        const session = await getAuthSession().catch(() => null);
        if (session?.uid !== ownerId || !session.token) throw new Error("Sign in again to change this shared reply.");
        const response = await updatePostComment(targetPostId, id, { isDeleted: !restore }, session.token);
        const updated = { ...response.comment, reactions: {}, localOwnerId: ownerId, deliveryState: "shared" as const };
        await idb.putStrict(STORE, updated).catch(() => undefined);
      } else {
        if (!stored || stored.localOwnerId !== ownerId) throw new Error("Device-only reply is not available on this device.");
        await idb.putStrict(STORE, { ...target, isDeleted: !restore, deliveryState: target.deliveryState ?? "device_only" });
      }
      await trackEvent("comment_deleted", { postId: targetPostId, commentId: id, restored: restore }).catch(() => undefined);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: commentQueryKey(variables.postId, ownerId), exact: true });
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
    commentsSource,
    deviceOnlyCommentCount,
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
