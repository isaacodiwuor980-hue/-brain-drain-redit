import { useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { idb } from "@/lib/db";
import { trackEvent } from "@/lib/analytics";
import { Comment, Post, TaggedPersonRef } from "@/lib/types";
import { buildCommentTree } from "@/lib/comment-tree";
export type { CommentWithChildren } from "@/lib/comment-tree";
import { mergeCommentSources } from "@/lib/comment-source";
import { countSourceLinks } from "@/lib/source-links";
import { votingAvailable } from "@/lib/vote-availability";
import { env } from "@/lib/env";
import { getAuthSession } from "@/lib/auth-token";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { isGuestUser } from "@/lib/user-data";
import { isOwnedLocalPost } from "@/lib/local-record-policy";
import {
  createPostComment,
  deletePostComment,
  editPostComment,
  isSharedCommentsFeatureDisabled,
  listPostComments,
  restorePostComment,
  togglePostCommentPin,
} from "@/lib/api/comments";
import { useAuth } from "../auth/AuthContext";

const STORE = "comments";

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

interface CommentPageMeta {
  hasMore: boolean;
  nextCursor: string | null;
  isLoadingMore: boolean;
  /** Older pages the reader has opened, so a refresh does not drop them. */
  pages?: number;
}

const EMPTY_COMMENT_PAGE_META: CommentPageMeta = {
  hasMore: false,
  nextCursor: null,
  isLoadingMore: false,
};

export function commentPaginationQueryKey(postId: string | undefined, ownerId: string | null | undefined) {
  return [...commentQueryKey(postId, ownerId), "pagination"] as const;
}

export function useComments(postId?: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = commentQueryKey(postId, ownerId);
  const paginationKey = commentPaginationQueryKey(postId, ownerId);

  const { data: pagination = EMPTY_COMMENT_PAGE_META } = useQuery<CommentPageMeta>({
    queryKey: paginationKey,
    queryFn: async () => EMPTY_COMMENT_PAGE_META,
    enabled: false,
    initialData: EMPTY_COMMENT_PAGE_META,
    staleTime: Infinity,
  });

  const {
    data: comments = [],
    isLoading: isLoadingComments,
    isError: isCommentsError,
    refetch: refetchComments,
  } = useQuery<Comment[]>({
    queryKey,
    queryFn: async ({ signal }) => {
      const openedPages = queryClient.getQueryData<CommentPageMeta>(paginationKey)?.pages ?? 1;
      queryClient.setQueryData<CommentPageMeta>(paginationKey, EMPTY_COMMENT_PAGE_META);
      if (!postId) return [];

      let localComments: Comment[] = [];
      if (ownerId) {
        try {
          const records = await idb.getAllStrict<Comment>(STORE);
          // Legacy comments without an owner remain on disk but are withheld
          // from other accounts until an explicit recovery flow can identify them.
          localComments = records.filter((comment) =>
            comment.postId === postId && comment.localOwnerId === ownerId,
          );
        } catch (error) {
          // A blocked device store must not prevent public/shared threads from
          // loading. In local-only mode, preserve the storage error.
          if (!env.apiEnabled || !env.features.sharedComments) throw error;
        }
      }

      // The browser setting is only an enablement hint. The API additionally
      // requires its server environment gate and database feature flag.
      if (!env.apiEnabled || !env.features.sharedComments) return localComments;

      const session = await getAuthSession().catch(() => null);
      if (session && (!ownerId || session.uid !== ownerId)) {
        throw new Error("Your sign-in changed. Refresh the page before loading comments.");
      }
      if (ownerId && !isGuestUser(user) && (!session?.token || session.uid !== ownerId)) {
        throw new Error("Your sign-in changed. Sign in again to load comments.");
      }
      if (isGuestUser(user) && session) {
        throw new Error("Your sign-in changed. Refresh the page before loading comments.");
      }
      const authToken = session?.token ?? null;
      try {
        let shared = await listPostComments(postId, authToken, signal);
        const all = [...shared.comments];
        let pages = 1;
        while (pages < openedPages && shared.hasMore && shared.nextCursor) {
          shared = await listPostComments(postId, authToken, signal, shared.nextCursor);
          const ids = new Set(all.map((comment) => comment.id));
          all.push(...shared.comments.filter((comment) => !ids.has(comment.id)));
          pages += 1;
        }
        queryClient.setQueryData<CommentPageMeta>(paginationKey, {
          hasMore: shared.hasMore,
          nextCursor: shared.nextCursor,
          isLoadingMore: false,
          pages,
        });
        return mergeCommentSources(all, localComments, ownerId);
      } catch (error) {
        // Local mode is a permitted fallback only when the server explicitly
        // says the feature is disabled. Network errors, auth failures and 5xx
        // must remain visible as errors rather than masquerading as sync.
        if (isSharedCommentsFeatureDisabled(error)) {
          queryClient.setQueryData<CommentPageMeta>(paginationKey, EMPTY_COMMENT_PAGE_META);
          return localComments;
        }
        throw error;
      }
    },
    enabled: Boolean(postId && (ownerId || (env.apiEnabled && env.features.sharedComments))),
  });

  const loadMoreComments = useCallback(async () => {
    if (!postId || !env.apiEnabled || !env.features.sharedComments) return;
    const currentMeta = queryClient.getQueryData<CommentPageMeta>(paginationKey) ?? EMPTY_COMMENT_PAGE_META;
    if (!currentMeta.hasMore || !currentMeta.nextCursor || currentMeta.isLoadingMore) return;

    queryClient.setQueryData<CommentPageMeta>(paginationKey, {
      ...currentMeta,
      isLoadingMore: true,
    });

    try {
      const session = await getAuthSession().catch(() => null);
      if (session && (!ownerId || session.uid !== ownerId)) {
        throw new Error("Your sign-in changed. Refresh the page before loading older comments.");
      }
      if (ownerId && !isGuestUser(user) && (!session?.token || session.uid !== ownerId)) {
        throw new Error("Your sign-in changed. Sign in again to load older comments.");
      }
      if (isGuestUser(user) && session) {
        throw new Error("Your sign-in changed. Refresh the page before loading older comments.");
      }

      const page = await listPostComments(
        postId,
        session?.token ?? null,
        undefined,
        currentMeta.nextCursor,
      );
      if (page.hasMore && page.nextCursor === currentMeta.nextCursor) {
        throw new Error("The comment service returned a repeated pagination cursor.");
      }

      queryClient.setQueryData<Comment[]>(queryKey, (previous = []) => {
        const existingIds = new Set(previous.map((comment) => comment.id));
        const appended = page.comments.filter((comment) => !existingIds.has(comment.id));
        return appended.length ? [...previous, ...appended] : previous;
      });
      queryClient.setQueryData<CommentPageMeta>(paginationKey, {
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        isLoadingMore: false,
        pages: (currentMeta.pages ?? 1) + 1,
      });
    } catch (error) {
      queryClient.setQueryData<CommentPageMeta>(paginationKey, {
        ...currentMeta,
        isLoadingMore: false,
      });
      throw error;
    }
  }, [postId, ownerId, user, queryClient, queryKey, paginationKey]);

  const { mutateAsync: addCommentMutation } = useMutation({
    // Optimistic UI: pre-write the new comment into the React Query cache so
    // it appears in the thread BEFORE the IDB write resolves.
    onMutate: async (variables: {
      postId: string;
      parentId: string | null;
      content: string;
      authorName: string;
      isConfidential?: boolean;
      mentions?: TaggedPersonRef[];
    }) => {
      const queryKey = commentQueryKey(variables.postId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Comment[]>(queryKey);
      const sourceLinks = countSourceLinks(variables.content);
      const optimisticComment: Comment = {
        id: `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        postId: variables.postId,
        parentId: variables.parentId,
        content: variables.content,
        authorName: variables.authorName,
        authorId: ownerId ?? undefined,
        localOwnerId: ownerId ?? undefined,
        reactions: {},
        createdAt: Date.now(),
        isConfidential: variables.isConfidential,
        isOptimistic: true,
        sourceLinks,
        mentions: variables.mentions?.length ? variables.mentions : undefined,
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
      mentions,
    }: {
      postId: string;
      parentId: string | null;
      content: string;
      authorName: string;
      isConfidential?: boolean;
      mentions?: TaggedPersonRef[];
    }) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before replying.");
      const sourceLinks = countSourceLinks(content);
      const newComment: Comment = {
        id: uuidv4(),
        postId: targetPostId,
        parentId,
        content,
        authorName,
        authorId: ownerId ?? "me",
        localOwnerId: ownerId,
        deliveryState: "device_only",
        reactions: {},
        createdAt: Date.now(),
        isConfidential,
        sourceLinks,
        mentions: mentions?.length ? mentions : undefined,
      };

      if (!isConfidential && env.apiEnabled && env.features.sharedComments && !isGuestUser(user)) {
        const authToken = await getVerifiedAuthToken(ownerId);
        try {
          const response = await createPostComment({
            id: newComment.id,
            postId: targetPostId,
            parentId,
            content,
          }, authToken);
          return {
            ...response.comment,
            reactions: {},
            deliveryState: "shared",
            isConfidential: false,
            sourceLinks,
            mentions: mentions?.length ? mentions : undefined,
          } satisfies Comment;
        } catch (error) {
          // Fall back only for the explicit database/deployment flag-off
          // response. A timeout or 5xx may follow a committed write, so it
          // must remain an uncertain result and never create a local twin.
          if (!isSharedCommentsFeatureDisabled(error)) throw error;
        }
      }

      await idb.putStrict(STORE, newComment);

      // Increment the post's commentCount. This is a denormalized counter
      // — if it fails (rare IDB error), the comment is already persisted
      // so we must NOT let this failure trigger onError (which would
      // roll back the optimistic cache and hide the comment from the UI).
      // Wrap in its own try/catch so the mutation still succeeds (B.4 fix).
      try {
        const post = await idb.getStrict<Post>("posts", targetPostId);
        if (post && isOwnedLocalPost(post, ownerId)) {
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
      // Defense in depth: the exported wrapper is not the only boundary.
      // Never optimistically write a vote while voting is release-disabled.
      if (!votingAvailable()) throw new Error("Voting temporarily unavailable");
      // Optimistic UI — update the cache instantly so the user sees
      // their vote register with zero latency. If the mutation fails,
      // onMutate's snapshot is restored. This matches Reddit's vote
      // feel (instant response, no flash).
      const queryKey = commentQueryKey(targetPostId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Comment[]>(queryKey);
      if (previous) {
        queryClient.setQueryData<Comment[]>(queryKey, (old = []) =>
          old.map((c) => {
            if (c.id !== id) return c;
            const currentVote = c.myVote ?? null;
            const upvotes = c.upvotes ?? 0;
            const downvotes = c.downvotes ?? 0;
            if (direction === "up") {
              if (currentVote === "up") return { ...c, upvotes: Math.max(0, upvotes - 1), myVote: null };
              if (currentVote === "down") return { ...c, downvotes: Math.max(0, downvotes - 1), upvotes: upvotes + 1, myVote: "up" as const };
              return { ...c, upvotes: upvotes + 1, myVote: "up" as const };
            } else {
              if (currentVote === "down") return { ...c, downvotes: Math.max(0, downvotes - 1), myVote: null };
              if (currentVote === "up") return { ...c, upvotes: Math.max(0, upvotes - 1), downvotes: downvotes + 1, myVote: "down" as const };
              return { ...c, downvotes: downvotes + 1, myVote: "down" as const };
            }
          }),
        );
      }
      return { previous, queryKey };
    },
    mutationFn: async ({ id, direction, postId: targetPostId }: { id: string; direction: "up" | "down"; postId: string }) => {
      if (!votingAvailable()) throw new Error("Voting temporarily unavailable");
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
      if (!votingAvailable()) throw new Error("Voting temporarily unavailable");
      const queryKey = commentQueryKey(targetPostId, ownerId);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Comment[]>(queryKey);
      if (previous) {
        queryClient.setQueryData<Comment[]>(queryKey, (old = []) =>
          old.map((c) => {
            if (c.id !== id) return c;
            const isHouse = classification === "house";
            const active = isHouse ? (c.myHouseVote ?? false) : (c.myMouthVote ?? false);
            if (isHouse) {
              return {
                ...c,
                houseVotes: Math.max(0, (c.houseVotes ?? 0) + (active ? -1 : 1)),
                myHouseVote: !active,
                mouthVotes: !active && (c.myMouthVote ?? false) ? Math.max(0, (c.mouthVotes ?? 0) - 1) : (c.mouthVotes ?? 0),
                myMouthVote: !active ? false : c.myMouthVote,
              };
            }
            return {
              ...c,
              mouthVotes: Math.max(0, (c.mouthVotes ?? 0) + (active ? -1 : 1)),
              myMouthVote: !active,
              houseVotes: !active && (c.myHouseVote ?? false) ? Math.max(0, (c.houseVotes ?? 0) - 1) : (c.houseVotes ?? 0),
              myHouseVote: !active ? false : c.myHouseVote,
            };
          }),
        );
      }
      return { previous, queryKey };
    },
    mutationFn: async ({ id, classification, postId: targetPostId }: { id: string; classification: "house" | "mouth"; postId: string }) => {
      if (!votingAvailable()) throw new Error("Voting temporarily unavailable");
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
      if (!ownerId) throw new Error("Sign in or continue as a guest before pinning a reply.");
      const cached = queryClient.getQueryData<Comment[]>(commentQueryKey(targetPostId, ownerId))
        ?.find((comment) => comment.id === id);
      if (cached?.deliveryState === "shared") {
        if (cached.isPostAuthor !== true) throw new Error("Only the post author can pin a shared reply.");
        const authToken = await getVerifiedAuthToken(ownerId);
        await togglePostCommentPin(id, authToken);
        return;
      }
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
      if (!ownerId) throw new Error("Sign in or continue as a guest before editing a comment.");
      const cached = queryClient.getQueryData<Comment[]>(commentQueryKey(targetPostId, ownerId))
        ?.find((comment) => comment.id === id);
      if (cached?.deliveryState === "shared") {
        if (cached.isOwn !== true) throw new Error("Comment ownership required.");
        if (cached.isFossilized) throw new Error("This comment is immutable.");
        const authToken = await getVerifiedAuthToken(ownerId);
        await editPostComment(id, content, authToken);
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
      if (!ownerId) throw new Error("Sign in or continue as a guest before changing a comment.");
      const cached = queryClient.getQueryData<Comment[]>(commentQueryKey(targetPostId, ownerId))
        ?.find((comment) => comment.id === id);
      if (cached?.deliveryState === "shared") {
        if (cached.isOwn !== true) throw new Error("Comment ownership required.");
        if (cached.isFossilized) throw new Error("This comment is immutable.");
        const authToken = await getVerifiedAuthToken(ownerId);
        if (restore) await restorePostComment(id, authToken);
        else await deletePostComment(id, authToken);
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
  const addComment = (args: {
    postId: string;
    parentId: string | null;
    content: string;
    authorName: string;
    isConfidential?: boolean;
    mentions?: TaggedPersonRef[];
  }) =>
    !ownerId
      ? Promise.reject(new Error("Sign in or continue as a guest before replying."))
      : args.isConfidential
        ? Promise.reject(new Error("Confidential replies are unavailable"))
        : addCommentMutation(args);

  return {
    comments,
    isLoadingComments,
    isCommentsError,
    refetchComments,
    hasMoreComments: pagination.hasMore,
    isLoadingMoreComments: pagination.isLoadingMore,
    loadMoreComments,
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
