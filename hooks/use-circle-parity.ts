import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/components/auth/AuthContext";
import { getAuthSession } from "@/lib/auth-token";
import { env } from "@/lib/env";
import { isGuestUser } from "@/lib/user-data";
import type { AdminAssistRuleConfig } from "@/lib/circle-admin-assist";
import {
  createCircleChatChannel,
  decideCircleReport,
  deleteCircleMedia,
  evaluateCircleAdminAssistPreview,
  evaluateCircleBadge,
  issueCircleEnforcement,
  joinCircleChatChannel,
  listCircleMedia,
  listCircleModerationQueue,
  listCircleRules,
  postCircleChatMessage,
  registerCircleMedia,
  resolveCircleEnforcementAppeal,
  revokeCircleEnforcement,
  scheduleCirclePost,
  searchCircleContent,
  submitCircleContentReport,
  submitCircleEnforcementAppeal,
  upsertCircleAdminAssistRule,
  upsertCircleRule,
  type CircleBadgeKey,
  type CircleMediaKind,
  type CircleModerationReason,
  type CircleReportDecision,
  type CircleReportStatus,
} from "@/lib/api/circle-parity";

const PAUSED_REASON =
  "Shared Circle capabilities are paused until migration reconciliation and two-account acceptance pass.";

export interface UseCircleParityOptions {
  communityId: string;
  sharedCircle: boolean;
  canModerate?: boolean;
  mediaKind?: CircleMediaKind;
  moderationStatus?: CircleReportStatus;
  searchQuery?: string;
}

export function useCircleParity({
  communityId,
  sharedCircle,
  canModerate = false,
  mediaKind,
  moderationStatus = "open",
  searchQuery = "",
}: UseCircleParityOptions) {
  const auth = useAuth();
  const user = auth?.user ?? null;
  const ownerId = user?.uid ?? user?.id ?? null;
  const isSignedInAccount = Boolean(ownerId && !isGuestUser(user));
  const queryClient = useQueryClient();

  const moderationQueueEnabled =
    env.apiEnabled && sharedCircle && env.features.sharedCircleModerationQueue;
  const communityContentEnabled =
    env.apiEnabled && sharedCircle && env.features.sharedCircleContent;
  const chatSearchBadgesEnabled =
    env.apiEnabled && sharedCircle && env.features.sharedCirclePlatform;

  async function requireSessionToken(action: string): Promise<string> {
    if (!ownerId || !isSignedInAccount) {
      throw new Error(`Sign in with a full account before ${action}.`);
    }
    const session = await getAuthSession();
    if (!session?.token || session.uid !== ownerId) {
      throw new Error("Your sign-in changed. Sign in again.");
    }
    return session.token;
  }

  const rulesQuery = useQuery({
    queryKey: ["circle-parity", communityId, "rules"],
    enabled: Boolean(communityId) && communityContentEnabled,
    queryFn: async ({ signal }) => {
      const token = isSignedInAccount
        ? (await getAuthSession().catch(() => null))?.token ?? null
        : null;
      return listCircleRules(communityId, token, signal);
    },
    staleTime: 30_000,
  });

  const mediaQuery = useQuery({
    queryKey: ["circle-parity", communityId, "media", mediaKind ?? "all"],
    enabled: Boolean(communityId) && communityContentEnabled && isSignedInAccount,
    queryFn: async ({ signal }) => {
      const token = await requireSessionToken("viewing Circle files");
      return listCircleMedia(communityId, token, mediaKind, signal);
    },
    staleTime: 30_000,
  });

  const moderationQueueQuery = useQuery({
    queryKey: ["circle-parity", communityId, "moderation-queue", moderationStatus],
    enabled:
      Boolean(communityId) && moderationQueueEnabled && canModerate && isSignedInAccount,
    queryFn: async ({ signal }) => {
      const token = await requireSessionToken("viewing the moderation queue");
      return listCircleModerationQueue(communityId, token, moderationStatus, signal);
    },
    staleTime: 15_000,
  });

  const trimmedQuery = searchQuery.trim();
  const searchQueryHook = useQuery({
    queryKey: ["circle-parity", communityId, "search", trimmedQuery],
    enabled:
      Boolean(communityId) &&
      chatSearchBadgesEnabled &&
      isSignedInAccount &&
      trimmedQuery.length >= 2,
    queryFn: async ({ signal }) => {
      const token = await requireSessionToken("searching this Circle");
      return searchCircleContent(communityId, trimmedQuery, token, 20, signal);
    },
    staleTime: 15_000,
  });

  const saveRuleMutation = useMutation({
    mutationFn: async (input: { sortOrder: number; title: string; description?: string }) => {
      if (!communityContentEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("saving a Circle rule");
      return upsertCircleRule(communityId, input, token);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["circle-parity", communityId, "rules"],
      });
    },
  });

  const registerMediaMutation = useMutation({
    mutationFn: async (input: {
      mediaKind: CircleMediaKind;
      title: string;
      description?: string;
      storageBucket: "circle-files" | "circle-photos";
      storagePath: string;
      mimeType: string;
      sizeBytes: number;
      sha256Hex: string;
      isPinned?: boolean;
    }) => {
      if (!communityContentEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("uploading Circle media");
      return registerCircleMedia(communityId, input, token);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["circle-parity", communityId, "media"],
      });
    },
  });

  const deleteMediaMutation = useMutation({
    mutationFn: async (mediaId: string) => {
      if (!communityContentEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("removing Circle media");
      return deleteCircleMedia(communityId, mediaId, token);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["circle-parity", communityId, "media"],
      });
    },
  });

  const schedulePostMutation = useMutation({
    mutationFn: async (input: { title?: string | null; content: string; scheduledFor: string }) => {
      if (!communityContentEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("scheduling a Circle post");
      return scheduleCirclePost(communityId, input, token);
    },
  });

  const decideReportMutation = useMutation({
    mutationFn: async (input: {
      reportId: string;
      decision: CircleReportDecision;
      decisionNote?: string;
    }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("resolving a Circle report");
      return decideCircleReport(
        communityId,
        input.reportId,
        { decision: input.decision, decisionNote: input.decisionNote },
        token,
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["circle-parity", communityId, "moderation-queue"],
      });
    },
  });

  const previewAdminAssistMutation = useMutation({
    mutationFn: async (input: {
      rules: AdminAssistRuleConfig[];
      content: string;
      accountAgeDays: number;
      profileComplete: boolean;
      recentActionsInWindow: number;
    }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("testing Admin Assist rules");
      return evaluateCircleAdminAssistPreview(communityId, input, token);
    },
  });

  const createChannelMutation = useMutation({
    mutationFn: async (input: {
      slug: string;
      title: string;
      topic?: string;
      maxParticipants?: number;
    }) => {
      if (!chatSearchBadgesEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("creating a Circle sub-channel");
      return createCircleChatChannel(communityId, input, token);
    },
  });

  const evaluateBadgeMutation = useMutation({
    mutationFn: async (badgeKey: CircleBadgeKey) => {
      if (!chatSearchBadgesEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("evaluating your Circle badge eligibility");
      return evaluateCircleBadge(communityId, badgeKey, token);
    },
  });

  const joinChannelMutation = useMutation({
    mutationFn: async (channelId: string) => {
      if (!chatSearchBadgesEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("joining a Circle sub-channel");
      return joinCircleChatChannel(communityId, channelId, token);
    },
  });

  const postChannelMessageMutation = useMutation({
    mutationFn: async (input: { channelId: string; id?: string; content: string }) => {
      if (!chatSearchBadgesEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("posting to a Circle sub-channel");
      return postCircleChatMessage(communityId, input.channelId, { id: input.id, content: input.content }, token);
    },
  });

  const submitReportMutation = useMutation({
    mutationFn: async (input: {
      targetType: "post" | "comment";
      targetId: string;
      reasonCode: CircleModerationReason;
      details?: string;
      ruleId?: string | null;
    }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("reporting Circle content");
      return submitCircleContentReport(communityId, input, token);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["circle-parity", communityId, "moderation-queue"],
      });
    },
  });

  const issueEnforcementMutation = useMutation({
    mutationFn: async (input: {
      memberUsername: string;
      enforcementType: "warning" | "mute" | "suspension";
      reasonCode: CircleModerationReason;
      notes?: string;
      durationHours?: number;
      ruleId?: string | null;
    }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("issuing Circle enforcement");
      return issueCircleEnforcement(communityId, input, token);
    },
  });

  const revokeEnforcementMutation = useMutation({
    mutationFn: async (enforcementId: string) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("revoking Circle enforcement");
      return revokeCircleEnforcement(communityId, enforcementId, token);
    },
  });

  const submitEnforcementAppealMutation = useMutation({
    mutationFn: async (input: { enforcementId: string; appealNote: string }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("appealing Circle enforcement");
      return submitCircleEnforcementAppeal(communityId, input.enforcementId, input.appealNote, token);
    },
  });

  const resolveEnforcementAppealMutation = useMutation({
    mutationFn: async (input: { enforcementId: string; outcome: "upheld" | "overturned" }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("resolving Circle enforcement appeal");
      return resolveCircleEnforcementAppeal(communityId, input.enforcementId, input.outcome, token);
    },
  });

  const saveAdminAssistRuleMutation = useMutation({
    mutationFn: async (rule: {
      ruleName: string;
      ruleKind: AdminAssistRuleConfig["ruleKind"];
      threshold?: AdminAssistRuleConfig["threshold"];
      actionMode?: AdminAssistRuleConfig["actionMode"];
      enabled?: boolean;
    }) => {
      if (!moderationQueueEnabled) throw new Error(PAUSED_REASON);
      const token = await requireSessionToken("saving an Admin Assist rule");
      return upsertCircleAdminAssistRule(communityId, rule, token);
    },
  });

  return {
    capabilities: {
      moderationQueue: moderationQueueEnabled,
      communityContent: communityContentEnabled,
      chatSearchBadges: chatSearchBadgesEnabled,
    },
    rules: rulesQuery.data ?? [],
    isLoadingRules: rulesQuery.isLoading,
    rulesError: rulesQuery.error instanceof Error ? rulesQuery.error.message : null,
    media: mediaQuery.data ?? [],
    isLoadingMedia: mediaQuery.isLoading,
    mediaError: mediaQuery.error instanceof Error ? mediaQuery.error.message : null,
    moderationQueue: moderationQueueQuery.data ?? [],
    isLoadingModerationQueue: moderationQueueQuery.isLoading,
    moderationQueueError:
      moderationQueueQuery.error instanceof Error ? moderationQueueQuery.error.message : null,
    searchResults: searchQueryHook.data ?? [],
    isSearching: searchQueryHook.isFetching,
    searchError: searchQueryHook.error instanceof Error ? searchQueryHook.error.message : null,
    saveRule: saveRuleMutation.mutateAsync,
    registerMedia: registerMediaMutation.mutateAsync,
    deleteMedia: deleteMediaMutation.mutateAsync,
    schedulePost: schedulePostMutation.mutateAsync,
    decideReport: decideReportMutation.mutateAsync,
    submitReport: submitReportMutation.mutateAsync,
    issueEnforcement: issueEnforcementMutation.mutateAsync,
    revokeEnforcement: revokeEnforcementMutation.mutateAsync,
    submitEnforcementAppeal: submitEnforcementAppealMutation.mutateAsync,
    resolveEnforcementAppeal: resolveEnforcementAppealMutation.mutateAsync,
    saveAdminAssistRule: saveAdminAssistRuleMutation.mutateAsync,
    previewAdminAssist: previewAdminAssistMutation.mutateAsync,
    createChannel: createChannelMutation.mutateAsync,
    joinChannel: joinChannelMutation.mutateAsync,
    postChannelMessage: postChannelMessageMutation.mutateAsync,
    evaluateBadge: evaluateBadgeMutation.mutateAsync,
  };
}
