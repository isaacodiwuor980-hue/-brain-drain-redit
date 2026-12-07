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
  const response = await api.get<unknown>(
    `/api/communities/${encodeURIComponent(communityId)}/members`,
    { cache: "no-store", retries: 0, headers: auth(token) },
  );
  if (!isRecord(response) || response.source !== "supabase" || !Array.isArray(response.members)) {
    throw new Error("Invalid Circle member list response.");
  }
  const members = response.members;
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
