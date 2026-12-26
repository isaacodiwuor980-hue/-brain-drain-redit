import type {
  AdminAssistEvaluationResult,
  AdminAssistRuleConfig,
} from "../circle-admin-assist";
import { api, ApiError } from "../api-client";

export type CircleModerationReason =
  | "spam"
  | "harassment"
  | "safety"
  | "off_topic"
  | "repeated_disruption"
  | "other";

export type CircleReportDecision = "removed" | "dismissed" | "escalated";
export type CircleReportStatus = "open" | "removed" | "dismissed" | "escalated" | "all";
export type CircleMediaKind = "file" | "photo";
export type CircleBadgeKey = "rising_contributor" | "visual_storyteller" | "group_expert";

export interface CircleRuleItem {
  id: string;
  sortOrder: number;
  title: string;
  description: string;
  version: number;
}

export interface CircleMediaItem {
  id: string;
  mediaKind: CircleMediaKind;
  title: string;
  description: string;
  storagePath: string;
  mimeType: string;
  sizeBytes: number;
  isPinned: boolean;
  createdAt: string;
}

export interface CircleModerationQueueItem {
  id: string;
  targetType: "post" | "comment" | string;
  targetId: string;
  reasonCode: string;
  details: string;
  status: string;
  createdAt: string;
}

export interface CircleSearchResultItem {
  id: string;
  kind: string;
  title: string;
  snippet: string;
  createdAt: string;
}

export interface CircleScheduledPostItem {
  id: string;
  scheduledFor: string;
  status: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function requireToken(token: string, action: string): string {
  if (!token || !token.trim()) {
    throw new Error(`Sign in before ${action}.`);
  }
  return token;
}

function requireIdempotencyKey(supplied?: string): string {
  const candidate = supplied ?? crypto.randomUUID();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate)) {
    throw new Error("Circle request ID must be a UUID.");
  }
  return candidate;
}

function authHeaders(token: string, action: string) {
  return { Authorization: `Bearer ${requireToken(token, action)}` };
}

function idempotentHeaders(token: string, action: string, idempotencyKey?: string) {
  return {
    ...authHeaders(token, action),
    "Idempotency-Key": requireIdempotencyKey(idempotencyKey),
  };
}

export function isCircleParityFeatureDisabled(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 404 &&
    isRecord(error.body) &&
    error.body.code === "FEATURE_DISABLED"
  );
}

export async function listCircleRules(
  communityId: string,
  token?: string | null,
  signal?: AbortSignal,
): Promise<CircleRuleItem[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/rules`,
    {
      cache: "no-store",
      retries: 0,
      signal,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.rules)) {
    throw new Error("Invalid Circle rules response.");
  }
  return response.rules.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.sortOrder !== "number" ||
      typeof item.title !== "string" ||
      typeof item.description !== "string" ||
      typeof item.version !== "number"
    ) {
      throw new Error("Invalid Circle rule entry.");
    }
    return {
      id: item.id,
      sortOrder: item.sortOrder,
      title: item.title,
      description: item.description,
      version: item.version,
    };
  });
}

export async function upsertCircleRule(
  communityId: string,
  input: { sortOrder: number; title: string; description?: string },
  token: string,
): Promise<string> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/rules`,
    {
      method: "PUT",
      json: {
        sortOrder: input.sortOrder,
        title: input.title,
        description: input.description ?? "",
      },
      headers: authHeaders(token, "updating Circle rules"),
      retries: 0,
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.ruleId !== "string") {
    throw new Error("Invalid Circle rule update response.");
  }
  return response.ruleId;
}

export async function listCircleMedia(
  communityId: string,
  token: string,
  kind?: CircleMediaKind,
  signal?: AbortSignal,
): Promise<CircleMediaItem[]> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/media${query}`,
    {
      cache: "no-store",
      retries: 0,
      signal,
      headers: authHeaders(token, "reading Circle files"),
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.items)) {
    throw new Error("Invalid Circle media response.");
  }
  return response.items.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      (item.mediaKind !== "file" && item.mediaKind !== "photo") ||
      typeof item.title !== "string" ||
      typeof item.description !== "string" ||
      typeof item.storagePath !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.sizeBytes !== "number" ||
      typeof item.isPinned !== "boolean" ||
      typeof item.createdAt !== "string"
    ) {
      throw new Error("Invalid Circle media entry.");
    }
    return {
      id: item.id,
      mediaKind: item.mediaKind,
      title: item.title,
      description: item.description,
      storagePath: item.storagePath,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      isPinned: item.isPinned,
      createdAt: item.createdAt,
    };
  });
}

export async function registerCircleMedia(
  communityId: string,
  input: {
    mediaKind: CircleMediaKind;
    title: string;
    description?: string;
    storageBucket: "circle-files" | "circle-photos";
    storagePath: string;
    mimeType: string;
    sizeBytes: number;
    sha256Hex: string;
    isPinned?: boolean;
  },
  token: string,
  idempotencyKey?: string,
): Promise<Pick<CircleMediaItem, "id" | "mediaKind" | "storagePath" | "isPinned" | "createdAt">> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/media`,
    {
      mediaKind: input.mediaKind,
      title: input.title,
      description: input.description ?? "",
      storageBucket: input.storageBucket,
      storagePath: input.storagePath,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sha256Hex: input.sha256Hex,
      isPinned: input.isPinned ?? false,
    },
    { headers: idempotentHeaders(token, "uploading Circle media", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.item)) {
    throw new Error("Invalid Circle media upload response.");
  }
  const { item } = response;
  if (
    typeof item.id !== "string" ||
    (item.mediaKind !== "file" && item.mediaKind !== "photo") ||
    typeof item.storagePath !== "string" ||
    typeof item.isPinned !== "boolean" ||
    typeof item.createdAt !== "string"
  ) {
    throw new Error("Invalid registered Circle media item.");
  }
  return {
    id: item.id,
    mediaKind: item.mediaKind,
    storagePath: item.storagePath,
    isPinned: item.isPinned,
    createdAt: item.createdAt,
  };
}

export async function deleteCircleMedia(
  communityId: string,
  mediaId: string,
  token: string,
): Promise<boolean> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/media/${encodeURIComponent(mediaId)}`,
    { method: "DELETE", headers: authHeaders(token, "deleting Circle media"), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.deleted !== "boolean") {
    throw new Error("Invalid Circle media delete response.");
  }
  return response.deleted;
}

export async function scheduleCirclePost(
  communityId: string,
  input: { title?: string | null; content: string; scheduledFor: string },
  token: string,
  idempotencyKey?: string,
): Promise<CircleScheduledPostItem> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/scheduled-posts`,
    {
      title: input.title ?? null,
      content: input.content,
      scheduledFor: input.scheduledFor,
    },
    { headers: idempotentHeaders(token, "scheduling a Circle post", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.scheduledPost)) {
    throw new Error("Invalid scheduled Circle post response.");
  }
  const post = response.scheduledPost;
  if (
    typeof post.id !== "string" ||
    typeof post.scheduledFor !== "string" ||
    typeof post.status !== "string"
  ) {
    throw new Error("Invalid scheduled Circle post item.");
  }
  return { id: post.id, scheduledFor: post.scheduledFor, status: post.status };
}

export async function listCircleModerationQueue(
  communityId: string,
  token: string,
  status: CircleReportStatus = "open",
  signal?: AbortSignal,
): Promise<CircleModerationQueueItem[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/moderation-queue?status=${encodeURIComponent(status)}`,
    {
      cache: "no-store",
      retries: 0,
      signal,
      headers: authHeaders(token, "reading the moderation queue"),
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.reports)) {
    throw new Error("Invalid Circle moderation queue response.");
  }
  return response.reports.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.targetType !== "string" ||
      typeof item.targetId !== "string" ||
      typeof item.reasonCode !== "string" ||
      typeof item.details !== "string" ||
      typeof item.status !== "string" ||
      typeof item.createdAt !== "string"
    ) {
      throw new Error("Invalid Circle moderation queue entry.");
    }
    return {
      id: item.id,
      targetType: item.targetType,
      targetId: item.targetId,
      reasonCode: item.reasonCode,
      details: item.details,
      status: item.status,
      createdAt: item.createdAt,
    };
  });
}

export async function decideCircleReport(
  communityId: string,
  reportId: string,
  input: { decision: CircleReportDecision; decisionNote?: string; policyVersion?: string },
  token: string,
  idempotencyKey?: string,
): Promise<CircleReportDecision> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/moderation-queue/${encodeURIComponent(reportId)}/decision`,
    {
      decision: input.decision,
      decisionNote: input.decisionNote ?? "",
      policyVersion: input.policyVersion ?? "v1",
    },
    { headers: idempotentHeaders(token, "resolving a Circle report", idempotencyKey), retries: 0 },
  );
  if (
    !isRecord(response) ||
    response.source !== "supabase" ||
    (response.decision !== "removed" && response.decision !== "dismissed" && response.decision !== "escalated")
  ) {
    throw new Error("Invalid Circle report decision response.");
  }
  return response.decision;
}

export async function submitCircleContentReport(
  communityId: string,
  input: {
    targetType: "post" | "comment";
    targetId: string;
    reasonCode: CircleModerationReason;
    details?: string;
    ruleId?: string | null;
  },
  token: string,
  idempotencyKey?: string,
): Promise<{ id: string; status: string; createdAt: string }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/reports`,
    {
      targetType: input.targetType,
      targetId: input.targetId,
      reasonCode: input.reasonCode,
      details: input.details ?? "",
      ruleId: input.ruleId ?? null,
    },
    { headers: idempotentHeaders(token, "submitting a Circle report", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.report)) {
    throw new Error("Invalid Circle report response.");
  }
  const { report } = response;
  if (
    typeof report.id !== "string" ||
    typeof report.status !== "string" ||
    typeof report.createdAt !== "string"
  ) {
    throw new Error("Invalid submitted Circle report payload.");
  }
  return { id: report.id, status: report.status, createdAt: report.createdAt };
}

export async function issueCircleEnforcement(
  communityId: string,
  input: {
    memberUsername: string;
    enforcementType: "warning" | "mute" | "suspension";
    reasonCode: CircleModerationReason;
    notes?: string;
    durationHours?: number;
    ruleId?: string | null;
  },
  token: string,
  idempotencyKey?: string,
): Promise<{ id: string; enforcementType: string; expiresAt: string | null; createdAt: string }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/enforcements`,
    {
      memberUsername: input.memberUsername,
      enforcementType: input.enforcementType,
      reasonCode: input.reasonCode,
      notes: input.notes ?? "",
      ...(typeof input.durationHours === "number" ? { durationHours: input.durationHours } : {}),
      ...(input.ruleId !== undefined ? { ruleId: input.ruleId } : {}),
    },
    { headers: idempotentHeaders(token, "issuing Circle enforcement", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.enforcement)) {
    throw new Error("Invalid Circle enforcement response.");
  }
  const e = response.enforcement;
  if (
    typeof e.id !== "string" ||
    typeof e.enforcementType !== "string" ||
    (e.expiresAt !== null && typeof e.expiresAt !== "string") ||
    typeof e.createdAt !== "string"
  ) {
    throw new Error("Invalid Circle enforcement entry.");
  }
  return {
    id: e.id,
    enforcementType: e.enforcementType,
    expiresAt: e.expiresAt,
    createdAt: e.createdAt,
  };
}

export async function revokeCircleEnforcement(
  communityId: string,
  enforcementId: string,
  token: string,
  idempotencyKey?: string,
): Promise<boolean> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/enforcements/${encodeURIComponent(enforcementId)}`,
    { method: "DELETE", headers: idempotentHeaders(token, "revoking Circle enforcement", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.revoked !== "boolean") {
    throw new Error("Invalid Circle enforcement revoke response.");
  }
  return response.revoked;
}

export async function submitCircleEnforcementAppeal(
  communityId: string,
  enforcementId: string,
  appealNote: string,
  token: string,
  idempotencyKey?: string,
): Promise<boolean> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/enforcements/${encodeURIComponent(enforcementId)}/appeal`,
    { appealNote },
    { headers: idempotentHeaders(token, "submitting an enforcement appeal", idempotencyKey), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.appealed !== "boolean") {
    throw new Error("Invalid enforcement appeal response.");
  }
  return response.appealed;
}

export async function resolveCircleEnforcementAppeal(
  communityId: string,
  enforcementId: string,
  outcome: "upheld" | "overturned",
  token: string,
  idempotencyKey?: string,
): Promise<"upheld" | "overturned"> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/enforcements/${encodeURIComponent(enforcementId)}/appeal/resolve`,
    { outcome },
    { headers: idempotentHeaders(token, "resolving an enforcement appeal", idempotencyKey), retries: 0 },
  );
  if (
    !isRecord(response) ||
    response.source !== "supabase" ||
    (response.outcome !== "upheld" && response.outcome !== "overturned")
  ) {
    throw new Error("Invalid appeal resolution response.");
  }
  return response.outcome;
}

export async function upsertCircleAdminAssistRule(
  communityId: string,
  rule: {
    ruleName: string;
    ruleKind: AdminAssistRuleConfig["ruleKind"];
    threshold?: AdminAssistRuleConfig["threshold"];
    actionMode?: AdminAssistRuleConfig["actionMode"];
    enabled?: boolean;
  },
  token: string,
): Promise<string> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admin-assist/rules`,
    {
      method: "PUT",
      json: {
        ruleName: rule.ruleName,
        ruleKind: rule.ruleKind,
        threshold: rule.threshold ?? {},
        actionMode: rule.actionMode ?? "review_only",
        enabled: rule.enabled ?? false,
      },
      headers: authHeaders(token, "updating Admin Assist rules"),
      retries: 0,
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.ruleId !== "string") {
    throw new Error("Invalid Admin Assist rule response.");
  }
  return response.ruleId;
}

export async function evaluateCircleAdminAssistPreview(
  communityId: string,
  input: {
    rules: AdminAssistRuleConfig[];
    content: string;
    accountAgeDays: number;
    profileComplete: boolean;
    recentActionsInWindow: number;
  },
  token: string,
): Promise<AdminAssistEvaluationResult & { communityId: string }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admin-assist/evaluate`,
    input,
    { headers: authHeaders(token, "evaluating Admin Assist rules"), retries: 0 },
  );
  if (
    !isRecord(response) ||
    response.source !== "policy_evaluator_v1" ||
    typeof response.communityId !== "string" ||
    (response.outcome !== "allow" && response.outcome !== "review_only" && response.outcome !== "hold_queue") ||
    !Array.isArray(response.matches)
  ) {
    throw new Error("Invalid Admin Assist evaluation response.");
  }
  return {
    communityId: response.communityId,
    outcome: response.outcome,
    matches: response.matches as AdminAssistEvaluationResult["matches"],
  };
}

export async function createCircleChatChannel(
  communityId: string,
  input: { slug: string; title: string; topic?: string; maxParticipants?: number },
  token: string,
  idempotencyKey?: string,
): Promise<{ channelId: string; maxParticipants: number }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/chat-channels`,
    {
      slug: input.slug,
      title: input.title,
      topic: input.topic ?? "",
      maxParticipants: input.maxParticipants ?? 50,
    },
    { headers: idempotentHeaders(token, "creating a Circle chat channel", idempotencyKey), retries: 0 },
  );
  if (
    !isRecord(response) ||
    response.source !== "supabase" ||
    typeof response.channelId !== "string" ||
    typeof response.maxParticipants !== "number"
  ) {
    throw new Error("Invalid Circle chat channel response.");
  }
  return { channelId: response.channelId, maxParticipants: response.maxParticipants };
}

export async function joinCircleChatChannel(
  communityId: string,
  channelId: string,
  token: string,
): Promise<string> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/chat-channels/${encodeURIComponent(channelId)}/join`,
    {},
    { headers: authHeaders(token, "joining a Circle chat channel"), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || typeof response.status !== "string") {
    throw new Error("Invalid Circle chat channel join response.");
  }
  return response.status;
}

export async function postCircleChatMessage(
  communityId: string,
  channelId: string,
  input: { id?: string; content: string },
  token: string,
): Promise<{ id: string; channelId: string; content: string; createdAt: string }> {
  const messageId = input.id ?? crypto.randomUUID();
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/chat-channels/${encodeURIComponent(channelId)}/messages`,
    { id: messageId, content: input.content },
    { headers: authHeaders(token, "posting to Circle chat"), retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.message)) {
    throw new Error("Invalid Circle chat message response.");
  }
  const msg = response.message;
  if (
    typeof msg.id !== "string" ||
    typeof msg.channelId !== "string" ||
    typeof msg.content !== "string" ||
    typeof msg.createdAt !== "string"
  ) {
    throw new Error("Invalid Circle chat message payload.");
  }
  return { id: msg.id, channelId: msg.channelId, content: msg.content, createdAt: msg.createdAt };
}

export async function searchCircleContent(
  communityId: string,
  query: string,
  token: string,
  limit = 20,
  signal?: AbortSignal,
): Promise<CircleSearchResultItem[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/search?${params.toString()}`,
    {
      cache: "no-store",
      retries: 0,
      signal,
      headers: authHeaders(token, "searching inside this Circle"),
    },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.results)) {
    throw new Error("Invalid Circle search response.");
  }
  return response.results.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.kind !== "string" ||
      typeof item.title !== "string" ||
      typeof item.snippet !== "string" ||
      typeof item.createdAt !== "string"
    ) {
      throw new Error("Invalid Circle search result item.");
    }
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      snippet: item.snippet,
      createdAt: item.createdAt,
    };
  });
}

export async function evaluateCircleBadge(
  communityId: string,
  badgeKey: CircleBadgeKey,
  token: string,
): Promise<{ badgeKey: CircleBadgeKey; awarded: boolean }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/badges/evaluate`,
    { badgeKey },
    { headers: authHeaders(token, "evaluating Circle badges"), retries: 0 },
  );
  if (
    !isRecord(response) ||
    response.source !== "supabase" ||
    response.badgeKey !== badgeKey ||
    typeof response.awarded !== "boolean"
  ) {
    throw new Error("Invalid Circle badge evaluation response.");
  }
  return { badgeKey, awarded: response.awarded };
}
