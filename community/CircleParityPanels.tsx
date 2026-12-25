import { useState } from "react";
import { ShieldAlert, Search, CalendarClock, BookText, FileText, Award, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useCircleParity } from "@/hooks/use-circle-parity";
import type {
  CircleBadgeKey,
  CircleModerationReason,
  CircleReportDecision,
} from "@/lib/api/circle-parity";
import type { AdminAssistEvaluationResult, AdminAssistRuleConfig } from "@/lib/circle-admin-assist";

const DEFAULT_PREVIEW_RULE: AdminAssistRuleConfig = {
  id: "preview-max-links",
  ruleName: "Link velocity review",
  ruleKind: "max_links",
  actionMode: "review_only",
  enabled: true,
  version: 1,
  threshold: { maxLinks: 2 },
};

export function CircleRulesPanel({
  communityId,
  sharedCircle,
}: {
  communityId: string;
  sharedCircle: boolean;
}) {
  const { capabilities, rules, isLoadingRules, rulesError } = useCircleParity({
    communityId,
    sharedCircle,
  });

  if (!capabilities.communityContent) {
    return (
      <div className="space-y-1.5 rounded-[16px] border border-dashed p-3" role="status">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <BookText className="h-4 w-4 text-muted-foreground" /> Circle rules
          </h3>
          <Badge variant="outline" className="text-muted-foreground">
            Paused
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Ordered Circle rules stay paused until shared Circle content is enabled and verified.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-[16px] border p-4">
      <h3 className="text-sm font-semibold flex items-center gap-1.5">
        <BookText className="h-4 w-4 text-primary" /> Circle rules
      </h3>
      {isLoadingRules && <p className="text-xs text-muted-foreground">Loading Circle rules…</p>}
      {rulesError && <p role="alert" className="text-xs text-destructive">{rulesError}</p>}
      {!isLoadingRules && !rulesError && rules.length === 0 && (
        <p className="text-xs text-muted-foreground">No Circle rules published yet.</p>
      )}
      {rules.length > 0 && (
        <ol className="space-y-2">
          {rules.map((rule) => (
            <li key={rule.id} className="rounded-xl border bg-muted/20 p-3">
              <p className="text-sm font-medium">
                {rule.sortOrder}. {rule.title}{" "}
                <span className="text-[11px] font-normal text-muted-foreground">
                  v{rule.version}
                </span>
              </p>
              {rule.description && (
                <p className="mt-1 text-xs text-muted-foreground">{rule.description}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function CircleMediaGalleryPanel({
  communityId,
  sharedCircle,
  canDelete = false,
}: {
  communityId: string;
  sharedCircle: boolean;
  canDelete?: boolean;
}) {
  const { toast } = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { capabilities, media, isLoadingMedia, mediaError, deleteMedia } = useCircleParity({
    communityId,
    sharedCircle,
  });

  if (!capabilities.communityContent) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold flex items-center gap-1.5">
          <FileText className="h-4 w-4 text-primary" /> Shared Circle files and media
        </h2>
        <Badge variant="secondary">{media.length}</Badge>
      </div>
      {isLoadingMedia && <p className="text-xs text-muted-foreground">Loading Circle files…</p>}
      {mediaError && <p role="alert" className="text-xs text-destructive">{mediaError}</p>}
      {!isLoadingMedia && !mediaError && media.length === 0 && (
        <p className="rounded-[16px] border border-dashed p-5 text-sm text-muted-foreground">
          No shared files or photos uploaded to this Circle yet.
        </p>
      )}
      {media.length > 0 && (
        <ul className="divide-y rounded-[16px] border">
          {media.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{item.title}</p>
                <p className="text-xs text-muted-foreground">
                  {item.mediaKind} · {item.mimeType} · {Math.max(1, Math.round(item.sizeBytes / 1024))} KB
                  {item.isPinned ? " · pinned" : ""}
                </p>
              </div>
              {canDelete && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={deletingId !== null}
                  aria-busy={deletingId === item.id || undefined}
                  onClick={() => {
                    if (deletingId) return;
                    setDeletingId(item.id);
                    void deleteMedia(item.id)
                      .catch((err) =>
                        toast({
                          title: "Couldn't remove file",
                          description: err instanceof Error ? err.message : "Try again.",
                          variant: "destructive",
                        }),
                      )
                      .finally(() => setDeletingId(null));
                  }}
                >
                  {deletingId === item.id ? "Removing…" : "Remove"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CircleChannelsAndSearchPanel({
  communityId,
  sharedCircle,
  isMember,
}: {
  communityId: string;
  sharedCircle: boolean;
  isMember: boolean;
}) {
  const { toast } = useToast();
  const [queryInput, setQueryInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [channelSlug, setChannelSlug] = useState("");
  const [channelTitle, setChannelTitle] = useState("");
  const [activeChannelId, setActiveChannelId] = useState("");
  const [channelJoinedStatus, setChannelJoinedStatus] = useState<string | null>(null);
  const [channelMessageDraft, setChannelMessageDraft] = useState("");
  const [channelMessages, setChannelMessages] = useState<
    Array<{ id: string; content: string; createdAt: string }>
  >([]);
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);
  const [isJoiningChannel, setIsJoiningChannel] = useState(false);
  const [isSendingChannelMessage, setIsSendingChannelMessage] = useState(false);

  const {
    capabilities,
    searchResults,
    isSearching,
    searchError,
    createChannel,
    joinChannel,
    postChannelMessage,
  } = useCircleParity({
    communityId,
    sharedCircle,
    searchQuery: submittedQuery,
  });

  if (!capabilities.chatSearchBadges) {
    return (
      <div className="rounded-[16px] border border-dashed p-4 space-y-1" role="status">
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          <Users className="h-4 w-4 text-muted-foreground" /> Circle sub-channels and search
        </h3>
        <p className="text-xs text-muted-foreground">
          50-member Circle sub-channels and scoped in-Circle search are paused until shared Circle
          platform features are verified and enabled.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-[16px] border p-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          <Search className="h-4 w-4 text-primary" /> Search this Circle
        </h3>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setSubmittedQuery(queryInput);
          }}
        >
          <Input
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="Search posts, rules, and Circle files"
            aria-label="Search inside this Circle"
          />
          <Button type="submit" size="sm" disabled={queryInput.trim().length < 2 || isSearching}>
            {isSearching ? "Searching…" : "Search"}
          </Button>
        </form>
        {searchError && <p role="alert" className="text-xs text-destructive">{searchError}</p>}
        {submittedQuery.trim().length >= 2 && !isSearching && !searchError && (
          <ul className="divide-y rounded-xl border">
            {searchResults.length === 0 ? (
              <li className="p-3 text-xs text-muted-foreground">No matching items in this Circle.</li>
            ) : (
              searchResults.map((result) => (
                <li key={result.id} className="p-3 space-y-0.5">
                  <p className="text-sm font-medium">{result.title}</p>
                  <p className="text-xs text-muted-foreground">{result.snippet}</p>
                </li>
              ))
            )}
          </ul>
        )}
      </div>

      {isMember && (
        <div className="space-y-2 border-t pt-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Create 50-member sub-channel
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              value={channelSlug}
              onChange={(event) => setChannelSlug(event.target.value)}
              placeholder="channel-slug"
              aria-label="Sub-channel slug"
            />
            <Input
              value={channelTitle}
              onChange={(event) => setChannelTitle(event.target.value)}
              placeholder="Channel title"
              aria-label="Sub-channel title"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={!channelSlug.trim() || !channelTitle.trim() || isCreatingChannel}
            aria-busy={isCreatingChannel || undefined}
            onClick={() => {
              if (isCreatingChannel) return;
              setIsCreatingChannel(true);
              void createChannel({
                slug: channelSlug.trim().toLowerCase(),
                title: channelTitle.trim(),
              })
                .then((created) => {
                  setChannelSlug("");
                  setChannelTitle("");
                  setActiveChannelId(created.channelId);
                  setChannelJoinedStatus("active");
                  toast({
                    title: "Sub-channel created",
                    description: `Capped at ${created.maxParticipants} members.`,
                  });
                })
                .catch((err) =>
                  toast({
                    title: "Couldn't create sub-channel",
                    description: err instanceof Error ? err.message : "Try again.",
                    variant: "destructive",
                  }),
                )
                .finally(() => setIsCreatingChannel(false));
            }}
          >
            {isCreatingChannel ? "Creating…" : "Create sub-channel"}
          </Button>

          <div className="space-y-2 border-t pt-3">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Join & post in sub-channel
            </h5>
            <div className="flex gap-2">
              <Input
                value={activeChannelId}
                onChange={(event) => {
                  setActiveChannelId(event.target.value);
                  setChannelJoinedStatus(null);
                }}
                placeholder="Sub-channel ID"
                aria-label="Sub-channel ID"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!activeChannelId.trim() || isJoiningChannel}
                aria-busy={isJoiningChannel || undefined}
                onClick={() => {
                  if (isJoiningChannel) return;
                  setIsJoiningChannel(true);
                  void joinChannel(activeChannelId.trim())
                    .then((status) => {
                      setChannelJoinedStatus(status);
                      toast({ title: "Joined sub-channel", description: `Membership: ${status}.` });
                    })
                    .catch((err) =>
                      toast({
                        title: "Couldn't join sub-channel",
                        description: err instanceof Error ? err.message : "Try again.",
                        variant: "destructive",
                      }),
                    )
                    .finally(() => setIsJoiningChannel(false));
                }}
              >
                {isJoiningChannel ? "Joining…" : "Join channel"}
              </Button>
            </div>
            {channelJoinedStatus && (
              <p role="status" className="text-xs text-muted-foreground">
                Active sub-channel status: {channelJoinedStatus}
              </p>
            )}
            <div className="flex gap-2">
              <Input
                value={channelMessageDraft}
                onChange={(event) => setChannelMessageDraft(event.target.value)}
                placeholder="Write a message to this sub-channel"
                aria-label="Sub-channel message"
              />
              <Button
                size="sm"
                disabled={!activeChannelId.trim() || !channelMessageDraft.trim() || isSendingChannelMessage}
                aria-busy={isSendingChannelMessage || undefined}
                onClick={() => {
                  if (isSendingChannelMessage) return;
                  setIsSendingChannelMessage(true);
                  void postChannelMessage({
                    channelId: activeChannelId.trim(),
                    content: channelMessageDraft.trim(),
                  })
                    .then((sent) => {
                      setChannelMessageDraft("");
                      setChannelMessages((prev) => [
                        ...prev,
                        { id: sent.id, content: sent.content, createdAt: sent.createdAt },
                      ]);
                    })
                    .catch((err) =>
                      toast({
                        title: "Couldn't send message",
                        description: err instanceof Error ? err.message : "Try again.",
                        variant: "destructive",
                      }),
                    )
                    .finally(() => setIsSendingChannelMessage(false));
                }}
              >
                {isSendingChannelMessage ? "Sending…" : "Send"}
              </Button>
            </div>
            {channelMessages.length > 0 && (
              <ul className="divide-y rounded-xl border">
                {channelMessages.map((msg) => (
                  <li key={msg.id} className="p-2 text-xs">
                    {msg.content}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CircleBadgeEvidenceSection({
  communityId,
  sharedCircle,
}: {
  communityId: string;
  sharedCircle: boolean;
}) {
  const { toast } = useToast();
  const { capabilities, evaluateBadge } = useCircleParity({ communityId, sharedCircle });
  const [lastResult, setLastResult] = useState<string | null>(null);
  const [checkingBadge, setCheckingBadge] = useState<CircleBadgeKey | null>(null);

  if (!capabilities.chatSearchBadges) return null;

  const badgeKeys: { key: CircleBadgeKey; label: string }[] = [
    { key: "rising_contributor", label: "Rising Contributor" },
    { key: "visual_storyteller", label: "Visual Storyteller" },
    { key: "group_expert", label: "Group Expert" },
  ];

  return (
    <section className="rounded-[16px] border p-4 space-y-3">
      <h4 className="text-sm font-semibold flex items-center gap-1.5">
        <Award className="h-4 w-4 text-primary" /> Verify your automatic badge eligibility
      </h4>
      <div className="flex flex-wrap gap-2">
        {badgeKeys.map((badge) => (
          <Button
            key={badge.key}
            size="sm"
            variant="outline"
            disabled={checkingBadge !== null}
            aria-busy={checkingBadge === badge.key || undefined}
            onClick={() => {
              if (checkingBadge) return;
              setCheckingBadge(badge.key);
              void evaluateBadge(badge.key)
                .then((res) =>
                  setLastResult(
                    res.awarded
                      ? `${badge.label} verified and awarded from contribution evidence.`
                      : `${badge.label} criteria not met yet.`,
                  ),
                )
                .catch((err) =>
                  toast({
                    title: "Badge check failed",
                    description: err instanceof Error ? err.message : "Try again.",
                    variant: "destructive",
                  }),
                )
                .finally(() => setCheckingBadge(null));
            }}
          >
            {checkingBadge === badge.key ? `Checking ${badge.label}…` : `Check ${badge.label}`}
          </Button>
        ))}
      </div>
      {lastResult && <p role="status" className="text-xs text-muted-foreground">{lastResult}</p>}
    </section>
  );
}

export function CircleAdminParityControls({
  communityId,
  sharedCircle,
  canModerate,
}: {
  communityId: string;
  sharedCircle: boolean;
  canModerate: boolean;
}) {
  const { toast } = useToast();
  const {
    capabilities,
    moderationQueue,
    isLoadingModerationQueue,
    moderationQueueError,
    decideReport,
    issueEnforcement,
    revokeEnforcement,
    resolveEnforcementAppeal,
    saveAdminAssistRule,
    previewAdminAssist,
    saveRule,
    schedulePost,
  } = useCircleParity({
    communityId,
    sharedCircle,
    canModerate,
  });

  const [ruleTitle, setRuleTitle] = useState("");
  const [ruleDescription, setRuleDescription] = useState("");
  const [scheduledContent, setScheduledContent] = useState("");
  const [scheduledFor, setScheduledFor] = useState("");
  const [assistSample, setAssistSample] = useState("");
  const [assistResult, setAssistResult] = useState<AdminAssistEvaluationResult | null>(null);
  const [enforceUsername, setEnforceUsername] = useState("");
  const [enforceType, setEnforceType] = useState<"warning" | "mute" | "suspension">("mute");
  const [enforceReason, setEnforceReason] = useState<CircleModerationReason>("spam");
  const [enforceHours, setEnforceHours] = useState("24");
  const [enforceNotes, setEnforceNotes] = useState("");
  const [issuedEnforcements, setIssuedEnforcements] = useState<
    Array<{ id: string; username: string; enforcementType: string; expiresAt: string | null }>
  >([]);
  const [decidingReportId, setDecidingReportId] = useState<string | null>(null);
  const [isPreviewingAssist, setIsPreviewingAssist] = useState(false);
  const [isSavingAssistRule, setIsSavingAssistRule] = useState(false);
  const [isIssuingEnforcement, setIsIssuingEnforcement] = useState(false);
  const [busyEnforcementId, setBusyEnforcementId] = useState<string | null>(null);
  const [isSavingRule, setIsSavingRule] = useState(false);
  const [isSchedulingPost, setIsSchedulingPost] = useState(false);

  const decide = (reportId: string, decision: CircleReportDecision) => {
    if (decidingReportId) return;
    setDecidingReportId(reportId);
    void decideReport({ reportId, decision })
      .then(() =>
        toast({ title: "Report updated", description: `Marked as ${decision}.` }),
      )
      .catch((err) =>
        toast({
          title: "Decision failed",
          description: err instanceof Error ? err.message : "Try again.",
          variant: "destructive",
        }),
      )
      .finally(() => setDecidingReportId(null));
  };

  if (!capabilities.moderationQueue && !capabilities.communityContent) {
    return (
      <section className="space-y-2 border-t pt-5" role="status">
        <h4 className="text-sm font-semibold flex items-center gap-1.5">
          <ShieldAlert className="h-4 w-4 text-muted-foreground" /> Circle moderation queue, rules & scheduling
        </h4>
        <p className="text-xs text-muted-foreground">
          Reported-content queues, Admin Assist rules, ordered Circle rules, and scheduled posts are
          paused until their migration proposals and release gates are approved.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-5 border-t pt-5">
      {capabilities.moderationQueue && canModerate && (
        <section className="space-y-3 rounded-[16px] border p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">Moderation queue</h4>
            <Badge variant="secondary">{moderationQueue.length}</Badge>
          </div>
          {isLoadingModerationQueue && <p className="text-xs text-muted-foreground">Loading queue…</p>}
          {moderationQueueError && (
            <p role="alert" className="text-xs text-destructive">{moderationQueueError}</p>
          )}
          {!isLoadingModerationQueue && moderationQueue.length === 0 && (
            <p className="text-xs text-muted-foreground">No open Circle reports.</p>
          )}
          {moderationQueue.length > 0 && (
            <ul className="divide-y">
              {moderationQueue.map((report) => (
                <li key={report.id} className="space-y-2 py-2">
                  <div>
                    <p className="text-sm font-medium">
                      {report.targetType} · {report.reasonCode.replaceAll("_", " ")}
                    </p>
                    {report.details && (
                      <p className="text-xs text-muted-foreground">{report.details}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={decidingReportId !== null}
                      aria-busy={decidingReportId === report.id || undefined}
                      onClick={() => decide(report.id, "removed")}
                    >
                      Remove
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={decidingReportId !== null}
                      aria-busy={decidingReportId === report.id || undefined}
                      onClick={() => decide(report.id, "dismissed")}
                    >
                      Dismiss
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={decidingReportId !== null}
                      aria-busy={decidingReportId === report.id || undefined}
                      onClick={() => decide(report.id, "escalated")}
                    >
                      Escalate
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-2 border-t pt-3">
            <Label htmlFor="admin-assist-sample" className="text-xs font-semibold">
              Admin Assist rule dry-run
            </Label>
            <div className="flex gap-2">
              <Input
                id="admin-assist-sample"
                value={assistSample}
                onChange={(event) => setAssistSample(event.target.value)}
                placeholder="Paste sample text to evaluate against link rules"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!assistSample.trim() || isPreviewingAssist}
                aria-busy={isPreviewingAssist || undefined}
                onClick={() => {
                  if (isPreviewingAssist) return;
                  setIsPreviewingAssist(true);
                  void previewAdminAssist({
                    rules: [DEFAULT_PREVIEW_RULE],
                    content: assistSample,
                    accountAgeDays: 3,
                    profileComplete: true,
                    recentActionsInWindow: 1,
                  })
                    .then(setAssistResult)
                    .catch((err) =>
                      toast({
                        title: "Preview failed",
                        description: err instanceof Error ? err.message : "Try again.",
                        variant: "destructive",
                      }),
                    )
                    .finally(() => setIsPreviewingAssist(false));
                }}
              >
                {isPreviewingAssist ? "Previewing…" : "Preview"}
              </Button>
            </div>
            {assistResult && (
              <p role="status" className="text-xs text-muted-foreground">
                Outcome: <span className="font-medium">{assistResult.outcome}</span>
                {assistResult.matches.length > 0
                  ? ` — ${assistResult.matches.map((m) => m.reason).join("; ")}`
                  : " — No configured rules matched."}
              </p>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={isSavingAssistRule}
              aria-busy={isSavingAssistRule || undefined}
              onClick={() => {
                if (isSavingAssistRule) return;
                setIsSavingAssistRule(true);
                void saveAdminAssistRule({
                  ruleName: DEFAULT_PREVIEW_RULE.ruleName,
                  ruleKind: DEFAULT_PREVIEW_RULE.ruleKind,
                  threshold: DEFAULT_PREVIEW_RULE.threshold,
                  actionMode: DEFAULT_PREVIEW_RULE.actionMode,
                  enabled: DEFAULT_PREVIEW_RULE.enabled,
                })
                  .then(() =>
                    toast({
                      title: "Admin Assist rule saved",
                      description: DEFAULT_PREVIEW_RULE.ruleName,
                    }),
                  )
                  .catch((err) =>
                    toast({
                      title: "Couldn't save Admin Assist rule",
                      description: err instanceof Error ? err.message : "Try again.",
                      variant: "destructive",
                    }),
                  )
                  .finally(() => setIsSavingAssistRule(false));
              }}
            >
              {isSavingAssistRule ? "Saving rule…" : "Save Admin Assist rule"}
            </Button>
          </div>

          <div className="space-y-2 border-t pt-3">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Member warnings, mutes & suspensions
            </h5>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={enforceUsername}
                onChange={(event) => setEnforceUsername(event.target.value)}
                placeholder="Member username"
                aria-label="Target member username"
              />
              <select
                aria-label="Enforcement type"
                value={enforceType}
                onChange={(event) =>
                  setEnforceType(event.target.value as "warning" | "mute" | "suspension")
                }
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                <option value="warning">Warning</option>
                <option value="mute">Timed mute</option>
                <option value="suspension">Timed suspension</option>
              </select>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                aria-label="Enforcement reason"
                value={enforceReason}
                onChange={(event) => setEnforceReason(event.target.value as CircleModerationReason)}
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                <option value="spam">Spam</option>
                <option value="harassment">Harassment</option>
                <option value="safety">Safety</option>
                <option value="off_topic">Off topic</option>
                <option value="repeated_disruption">Repeated disruption</option>
                <option value="other">Other</option>
              </select>
              {enforceType !== "warning" && (
                <Input
                  type="number"
                  min={1}
                  max={720}
                  value={enforceHours}
                  onChange={(event) => setEnforceHours(event.target.value)}
                  placeholder="Duration (hours)"
                  aria-label="Enforcement duration hours"
                />
              )}
            </div>
            <Input
              value={enforceNotes}
              onChange={(event) => setEnforceNotes(event.target.value)}
              placeholder="Audit note"
              aria-label="Enforcement audit note"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!enforceUsername.trim() || isIssuingEnforcement}
              aria-busy={isIssuingEnforcement || undefined}
              onClick={() => {
                if (isIssuingEnforcement) return;
                const parsedHours = Number(enforceHours);
                if (enforceType !== "warning" && (!Number.isFinite(parsedHours) || parsedHours < 1)) {
                  toast({
                    title: "Duration required",
                    description: "Enter at least 1 hour for mutes or suspensions.",
                    variant: "destructive",
                  });
                  return;
                }
                setIsIssuingEnforcement(true);
                const username = enforceUsername.trim();
                void issueEnforcement({
                  memberUsername: username,
                  enforcementType: enforceType,
                  reasonCode: enforceReason,
                  notes: enforceNotes.trim(),
                  ...(enforceType !== "warning" ? { durationHours: parsedHours } : {}),
                })
                  .then((created) => {
                    setIssuedEnforcements((prev) => [
                      {
                        id: created.id,
                        username,
                        enforcementType: created.enforcementType,
                        expiresAt: created.expiresAt,
                      },
                      ...prev,
                    ]);
                    setEnforceUsername("");
                    setEnforceNotes("");
                    toast({
                      title: "Enforcement issued",
                      description: `${created.enforcementType} applied to @${username}.`,
                    });
                  })
                  .catch((err) =>
                    toast({
                      title: "Enforcement failed",
                      description: err instanceof Error ? err.message : "Try again.",
                      variant: "destructive",
                    }),
                  )
                  .finally(() => setIsIssuingEnforcement(false));
              }}
            >
              {isIssuingEnforcement ? "Issuing…" : "Issue enforcement"}
            </Button>

            {issuedEnforcements.length > 0 && (
              <ul className="divide-y rounded-xl border">
                {issuedEnforcements.map((item) => (
                  <li key={item.id} className="space-y-1.5 p-2.5 text-xs">
                    <p className="font-medium">
                      @{item.username} · {item.enforcementType}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyEnforcementId !== null}
                        aria-busy={busyEnforcementId === item.id || undefined}
                        onClick={() => {
                          if (busyEnforcementId) return;
                          setBusyEnforcementId(item.id);
                          void revokeEnforcement(item.id)
                            .then(() => {
                              setIssuedEnforcements((prev) => prev.filter((row) => row.id !== item.id));
                              toast({ title: "Enforcement revoked" });
                            })
                            .catch((err) =>
                              toast({
                                title: "Revoke failed",
                                description: err instanceof Error ? err.message : "Try again.",
                                variant: "destructive",
                              }),
                            )
                            .finally(() => setBusyEnforcementId(null));
                        }}
                      >
                        Revoke
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busyEnforcementId !== null}
                        aria-busy={busyEnforcementId === item.id || undefined}
                        onClick={() => {
                          if (busyEnforcementId) return;
                          setBusyEnforcementId(item.id);
                          void resolveEnforcementAppeal({ enforcementId: item.id, outcome: "overturned" })
                            .then(() => {
                              setIssuedEnforcements((prev) => prev.filter((row) => row.id !== item.id));
                              toast({ title: "Appeal overturned" });
                            })
                            .catch((err) =>
                              toast({
                                title: "Appeal resolution failed",
                                description: err instanceof Error ? err.message : "Try again.",
                                variant: "destructive",
                              }),
                            )
                            .finally(() => setBusyEnforcementId(null));
                        }}
                      >
                        Overturn appeal
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {capabilities.communityContent && (
        <section className="space-y-3 rounded-[16px] border p-4">
          <h4 className="text-sm font-semibold flex items-center gap-1.5">
            <CalendarClock className="h-4 w-4 text-primary" /> Rules & scheduled posts
          </h4>
          <div className="space-y-2">
            <Input
              value={ruleTitle}
              onChange={(event) => setRuleTitle(event.target.value)}
              placeholder="Rule title (e.g. Cite primary evidence)"
              aria-label="New Circle rule title"
            />
            <Input
              value={ruleDescription}
              onChange={(event) => setRuleDescription(event.target.value)}
              placeholder="Optional rule description"
              aria-label="New Circle rule description"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!ruleTitle.trim() || isSavingRule}
              aria-busy={isSavingRule || undefined}
              onClick={() => {
                if (isSavingRule) return;
                setIsSavingRule(true);
                void saveRule({
                  sortOrder: 1,
                  title: ruleTitle.trim(),
                  description: ruleDescription.trim(),
                })
                  .then(() => {
                    setRuleTitle("");
                    setRuleDescription("");
                    toast({ title: "Circle rule saved" });
                  })
                  .catch((err) =>
                    toast({
                      title: "Couldn't save rule",
                      description: err instanceof Error ? err.message : "Try again.",
                      variant: "destructive",
                    }),
                  )
                  .finally(() => setIsSavingRule(false));
              }}
            >
              {isSavingRule ? "Saving…" : "Save rule"}
            </Button>
          </div>

          <div className="space-y-2 border-t pt-3">
            <Textarea
              value={scheduledContent}
              onChange={(event) => setScheduledContent(event.target.value)}
              placeholder="Scheduled Circle post content"
              aria-label="Scheduled Circle post content"
              className="min-h-[68px]"
            />
            <Input
              type="datetime-local"
              value={scheduledFor}
              onChange={(event) => setScheduledFor(event.target.value)}
              aria-label="Schedule publish date and time"
            />
            <Button
              size="sm"
              disabled={!scheduledContent.trim() || !scheduledFor || isSchedulingPost}
              aria-busy={isSchedulingPost || undefined}
              onClick={() => {
                if (isSchedulingPost) return;
                setIsSchedulingPost(true);
                void schedulePost({
                  content: scheduledContent.trim(),
                  scheduledFor: new Date(scheduledFor).toISOString(),
                })
                  .then(() => {
                    setScheduledContent("");
                    setScheduledFor("");
                    toast({ title: "Post scheduled" });
                  })
                  .catch((err) =>
                    toast({
                      title: "Couldn't schedule post",
                      description: err instanceof Error ? err.message : "Try again.",
                      variant: "destructive",
                    }),
                  )
                  .finally(() => setIsSchedulingPost(false));
              }}
            >
              {isSchedulingPost ? "Scheduling…" : "Schedule post"}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
