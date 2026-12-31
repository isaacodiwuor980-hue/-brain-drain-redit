import { Suspense, lazy, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import {
  Activity,
  ArrowLeft,
  BookOpen,
  BrainCircuit,
  FolderX,
  Info,
  MessageCircle,
  Plus,
  Shield,
  Stethoscope,
  Gamepad2,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/components/auth/AuthContext";
import { useCommunities } from "@/hooks/use-communities";
import { ROOM_LIBRARY_ENABLED, useCheckins, useRoomLibrary } from "@/hooks/use-circle-data";
import { useToast } from "@/hooks/use-toast";
import { PostCard } from "@/components/feed/PostCard";
import { CircleComposer } from "@/components/community/CircleComposer";
import { CirclePollsPanel } from "@/components/community/CirclePollsPanel";
import { useCirclePosts } from "@/hooks/use-circle-posts";
import { CircleMemberList } from "@/components/community/CircleMemberList";
import { CircleOverflowMenu } from "@/components/community/CircleOverflowMenu";
import { CircleRootAdmin } from "@/components/community/CircleRootAdmin";
import { CircleEventsPanel } from "@/components/community/CircleEventsPanel";
import {
  CircleChannelsAndSearchPanel,
  CircleMediaGalleryPanel,
  CircleRulesPanel,
} from "@/components/community/CircleParityPanels";
import { env } from "@/lib/env";
import { safeCssImageUrl } from "@/lib/safe-href";
import { MembershipButton } from "@/components/community/MembershipButton";
import type { SharedCircleMember, SharedCircleInvitationPreview } from "@/lib/api/communities";
import { privacyExplanation, rolePresentation } from "@/lib/circle-admin";
import {
  CIRCLE_DISCUSSION_EMPTY,
  CIRCLE_LOCAL_PEOPLE_NOTICE,
  CIRCLE_PAGE_TABS,
  CIRCLE_PAGE_UNAVAILABLE,
  CIRCLE_SHARED_PEOPLE_NOTICE,
  circleAboutRows,
  circleFilesUnavailable,
  circlePeopleFallback,
  type CirclePageTabId,
} from "@/lib/circle-page";
import { getRoomRole } from "@/lib/room-logic";
import { displayNameOr, isGuestUser, userIdOr } from "@/lib/user-data";
import type { Post } from "@/lib/types";
import type { PostPublicationOutcome } from "@/lib/post-publication";
import { idb } from "@/lib/db";
import { LOCAL_POSTS_CHANGED_EVENT } from "@/hooks/use-my-posts";
import {
  extractCircleKnowledgeTags,
  useKnowledgeCatalogue,
} from "@/hooks/use-knowledge-catalogue";

const PostCreator = lazy(() =>
  import("@/components/feed/PostCreator").then((m) => ({ default: m.PostCreator })),
);

function currentTimestampMs(): number {
  return Date.now();
}

/**
 * The Circle page — the group-style home for one Circle.
 *
 * Reference group grammar, MindSpool identity: cover banner, overlapping avatar,
 * name, privacy · member count · your role, an action row, then the tab strip
 * (Discussion, Events, People, About, Files). Events use a gated shared backend;
 * Files remains visible to explain the remaining storage/access-control gap.
 */

const moodEmojis = [
  { score: 1, emoji: "😴" },
  { score: 2, emoji: "😐" },
  { score: 3, emoji: "🙂" },
  { score: 4, emoji: "😊" },
  { score: 5, emoji: "🚀" },
];

function circleIcon(iconName?: string) {
  switch (iconName) {
    case "shield":
      return <Shield className="w-9 h-9" />;
    case "stethoscope":
      return <Stethoscope className="w-9 h-9" />;
    case "gamepad":
      return <Gamepad2 className="w-9 h-9" />;
    case "book":
      return <BookOpen className="w-9 h-9" />;
    default:
      return <Users className="w-9 h-9" />;
  }
}

export default function CirclePage() {
  const params = useParams<{ id: string }>();
  const circleId = params?.id ?? "";
  // Keying the view on the id remounts it when the reader moves between Circles,
  // so a tab, draft, member list or error from the previous Circle can never be
  // shown against the new one.
  return <CircleView key={circleId || "none"} circleId={circleId} />;
}

function CircleView({ circleId }: { circleId: string }) {
  // Capture the #invite= bearer token in CircleView state before stripping it
  // from window.location.hash via replaceState — otherwise re-renders lose it.
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.hash.slice(1)).get("invite")
      : null,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const next = new URLSearchParams(window.location.hash.slice(1)).get("invite");
      if (next) setInviteToken(next);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  const {
    communities,
    isLoading,
    joinCommunity,
    leaveCommunity,
    cancelJoinRequest,
    isJoining,
    isLeaving,
    isCancelling,
    fetchMembers,
    previewInvitation,
    acceptInvitation,
    isShared,
    promoteToCurator,
    demoteToContributor,
    makeObserver,
    transferStewardship,
  } = useCommunities();
  const { checkins, addCheckin } = useCheckins();
  const { posts: circlePosts, replyCounts, sharedFailed } = useCirclePosts(circleId);
  const { user } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const community = communities.find((c) => c.id === circleId);
  const { entries: libraryEntries, addLibraryEntry } = useRoomLibrary(community?.id);
  const { brainsForKeywords, refreshCatalogue } = useKnowledgeCatalogue(communities);

  const [activeTab, setActiveTab] = useState<CirclePageTabId>("discussion");
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [moodScore, setMoodScore] = useState(0);
  const [checkinMessage, setCheckinMessage] = useState("");
  const [circleMembers, setCircleMembers] = useState<SharedCircleMember[]>([]);
  const [busyMemberUsername, setBusyMemberUsername] = useState<string | null>(null);
  const [isPosting, setIsPosting] = useState(false);
  const [memberDirectoryError, setMemberDirectoryError] = useState<string | null>(null);
  const [libraryTitle, setLibraryTitle] = useState("");
  const [librarySummary, setLibrarySummary] = useState("");
  const [libraryDissent, setLibraryDissent] = useState("");
  const [libraryDepositIds, setLibraryDepositIds] = useState("");
  const [invitationPreview, setInvitationPreview] = useState<SharedCircleInvitationPreview | null>(null);
  const [invitationPreviewError, setInvitationPreviewError] = useState<string | null>(null);
  const [isLoadingInvitationPreview, setIsLoadingInvitationPreview] = useState(false);
  const [isAcceptingInvitation, setIsAcceptingInvitation] = useState(false);
  const [invitationAccepted, setInvitationAccepted] = useState(false);

  const currentUserId = userIdOr(user);
  const currentDisplayName = displayNameOr(user);
  const role = community ? getRoomRole(community) : null;
  const privacy = privacyExplanation(community?.privacy);
  const isMember = community?.joinStatus === "member";
  const canParticipate = isMember && role !== "observer";

  // Member directory. Only shared Circles have one; a device-only Circle keeps
  // a name list, which is rendered without role labels.
  const communityExists = Boolean(community);
  useEffect(() => {
    if (!isShared || !circleId || !communityExists) return;
    let active = true;
    void fetchMembers(circleId)
      .then((members) => {
        if (!active) return;
        setCircleMembers(members);
        setMemberDirectoryError(null);
      })
      .catch((error) => {
        if (!active) return;
        setMemberDirectoryError(
          error instanceof Error ? error.message : "Could not load Circle members.",
        );
      });
    return () => {
      active = false;
    };
  }, [circleId, isShared, communityExists, fetchMembers]);

  useEffect(() => {
    if (!inviteToken) return;
    // Remove the bearer token from browser history/address bar immediately;
    // the in-memory token is sent only in no-store POST bodies.
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reflect the active invitation preview request.
    setIsLoadingInvitationPreview(true);
    void previewInvitation(circleId, inviteToken)
      .then((preview) => {
        if (!active) return;
        setInvitationPreview(preview);
        setInvitationPreviewError(null);
      })
      .catch((error) => {
        if (!active) return;
        setInvitationPreviewError(error instanceof Error ? error.message : "This invitation is invalid or unavailable.");
      })
      .finally(() => {
        if (active) setIsLoadingInvitationPreview(false);
      });
    return () => { active = false; };
  }, [circleId, inviteToken, previewInvitation]);

  const acceptInvite = async () => {
    if (!inviteToken || isAcceptingInvitation) return;
    setIsAcceptingInvitation(true);
    try {
      const result = await acceptInvitation({
        communityId: circleId,
        invitationToken: inviteToken,
        requestId: crypto.randomUUID(),
      });
      setInvitationAccepted(true);
      toast({
        title: result.alreadyMember ? "Already a Circle member" : "Invitation accepted",
        description: result.alreadyMember ? "This account already belongs to the Circle." : "The Circle is now available in your list.",
      });
    } catch (error) {
      toast({
        title: "Invitation could not be accepted",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsAcceptingInvitation(false);
    }
  };

  const circleCheckins = checkins
    .filter((checkin) => checkin.circleId === circleId)
    .sort((a, b) => b.createdAt - a.createdAt);

  const postCheckin = async () => {
    // The guard stops a double tap from writing two check-ins while the first
    // write is still in flight.
    if (!community || isPosting) return;
    if (!moodScore) {
      toast({
        title: "Pick a mood first",
        description: "Choose how today went.",
        variant: "destructive",
      });
      return;
    }
    setIsPosting(true);
    try {
      await addCheckin({
        id: crypto.randomUUID(),
        circleId: community.id,
        userId: currentUserId,
        message: checkinMessage,
        moodScore,
        // eslint-disable-next-line react-hooks/purity -- timestamp is created inside the click handler, not during render.
        createdAt: Date.now(),
      });
      setCheckinMessage("");
      setMoodScore(0);
      toast({ title: "Checked in", description: "Points are temporarily paused." });
    } catch (error) {
      toast({
        title: "Check-in failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsPosting(false);
    }
  };

  const circleLink = () => `${window.location.origin}/circles/${encodeURIComponent(circleId)}`;

  const copyLink = async () => {
    const url = circleLink();
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied", description: "Open this address to return to the Circle." });
    } catch {
      toast({ title: "Couldn't copy the link", description: url, variant: "destructive" });
    }
  };

  const handleLeave = () => {
    if (!community) return;
    void leaveCommunity(community.id)
      .then(() => toast({ title: "Left Circle", description: `You left ${community.name}.` }))
      .catch((error) =>
        toast({
          title: "Couldn't leave",
          description: error instanceof Error ? error.message : "Try again.",
          variant: "destructive",
        }),
      );
  };

  const refreshMembers = async () => {
    if (!isShared) return;
    try {
      setCircleMembers(await fetchMembers(circleId));
    } catch (error) {
      toast({
        title: "Couldn't refresh members",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const changeRole = async (username: string, next: "curator" | "contributor" | "observer") => {
    if (busyMemberUsername) return;
    setBusyMemberUsername(username);
    const action =
      next === "curator"
        ? promoteToCurator
        : next === "contributor"
          ? demoteToContributor
          : makeObserver;
    try {
      await action(circleId, username);
      toast({
        title: "Role updated",
        description: `@${username} is now a ${rolePresentation(next).label.toLowerCase()}.`,
      });
      await refreshMembers();
    } catch (error) {
      toast({
        title: "Role update failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setBusyMemberUsername(null);
    }
  };

  const transferTo = async (username: string) => {
    if (busyMemberUsername) return;
    setBusyMemberUsername(username);
    try {
      await transferStewardship(circleId, username);
      toast({
        title: "Stewardship transferred",
        description: `@${username} is now the Circle steward.`,
      });
      await refreshMembers();
    } catch (error) {
      toast({
        title: "Transfer failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setBusyMemberUsername(null);
    }
  };

  if (!community) {
    if (inviteToken) {
      return (
        <div className="mx-auto max-w-xl space-y-5 px-6 py-16">
          <div className="space-y-2 text-center">
            <h1 className="text-2xl font-bold">Circle invitation</h1>
            <p className="text-sm text-muted-foreground">Review the Circle details before joining. The invitation token is not retained in the address bar.</p>
          </div>
          {isLoadingInvitationPreview && <p className="text-center text-sm text-muted-foreground">Checking invitation…</p>}
          {invitationPreviewError && <p role="alert" className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">{invitationPreviewError}</p>}
          {invitationPreview && (
            <div className="space-y-3 rounded-2xl border p-5">
              <h2 className="text-xl font-semibold">{invitationPreview.community.name}</h2>
              <p className="text-sm text-muted-foreground">{invitationPreview.community.description}</p>
              <p className="text-xs text-muted-foreground">
                {invitationPreview.community.memberCount} members · {privacyExplanation(invitationPreview.community.privacy).label} ·
                {" "}{invitationPreview.maxUses - invitationPreview.useCount} invitation uses remaining
              </p>
              {invitationAccepted ? (
                <p role="status" className="text-sm font-medium text-primary">Invitation accepted. Refreshing your Circle list…</p>
              ) : (
                <Button className="w-full" disabled={isAcceptingInvitation} onClick={() => void acceptInvite()}>
                  {isAcceptingInvitation ? "Accepting…" : "Accept invitation"}
                </Button>
              )}
            </div>
          )}
          <div className="text-center">
            <Button asChild variant="outline"><Link href="/community">Back to Circles</Link></Button>
          </div>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-2xl space-y-4 px-6 py-16 text-center">
        <h1 className="text-2xl font-bold">
          {isLoading ? "Loading Circle…" : "This Circle is not on this device"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {isLoading
            ? "Reading the Circles stored for this account."
            : "Circles are stored per account and per device. The address may belong to another account, or the Circle was removed."}
        </p>
        <Button asChild variant="outline">
          <Link href="/community">Back to Circles</Link>
        </Button>
      </div>
    );
  }

  const people = circlePeopleFallback(community.memberNames);
  const peoplePreview = people.slice(0, 5);
  const remaining = Math.max(community.memberCount - peoplePreview.length, 0);
  const aboutRows = circleAboutRows(community);
  const filesGap = circleFilesUnavailable();
  const circleKeywords = [community.name, ...extractCircleKnowledgeTags(community)];
  const relatedBrains = brainsForKeywords(circleKeywords);
  const discussionActivity: Post[] = [
    ...circlePosts,
    ...circleCheckins.map((checkin) => {
      const mood =
        moodEmojis.find((option) => option.score === checkin.moodScore)?.emoji ?? "😐";
      return {
        id: `checkin-${checkin.id}`,
        userId: checkin.userId,
        topicId: checkin.circleId || "community",
        content: `${mood} ${checkin.message || "Checked in"}`,
        postType: "post",
        localOnly: true,
        reactions: { repost: 0 },
        commentCount: checkin.replies?.length || 0,
        repostCount: 0,
        createdAt: checkin.createdAt,
        authorName: checkin.userId === currentUserId ? currentDisplayName : checkin.userId,
        communityId: checkin.circleId,
        communityName: community.name,
      } satisfies Post;
    }),
  ].sort((a, b) => b.createdAt - a.createdAt);

  const handleSaveCirclePost = async (post: Post): Promise<PostPublicationOutcome> => {
    const record: Post = {
      ...post,
      id: post.id || crypto.randomUUID(),
      userId: currentUserId,
      localOwnerId: currentUserId,
      localOnly: true,
      communityId: post.communityId || community.id,
      communityName: post.communityName || community.name,
      createdAt: post.createdAt || currentTimestampMs(),
    };
    await idb.putStrict("posts", record);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(LOCAL_POSTS_CHANGED_EVENT, { detail: { ownerId: currentUserId } }),
      );
    }
    refreshCatalogue();
    return {
      status: "saved-locally",
      postId: record.id,
      reason: isGuestUser(user) ? "guest-session" : "local-only-build",
      reviewQueued: false,
    };
  };

  return (
    <div className="mx-auto max-w-5xl pb-16">
      <div className="flex items-center justify-between px-6 pt-6 md:px-10">
        <Link
          href="/community"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> All Circles
        </Link>
        <CircleRootAdmin communityId={community.id} communityName={community.name} />
      </div>

      {inviteToken && (
        <section className="mx-6 mt-5 space-y-3 rounded-2xl border p-4 md:mx-10" aria-label="Circle invitation">
          <div className="space-y-1">
            <h2 className="font-semibold">You have a Circle invitation</h2>
            <p className="text-sm text-muted-foreground">
              {invitationPreview
                ? `Join ${invitationPreview.community.name}. This link has ${Math.max(invitationPreview.maxUses - invitationPreview.useCount, 0)} uses remaining.`
                : isLoadingInvitationPreview ? "Checking invitation…" : invitationPreviewError ?? "Invitation unavailable."}
            </p>
          </div>
          {invitationPreviewError && <p role="alert" className="text-sm text-destructive">{invitationPreviewError}</p>}
          {invitationAccepted ? (
            <p role="status" className="text-sm font-medium text-primary">Invitation accepted. Circle access has been refreshed.</p>
          ) : invitationPreview && (
            <Button size="sm" disabled={isAcceptingInvitation} onClick={() => void acceptInvite()}>
              {isAcceptingInvitation ? "Accepting…" : "Accept invitation"}
            </Button>
          )}
        </section>
      )}

      {/* Group header: cover, overlapping avatar, name, privacy · members · role. */}
      <div className="relative mt-4">
        <div
          className="h-40 w-full bg-gradient-to-r from-primary/25 via-primary/10 to-transparent bg-cover bg-center md:h-56"
          style={(() => {
            const safeCoverUrl = safeCssImageUrl(community.coverImage || community.image);
            return safeCoverUrl ? { backgroundImage: `url("${safeCoverUrl}")` } : undefined;
          })()}
          aria-hidden="true"
        />
        <div className="space-y-3 px-6 pt-0 md:px-10">
          <div className="-mt-12 flex flex-wrap items-end justify-between gap-4">
            <div className="flex items-end gap-4">
              <div className="flex h-24 w-24 items-center justify-center rounded-full border-4 border-background bg-card text-primary shadow-sm">
                {circleIcon(community.icon)}
              </div>
              <div className="pb-1">
                <h1 className="text-2xl font-bold md:text-3xl">{community.name}</h1>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span>{privacy.label}</span>
                  <span aria-hidden="true">·</span>
                  <span>{community.memberCount.toLocaleString()} members</span>
                  {role && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>You are a {rolePresentation(role).label.toLowerCase()}</span>
                    </>
                  )}
                  {community.joinStatus === "pending" && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-600">
                      Request pending
                    </span>
                  )}
                </p>
              </div>
            </div>
            <div className="w-full max-w-[220px]">
              <MembershipButton
                community={community}
                isJoining={isJoining}
                isLeaving={isLeaving}
                isCancelling={isCancelling}
                onJoin={() =>
                  void joinCommunity(community.id)
                    .then(() =>
                      toast({
                        title: community.privacy === "restricted" ? "Request sent" : "Joined!",
                        description: `You joined ${community.name}.`,
                      }),
                    )
                    .catch((error) =>
                      toast({
                        title: "Couldn't join",
                        description: error instanceof Error ? error.message : "Try again.",
                        variant: "destructive",
                      }),
                    )
                }
                onLeave={handleLeave}
                onCancelRequest={() =>
                  void cancelJoinRequest(community.id)
                    .then(() =>
                      toast({
                        title: "Request cancelled",
                        description: `You withdrew your request.`,
                      }),
                    )
                    .catch((error) =>
                      toast({
                        title: "Couldn't cancel request",
                        description: error instanceof Error ? error.message : "Try again.",
                        variant: "destructive",
                      }),
                    )
                }
              />
            </div>
          </div>
        </div>
      </div>

      {/* Tab strip. */}
      {/* WAI-ARIA tabs: a tablist, roving tabindex and arrow-key movement. Without
          the tablist role a screen reader announces four unrelated buttons. */}
      <div
        role="tablist"
        aria-label="Circle sections"
        className="mt-6 flex gap-1 overflow-x-auto border-b px-6 md:px-10"
        onKeyDown={(event) => {
          const tabs = CIRCLE_PAGE_TABS;
          const currentIndex = tabs.findIndex((tab) => tab.id === activeTab);
          let nextIndex: number;
          if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
          else if (event.key === "ArrowLeft")
            nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
          else if (event.key === "Home") nextIndex = 0;
          else if (event.key === "End") nextIndex = tabs.length - 1;
          else return;
          event.preventDefault();
          const nextTab = tabs[nextIndex];
          setActiveTab(nextTab.id);
          const trigger = document.getElementById(`circle-tab-${nextTab.id}`);
          trigger?.focus();
        }}
      >
        {CIRCLE_PAGE_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`circle-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`circle-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                selected
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.id === "files" && (
                <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                  not available
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 px-6 py-6 md:grid-cols-[minmax(0,1fr)_280px] md:px-10">
        <div
          className="space-y-6"
          role="tabpanel"
          id={`circle-panel-${activeTab}`}
          aria-labelledby={`circle-tab-${activeTab}`}
          tabIndex={0}
        >
          {activeTab === "discussion" && (
            <div className="space-y-6">
              {isShared && canParticipate && (
                <CirclePollsPanel circleId={community.id} ownerId={currentUserId} />
              )}
              {canParticipate ? (
                <CircleComposer
                  circleId={community.id}
                  circleName={community.name}
                  authorId={currentUserId}
                  authorName={currentDisplayName}
                  checkIn={
                    <form
                      className="space-y-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void postCheckin();
                      }}
                    >
                  <p className="text-sm font-medium">Share a check-in with {community.name}</p>
                  <div className="flex gap-2">
                    {moodEmojis.map((mood) => (
                      <button
                        key={mood.score}
                        type="button"
                        aria-label={`Mood ${mood.score}`}
                        aria-pressed={moodScore === mood.score}
                        onClick={() => setMoodScore(mood.score)}
                        className={`rounded-full p-2 text-2xl transition-transform hover:scale-110 ${
                          moodScore === mood.score
                            ? "scale-110 bg-primary/20"
                            : "grayscale hover:grayscale-0"
                        }`}
                      >
                        {mood.emoji}
                      </button>
                    ))}
                  </div>
                  <Input
                    placeholder="What are you working on for this Circle?"
                    value={checkinMessage}
                    onChange={(e) => setCheckinMessage(e.target.value)}
                  />
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={isPosting}
                    aria-busy={isPosting}
                  >
                    {isPosting ? "Posting…" : "Post Check-In"}
                  </Button>
                    </form>
                  }
                />
              ) : (
                <div className="rounded-[16px] border border-dashed p-4">
                  <p className="text-sm text-muted-foreground">
                    {community.joinStatus === "pending"
                      ? "Your join request is pending approval. You can read this Circle but cannot check in yet."
                      : role === "observer"
                        ? "You are an Observer in this Circle — read-only access. Check-ins and posts are hidden."
                        : "Join this Circle to check in and take part in discussions."}
                  </p>
                </div>
              )}

              <div className="space-y-4">
                <div className="flex items-center justify-between border-b pb-2 gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <MessageCircle className="h-4 w-4" /> Recent activity
                  </h2>
                  {canParticipate && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 rounded-full text-xs gap-1"
                      onClick={() => setIsComposerOpen(true)}
                    >
                      <Plus className="h-3.5 w-3.5" /> New Circle post
                    </Button>
                  )}
                </div>
                {sharedFailed && (
                  <p role="alert" className="text-center text-sm text-muted-foreground">
                    Other members' posts couldn't be loaded. Yours are shown.
                  </p>
                )}
                {discussionActivity.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    {CIRCLE_DISCUSSION_EMPTY}
                  </p>
                ) : (
                  <div className="space-y-4">
                    {discussionActivity.map((post) => (
                      <PostCard
                        key={post.id}
                        post={{ ...post, commentCount: replyCounts[post.id] ?? post.commentCount }}
                        onReact={() => {
                          /* Device-only posts cannot be voted on. */
                        }}
                        authorName={post.authorName || currentDisplayName}
                      />
                    ))}
                  </div>
                )}
              </div>

              {!ROOM_LIBRARY_ENABLED ? (
                <p
                  className="rounded-[16px] border border-dashed p-4 text-sm text-muted-foreground"
                  role="status"
                >
                  Circle library is paused while access and ownership are verified. Existing entries
                  remain on this device.
                </p>
              ) : (
                <div className="space-y-3">
                  <h2 className="flex items-center gap-2 border-b pb-2 text-sm font-semibold">
                    <BookOpen className="h-4 w-4" /> Library
                  </h2>
                  {libraryEntries.length === 0 ? (
                    <p className="py-4 text-center text-sm text-muted-foreground">
                      No synthesis entries yet. Curators promote Deposits here.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {libraryEntries.map((entry) => (
                        <div key={entry.id} className="space-y-1 rounded-[16px] border bg-card p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">{entry.title}</span>
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                              v{entry.version}
                            </span>
                          </div>
                          <p className="text-sm text-muted-foreground">{entry.summary}</p>
                          {entry.dissent && (
                            <p className="text-xs text-amber-600 dark:text-amber-400">
                              Dissent preserved: {entry.dissent}
                            </p>
                          )}
                          <p className="text-[11px] text-muted-foreground">
                            {entry.signedBy
                              ? "Signed by steward · "
                              : "Pending steward sign-off · "}
                            {entry.curatedBy ? `Curated by ${entry.curatedBy}` : "Unsigned"}
                            {entry.superseded ? " · superseded" : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                  {(role === "curator" || role === "steward") && (
                    <div className="space-y-2 rounded-[16px] border bg-muted/20 p-3">
                      <Label className="text-xs text-muted-foreground">
                        Promote a synthesis into the Library
                      </Label>
                      <Input
                        value={libraryTitle}
                        onChange={(e) => setLibraryTitle(e.target.value)}
                        placeholder="Synthesis title"
                        className="h-8 text-sm"
                      />
                      <Textarea
                        value={librarySummary}
                        onChange={(e) => setLibrarySummary(e.target.value)}
                        placeholder="Summary of the synthesized Deposits"
                        className="min-h-[60px] text-sm"
                      />
                      <Input
                        value={libraryDepositIds}
                        onChange={(e) => setLibraryDepositIds(e.target.value)}
                        placeholder="Deposit IDs (comma separated)"
                        className="h-8 text-sm"
                      />
                      <Textarea
                        value={libraryDissent}
                        onChange={(e) => setLibraryDissent(e.target.value)}
                        placeholder="Dissent to preserve (optional)"
                        className="min-h-[50px] text-sm"
                      />
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={!libraryTitle.trim() || !librarySummary.trim()}
                        onClick={async () => {
                          try {
                            const now = currentTimestampMs();
                            await addLibraryEntry({
                              id: crypto.randomUUID(),
                              roomId: community.id,
                              depositIds: libraryDepositIds
                                .split(",")
                                .map((value) => value.trim())
                                .filter(Boolean),
                              title: libraryTitle.trim(),
                              summary: librarySummary.trim(),
                              version: 1,
                              curatedBy:
                                role === "steward"
                                  ? `${currentDisplayName} (steward)`
                                  : `${currentDisplayName} (curator)`,
                              signedBy: role === "steward" ? currentDisplayName : undefined,
                              dissent: libraryDissent.trim() || undefined,
                              createdAt: now,
                              updatedAt: now,
                            });
                            setLibraryTitle("");
                            setLibrarySummary("");
                            setLibraryDissent("");
                            setLibraryDepositIds("");
                            toast({ title: "Library entry added" });
                          } catch (error) {
                            toast({
                              title: "Couldn't add entry",
                              description:
                                error instanceof Error ? error.message : "Please try again.",
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        Add to Library
                      </Button>
                    </div>
                  )}
                </div>
              )}

              <CircleChannelsAndSearchPanel
                communityId={community.id}
                sharedCircle={isShared}
                isMember={Boolean(isMember)}
              />

              <div className="rounded-[16px] border border-dashed p-4" role="status">
                <h3 className="text-sm font-semibold">Ask the Circle relay is unavailable</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  Questions cannot yet be delivered to members or matched against shared Circle
                  resources. No simulated route or match will be shown.
                </p>
              </div>
            </div>
          )}

          {activeTab === "events" && community && (
            <CircleEventsPanel communityId={community.id} sharedCircle={isShared} />
          )}

          {activeTab === "people" && (
            <div className="space-y-4">
              <h2 className="flex items-center gap-2 border-b pb-2 text-sm font-semibold">
                <Users className="h-4 w-4" /> People
              </h2>
              {isShared ? (
                <>
                  <p className="text-xs text-muted-foreground">{CIRCLE_SHARED_PEOPLE_NOTICE}</p>
                  {memberDirectoryError && (
                    <p role="alert" className="text-xs text-destructive">
                      {memberDirectoryError}
                    </p>
                  )}
                  <CircleMemberList
                    members={circleMembers}
                    canChangeRoles={role === "steward"}
                    busyUsername={busyMemberUsername}
                    onChangeRole={(username, next) => void changeRole(username, next)}
                    onTransferStewardship={
                      role === "steward" ? (username) => void transferTo(username) : undefined
                    }
                    emptyMessage="No members are recorded for this Circle yet."
                  />
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">{CIRCLE_LOCAL_PEOPLE_NOTICE}</p>
                  {people.length === 0 ? (
                    <p className="rounded-[16px] border border-dashed p-5 text-sm text-muted-foreground">
                      This Circle has no member names recorded on this device.
                    </p>
                  ) : (
                    <ul className="divide-y rounded-[16px] border">
                      {people.map((person) => (
                        <li key={person.name} className="flex items-center gap-3 p-3">
                          <span
                            aria-hidden="true"
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                          >
                            {person.initials}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{person.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              Role not recorded
                            </p>
                          </div>
                          <Badge variant="outline" className="shrink-0 text-muted-foreground">
                            Member
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === "about" && (
            <div className="space-y-5">
              <h2 className="flex items-center gap-2 border-b pb-2 text-sm font-semibold">
                <Info className="h-4 w-4" /> About this Circle
              </h2>
              {community.charter?.mission ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium">{community.charter.mission}</p>
                  {community.charter.scope && (
                    <p className="text-sm text-muted-foreground">{community.charter.scope}</p>
                  )}
                </div>
              ) : (
                <p className="text-sm">{community.description}</p>
              )}
              {community.charter?.mission &&
                community.description &&
                community.description !== community.charter.scope && (
                  <p className="text-sm text-muted-foreground">{community.description}</p>
                )}
              <p className="rounded-[16px] border bg-muted/20 p-3 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{privacy.label}</span> —{" "}
                {privacy.summary}
              </p>
              {community.tags && community.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {community.tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setLocation(`/community?q=${encodeURIComponent(tag)}`)}
                      className="rounded-full bg-muted/60 hover:bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              )}
              <dl className="divide-y rounded-[16px] border">
                {aboutRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <dt className="text-xs text-muted-foreground">{row.label}</dt>
                    <dd className="text-sm font-medium">{row.value}</dd>
                  </div>
                ))}
              </dl>
              <CircleRulesPanel communityId={community.id} sharedCircle={isShared} />

              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Not connected yet</h3>
                <div className="divide-y rounded-[16px] border">
                  {CIRCLE_PAGE_UNAVAILABLE.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-start justify-between gap-3 px-3 py-2"
                    >
                      <div className="space-y-0.5">
                        <p className="text-sm font-medium">{item.label}</p>
                        <p className="text-[11px] text-muted-foreground">{item.reason}</p>
                      </div>
                      <Badge variant="outline" className="shrink-0 text-muted-foreground">
                        Not available
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "files" && (
            isShared && env.features.sharedCircleContent ? (
              <CircleMediaGalleryPanel
                communityId={community.id}
                sharedCircle={isShared}
                canDelete={role === "steward" || role === "curator"}
              />
            ) : (
              <div className="space-y-3 rounded-[16px] border border-dashed p-6" role="status">
                <FolderX className="h-8 w-8 text-muted-foreground" />
                <h2 className="text-lg font-semibold">{filesGap.label} are not available</h2>
                <p className="text-sm text-muted-foreground">{filesGap.reason}</p>
                <p className="text-sm text-muted-foreground">
                  The same is true for events and photos: this build will not show an empty library or
                  a placeholder folder.
                </p>
              </div>
            )
          )}
        </div>

        {/* Right rail: about summary, member preview, Circle menu. */}
        <aside className="space-y-4">
          <section className="space-y-2 rounded-[16px] border p-4">
            <h2 className="text-sm font-semibold">About</h2>
            <p className="text-sm text-muted-foreground">{privacy.summary}</p>
            <ul className="space-y-1 text-xs text-muted-foreground">
              <li className="flex items-center gap-2">
                <Users className="h-3 w-3" /> {community.memberCount.toLocaleString()} members
              </li>
              {community.category && (
                <li className="flex items-center gap-2">
                  <Activity className="h-3 w-3" /> {community.category}
                </li>
              )}
            </ul>
            {community.tags && community.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {community.tags.slice(0, 6).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setLocation(`/community?q=${encodeURIComponent(tag)}`)}
                    className="rounded-full bg-muted/60 hover:bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              className="w-full rounded-full"
              onClick={() => setActiveTab("about")}
            >
              See About
            </Button>
          </section>

          {relatedBrains.length > 0 && (
            <section className="space-y-2.5 rounded-[16px] border p-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                  <BrainCircuit className="h-3.5 w-3.5 text-primary" /> Related Brains
                </h2>
                <Link href="/library" className="text-xs font-medium text-primary hover:underline">
                  Library
                </Link>
              </div>
              <ul className="space-y-1.5">
                {relatedBrains.slice(0, 5).map((brain) => (
                  <li key={brain.id}>
                    <button
                      type="button"
                      onClick={() => setLocation(`/library?brainId=${encodeURIComponent(brain.id)}`)}
                      className="w-full text-left rounded-xl border border-border/40 bg-card/50 hover:border-primary/40 hover:bg-muted/30 p-2.5 transition-colors"
                    >
                      <p className="text-xs font-semibold text-foreground truncate">{brain.title}</p>
                      <p className="text-[11px] text-muted-foreground truncate">{brain.category}</p>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-3 rounded-[16px] border p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Members</h2>
              <button
                type="button"
                className="text-xs font-medium text-primary"
                onClick={() => setActiveTab("people")}
              >
                See all
              </button>
            </div>
            {peoplePreview.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No member names recorded on this device.
              </p>
            ) : (
              <ul className="space-y-2">
                {peoplePreview.map((person) => (
                  <li key={person.name} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground"
                    >
                      {person.initials}
                    </span>
                    <span className="truncate text-xs">{person.name}</span>
                  </li>
                ))}
              </ul>
            )}
            {remaining > 0 && (
              <p className="text-[11px] text-muted-foreground">+{remaining} more members</p>
            )}
          </section>

          <CircleOverflowMenu
            key={community.id}
            circleId={community.id}
            isMember={Boolean(isMember)}
            isLeaving={isLeaving}
            onCopyLink={() => void copyLink()}
            onLeave={handleLeave}
            onNotificationChange={(_level, saved) =>
              toast(
                saved
                  ? {
                      title: "Preference saved",
                      description:
                        "Stored on this device only — there is no push or email delivery yet.",
                    }
                  : {
                      title: "Preference not saved",
                      description:
                        "This browser blocked local storage, so the choice was not kept.",
                      variant: "destructive",
                    },
              )
            }
          />
        </aside>
      </div>

      {isComposerOpen && (
        <Suspense fallback={null}>
          <PostCreator
            isOpen={isComposerOpen}
            onClose={() => setIsComposerOpen(false)}
            onPostCreated={handleSaveCirclePost}
            communities={communities.map((c) => ({ id: c.id, name: c.name }))}
            initialCommunityId={community.id}
          />
        </Suspense>
      )}
    </div>
  );
}
