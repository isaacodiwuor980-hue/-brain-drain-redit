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
import { togglePostReaction } from "../lib/post-votes";
import {
  createPost as createPostApi,
  fetchFeed,
  toCreatePostInput,
  reactToPost as reactToPostApi,
  isApiError,
} from "../lib/api/feed";
import { ApiError } from "../lib/api-client";
import { getAuthSession, getAuthToken } from "../lib/auth-token";
import { env } from "../lib/env";
import { queueOfflineAction } from "../lib/offline-sync";
import { orderLiveFeed } from "../lib/tsrg/live-feed-gate";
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

      // apiEnabled: empty base URL means SAME-ORIGIN (production serves /api
      // from this host) — see lib/env.ts. Local-only builds set VITE_LOCAL_ONLY=1.
      if (!env.apiEnabled) {
        return { posts: [], hasMore: false };
      }

      // Reset failure flag at the start of each attempt.
      feedFailedRef.current = false;
      try {
        // B10: forward React Query's signal so switching modes/topics
        // cancels the in-flight request instead of racing it.
        const response = await fetchFeed({ mode, topic: topicId, limit: PAGE_SIZE, cursor, signal });
        // Cloud fetch succeeded — clear any previously-surfaced failure.
        setFeedFailed(false);
        // Do not rewrite the unscoped device cache from a feed read. It may
        // contain another account's draft or fields with uncertain provenance.
        if (mode === "following") {
          // B3: keep the Following tab honest — cloud results ONLY. The IDB
          // cache is the For-You universe (cold-start seeds, demo posts and
          // everything ever cached); merging it here would show content from
          // people the user does not follow.
          return { posts: hideCachedVoteDetailsV1(response.posts), hasMore: response.hasMore, nextCursor: response.nextCursor };
        }
        return { posts: hideCachedVoteDetailsV1(response.posts), hasMore: response.hasMore, nextCursor: response.nextCursor };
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
    if (!data || onlineStatus === "offline") return [];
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
    return hideCachedVoteDetailsV1(orderLiveFeed(out, mode, false, query.dataUpdatedAt));
  }, [query.data, query.dataUpdatedAt, mode, onlineStatus]);

  const addPostMutation = useMutation({
    // Do not insert unverified local drafts into a shared feed cache.
    mutationFn: async (post: Post) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a local post.");
      // A draft must be bound to the session that is active at its creation.
      // It is kept out of shared feed caches until the server confirms publication.
      const ownedPost = { ...post, localOwnerId: ownerId };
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

      // Same-origin API when VITE_API_BASE_URL is empty — see lib/env.ts.
      if (!env.apiEnabled) return;

      const holdPostForReview = (ownerId: string) => {
        const queued = queueOfflineAction("create_post", { postId: post.id }, ownerId);
        if (!queued) {
          toast({ title: "Review storage unavailable", description: "The post remains on this device, but its review entry could not be saved. Do not clear browser data.", variant: "destructive" });
        }
      };
      const session = await getAuthSession();
      // Do not attribute a saved local draft to whichever account happens to
      // be active after the preceding asynchronous storage/analytics work.
      if (!session || session.uid !== post.userId || post.userId === "me" || post.userId.startsWith("guest-")) {
        toast({ title: "Post not published", description: "This item remains on this device and needs review.", variant: "destructive" });
        return;
      }
      // These fields or audience semantics are not represented/verified by the
      // create API. Preserve the complete draft rather than publishing a
      // different, possibly public post with omitted information.
      if ((post.mediaUrls?.length ?? 0) > 0 || post.postType === "note" ||
          post.postType === "answer" || (post.noteAttachments?.length ?? 0) > 0 ||
          post.depositType || post.depositFields || post.provenance || post.title ||
          post.questionDetails || post.answeredPostId || post.answeredQuestionTitle ||
          post.answeredQuestionAuthor || post.communityId || post.communityName ||
          post.roomId || post.event?.communityId || post.event?.communityName ||
          (post.editPolicy && post.editPolicy !== "me-only")) {
        holdPostForReview(session.uid);
        toast({ title: "Post not published", description: "Some post fields or audience settings need review. The complete draft remains on this device.", variant: "destructive" });
        return;
      }
      // Offline posts are drafts for explicit review, not automatic sends.
      // Recheck navigator before sending too, since connectivity can change
      // while token acquisition is pending.
      if (!session.token || onlineStatus === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        holdPostForReview(session.uid);
        toast({ title: "Post not published", description: "This item remains on this device and needs review.", variant: "destructive" });
        return;
      }
      const active = await getAuthSession();
      if (!maySendPostAs(post.userId, active)) {
        toast({ title: "Post not published", description: "This item remains on this device and needs review.", variant: "destructive" });
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        holdPostForReview(session.uid);
        toast({ title: "Post not published", description: "This item remains on this device and needs review.", variant: "destructive" });
        return;
      }
      try {
        await createPostApi(
          toCreatePostInput(post),
          active!.token,
        );
      } catch {
        // Keep the local copy for review; save status may be unknown.
        holdPostForReview(session.uid);
        console.warn("Post cloud status needs review.");
      }
    },
    onSuccess: () => {
      // Refetch in the background to reconcile with the server's view.
      void queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });

  const reactToPostMutation = useMutation({
    onMutate: async ({ postId, reactionType, tier }) => {
      const allPostQueries = queryClient.getQueriesData<InfiniteData<FeedPage>>({ queryKey: ["posts"] });
      const snapshots = allPostQueries.map(([key, data]) => ({ key, data }));
      await queryClient.cancelQueries({ queryKey: ["posts"] });
      for (const [key] of allPostQueries) {
        queryClient.setQueryData<InfiniteData<FeedPage>>(key, old => {
          if (!old || !Array.isArray(old.pages) || reactionType === "repost" || !tier) return old;
          return {
            ...old,
            pages: old.pages.map(page => ({
              ...page,
              posts: page.posts.map(post => {
                if (post.id !== postId) return post;
                const sameVote = post.myVote?.direction === reactionType && post.myVote?.tier === tier;
                return { ...post, myVote: sameVote ? null : { direction: reactionType, tier } };
              }),
            })),
          };
        });
      }
      return { snapshots };
    },
    mutationFn: async ({ postId, reactionType, tier }: {
      postId: string;
      reactionType: "upvote" | "downvote" | "repost";
      tier?: "mouth" | "lunch" | "house" | "life";
    }) => {
      if (!env.apiEnabled) throw new Error("Voting requires the authenticated Supabase API.");
      const session = await getAuthSession();
      if (!session?.uid || !session.token) throw new Error("Sign in to vote.");
      if (reactionType !== "repost" && !tier) throw new Error("Choose a voting tier.");
      return reactToPostApi(postId, reactionType, session.token, tier);
    },
    onError: (_error, _variables, context) => {
      for (const { key, data } of context?.snapshots ?? []) queryClient.setQueryData(key, data);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["posts"] });
    },
  });

  const reactToPost = useCallback(
    (postId: string, reactionType: "upvote" | "downvote" | "repost", tier?: "mouth" | "lunch" | "house" | "life") => {
      if (!votingAvailable()) {
        toast({ title: "Voting temporarily unavailable", description: "No vote or repost was sent.", variant: "destructive" });
        return Promise.resolve();
      }
      if (!mayStartVote(onlineStatus, typeof navigator === "undefined" || navigator.onLine !== false)) {
        toast({ title: "Internet required", description: "Connect before voting or reposting. Uncertain votes are never replayed automatically.", variant: "destructive" });
        return Promise.resolve();
      }
      return reactToPostMutation.mutateAsync({ postId, reactionType, tier });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutateAsync is referentially stable.
    [reactToPostMutation.mutateAsync, onlineStatus, toast],
  );
  return {
    posts,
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
