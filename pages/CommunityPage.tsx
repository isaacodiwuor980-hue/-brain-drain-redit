import { useState } from "react";
import { useSearch } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCommunities } from "@/hooks/use-communities";
import { useAuth } from "@/components/auth/AuthContext";
import { userIdOr, displayNameOr } from "@/lib/user-data";
import { idb } from "@/lib/db";
import { CircleCheckIn, Post, LibraryEntry } from "@/lib/types";
import { getRoomRole, getRoomVisibility } from "@/lib/room-logic";
import { memberInitials, rolePresentation } from "@/lib/circle-admin";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Users,
  Search,
  Shield,
  Stethoscope,
  Gamepad2,
  BookOpen,
  Activity,
  MessageCircle,
  Flame,
  Network,
  Award,
  Loader2,
  X,
} from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { CreateCircleDialog } from "@/components/community/CreateCircleDialog";
import { CircleRootAdmin } from "@/components/community/CircleRootAdmin";
import { CircleOverflowMenu } from "@/components/community/CircleOverflowMenu";
import { PostCard } from "@/components/feed/PostCard";

function useCheckins() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const ownerId = user?.uid ?? user?.id ?? null;
  const queryKey = ["checkins", ownerId ?? "signed-out"];
  const { data: checkins = [] } = useQuery({
    queryKey,
    queryFn: async () => {
      if (!ownerId) return [];
      const stored = await idb.getAllStrict<CircleCheckIn>("checkins");
      return stored.filter((checkin) => checkin.localOwnerId === ownerId);
    },
  });

  const { mutateAsync: addCheckin } = useMutation({
    mutationFn: async (checkin: CircleCheckIn) => {
      if (!ownerId) throw new Error("Sign in or continue as a guest before creating a check-in.");
      const existing = await idb.getStrict<CircleCheckIn>("checkins", checkin.id);
      if (existing && existing.localOwnerId !== ownerId)
        throw new Error("Check-in ID is already in use.");
      await idb.putStrict("checkins", { ...checkin, localOwnerId: ownerId });
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  return { checkins, addCheckin };
}

/**
 * Room migration (Phase 7): Library entries for a Room. Loads all entries
 * for the given roomId via the library_entries index, and exposes a mutate
 * to add a new synthesis entry (curated by a Curator / signed by Steward).
 */
// Local Room entries have no verified account, audience or role binding.
const ROOM_LIBRARY_ENABLED = false;
function useRoomLibrary(roomId: string | undefined) {
  const queryClient = useQueryClient();
  const { data: entries = [] } = useQuery<LibraryEntry[]>({
    queryKey: ["library_entries", roomId],
    enabled: ROOM_LIBRARY_ENABLED && !!roomId,
    queryFn: () => idb.getAllByIndex<LibraryEntry>("library_entries", "roomId", roomId as string),
  });

  const { mutateAsync: addLibraryEntry } = useMutation({
    mutationFn: async (entry: LibraryEntry) => {
      if (!ROOM_LIBRARY_ENABLED)
        throw new Error("Circle library is paused pending access verification.");
      await idb.put("library_entries", entry);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["library_entries", roomId] });
    },
  });

  return { entries, addLibraryEntry };
}

/**
 * B/C/D: Membership-state-aware button.
 * Renders the correct primary action based on joinStatus + privacy:
 *   not_member + public     → "Join" (immediate)
 *   not_member + restricted  → "Request to join"
 *   not_member + private     → "Invite-only" (disabled)
 *   pending                  → "Cancel request"
 *   member                   → "Joined ✓" + dropdown with "Leave Circle"
 *   restricted               → "Restricted" (disabled)
 */
function MembershipButton({
  community,
  isJoining,
  isLeaving,
  isCancelling,
  onJoin,
  onLeave,
  onCancelRequest,
}: {
  community: { id: string; name: string; privacy?: string; joinStatus?: string };
  isJoining: boolean;
  isLeaving: boolean;
  isCancelling: boolean;
  onJoin: () => void;
  onLeave: () => void;
  onCancelRequest: () => void;
}) {
  const status = community.joinStatus ?? "not_member";
  const privacy = community.privacy ?? "public";
  const busy = isJoining || isLeaving || isCancelling;

  // Stop propagation so clicking the button doesn't open the detail sheet.
  const stop = (e: React.MouseEvent | React.KeyboardEvent) => e.stopPropagation();

  if (status === "member") {
    return (
      <div className="flex gap-1">
        <Button
          variant="secondary"
          size="sm"
          className="flex-1 rounded-full"
          disabled={busy}
          onClick={stop}
        >
          Joined ✓
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="rounded-full text-muted-foreground hover:text-destructive text-xs px-2"
          disabled={busy || isLeaving}
          onClick={(e) => {
            stop(e);
            onLeave();
          }}
          title="Leave circle"
        >
          {isLeaving ? <Loader2 className="w-3 h-3 animate-spin" /> : "Leave"}
        </Button>
      </div>
    );
  }

  if (status === "pending") {
    return (
      <Button
        variant="outline"
        size="sm"
        className="w-full rounded-full"
        disabled={busy || isCancelling}
        onClick={(e) => {
          stop(e);
          onCancelRequest();
        }}
      >
        {isCancelling ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
        Cancel request
      </Button>
    );
  }

  if (status === "restricted") {
    return (
      <Button variant="outline" size="sm" className="w-full rounded-full" disabled>
        Restricted
      </Button>
    );
  }

  // not_member
  if (privacy === "private") {
    return (
      <Button variant="outline" size="sm" className="w-full rounded-full" disabled>
        Invite-only
      </Button>
    );
  }

  if (privacy === "restricted") {
    return (
      <Button
        variant="default"
        size="sm"
        className="w-full rounded-full"
        disabled={busy || isJoining}
        onClick={(e) => {
          stop(e);
          onJoin();
        }}
      >
        {isJoining ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
        Request to join
      </Button>
    );
  }

  return (
    <Button
      variant="default"
      size="sm"
      className="w-full rounded-full"
      disabled={busy || isJoining}
      onClick={(e) => {
        stop(e);
        onJoin();
      }}
    >
      {isJoining ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
      Join
    </Button>
  );
}

export function CommunityPage() {
  const routeSearch = useSearch();
  const {
    communities,
    joinCommunity,
    leaveCommunity,
    cancelJoinRequest,
    isJoining,
    isLeaving,
    isCancelling,
  } = useCommunities();
  const { checkins, addCheckin } = useCheckins();
  const { toast } = useToast();
  // Phase 2: real user identity.
  const { user } = useAuth();
  const currentUserId = userIdOr(user);
  const currentDisplayName = displayNameOr(user);

  const routeParams = new URLSearchParams(
    routeSearch.startsWith("?") ? routeSearch.slice(1) : routeSearch,
  );
  const routeQuery = routeParams.get("q") ?? "";
  const [searchDraft, setSearchDraft] = useState<{ routeSearch: string; value: string } | null>(
    null,
  );
  const search = searchDraft?.routeSearch === routeSearch ? searchDraft.value : routeQuery;
  const setSearch = (value: string) => setSearchDraft({ routeSearch, value });
  // Phase 4: dismissible nudge prompting stewards/members to set a mission
  // on Rooms created before the charter field existed. Local-only state.
  const [missionNudgeDismissed, setMissionNudgeDismissed] = useState(false);

  // A copied Circle link is `/community?circle=<id>`; opening it selects that
  // Circle straight away instead of dropping the reader on the list.
  const [selectedCommunity, setSelectedCommunity] = useState<string | null>(() =>
    routeParams.get("circle"),
  );
  const [checkinMessage, setCheckinMessage] = useState("");
  const [moodScore, setMoodScore] = useState<number>(0);
  // Phase 7: Library entry composer state (curators/stewards promote Deposits).
  const [libraryTitle, setLibraryTitle] = useState("");
  const [librarySummary, setLibrarySummary] = useState("");
  const [libraryDissent, setLibraryDissent] = useState("");
  const [libraryDepositIds, setLibraryDepositIds] = useState("");

  const filtered = communities.filter(
    (c) =>
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      c.description.toLowerCase().includes(search.toLowerCase()),
  );

  const getIcon = (iconName?: string) => {
    switch (iconName) {
      case "shield":
        return <Shield className="w-6 h-6" />;
      case "stethoscope":
        return <Stethoscope className="w-6 h-6" />;
      case "gamepad":
        return <Gamepad2 className="w-6 h-6" />;
      case "book":
        return <BookOpen className="w-6 h-6" />;
      default:
        return <Users className="w-6 h-6" />;
    }
  };

  const handleGlobalCheckIn = async () => {
    if (!moodScore) {
      toast({ title: "Error", description: "Please select a mood", variant: "destructive" });
      return;
    }

    try {
      await addCheckin({
        id: crypto.randomUUID(),
        circleId: "global",
        userId: currentUserId,
        message: checkinMessage,
        moodScore,
        createdAt: Date.now(),
      });

      toast({ title: "Checked in!", description: "Points are temporarily paused." });
      setCheckinMessage("");
      setMoodScore(0);
    } catch (error) {
      toast({
        title: "Check-in failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleCircleCheckIn = async (circleId: string) => {
    if (!moodScore) {
      toast({ title: "Error", description: "Please select a mood", variant: "destructive" });
      return;
    }

    try {
      await addCheckin({
        id: crypto.randomUUID(),
        circleId,
        userId: currentUserId,
        message: checkinMessage,
        moodScore,
        createdAt: Date.now(),
      });

      toast({ title: "Checked in to Circle!", description: "Points are temporarily paused." });
      setCheckinMessage("");
      setMoodScore(0);
    } catch (error) {
      toast({
        title: "Check-in failed",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    }
  };

  const todayStr = new Date().toLocaleDateString();
  const todaysGlobalCheckins = checkins.filter(
    (c) =>
      c.circleId === "global" &&
      c.userId === currentUserId &&
      new Date(c.createdAt).toLocaleDateString() === todayStr,
  ).length;

  const activeComm = communities.find((c) => c.id === selectedCommunity);

  /** Copied links land on `/community?circle=<id>`, which this page re-opens. */
  const circleLink = (circleId: string) =>
    typeof window === "undefined"
      ? `/community?circle=${encodeURIComponent(circleId)}`
      : `${window.location.origin}/community?circle=${encodeURIComponent(circleId)}`;

  const copyCircleLink = async (community: { id: string; name: string }) => {
    const url = circleLink(community.id);
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied", description: `Open ${community.name} with this address.` });
    } catch {
      toast({
        title: "Couldn't copy the link",
        description: url,
        variant: "destructive",
      });
    }
  };

  const handleLeaveCircle = (community: { id: string; name: string }) => {
    void leaveCommunity(community.id)
      .then(() => {
        setSelectedCommunity(null);
        toast({
          title: "Left Circle",
          description: `You left ${community.name}. Your posts are preserved.`,
        });
      })
      .catch((e) =>
        toast({
          title: "Couldn't leave",
          description: e instanceof Error ? e.message : "Try again.",
          variant: "destructive",
        }),
      );
  };
  // Phase 7: this Room's curated Library entries (versioned synthesis).
  const { entries: libraryEntries, addLibraryEntry } = useRoomLibrary(activeComm?.id);
  const commCheckins = checkins
    .filter((c) => c.circleId === selectedCommunity)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 5);

  const moodEmojis = [
    { score: 1, emoji: "😴" },
    { score: 2, emoji: "😐" },
    { score: 3, emoji: "🙂" },
    { score: 4, emoji: "😊" },
    { score: 5, emoji: "🚀" },
  ];

  return (
    <div className="p-6 md:p-10 max-w-6xl mx-auto space-y-8">
      <div
        role="status"
        className="rounded-xl border border-border/50 bg-muted/30 px-4 py-3 text-sm text-muted-foreground"
      >
        Circles, membership changes, check-ins and requests are stored on this device only. Other
        members cannot see them until server-side Circle services are enabled.
      </div>
      <Tabs defaultValue="connections" className="w-full">
        <TabsList
          aria-label="Circle sections"
          className="mb-6 grid w-full grid-cols-2 md:grid-cols-3 max-w-2xl mx-auto"
        >
          <TabsTrigger value="civilization" className="gap-2">
            <Users className="w-4 h-4" /> Civilization
          </TabsTrigger>
          <TabsTrigger value="connections" className="gap-2 hidden md:flex">
            <Network className="w-4 h-4" /> Purpose-Based
          </TabsTrigger>
          <TabsTrigger value="connections" className="gap-2 md:hidden">
            <Network className="w-4 h-4" /> Purpose
          </TabsTrigger>
          <TabsTrigger value="leaderboard" className="gap-2">
            <Award className="w-4 h-4" /> Leaderboard
          </TabsTrigger>
        </TabsList>

        <TabsContent value="civilization" className="space-y-8 mt-0">
          {/* Daily Check-In Section */}
          <Card className="bg-gradient-to-r from-card to-card/50 border-primary/20 shadow-sm">
            <CardContent className="pt-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="flex-1 space-y-4">
                  <div>
                    <h2 className="text-xl font-bold flex items-center gap-2">
                      <Activity className="w-5 h-5 text-primary" />
                      How's your momentum today?
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Record a personal check-in. Point rewards and streak updates are paused.
                    </p>
                  </div>

                  <div className="flex gap-2">
                    {moodEmojis.map((m) => (
                      <button
                        key={m.score}
                        onClick={() => setMoodScore(m.score)}
                        className={`text-3xl transition-transform hover:scale-110 p-2 rounded-full ${moodScore === m.score ? "bg-primary/20 scale-110" : "grayscale hover:grayscale-0"}`}
                      >
                        {m.emoji}
                      </button>
                    ))}
                  </div>

                  <div className="flex gap-3">
                    <Input
                      placeholder="What are you focusing on today?"
                      value={checkinMessage}
                      onChange={(e) => setCheckinMessage(e.target.value)}
                      className="max-w-md"
                    />
                    <Button onClick={handleGlobalCheckIn}>Contribute</Button>
                  </div>
                </div>

                <div className="bg-background/50 rounded-[16px] p-4 min-w-[200px] border flex flex-col items-center justify-center text-center">
                  <Flame className="w-8 h-8 text-orange-500 mb-2" />
                  <div className="text-2xl font-bold">
                    {todaysGlobalCheckins > 0 ? "Done!" : "Pending"}
                  </div>
                  <div className="text-sm text-muted-foreground">Today's Contribution</div>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Circles</h1>
              <p className="text-muted-foreground mt-1">
                Join specialized domains, track shared goals, and collaborate.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative w-full md:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Search civilization..."
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <CreateCircleDialog />
            </div>
          </div>

          {!missionNudgeDismissed &&
            filtered.some((c) => c.joinStatus === "member" && !c.charter?.mission) && (
              <div className="flex items-center justify-between gap-4 rounded-[16px] border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  Some of your Circles don't have a mission yet. Set one to give members a clear
                  charter.
                </p>
                <Button variant="ghost" size="sm" onClick={() => setMissionNudgeDismissed(true)}>
                  Dismiss
                </Button>
              </div>
            )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((community) => {
              const count = checkins.filter((c) => c.circleId === community.id).length;
              const latest = checkins
                .filter((c) => c.circleId === community.id)
                .sort((a, b) => b.createdAt - a.createdAt)[0];

              return (
                <Card
                  key={community.id}
                  className="hover:border-primary/50 transition-colors cursor-pointer group flex flex-col h-full overflow-hidden"
                  onClick={() => {
                    setSelectedCommunity(community.id);
                    setCheckinMessage("");
                    setMoodScore(0);
                  }}
                >
                  {/* Group-card grammar: cover strip, overlapping Circle avatar, name,
                      then privacy · member count · your membership state. */}
                  <div
                    className="relative h-20 w-full bg-gradient-to-r from-primary/25 via-primary/10 to-transparent bg-cover bg-center"
                    style={
                      community.coverImage || community.image
                        ? { backgroundImage: `url(${community.coverImage ?? community.image})` }
                        : undefined
                    }
                    aria-hidden="true"
                  >
                    {community.active && (
                      <Badge
                        variant="secondary"
                        className="absolute right-2 top-2 flex items-center gap-1 bg-green-500/10 text-green-500 hover:bg-green-500/20"
                      >
                        <Activity className="w-3 h-3" /> Active
                      </Badge>
                    )}
                    <div className="absolute -bottom-5 left-4 flex h-12 w-12 items-center justify-center rounded-full border-4 border-card bg-card text-primary shadow-sm">
                      {getIcon(community.icon)}
                    </div>
                  </div>
                  <CardHeader className="pt-7">
                    <CardTitle className="text-lg">{community.name}</CardTitle>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        {community.privacy === "restricted"
                          ? "Approval required"
                          : community.privacy === "private"
                            ? "Invite-only"
                            : "Public Circle"}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{community.memberCount.toLocaleString()} members</span>
                      {community.joinStatus === "member" && (
                        <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600">
                          Joined
                        </span>
                      )}
                      {community.joinStatus === "pending" && (
                        <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600">
                          Pending
                        </span>
                      )}
                    </div>
                    <CardDescription className="line-clamp-2">
                      {community.charter?.mission || community.description}
                    </CardDescription>
                    {community.tags && community.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-2">
                        {community.tags.slice(0, 4).map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-muted/60 text-muted-foreground"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </CardHeader>
                  <div className="flex-grow"></div>
                  <CardContent className="pb-4">
                    {/* B/C/D: Membership-state-aware primary action */}
                    <MembershipButton
                      community={community}
                      isJoining={isJoining}
                      isLeaving={isLeaving}
                      isCancelling={isCancelling}
                      onJoin={() =>
                        void joinCommunity(community.id)
                          .then(() => {
                            toast({
                              title:
                                community.privacy === "restricted" ? "Request sent" : "Joined!",
                              description:
                                community.privacy === "restricted"
                                  ? `Your request to join ${community.name} is pending approval.`
                                  : `You joined ${community.name}.`,
                            });
                          })
                          .catch((e) =>
                            toast({
                              title: "Couldn't join",
                              description: e instanceof Error ? e.message : "Try again.",
                              variant: "destructive",
                            }),
                          )
                      }
                      onLeave={() =>
                        void leaveCommunity(community.id)
                          .then(() => {
                            toast({
                              title: "Left Circle",
                              description: `You left ${community.name}. Your posts are preserved.`,
                            });
                          })
                          .catch((e) =>
                            toast({
                              title: "Couldn't leave",
                              description: e instanceof Error ? e.message : "Try again.",
                              variant: "destructive",
                            }),
                          )
                      }
                      onCancelRequest={() =>
                        void cancelJoinRequest(community.id)
                          .then(() => {
                            toast({
                              title: "Request cancelled",
                              description: `Your join request for ${community.name} was withdrawn.`,
                            });
                          })
                          .catch((e) =>
                            toast({
                              title: "Couldn't cancel request",
                              description: e instanceof Error ? e.message : "Try again.",
                              variant: "destructive",
                            }),
                          )
                      }
                    />
                    <div className="flex items-center text-sm text-muted-foreground font-medium mt-3">
                      <Users className="w-4 h-4 mr-2" />
                      {community.memberCount.toLocaleString()} members
                      {community.privacy && community.privacy !== "public" && (
                        <span className="ml-2 text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600">
                          {community.privacy === "restricted" ? "Approval required" : "Invite-only"}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground border-t mt-4 pt-4 border-t-border bg-muted/20 -mx-6 px-6 -mb-4 pb-4">
                      <div className="flex items-center">
                        <MessageCircle className="w-3 h-3 mr-1" />
                        {count} contributions
                      </div>
                      {latest && (
                        <div>Active {new Date(latest.createdAt).toLocaleDateString()}</div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* B: Joined circles quick-access section */}
          {communities.some((c) => c.joinStatus === "member") && (
            <div className="mt-8">
              <h3 className="text-lg font-bold mb-3">Your Circles</h3>
              {/* One pill per Circle: the name opens it, a separate labelled
                  button leaves it. Nested buttons were invalid markup before. */}
              <div className="flex gap-2 flex-wrap">
                {communities
                  .filter((c) => c.joinStatus === "member")
                  .map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center gap-1 rounded-full border bg-background py-1 pl-3 pr-1"
                    >
                      <button
                        type="button"
                        className="text-sm font-medium"
                        onClick={() => setSelectedCommunity(c.id)}
                      >
                        {c.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Leave ${c.name}`}
                        className="rounded-full p-1 text-muted-foreground hover:text-destructive"
                        onClick={() => handleLeaveCircle(c)}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {filtered.length === 0 && (
            <div className="text-center py-12 text-muted-foreground border border-dashed rounded-[16px]">
              <p>No nodes found matching your search.</p>
            </div>
          )}
        </TabsContent>

        <TabsContent value="connections" className="mt-0">
          <div
            className="max-w-2xl mx-auto rounded-2xl border border-dashed p-8 text-center space-y-3"
            role="status"
          >
            <Network className="w-10 h-10 mx-auto text-muted-foreground" />
            <h2 className="text-xl font-semibold">People discovery is not connected</h2>
            <p className="text-sm text-muted-foreground">
              Live profile search, verified compatibility signals, invitations and cross-account
              messaging are unavailable. This screen will not invent sample people or match
              percentages.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="leaderboard" className="mt-0">
          <div
            className="max-w-2xl mx-auto rounded-2xl border border-dashed p-8 text-center space-y-3"
            role="status"
          >
            <Award className="w-10 h-10 mx-auto text-muted-foreground" />
            <h2 className="text-xl font-semibold">Leaderboard unavailable</h2>
            <p className="text-sm text-muted-foreground">
              There is no server-authoritative contribution ledger or verified ranking service yet.
              Points and rankings are paused, so no sample standings are displayed.
            </p>
          </div>
        </TabsContent>
      </Tabs>

      {/* Community Detail Sidebar */}
      <Sheet open={!!activeComm} onOpenChange={(open) => !open && setSelectedCommunity(null)}>
        <SheetContent className="sm:max-w-md w-full overflow-y-auto">
          {activeComm && (
            <>
              {/* Group-page header: cover strip, Circle avatar, name, privacy and
                  member count, then the same role/visibility labels as before.
                  Reference layout grammar in MindSpool's own palette. */}
              <SheetHeader className="mb-6 p-0 space-y-0 text-left">
                <div
                  className="h-24 w-full rounded-t-lg bg-gradient-to-r from-primary/25 via-primary/10 to-transparent bg-cover bg-center"
                  style={
                    activeComm.coverImage || activeComm.image
                      ? { backgroundImage: `url(${activeComm.coverImage ?? activeComm.image})` }
                      : undefined
                  }
                  aria-hidden="true"
                />
                <div className="-mt-7 px-1 space-y-2">
                  <div className="flex items-end justify-between gap-3">
                    <div className="flex h-14 w-14 items-center justify-center rounded-full border-4 border-background bg-primary/10 text-primary">
                      {getIcon(activeComm.icon)}
                    </div>
                    {activeComm.memberNames && activeComm.memberNames.length > 0 && (
                      <div className="flex items-center" aria-label="Members in this Circle">
                        {activeComm.memberNames.slice(0, 4).map((name, index) => (
                          <span
                            key={`${name}-${index}`}
                            title={name}
                            className="-ml-2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-semibold text-muted-foreground first:ml-0"
                          >
                            {memberInitials(name)}
                          </span>
                        ))}
                        {activeComm.memberCount > (activeComm.memberNames?.length ?? 0) && (
                          <span className="-ml-2 flex h-7 items-center rounded-full border-2 border-background bg-muted px-1.5 text-[10px] font-semibold text-muted-foreground">
                            +{activeComm.memberCount - (activeComm.memberNames?.length ?? 0)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <SheetTitle className="text-2xl">{activeComm.name}</SheetTitle>
                  <SheetDescription className="flex items-center gap-2 flex-wrap">
                    <span className="flex items-center gap-1">
                      <Users className="w-3 h-3" /> {activeComm.memberCount.toLocaleString()}{" "}
                      members
                    </span>
                    {activeComm.privacy && activeComm.privacy !== "public" && (
                      <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600">
                        {activeComm.privacy === "restricted" ? "Approval required" : "Invite-only"}
                      </span>
                    )}
                    {activeComm.joinStatus === "member" && (
                      <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600">
                        Member
                      </span>
                    )}
                    {activeComm.joinStatus === "pending" && (
                      <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600">
                        Pending
                      </span>
                    )}
                    {(() => {
                      const roomRole = getRoomRole(activeComm);
                      if (!roomRole) return null;
                      const presentation = rolePresentation(roomRole);
                      return (
                        <span
                          className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full ${presentation.chipClass}`}
                        >
                          {presentation.label}
                        </span>
                      );
                    })()}
                    {(() => {
                      const visibility = getRoomVisibility(activeComm);
                      if (visibility === "open") return null;
                      return (
                        <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
                          {visibility === "gated" ? "Gated" : "Sealed"}
                        </span>
                      );
                    })()}
                  </SheetDescription>
                </div>
              </SheetHeader>

              <div className="space-y-6">
                <CircleOverflowMenu
                  key={activeComm.id}
                  circleId={activeComm.id}
                  isMember={activeComm.joinStatus === "member"}
                  onCopyLink={() => void copyCircleLink(activeComm)}
                  onLeave={() => handleLeaveCircle(activeComm)}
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
                {/* Phase 2: Room charter (read-only). Mission first, scope
                    second; old circles fall back to description. */}
                {activeComm.charter?.mission ? (
                  <div className="space-y-2">
                    <div className="text-sm font-medium">{activeComm.charter.mission}</div>
                    {activeComm.charter.scope && (
                      <div className="text-sm text-muted-foreground">
                        {activeComm.charter.scope}
                      </div>
                    )}
                    {activeComm.description &&
                      activeComm.description !== activeComm.charter.scope && (
                        <div className="text-sm text-muted-foreground">
                          {activeComm.description}
                        </div>
                      )}
                  </div>
                ) : (
                  <div className="text-sm">{activeComm.description}</div>
                )}
                {/* A: Tags in detail view */}
                {activeComm.tags && activeComm.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeComm.tags.map((tag) => (
                      <span
                        key={tag}
                        className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted/60 text-muted-foreground"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
                {/* B: Membership action in detail view */}
                <div className="pb-2">
                  <MembershipButton
                    community={activeComm}
                    isJoining={isJoining}
                    isLeaving={isLeaving}
                    isCancelling={isCancelling}
                    onJoin={() =>
                      void joinCommunity(activeComm.id)
                        .then(() => {
                          toast({
                            title: activeComm.privacy === "restricted" ? "Request sent" : "Joined!",
                            description:
                              activeComm.privacy === "restricted"
                                ? `Your request to join ${activeComm.name} is pending approval.`
                                : `You joined ${activeComm.name}.`,
                          });
                        })
                        .catch((e) =>
                          toast({
                            title: "Couldn't join",
                            description: e instanceof Error ? e.message : "Try again.",
                            variant: "destructive",
                          }),
                        )
                    }
                    onLeave={() =>
                      void leaveCommunity(activeComm.id)
                        .then(() => {
                          toast({
                            title: "Left Circle",
                            description: `You left ${activeComm.name}. Your posts are preserved.`,
                          });
                        })
                        .catch((e) =>
                          toast({
                            title: "Couldn't leave",
                            description: e instanceof Error ? e.message : "Try again.",
                            variant: "destructive",
                          }),
                        )
                    }
                    onCancelRequest={() =>
                      void cancelJoinRequest(activeComm.id)
                        .then(() => {
                          toast({
                            title: "Request cancelled",
                            description: `Your join request for ${activeComm.name} was withdrawn.`,
                          });
                        })
                        .catch((e) =>
                          toast({
                            title: "Couldn't cancel request",
                            description: e instanceof Error ? e.message : "Try again.",
                            variant: "destructive",
                          }),
                        )
                    }
                  />
                </div>
                <CircleRootAdmin communityId={activeComm.id} communityName={activeComm.name} />
                {/* E: Participation is gated on membership — non-members can read but not post.
                    Phase 5: Observers (a stored role) are members but read-only. */}
                {activeComm.joinStatus !== "member" && (
                  <div className="bg-muted/30 border border-border/50 rounded-[16px] p-4 text-center">
                    <p className="text-sm text-muted-foreground">
                      {activeComm.joinStatus === "pending"
                        ? "Your join request is pending approval. You can browse but can't post yet."
                        : `Join this Circle to participate in discussions and check-ins.`}
                    </p>
                  </div>
                )}
                {activeComm.joinStatus === "member" && getRoomRole(activeComm) === "observer" && (
                  <div className="bg-muted/30 border border-border/50 rounded-[16px] p-4 text-center">
                    <p className="text-sm text-muted-foreground">
                      You are an Observer in this Circle — read-only access. Check-ins and posts are
                      hidden.
                    </p>
                  </div>
                )}
                {activeComm.joinStatus === "member" && getRoomRole(activeComm) !== "observer" && (
                  <>
                    <div className="rounded-xl border border-dashed p-4" role="status">
                      <h4 className="font-semibold">Ask the Circle relay is unavailable</h4>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Questions cannot yet be delivered to members or matched against shared
                        Circle resources. No simulated route or match will be shown.
                      </p>
                    </div>

                    <div className="space-y-4">
                      <h4 className="font-semibold flex items-center gap-2 border-b pb-2">
                        <Activity className="w-4 h-4" /> Check In
                      </h4>

                      <div className="flex justify-center gap-3 mb-4">
                        {moodEmojis.map((m) => (
                          <button
                            key={m.score}
                            onClick={() => setMoodScore(m.score)}
                            className={`text-2xl transition-transform hover:scale-110 p-2 rounded-full ${moodScore === m.score ? "bg-primary/20 scale-110" : "grayscale hover:grayscale-0"}`}
                          >
                            {m.emoji}
                          </button>
                        ))}
                      </div>
                      <Input
                        placeholder="Update your Circle on your progress..."
                        value={checkinMessage}
                        onChange={(e) => setCheckinMessage(e.target.value)}
                      />
                      <Button className="w-full" onClick={() => handleCircleCheckIn(activeComm.id)}>
                        Post Check-In
                      </Button>
                    </div>
                  </>
                )}{" "}
                {/* end member-only participation */}
                <div className="space-y-4 mt-8">
                  <h4 className="font-semibold flex items-center gap-2 border-b pb-2">
                    <MessageCircle className="w-4 h-4" /> Recent Activity
                  </h4>

                  {commCheckins.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No check-ins yet. Be the first!
                    </p>
                  ) : (
                    <div className="space-y-4">
                      {/* Task 15: render check-ins with the SAME PostCard format
                          as the main feed. Each check-in is converted to a Post
                          object so it gets the same card structure, reactions,
                          comments, share menu, etc. as feed posts. */}
                      {commCheckins.map((c) => {
                        const moodEmoji =
                          moodEmojis.find((m) => m.score === c.moodScore)?.emoji || "😐";
                        const post: Post = {
                          id: `checkin-${c.id}`,
                          userId: c.userId,
                          topicId: c.circleId || "community",
                          content: `${moodEmoji} ${c.message || "Checked in"}`,
                          postType: "post",
                          reactions: { repost: 0 },
                          commentCount: c.replies?.length || 0,
                          repostCount: 0,
                          createdAt: c.createdAt,
                          authorName: c.userId === currentUserId ? currentDisplayName : c.userId,
                          communityId: c.circleId,
                          communityName: communities.find((cm) => cm.id === c.circleId)?.name,
                        };
                        return (
                          <PostCard
                            key={c.id}
                            post={post}
                            onReact={() => {
                              /* Voting is unavailable for check-ins too. */
                            }}
                            authorName={post.authorName}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
                {/* Phase 7: Room Library — curated, versioned synthesis.
                    Listed for everyone; only Curators/Stewards can add. */}
                {!ROOM_LIBRARY_ENABLED ? (
                  <p className="mt-8 text-sm text-muted-foreground" role="status">
                    Circle library is paused while access and ownership are verified. Existing
                    entries remain on this device.
                  </p>
                ) : (
                  <div className="space-y-4 mt-8">
                    <h4 className="font-semibold flex items-center gap-2 border-b pb-2">
                      <BookOpen className="w-4 h-4" /> Library
                    </h4>

                    {libraryEntries.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-4">
                        No synthesis entries yet. Curators promote Deposits here.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {libraryEntries.map((entry) => (
                          <div
                            key={entry.id}
                            className="p-3 border rounded-[16px] bg-card space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium">{entry.title}</span>
                              <span className="text-[10px] uppercase px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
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
                                ? `Signed by steward · `
                                : `Pending steward sign-off · `}
                              {entry.curatedBy ? `Curated by ${entry.curatedBy}` : "Unsigned"}
                              {entry.superseded ? " · superseded" : ""}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Add-entry form — gated on Curator/Steward (Observer read-only). */}
                    {(getRoomRole(activeComm) === "curator" ||
                      getRoomRole(activeComm) === "steward") && (
                      <div className="p-3 border rounded-[16px] bg-muted/20 space-y-2">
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
                              const now = Date.now();
                              const role = getRoomRole(activeComm);
                              await addLibraryEntry({
                                id: crypto.randomUUID(),
                                roomId: activeComm.id,
                                depositIds: libraryDepositIds
                                  .split(",")
                                  .map((s) => s.trim())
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
                              toast({
                                title: "Library entry added",
                                description:
                                  role === "steward"
                                    ? "Signed off by steward."
                                    : "Awaiting steward sign-off.",
                              });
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
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
