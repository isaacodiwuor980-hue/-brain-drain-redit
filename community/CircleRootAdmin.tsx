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
  ShieldCheck,
  Tag,
  UsersRound,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { env } from "@/lib/env";
import { useCommunities } from "@/hooks/use-communities";
import type {
  SharedCircleAdminRoster,
  SharedCircleAdminRole,
  SharedCircleAdminInput,
  SharedCircleMember,
  SharedCircleBan,
  SharedCircleModerationEvent,
  CircleModerationReason,
  CircleBanDurationDays,
  SharedCircleInvitation,
} from "@/lib/api/communities";
import { CircleMemberList } from "./CircleMemberList";
import {
  CURATED_CIRCLE_TAGS,
  UNAVAILABLE_ADMIN_COUNTERS,
  dashboardCounts,
  editableCirclePrivacies,
  rolePresentation,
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
  dashboard: <ClipboardCheck className="w-4 h-4" />,
  members: <UsersRound className="w-4 h-4" />,
  settings: <Settings className="w-4 h-4" />,
  tags: <Tag className="w-4 h-4" />,
  badges: <Award className="w-4 h-4" />,
  governance: <ShieldCheck className="w-4 h-4" />,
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
    declineMemberRequest,
    removeMember,
    banMember,
    unbanMember,
    fetchMembers,
    fetchBans,
    fetchModerationAudit,
    fetchInvitations,
    createInvitation,
    revokeInvitation,
    fetchAdmins,
    bootstrapOwner,
    assignAdmin,
    revokeAdmin,
    transferOwner,
    isShared,
  } = useCommunities();

  const [circleMembers, setCircleMembers] = useState<SharedCircleMember[]>([]);
  const [memberDirectoryError, setMemberDirectoryError] = useState<string | null>(null);
  const [adminRoster, setAdminRoster] = useState<SharedCircleAdminRoster | null>(null);
  const [adminDirectoryError, setAdminDirectoryError] = useState<string | null>(null);
  const [bannedMembers, setBannedMembers] = useState<SharedCircleBan[]>([]);
  const [moderationEvents, setModerationEvents] = useState<SharedCircleModerationEvent[]>([]);
  const [moderationDirectoryError, setModerationDirectoryError] = useState<string | null>(null);
  const [circleInvitations, setCircleInvitations] = useState<SharedCircleInvitation[]>([]);
  const [invitationDirectoryError, setInvitationDirectoryError] = useState<string | null>(null);
  const [invitationTargetUsername, setInvitationTargetUsername] = useState("");
  const [invitationMaxUses, setInvitationMaxUses] = useState("1");
  const [invitationExpiresInDays, setInvitationExpiresInDays] = useState("7");
  const [createdInvitationUrl, setCreatedInvitationUrl] = useState<string | null>(null);
  const [isLoadingInvitations, setIsLoadingInvitations] = useState(false);
  const [invitationRequestId, setInvitationRequestId] = useState<string | null>(null);
  const [isCreatingInvitation, setIsCreatingInvitation] = useState(false);
  const [revokeRequestIds, setRevokeRequestIds] = useState<Record<string, string>>({});
  const [revokingInvitationId, setRevokingInvitationId] = useState<string | null>(null);
  const [moderationReason, setModerationReason] = useState<CircleModerationReason>("other");
  const [banDurationDays, setBanDurationDays] = useState<CircleBanDurationDays>(7);
  const [adminUsernameDraft, setAdminUsernameDraft] = useState("");
  const [adminRoleDraft, setAdminRoleDraft] =
    useState<Exclude<SharedCircleAdminRole, "owner">>("moderator");
  const [adminCapabilitiesDraft, setAdminCapabilitiesDraft] = useState({
    membershipApproval: false,
    roleAssignment: false,
    contentModeration: true,
  });
  const [ownerTransferUsername, setOwnerTransferUsername] = useState("");

  const community = communities.find((c) => c.id === communityId);
  const role = community ? circleRole(community) : null;
  const adminRole = adminRoster?.viewerRole ?? null;
  const canManageSettings = role === "steward" || adminRole === "owner" || adminRole === "co_owner";
  const tabs = circleAdminTabs({ role, isShared, hasAdminAccess: Boolean(adminRole), adminRole });
  const activeTab = tabs.some((tab) => tab.id === activeTabState) ? activeTabState : tabs[0].id;
  const activeTabMeta = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
  const canManageMembers = role === "steward";
  const canApproveMembers =
    role === "steward" ||
    role === "curator" ||
    adminRoster?.viewerCapabilities?.membershipApproval === true;
  const canModerateMembers =
    role === "steward" || adminRoster?.viewerCapabilities?.contentModeration === true;
  const privacy = privacyExplanation(community?.privacy);

  // Charter + basic-info drafts, seeded from the live record.
  const [missionDraft, setMissionDraft] = useState(community?.charter?.mission ?? "");
  const [scopeDraft, setScopeDraft] = useState(community?.charter?.scope ?? "");
  const [nameDraft, setNameDraft] = useState(community?.name ?? communityName);
  const [descriptionDraft, setDescriptionDraft] = useState(community?.description ?? "");
  const [tagDraft, setTagDraft] = useState<string[]>(community?.tags ?? []);
  const [privacyDraft, setPrivacyDraft] = useState<EditableCirclePrivacy>(
    community?.privacy === "private" ? "private" : community?.privacy === "restricted" ? "restricted" : "public",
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
    community?.privacy === "private" ? "private" : community?.privacy === "restricted" ? "restricted" : "public";
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- synchronize edit drafts when the selected persisted Circle changes; typing does not mutate the source record.
    setMissionDraft(savedMission);
    setScopeDraft(savedScope);
    setNameDraft(savedName);
    setDescriptionDraft(savedDescription);
    setTagDraft(tagsFromKey(savedTagsKey));
    setTagError(null);
    setPrivacyDraft(savedPrivacy);
    setCircleInvitations([]);
    setInvitationDirectoryError(null);
    setInvitationTargetUsername("");
    setInvitationMaxUses("1");
    setInvitationExpiresInDays("7");
    setCreatedInvitationUrl(null);
    setInvitationRequestId(null);
    setIsCreatingInvitation(false);
    setRevokeRequestIds({});
    setRevokingInvitationId(null);
    setIsLoadingInvitations(false);
  }, [
    communityId,
    savedMission,
    savedScope,
    savedName,
    savedDescription,
    savedTagsKey,
    savedPrivacy,
  ]);

  useEffect(() => {
    if (!open || !isShared || !env.features.sharedCircleInvitations || !canApproveMembers || activeTab !== "settings") return;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading state reflects the active invitation-list request.
    setIsLoadingInvitations(true);
    void fetchInvitations(communityId)
      .then((items) => {
        if (!active) return;
        setCircleInvitations(items);
        setInvitationDirectoryError(null);
      })
      .catch((error) => {
        if (!active) return;
        setInvitationDirectoryError(error instanceof Error ? error.message : "Invitation list unavailable.");
      })
      .finally(() => {
        if (active) setIsLoadingInvitations(false);
      });
    return () => { active = false; };
  }, [open, isShared, canApproveMembers, activeTab, communityId, fetchInvitations]);

  useEffect(() => {
    if (!open || !isShared) return;
    let active = true;
    void fetchMembers(communityId)
      .then((members) => {
        if (!active) return;
        setCircleMembers(members);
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
  }, [open, isShared, communityId, fetchMembers]);

  useEffect(() => {
    if (!open || !isShared || typeof fetchAdmins !== "function") return;
    let active = true;
    void fetchAdmins(communityId)
      .then((roster) => {
        if (!active) return;
        setAdminRoster(roster);
        setAdminDirectoryError(null);
      })
      .catch((error) => {
        if (!active) return;
        setAdminRoster(null);
        setAdminDirectoryError(
          error instanceof Error ? error.message : "Could not load Circle administration.",
        );
      });
    return () => {
      active = false;
    };
  }, [open, isShared, communityId, fetchAdmins]);

  useEffect(() => {
    let active = true;
    if (!open || !isShared || !canModerateMembers) {
      // Nothing to moderate here. Clear after the commit rather than during it:
      // setting state synchronously in an effect forces a second render pass.
      void Promise.resolve().then(() => {
        if (!active) return;
        setBannedMembers([]);
        setModerationEvents([]);
        setModerationDirectoryError(null);
      });
      return () => {
        active = false;
      };
    }
    void Promise.all([fetchBans(communityId), fetchModerationAudit(communityId)])
      .then(([bans, events]) => {
        if (!active) return;
        setBannedMembers(bans);
        setModerationEvents(events);
        setModerationDirectoryError(null);
      })
      .catch((error) => {
        if (!active) return;
        setModerationDirectoryError(
          error instanceof Error ? error.message : "Could not load Circle moderation data.",
        );
      });
    return () => {
      active = false;
    };
  }, [open, isShared, canModerateMembers, communityId, fetchBans, fetchModerationAudit]);

  const queue = reviewQueue(circleMembers);
  const counts = dashboardCounts(circleMembers);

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

  const refreshModeration = async () => {
    if (!canModerateMembers) return;
    try {
      const [bans, events] = await Promise.all([
        fetchBans(communityId),
        fetchModerationAudit(communityId),
      ]);
      setBannedMembers(bans);
      setModerationEvents(events);
      setModerationDirectoryError(null);
    } catch (error) {
      setModerationDirectoryError(
        error instanceof Error ? error.message : "Could not refresh Circle moderation data.",
      );
    }
  };

  const declinePendingMember = async (username: string) => {
    try {
      await declineMemberRequest(communityId, username);
      toast({
        title: "Join request declined",
        description: `@${username} was not admitted to this Circle.`,
      });
      await refreshMembers();
      await refreshModeration();
    } catch (error) {
      showError("Decline failed", error, "Please try again.");
    }
  };

  const removeCircleMember = async (username: string) => {
    if (
      !window.confirm(
        `Remove @${username} from this Circle? This does not ban future join requests.`,
      )
    )
      return;
    try {
      await removeMember(communityId, username, moderationReason);
      toast({ title: "Member removed", description: `@${username} was removed from this Circle.` });
      await refreshMembers();
      await refreshModeration();
    } catch (error) {
      showError(
        "Member removal failed",
        error,
        "Please check the member's role and your moderation capability.",
      );
    }
  };

  const banCircleMember = async (username: string) => {
    const durationLabel = banDurationDays === null ? "permanently" : `for ${banDurationDays} days`;
    if (
      !window.confirm(
        `Ban @${username} ${durationLabel}? They will be blocked from rejoining until the ban expires or is revoked.`,
      )
    )
      return;
    try {
      await banMember(communityId, username, moderationReason, banDurationDays);
      toast({
        title: "Member banned",
        description: `@${username} can no longer join this Circle.`,
      });
      await refreshMembers();
      await refreshModeration();
    } catch (error) {
      showError(
        "Member ban failed",
        error,
        "Please check the member's role and your moderation capability.",
      );
    }
  };

  const unbanCircleMember = async (username: string) => {
    if (!window.confirm(`Revoke @${username}'s Circle ban?`)) return;
    try {
      await unbanMember(communityId, username);
      toast({ title: "Ban revoked", description: `@${username} may request to join again.` });
      await refreshModeration();
    } catch (error) {
      showError("Unban failed", error, "Please try again.");
    }
  };

  const refreshAdmins = async () => {
    try {
      setAdminRoster(await fetchAdmins(communityId));
      setAdminDirectoryError(null);
    } catch (error) {
      showError("Couldn't refresh administration", error, "Please try again.");
    }
  };

  const bootstrapCircleOwner = async () => {
    try {
      await bootstrapOwner(communityId);
      await refreshAdmins();
      toast({
        title: "Owner established",
        description:
          "The existing steward is now the first Circle Owner. Stewardship was not changed.",
      });
    } catch (error) {
      showError("Owner bootstrap failed", error, "Please try again.");
    }
  };

  const saveAdminAssignment = async () => {
    const input: SharedCircleAdminInput = {
      memberUsername: adminUsernameDraft.trim(),
      role: adminRoleDraft,
      capabilities: adminCapabilitiesDraft,
    };
    try {
      await assignAdmin(communityId, input);
      setAdminUsernameDraft("");
      await refreshAdmins();
      toast({
        title: "Administration role saved",
        description: `@${input.memberUsername} is now a ${input.role.replace("_", " ")}.`,
      });
    } catch (error) {
      showError(
        "Admin assignment failed",
        error,
        "Check membership, permissions and badge eligibility.",
      );
    }
  };

  const revokeAdminAssignment = async (username: string) => {
    try {
      await revokeAdmin(communityId, username);
      await refreshAdmins();
      toast({
        title: "Admin role revoked",
        description: `@${username} no longer has a Circle administration role.`,
      });
    } catch (error) {
      showError("Admin revocation failed", error, "Please try again.");
    }
  };

  const transferCircleOwner = async () => {
    const username = ownerTransferUsername.trim();
    if (!username) return;
    try {
      await transferOwner(communityId, username);
      setOwnerTransferUsername("");
      await refreshAdmins();
      toast({
        title: "Owner transferred",
        description: `@${username} is now the Circle Owner. Circle stewardship was not changed.`,
      });
    } catch (error) {
      showError(
        "Owner transfer failed",
        error,
        "Only the current Owner can transfer ownership to an active member.",
      );
    }
  };

  /** Role change from a labelled member row (steward only, shared Circles). */
  const setMemberRole = async (username: string, next: "curator" | "contributor" | "observer") => {
    const action =
      next === "curator"
        ? promoteToCurator
        : next === "contributor"
          ? demoteToContributor
          : makeObserver;
    try {
      await action(communityId, username);
      toast({
        title: "Role updated",
        description: `@${username} is now a ${rolePresentation(next).label.toLowerCase()}.`,
      });
      await refreshMembers();
    } catch (error) {
      showError("Role update failed", error, "Please try again.");
    }
  };

  const transferStewardshipTo = async (username: string) => {
    try {
      await transferStewardship(communityId, username);
      toast({
        title: "Stewardship transferred",
        description: `@${username} is now the Circle steward.`,
      });
      await refreshMembers();
    } catch (error) {
      showError("Transfer failed", error, "Please try again.");
    }
  };

  const copyCircleLink = async () => {
    const url = `${window.location.origin}/circles/${encodeURIComponent(communityId)}`;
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
        setAdminDirectoryError(null);
        if (!nextOpen) {
          setCircleMembers([]);
          setAdminRoster(null);
          setBannedMembers([]);
          setModerationEvents([]);
          setModerationDirectoryError(null);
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
        <SheetHeader className="p-0 border-b bg-muted/30 space-y-0">
          {/* Group-page header: cover strip, avatar, name, privacy + member count,
              then the viewer's own role label. Same grammar as the reference
              group page, in MindSpool's palette. */}
          <div
            className="h-20 w-full bg-gradient-to-r from-primary/25 via-primary/10 to-transparent bg-cover bg-center"
            style={
              community?.coverImage || community?.image
                ? { backgroundImage: `url(${community.coverImage ?? community.image})` }
                : undefined
            }
            aria-hidden="true"
          />
          <div className="px-5 pb-4 -mt-6 space-y-2">
            <div className="flex items-end justify-between gap-3">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-4 border-background bg-primary/10 text-lg font-bold text-primary">
                {(community?.name ?? communityName).trim().slice(0, 1).toUpperCase()}
              </span>
              {role && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${rolePresentation(role).chipClass}`}
                >
                  {rolePresentation(role).label}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <SheetTitle className="text-xl truncate">
                {community?.name ?? communityName}
              </SheetTitle>
              <SheetDescription className="mt-0.5 text-sm text-muted-foreground">
                {privacy.label} Circle · {community?.memberCount ?? 0} member
                {(community?.memberCount ?? 0) === 1 ? "" : "s"}
                {role
                  ? ` · You are ${rolePresentation(role).label.toLowerCase()}`
                  : " · You are not a member"}
              </SheetDescription>
            </div>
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
                          <span className="text-xs text-muted-foreground">
                            {community.category}
                          </span>
                        )}
                      </div>
                      <p className="text-sm">{privacy.summary}</p>
                      <p className="text-xs text-muted-foreground">{privacy.joinNote}</p>
                    </div>

                    <section className="space-y-1">
                      <h4 className="text-sm font-semibold">About</h4>
                      <p className="text-sm text-muted-foreground">
                        {community?.charter?.mission ||
                          community?.description ||
                          "No description yet."}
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
                        hint={
                          canApproveMembers
                            ? "Manage who holds which role"
                            : "See who holds which role"
                        }
                        action="Open"
                        onClick={() => setActiveTabState("members")}
                      />
                      {canManageSettings && (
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
                            if (event.target.value.length <= 600)
                              setDescriptionDraft(event.target.value);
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
                            .then(() =>
                              toast({
                                title: "Circle updated",
                                description: "Name and description saved.",
                              }),
                            )
                            .catch((error) =>
                              showError("Couldn't update the Circle", error, "Please try again."),
                            )
                        }
                      >
                        Save basic info
                      </Button>
                    </section>

                    <section className="space-y-3 border-t pt-5">
                      <h4 className="text-sm font-semibold">Circle charter</h4>
                      <p className="text-xs text-muted-foreground">
                        The mission and scope of this Circle. Visible on the Circle card and detail
                        panel.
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
                        disabled={
                          !community || (isShared ? !canManageSettings : !community.createdBy)
                        }
                        onClick={() =>
                          void updateCharter({
                            communityId,
                            mission: missionDraft.trim(),
                            scope: scopeDraft.trim(),
                          })
                            .then(() =>
                              toast({
                                title: "Charter Saved",
                                description: "This Circle's mission and scope were updated.",
                              }),
                            )
                            .catch((error) =>
                              showError("Couldn't save charter", error, "Please try again."),
                            )
                        }
                      >
                        Save Charter
                      </Button>
                    </section>

                    <section className="space-y-3 border-t pt-5">
                      <h4 className="text-sm font-semibold">Who can join</h4>
                      <div className="space-y-2">
                        {editableCirclePrivacies(env.features.sharedCircleInvitations).map((option) => (
                          <label
                            key={option.value}
                            className={`flex cursor-pointer items-start gap-3 rounded-[16px] border p-3 text-sm ${
                              privacyDraft === option.value
                                ? "border-primary ring-1 ring-primary"
                                : ""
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
                              <span className="block text-xs text-muted-foreground">
                                {option.detail}
                              </span>
                            </span>
                          </label>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {isShared && env.features.sharedCircleInvitations
                          ? "Invite-only access is enforced by single-use or bounded-use invitation links."
                          : "Invite-only is not offered until the secure invitation release gate is enabled."}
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
                            .catch((error) =>
                              showError("Couldn't change who can join", error, "Please try again."),
                            )
                        }
                      >
                        Save privacy
                      </Button>
                      {isShared && (
                        <section className="mt-6 space-y-3 rounded-2xl border p-4" aria-label="Circle invitations">
                          <div className="space-y-1">
                            <h4 className="text-sm font-semibold">Invitation links</h4>
                            <p className="text-xs text-muted-foreground">
                              {env.features.sharedCircleInvitations
                                ? "Create bounded-use links, optionally target one username, and revoke links at any time."
                                : "Invitation management is implemented but remains unavailable until its server, database, and security release gates are approved."}
                            </p>
                          </div>
                          {env.features.sharedCircleInvitations && canApproveMembers && (
                            <>
                              <div className="grid gap-2 sm:grid-cols-3">
                                <div className="space-y-1">
                                  <Label htmlFor="circle-invite-target">Username (optional)</Label>
                                  <Input id="circle-invite-target" value={invitationTargetUsername} disabled={isCreatingInvitation} onChange={(event) => { setInvitationTargetUsername(event.target.value); setInvitationRequestId(null); }} placeholder="Any account" />
                                </div>
                                <div className="space-y-1">
                                  <Label htmlFor="circle-invite-uses">Maximum uses</Label>
                                  <Input id="circle-invite-uses" type="number" min="1" max="50" value={invitationTargetUsername.trim() ? "1" : invitationMaxUses} disabled={Boolean(invitationTargetUsername.trim()) || isCreatingInvitation} onChange={(event) => { setInvitationMaxUses(event.target.value); setInvitationRequestId(null); }} />
                                </div>
                                <div className="space-y-1">
                                  <Label htmlFor="circle-invite-expiry">Expires in days</Label>
                                  <Input id="circle-invite-expiry" type="number" min="1" max="90" value={invitationExpiresInDays} disabled={isCreatingInvitation} onChange={(event) => { setInvitationExpiresInDays(event.target.value); setInvitationRequestId(null); }} />
                                </div>
                              </div>
                              <Button
                                size="sm"
                                disabled={isCreatingInvitation || !/^\d+$/.test(invitationMaxUses) || Number(invitationMaxUses) < 1 || Number(invitationMaxUses) > 50 || !/^\d+$/.test(invitationExpiresInDays) || Number(invitationExpiresInDays) < 1 || Number(invitationExpiresInDays) > 90}
                                onClick={() => {
                                  const requestId = invitationRequestId ?? crypto.randomUUID();
                                  setInvitationRequestId(requestId);
                                  setIsCreatingInvitation(true);
                                  setCreatedInvitationUrl(null);
                                  void createInvitation({
                                    communityId,
                                    targetUsername: invitationTargetUsername.trim() || null,
                                    maxUses: invitationTargetUsername.trim() ? 1 : Number(invitationMaxUses),
                                    expiresInDays: Number(invitationExpiresInDays),
                                    requestId,
                                  }).then((created) => {
                                    const url = new URL(`/circles/${encodeURIComponent(communityId)}`, window.location.origin);
                                    // URL fragments never reach the HTTP server or Referer header.
                                    url.hash = new URLSearchParams({ invite: created.token }).toString();
                                    setCreatedInvitationUrl(url.toString());
                                    setInvitationRequestId(null);
                                    toast({ title: "Invitation created", description: "Copy and share this link. It is shown only once." });
                                    void fetchInvitations(communityId).then((items) => {
                                      setCircleInvitations(items);
                                      setInvitationDirectoryError(null);
                                    }).catch((error) => {
                                      setInvitationDirectoryError(error instanceof Error ? error.message : "Invitation list unavailable.");
                                    });
                                  }).catch((error) => {
                                    toast({ title: "Invitation not created", description: error instanceof Error ? error.message : "Try again with the same settings.", variant: "destructive" });
                                  }).finally(() => setIsCreatingInvitation(false));
                                }}
                              >
                                {isCreatingInvitation ? "Creating…" : "Create invitation link"}
                              </Button>
                              {createdInvitationUrl && (
                                <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                                  <Label htmlFor="created-circle-invitation">New invitation link — copy it now</Label>
                                  <Input id="created-circle-invitation" readOnly value={createdInvitationUrl} />
                                  <Button size="sm" variant="outline" onClick={() => {
                                    void navigator.clipboard.writeText(createdInvitationUrl).then(
                                      () => toast({ title: "Invitation link copied" }),
                                      () => toast({ title: "Copy failed", description: "Select and copy the link manually.", variant: "destructive" }),
                                    );
                                  }}>Copy link</Button>
                                </div>
                              )}
                              {invitationDirectoryError && <p className="text-xs text-destructive">{invitationDirectoryError}</p>}
                              {isLoadingInvitations ? (
                                <p className="text-xs text-muted-foreground">Loading invitations…</p>
                              ) : circleInvitations.length === 0 ? (
                                <p className="text-xs text-muted-foreground">No invitation links have been created.</p>
                              ) : (
                                <ul className="space-y-2">
                                  {circleInvitations.map((invitation) => (
                                    <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-xs">
                                      <span>
                                        <strong>{invitation.targetUsername ? `@ ${invitation.targetUsername}` : "Anyone with the link"}</strong>
                                        {" · "}{invitation.useCount}/{invitation.maxUses} uses · {invitation.status}
                                        <span className="block text-muted-foreground">Expires {new Date(invitation.expiresAt).toLocaleString()}</span>
                                      </span>
                                      {invitation.status === "active" && (
                                        <Button size="sm" variant="outline" disabled={revokingInvitationId === invitation.id} onClick={() => {
                                          if (!window.confirm("Revoke this invitation link? It will no longer allow anyone to join.")) return;
                                          const requestId = revokeRequestIds[invitation.id] ?? crypto.randomUUID();
                                          setRevokeRequestIds((current) => ({ ...current, [invitation.id]: requestId }));
                                          setRevokingInvitationId(invitation.id);
                                          void revokeInvitation({ communityId, invitationId: invitation.id, requestId })
                                            .then(() => {
                                              setRevokeRequestIds((current) => {
                                                const next = { ...current };
                                                delete next[invitation.id];
                                                return next;
                                              });
                                              setCircleInvitations((current) => current.map((item) =>
                                                item.id === invitation.id ? { ...item, status: "revoked" } : item,
                                              ));
                                              void fetchInvitations(communityId).then(setCircleInvitations).catch((error) => {
                                                setInvitationDirectoryError(error instanceof Error ? error.message : "Invitation list unavailable.");
                                              });
                                            })
                                            .catch((error) => toast({ title: "Revocation failed", description: error instanceof Error ? error.message : "Retry to confirm revocation.", variant: "destructive" }))
                                            .finally(() => setRevokingInvitationId(null));
                                        }}>{revokingInvitationId === invitation.id ? "Revoking…" : "Revoke"}</Button>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </>
                          )}
                        </section>
                      )}
                    </section>

                    <section className="space-y-2 border-t pt-5">
                      <h4 className="text-sm font-semibold">Manage discussion</h4>
                      <p className="text-xs text-muted-foreground">
                        Posting permissions, review periods and Circle rules are not persisted or
                        enforced. They stay unavailable until server-enforced review workflows
                        exist.
                      </p>
                    </section>
                  </div>
                )}

                {activeTab === "members" && (
                  <div className="space-y-5">
                    {queue.pending.length > 0 && (
                      <section className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h4 className="text-sm font-semibold">
                            Join requests
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              {queue.pending.length}
                            </span>
                          </h4>
                          <span className="text-[11px] text-muted-foreground">
                            {canApproveMembers
                              ? "Approve to let them in"
                              : "Stewards and curators decide"}
                          </span>
                        </div>
                        <ul className="rounded-[16px] border divide-y">
                          {queue.pending.map((member) => (
                            <li
                              key={member.username}
                              className="flex items-center justify-between gap-3 p-3"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{member.displayName}</p>
                                <p className="truncate text-xs text-muted-foreground">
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
                                    .catch((error) =>
                                      showError("Approval failed", error, "Please try again."),
                                    )
                                }
                              >
                                <Check className="w-3.5 h-3.5 mr-1" /> Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!canApproveMembers}
                                onClick={() => void declinePendingMember(member.username)}
                              >
                                Decline
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {canModerateMembers && isShared && (
                      <section className="rounded-[16px] border p-3 space-y-3">
                        <div>
                          <h4 className="text-sm font-semibold">Member moderation</h4>
                          <p className="text-xs text-muted-foreground">
                            Actions are recorded in the Circle audit. Active stewards, curators or
                            administrators with moderation capability can act; protected
                            administrators cannot be removed here.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <Label htmlFor="circle-moderation-reason">Reason</Label>
                            <select
                              id="circle-moderation-reason"
                              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                              value={moderationReason}
                              onChange={(event) =>
                                setModerationReason(event.target.value as CircleModerationReason)
                              }
                            >
                              <option value="other">Other</option>
                              <option value="spam">Spam</option>
                              <option value="harassment">Harassment</option>
                              <option value="safety">Safety</option>
                              <option value="off_topic">Off topic</option>
                              <option value="repeated_disruption">Repeated disruption</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="circle-ban-duration">Ban duration</Label>
                            <select
                              id="circle-ban-duration"
                              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                              value={
                                banDurationDays === null ? "permanent" : String(banDurationDays)
                              }
                              onChange={(event) =>
                                setBanDurationDays(
                                  event.target.value === "permanent"
                                    ? null
                                    : (Number(event.target.value) as Exclude<
                                        CircleBanDurationDays,
                                        null
                                      >),
                                )
                              }
                            >
                              <option value="1">1 day</option>
                              <option value="7">7 days</option>
                              <option value="30">30 days</option>
                              <option value="90">90 days</option>
                              <option value="365">365 days</option>
                              <option value="permanent">Permanent</option>
                            </select>
                          </div>
                        </div>
                      </section>
                    )}

                    <CircleMemberList
                      members={circleMembers}
                      canChangeRoles={isShared && canManageMembers}
                      onChangeRole={(username, next) => void setMemberRole(username, next)}
                      onTransferStewardship={
                        isShared && canManageMembers
                          ? (username) => void transferStewardshipTo(username)
                          : undefined
                      }
                      canModerateMembers={isShared && canModerateMembers}
                      protectedUsernames={adminRoster?.admins.map((item) => item.username) ?? []}
                      onRemoveMember={(username) => void removeCircleMember(username)}
                      onBanMember={(username) => void banCircleMember(username)}
                      emptyMessage={
                        isShared
                          ? "Nobody has joined this Circle yet."
                          : "Member names can't be listed on this device. Shared Circles are disabled in this build."
                      }
                    />

                    {canModerateMembers && isShared && (
                      <>
                        <section className="rounded-[16px] border p-4 space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <h4 className="text-sm font-semibold">Active bans</h4>
                            <Badge variant="secondary">{bannedMembers.length}</Badge>
                          </div>
                          {bannedMembers.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              No active bans in this Circle.
                            </p>
                          ) : (
                            <ul className="divide-y">
                              {bannedMembers.map((item) => (
                                <li
                                  key={item.username}
                                  className="flex items-center justify-between gap-3 py-2"
                                >
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-medium">
                                      {item.displayName}{" "}
                                      <span className="text-xs font-normal text-muted-foreground">
                                        @{item.username}
                                      </span>
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                      {item.reasonCode.replaceAll("_", " ")} ·{" "}
                                      {item.expiresAt === null
                                        ? "Permanent"
                                        : `Expires ${new Date(item.expiresAt).toLocaleDateString()}`}
                                    </p>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void unbanCircleMember(item.username)}
                                  >
                                    Unban
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                        <section className="rounded-[16px] border p-4 space-y-3">
                          <h4 className="text-sm font-semibold">Recent moderation activity</h4>
                          {moderationEvents.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              No moderation actions recorded yet.
                            </p>
                          ) : (
                            <ul className="divide-y">
                              {moderationEvents.map((event) => (
                                <li key={event.id} className="py-2">
                                  <p className="text-sm">
                                    <span className="font-medium">@{event.actorUsername}</span>{" "}
                                    {event.action.replaceAll("_", " ")}{" "}
                                    <span className="font-medium">@{event.targetUsername}</span>
                                  </p>
                                  <p className="text-xs text-muted-foreground">
                                    {event.reasonCode
                                      ? event.reasonCode.replaceAll("_", " ")
                                      : "No reason code"}{" "}
                                    · {new Date(event.createdAt).toLocaleString()}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                      </>
                    )}
                    {moderationDirectoryError && (
                      <p role="alert" className="text-xs text-destructive">
                        {moderationDirectoryError}
                      </p>
                    )}

                    <div className="rounded-[16px] border p-4 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">Your role in this Circle</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${rolePresentation(role).chipClass}`}
                        >
                          {rolePresentation(role).label}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {rolePresentation(role).capability}. Curators can approve or decline join
                        requests; stewards can moderate members. Other moderators need the explicit
                        server-side content-moderation capability. Stewardship and admin assignments
                        remain separate.
                      </p>
                      {!isShared && (
                        <p className="text-[11px] text-muted-foreground/70">
                          Shared Circles are disabled in this build. These controls activate only
                          after the server feature gate is enabled.
                        </p>
                      )}
                    </div>

                    {memberDirectoryError && (
                      <p role="alert" className="text-xs text-destructive">
                        {memberDirectoryError}
                      </p>
                    )}
                  </div>
                )}

                {activeTab === "dashboard" && (
                  <div className="space-y-5">
                    <section className="space-y-2">
                      <h4 className="text-sm font-semibold">To review</h4>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-[16px] border p-3">
                          <p className="text-xs text-muted-foreground">Join requests</p>
                          <p className="mt-1 text-2xl font-bold">
                            {isShared ? counts.pending : "—"}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {isShared
                              ? "Waiting for a decision"
                              : "Needs the shared Circle service"}
                          </p>
                        </div>
                        <div className="rounded-[16px] border p-3">
                          <p className="text-xs text-muted-foreground">Members</p>
                          <p className="mt-1 text-2xl font-bold">
                            {isShared ? counts.members : (community?.memberCount ?? 0)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {isShared
                              ? `${counts.stewards} steward${counts.stewards === 1 ? "" : "s"} · ${counts.curators} curator${counts.curators === 1 ? "" : "s"}`
                              : "Counted from this Circle's record"}
                          </p>
                        </div>
                      </div>
                      {!isShared && (
                        <p className="text-[11px] text-muted-foreground">
                          Shared Circles are disabled in this build, so the member directory cannot
                          be read. Counters that would need it are shown as unavailable rather than
                          as numbers.
                        </p>
                      )}
                      <div className="rounded-[16px] border divide-y">
                        {UNAVAILABLE_ADMIN_COUNTERS.map((counter) => (
                          <UnavailableRow
                            key={counter.label}
                            label={counter.label}
                            reason={counter.reason}
                          />
                        ))}
                      </div>
                    </section>

                    <section className="space-y-2">
                      <h4 className="text-sm font-semibold">Tools</h4>
                      <div className="rounded-[16px] border divide-y">
                        <Row
                          label="Members and roles"
                          hint="Who is in this Circle, labelled by role"
                          action="Open"
                          onClick={() => setActiveTabState("members")}
                        />
                        {canManageSettings && (
                          <>
                            <Row
                              label="Circle settings"
                              hint="Basic info, charter and who can join"
                              action="Open"
                              onClick={() => setActiveTabState("settings")}
                            />
                            <Row
                              label="Tags"
                              hint={`Curated tags, up to ${MAX_CIRCLE_TAGS}`}
                              action="Open"
                              onClick={() => setActiveTabState("tags")}
                            />
                          </>
                        )}
                        <Row
                          label="Member moderation"
                          hint="Remove, ban, unban and review the member-action audit"
                          action="Open"
                          onClick={() => setActiveTabState("members")}
                        />
                        <UnavailableRow
                          label="Reported content queue"
                          reason="Post/comment reports and Circle-scoped content decisions are not implemented yet."
                        />
                        <UnavailableRow
                          label="Activity log"
                          reason="Circle activity is not recorded on the server yet."
                        />
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Every moderation action above needs server-enforced review workflows.
                        Reports, alerts and spam signals are not persisted or enforced in this
                        build, so this dashboard counts what exists and names what does not.
                      </p>
                    </section>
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
                    {tagError && (
                      <p role="alert" className="text-xs text-destructive">
                        {tagError}
                      </p>
                    )}
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() =>
                          void updateCircleTags({ communityId, tags: tagDraft })
                            .then(() => {
                              setTagError(null);
                              toast({
                                title: "Tags saved",
                                description: "This Circle's tags were updated.",
                              });
                            })
                            .catch((error) =>
                              showError("Couldn't save tags", error, "Please try again."),
                            )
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

                {activeTab === "governance" && (
                  <div className="space-y-5">
                    <section className="rounded-[16px] border p-4 space-y-2">
                      <h4 className="text-sm font-semibold">Separate administration hierarchy</h4>
                      <p className="text-xs text-muted-foreground">
                        Owner, Co-Owner, Admin and Moderator assignments are separate from Circle
                        membership roles and stewardship. Every change is checked and recorded by
                        Supabase.
                      </p>
                      {role === "steward" &&
                        adminRoster &&
                        !adminRoster.admins.some((item) => item.role === "owner") && (
                          <Button size="sm" onClick={() => void bootstrapCircleOwner()}>
                            Establish first Owner
                          </Button>
                        )}
                      {adminRoster?.viewerRole && (
                        <Badge variant="secondary">
                          Your admin role: {adminRoster.viewerRole.replace("_", " ")}
                        </Badge>
                      )}
                    </section>

                    {adminRoster?.viewerRole === "owner" && (
                      <section className="space-y-2 border-t pt-4">
                        <h4 className="text-sm font-semibold">Transfer Owner</h4>
                        <p className="text-xs text-muted-foreground">
                          Transfers the administration Owner assignment only. It does not transfer
                          Circle stewardship.
                        </p>
                        <div className="flex gap-2">
                          <Input
                            value={ownerTransferUsername}
                            onChange={(event) => setOwnerTransferUsername(event.target.value)}
                            placeholder="Active member username"
                            aria-label="New Circle Owner username"
                          />
                          <Button
                            size="sm"
                            disabled={!ownerTransferUsername.trim()}
                            onClick={() => void transferCircleOwner()}
                          >
                            Transfer
                          </Button>
                        </div>
                      </section>
                    )}

                    {adminRoster && adminRoster.viewerRole && (
                      <section className="space-y-3 border-t pt-4">
                        <h4 className="text-sm font-semibold">Administrators</h4>
                        <div className="space-y-2">
                          {adminRoster.admins.map((item) => {
                            const canRevoke =
                              (adminRoster.viewerRole === "owner" && item.role !== "owner") ||
                              (adminRoster.viewerRole === "co_owner" &&
                                (item.role === "admin" || item.role === "moderator") &&
                                adminRoster.viewerCapabilities?.roleAssignment) ||
                              (adminRoster.viewerRole === "admin" &&
                                item.role === "moderator" &&
                                adminRoster.viewerCapabilities?.roleAssignment);
                            return (
                              <div
                                key={item.username}
                                className="flex items-center justify-between gap-3 rounded-lg border p-3"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium">{item.displayName}</p>
                                  <p className="text-xs text-muted-foreground">
                                    @{item.username} · {item.role.replace("_", " ")}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground">
                                    Approval {item.capabilities.membershipApproval ? "on" : "off"} ·
                                    Role assignment{" "}
                                    {item.capabilities.roleAssignment ? "on" : "off"} · Moderation{" "}
                                    {item.capabilities.contentModeration ? "on" : "off"}
                                  </p>
                                </div>
                                {canRevoke && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void revokeAdminAssignment(item.username)}
                                  >
                                    Revoke
                                  </Button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {adminRoster &&
                      (adminRoster.viewerRole === "owner" ||
                        ((adminRoster.viewerRole === "co_owner" ||
                          adminRoster.viewerRole === "admin") &&
                          adminRoster.viewerCapabilities?.roleAssignment)) && (
                        <section className="space-y-3 border-t pt-4">
                          <h4 className="text-sm font-semibold">Assign administration role</h4>
                          <div className="space-y-1.5">
                            <Label htmlFor="circle-admin-username">
                              Existing active Circle member
                            </Label>
                            <Input
                              id="circle-admin-username"
                              value={adminUsernameDraft}
                              onChange={(event) => setAdminUsernameDraft(event.target.value)}
                              placeholder="Member username"
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="circle-admin-role">Role</Label>
                            <select
                              id="circle-admin-role"
                              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                              value={adminRoleDraft}
                              onChange={(event) => {
                                const nextRole = event.target.value as Exclude<
                                  SharedCircleAdminRole,
                                  "owner"
                                >;
                                setAdminRoleDraft(nextRole);
                                if (nextRole === "moderator") {
                                  setAdminCapabilitiesDraft((value) => ({
                                    ...value,
                                    roleAssignment: false,
                                  }));
                                }
                              }}
                            >
                              <option
                                value="co_owner"
                                disabled={adminRoster.viewerRole !== "owner"}
                              >
                                Co-Owner
                              </option>
                              <option value="admin" disabled={adminRoster.viewerRole === "admin"}>
                                Admin (verified Top Poster required)
                              </option>
                              <option value="moderator">Moderator</option>
                            </select>
                          </div>
                          <div className="space-y-2 rounded-lg border p-3">
                            <p className="text-xs font-semibold">Capability permissions</p>
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={adminCapabilitiesDraft.membershipApproval}
                                onChange={(event) =>
                                  setAdminCapabilitiesDraft((value) => ({
                                    ...value,
                                    membershipApproval: event.target.checked,
                                  }))
                                }
                              />
                              Membership approval
                            </label>
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={adminCapabilitiesDraft.roleAssignment}
                                disabled={adminRoleDraft === "moderator"}
                                onChange={(event) =>
                                  setAdminCapabilitiesDraft((value) => ({
                                    ...value,
                                    roleAssignment: event.target.checked,
                                  }))
                                }
                              />
                              Role assignment
                            </label>
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={adminCapabilitiesDraft.contentModeration}
                                onChange={(event) =>
                                  setAdminCapabilitiesDraft((value) => ({
                                    ...value,
                                    contentModeration: event.target.checked,
                                  }))
                                }
                              />
                              Content moderation
                            </label>
                          </div>
                          <Button
                            size="sm"
                            disabled={!adminUsernameDraft.trim()}
                            onClick={() => void saveAdminAssignment()}
                          >
                            Save role and permissions
                          </Button>
                        </section>
                      )}

                    {adminDirectoryError && (
                      <p role="alert" className="text-xs text-destructive">
                        {adminDirectoryError}
                      </p>
                    )}
                    {!adminRoster && !adminDirectoryError && (
                      <p role="status" className="text-xs text-muted-foreground">
                        Loading Circle administration…
                      </p>
                    )}
                    {adminRoster && !adminRoster.viewerRole && role !== "steward" && (
                      <LockedPanel reason="You do not hold an active Circle administration role." />
                    )}
                  </div>
                )}

                {activeTab === "badges" && (
                  <div className="space-y-3">
                    <div
                      role="status"
                      className="rounded-[16px] border border-dashed p-5 space-y-1"
                    >
                      <Badge variant="outline" className="text-muted-foreground">
                        Not assignable
                      </Badge>
                      <p className="text-sm font-medium">
                        Badges come from MindSpool, not from Circle admins.
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Badges are earned automatically from missions and contributions, so stewards
                        cannot mint, grant or revoke them here. No badge catalogue or member badge
                        count is fabricated on this screen.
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
                      These Circle tools are not built yet. They are listed so the gap is visible
                      instead of being implied by a disabled-looking switch.
                    </p>
                    {FEATURE_CARDS.map((feature) => (
                      <div key={feature.name} className="rounded-[16px] border p-4 space-y-1">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-medium">{feature.name}</p>
                          <Badge variant="outline" className="text-muted-foreground">
                            Not available
                          </Badge>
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
      <Badge variant="outline" className="text-muted-foreground">
        Not available
      </Badge>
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
      <Badge variant="outline" className="shrink-0 text-muted-foreground">
        Not available
      </Badge>
    </div>
  );
}
