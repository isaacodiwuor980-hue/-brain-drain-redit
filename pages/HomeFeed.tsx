import { env } from "@/lib/env";
import { useEffect, useState, useMemo, useCallback, useRef, lazy, Suspense } from "react";
import { useSocial } from "@/hooks/use-social";
import { PostCard } from "@/components/feed/PostCard";
import { PostSkeleton } from "@/components/feed/PostSkeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { CircleHelp, MessageSquare, PenSquare, BrainCircuit, Users, X } from "lucide-react";
import { Post, PostType } from "@/lib/types";
import { useCommunities } from "@/hooks/use-communities";
import { MomentumWidget } from "@/components/momentum/MomentumWidget";
import { useLocation, useSearch } from "wouter";
import { useAppNavigation } from "@/components/layout/navigation-context";
import { trackEvent } from "@/lib/analytics";
import { useAuth } from "@/components/auth/AuthContext";
import { userIdOr, displayNameOr } from "@/lib/user-data";
import { selectChronologicalHomePosts } from "@/lib/home-feed-chronological";
import { selectRankedHomePosts } from "@/lib/home-feed-ranked";
import { triggerHaptic } from "@/lib/device";
import { useToast } from "@/hooks/use-toast";
import { QuickDecision } from "@/components/ui/quick-decision";
import { useDatabase } from "@/hooks/use-database";
import { instantiateSample, SAMPLE_BRAINS } from "@/lib/sample-brains";
import { ReasoningTree } from "@/components/ui/reasoning-tree";
import { ConfidenceBadge } from "@/components/ui/confidence-badge";
import { computeConfidence } from "@/lib/reasoning-view";
import { ViewErrorBoundary } from "@/components/ui/view-error-boundary";

import { DailyChallengesSection } from "@/feed/DailyChallengesSection";
import { DailyTopMatches } from "@/feed/DailyTopMatches";
import { questionsForYou } from "@/lib/questions-for-you";
import { LiveSessionBanner } from "@/feed/LiveSessionBanner";
import {
  shouldShowColdStartBanner,
  dismissColdStartBanner,
} from "@/lib/cold-start-content";
import { resolveHomeFeedEmptyState, type HomeFeedMode } from "@/lib/home-feed-state";
import {
  HIDDEN_POSTS_CHANGED_EVENT,
  HIDDEN_POSTS_STORAGE_KEY,
  readHiddenPostIds,
} from "@/lib/local-post-prefs";

// PERF: StoriesBar imports framer-motion (~125 KB / ~40 KB gzip). Lazy-load
// it so framer-motion stays off the critical path — it loads after first
// paint. Suspense fallback preserves layout height to avoid CLS.
const StoriesBar = lazy(() => import("@/feed/StoriesBar").then(m => ({ default: m.StoriesBar })));

const PostCreator = lazy(() => import("@/components/feed/PostCreator").then((module) => ({ default: module.PostCreator })));

// A complete, bundled sample brain used to demonstrate structured reasoning
// on the feed itself (no network, no auth, no IndexedDB).
const FEATURED_BRAIN =
  SAMPLE_BRAINS.find((s) => s.id === "sample-laptop") ?? SAMPLE_BRAINS[0];

export function HomeFeed() {
  // B3: activeFeed must live ABOVE useSocial — the Following tab now drives
  // a real server query (mode=following) instead of only re-ranking locally.
  const [activeFeed, setActiveFeed] = useState<HomeFeedMode>("foryou");
  const { posts, isLoading, addPost, reactToPost, feedFailed, refetchFeed, fetchNextPage, hasNextPage, isFetchingNextPage, ranking: serverRanking } = useSocial(activeFeed, null);
  const { communities } = useCommunities();
  const [, setLocation] = useLocation();
  // wouter's location is the path only; the query string comes separately.
  const search = useSearch();
  const navigate = useAppNavigation();
  const { toast } = useToast();
  // Phase 2: real user identity.
  const { user, isGuest, openSignIn, openSignUp } = useAuth();
  const currentUserId = userIdOr(user);
  const currentDisplayName = displayNameOr(user);
  const [guestBannerDismissed, setGuestBannerDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem("mindspool-guest-banner-dismissed") === "1";
    } catch {
      return false;
    }
  });
  const handleDismissGuestBanner = () => {
    try {
      sessionStorage.setItem("mindspool-guest-banner-dismissed", "1");
    } catch {
      /* ignore private mode */
    }
    setGuestBannerDismissed(true);
  };
  // PHASE 3 — instant value: persisted brain library + sample templates so a
  // first-time visitor can run a real decision tree without signing in.
  const { saveBrainData } = useDatabase();
  const quickDecisionSaving = useRef(false);

  const handleQuickDecisionSave = useCallback(
    async (index: number) => {
      if (quickDecisionSaving.current) throw new Error("Another save is in progress.");
      const sample = SAMPLE_BRAINS[index];
      if (!sample) throw new Error("Sample not found.");
      quickDecisionSaving.current = true;
      try {
        // The hook reports that cloud saving is paused after the local transaction.
        await saveBrainData(instantiateSample(sample));
      } catch (error) {
        console.error("Quick decision save failed", error);
        toast({
          title: "Could not save",
          description: "Your run is still on screen — try again in a moment.",
          variant: "destructive",
        });
        throw error;
      } finally {
        quickDecisionSaving.current = false;
      }
    },
    [saveBrainData, toast],
  );
  // B3: the Following view gets its own honest empty state instead of the
  // For-You dry state (whose "Share Your First Idea" CTA makes no sense
  // under Following). Keyed on feed EMPTINESS, not auth: guests may carry a
  // local guest session (user non-null), and signed-in users with no follows
  // need the same message.

  const featuredBrainConfidence = useMemo(
    () => computeConfidence(FEATURED_BRAIN.brain, FEATURED_BRAIN.nodes),
    [],
  );

  const [isCreatorOpen, setIsCreatorOpen] = useState(false);
  const [creatorPostType, setCreatorPostType] = useState<PostType>("post");
  const [selectedQuestionForAnswer, setSelectedQuestionForAnswer] = useState<{
    id: string;
    title: string;
    details?: string;
    authorName?: string;
    communityId?: string;
    communityName?: string;
  } | null>(null);

  // CreateMenu deep link: /?compose=1 auto-opens the post composer once
  // (fired by the "+ Create" launcher in the app shell). Two paths both
  // idempotently open the composer:
  //   1. window event "bd:open-composer" — handles "already on home"
  //      (wouter does not re-run effects for search-only changes).
  //   2. mount-time query check — handles "navigated from another page".
  const openComposerFromMenu = useCallback(() => {
    setCreatorPostType("post");
    setSelectedQuestionForAnswer(null);
    setIsCreatorOpen(true);
    if (window.location.search.includes("compose=1")) {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);
  useEffect(() => {
    if (window.location.search.includes("compose=1")) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- legitimate mount-sync of the URL compose param → open the post composer; refactoring to derived state would change behavior (one-time deep-link trigger + window event subscription).
      openComposerFromMenu();
    }
    window.addEventListener("bd:open-composer", openComposerFromMenu);
    return () => window.removeEventListener("bd:open-composer", openComposerFromMenu);
  }, [openComposerFromMenu]);

  // Extract all question posts to feed into the Answer picker
  const existingQuestionsList = useMemo(() => {
    return posts
      .filter((p) => p.postType === "question")
      .map((p) => {
        return {
          id: p.id,
          title: p.content,
          details: p.questionDetails,
          authorName: p.userId === currentUserId ? currentDisplayName : `User ${(p.userId || "anon").substring(0, 4)}`,
          communityId: p.communityId,
          communityName: p.communityName,
          createdAt: p.createdAt,
          answerCount: p.commentCount || 0,
        };
      });
  }, [posts, currentDisplayName, currentUserId]);

  const askingYou = useMemo(() => questionsForYou(posts, currentUserId), [posts, currentUserId]);

  // Phase 5 — prompt new users to explore Circles until they have joined a few.
  const joinedCircleCount = communities.filter((circle) => circle.joinStatus === "member").length;
  const [showColdStartBanner, setShowColdStartBanner] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronizes the persisted banner-dismissal flag with the active account's joined-Circle count.
    setShowColdStartBanner(shouldShowColdStartBanner(joinedCircleCount));
  }, [joinedCircleCount]);
  const handleDismissBanner = () => {
    dismissColdStartBanner();
    setShowColdStartBanner(false);
  };

  const [displayLimit, setDisplayLimit] = useState(5);
  const [observerRef, setObserverRef] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the progressive reveal window when switching feed mode.
    setDisplayLimit(5);
  }, [activeFeed]);

  const handleFeedChange = (value: string) => {
    triggerHaptic("selection");
    const nextFeed = value as HomeFeedMode;
    setActiveFeed(nextFeed);
    void trackEvent("feed_mode_selected", { mode: nextFeed });
  };

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return undefined;

    const observer = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      // Progressive reveal keeps scroll smooth (5 posts at a time)…
      setDisplayLimit((prev) => prev + 5);
      // B4: …and when the reveal window reaches the loaded set, pull the
      // next server page. Previously the feed was hard-capped at page 1
      // (30 posts) because the server's offset/hasMore were never wired.
      if (hasNextPage && !isFetchingNextPage) {
        void fetchNextPage();
      }
    });

    if (observerRef) {
      observer.observe(observerRef);
    }

    // B8: disconnect() tears the observer down completely — the old
    // unobserve()-only cleanup leaked one observer per ref change.
    return () => {
      observer.disconnect();
    };
  }, [observerRef, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const openCreator = (
    postType: PostType = "post",
    questionTarget: {
      id: string;
      title: string;
      details?: string;
      authorName?: string;
      communityId?: string;
      communityName?: string;
    } | null = null,
  ) => {
    setCreatorPostType(postType);
    setSelectedQuestionForAnswer(questionTarget);
    setIsCreatorOpen(true);
  };

  const handleCreatePost = useCallback(async (post: Post) => {
    return addPost(post);
  }, [addPost]);

  // This is ordering only, not a proof of visibility or topic authorization.
  const [hiddenPostsRevision, setHiddenPostsRevision] = useState(0);
  useEffect(() => {
    const refreshHiddenPosts = () => setHiddenPostsRevision((n) => n + 1);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === HIDDEN_POSTS_STORAGE_KEY) refreshHiddenPosts();
    };
    window.addEventListener(HIDDEN_POSTS_CHANGED_EVENT, refreshHiddenPosts);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(HIDDEN_POSTS_CHANGED_EVENT, refreshHiddenPosts);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Re-read local hidden ids whenever a hide/report writes storage (or another
  // tab does), so the feed drops a post immediately instead of on next mount.
  const hiddenIds = useMemo(() => {
    void hiddenPostsRevision;
    return readHiddenPostIds();
  }, [hiddenPostsRevision]);
  const displayedPosts = useMemo(() => {
    const searchParams = new URLSearchParams(search);
    const postId = searchParams.get("postId");
    const visiblePosts = hiddenIds.size > 0 ? posts.filter(p => !hiddenIds.has(p.id)) : posts;
    return serverRanking === "tsrg_live_v1"
      ? selectRankedHomePosts(visiblePosts, null, postId, displayLimit)
      : selectChronologicalHomePosts(visiblePosts, null, postId, displayLimit);
  }, [posts, displayLimit, search, serverRanking, hiddenIds]);
  const homeFeedEmptyState = resolveHomeFeedEmptyState({
    mode: activeFeed,
    postCount: displayedPosts.length,
    feedFailed,
  });

  if (isLoading) {
    // PHASE 1/3 — the old loading state was a wall of skeletons: on Slow 3G
    // (or a cold IDB open) a first-time visitor stared at grey boxes with no
    // way to do anything. The instant-value card renders FIRST — it needs no
    // network, auth, or IndexedDB — and the feed skeletons fill in below it.
    return (
      <div className="max-w-2xl mx-auto min-h-screen border-x border-border/50 bg-background/50">
        <div className="px-3 pt-3">
          {env.features.demoContent && (
            <QuickDecision
              onSaveBrain={handleQuickDecisionSave}
              onCreateOwn={() => {
                window.dispatchEvent(new CustomEvent("bd:open-brain-wizard"));
                navigate("/library?create=brain");
              }}
            />
          )}
        </div>
        <div className="p-4 space-y-4" aria-busy="true" aria-label="Loading your feed">
          {[1, 2, 3].map((i) => <PostSkeleton key={i} />)}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto min-h-screen border-x border-border/50 bg-background/50">
      <h1 className="sr-only">Home Feed</h1>
      <div className="px-3 pt-2 md:hidden">
        <a href="#home-posts" className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Jump to posts ↓</a>
      </div>
      <div className="bg-background pt-4 border-b border-border/40">
        <Suspense fallback={<div className="h-24" aria-hidden="true" />}>
          <StoriesBar />
        </Suspense>
      </div>

      <MomentumWidget />

      {/* PHASE 3 — frictionless onboarding: run a REAL decision brain here,
          above the fold, before any feed data, auth prompt, or IDB read. */}
      <div className="px-3 pt-3">
        {env.features.demoContent && (
          <QuickDecision
            onSaveBrain={handleQuickDecisionSave}
            onCreateOwn={() => {
              setCreatorPostType("post");
              setSelectedQuestionForAnswer(null);
              // The brain wizard lives in the library; the event handles the
              // "already there" case and the query param handles navigation.
              window.dispatchEvent(new CustomEvent("bd:open-brain-wizard"));
              navigate("/library?create=brain");
            }}
            onExploreSamples={() => {
              try {
                sessionStorage.setItem("brain-drain-open-sample", "1");
              } catch {
                /* private mode — the library still opens normally */
              }
              setLocation("/library?workspace=device");
            }}
          />
        )}
      </div>

      {/* A failed feed fetch does not make unverified cached posts safe. */}
      {feedFailed && (
        <div className="mx-3 mt-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3" role="alert">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <p className="text-sm font-medium text-foreground">
                {activeFeed === "following" ? "Following is temporarily unavailable." : "Couldn’t load the latest posts from the server."}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {activeFeed === "following" ? "Account identity and follow relationships are being verified." : "Saved posts are hidden until their visibility can be verified. Check your connection and retry."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => refetchFeed()}
              className="shrink-0 rounded-md bg-destructive/10 hover:bg-destructive/20 px-3 py-1.5 text-xs font-medium text-destructive border border-destructive/20"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Guest sign-in callout (dismissible, preserves local guest browsing) */}
      {isGuest && !guestBannerDismissed && openSignIn && (
        <div className="mx-3 mt-3 rounded-xl border border-border/70 bg-muted/40 p-3">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <p className="text-sm font-medium text-foreground">
                You’re exploring as a Guest on this device.
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Your posts, brains, and drafts stay on this browser until you sign in.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" onClick={() => openSignIn()} className="h-7 rounded-full px-3 text-xs">
                  Sign in
                </Button>
                {openSignUp && (
                  <Button type="button" variant="outline" size="sm" onClick={() => openSignUp()} className="h-7 rounded-full px-3 text-xs">
                    Create account
                  </Button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={handleDismissGuestBanner}
              aria-label="Dismiss sign-in prompt"
              className="flex-shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Phase 5 — Cold-start banner (dismissible) */}
      {showColdStartBanner && !feedFailed && (
        <div className="mx-3 mt-3 rounded-xl border border-primary/30 bg-primary/5 p-3">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <p className="text-sm font-medium text-foreground">
                Browse recent posts and discover Circles.
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Personalized feed ranking is currently unavailable.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDismissBanner}
              aria-label="Dismiss banner"
              className="flex-shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted/30 hover:text-foreground transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] md:top-0 z-20 bg-background/85 backdrop-blur-xl border-b border-border/40">
        <Tabs value={activeFeed} onValueChange={handleFeedChange} className="w-full">
          <TabsList aria-label="Feed view" className="bg-transparent w-full h-12 flex p-0 border-b-0">
            <TabsTrigger value="foryou" className="flex-1 h-full relative data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold rounded-none px-4 pb-0 text-[15px] font-medium text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              <span className="relative py-3">
                For You
                {activeFeed === "foryou" && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-primary rounded-full" />
                )}
              </span>
            </TabsTrigger>
            <TabsTrigger value="following" className="flex-1 h-full relative data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-foreground data-[state=active]:font-bold rounded-none px-4 pb-0 text-[15px] font-medium text-muted-foreground hover:bg-muted/15 transition-all cursor-pointer">
              <span className="relative py-3">
                Following
                {activeFeed === "following" && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-primary rounded-full" />
                )}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>

      </div>

      {/* Circle discovery is presented below the feed; post topic IDs remain internal classification metadata. */}

      {import.meta.env.DEV && (
        <div className="p-4 border-b border-border/40">
          <LiveSessionBanner />
        </div>
      )}

      <div className="p-4 border-b border-border/40">
        <DailyChallengesSection />
      </div>

      {/* Phase 3 mutual matching — renders nothing when gates are off or the
          daily ranked list is empty (component owns its own section chrome). */}
      <DailyTopMatches />

      {askingYou.length > 0 && (
        <section aria-label="Questions for you" className="p-4 border-b border-border/40">
          <h2 className="text-sm font-semibold">People are asking about your subjects</h2>
          <ul className="mt-2 space-y-2">
            {askingYou.map((question) => (
              <li key={question.id} className="flex items-center gap-3 rounded-xl border border-border/40 p-3">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[13px]">{question.content}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {question.commentCount ? `${question.commentCount} ${question.commentCount === 1 ? "reply" : "replies"}` : "No replies yet"}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => openCreator("answer", {
                  id: question.id,
                  title: question.content,
                  details: question.questionDetails,
                  authorName: question.authorName,
                  communityId: question.communityId,
                  communityName: question.communityName,
                })}>
                  Answer
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="p-4 border-b border-border/40">
        <button
          type="button"
          aria-label="Create a new post"
          className="w-full flex items-center gap-3.5 bg-muted/20 p-3 rounded-2xl cursor-text hover:bg-muted/30 active:scale-[0.99] transition-all border border-border/40 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => openCreator("post")}
        >
          <span className="w-9 h-9 rounded-full bg-muted flex flex-shrink-0 items-center justify-center text-foreground font-semibold text-xs border border-border/40">
            ME
          </span>
          <span className="flex-1 text-muted-foreground text-[14px]">
            What's on your mind? Share a decision brain...
          </span>
          <span
            aria-hidden="true"
            className="inline-flex items-center justify-center rounded-full px-4 font-semibold h-7 bg-primary text-primary-foreground hover:bg-primary/90 text-xs shadow-none cursor-pointer"
          >
            Post
          </span>
        </button>
        <div className="flex items-center justify-between gap-1 sm:gap-2 mt-2.5 px-1">
          <Button
            variant="ghost"
            className="flex-1 gap-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/30 text-xs h-8 active:scale-95"
            onClick={() => openCreator("question")}
          >
            <CircleHelp className="w-3.5 h-3.5" />
            <span>Ask</span>
          </Button>
          <Button
            variant="ghost"
            className="flex-1 gap-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/30 text-xs h-8 active:scale-95"
            onClick={() => openCreator("answer")}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Answer</span>
          </Button>
          <Button
            variant="ghost"
            className="flex-1 gap-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/30 text-xs h-8 active:scale-95"
            onClick={() => openCreator("post")}
          >
            <PenSquare className="w-3.5 h-3.5" />
            <span>Post</span>
          </Button>
        </div>
      </div>

      <div id="home-posts" tabIndex={-1} className="scroll-mt-[calc(7rem+env(safe-area-inset-top))] flex flex-col gap-4 p-2 sm:p-4 pb-6 focus:outline-none">
        {displayedPosts.length > 0 ? (
          <>
            {displayedPosts.map(post => {
              return (
                // content-visibility:auto lets the browser skip rendering
                // off-screen posts entirely (paint, layout, the works).
                // containIntrinsicSize reserves ~600px so the scrollbar
                // doesn't jump as posts enter/leave the viewport. This is
                // the "high-performance list" pattern: 100 posts cost the
                // same as 10 to render — only the visible 10 are painted.
                <div
                  key={post.id}
                  className="animate-in fade-in duration-700"
                  style={{
                    contentVisibility: 'auto',
                    containIntrinsicSize: '600px',
                  }}
                >
                  {/* Per-post boundary: ONE malformed post (bad sanitized
                      HTML, missing media, corrupt timestamp) used to throw
                      during render and blank the ENTIRE feed. Now only that
                      row is replaced by a retry chip. */}
                  <ViewErrorBoundary label="post" compact>
                  <PostCard
                    post={post}
                    onReact={reactToPost}
                    authorName={post.userId === currentUserId ? currentDisplayName : `User ${(post.userId || "anon").substring(0, 4)}`}
                    onAnswerQuestion={(qPost) => {
                      openCreator("answer", {
                        id: qPost.id,
                        title: qPost.content,
                        details: qPost.questionDetails,
                        authorName: qPost.userId === currentUserId ? currentDisplayName : `User ${(qPost.userId || "anon").substring(0, 4)}`,
                        communityId: qPost.communityId,
                        communityName: qPost.communityName,
                      });
                    }}
                  />
                  </ViewErrorBoundary>
                </div>
              );
            })}
            <div ref={setObserverRef} className="h-4" />
            {isFetchingNextPage && (
              <div className="py-3 text-center text-xs text-muted-foreground" role="status">
                Loading more reasoning…
              </div>
            )}
          </>
        ) : homeFeedEmptyState === "server-unavailable" ? (
          <div className="p-8 text-center" role="status">
            <div className="max-w-md mx-auto space-y-3">
              <div className="w-16 h-16 rounded-full bg-muted text-muted-foreground flex items-center justify-center mx-auto">
                <BrainCircuit className="w-8 h-8" />
              </div>
              <h3 className="font-bold text-lg text-foreground">Shared feed unavailable</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                MindSpool could not verify the shared feed. This does not mean your feed is empty.
                Shared posts stay hidden until the server can confirm their visibility. Use Retry above to check again.
              </p>
            </div>
          </div>
        ) : homeFeedEmptyState === "following-unavailable" ? (
          <div className="p-8 text-center">
            {/* Do not present the paused feed as an empty follow graph. */}
            <div className="max-w-md mx-auto space-y-4">
              <div className="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
                <BrainCircuit className="w-8 h-8" />
              </div>
              <h3 className="font-bold text-lg text-foreground">Following is temporarily unavailable</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                The following feed is paused while account identity and follow relationships are verified.
              </p>
            </div>
          </div>
        ) : (
          <div className="p-8 text-center">
            {/* Dry state — this is what a brand-new user sees. It must
                explain the value proposition, not just say "be the first
                to post." The app should feel like a knowledge library
                waiting to be filled, not an empty social feed. */}
            <div className="max-w-md mx-auto space-y-4">
              <div className="w-16 h-16 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto">
                <BrainCircuit className="w-8 h-8" />
              </div>
              <h3 className="font-bold text-lg text-foreground">Your Knowledge Feed Awaits</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                MindSpool is a social intelligence network for sharing ideas, asking
                useful questions, and building practical knowledge together.
                Structured Brains help people organize complex decisions and
                make useful reasoning easier to revisit.
              </p>
              <p className="text-xs text-muted-foreground/70 italic">
                Built for collective learning, useful discussion, and practical thinking.
              </p>
              <div className="flex flex-col gap-2 pt-2">
                <Button onClick={() => openCreator("post")}>
                  <PenSquare className="w-4 h-4 mr-2" /> Write Your First Post
                </Button>
                <Button variant="outline" onClick={() => openCreator("question")}>
                  <CircleHelp className="w-4 h-4 mr-2" /> Ask the Community
                </Button>
                <Button variant="ghost" onClick={() => setLocation("/library?create=brain")}>
                  <BrainCircuit className="w-4 h-4 mr-2" /> Build a Decision Brain
                </Button>
              </div>
              {search.includes("postId=") ? (
                <Button variant="ghost" className="mt-1" onClick={() => setLocation("/")}>View All Posts</Button>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <div className="p-6 border-t border-border/50 bg-muted/20">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-lg">Explore Circles</h3>
            <p className="text-xs text-muted-foreground">Find focused spaces around shared interests and work.</p>
          </div>
          <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setLocation("/community")}>
            Browse all
          </Button>
        </div>
        {communities.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {communities.slice(0, 5).map((circle) => (
              <Button
                key={circle.id}
                variant="outline"
                className="rounded-full gap-2"
                onClick={() => setLocation("/community?q=" + encodeURIComponent(circle.name))}
              >
                <Users className="h-3.5 w-3.5" aria-hidden />
                {circle.name}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No Circles are available in this account yet. Browse Circles to explore the current catalogue.</p>
        )}
      </div>

      {/* PHASE 3 — "Neural Framework" used to be a random force-graph of
          topics: pretty, non-deterministic, and zero information about
          anyone's reasoning. It now shows an actual decision brain's
          reasoning tree + confidence, teasering the core product value. */}
      <div className="p-6 border-t border-border/50">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-semibold">Reasoning, not walls of text</h3>
            <p className="text-xs text-muted-foreground">
              Every brain renders as a visual tree, a step-by-step walkthrough, or an interactive run.
            </p>
          </div>
          <ConfidenceBadge confidence={featuredBrainConfidence} />
        </div>
        <Suspense fallback={<div className="h-64 animate-pulse bg-muted rounded-[16px]" />}>
          <ViewErrorBoundary label="reasoning tree" compact>
            <ReasoningTree
              brain={FEATURED_BRAIN.brain}
              nodes={FEATURED_BRAIN.nodes}
              onNodeClick={() => navigate("/library?workspace=device")}
            />
          </ViewErrorBoundary>
        </Suspense>
      </div>


      {isCreatorOpen && (
        <Suspense fallback={null}>
          <PostCreator
            isOpen={isCreatorOpen}
            onClose={() => {
              setIsCreatorOpen(false);
              setSelectedQuestionForAnswer(null);
            }}
            onPostCreated={handleCreatePost}
            communities={communities}
            postType={creatorPostType}
            existingQuestions={existingQuestionsList}
            initialSelectedQuestion={selectedQuestionForAnswer}
          />
        </Suspense>
      )}
    </div>
  );
}