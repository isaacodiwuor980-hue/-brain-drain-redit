import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useCommunities } from "@/hooks/use-communities";
import { useCheckins } from "@/hooks/use-circle-data";
import { useKnowledgeCatalogue } from "@/hooks/use-knowledge-catalogue";
import { useAuth } from "@/components/auth/AuthContext";
import { userIdOr } from "@/lib/user-data";
import { safeStorage } from "@/lib/safe-storage";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
  X,
  BrainCircuit,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { CreateCircleDialog } from "@/components/community/CreateCircleDialog";
import { MembershipButton } from "@/components/community/MembershipButton";
import { safeCssImageUrl } from "@/lib/safe-href";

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

  const routeParams = new URLSearchParams(
    routeSearch.startsWith("?") ? routeSearch.slice(1) : routeSearch,
  );
  const routeQuery = routeParams.get("q") ?? "";
  const [legacyTopicFilter] = useState<string>(() => {
    try {
      return safeStorage.getSession("mindspool-legacy-topic-filter") ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    if (legacyTopicFilter) {
      safeStorage.removeSession("mindspool-legacy-topic-filter");
    }
  }, [legacyTopicFilter]);
  const [searchDraft, setSearchDraft] = useState<{ routeSearch: string; value: string } | null>(
    null,
  );
  const baseSearch = searchDraft?.routeSearch === routeSearch ? searchDraft.value : routeQuery;
  const search = searchDraft === null && !routeQuery ? legacyTopicFilter : baseSearch;
  const setSearch = (value: string) => setSearchDraft({ routeSearch, value });
  const { knowledgeAreas, brainsForKeywords } = useKnowledgeCatalogue(communities);
  // Phase 4: dismissible nudge prompting stewards/members to set a mission
  // on Rooms created before the charter field existed. Local-only state.
  const [missionNudgeDismissed, setMissionNudgeDismissed] = useState(false);

  const [checkinMessage, setCheckinMessage] = useState("");
  const [moodScore, setMoodScore] = useState<number>(0);
  const [isCheckingIn, setIsCheckingIn] = useState(false);

  // Older Circle links carried `?circle=<id>`; forward them to the Circle page so
  // every copied address resolves to the same surface.
  const [, setLocation] = useLocation();
  const deepLinkedCircle = routeParams.get("circle");
  useEffect(() => {
    if (deepLinkedCircle) setLocation(`/circles/${encodeURIComponent(deepLinkedCircle)}`);
  }, [deepLinkedCircle, setLocation]);

  const normalizedSearch = search.trim().toLowerCase().replace(/^#+/, "");
  const filtered = communities.filter(
    (c) =>
      !normalizedSearch ||
      c.name.toLowerCase().includes(normalizedSearch) ||
      c.description.toLowerCase().includes(normalizedSearch) ||
      (c.category && c.category.toLowerCase().includes(normalizedSearch)) ||
      (c.tags && c.tags.some((t) => t.toLowerCase().replace(/^#+/, "").includes(normalizedSearch))),
  );
  const relatedBrains = normalizedSearch ? brainsForKeywords([normalizedSearch]) : [];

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
    if (isCheckingIn) return;
    if (!moodScore) {
      toast({ title: "Error", description: "Please select a mood", variant: "destructive" });
      return;
    }

    setIsCheckingIn(true);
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
    } finally {
      setIsCheckingIn(false);
    }
  };

  const todayStr = new Date().toLocaleDateString();
  const todaysGlobalCheckins = checkins.filter(
    (c) =>
      c.circleId === "global" &&
      c.userId === currentUserId &&
      new Date(c.createdAt).toLocaleDateString() === todayStr,
  ).length;

  const openCircle = (circleId: string) => setLocation(`/circles/${encodeURIComponent(circleId)}`);

  const handleLeaveCircle = (community: { id: string; name: string }) => {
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
      );
  };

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
      {/* Opening the Circles destination must land on the Circles themselves.
          The old default was "connections", so every visitor arrived on the
          "People discovery is not connected" panel. */}
      <Tabs defaultValue="civilization" className="w-full">
        <TabsList
          aria-label="Circle sections"
          className="mb-6 grid w-full grid-cols-2 md:grid-cols-3 max-w-2xl mx-auto"
        >
          <TabsTrigger value="civilization" className="gap-2">
            <Users className="w-4 h-4" /> Civilization
          </TabsTrigger>
          <TabsTrigger value="connections" className="gap-2">
            <Network className="w-4 h-4" />
            <span className="hidden md:inline">Purpose-Based</span>
            <span className="md:hidden">Purpose</span>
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
                        type="button"
                        aria-label={`Mood ${m.score}`}
                        aria-pressed={moodScore === m.score}
                        onClick={() => setMoodScore(m.score)}
                        className={`text-3xl transition-transform hover:scale-110 p-2 rounded-full ${moodScore === m.score ? "bg-primary/20 scale-110" : "grayscale hover:grayscale-0"}`}
                      >
                        {m.emoji}
                      </button>
                    ))}
                  </div>

                  <form
                    className="flex gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleGlobalCheckIn();
                    }}
                  >
                    <Input
                      placeholder="What are you focusing on today?"
                      value={checkinMessage}
                      onChange={(e) => setCheckinMessage(e.target.value)}
                      className="max-w-md"
                    />
                    <Button type="submit" disabled={isCheckingIn} aria-busy={isCheckingIn || undefined}>
                      {isCheckingIn ? "Contributing…" : "Contribute"}
                    </Button>
                  </form>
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

          {knowledgeAreas.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mr-1">
                Focus areas:
              </span>
              {knowledgeAreas.slice(0, 10).map((area) => {
                const active = normalizedSearch === area.key;
                return (
                  <button
                    key={area.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSearch(active ? "" : area.tag)}
                    className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors border ${
                      active
                        ? "border-primary bg-primary/15 text-primary font-semibold"
                        : "border-border/50 bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    <span>#{area.tag}</span>
                  </button>
                );
              })}
              {normalizedSearch && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="text-xs text-muted-foreground hover:text-foreground underline ml-1"
                >
                  Clear filter
                </button>
              )}
            </div>
          )}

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
              const safeCoverUrl = safeCssImageUrl(community.coverImage ?? community.image);

              return (
                <Card
                  key={community.id}
                  className="hover:border-primary/50 transition-colors cursor-pointer group flex flex-col h-full overflow-hidden"
                  onClick={() => openCircle(community.id)}
                >
                  {/* Group-card grammar: cover strip, overlapping Circle avatar, name,
                      then privacy · member count · your membership state. */}
                  <div
                    className="relative h-20 w-full bg-gradient-to-r from-primary/25 via-primary/10 to-transparent bg-cover bg-center"
                    style={
                      safeCoverUrl
                        ? { backgroundImage: `url("${safeCoverUrl}")` }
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
                    <CardTitle className="text-lg">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCircle(community.id);
                        }}
                        className="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      >
                        {community.name}
                      </button>
                    </CardTitle>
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
                          <button
                            key={tag}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSearch(tag);
                            }}
                            className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    )}
                  </CardHeader>
                  <div className="flex-grow"></div>
                  <CardContent className="pb-4">
                    {/* B/C/D: Membership-state-aware primary action */}
                    <div onClick={(e) => e.stopPropagation()}>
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
                    </div>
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
                        onClick={() => openCircle(c.id)}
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

          {relatedBrains.length > 0 && (
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold flex items-center gap-2">
                  <BrainCircuit className="w-4 h-4 text-primary" />
                  Related Brains in your Library
                </h3>
                <Button variant="link" size="sm" onClick={() => setLocation("/library")} className="h-auto p-0 text-xs">
                  Open Brain Library
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {relatedBrains.slice(0, 6).map((brain) => (
                  <button
                    key={brain.id}
                    type="button"
                    onClick={() => setLocation(`/library?brainId=${encodeURIComponent(brain.id)}`)}
                    className="text-left rounded-2xl border border-border/50 bg-card/50 hover:border-primary/40 hover:bg-muted/20 p-4 transition-colors space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-primary px-2 py-0.5 rounded-full bg-primary/10">
                        {brain.category}
                      </span>
                    </div>
                    <p className="text-sm font-bold text-foreground truncate">{brain.title}</p>
                    <p className="text-xs text-muted-foreground line-clamp-2">{brain.description}</p>
                  </button>
                ))}
              </div>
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
    </div>
  );
}
