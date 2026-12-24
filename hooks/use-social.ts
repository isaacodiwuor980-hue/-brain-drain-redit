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
        return { posts: [], hasMore: false, ranking: "chronological" as const };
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
    // Every page is ordered by the server. Chronological fallback pages
    // are already newest-first; TSRG pages preserve their window rank order.
    // Re-sorting here would erase the server's ranking decision.
    return hideCachedVoteDetailsV1(out);
  }, [query.data, onlineStatus]);

  const addPostMutation = useMutation({
    // Do not insert unverified local drafts into a shared feed cache.
    mutationFn: async (post: Post) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a local post.");
      // A draft must be bound to the session that is active at its creation.
      // It is kept out of shared feed caches until the server confirms publication.
      // A draft starts device-only: mark it so no sharing handler can forward
      // it before the server confirms publication (see PostCard guards).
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
      if (!env.features.sharedPosts) {
        holdPostForReview(session.uid);
        toast({
          title: "Saved on this device",
          description: "Shared post publishing is disabled for this release. Your post was not sent to other people.",
          variant: "destructive",
        });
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
        const saved = await createPostApi(
          toCreatePostInput(post),
          active!.token,
        );
        if (!saved?.post || saved.post.id !== post.id) {
          holdPostForReview(session.uid);
          toast({
            title: "Post not published",
            description: "The server did not confirm this post. It remains device-only until reviewed.",
            variant: "destructive",
          });
          return;
        }
        // Preserve edits/reactions made while the request was in flight. Only
        // clear the device-only marker on the latest record owned by this user.
        try {
          const latest = await idb.getStrict<Post>("posts", post.id);
          if (latest && isOwnedLocalPost(latest, ownerId)) {
            await idb.putStrict("posts", { ...latest, localOnly: false });
          }
        } catch {
          // The server response is authoritative; a failed local marker update
          // is a safe false-negative because the record remains non-shareable.
          console.warn("[feed] Could not update the local publication marker.");
        }
      } catch {
        // Keep the local copy for review; save status may be unknown.
        holdPostForReview(session.uid);
        console.warn("Post cloud status needs review.");
      }
    },
    onSuccess: () => {
      // Refetch in the background to reconcile with the server's view.
      void queryClient.invalidateQueries({ queryKey: ["posts", ownerId ?? "signed-out"] });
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
