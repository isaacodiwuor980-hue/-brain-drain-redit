import { api } from "../api-client";

export type WeightedVoteTargetType = "post" | "comment";
export type WeightedVoteDirection = "upvote" | "downvote";
export type WeightedVoteTier = "mouth" | "lunch" | "house" | "life";

export interface WeightedVoteState {
  targetType: WeightedVoteTargetType;
  targetId: string;
  revision: number;
  status: "ready" | "needs_review";
  reaction: { direction: WeightedVoteDirection; tier: WeightedVoteTier } | null;
}

export interface WeightedVoteOperation {
  targetType: WeightedVoteTargetType;
  targetId: string;
  revision: number;
  direction: WeightedVoteDirection | null;
  tier: WeightedVoteTier | null;
  replayed: boolean;
}

function authHeaders(token: string) {
  if (!token.trim()) throw new Error("Authentication required");
  return { Authorization: `Bearer ${token}` };
}

function assertState(value: unknown, targetType: WeightedVoteTargetType, targetId: string): asserts value is WeightedVoteState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid weighted vote state");
  const row = value as Record<string, unknown>;
  if (
    row.targetType !== targetType ||
    row.targetId !== targetId ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    (row.status !== "ready" && row.status !== "needs_review")
  ) throw new Error("Invalid weighted vote state");

  if (row.reaction !== null) {
    if (!row.reaction || typeof row.reaction !== "object" || Array.isArray(row.reaction)) {
      throw new Error("Invalid weighted vote state");
    }
    const reaction = row.reaction as Record<string, unknown>;
    if (
      (reaction.direction !== "upvote" && reaction.direction !== "downvote") ||
      (reaction.tier !== "mouth" && reaction.tier !== "lunch" && reaction.tier !== "house" && reaction.tier !== "life")
    ) throw new Error("Invalid weighted vote state");
  }
}

function assertOperation(value: unknown, targetType: WeightedVoteTargetType, targetId: string): asserts value is WeightedVoteOperation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid weighted vote operation");
  const row = value as Record<string, unknown>;
  if (
    row.targetType !== targetType ||
    row.targetId !== targetId ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    typeof row.replayed !== "boolean" ||
    !(row.direction === null || row.direction === "upvote" || row.direction === "downvote") ||
    !(row.tier === null || row.tier === "mouth" || row.tier === "lunch" || row.tier === "house" || row.tier === "life") ||
    ((row.direction === null) !== (row.tier === null))
  ) throw new Error("Invalid weighted vote operation");
}

export async function getWeightedVoteState(
  targetType: WeightedVoteTargetType,
  targetId: string,
  authToken: string,
  signal?: AbortSignal,
): Promise<WeightedVoteState> {
  const response = await api.get<WeightedVoteState>(
    `/api/${targetType === "post" ? "posts" : "comments"}/${encodeURIComponent(targetId)}/vote-state-v2`,
    {
      headers: authHeaders(authToken),
      cache: "no-store",
      retries: 0,
      signal,
    },
  );
  assertState(response, targetType, targetId);
  return response;
}

export async function setWeightedVote(
  targetType: WeightedVoteTargetType,
  targetId: string,
  input: {
    direction: WeightedVoteDirection | null;
    tier: WeightedVoteTier | null;
    expectedRevision: number;
    operationId: string;
  },
  authToken: string,
): Promise<WeightedVoteOperation> {
  const response = await api.post<WeightedVoteOperation>(
    `/api/${targetType === "post" ? "posts" : "comments"}/${encodeURIComponent(targetId)}/vote-state-v2`,
    input,
    { headers: authHeaders(authToken) },
  );
  assertOperation(response, targetType, targetId);
  return response;
}
