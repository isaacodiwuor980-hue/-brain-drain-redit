import type { Community } from "../types";
import { ApiError, api } from "../api-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function headers(token?: string | null) {
  return token ? { Authorization: `Bearer ${token}` } : undefined;
}
function assertCommunity(value: unknown): asserts value is Community {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.name !== "string" ||
      typeof value.description !== "string" ||
      typeof value.memberCount !== "number" ||
      typeof value.active !== "boolean" ||
      !["public", "restricted", "private"].includes(String(value.privacy)) ||
      !["not_member", "member", "pending", "restricted"].includes(String(value.joinStatus))) {
    throw new Error("Invalid Circle response.");
  }
}
function auth(token: string) {
  if (!token.trim()) throw new Error("Sign in before changing Circle membership.");
  return { Authorization: `Bearer ${token}` };
}
const pendingGovernanceRequestIds = new Map<string, string>();
function governanceRequestId(operation: string, supplied?: string): string {
  const candidate = supplied ?? pendingGovernanceRequestIds.get(operation) ?? crypto.randomUUID();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate)) {
    throw new Error("Circle governance request ID must be a UUID.");
  }
  if (!supplied) pendingGovernanceRequestIds.set(operation, candidate);
  return candidate;
}
function completeGovernanceRequest(operation: string, supplied?: string) {
  if (!supplied) pendingGovernanceRequestIds.delete(operation);
}
function idempotentAuth(token: string, requestId: string) {
  return { ...auth(token), "Idempotency-Key": requestId };
}
export interface SharedCircleMember {
  username: string;
  displayName: string;
  avatarUrl?: string;
  role: string;
  membershipStatus: "active" | "pending";
  joinedAt: number;
}

export function isSharedCommunitiesFeatureDisabled(error: unknown): boolean {
  return error instanceof ApiError &&
    error.status === 404 &&
    isRecord(error.body) &&
    error.body.code === "FEATURE_DISABLED";
}

export async function listSharedCommunities(token?: string | null, signal?: AbortSignal): Promise<Community[]> {
  const response = await api.get<unknown>("/api/communities", {
    cache: "no-store", retries: 0, signal, headers: headers(token),
  });
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.communities)) {
    throw new Error("Invalid Circle catalogue response.");
  }
  response.communities.forEach(assertCommunity);
  return response.communities;
}

export async function createSharedCommunity(
  input: Pick<Community, "name" | "description"> & Partial<Community>,
  token: string,
): Promise<Community> {
  const response = await api.post<unknown>("/api/communities", {
    name: input.name,
    description: input.description,
    icon: input.icon ?? null,
    image: input.image ?? null,
    weeklyGoal: input.weeklyGoal ?? null,
    privacy: input.privacy ?? "public",
    category: input.category ?? null,
    tags: input.tags ?? [],
    language: input.language ?? null,
    location: input.location ?? null,
    allowMature: input.allowMature ?? false,
  }, { headers: auth(token), timeoutMs: 15_000 });
  if (!isRecord(response) || response.source !== "supabase") throw new Error("Invalid Circle create response.");
  assertCommunity(response.community);
  return response.community;
}

export async function joinSharedCommunity(communityId: string, token: string): Promise<"member" | "pending"> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/join`, {}, { headers: auth(token) },
  );
  if (!isRecord(response) || response.communityId !== communityId ||
      (response.joinStatus !== "member" && response.joinStatus !== "pending")) {
    throw new Error("Invalid Circle join response.");
  }
  return response.joinStatus;
}

export async function leaveSharedCommunity(communityId: string, token: string): Promise<boolean> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/leave`, {}, { headers: auth(token) },
  );
  if (!isRecord(response) || response.communityId !== communityId || typeof response.left !== "boolean") {
    throw new Error("Invalid Circle leave response.");
  }
  return response.left;
}

export async function listSharedCommunityMembers(communityId: string, token: string): Promise<SharedCircleMember[]> {
  const members: unknown[] = [];
  const path = `/api/communities/${encodeURIComponent(communityId)}/members`;
  let offset: number | null = 0;
  // Up to 5,000 members, one server page at a time.
  for (let page = 0; page < 25 && offset !== null; page += 1) {
    const response: unknown = await api.get<unknown>(
      offset ? `${path}?offset=${offset}` : path,
      { cache: "no-store", retries: 0, headers: auth(token) },
    );
    if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.members)) {
      throw new Error("Invalid Circle member list response.");
    }
    members.push(...response.members);
    const next: unknown = response.nextOffset;
    offset = typeof next === "number" && next > offset ? next : null;
  }
  for (const member of members) {
    if (!isRecord(member) || typeof member.username !== "string" ||
        typeof member.displayName !== "string" ||
        typeof member.role !== "string" ||
        (member.membershipStatus !== "active" && member.membershipStatus !== "pending") ||
        typeof member.joinedAt !== "number" || !Number.isFinite(member.joinedAt)) {
      throw new Error("Invalid Circle member record.");
    }
  }
  return members as unknown as SharedCircleMember[];
}

export async function approveSharedCommunityMember(communityId: string, memberUsername: string, token: string): Promise<void> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(memberUsername)}/approve`,
    {}, { headers: auth(token) },
  );
  if (!isRecord(response) || response.approved !== true) throw new Error("Circle membership approval was not confirmed.");
}

export async function setSharedCommunityRole(
  communityId: string, memberUsername: string, role: "curator" | "contributor" | "observer", token: string,
): Promise<void> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(memberUsername)}/role`,
    { method: "PATCH", json: { role }, headers: auth(token) },
  );
  if (!isRecord(response) || response.role !== role) throw new Error("Circle role change was not confirmed.");
}

export async function transferSharedCommunityStewardship(
  communityId: string, memberUsername: string, token: string,
): Promise<void> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/transfer-stewardship`,
    { memberUsername }, { headers: auth(token) },
  );
  if (!isRecord(response) || response.transferred !== true) throw new Error("Stewardship transfer was not confirmed.");
}

/**
 * Circle settings (name / description / curated tags / privacy). Only the fields
 * present are sent; the server treats absent fields as "leave alone".
 */
export interface SharedCircleSettings {
  name?: string;
  description?: string;
  tags?: string[];
  privacy?: "public" | "restricted" | "private";
}

export async function updateSharedCommunitySettings(
  communityId: string,
  settings: SharedCircleSettings,
  token: string,
): Promise<Community> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/settings`,
    { method: "PATCH", json: settings, headers: auth(token) },
  );
  if (!isRecord(response) || !isRecord(response.community) || response.source !== "supabase") {
    throw new Error("Circle settings update was not confirmed.");
  }
  assertCommunity(response.community);
  const community = response.community as Community;
  if (community.id !== communityId) {
    throw new Error("Circle settings update returned a different Circle.");
  }
  if (settings.name !== undefined && community.name !== settings.name) {
    throw new Error("Circle name change was not confirmed.");
  }
  if (settings.privacy !== undefined && community.privacy !== settings.privacy) {
    throw new Error("Circle privacy change was not confirmed.");
  }
  if (settings.tags !== undefined) {
    const expected = [...settings.tags].sort().join(",");
    const actual = [...(community.tags ?? [])].sort().join(",");
    if (expected !== actual) throw new Error("Circle tags change was not confirmed.");
  }
  return community;
}

export type SharedCircleInvitationStatus = "active" | "used" | "expired" | "revoked";
export interface SharedCircleInvitation {
  id: string;
  createdByUsername: string;
  targetUsername: string | null;
  maxUses: number;
  useCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  status: SharedCircleInvitationStatus;
}
export interface CreatedSharedCircleInvitation {
  invitation: {
    id: string;
    expiresAt: string;
    maxUses: number;
    useCount: number;
    revokedAt: string | null;
    status: SharedCircleInvitationStatus;
  };
  token: string;
}
export interface SharedCircleInvitationPreview {
  community: Pick<Community, "id" | "name" | "description" | "memberCount" | "privacy"> & {
    icon?: string;
    image?: string;
  };
  expiresAt: string;
  maxUses: number;
  useCount: number;
}

export async function createSharedCommunityInvitation(
  communityId: string,
  input: { targetUsername?: string | null; maxUses: number; expiresInDays: number },
  token: string,
  requestId: string,
): Promise<CreatedSharedCircleInvitation> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/invitations`,
    input,
    { headers: idempotentAuth(token, requestId), timeoutMs: 15_000 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.invitation) ||
      typeof response.invitation.id !== "string" ||
      typeof response.invitation.expiresAt !== "string" ||
      typeof response.invitation.maxUses !== "number" ||
      typeof response.invitation.useCount !== "number" ||
      !(response.invitation.revokedAt === null || typeof response.invitation.revokedAt === "string") ||
      !["active", "used", "expired", "revoked"].includes(String(response.invitation.status)) ||
      typeof response.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(response.token)) {
    throw new Error("Invalid Circle invitation creation response.");
  }
  return response as unknown as CreatedSharedCircleInvitation;
}

export async function listSharedCommunityInvitations(
  communityId: string,
  token: string,
): Promise<SharedCircleInvitation[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/invitations`,
    { cache: "no-store", retries: 0, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" ||
      !Array.isArray(response.invitations) || response.invitations.length > 50) {
    throw new Error("Invalid Circle invitation list response.");
  }
  return response.invitations.map((raw) => {
    if (!isRecord(raw) || typeof raw.id !== "string" ||
        typeof raw.createdByUsername !== "string" ||
        !(raw.targetUsername === null || typeof raw.targetUsername === "string") ||
        typeof raw.maxUses !== "number" || typeof raw.useCount !== "number" ||
        typeof raw.expiresAt !== "string" ||
        !(raw.revokedAt === null || typeof raw.revokedAt === "string") ||
        typeof raw.createdAt !== "string" ||
        !["active", "used", "expired", "revoked"].includes(String(raw.status))) {
      throw new Error("Invalid Circle invitation record.");
    }
    return raw as unknown as SharedCircleInvitation;
  });
}

export async function revokeSharedCommunityInvitation(
  communityId: string,
  invitationId: string,
  token: string,
  requestId: string,
): Promise<void> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/invitations/${encodeURIComponent(invitationId)}`,
    { method: "DELETE", headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.revoked !== true || response.invitationId !== invitationId) {
    throw new Error("Circle invitation revocation was not confirmed.");
  }
}

export async function previewSharedCommunityInvitation(
  communityId: string,
  invitationToken: string,
): Promise<SharedCircleInvitationPreview> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/invitations/preview`,
    { token: invitationToken },
    { cache: "no-store", retries: 0 },
  );
  if (!isRecord(response) || response.source !== "supabase" || !isRecord(response.community) ||
      response.community.id !== communityId ||
      typeof response.community.name !== "string" ||
      typeof response.community.description !== "string" ||
      typeof response.community.memberCount !== "number" ||
      !["public", "restricted", "private"].includes(String(response.community.privacy)) ||
      typeof response.expiresAt !== "string" ||
      typeof response.maxUses !== "number" || typeof response.useCount !== "number") {
    throw new Error("Invalid Circle invitation preview response.");
  }
  return response as unknown as SharedCircleInvitationPreview;
}

export async function acceptSharedCommunityInvitation(
  communityId: string,
  invitationToken: string,
  token: string,
  requestId: string,
): Promise<{ joinStatus: "member"; alreadyMember: boolean }> {
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/invitations/accept`,
    { token: invitationToken },
    { headers: idempotentAuth(token, requestId), timeoutMs: 15_000 },
  );
  if (!isRecord(response) || response.source !== "supabase" ||
      response.communityId !== communityId || response.joinStatus !== "member" ||
      typeof response.alreadyMember !== "boolean") {
    throw new Error("Circle invitation acceptance was not confirmed.");
  }
  return { joinStatus: "member", alreadyMember: response.alreadyMember };
}

export async function updateSharedCommunityCharter(
  communityId: string, charter: { mission: string; scope: string }, token: string,
): Promise<void> {
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/charter`,
    { method: "PATCH", json: charter, headers: auth(token) },
  );
  if (!isRecord(response) || response.communityId !== communityId ||
      !isRecord(response.charter) || response.charter.mission !== charter.mission ||
      response.charter.scope !== charter.scope) {
    throw new Error("Circle charter update was not confirmed.");
  }
}



export interface SharedCircleBan {
  username: string;
  displayName: string;
  reasonCode: CircleModerationReason;
  createdAt: number;
  expiresAt: number | null;
  createdByUsername: string;
}
export interface SharedCircleModerationEvent {
  id: string;
  actorUsername: string;
  targetUsername: string;
  action: "membership_declined" | "member_removed" | "member_banned" | "member_unbanned";
  reasonCode: CircleModerationReason | null;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export async function listSharedCommunityBans(
  communityId: string,
  token: string,
): Promise<SharedCircleBan[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/bans`,
    { cache: "no-store", retries: 0, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.bans) || response.bans.length > 100) {
    throw new Error("Invalid Circle ban roster response.");
  }
  return response.bans.map((raw) => {
    if (!isRecord(raw) || typeof raw.username !== "string" ||
        typeof raw.displayName !== "string" ||
        !["spam", "harassment", "safety", "off_topic", "repeated_disruption", "other"].includes(String(raw.reasonCode)) ||
        typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt) ||
        (raw.expiresAt !== null && (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt))) ||
        typeof raw.createdByUsername !== "string") {
      throw new Error("Invalid Circle ban record.");
    }
    return raw as unknown as SharedCircleBan;
  });
}

export async function listSharedCommunityModerationAudit(
  communityId: string,
  token: string,
): Promise<SharedCircleModerationEvent[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/moderation/audit`,
    { cache: "no-store", retries: 0, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.events) || response.events.length > 50) {
    throw new Error("Invalid Circle moderation audit response.");
  }
  return response.events.map((raw) => {
    if (!isRecord(raw) || typeof raw.id !== "string" ||
        typeof raw.actorUsername !== "string" || typeof raw.targetUsername !== "string" ||
        !["membership_declined", "member_removed", "member_banned", "member_unbanned"].includes(String(raw.action)) ||
        (raw.reasonCode !== null && !["spam", "harassment", "safety", "off_topic", "repeated_disruption", "other"].includes(String(raw.reasonCode))) ||
        !isRecord(raw.metadata) || typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt)) {
      throw new Error("Invalid Circle moderation audit event.");
    }
    return raw as unknown as SharedCircleModerationEvent;
  });
}

export type CircleModerationReason =
  | "spam" | "harassment" | "safety" | "off_topic" | "repeated_disruption" | "other";
export type CircleBanDurationDays = 1 | 7 | 30 | 90 | 365 | null;

const pendingBanExpiries = new Map<string, string | null>();

export async function declineSharedCommunityMember(
  communityId: string,
  memberUsername: string,
  token: string,
): Promise<void> {
  const operation = `decline-member:${communityId}:${memberUsername.toLowerCase()}`;
  const requestId = governanceRequestId(operation);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(memberUsername)}/decline`,
    {},
    { headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.declined !== true) {
    throw new Error("Circle membership decline was not confirmed.");
  }
  completeGovernanceRequest(operation);
}

export async function removeSharedCommunityMember(
  communityId: string,
  memberUsername: string,
  reasonCode: CircleModerationReason,
  token: string,
): Promise<void> {
  const operation = `remove-member:${communityId}:${memberUsername.toLowerCase()}:${reasonCode}`;
  const requestId = governanceRequestId(operation);
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(memberUsername)}`,
    { method: "DELETE", json: { reasonCode }, headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.removed !== true) {
    throw new Error("Circle member removal was not confirmed.");
  }
  completeGovernanceRequest(operation);
}

export async function banSharedCommunityMember(
  communityId: string,
  memberUsername: string,
  reasonCode: CircleModerationReason,
  durationDays: CircleBanDurationDays,
  token: string,
): Promise<void> {
  const operation = `ban-member:${communityId}:${memberUsername.toLowerCase()}:${reasonCode}:${durationDays ?? "permanent"}`;
  const requestId = governanceRequestId(operation);
  if (!pendingBanExpiries.has(operation)) {
    pendingBanExpiries.set(
      operation,
      durationDays === null
        ? null
        : new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString(),
    );
  }
  const expiresAt = pendingBanExpiries.get(operation) ?? null;
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(memberUsername)}/ban`,
    { reasonCode, expiresAt },
    { headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.banned !== true ||
      (expiresAt === null ? response.expiresAt !== null : response.expiresAt !== expiresAt)) {
    throw new Error("Circle member ban was not confirmed.");
  }
  completeGovernanceRequest(operation);
  pendingBanExpiries.delete(operation);
}

export async function unbanSharedCommunityMember(
  communityId: string,
  memberUsername: string,
  token: string,
): Promise<void> {
  const operation = `unban-member:${communityId}:${memberUsername.toLowerCase()}`;
  const requestId = governanceRequestId(operation);
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/bans/${encodeURIComponent(memberUsername)}`,
    { method: "DELETE", headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.unbanned !== true) {
    throw new Error("Circle member unban was not confirmed.");
  }
  completeGovernanceRequest(operation);
}

export type SharedCircleAdminRole = "owner" | "co_owner" | "admin" | "moderator";
export interface SharedCircleAdminCapabilities {
  membershipApproval: boolean;
  roleAssignment: boolean;
  contentModeration: boolean;
}
export interface SharedCircleAdminAssignment {
  username: string;
  displayName: string;
  avatarUrl?: string;
  role: SharedCircleAdminRole;
  capabilities: SharedCircleAdminCapabilities;
  assignedAt: number;
}
export interface SharedCircleAdminRoster {
  admins: SharedCircleAdminAssignment[];
  viewerRole: SharedCircleAdminRole | null;
  viewerCapabilities: SharedCircleAdminCapabilities | null;
}
export interface SharedCircleAdminInput {
  memberUsername: string;
  role: Exclude<SharedCircleAdminRole, "owner">;
  capabilities: SharedCircleAdminCapabilities;
}

export async function listSharedCommunityAdmins(
  communityId: string,
  token: string,
): Promise<SharedCircleAdminRoster> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admins`,
    { cache: "no-store", retries: 0, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.admins)) {
    throw new Error("Invalid Circle admin list response.");
  }
  if (response.viewerRole !== null &&
      !["owner", "co_owner", "admin", "moderator"].includes(String(response.viewerRole))) {
    throw new Error("Invalid Circle viewer admin role.");
  }
  let viewerCapabilities: SharedCircleAdminCapabilities | null = null;
  if (response.viewerCapabilities !== null) {
    if (!isRecord(response.viewerCapabilities) ||
        typeof response.viewerCapabilities.membershipApproval !== "boolean" ||
        typeof response.viewerCapabilities.roleAssignment !== "boolean" ||
        typeof response.viewerCapabilities.contentModeration !== "boolean") {
      throw new Error("Invalid Circle viewer capabilities.");
    }
    viewerCapabilities = response.viewerCapabilities as unknown as SharedCircleAdminCapabilities;
  }
  const admins = response.admins.map((raw) => {
    if (!isRecord(raw) || typeof raw.username !== "string" ||
        typeof raw.displayName !== "string" ||
        !["owner", "co_owner", "admin", "moderator"].includes(String(raw.role)) ||
        !isRecord(raw.capabilities) ||
        typeof raw.capabilities.membershipApproval !== "boolean" ||
        typeof raw.capabilities.roleAssignment !== "boolean" ||
        typeof raw.capabilities.contentModeration !== "boolean" ||
        typeof raw.assignedAt !== "number" || !Number.isFinite(raw.assignedAt)) {
      throw new Error("Invalid Circle admin record.");
    }
    return raw as unknown as SharedCircleAdminAssignment;
  });
  return {
    admins,
    viewerRole: response.viewerRole as SharedCircleAdminRole | null,
    viewerCapabilities,
  };
}

export async function bootstrapSharedCommunityOwner(communityId: string, token: string, requestId?: string): Promise<void> {
  const operation = `bootstrap:${communityId}`;
  const stableRequestId = governanceRequestId(operation, requestId);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admin-owner/bootstrap`,
    {}, { headers: idempotentAuth(token, stableRequestId) },
  );
  if (!isRecord(response) || response.bootstrapped !== true || response.role !== "owner") {
    throw new Error("Circle Owner bootstrap was not confirmed.");
  }
  completeGovernanceRequest(operation, requestId);
}

export async function assignSharedCommunityAdmin(
  communityId: string,
  input: SharedCircleAdminInput,
  token: string,
  requestId?: string,
): Promise<void> {
  const operation = `assign:${communityId}:${input.memberUsername.toLowerCase()}:${input.role}:${input.capabilities.membershipApproval}:${input.capabilities.roleAssignment}:${input.capabilities.contentModeration}`;
  const stableRequestId = governanceRequestId(operation, requestId);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admins`,
    {
      memberUsername: input.memberUsername,
      role: input.role,
      membershipApproval: input.capabilities.membershipApproval,
      roleAssignment: input.capabilities.roleAssignment,
      contentModeration: input.capabilities.contentModeration,
    },
    { headers: idempotentAuth(token, stableRequestId) },
  );
  if (!isRecord(response) || response.assigned !== true || response.role !== input.role) {
    throw new Error("Circle admin assignment was not confirmed.");
  }
  completeGovernanceRequest(operation, requestId);
}

export async function revokeSharedCommunityAdmin(
  communityId: string,
  memberUsername: string,
  token: string,
  requestId?: string,
): Promise<void> {
  const operation = `revoke:${communityId}:${memberUsername.toLowerCase()}`;
  const stableRequestId = governanceRequestId(operation, requestId);
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admins/${encodeURIComponent(memberUsername)}`,
    { method: "DELETE", headers: idempotentAuth(token, stableRequestId) },
  );
  if (!isRecord(response) || response.revoked !== true) {
    throw new Error("Circle admin revocation was not confirmed.");
  }
  completeGovernanceRequest(operation, requestId);
}

export async function transferSharedCommunityOwner(
  communityId: string,
  memberUsername: string,
  token: string,
  requestId?: string,
): Promise<void> {
  const operation = `transfer-owner:${communityId}:${memberUsername.toLowerCase()}`;
  const stableRequestId = governanceRequestId(operation, requestId);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/admin-owner/transfer`,
    { memberUsername },
    { headers: idempotentAuth(token, stableRequestId) },
  );
  if (!isRecord(response) || response.transferred !== true) {
    throw new Error("Circle Owner transfer was not confirmed.");
  }
  completeGovernanceRequest(operation, requestId);
}

export type SharedCircleEventStatus = "scheduled" | "cancelled";
export type SharedCircleRsvpStatus = "going" | "interested" | "not_going";
export interface SharedCircleEvent {
  id: string;
  communityId: string;
  title: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
  status: SharedCircleEventStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  rsvpCounts: { going: number; interested: number };
  viewerRsvp: "going" | "interested" | null;
  viewerCanManage: boolean;
}
export interface SharedCircleEventInput {
  title: string;
  description: string;
  location: string;
  startsAt: string;
  endsAt: string;
}

function assertCircleEvent(raw: unknown): asserts raw is SharedCircleEvent {
  if (!isRecord(raw) ||
      typeof raw.id !== "string" ||
      typeof raw.communityId !== "string" ||
      typeof raw.title !== "string" ||
      typeof raw.description !== "string" ||
      typeof raw.location !== "string" ||
      typeof raw.startsAt !== "string" ||
      typeof raw.endsAt !== "string" ||
      !["scheduled", "cancelled"].includes(String(raw.status)) ||
      !(raw.createdBy === null || typeof raw.createdBy === "string") ||
      typeof raw.createdAt !== "string" ||
      typeof raw.updatedAt !== "string" ||
      !isRecord(raw.rsvpCounts) ||
      typeof raw.rsvpCounts.going !== "number" ||
      typeof raw.rsvpCounts.interested !== "number" ||
      !(raw.viewerRsvp === null || raw.viewerRsvp === "going" || raw.viewerRsvp === "interested") ||
      typeof raw.viewerCanManage !== "boolean") {
    throw new Error("Invalid Circle event record.");
  }
}

export async function listSharedCommunityEvents(
  communityId: string,
  token: string,
  includePast = false,
  signal?: AbortSignal,
): Promise<SharedCircleEvent[]> {
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/events?includePast=${includePast ? "true" : "false"}`,
    { cache: "no-store", retries: 0, signal, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" ||
      !Array.isArray(response.events) || response.events.length > 50) {
    throw new Error("Invalid Circle event list response.");
  }
  response.events.forEach((event) => {
    assertCircleEvent(event);
    if (event.communityId !== communityId) throw new Error("Circle event belongs to a different Circle.");
  });
  return response.events;
}

export async function createSharedCommunityEvent(
  communityId: string,
  input: SharedCircleEventInput,
  token: string,
): Promise<SharedCircleEvent> {
  const operation = `create-event:${communityId}:${input.title}:${input.description}:${input.location}:${input.startsAt}:${input.endsAt}`;
  const requestId = governanceRequestId(operation);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/events`,
    input,
    { headers: idempotentAuth(token, requestId), timeoutMs: 15_000 },
  );
  if (!isRecord(response) || response.source !== "supabase") {
    throw new Error("Invalid Circle event creation response.");
  }
  const raw = response.event;
  if (!isRecord(raw) || typeof raw.id !== "string" ||
      typeof raw.title !== "string" || typeof raw.description !== "string" ||
      typeof raw.location !== "string" || typeof raw.startsAt !== "string" ||
      typeof raw.endsAt !== "string" || raw.status !== "scheduled" ||
      !(raw.createdBy === null || typeof raw.createdBy === "string") ||
      typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") {
    throw new Error("Invalid Circle event creation record.");
  }
  completeGovernanceRequest(operation);
  return {
    id: raw.id,
    communityId,
    title: raw.title,
    description: raw.description,
    location: raw.location,
    startsAt: raw.startsAt,
    endsAt: raw.endsAt,
    status: "scheduled",
    createdBy: raw.createdBy,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    rsvpCounts: { going: 0, interested: 0 },
    viewerRsvp: null,
    viewerCanManage: true,
  };
}

export async function updateSharedCommunityEvent(
  communityId: string,
  eventId: string,
  input: SharedCircleEventInput,
  token: string,
): Promise<void> {
  const operation = `update-event:${communityId}:${eventId}:${input.title}:${input.description}:${input.location}:${input.startsAt}:${input.endsAt}`;
  const requestId = governanceRequestId(operation);
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/events/${encodeURIComponent(eventId)}`,
    { method: "PATCH", json: input, headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.updated !== true || response.eventId !== eventId) {
    throw new Error("Circle event update was not confirmed.");
  }
  completeGovernanceRequest(operation);
}

export async function cancelSharedCommunityEvent(
  communityId: string,
  eventId: string,
  token: string,
): Promise<void> {
  const operation = `cancel-event:${communityId}:${eventId}`;
  const requestId = governanceRequestId(operation);
  const response = await api.post<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/events/${encodeURIComponent(eventId)}/cancel`,
    {},
    { headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.cancelled !== true || response.eventId !== eventId) {
    throw new Error("Circle event cancellation was not confirmed.");
  }
  completeGovernanceRequest(operation);
}

export async function setSharedCommunityEventRsvp(
  communityId: string,
  eventId: string,
  status: SharedCircleRsvpStatus,
  token: string,
): Promise<SharedCircleRsvpStatus> {
  const operation = `event-rsvp:${communityId}:${eventId}:${status}`;
  const requestId = governanceRequestId(operation);
  const response = await api.request<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/events/${encodeURIComponent(eventId)}/rsvp`,
    { method: "PUT", json: { status }, headers: idempotentAuth(token, requestId) },
  );
  if (!isRecord(response) || response.source !== "supabase" ||
      response.eventId !== eventId ||
      !["going", "interested", "not_going"].includes(String(response.status))) {
    throw new Error("Circle event RSVP was not confirmed.");
  }
  completeGovernanceRequest(operation);
  return response.status as SharedCircleRsvpStatus;
}
