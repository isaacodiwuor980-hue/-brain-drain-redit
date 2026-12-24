import { useCallback, useMemo, useRef, useState } from "react";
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
import type { FeedCursor } from "../lib/feed-cursor";

/** Posts fetched per page. Matches the server max (feed.ts limit.max = 50). */
const PAGE_SIZE = 30;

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
  const onlineStatus = useOnlineStatus();
  const { toast } = useToast();

  // Tracks whether the LAST cloud fetch failed with a non-auth error.
  // React Query's isError stays false because the query returns an empty page
  // on failure, so we surface the failure via
  // this ref + state pair instead. Reset to false on every new fetch.
  const feedFailedRef = useRef(false);
  const [feedFailed, setFeedFailed] = useState(false);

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
        setFeedFailed(false);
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
          setFeedFailed(true);
          console.warn("[feed] Cloud fetch failed; unverified cached posts are hidden.");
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
      void trackEvent("post_created", {
        postId: post.id,
        topicId: post.topicId,
        hasBrain: Boolean(post.brainId),
        hasEvent: Boolean(post.event),
        postType: post.postType || "post",
        mediaCount: post.mediaUrls?.length || 0,
        contentLength: post.content.length,
      }).catch(() => undefined);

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

      // Never silently drop fields that the current server contract cannot
      // represent. Extend the API and database contract before enabling these.
      if ((post.mediaUrls?.length ?? 0) > 0 || post.postType === "note" ||
          post.postType === "answer" || (post.noteAttachments?.length ?? 0) > 0 ||
          post.depositType || post.depositFields || post.provenance || post.title ||
          post.questionDetails || post.answeredPostId || post.answeredQuestionTitle ||
          post.answeredQuestionAuthor || post.communityId || post.communityName ||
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
          return { status: "needs-review", postId: post.id, reason: "publication-unconfirmed", reviewQueued };
        }
        // Preserve any local reactions or edits that occurred while the
        // request was in flight; only change the local publication marker.
        try {
          const latest = await idb.get<Post>("posts", post.id);
          if (latest?.localOwnerId === ownerId) {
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
    },
    onSuccess: (outcome) => {
      const localFeedOnly = !env.apiEnabled || !env.features.sharedPosts;
      // Refresh the owner-scoped local feed when a draft is retained locally;
      // otherwise only server-confirmed publications may refresh shared posts.
      if (outcome.status === "published" || localFeedOnly) {
        void queryClient.invalidateQueries({ queryKey: ["posts"] });
      }
    },
  });

  const reactToPostMutation = useMutation({
    // APEX FIX (BUG #3): add onMutate for INSTANT optimistic UI feedback.
    // Previously the user clicked "upvote", saw NOTHING happen for ~200ms
    // (until mutationFn completed + onSuccess invalidated), then the count
    // updated. That's a "slow vote" feel. Now the cache updates synchronously
    // and the IDB write happens in the background.
    onMutate: async ({ postId, reactionType }) => {
      // The feed query keys are ["posts", mode, topicId] for every combo —
      // invalidate the partial ["posts"] prefix so all variants update.
      // GUARD: getQueriesData({queryKey:["posts"]}) is a PREFIX match, so it
      // ALSO returns any other ["posts", ...] query whose data is NOT an
      // InfiniteData (e.g. a single-post detail lookup). The setQueryData
      // updater below must skip those — calling old.pages.map on a non-infinite
      // shape throws "Cannot read properties of undefined (reading 'map')",
      // which aborts onMutate mid-flight so mutationFn never runs and the vote
      // silently never persists. This was the root cause of votes not working.
      const allPostQueries = queryClient.getQueriesData<InfiniteData<FeedPage>>({ queryKey: ["posts"] });
      const snapshots = allPostQueries.map(([key, data]) => ({ key, data }));

      // Cancel in-flight refetches so they don't clobber our optimistic update.
      await queryClient.cancelQueries({ queryKey: ["posts"] });

      // Optimistically apply the toggle to every cached INFINITE post list.
      // Non-infinite ["posts",...] queries (detail lookups etc.) are skipped:
      // their shape carries no `pages`, and toggling them needs a different
      // updater — touching them here would throw and abort the whole mutation.
      for (const [key] of allPostQueries) {
        queryClient.setQueryData<InfiniteData<FeedPage>>(key, (old) => {
          if (!old || !Array.isArray(old.pages)) return old;
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              posts: page.posts.map((p) =>
                p.id === postId ? togglePostReaction(p, reactionType).post : p,
              ),
            })),
          };
        });
      }
      return { snapshots };
    },
    mutationFn: async ({ postId, reactionType }: { postId: string; reactionType: string }) => {
      const post = await idb.get<Post>("posts", postId);
      if (!post) {
        // APEX-OMEGA R2: post not in IDB — throw a typed error so onError
        // knows to roll back the optimistic update. If we just `return`,
        // the cache shows voted but no local record exists → reload loses
        // the vote.
        const e = new Error("POST_NOT_FOUND");
        (e as unknown as { shouldRollback: boolean }).shouldRollback = true;
        throw e;
      }

      // Optimistic local toggle.
      const result = togglePostReaction(post, reactionType);

      try {
        await idb.putStrict("posts", result.post);
      } catch (idbErr) {
        // APEX-OMEGA R2: IDB write failed — local state is unknown. Tag
        // the error so onError rolls back. The UI must NOT show "voted"
        // when the persistence layer rejected the write.
        const e = new Error(`IDB_WRITE_FAILED: ${(idbErr as Error).message}`);
        (e as unknown as { shouldRollback: boolean }).shouldRollback = true;
        throw e;
      }

      // Vote is durably saved locally. Everything below is best-effort —
      // analytics failures and network failures must NOT roll back the
      // vote, because the user's intent IS persisted in IDB and will
      // sync later. We swallow these errors so onError never sees them.
      trackEvent("post_reaction", {
        postId,
        reactionType,
        active: result.active,
      }).catch(() => {
        // Analytics failure — silently ignore. The vote is saved.
      });

      // Same-origin API when VITE_API_BASE_URL is empty — see lib/env.ts.
      if (!env.apiEnabled) return;

      // The local post/reaction belongs to the UID captured by this hook.
      // Refuse a cloud write if the active Supabase account changed after the
      // local mutation began; never substitute another account's bearer token.
      if (!ownerId || ownerId.startsWith("guest-")) return;
      let token: string;
      try {
        token = await getVerifiedAuthToken(ownerId);
      } catch {
        queueOfflineAction("post_reaction", { postId, reactionType }, ownerId);
        return;
      }
      try {
        if (reactionType === "upvote" || reactionType === "downvote" || reactionType === "repost") {
          const server = await reactToPostApi(postId, reactionType, token);
          // Reconcile local counts with server counts; do not queue a duplicate
          // retry if local cache reconciliation fails after server confirmation.
          try {
            const latest = await idb.get<Post>("posts", postId);
            if (latest) {
              await idb.put("posts", {
                ...latest,
                reactions: server.reactions,
                repostCount: server.reactions.repost,
              });
            }
          } catch {
            // Best-effort local count reconciliation after confirmed server write.
          }
        }
      } catch {
        // Server status is uncertain. Hold the local reaction for review.
        queueOfflineAction("post_reaction", { postId, reactionType }, ownerId);
        console.warn("Reaction status needs review.");
      }
    },
    // APEX-OMEGA R2: ALWAYS roll back when mutationFn throws. The only
    // errors that reach here are local failures (post not found, IDB write
    // failed) — both tagged with `shouldRollback`. Network/API errors are
    // caught inside mutationFn and queued for sync, so they never propagate.
    onError: (error, _vars, context) => {
      if (!(error as unknown as { shouldRollback?: boolean })?.shouldRollback) return;
      for (const { key, data } of context?.snapshots ?? []) {
        queryClient.setQueryData(key, data);
      }
    },
    onSuccess: async () => {
      // GUEST VOTE FIX: the server does not track guest votes. Invalidating
      // would refetch server data WITHOUT the user's reaction, and the
      // queryFn's putAll would overwrite the locally-voted post in IDB → the
      // vote vanishes within ~50ms of clicking. The optimistic update
      // (onMutate) + the idb.put in mutationFn are the source of truth for
      // guests. Only reconcile with the server for signed-in users, whose
      // votes are server-tracked (reactToPostApi returns the canonical counts).
      const token = await getVerifiedAuthToken(ownerId).catch(() => null);
      if (token) {
        void queryClient.invalidateQueries({ queryKey: ["posts"] });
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
    refreshPosts: () => queryClient.invalidateQueries({ queryKey: ["posts"] }),
    // B4: real pagination surface for infinite scroll.
    fetchNextPage: query.fetchNextPage,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
  };
}
