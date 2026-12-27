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
    status = 500;
    body = "";
  },
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Steward" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Steward" };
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
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.dbFlagEnabled = true;
  state.getOne.mockResolvedValue({ id: state.targetId, username: "target_user" });
});

const request = (path: string, method: string, body?: unknown, extraHeaders: Record<string, string> = { "Idempotency-Key": "00000000-0000-4000-8000-000000000099" }) =>
  fetch(`${baseUrl}/api/communities/circle-1${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer test-token", ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("Circle admin governance API", () => {
  it("keeps Owner bootstrap behind both Circle release gates", async () => {
    state.enabled = false;
    const response = await request("/admin-owner/bootstrap", "POST", {});
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects missing or malformed idempotency keys before governance RPC calls", async () => {
    const missing = await request("/admin-owner/bootstrap", "POST", {}, {});
    const malformed = await request("/admin-owner/bootstrap", "POST", {}, { "Idempotency-Key": "not-a-uuid" });
    expect(missing.status).toBe(400);
    expect(malformed.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("bootstraps the existing active steward without changing membership roles", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await request("/admin-owner/bootstrap", "POST", {});
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("bootstrap_community_owner_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_request_id: "00000000-0000-4000-8000-000000000099",
    }));
  });

  it("lists server-authorized administrators with mapped profile data", async () => {
    state.rpc.mockResolvedValueOnce([{
      user_id: state.targetId,
      admin_role: "moderator",
      membership_approval: false,
      role_assignment: false,
      content_moderation: true,
      assigned_at: "2026-12-21T10:00:00.000Z",
    }]);
    state.get.mockResolvedValueOnce([{
      id: state.targetId,
      username: "target_user",
      display_name: "Target User",
      avatar_url: null,
    }]);
    const response = await request("/admins", "GET");
    expect(response.status).toBe(200);
    expect((await response.json()).admins[0]).toMatchObject({
      username: "target_user",
      role: "moderator",
      capabilities: { contentModeration: true },
    });
  });

  it("validates and sends role assignments to the atomic RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await request("/admins", "POST", {
      memberUsername: "target_user",
      role: "moderator",
      membershipApproval: false,
      roleAssignment: false,
      contentModeration: true,
    });
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("set_community_admin_assignment_v1", expect.objectContaining({
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_target_user_id: state.targetId,
      p_admin_role: "moderator",
      p_revoke: false,
      p_content_moderation: true,
      p_request_id: "00000000-0000-4000-8000-000000000099",
    }));
  });

  it("does not claim an assignment succeeded when the database rejects it", async () => {
    state.rpc.mockResolvedValueOnce(false);
    const response = await request("/admins", "POST", {
      memberUsername: "target_user",
      role: "admin",
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/Top Poster/);
  });

  it("revokes an administrator through the server-side hierarchy check", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await request("/admins/target_user", "DELETE");
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_community_admin_assignment_v1", expect.objectContaining({
      p_target_user_id: state.targetId,
      p_admin_role: null,
      p_revoke: true,
      p_request_id: "00000000-0000-4000-8000-000000000099",
    }));
  });

  it("transfers Owner only through the audited Owner-transfer RPC", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await request("/admin-owner/transfer", "POST", { memberUsername: "target_user" });
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("transfer_community_owner_v1", expect.objectContaining({
      p_actor_id: state.mappedId,
      p_target_user_id: state.targetId,
      p_request_id: expect.any(String),
    }));
  });

  it("rejects unknown fields and malformed usernames before database calls", async () => {
    const extra = await request("/admins", "POST", { memberUsername: "target_user", role: "moderator", actorId: "spoof" });
    const malformed = await request("/admins", "POST", { memberUsername: "x", role: "moderator" });
    expect(extra.status).toBe(400);
    expect(malformed.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
