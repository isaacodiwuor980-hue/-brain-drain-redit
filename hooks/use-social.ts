import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/auth/AuthContext";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { idb } from "../lib/db";
import { trackEvent } from "../lib/analytics";
import { Post } from "../lib/types";
import type { PostPublicationOutcome } from "../lib/post-publication";
import { togglePostReaction } from "../lib/post-votes";
import {
  createPost as createPostApi,
  fetchFeed,
  toCreatePostInput,
  reactToPost as reactToPostApi,
  isApiError,
} from "../lib/api/feed";
import { ApiError } from "../lib/api-client";
import { getAuthSession } from "../lib/auth-token";
import { getVerifiedAuthToken } from "@/lib/verified-auth-token";
import { env } from "../lib/env";
import { queueOfflineAction } from "../lib/offline-sync";
import { useOnlineStatus } from "./use-online-status";
import { useToast } from "./use-toast";
import { mayStartVote } from "../lib/online-vote-policy";
import { votingAvailable } from "../lib/vote-availability";
import { hideCachedVoteDetailsV1 } from "../lib/vote-display-privacy";
import { maySendPostAs } from "../lib/post-owner-safety";
import {
  canMutateCachedPostLocally,
  canReadCachedPost,
  isExplicitlyPublicCachedPost,
  isOwnedLocalPost,
} from "../lib/local-record-policy";
import { LOCAL_POSTS_CHANGED_EVENT } from "./use-my-posts";
import type { FeedCursor } from "../lib/feed-cursor";

/** Posts fetched per page. Matches the server max (feed.ts limit.max = 50). */
const PAGE_SIZE = 30;

function reactionRollbackError(message: string): Error {
  const error = new Error(message) as Error & { shouldRollback: boolean };
  error.shouldRollback = true;
  return error;
}

/**
 * One fetched feed page: the merged posts PLUS the server's hasMore cursor.
 * The cursor must live per-page so useInfiniteQuery knows whether a next
 * page exists (B4 pagination fix — the feed used to be hard-capped at one
 * 30-post page because offset/hasMore were never wired).
 */
interface FeedPage {
  posts: Post[];
  hasMore: boolean;
  nextCursor?: FeedCursor | null;
  ranking?: "chronological" | "tsrg_live_v1" | "chronological_fallback";
}

/**
 * Decide whether a feed-fetch error should be surfaced to the UI as a
 * "backend down" state. 401 is expected for guests (some routes require
 * auth) and must NOT surface as a feed failure; everything else (network
 * error, 500, timeout, Supabase 502) should surface so the user can
 * distinguish a genuinely empty feed from a fallback showing cached/seed
 * data.
 */
export function shouldSurfaceFeedError(error: unknown): boolean {
  // 401 (auth required) is expected for guests — not a feed failure.
  if (isApiError(error, 401)) return false;
  // B10: request aborts (React Query cancels in-flight fetches on key change
  // or unmount) are control flow, NOT backend failures — never surface them.
  // api-client converts aborts to ApiError("Request timed out or was aborted", 0).
  if (error instanceof ApiError && error.status === 0 && /abort/i.test(error.message)) {
    return false;
  }
  // Any other error (network, 5xx, timeout, Supabase error) surfaces.
  return true;
}

export function useSocial(mode: "foryou" | "following" = "foryou", topicId: string | null = null) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const ownerIdRef = useRef(ownerId);
  useEffect(() => {
    ownerIdRef.current = ownerId;
  }, [ownerId]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onLocalPostsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{
        ownerId?: string;
        postId?: string;
        action?: "created" | "updated" | "deleted";
        source?: string;
      }>).detail;
      if (detail?.ownerId && ownerId && detail.ownerId !== ownerId) return;
      if (detail?.source === "use-social") return;
      const targetKey = ownerId ?? "signed-out";
      if (detail?.postId && detail.action !== "created" && detail.action !== "updated") {
        const queries = queryClient.getQueriesData<InfiniteData<FeedPage>>({ queryKey: ["posts", targetKey] });
        for (const [key] of queries) {
          queryClient.setQueryData<InfiniteData<FeedPage>>(key, (old) => {
            if (!old || !Array.isArray(old.pages)) return old;
            return {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                posts: page.posts.filter((p) => p.id !== detail.postId),
              })),
            };
          });
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["posts", targetKey] });
    };
    window.addEventListener(LOCAL_POSTS_CHANGED_EVENT, onLocalPostsChanged);
    return () => window.removeEventListener(LOCAL_POSTS_CHANGED_EVENT, onLocalPostsChanged);
  }, [ownerId, queryClient]);
  const onlineStatus = useOnlineStatus();
  const { toast } = useToast();

  // Tracks whether the LAST cloud fetch failed with a non-auth error.
  // React Query's isError stays false because the query returns an empty page
  // on failure, so we surface the failure via
  // this ref + key-scoped state pair instead. Switching feed mode, topic, or
  // account clears stale failure state automatically.
  const feedKey = `${ownerId ?? "signed-out"}:${mode}:${topicId ?? ""}`;
  const feedFailedRef = useRef(false);
  const [feedFailure, setFeedFailure] = useState<{ key: string; failed: boolean }>({
    key: feedKey,
    failed: false,
  });
  const feedFailed = feedFailure.key === feedKey && feedFailure.failed;

  const query = useInfiniteQuery<FeedPage>({
    queryKey: ["posts", ownerId ?? "signed-out", mode, topicId, "cursor-v1"],
    staleTime: 30_000,
    initialPageParam: null as FeedCursor | null,
    queryFn: async ({ pageParam, signal }) => {
      const cursor = pageParam as FeedCursor | null;

      // When shared posting is disabled (or this is an explicit local-only
      // build), show only this owner's posts that were explicitly marked as
      // device-only. Never surface unowned legacy rows or another account's
      // cached data, and never pretend a local draft is a shared feed result.
      if (!env.apiEnabled || !env.features.sharedPosts) {
        feedFailedRef.current = false;
        setFeedFailure({ key: feedKey, failed: false });
        if (mode === "following" || !ownerId) {
          return { posts: [], hasMore: false, ranking: "chronological" as const };
        }
        const stored = await idb.getAll<Post>("posts");
        const ownedLocalPosts = stored
          .filter((post) =>
            post.localOwnerId === ownerId &&
            post.localOnly === true &&
            (!topicId || post.topicId === topicId) &&
            typeof post.id === "string" &&
            /^[A-Za-z0-9_-]{1,120}$/.test(post.id) &&
            typeof post.content === "string" &&
            Number.isFinite(post.createdAt) &&
            Number.isFinite(new Date(post.createdAt).getTime()),
          )
          .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
        const cursorIndex = cursor
          ? ownedLocalPosts.findIndex((post) =>
              post.id === cursor.id && new Date(post.createdAt).toISOString() === cursor.createdAt,
            )
          : -1;
        const startIndex = cursor ? (cursorIndex >= 0 ? cursorIndex + 1 : ownedLocalPosts.length) : 0;
        const pagePosts = ownedLocalPosts.slice(startIndex, startIndex + PAGE_SIZE)
          .map((post) => ({ ...post, localOnly: true }));
        const lastPost = pagePosts[pagePosts.length - 1];
        const hasMore = startIndex + pagePosts.length < ownedLocalPosts.length;
        return {
          posts: pagePosts,
          hasMore,
          nextCursor: hasMore && lastPost
            ? { createdAt: new Date(lastPost.createdAt).toISOString(), id: lastPost.id }
            : null,
          ranking: "chronological" as const,
        };
      }

      // Reset failure flag at the start of each attempt.
      feedFailedRef.current = false;
      try {
        // B10: forward React Query's signal so switching modes/topics
        // cancels the in-flight request instead of racing it.
        const response = await fetchFeed({
          mode,
          topic: topicId,
          limit: PAGE_SIZE,
          cursor,
          ranking: mode === "foryou" && env.features.tsrgLive ? "tsrg" : undefined,
          signal,
        });
        // Cloud fetch succeeded — clear any previously-surfaced failure.
        setFeedFailure({ key: feedKey, failed: false });
        // Do not rewrite the unscoped device cache from a feed read. It may
        // contain another account's draft or fields with uncertain provenance.
        if (mode === "following") {
          // B3: keep the Following tab honest — cloud results ONLY. The IDB
          // cache is the For-You universe (cold-start seeds, demo posts and
          // everything ever cached); merging it here would show content from
          // people the user does not follow.
          return { posts: hideCachedVoteDetailsV1(response.posts), hasMore: response.hasMore, nextCursor: response.nextCursor, ranking: response.ranking ?? "chronological" };
        }
        return { posts: hideCachedVoteDetailsV1(response.posts), hasMore: response.hasMore, nextCursor: response.nextCursor, ranking: response.ranking ?? "chronological" };
      } catch (error) {
        // Cached posts cannot establish current visibility or ownership.
        // Preserve them on device but do not render them as feed results.
        if (shouldSurfaceFeedError(error)) {
          feedFailedRef.current = true;
          setFeedFailure({ key: feedKey, failed: true });
          console.warn("[feed] Cloud fetch failed; unverified cached posts are hidden.");
        } else {
          setFeedFailure({ key: feedKey, failed: false });
        }
        // B3: Following failures (including the signed-out empty page) stay
        // empty — never fall back to the For-You universe under this tab.
        if (mode === "following") return { posts: [], hasMore: false };
        return { posts: [], hasMore: false };
      }
    },
    // Keep the exact server timestamp (including microseconds) for keyset paging.
    getNextPageParam: (lastPage) => lastPage.hasMore ? lastPage.nextCursor ?? undefined : undefined,
  });

  // Flatten fetched pages into a deduped list; offline visibility is unknown.
  const posts = useMemo(() => {
    const data = query.data;
    const localFeedOnly = !env.apiEnabled || !env.features.sharedPosts;
    if (!data || (onlineStatus === "offline" && !localFeedOnly)) return [];
    const seen = new Set<string>();
    const out: Post[] = [];
    for (const page of data.pages) {
      for (const post of page.posts) {
        if (seen.has(post.id)) continue;
        seen.add(post.id);
        out.push(post);
      }
    }
    // Shared local cache may contain another account's old selection and vote
    // totals. Hide those fields while the server-confirmed read is gated.
    // Every page is ordered by the server. Chronological fallback pages
    // are already newest-first; TSRG pages preserve their window rank order.
    // Re-sorting here would erase the server's ranking decision.
    return hideCachedVoteDetailsV1(out);
  }, [query.data, onlineStatus]);

  const addPostMutation = useMutation({
    // A local IndexedDB write is not proof that the server accepted a post.
    // Return an explicit outcome so the composer cannot mistake a held draft
    // for a successful publication.
    mutationFn: async (post: Post): Promise<PostPublicationOutcome> => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a local post.");

      // Until the API confirms publication, this record is a device-only draft.
      // A successful server response flips the marker below; uncertain outcomes
      // remain local and visible only in the owner's local feed.
      const ownedPost = { ...post, localOwnerId: ownerId, localOnly: true };
      await idb.putStrict("posts", ownedPost);
      const notifyLocalPostsChanged = () => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(LOCAL_POSTS_CHANGED_EVENT, {
            detail: { ownerId, action: "created", source: "use-social" },
          }));
        }
      };
      void trackEvent("post_created", {
        postId: post.id,
        topicId: post.topicId,
        hasBrain: Boolean(post.brainId),
        hasEvent: Boolean(post.event),
        postType: post.postType || "post",
        mediaCount: post.mediaUrls?.length || 0,
        contentLength: post.content.length,
      }).catch(() => undefined);

      try {
        if (!env.apiEnabled) {
          return { status: "saved-locally", postId: post.id, reason: "local-only-build", reviewQueued: false };
        }

        const holdPostForReview = (userId: string): boolean =>
          queueOfflineAction("create_post", { postId: post.id }, userId);

        // A guest identity is intentionally device-local and has no Supabase
        // UUID to authorize a shared post.
        if (ownerId.startsWith("guest-") || post.userId.startsWith("guest-") || post.userId === "me") {
          return { status: "saved-locally", postId: post.id, reason: "guest-session", reviewQueued: false };
        }

        const session = await getAuthSession().catch(() => null);
        if (!session) {
          const reviewQueued = holdPostForReview(ownerId);
          return { status: "needs-review", postId: post.id, reason: "identity-unavailable", reviewQueued };
        }
        if (session.uid !== ownerId || session.uid !== post.userId) {
          return { status: "needs-review", postId: post.id, reason: "identity-changed", reviewQueued: false };
        }

        if (!env.features.sharedPosts) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "saved-locally", postId: post.id, reason: "shared-posts-disabled", reviewQueued };
        }

        // A plain text post into a shared Circle is something the server can
        // store: it sends circleId and the database checks membership.
        const sharedCirclePost =
          env.features.sharedCommunities && post.audience === "circle" && Boolean(post.communityId);

        // Never silently drop fields that the current server contract cannot
        // represent. Extend the API and database contract before enabling these.
        if ((post.mediaUrls?.length ?? 0) > 0 || post.postType === "note" ||
            post.postType === "answer" || (post.noteAttachments?.length ?? 0) > 0 ||
            post.depositType || post.depositFields || post.provenance || post.title ||
            post.questionDetails || post.answeredPostId || post.answeredQuestionTitle ||
            post.answeredQuestionAuthor || (!sharedCirclePost && (post.communityId || post.communityName)) ||
            post.roomId || post.event?.communityId || post.event?.communityName ||
            (post.editPolicy && post.editPolicy !== "me-only")) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "saved-locally", postId: post.id, reason: "unsupported-content", reviewQueued };
        }

        if (!session.token) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "needs-review", postId: post.id, reason: "identity-unavailable", reviewQueued };
        }
        if (onlineStatus === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "saved-locally", postId: post.id, reason: "offline", reviewQueued };
        }

        const active = await getAuthSession().catch(() => null);
        if (!active) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "needs-review", postId: post.id, reason: "identity-unavailable", reviewQueued };
        }
        if (!maySendPostAs(post.userId, active) || active.uid !== session.uid) {
          return { status: "needs-review", postId: post.id, reason: "identity-changed", reviewQueued: false };
        }
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          const reviewQueued = holdPostForReview(session.uid);
          return { status: "saved-locally", postId: post.id, reason: "offline", reviewQueued };
        }

        try {
          const saved = await createPostApi(toCreatePostInput(post), active.token);
          if (!saved?.post || saved.post.id !== post.id) {
            const reviewQueued = holdPostForReview(session.uid);
            toast({
              title: "Post not published",
              description: "The server did not confirm this post. It remains device-only until reviewed.",
              variant: "destructive",
            });
            return { status: "needs-review", postId: post.id, reason: "publication-unconfirmed", reviewQueued };
          }
          // Preserve any local reactions or edits that occurred while the
          // request was in flight; only change the local publication marker.
          try {
            const latest = await idb.getStrict<Post>("posts", post.id);
            if (latest && isOwnedLocalPost(latest, ownerId)) {
              await idb.putStrict("posts", { ...latest, localOnly: false });
            }
          } catch {
            // The server response is authoritative. A cache-marker failure must
            // not turn a confirmed publication into an uncertain send.
            console.warn("[feed] Could not update the local publication marker.");
          }
          return { status: "published", postId: post.id };
        } catch (error) {
          const reviewQueued = holdPostForReview(session.uid);
          // A deterministic 4xx response means the API rejected the request.
          // Timeouts, 408/429 and 5xx may happen after server-side work began,
          // so keep those in the explicit uncertain-result state.
          const status = error instanceof ApiError ? error.status : 0;
          if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
            return { status: "saved-locally", postId: post.id, reason: "server-rejected", reviewQueued };
          }
          return { status: "needs-review", postId: post.id, reason: "publication-unconfirmed", reviewQueued };
        }
      } finally {
        notifyLocalPostsChanged();
      }
    },
    onSuccess: (outcome) => {
      const localFeedOnly = !env.apiEnabled || !env.features.sharedPosts;
      // Refresh only this account's feed. Local drafts and confirmed
      // publications may reconcile their owner-scoped query; unverified
      // cached posts must never become visible through a broad refresh.
      if (
        outcome.status === "published" ||
        localFeedOnly ||
        (outcome.status === "saved-locally" && outcome.reason === "guest-session")
      ) {
        void queryClient.invalidateQueries({ queryKey: ["posts", ownerId ?? "signed-out"] });
      }
    },
  });

  const reactToPostMutation = useMutation({
    onMutate: async ({ postId, reactionType }) => {
      const activeOwnerId = ownerId;
      if (!activeOwnerId) {
        throw reactionRollbackError("The active account changed before the reaction could start.");
      }
      let cached: Post | undefined;
      try {
        cached = await idb.getStrict<Post>("posts", postId);
      } catch (error) {
        throw reactionRollbackError(`Reaction read failed: ${(error as Error).message}`);
      }
      if (!cached || !canReadCachedPost(cached, activeOwnerId)) {
        throw reactionRollbackError("This post is not available for a reaction by the active account.");
      }
      const localWrite = canMutateCachedPostLocally(cached, activeOwnerId);
      const queryKey = ["posts", activeOwnerId];
      // Never optimistic-update another account's queries, and never assume
      // an arbitrary ["posts"] value has InfiniteData shape.
      const allPostQueries = queryClient.getQueriesData<InfiniteData<FeedPage>>({ queryKey });
      const snapshots = allPostQueries.map(([key, data]) => ({ key, data }));
      await queryClient.cancelQueries({ queryKey });

      for (const [key] of allPostQueries) {
        queryClient.setQueryData<InfiniteData<FeedPage>>(key, (old) => {
          if (!old || !Array.isArray(old.pages)) return old;
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              posts: page.posts.map((post) => {
                if (post.id !== postId || !canReadCachedPost(post, activeOwnerId)) return post;
                if (localWrite && !isOwnedLocalPost(post, activeOwnerId)) return post;
                if (!localWrite && !isExplicitlyPublicCachedPost(post)) return post;
                return togglePostReaction(post, reactionType, activeOwnerId).post;
              }),
            })),
          };
        });
      }
      return { snapshots };
    },
    mutationFn: async ({ postId, reactionType }: { postId: string; reactionType: string }) => {
      const activeOwnerId = ownerId;
      if (!activeOwnerId) {
        throw reactionRollbackError("The active account changed before the reaction could be saved.");
      }
      const post = await idb.getStrict<Post>("posts", postId);
      if (!post || !canReadCachedPost(post, activeOwnerId) || ownerIdRef.current !== activeOwnerId) {
        throw reactionRollbackError("POST_NOT_AVAILABLE");
      }
      const localWrite = canMutateCachedPostLocally(post, activeOwnerId);
      const result = togglePostReaction(post, reactionType, activeOwnerId);

      if (localWrite) {
        try {
          await idb.putStrict("posts", result.post);
        } catch (error) {
          throw reactionRollbackError(`IDB_WRITE_FAILED: ${(error as Error).message}`);
        }
      }
      // A public foreign post is never rewritten in the shared local store.
      // Its reaction remains an optimistic/server operation only.
      trackEvent("post_reaction", {
        postId,
        reactionType,
        active: result.active,
      }).catch(() => undefined);

      if (!env.apiEnabled || activeOwnerId.startsWith("guest-")) return;
      // Private local reactions stay on this device; do not send them as if
      // they were public cloud activity.
      if (post.audience && post.audience !== "public") {
        queueOfflineAction("post_reaction", { postId, reactionType }, activeOwnerId);
        return;
      }
      let token: string;
      try {
        token = await getVerifiedAuthToken(activeOwnerId);
      } catch {
        queueOfflineAction("post_reaction", { postId, reactionType }, activeOwnerId);
        return;
      }
      if (ownerIdRef.current !== activeOwnerId) {
        queueOfflineAction("post_reaction", { postId, reactionType }, activeOwnerId);
        return;
      }
      try {
        if (reactionType === "upvote" || reactionType === "downvote" || reactionType === "repost") {
          const server = await reactToPostApi(postId, reactionType, token);
          if (ownerIdRef.current !== activeOwnerId || !localWrite) return;
          const latest = await idb.getStrict<Post>("posts", postId);
          if (latest && canMutateCachedPostLocally(latest, activeOwnerId)) {
            await idb.putStrict("posts", {
              ...latest,
              reactions: server.reactions,
              repostCount: server.reactions.repost,
            });
          }
        }
      } catch {
        queueOfflineAction("post_reaction", { postId, reactionType }, activeOwnerId);
        console.warn("Reaction status needs review.");
      }
    },
    onError: (error, _vars, context) => {
      if (!(error as unknown as { shouldRollback?: boolean })?.shouldRollback) return;
      for (const { key, data } of context?.snapshots ?? []) {
        queryClient.setQueryData(key, data);
      }
    },
    onSuccess: async () => {
      if (!ownerId) return;
      const token = await getVerifiedAuthToken(ownerId).catch(() => null);
      if (token && ownerIdRef.current === ownerId) {
        void queryClient.invalidateQueries({ queryKey: ["posts", ownerId] });
      }
    },
  });

  // Stabilize reactToPost so memoized consumers (PostCard) don't re-render
  // on every useSocial re-render. The mutation's mutateAsync is itself
  // stable across renders, so the wrapper only needs to be memoized once.
  const reactToPost = useCallback(
    (postId: string, reactionType: string) => {
      if (!votingAvailable()) {
        toast({title:"Voting temporarily unavailable",description:"No vote or repost was sent.",variant:"destructive"});
        return Promise.resolve();
      }
      if (!mayStartVote(onlineStatus, typeof navigator === "undefined" || navigator.onLine !== false)) {
        toast({title:"Internet required",description:"Connect before voting or reposting.",variant:"destructive"});
        return Promise.resolve();
      }
      return reactToPostMutation.mutateAsync({ postId, reactionType });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutateAsync is referentially stable; the parent mutation object changes each render.
    [reactToPostMutation.mutateAsync, onlineStatus, toast],
  );

  return {
    posts,
    // Preserve server order only when every fetched page was ranked by
    // TSRG. A page-level fallback makes the combined list chronological again.
    ranking: query.data?.pages.length && query.data.pages.every(page => page.ranking === "tsrg_live_v1")
      ? "tsrg_live_v1"
      : "chronological",
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    /** True when the last cloud fetch failed (non-auth). Posts may still be
     *  present from cache/seed — this flag lets the UI show a retry banner. */
    feedFailed,
    refetchFeed: query.refetch,
    addPost: addPostMutation.mutateAsync,
    reactToPost,
    refreshPosts: () => queryClient.invalidateQueries({ queryKey: ["posts", ownerId ?? "signed-out"] }),
    // B4: real pagination surface for infinite scroll.
    fetchNextPage: query.fetchNextPage,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
  };
}
