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
  targetId: "00000000-0000-4000-8000-000000000002",
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { sharedCircles: true },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get sharedCommunitiesEnabled() { return state.enabled; } } },
}));
vi.mock("../lib/supabase", () => ({
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status = 500, public body = "") {
      super(message);
    }
  },
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Moderator" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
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

import { SupabaseError } from "../lib/supabase";
import router from "./communities";

let server: Server;
let baseUrl = "";
const requestId = "40000000-0000-4000-8000-000000000001";
const headers = { authorization: "Bearer test-token", "Idempotency-Key": requestId };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.dbFlagEnabled = true;
  state.getOne.mockResolvedValue({ id: state.targetId, username: "target_user" });
});

describe("Circle member lifecycle API", () => {
  it("keeps every new member lifecycle mutation behind both shared Circle gates", async () => {
    state.enabled = false;
    const decline = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/decline`, {
      method: "POST", headers,
    });
    const remove = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user`, {
      method: "DELETE", headers, body: JSON.stringify({ reasonCode: "spam" }),
    });
    const ban = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/ban`, {
      method: "POST", headers, body: JSON.stringify({ reasonCode: "spam", expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() }),
    });
    const unban = await fetch(`${baseUrl}/api/communities/circle-1/bans/target_user`, {
      method: "DELETE", headers,
    });
    expect([decline.status, remove.status, ban.status, unban.status]).toEqual([404, 404, 404, 404]);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns a no-store ban roster with profile names from the authorized RPC", async () => {
    state.rpc.mockResolvedValueOnce([{
      user_id: state.targetId,
      reason_code: "spam",
      created_at: "2026-12-22T10:00:00.000Z",
      expires_at: null,
      created_by: state.mappedId,
    }]);
    state.get.mockResolvedValueOnce([
      { id: state.targetId, username: "target_user", display_name: "Target User" },
      { id: state.mappedId, username: "moderator_user", display_name: "Moderator User" },
    ]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/bans`, { headers: { authorization: "Bearer test-token" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      bans: [{
        username: "target_user",
        displayName: "Target User",
        reasonCode: "spam",
        createdByUsername: "moderator_user",
        expiresAt: null,
      }],
    });
    expect(state.rpc).toHaveBeenCalledWith("list_community_member_bans_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
    });
  });

  it("maps missing moderation capability to forbidden instead of an outage", async () => {
    const denied = new SupabaseError("denied", 403, JSON.stringify({ code: "42501" }));
    state.rpc.mockRejectedValueOnce(denied);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/bans`, {
      headers: { authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "MODERATION_FORBIDDEN" });
  });

  it("returns a bounded moderation audit with actor and target identities", async () => {
    state.rpc.mockResolvedValueOnce([{
      id: "50000000-0000-4000-8000-000000000001",
      actor_id: state.mappedId,
      target_user_id: state.targetId,
      action: "member_removed",
      reason_code: "spam",
      metadata: { previous_status: "active" },
      created_at: "2026-12-22T10:00:00.000Z",
    }]);
    state.get.mockResolvedValueOnce([
      { id: state.mappedId, username: "moderator_user", display_name: "Moderator User" },
      { id: state.targetId, username: "target_user", display_name: "Target User" },
    ]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/moderation/audit`, {
      headers: { authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      events: [{
        actorUsername: "moderator_user",
        targetUsername: "target_user",
        action: "member_removed",
        reasonCode: "spam",
      }],
    });
    expect(state.rpc).toHaveBeenCalledWith("list_community_member_moderation_audit_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_limit: 50,
    });
  });

  it("returns a generic forbidden response when a banned account tries to rejoin", async () => {
    state.rpc.mockResolvedValueOnce("banned");
    const response = await fetch(`${baseUrl}/api/communities/circle-1/join`, {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CIRCLE_BANNED" });
  });

  it("requires an idempotency key before resolving the target or calling the database", async () => {
    const response = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/decline`, {
      method: "POST", headers: { authorization: "Bearer test-token" },
    });
    expect(response.status).toBe(400);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("declines a pending request using the mapped actor and target identity", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/decline`, {
      method: "POST", headers,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ declined: true, username: "target_user" });
    expect(state.rpc).toHaveBeenCalledWith("decline_community_member_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_member_id: state.targetId,
      p_request_id: requestId,
    });
  });

  it("removes a member with a validated reason code and stable request ID", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user`, {
      method: "DELETE",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: "repeated_disruption" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ removed: true, username: "target_user" });
    expect(state.rpc).toHaveBeenCalledWith("remove_community_member_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_member_id: state.targetId,
      p_reason_code: "repeated_disruption",
      p_request_id: requestId,
    });
  });

  it("bans a member for a bounded duration and supports permanent bans", async () => {
    state.rpc.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const timed = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/ban`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: "spam", expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() }),
    });
    expect(timed.status).toBe(200);
    expect(state.rpc).toHaveBeenNthCalledWith(1, "ban_community_member_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_member_id: state.targetId,
      p_reason_code: "spam",
      p_expires_at: expect.any(String),
      p_request_id: requestId,
    }));

    const permanent = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/ban`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", "Idempotency-Key": "40000000-0000-4000-8000-000000000002" },
      body: JSON.stringify({ reasonCode: "safety", expiresAt: null }),
    });
    expect(permanent.status).toBe(200);
    expect(state.rpc).toHaveBeenNthCalledWith(2, "ban_community_member_v1", expect.objectContaining({
      p_reason_code: "safety",
      p_expires_at: null,
    }));
  });

  it("revokes a ban through the server-authorized unban RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/bans/target_user`, {
      method: "DELETE", headers,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ unbanned: true, username: "target_user" });
    expect(state.rpc).toHaveBeenCalledWith("unban_community_member_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_member_id: state.targetId,
      p_request_id: requestId,
    });
  });

  it("rejects malformed reason codes and does not call Supabase", async () => {
    const response = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/ban`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: "whatever", expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() }),
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("does not claim success when the RPC denies the action", async () => {
    state.rpc.mockResolvedValueOnce(false);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/members/target_user/decline`, {
      method: "POST", headers,
    });
    expect(response.status).toBe(403);
  });
});
