import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  circlesEnabled: true,
  invitationsEnabled: true,
  dbFlagEnabled: true,
  rpc: vi.fn(),
  get: vi.fn(),
  getOne: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
  authEnabled: false,
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedCircles: true,
  },
}));
vi.mock("../lib/circle-release-gates", () => ({
  CIRCLE_RELEASE_GATES: {
    invitations: true,
    events: false,
    moderationQueue: false,
    communityContent: false,
    chatSearchBadges: false,
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    circleInvitations: { tokenSecret: "a".repeat(64) },
    features: {
      get sharedCommunitiesEnabled() { return state.circlesEnabled; },
      get sharedCircleInvitationsEnabled() { return state.invitationsEnabled; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  SupabaseError: class SupabaseError extends Error {
    body = "";
  },
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Member" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (state.authEnabled) req.auth = { uid: state.mappedId, displayName: "Circle Member" };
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
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.circlesEnabled = true;
  state.invitationsEnabled = true;
  state.dbFlagEnabled = true;
  state.authEnabled = false;
});

const requestId = "00000000-0000-4000-8000-000000000099";
const token = "A".repeat(43);
const invitationId = "00000000-0000-4000-8000-000000000088";

describe("shared Circle invitation API", () => {
  it("fails closed unless source, server, and database invitation gates are enabled", async () => {
    state.invitationsEnabled = false;
    let response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(404);
    state.invitationsEnabled = true;
    state.dbFlagEnabled = false;
    response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("creates a bounded, expiring invitation with an idempotency key and returns the bearer token once", async () => {
    state.rpc.mockResolvedValueOnce([{
      invitation_id: invitationId,
      expires_at: "2027-01-01T00:00:00.000Z",
      max_uses: 3,
      use_count: 0,
      revoked_at: null,
    }]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer supabase-token",
        "idempotency-key": requestId,
      },
      body: JSON.stringify({ maxUses: 3, expiresInDays: 7 }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.invitation).toMatchObject({ id: invitationId, maxUses: 3, useCount: 0, status: "active" });
    expect(state.rpc).toHaveBeenCalledWith("create_community_invitation_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_max_uses: 3,
      p_request_id: requestId,
      p_request_fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it("does not preview a target-bound invitation without the intended account identity", async () => {
    state.authEnabled = true;
    state.rpc.mockResolvedValueOnce([]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(404);
    expect(state.rpc).toHaveBeenCalledWith("preview_community_invitation_v1", {
      p_community_id: "circle-1",
      p_token_hash: expect.any(String),
      p_user_id: state.mappedId,
    });
  });

  it("rejects multi-use invitations when they are targeted to one account", async () => {
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer supabase-token",
        "idempotency-key": requestId,
      },
      body: JSON.stringify({ targetUsername: "specific_user", maxUses: 2, expiresInDays: 7 }),
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("previews only a valid invitation and never caches the response", async () => {
    state.rpc.mockResolvedValueOnce([{
      community_id: "circle-1",
      name: "Research Circle",
      description: "Evidence-led research",
      icon: "book",
      image: null,
      member_count: 8,
      privacy: "private",
      expires_at: "2027-01-01T00:00:00.000Z",
      max_uses: 1,
      use_count: 0,
    }]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      community: { id: "circle-1", name: "Research Circle", privacy: "private" },
      maxUses: 1,
      useCount: 0,
      source: "supabase",
    });
  });

  it("lists invitations only through the capability-checked RPC", async () => {
    state.rpc.mockResolvedValueOnce([{
      invitation_id: invitationId,
      created_by: state.mappedId,
      target_user_id: null,
      max_uses: 1,
      use_count: 0,
      expires_at: "2027-01-01T00:00:00.000Z",
      revoked_at: null,
      created_at: "2026-12-22T12:00:00.000Z",
    }]);
    state.get.mockResolvedValueOnce([{ id: state.mappedId, username: "circle_admin", display_name: "Admin" }]);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations`, {
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).invitations[0]).toMatchObject({
      id: invitationId, createdByUsername: "circle_admin", status: "active",
    });
    expect(state.rpc).toHaveBeenCalledWith("list_community_invitations_v1", {
      p_community_id: "circle-1", p_actor_id: state.mappedId, p_limit: 50,
    });
  });

  it("revokes invitations with an idempotent audited RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/${invitationId}`, {
      method: "DELETE",
      headers: { authorization: "Bearer supabase-token", "idempotency-key": requestId },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ invitationId, revoked: true });
    expect(state.rpc).toHaveBeenCalledWith("revoke_community_invitation_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_invitation_id: invitationId,
      p_request_id: requestId,
    });
  });

  it("accepts an invitation only for the authenticated mapped account", async () => {
    state.rpc.mockResolvedValueOnce("active");
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer supabase-token",
        "idempotency-key": requestId,
      },
      body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ communityId: "circle-1", joinStatus: "member", accepted: true });
    expect(state.rpc).toHaveBeenCalledWith("accept_community_invitation_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_user_id: state.mappedId,
      p_request_id: requestId,
    }));
  });

  it("does not leak a distinction between a missing, revoked, expired, or exhausted invitation", async () => {
    state.rpc.mockResolvedValueOnce("invalid");
    const response = await fetch(`${baseUrl}/api/communities/circle-1/invitations/accept`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer supabase-token",
        "idempotency-key": requestId,
      },
      body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "INVITE_INVALID" });
  });

  it("rejects malformed tokens and missing idempotency keys before database calls", async () => {
    const malformed = await fetch(`${baseUrl}/api/communities/circle-1/invitations/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "bad" }),
    });
    const missingKey = await fetch(`${baseUrl}/api/communities/circle-1/invitations/accept`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({ token }),
    });
    expect(malformed.status).toBe(400);
    expect(missingKey.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
