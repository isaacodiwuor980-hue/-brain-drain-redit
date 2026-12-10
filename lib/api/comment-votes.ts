import { api } from "../api-client";

export type BinaryCommentVoteDirection = "upvote" | "downvote";

export interface BinaryCommentVoteState {
  readonly commentId: string;
  readonly revision: number;
  readonly direction: BinaryCommentVoteDirection | null;
}

export interface BinaryCommentVoteOperation extends BinaryCommentVoteState {
  readonly replayed: boolean;
}

export interface SetBinaryCommentVoteInput {
  readonly direction: BinaryCommentVoteDirection | null;
  readonly expectedRevision: number;
  readonly operationId: string;
}

function authHeaders(token: string): Record<string, string> {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Authentication required");
  }
  return { Authorization: `Bearer ${token}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index]);
}

function assertState(value: unknown, commentId: string): asserts value is BinaryCommentVoteState {
  if (!isRecord(value) || !hasExactKeys(value, ["commentId", "revision", "direction"])) {
    throw new Error("Invalid binary comment vote state");
  }
  const direction = value.direction;
  if (
    value.commentId !== commentId ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !(direction === null || direction === "upvote" || direction === "downvote")
  ) {
    throw new Error("Invalid binary comment vote state");
  }
}

function assertOperation(
  value: unknown,
  commentId: string,
): asserts value is BinaryCommentVoteOperation {
  if (!isRecord(value) || !hasExactKeys(value, ["commentId", "revision", "direction", "replayed"])) {
    throw new Error("Invalid binary comment vote operation");
  }
  if (
    value.commentId !== commentId ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !(value.direction === null || value.direction === "upvote" || value.direction === "downvote") ||
    typeof value.replayed !== "boolean"
  ) {
    throw new Error("Invalid binary comment vote operation");
  }
}

function assertWriteInput(input: SetBinaryCommentVoteInput): void {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !hasExactKeys(input as unknown as Record<string, unknown>, [
      "direction",
      "expectedRevision",
      "operationId",
    ]) ||
    !(input.direction === null || input.direction === "upvote" || input.direction === "downvote") ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    typeof input.operationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)
  ) {
    throw new RangeError("Invalid binary comment vote input");
  }
}

/**
 * Reads only the authenticated caller's binary comment-vote direction/revision.
 * Server responses containing vote tiers, snapshots, voter IDs or aggregates
 * are rejected rather than silently retained in client state.
 */
export async function getBinaryCommentVote(
  commentId: string,
  authToken: string,
  signal?: AbortSignal,
): Promise<BinaryCommentVoteState> {
  if (typeof commentId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(commentId)) {
    throw new RangeError("Invalid comment id");
  }
  const response = await api.get<unknown>(
    `/api/comments/${encodeURIComponent(commentId)}/vote`,
    {
      headers: authHeaders(authToken),
      cache: "no-store",
      retries: 0,
      signal,
    },
  );
  assertState(response, commentId);
  return response;
}

/**
 * Desired-state write. api.request is used because the shared client exposes
 * no api.put convenience method. PUT is never automatically retried: a caller
 * must reuse the same operation ID to reconcile an uncertain response.
 */
export async function setBinaryCommentVote(
  commentId: string,
  input: SetBinaryCommentVoteInput,
  authToken: string,
): Promise<BinaryCommentVoteOperation> {
  if (typeof commentId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(commentId)) {
    throw new RangeError("Invalid comment id");
  }
  assertWriteInput(input);

  const response = await api.request<unknown>(
    `/api/comments/${encodeURIComponent(commentId)}/vote`,
    {
      method: "PUT",
      headers: authHeaders(authToken),
      cache: "no-store",
      retries: 0,
      json: input,
    },
  );
  assertOperation(response, commentId);
  return response;
}
