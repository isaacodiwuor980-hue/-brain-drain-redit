import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlagEnabled: true,
  rpc: vi.fn(),
  get: vi.fn(),
  getOne: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
  authEnabled: false,
}));
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedPosts: true,
    sharedComments: true,
    sharedStories: true,
    sharedCircles: true,
    following: true,
    weightedVotes: true,
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get sharedCommunitiesEnabled() { return state.enabled; } } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Creator" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (state.authEnabled) req.auth = { uid: state.mappedId, displayName: "Circle Creator" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.mappedId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature: () => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!state.dbFlagEnabled) {
      res.status(404).json({ code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
}));
import router from "./communities";

let server: Server;
let baseUrl = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.dbFlagEnabled = true;
  state.authEnabled = false;
});

describe("shared Circle API", () => {
  it("requires both server and database feature flags", async () => {
    state.enabled = false;
    let response = await fetch(`${baseUrl}/api/communities`);
    expect(response.status).toBe(404);
    state.enabled = true;
    state.dbFlagEnabled = false;
    response = await fetch(`${baseUrl}/api/communities`);
    expect(response.status).toBe(404);
  });

  it("allows a member to leave while both Circle feature gates are disabled", async () => {
    state.enabled = false;
    state.dbFlagEnabled = false;
    state.rpc.mockResolvedValueOnce("left");

    const response = await fetch(`${baseUrl}/api/communities/circle-1/leave`, {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      communityId: "circle-1",
      left: true,
      source: "supabase",
    });
    expect(state.rpc).toHaveBeenCalledWith("leave_community_v1", {
      p_community_id: "circle-1",
      p_user_id: state.mappedId,
    });
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("returns a transfer-required conflict before an owner can leave", async () => {
    state.enabled = false;
    state.dbFlagEnabled = false;
    state.rpc.mockResolvedValueOnce("steward_transfer_required");
    const response = await fetch(`${baseUrl}/api/communities/circle-1/leave`, { method: "POST" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "STEWARD_TRANSFER_REQUIRED" });
  });

  it("rejects ownership transfer when the database does not recognize the caller as owner", async () => {
    state.enabled = false;
    state.dbFlagEnabled = false;
    state.getOne.mockResolvedValueOnce({
      id: "00000000-0000-4000-8000-000000000002",
      username: "recipient",
    });
    state.rpc.mockResolvedValueOnce(false);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/transfer-stewardship`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ memberUsername: "recipient" }),
    });
    expect(response.status).toBe(403);
  });

  it("allows ownership transfer while Circle discovery and joining are disabled", async () => {
    state.enabled = false;
    state.dbFlagEnabled = false;
    state.getOne.mockResolvedValueOnce({
      id: "00000000-0000-4000-8000-000000000002",
      username: "recipient",
    });
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/transfer-stewardship`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ memberUsername: "recipient" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      communityId: "circle-1",
      memberUsername: "recipient",
      transferred: true,
      source: "supabase",
    });
    expect(state.rpc).toHaveBeenCalledWith("transfer_community_stewardship_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_member_id: "00000000-0000-4000-8000-000000000002",
    });
  });

  it("creates Circles using only the mapped Supabase identity", async () => {
    state.rpc.mockResolvedValue({ id: "circle-1" });
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "communities") return {
        id: "circle-1", name: "Learning", description: "Shared knowledge",
        image: null, icon: "book", member_count: 1, weekly_goal: null,
        created_at: "2026-12-05T07:00:00.000Z", created_by: state.mappedId,
        privacy: "public", category: null, tags: [], language: null,
        location: null, allow_mature: false, cover_image: null,
        charter_mission: null, charter_scope: null, is_active: true,
      };
      if (table === "community_members") return {
        community_id: "circle-1", user_id: state.mappedId, role: "steward",
        membership_status: "active", joined_at: "2026-12-05T07:00:00.000Z",
      };
      return null;
    });
    const response = await fetch(`${baseUrl}/api/communities`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ name: "Learning", description: "Shared knowledge", privacy: "public" }),
    });
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.community).toMatchObject({ id: "circle-1", role: "steward", isJoined: true });
    expect(state.rpc).toHaveBeenCalledWith("create_community_v1", expect.objectContaining({
      p_user_id: state.mappedId,
      p_privacy: "public",
    }));
  });

  it("hides a private Circle detail from anonymous and non-member accounts", async () => {
    const privateCircle = {
      id: "private-circle", name: "Private Research", description: "Members only",
      image: null, icon: "lock", member_count: 3, weekly_goal: null,
      created_at: "2026-12-22T10:00:00.000Z", created_by: "00000000-0000-4000-8000-000000000002",
      privacy: "private", category: null, tags: [], language: null,
      location: null, allow_mature: false, cover_image: null,
      charter_mission: null, charter_scope: null, is_active: true,
    };
    state.getOne.mockResolvedValueOnce(privateCircle);
    let response = await fetch(`${baseUrl}/api/communities/private-circle`);
    expect(response.status).toBe(404);
    expect(state.getOne).toHaveBeenCalledTimes(1);

    state.authEnabled = true;
    state.getOne.mockReset();
    state.getOne.mockResolvedValueOnce(privateCircle).mockResolvedValueOnce({
      community_id: "private-circle", user_id: state.mappedId, role: "contributor",
      membership_status: "pending", joined_at: "2026-12-22T10:00:00.000Z",
    });
    response = await fetch(`${baseUrl}/api/communities/private-circle`);
    expect(response.status).toBe(404);
    expect(state.getOne).toHaveBeenCalledTimes(2);
  });

  it("returns private Circle details only to an active member", async () => {
    state.authEnabled = true;
    state.getOne
      .mockResolvedValueOnce({
        id: "private-circle", name: "Private Research", description: "Members only",
        image: null, icon: "lock", member_count: 3, weekly_goal: null,
        created_at: "2026-12-22T10:00:00.000Z", created_by: state.mappedId,
        privacy: "private", category: null, tags: [], language: null,
        location: null, allow_mature: false, cover_image: null,
        charter_mission: null, charter_scope: null, is_active: true,
      })
      .mockResolvedValueOnce({
        community_id: "private-circle", user_id: state.mappedId, role: "contributor",
        membership_status: "active", joined_at: "2026-12-22T10:00:00.000Z",
      });
    const response = await fetch(`${baseUrl}/api/communities/private-circle`);
    expect(response.status).toBe(200);
    expect((await response.json()).community).toMatchObject({
      id: "private-circle", privacy: "private", isJoined: true,
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("lists only active-member private Circles and never exposes pending private Circles", async () => {
    state.authEnabled = true;
    const privateCircle = (id: string) => ({
      id, name: id, description: "Members only",
      image: null, icon: "lock", member_count: 2, weekly_goal: null,
      created_at: "2026-12-22T10:00:00.000Z", created_by: state.mappedId,
      privacy: "private", category: null, tags: [], language: null,
      location: null, allow_mature: false, cover_image: null,
      charter_mission: null, charter_scope: null, is_active: true,
    });
    state.get
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { community_id: "private-active", user_id: state.mappedId, role: "contributor", membership_status: "active", joined_at: "2026-12-22T10:00:00.000Z" },
        { community_id: "private-pending", user_id: state.mappedId, role: "contributor", membership_status: "pending", joined_at: "2026-12-22T10:00:00.000Z" },
      ])
      .mockResolvedValueOnce([privateCircle("private-active")]);
    const response = await fetch(`${baseUrl}/api/communities`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.communities.map((circle: { id: string }) => circle.id)).toEqual(["private-active"]);
    expect(state.get).toHaveBeenNthCalledWith(3, "communities", expect.objectContaining({
      filters: expect.objectContaining({ privacy: "eq.private" }),
    }));
  });

  it("keeps invite-only creation disabled and rejects forged role/ownership fields", async () => {
    let response = await fetch(`${baseUrl}/api/communities`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ name: "Private Club", description: "", privacy: "private" }),
    });
    expect(response.status).toBe(404);
    response = await fetch(`${baseUrl}/api/communities`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ name: "Public Club", description: "", createdBy: "attacker", role: "steward" }),
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps public join, restricted request and invite-only responses", async () => {
    state.rpc.mockResolvedValueOnce("active").mockResolvedValueOnce("pending").mockResolvedValueOnce("invite_required");
    const call = () => fetch(`${baseUrl}/api/communities/circle-1/join`, {
      method: "POST", headers: { authorization: "Bearer supabase-token" },
    });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(202);
    expect((await call()).status).toBe(403);
  });

  it("shows pending requests to an active admin with membership-approval capability", async () => {
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "community_members") return {
        community_id: "circle-1", user_id: state.mappedId, role: "contributor",
        membership_status: "active", joined_at: "2026-12-20T00:00:00.000Z",
      };
      if (table === "community_admin_assignments") return { user_id: state.mappedId };
      return null;
    });
    state.get.mockImplementation(async (table: string) => {
      if (table === "community_members") return [
        { community_id: "circle-1", user_id: state.mappedId, role: "contributor", membership_status: "active", joined_at: "2026-12-20T00:00:00.000Z" },
        { community_id: "circle-1", user_id: "00000000-0000-4000-8000-000000000002", role: "contributor", membership_status: "pending", joined_at: "2026-12-21T00:00:00.000Z" },
      ];
      if (table === "profiles") return [
        { id: state.mappedId, username: "actor", display_name: "Actor", avatar_url: null },
        { id: "00000000-0000-4000-8000-000000000002", username: "pending_user", display_name: "Pending User", avatar_url: null },
      ];
      return [];
    });

    const response = await fetch(`${baseUrl}/api/communities/circle-1/members`, {
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.members.map((member: { membershipStatus: string }) => member.membershipStatus)).toContain("pending");
    expect(state.getOne).toHaveBeenCalledWith("community_admin_assignments", expect.objectContaining({
      filters: expect.objectContaining({ membership_approval: "eq.true", revoked_at: "is.null" }),
    }));
  });

  it("does not allow unauthorized users to approve members or change roles", async () => {
    state.rpc.mockResolvedValue(false);
    state.getOne.mockImplementation(async (table: string) =>
      table === "profiles" ? { id: "00000000-0000-4000-8000-000000000002", username: "recipient" } : null,
    );
    const denied = await fetch(`${baseUrl}/api/communities/circle-1/members/recipient/approve`, {
      method: "POST", headers: { authorization: "Bearer supabase-token" },
    });
    expect(denied.status).toBe(403);
    const role = await fetch(`${baseUrl}/api/communities/circle-1/members/recipient/role`, {
      method: "PATCH", headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ role: "curator" }),
    });
    expect(role.status).toBe(403);
  });
});
