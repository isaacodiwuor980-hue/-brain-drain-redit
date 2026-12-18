import { useEffect, useState, type ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Award,
  Check,
  ClipboardCheck,
  Info,
  LayoutGrid,
  Settings,
  Shield,
  Tag,
  Users,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useCommunities } from "@/hooks/use-communities";
import type { SharedCircleMember } from "@/lib/api/communities";
import {
  CURATED_CIRCLE_TAGS,
  editableCirclePrivacies,
  type EditableCirclePrivacy,
  MAX_CIRCLE_TAGS,
  circleAdminTabs,
  circleRole,
  privacyExplanation,
  reviewQueue,
  toggleCircleTag,
  type CircleAdminTabId,
} from "@/lib/circle-admin";

interface Props {
  communityId: string;
  communityName: string;
}

const TAB_ICONS: Record<CircleAdminTabId, ReactNode> = {
  info: <Info className="w-4 h-4" />,
  settings: <Settings className="w-4 h-4" />,
  roles: <Users className="w-4 h-4" />,
  review: <ClipboardCheck className="w-4 h-4" />,
  tags: <Tag className="w-4 h-4" />,
  badges: <Award className="w-4 h-4" />,
  features: <LayoutGrid className="w-4 h-4" />,
};

/**
 * Circle admin workspace (Phase 4).
 *
 * Restructured to the reference group IA — Circle info, Settings, Roles, Review
 * queue, Tags, Badges, Add features — while staying honest about this product's
 * surface area: tabs exist only for the roles that can use them, and anything
 * without a verified server path says so instead of showing dead controls.
 */
export function CircleRootAdmin({ communityId, communityName }: Props) {
  const [open, setOpen] = useState(false);
  const [activeTabState, setActiveTabState] = useState<CircleAdminTabId>("info");
  const { toast } = useToast();
  const {
    communities,
    updateCharter,
    updateCircleDetails,
    updateCircleTags,
    updateCirclePrivacy,
    transferStewardship,
    promoteToCurator,
    demoteToContributor,
    makeObserver,
    approveJoinRequest,
    fetchMembers,
    isShared,
  } = useCommunities();

  const [circleMembers, setCircleMembers] = useState<SharedCircleMember[]>([]);
  const [selectedMemberUsername, setSelectedMemberUsername] = useState("");
  const [memberDirectoryError, setMemberDirectoryError] = useState<string | null>(null);

  const community = communities.find((c) => c.id === communityId);
  const role = community ? circleRole(community) : null;
  const tabs = circleAdminTabs({ role, isShared });
  const activeTab = tabs.some((tab) => tab.id === activeTabState) ? activeTabState : tabs[0].id;
  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
  const canManageMembers = role === "steward";
  const canApproveMembers = role === "steward" || role === "curator";
  const privacy = privacyExplanation(community?.privacy);

  // Charter + basic-info drafts, seeded from the live record.
  const [missionDraft, setMissionDraft] = useState(community?.charter?.mission ?? "");
  const [scopeDraft, setScopeDraft] = useState(community?.charter?.scope ?? "");
  const [nameDraft, setNameDraft] = useState(community?.name ?? communityName);
  const [descriptionDraft, setDescriptionDraft] = useState(community?.description ?? "");
  const [tagDraft, setTagDraft] = useState<string[]>(community?.tags ?? []);
  const [privacyDraft, setPrivacyDraft] = useState<EditableCirclePrivacy>(
    community?.privacy === "restricted" ? "restricted" : "public",
  );
  const [tagError, setTagError] = useState<string | null>(null);

  // Keep drafts in sync when the selected Circle changes or its persisted values
  // load. Guarded by the saved values, so typing in a draft does not reset it.
  const savedMission = community?.charter?.mission ?? "";
  const savedScope = community?.charter?.scope ?? "";
  const savedName = community?.name ?? communityName;
  const savedDescription = community?.description ?? "";
  const savedTagsKey = (community?.tags ?? []).join(",");
  const savedPrivacy: EditableCirclePrivacy =
    community?.privacy === "restricted" ? "restricted" : "public";
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronize edit drafts when the selected persisted Circle changes; typing does not mutate the source record.
    setMissionDraft(savedMission);
    setScopeDraft(savedScope);
    setNameDraft(savedName);
    setDescriptionDraft(savedDescription);
    setTagDraft(tagsFromKey(savedTagsKey));
    setTagError(null);
    setPrivacyDraft(savedPrivacy);
  }, [communityId, savedMission, savedScope, savedName, savedDescription, savedTagsKey, savedPrivacy]);

  useEffect(() => {
    if (!open || !isShared) return;
    let active = true;
    void fetchMembers(communityId).then((members) => {
      if (!active) return;
      setCircleMembers(members);
      setSelectedMemberUsername((current) =>
        members.some((member) => member.username === current) ? current : "",
      );
    }).catch((error) => {
      if (!active) return;
      setMemberDirectoryError(error instanceof Error ? error.message : "Could not load Circle members.");
    });
    return () => { active = false; };
  }, [open, isShared, communityId, fetchMembers]);

  const selectedMember = circleMembers.find((member) => member.username === selectedMemberUsername);
  const queue = reviewQueue(circleMembers);

  const showError = (title: string, error: unknown, fallback: string) =>
    toast({
      title,
      description: error instanceof Error ? error.message : fallback,
      variant: "destructive",
    });

  const refreshMembers = async () => {
    try {
      setCircleMembers(await fetchMembers(communityId));
    } catch (error) {
      showError("Couldn't refresh members", error, "Please try again.");
    }
  };

  const changeRole = async (
    action: (communityId: string, username?: string) => Promise<void>,
    title: string,
    description: string,
  ) => {
    try {
      await action(communityId, selectedMember?.username);
      toast({ title, description });
      await refreshMembers();
    } catch (error) {
      showError("Role update failed", error, "Please try again.");
    }
  };

  const copyCircleLink = async () => {
    const url = `${window.location.origin}/community?q=${encodeURIComponent(community?.name ?? communityName)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast({
        title: "Link copied",
        description: "Opens Community with this Circle's name in search.",
      });
    } catch {
      toast({
        title: "Couldn't copy the link",
        description: "Your browser blocked clipboard access.",
        variant: "destructive",
      });
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        setMemberDirectoryError(null);
        if (!nextOpen) {
          setCircleMembers([]);
          setSelectedMemberUsername("");
        }
      }}
    >
      <SheetTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="w-full mt-4 flex items-center gap-2 border-primary/20 hover:bg-primary/5 text-primary"
        >
          <Shield className="w-4 h-4" />
          {canApproveMembers ? "Circle settings" : "Circle info"}
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom" className="h-[90vh] sm:h-[90vh] p-0 flex flex-col rounded-t-xl">
        <SheetHeader className="p-5 border-b bg-muted/30 space-y-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <SheetTitle className="text-xl flex items-center gap-2">
                <Shield className="w-5 h-5 text-primary" />
                {community?.name ?? communityName}
              </SheetTitle>
              <SheetDescription className="mt-1 text-sm text-muted-foreground">
                {privacy.label} Circle · {community?.memberCount ?? 0} member
                {(community?.memberCount ?? 0) === 1 ? "" : "s"} · Your role: {role ?? "not a member"}
              </SheetDescription>
            </div>
            {role && (
              <Badge variant="outline" className="uppercase tracking-widest text-[10px] shrink-0">
                {role}
              </Badge>
            )}
          </div>
        </SheetHeader>

        <Tabs
          value={activeTab}
          onValueChange={(value) => setActiveTabState(value as CircleAdminTabId)}
          className="flex-1 flex flex-col md:flex-row overflow-hidden"
        >
          <TabsList className="h-auto md:w-56 shrink-0 flex flex-row md:flex-col justify-start items-stretch bg-muted/10 border-b md:border-b-0 md:border-r rounded-none p-3 gap-1 overflow-x-auto md:overflow-y-auto">
            {tabs.map((tab) => (
              <TabsTrigger
                key={tab.id}
                value={tab.id}
                className="justify-start gap-2 whitespace-nowrap data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
              >
                {TAB_ICONS[tab.id]}
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="flex-1 overflow-y-auto p-5 bg-background">
            <div className="mb-4">
              <h3 className="text-lg font-bold">{activeTabMeta.label}</h3>
              <p className="text-sm text-muted-foreground">{activeTabMeta.description}</p>
            </div>

            {activeTabMeta.lockedReason ? (
              <LockedPanel reason={activeTabMeta.lockedReason} />
            ) : (
              <>
                {activeTab === "info" && (
                  <div className="space-y-5">
                    <div className="rounded-[16px] border p-4 space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge variant={community?.privacy === "public" ? "secondary" : "outline"}>
                          {privacy.label}
                        </Badge>
                        {community?.category && (
                          <span className="text-xs text-muted-foreground">{community.category}</span>
                        )}
                      </div>
                      <p className="text-sm">{privacy.summary}</p>
                      <p className="text-xs text-muted-foreground">{privacy.joinNote}</p>
                    </div>

                    <section className="space-y-1">
                      <h4 className="text-sm font-semibold">About</h4>
                      <p className="text-sm text-muted-foreground">
                        {community?.charter?.mission || community?.description || "No description yet."}
                      </p>
                      {community?.charter?.scope && (
                        <p className="text-sm text-muted-foreground">{community.charter.scope}</p>
                      )}
                      {community?.charter?.mission && community?.description && (
                        <p className="text-xs text-muted-foreground">{community.description}</p>
                      )}
                    </section>

                    <section className="space-y-2">
                      <h4 className="text-sm font-semibold">Tags</h4>
                      {community?.tags && community.tags.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {community.tags.map((tag) => (
                            <span
                              key={tag}
                              className="text-xs font-medium px-2 py-0.5 rounded-full bg-muted/60 text-muted-foreground"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No tags yet. Tags are curated and limited to {MAX_CIRCLE_TAGS} per Circle.
                        </p>
                      )}
                    </section>

                    <div className="rounded-[16px] border divide-y">
                      <Row
                        label="Members and roles"
                        hint={canApproveMembers ? "Manage who holds which role" : "See who holds which role"}
                        action="Open"
                        onClick={() => setActiveTabState("roles")}
                      />
                      {role === "steward" && (
                        <Row
                          label="Circle settings"
                          hint="Basic info, charter and membership"
                          action="Open"
                          onClick={() => setActiveTabState("settings")}
                        />
                      )}
                      <Row
                        label="Copy Circle link"
                        hint="Share this Circle with someone"
                        action="Copy"
                        onClick={() => void copyCircleLink()}
                      />
                      <UnavailableRow
                        label="Activity log"
                        reason="Circle activity is not recorded on the server yet, so there is no log to show."
                      />
                      <UnavailableRow
                        label="Change cover photo"
                        reason="Cover images for existing Circles can't be replaced yet."
                      />
                      <UnavailableRow
                        label="Circle status"
                        reason="Pausing or archiving a Circle is not implemented."
                      />
                    </div>
                  </div>
                )}

                {activeTab === "settings" && (
                  <div className="space-y-6">
                    <section className="space-y-3">
                      <h4 className="text-sm font-semibold">Basic info</h4>
                      <div className="space-y-1.5">
                        <Label htmlFor="circle-name">Circle name</Label>
                        <Input
                          id="circle-name"
                          value={nameDraft}
                          maxLength={80}
                          onChange={(event) => setNameDraft(event.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="circle-description">Description</Label>
                        <Textarea
                          id="circle-description"
                          value={descriptionDraft}
                          rows={3}
                          className="resize-none"
                          onChange={(event) => {
                            if (event.target.value.length <= 600) setDescriptionDraft(event.target.value);
                          }}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          {descriptionDraft.length} / 600
                        </p>
                      </div>
                      <Button
                        size="sm"
                        disabled={!community}
                        onClick={() =>
                          void updateCircleDetails({
                            communityId,
                            name: nameDraft,
                            description: descriptionDraft,
                          })
                            .then(() => toast({ title: "Circle updated", description: "Name and description saved." }))
                            .catch((error) => showError("Couldn't update the Circle", error, "Please try again."))
                        }
                      >
                        Save basic info
                      </Button>
                    </section>

                    <section className="space-y-3 border-t pt-5">
                      <h4 className="text-sm font-semibold">Circle charter</h4>
                      <p className="text-xs text-muted-foreground">
                        The mission and scope of this Circle. Visible on the Circle card and detail panel.
                      </p>
                      <div className="space-y-1.5">
                        <Label htmlFor="circle-mission">Mission</Label>
                        <Textarea
                          id="circle-mission"
                          value={missionDraft}
                          onChange={(event) => setMissionDraft(event.target.value)}
                          placeholder="One sentence: what does this Circle exist to do?"
                          className="min-h-[80px]"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="circle-scope">Scope</Label>
                        <Textarea
                          id="circle-scope"
                          value={scopeDraft}
                          onChange={(event) => setScopeDraft(event.target.value)}
                          placeholder="What's in-bounds vs out-of-bounds for this Circle?"
                          className="min-h-[80px]"
                        />
                      </div>
                      <Button
                        size="sm"
                        disabled={!community || (isShared ? role !== "steward" : !community.createdBy)}
                        onClick={() =>
                          void updateCharter({
                            communityId,
                            mission: missionDraft.trim(),
                            scope: scopeDraft.trim(),
                          })
                            .then(() => toast({ title: "Charter Saved", description: "This Circle's mission and scope were updated." }))
                            .catch((error) => showError("Couldn't save charter", error, "Please try again."))
                        }
                      >
                        Save Charter
                      </Button>
                    </section>

                    <section className="space-y-3 border-t pt-5">
                      <h4 className="text-sm font-semibold">Who can join</h4>
                      <div className="space-y-2">
                        {editableCirclePrivacies().map((option) => (
                          <label
                            key={option.value}
                            className={`flex cursor-pointer items-start gap-3 rounded-[16px] border p-3 text-sm ${
                              privacyDraft === option.value ? "border-primary ring-1 ring-primary" : ""
                            }`}
                          >
                            <input
                              type="radio"
                              name="circle-privacy"
                              className="mt-1"
                              value={option.value}
                              checked={privacyDraft === option.value}
                              onChange={() => setPrivacyDraft(option.value)}
                            />
                            <span>
                              <span className="block font-medium">{option.label}</span>
                              <span className="block text-xs text-muted-foreground">{option.detail}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Invite-only is not offered: it needs a verified invitation workflow, so the server refuses it
                        too.
                        {isShared
                          ? " Saving writes to the shared Circle through the gated Circle settings endpoint."
                          : " Saving keeps this on this device only."}
                      </p>
                      <Button
                        size="sm"
                        disabled={!community || privacyDraft === savedPrivacy}
                        onClick={() =>
                          void updateCirclePrivacy({ communityId, privacy: privacyDraft })
                            .then(() =>
                              toast({
                                title: "Who can join updated",
                                description: `This Circle is now ${privacyExplanation(privacyDraft).label.toLowerCase()}.`,
                              }),
                            )
                            .catch((error) => showError("Couldn't change who can join", error, "Please try again."))
                        }
                      >
                        Save privacy
                      </Button>
                    </section>

                    <section className="space-y-2 border-t pt-5">
                      <h4 className="text-sm font-semibold">Manage discussion</h4>
                      <p className="text-xs text-muted-foreground">
                        Posting permissions, review periods and Circle rules are not persisted or enforced.
                        They stay unavailable until server-enforced review workflows exist.
                      </p>
                    </section>
                  </div>
                )}

                {activeTab === "roles" && (
                  <div className="space-y-5">
                    <div className="p-4 border rounded-[16px] bg-card space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">Your role in this Circle</span>
                        <Badge variant="outline" className="uppercase tracking-widest text-xs">
                          {role ?? "none"}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Stewards manage membership, assign Curators and Contributors, and transfer stewardship.
                        Curators can approve pending join requests.
                      </p>
                      {!isShared && (
                        <p className="text-[11px] text-muted-foreground/70">
                          Shared Circles are disabled in this build. These controls activate only after the
                          server feature gate is enabled.
                        </p>
                      )}
                      {isShared && canApproveMembers && (
                        <>
                          <div className="space-y-2">
                            <Label htmlFor="circle-member-target">Select a member</Label>
                            <select
                              id="circle-member-target"
                              value={selectedMemberUsername}
                              onChange={(event) => setSelectedMemberUsername(event.target.value)}
                              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                            >
                              <option value="">Choose a Circle member…</option>
                              {circleMembers.map((member) => (
                                <option key={member.username} value={member.username}>
                                  {member.displayName} (@{member.username}) — {member.membershipStatus}
                                </option>
                              ))}
                            </select>
                          </div>
                          {memberDirectoryError && (
                            <p role="alert" className="text-xs text-destructive">{memberDirectoryError}</p>
                          )}
                          {selectedMember && (
                            <p className="text-xs text-muted-foreground">
                              Selected: @{selectedMember.username} · {selectedMember.role} · {selectedMember.membershipStatus}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void changeRole(
                                  promoteToCurator,
                                  "Role updated",
                                  `@${selectedMember?.username} is now a Curator.`,
                                )
                              }
                              disabled={!selectedMember || selectedMember.role === "steward" || !canManageMembers}
                            >
                              Make Curator
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void changeRole(
                                  demoteToContributor,
                                  "Role updated",
                                  `@${selectedMember?.username} is now a Contributor.`,
                                )
                              }
                              disabled={!selectedMember || selectedMember.role === "steward" || !canManageMembers}
                            >
                              Make Contributor
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void changeRole(
                                  makeObserver,
                                  "Role updated",
                                  `@${selectedMember?.username} is now an Observer.`,
                                )
                              }
                              disabled={!selectedMember || selectedMember.role === "steward" || !canManageMembers}
                            >
                              Make Observer
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void changeRole(
                                  transferStewardship,
                                  "Stewardship transferred",
                                  `@${selectedMember?.username} is now the Circle steward.`,
                                )
                              }
                              disabled={!selectedMember || !canManageMembers}
                            >
                              Transfer Stewardship
                            </Button>
                          </div>
                          {!canManageMembers && (
                            <p className="text-[11px] text-muted-foreground">
                              Curators can approve join requests; only the steward can change roles.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === "review" && (
                  <div className="space-y-4">
                    {!isShared ? (
                      <LockedPanel reason="Join requests live on the server. Shared Circles are disabled in this build, so there is nothing to review here." />
                    ) : queue.pending.length === 0 ? (
                      <div role="status" className="rounded-[16px] border border-dashed p-5 space-y-1">
                        <p className="text-sm font-medium">No requests waiting</p>
                        <p className="text-sm text-muted-foreground">
                          {queue.active.length} active member{queue.active.length === 1 ? "" : "s"} · nobody is
                          waiting for approval.
                        </p>
                      </div>
                    ) : (
                      <ul className="rounded-[16px] border divide-y">
                        {queue.pending.map((member) => (
                          <li key={member.username} className="flex items-center justify-between gap-3 p-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">{member.displayName}</p>
                              <p className="text-xs text-muted-foreground truncate">
                                @{member.username} · requested{" "}
                                {new Date(member.joinedAt).toLocaleDateString()}
                              </p>
                            </div>
                            <Button
                              size="sm"
                              disabled={!canApproveMembers}
                              onClick={() =>
                                void approveJoinRequest(communityId, member.username)
                                  .then(async () => {
                                    toast({
                                      title: "Join request approved",
                                      description: `@${member.username} is now a member.`,
                                    });
                                    await refreshMembers();
                                  })
                                  .catch((error) => showError("Approval failed", error, "Please try again."))
                              }
                            >
                              <Check className="w-3.5 h-3.5 mr-1" /> Approve
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {memberDirectoryError && (
                      <p role="alert" className="text-xs text-destructive">{memberDirectoryError}</p>
                    )}
                  </div>
                )}

                {activeTab === "tags" && (
                  <div className="space-y-4">
                    <p className="text-xs text-muted-foreground">
                      Pick up to {MAX_CIRCLE_TAGS} from the curated list — {tagDraft.length} of{" "}
                      {MAX_CIRCLE_TAGS} selected.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {CURATED_CIRCLE_TAGS.map((tag) => {
                        const selected = tagDraft.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              const result = toggleCircleTag(tagDraft, tag);
                              setTagDraft(result.tags);
                              setTagError(result.error ?? null);
                            }}
                            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                              selected
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-background text-muted-foreground hover:bg-muted"
                            }`}
                          >
                            #{tag}
                          </button>
                        );
                      })}
                    </div>
                    {tagError && <p role="alert" className="text-xs text-destructive">{tagError}</p>}
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() =>
                          void updateCircleTags({ communityId, tags: tagDraft })
                            .then(() => {
                              setTagError(null);
                              toast({ title: "Tags saved", description: "This Circle's tags were updated." });
                            })
                            .catch((error) => showError("Couldn't save tags", error, "Please try again."))
                        }
                      >
                        Save tags
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setTagDraft(tagsFromKey(savedTagsKey));
                          setTagError(null);
                        }}
                      >
                        Reset
                      </Button>
                    </div>
                  </div>
                )}

                {activeTab === "badges" && (
                  <div className="space-y-3">
                    <div role="status" className="rounded-[16px] border border-dashed p-5 space-y-1">
                      <Badge variant="outline" className="text-muted-foreground">Not assignable</Badge>
                      <p className="text-sm font-medium">Badges come from MindSpool, not from Circle admins.</p>
                      <p className="text-sm text-muted-foreground">
                        Badges are earned automatically from missions and contributions, so stewards cannot
                        mint, grant or revoke them here. No badge catalogue or member badge count is fabricated
                        on this screen.
                      </p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      See the Badges section of your profile to review what you have earned.
                    </p>
                  </div>
                )}

                {activeTab === "features" && (
                  <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                      These Circle tools are not built yet. They are listed so the gap is visible instead of
                      being implied by a disabled-looking switch.
                    </p>
                    {FEATURE_CARDS.map((feature) => (
                      <div key={feature.name} className="rounded-[16px] border p-4 space-y-1">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-medium">{feature.name}</p>
                          <Badge variant="outline" className="text-muted-foreground">Not available</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{feature.reason}</p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function tagsFromKey(key: string): string[] {
  return key ? key.split(",") : [];
}

const FEATURE_CARDS = [
  {
    name: "Events",
    reason: "Circle events need scheduling and attendance storage that don't exist yet.",
  },
  {
    name: "Files",
    reason: "There is no Circle-scoped file store, so uploads cannot be attached to a Circle.",
  },
  {
    name: "Learning units",
    reason: "Structured learning units are not modelled; Circle library entries are paused.",
  },
  {
    name: "Polls",
    reason: "Circle polls need an authorisation-verified vote path; only feed voting exists today.",
  },
] as const;

function LockedPanel({ reason }: { reason: string }) {
  return (
    <div role="status" className="rounded-[16px] border border-dashed p-5 space-y-1">
      <Badge variant="outline" className="text-muted-foreground">Not available</Badge>
      <p className="text-sm text-muted-foreground">{reason}</p>
    </div>
  );
}

function Row({
  label,
  hint,
  action,
  onClick,
}: {
  label: string;
  hint: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-3 p-3 text-left hover:bg-muted/40"
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <span className="shrink-0 text-xs font-semibold text-primary">{action}</span>
    </button>
  );
}

function UnavailableRow({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex items-start justify-between gap-3 p-3">
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{reason}</span>
      </span>
      <Badge variant="outline" className="shrink-0 text-muted-foreground">Not available</Badge>
    </div>
  );
}
