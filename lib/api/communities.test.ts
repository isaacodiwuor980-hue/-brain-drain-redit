import { afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn() }));
vi.mock("../api-client", () => ({
  api: mock,
  ApiError: class MockApiError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
import { ApiError } from "../api-client";
import {
  approveSharedCommunityMember, createSharedCommunity, isSharedCommunitiesFeatureDisabled,
  joinSharedCommunity, leaveSharedCommunity, listSharedCommunities, setSharedCommunityRole,
  transferSharedCommunityStewardship, updateSharedCommunityCharter,
} from "./communities";
afterEach(() => vi.clearAllMocks());
const circle = {
  id: "circle-1", name: "Learning", description: "Shared knowledge", memberCount: 1,
  active: true, privacy: "public", joinStatus: "member", isJoined: true, role: "steward",
  tags: [], isDevelopmentSample: false,
};

describe("shared Communities API client", () => {
  it("recognizes only the explicit disabled response", () => {
    expect(isSharedCommunitiesFeatureDisabled(new ApiError("off", 404, { code: "FEATURE_DISABLED" }))).toBe(true);
    expect(isSharedCommunitiesFeatureDisabled(new ApiError("missing", 404, { code: "CIRCLES_UNAVAILABLE" }))).toBe(false);
    expect(isSharedCommunitiesFeatureDisabled(new ApiError("outage", 503, { code: "CIRCLES_UNAVAILABLE" }))).toBe(false);
  });
  it("validates the shared catalogue source", async () => {
    mock.get.mockResolvedValue({ communities: [circle], source: "supabase" });
    await expect(listSharedCommunities()).resolves.toEqual([circle]);
    mock.get.mockResolvedValueOnce({ communities: [], source: "indexeddb" });
    await expect(listSharedCommunities()).rejects.toThrow("Invalid Circle catalogue response");
  });
  it("creates a Circle without client ownership or role claims", async () => {
    mock.post.mockResolvedValue({ community: circle, source: "supabase" });
    await createSharedCommunity({ name: "Learning", description: "Shared knowledge" }, "firebase-token");
    expect(mock.post).toHaveBeenCalledWith("/api/communities", expect.not.objectContaining({
      createdBy: expect.anything(), role: expect.anything(), id: expect.anything(),
    }), expect.objectContaining({ headers: { Authorization: "Bearer firebase-token" } }));
  });
  it("handles join and leave confirmation", async () => {
    mock.post.mockResolvedValueOnce({ communityId: "circle-1", joinStatus: "pending" })
      .mockResolvedValueOnce({ communityId: "circle-1", left: true });
    await expect(joinSharedCommunity("circle-1", "firebase-token")).resolves.toBe("pending");
    await expect(leaveSharedCommunity("circle-1", "firebase-token")).resolves.toBe(true);
  });
  it("uses authenticated admin endpoints for membership and charter changes", async () => {
    mock.post.mockResolvedValue({ approved: true });
    await expect(approveSharedCommunityMember("circle-1", "member_one", "firebase-token")).resolves.toBeUndefined();
    mock.request.mockResolvedValue({ role: "curator" });
    await expect(setSharedCommunityRole("circle-1", "member_one", "curator", "firebase-token")).resolves.toBeUndefined();
    mock.post.mockResolvedValue({ transferred: true });
    await expect(transferSharedCommunityStewardship("circle-1", "member_one", "firebase-token")).resolves.toBeUndefined();
    mock.request.mockResolvedValue({ communityId: "circle-1", charter: { mission: "Learn", scope: "Share useful knowledge" } });
    await expect(updateSharedCommunityCharter("circle-1", { mission: "Learn", scope: "Share useful knowledge" }, "firebase-token")).resolves.toBeUndefined();
  });
});
