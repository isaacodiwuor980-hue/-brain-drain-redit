import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  request: vi.fn(),
  token: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  ApiError: class MockApiError extends Error {
    status: number;
    body: unknown;
    constructor(message: string, status: number, body?: unknown) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.body = body;
    }
  },
  api: { get: mocks.get, post: mocks.post, request: mocks.request },
}));

vi.mock("@/lib/auth-token", () => ({ getAuthToken: mocks.token }));

import { ApiError } from "@/lib/api-client";
import { brainCollaborationApi, type BrainCollaborativeSnapshot } from "./community";

const snapshot: BrainCollaborativeSnapshot = {
  brain: { id: "brain-text-id", title: "Brain", category: "Research", description: "", root_node_id: null },
  nodes: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.token.mockResolvedValue("synthetic-supabase-token");
});

describe("Brain collaboration client conflict normalization", () => {
  it("returns a typed commit conflict from the HTTP 409 error body", async () => {
    const conflict = {
      status: "conflict",
      expectedHeadCommitId: "10000000-0000-4000-8000-000000000001",
      currentHeadCommitId: "10000000-0000-4000-8000-000000000002",
    };
    mocks.post.mockRejectedValueOnce(new ApiError("Branch head changed", 409, conflict));

    await expect(brainCollaborationApi.appendCommit("brain-text-id", "branch-id", {
      expectedHeadCommitId: conflict.expectedHeadCommitId,
      message: "Update reasoning",
      snapshot,
      operationId: "20000000-0000-4000-8000-000000000001",
    })).resolves.toEqual(conflict);

    expect(mocks.post).toHaveBeenCalledWith(
      "/api/brains/brain-text-id/branches/branch-id/commits",
      expect.objectContaining({ expectedHeadCommitId: conflict.expectedHeadCommitId }),
      expect.objectContaining({ headers: { Authorization: "Bearer synthetic-supabase-token" } }),
    );
  });

  it("returns a typed resubmission conflict from HTTP 409 without losing the original request ID", async () => {
    const conflict = {
      status: "conflicted",
      changeRequestId: "30000000-0000-4000-8000-000000000001",
      expectedTargetCommitId: "10000000-0000-4000-8000-000000000001",
      currentTargetCommitId: "10000000-0000-4000-8000-000000000002",
      replayed: false,
    };
    mocks.post.mockRejectedValueOnce(new ApiError("Main branch advanced", 409, conflict));

    await expect(brainCollaborationApi.resubmitChangeRequest(conflict.changeRequestId, {
      title: "Revised proposal",
      description: "A safer alternative",
      operationId: "20000000-0000-4000-8000-000000000002",
    })).resolves.toEqual(conflict);
  });

  it("returns a typed merge conflict from HTTP 409 for the owner review UI", async () => {
    const conflict = {
      status: "conflicted",
      changeRequestId: "30000000-0000-4000-8000-000000000002",
      expectedTargetCommitId: "10000000-0000-4000-8000-000000000003",
      currentTargetCommitId: "10000000-0000-4000-8000-000000000004",
      replayed: false,
    };
    mocks.post.mockRejectedValueOnce(new ApiError("Main branch advanced", 409, conflict));

    await expect(brainCollaborationApi.mergeChangeRequest(
      conflict.changeRequestId,
      "20000000-0000-4000-8000-000000000003",
    )).resolves.toEqual(conflict);
  });

  it("sends expert feedback with its selected Brain node context", async () => {
    const result = { commentId: "40000000-0000-4000-8000-000000000001", changeRequestId: "30000000-0000-4000-8000-000000000004", replayed: false };
    mocks.post.mockResolvedValueOnce(result);
    await expect(brainCollaborationApi.addReviewComment(result.changeRequestId, {
      nodeId: "node-42",
      body: "Evidence is missing for this decision.",
      operationId: "20000000-0000-4000-8000-000000000005",
    })).resolves.toEqual(result);
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/change-requests/30000000-0000-4000-8000-000000000004/comments",
      expect.objectContaining({ nodeId: "node-42", body: "Evidence is missing for this decision." }),
      expect.objectContaining({ headers: { Authorization: "Bearer synthetic-supabase-token" } }),
    );
  });

  it("does not swallow authorization or validation failures", async () => {
    const forbidden = new ApiError("Access revoked", 403, { code: "BRAIN_COLLABORATION_FORBIDDEN" });
    mocks.post.mockRejectedValueOnce(forbidden);

    await expect(brainCollaborationApi.resubmitChangeRequest(
      "30000000-0000-4000-8000-000000000003",
      { title: "Revised proposal", operationId: "20000000-0000-4000-8000-000000000004" },
    )).rejects.toBe(forbidden);
  });
});
