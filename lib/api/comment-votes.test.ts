import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({ api: mock }));

import { getBinaryCommentVote, setBinaryCommentVote } from "./comment-votes";

afterEach(() => vi.clearAllMocks());

const state = {
  commentId: "comment-1",
  revision: 3,
  direction: "downvote" as const,
};

const operation = {
  ...state,
  revision: 4,
  direction: "upvote" as const,
  replayed: false,
};

describe("binary comment vote client contract", () => {
  it("reads own state with no-store, verified bearer auth and no retries", async () => {
    mock.get.mockResolvedValue(state);
    await expect(getBinaryCommentVote("comment-1", "supabase-access-token"))
      .resolves.toEqual(state);
    expect(mock.get).toHaveBeenCalledWith(
      "/api/comments/comment-1/vote",
      expect.objectContaining({
        headers: { Authorization: "Bearer supabase-access-token" },
        cache: "no-store",
        retries: 0,
      }),
    );
  });

  it("encodes comment IDs in the fixed comments-only route", async () => {
    mock.get.mockResolvedValue({ ...state, commentId: "comment_1" });
    await getBinaryCommentVote("comment_1", "supabase-access-token");
    expect(mock.get).toHaveBeenCalledWith(
      "/api/comments/comment_1/vote",
      expect.any(Object),
    );
  });

  it("uses desired-state PUT with operation ID and no automatic write retries", async () => {
    mock.request.mockResolvedValue(operation);
    const input = {
      direction: "upvote" as const,
      expectedRevision: 3,
      operationId: "10000000-0000-4000-8000-000000000001",
    };
    await expect(setBinaryCommentVote("comment-1", input, "supabase-access-token"))
      .resolves.toEqual(operation);
    expect(mock.request).toHaveBeenCalledWith(
      "/api/comments/comment-1/vote",
      {
        method: "PUT",
        headers: { Authorization: "Bearer supabase-access-token" },
        cache: "no-store",
        retries: 0,
        json: input,
      },
    );
  });

  it("rejects tiers, snapshots, extra fields, and malformed server responses", async () => {
    const invalidStateResponses = [
      { ...state, tier: "life" },
      { ...state, authorPosition: "agree" },
      { ...state, voterId: "another-account" },
      { ...state, upvotes: 100 },
      { ...state, revision: "3" },
      { ...state, commentId: "another-comment" },
    ];
    for (const value of invalidStateResponses) {
      mock.get.mockResolvedValueOnce(value);
      await expect(getBinaryCommentVote("comment-1", "supabase-access-token"))
        .rejects.toThrow("Invalid binary comment vote state");
    }

    mock.request.mockResolvedValueOnce({ ...operation, tier: "house" });
    await expect(setBinaryCommentVote("comment-1", {
      direction: "upvote",
      expectedRevision: 3,
      operationId: "10000000-0000-4000-8000-000000000002",
    }, "supabase-access-token")).rejects.toThrow("Invalid binary comment vote operation");
  });

  it("rejects extra client write fields before any network request", async () => {
    const input = {
      direction: "upvote" as const,
      expectedRevision: 0,
      operationId: "10000000-0000-4000-8000-000000000009",
      tier: "life",
    };
    await expect(setBinaryCommentVote(
      "comment-1",
      input as unknown as Parameters<typeof setBinaryCommentVote>[1],
      "supabase-access-token",
    )).rejects.toThrow(RangeError);
    expect(mock.request).not.toHaveBeenCalled();
  });

  it("rejects invalid IDs, directions, revisions, operation IDs and blank tokens", async () => {
    await expect(getBinaryCommentVote("bad/id", "token")).rejects.toThrow(RangeError);
    await expect(setBinaryCommentVote("comment-1", {
      direction: "life" as never,
      expectedRevision: 0,
      operationId: "10000000-0000-4000-8000-000000000001",
    }, "token")).rejects.toThrow(RangeError);
    await expect(setBinaryCommentVote("comment-1", {
      direction: "upvote",
      expectedRevision: -1,
      operationId: "10000000-0000-4000-8000-000000000001",
    }, "token")).rejects.toThrow(RangeError);
    await expect(setBinaryCommentVote("comment-1", {
      direction: null,
      expectedRevision: 0,
      operationId: "not-a-uuid",
    }, "token")).rejects.toThrow(RangeError);
    await expect(getBinaryCommentVote("comment-1", " ")).rejects.toThrow("Authentication required");
    await expect(setBinaryCommentVote("comment-1", {
      direction: null,
      expectedRevision: 0,
      operationId: "10000000-0000-4000-8000-000000000001",
    }, "")).rejects.toThrow("Authentication required");
    expect(mock.get).not.toHaveBeenCalled();
    expect(mock.request).not.toHaveBeenCalled();
  });
});
