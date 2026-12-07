import { afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api-client", () => ({ api: mock }));

import { getWeightedVoteState, setWeightedVote } from "./weighted-votes";

afterEach(() => vi.clearAllMocks());

const state = {
  targetType: "post" as const,
  targetId: "post-1",
  revision: 3,
  status: "ready" as const,
  reaction: { direction: "upvote" as const, tier: "life" as const },
};

describe("versioned weighted vote client adapter", () => {
  it("reads own vote state with no-store and no automatic retry", async () => {
    mock.get.mockResolvedValue(state);
    await expect(getWeightedVoteState("post", "post-1", "supabase-access-token")).resolves.toEqual(state);
    expect(mock.get).toHaveBeenCalledWith(
      "/api/posts/post-1/vote-state-v2",
      expect.objectContaining({
        cache: "no-store",
        retries: 0,
        headers: { Authorization: "Bearer supabase-access-token" },
      }),
    );
  });

  it("reads comment state using the comment route and encodes identifiers", async () => {
    mock.get.mockResolvedValue({
      targetType: "comment", targetId: "comment/1", revision: 0,
      status: "ready", reaction: null,
    });
    await getWeightedVoteState("comment", "comment/1", "supabase-access-token");
    expect(mock.get).toHaveBeenCalledWith(
      "/api/comments/comment%2F1/vote-state-v2",
      expect.any(Object),
    );
  });

  it("writes a versioned two-step operation without client-side retries", async () => {
    const operation = {
      targetType: "post", targetId: "post-1", revision: 4,
      direction: "downvote", tier: "house", replayed: false,
    };
    mock.post.mockResolvedValue(operation);
    await expect(setWeightedVote("post", "post-1", {
      direction: "downvote", tier: "house", expectedRevision: 3,
      operationId: "10000000-0000-4000-8000-000000000001",
    }, "supabase-access-token")).resolves.toEqual(operation);
    expect(mock.post).toHaveBeenCalledWith(
      "/api/posts/post-1/vote-state-v2",
      {
        direction: "downvote", tier: "house", expectedRevision: 3,
        operationId: "10000000-0000-4000-8000-000000000001",
      },
      { headers: { Authorization: "Bearer supabase-access-token" } },
    );
  });

  it("rejects malformed state, operation results, and blank tokens", async () => {
    mock.get.mockResolvedValueOnce({ ...state, revision: "3" });
    await expect(getWeightedVoteState("post", "post-1", "supabase-access-token"))
      .rejects.toThrow("Invalid weighted vote state");

    mock.post.mockResolvedValueOnce({ targetType: "post", targetId: "post-1", revision: 4 });
    await expect(setWeightedVote("post", "post-1", {
      direction: "upvote", tier: "life", expectedRevision: 3,
      operationId: "10000000-0000-4000-8000-000000000001",
    }, "supabase-access-token")).rejects.toThrow("Invalid weighted vote operation");

    await expect(getWeightedVoteState("post", "post-1", " ")).rejects.toThrow("Authentication required");
  });
});
