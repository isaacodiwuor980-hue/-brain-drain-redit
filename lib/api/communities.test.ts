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
  listSharedCommunityAdmins, bootstrapSharedCommunityOwner, assignSharedCommunityAdmin,
  revokeSharedCommunityAdmin, transferSharedCommunityOwner,
  declineSharedCommunityMember, removeSharedCommunityMember, banSharedCommunityMember, unbanSharedCommunityMember,
  listSharedCommunityBans, listSharedCommunityModerationAudit,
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
    await createSharedCommunity({ name: "Learning", description: "Shared knowledge" }, "supabase-token");
    expect(mock.post).toHaveBeenCalledWith("/api/communities", expect.not.objectContaining({
      createdBy: expect.anything(), role: expect.anything(), id: expect.anything(),
    }), expect.objectContaining({ headers: { Authorization: "Bearer supabase-token" } }));
  });
  it("handles join and leave confirmation", async () => {
    mock.post.mockResolvedValueOnce({ communityId: "circle-1", joinStatus: "pending" })
      .mockResolvedValueOnce({ communityId: "circle-1", left: true });
    await expect(joinSharedCommunity("circle-1", "supabase-token")).resolves.toBe("pending");
    await expect(leaveSharedCommunity("circle-1", "supabase-token")).resolves.toBe(true);
  });
  it("uses write idempotency keys only for Circle governance mutations", async () => {
    const requestId = "00000000-0000-4000-8000-000000000123";
    mock.get.mockResolvedValue({
      source: "supabase", admins: [], viewerRole: null, viewerCapabilities: null,
    });
    await listSharedCommunityAdmins("circle-1", "supabase-token");
    expect(mock.get).toHaveBeenCalledWith(
      "/api/communities/circle-1/admins",
      expect.objectContaining({ headers: { Authorization: "Bearer supabase-token" } }),
    );
    mock.post.mockResolvedValueOnce({ bootstrapped: true, role: "owner" })
      .mockResolvedValueOnce({ assigned: true, role: "admin" })
      .mockResolvedValueOnce({ transferred: true });
    mock.request.mockResolvedValueOnce({ revoked: true });
    await bootstrapSharedCommunityOwner("circle-1", "supabase-token", requestId);
    await assignSharedCommunityAdmin("circle-1", {
      memberUsername: "member_one", role: "admin",
      capabilities: { membershipApproval: false, roleAssignment: false, contentModeration: true },
    }, "supabase-token", requestId);
    await revokeSharedCommunityAdmin("circle-1", "member_one", "supabase-token", requestId);
    await transferSharedCommunityOwner("circle-1", "member_two", "supabase-token", requestId);
    const headers = [
      mock.post.mock.calls[0][2].headers,
      mock.post.mock.calls[1][2].headers,
      mock.request.mock.calls[0][1].headers,
      mock.post.mock.calls[2][2].headers,
    ];
    for (const value of headers) expect(value["Idempotency-Key"]).toBe(requestId);
  });
  it("reuses a generated governance request ID after an ambiguous failure, then rotates after success", async () => {
    mock.post.mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce({ bootstrapped: true, role: "owner" })
      .mockResolvedValueOnce({ bootstrapped: true, role: "owner" });
    await expect(bootstrapSharedCommunityOwner("circle-retry", "supabase-token"))
      .rejects.toThrow("connection reset");
    await expect(bootstrapSharedCommunityOwner("circle-retry", "supabase-token"))
      .resolves.toBeUndefined();
    await expect(bootstrapSharedCommunityOwner("circle-retry", "supabase-token"))
      .resolves.toBeUndefined();
    const keys = mock.post.mock.calls.map((call) => call[2].headers["Idempotency-Key"]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });
  it("rejects a malformed caller-supplied governance request ID", async () => {
    await expect(bootstrapSharedCommunityOwner("circle-1", "supabase-token", "bad-id"))
      .rejects.toThrow("Circle governance request ID must be a UUID");
    expect(mock.post).not.toHaveBeenCalled();
  });
  it("validates moderation roster and audit read responses", async () => {
    mock.get.mockResolvedValueOnce({
      source: "supabase",
      bans: [{
        username: "member_one",
        displayName: "Member One",
        reasonCode: "spam",
        createdAt: 100,
        expiresAt: null,
        createdByUsername: "moderator",
      }],
    });
    await expect(listSharedCommunityBans("circle-1", "supabase-token")).resolves.toMatchObject([
      { username: "member_one", reasonCode: "spam", expiresAt: null },
    ]);
    expect(mock.get).toHaveBeenCalledWith(
      "/api/communities/circle-1/bans",
      expect.objectContaining({ cache: "no-store", headers: { Authorization: "Bearer supabase-token" } }),
    );

    mock.get.mockResolvedValueOnce({
      source: "supabase",
      events: [{
        id: "event-1",
        actorUsername: "moderator",
        targetUsername: "member_one",
        action: "member_banned",
        reasonCode: "spam",
        metadata: { expires_at: null },
        createdAt: 100,
      }],
    });
    await expect(listSharedCommunityModerationAudit("circle-1", "supabase-token")).resolves.toMatchObject([
      { action: "member_banned", targetUsername: "member_one" },
    ]);
  });

  it("uses idempotent member actions and retains the ban expiry across ambiguous retries", async () => {
    mock.post.mockResolvedValueOnce({ declined: true })
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce({ banned: true, expiresAt: expect.any(String) });
    mock.request.mockResolvedValueOnce({ removed: true })
      .mockResolvedValueOnce({ unbanned: true });

    await declineSharedCommunityMember("circle-actions", "member_one", "supabase-token");
    await removeSharedCommunityMember("circle-actions", "member_one", "spam", "supabase-token");
    await expect(banSharedCommunityMember("circle-actions", "member_one", "spam", 7, "supabase-token"))
      .rejects.toThrow("connection reset");
    const firstBanPayload = mock.post.mock.calls[1][1] as { expiresAt: string };
    mock.post.mockResolvedValueOnce({ banned: true, expiresAt: firstBanPayload.expiresAt });
    await banSharedCommunityMember("circle-actions", "member_one", "spam", 7, "supabase-token");
    await unbanSharedCommunityMember("circle-actions", "member_one", "supabase-token");

    const firstBanHeaders = mock.post.mock.calls[1][2].headers;
    const retryBanHeaders = mock.post.mock.calls[2][2].headers;
    expect(retryBanHeaders["Idempotency-Key"]).toBe(firstBanHeaders["Idempotency-Key"]);
    expect((mock.post.mock.calls[2][1] as { expiresAt: string }).expiresAt).toBe(firstBanPayload.expiresAt);
    expect(mock.request.mock.calls[0][1].headers["Idempotency-Key"]).toBeDefined();
    expect(mock.request.mock.calls[1][1].headers["Idempotency-Key"]).toBeDefined();
  });

  it("uses authenticated admin endpoints for membership and charter changes", async () => {
    mock.post.mockResolvedValue({ approved: true });
    await expect(approveSharedCommunityMember("circle-1", "member_one", "supabase-token")).resolves.toBeUndefined();
    mock.request.mockResolvedValue({ role: "curator" });
    await expect(setSharedCommunityRole("circle-1", "member_one", "curator", "supabase-token")).resolves.toBeUndefined();
    mock.post.mockResolvedValue({ transferred: true });
    await expect(transferSharedCommunityStewardship("circle-1", "member_one", "supabase-token")).resolves.toBeUndefined();
    mock.request.mockResolvedValue({ communityId: "circle-1", charter: { mission: "Learn", scope: "Share useful knowledge" } });
    await expect(updateSharedCommunityCharter("circle-1", { mission: "Learn", scope: "Share useful knowledge" }, "supabase-token")).resolves.toBeUndefined();
  });
});
