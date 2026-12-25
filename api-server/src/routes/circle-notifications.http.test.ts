import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceCircle: false,
  sourceNotif: false,
  envCircle: false,
  envNotif: false,
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-000000000001" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get sharedCircles() { return state.sourceCircle; },
    get circleNotifications() { return state.sourceNotif; },
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedCommunitiesEnabled() { return state.envCircle; },
      get circleNotificationsEnabled() { return state.envNotif; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, getOne: async () => state.flag, rpc: state.rpc },
  SupabaseError: class extends Error { constructor(m: string, public status: number, public body?: unknown) { super(m); } },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) { res.status(401).json({ error: "Auth required" }); return; }
    req.auth = { uid: state.auth.uid }; next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.mappedUserId = req.auth!.uid; next();
  },
}));

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./circle-notifications");

let server: Server, base = "";
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", router);
  await new Promise<void>((r) => { server = app.listen(0, "127.0.0.1", r); });
  const a = server.address(); if (!a || typeof a === "string") throw new Error("No port");
  base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => { await new Promise<void>((r, j) => server.close((e) => e ? j(e) : r())); });
beforeEach(() => {
  vi.clearAllMocks();
  state.sourceCircle = false; state.sourceNotif = false;
  state.envCircle = false; state.envNotif = false;
  state.flag = { enabled: false };
});

describe("PUT /api/communities/:id/notifications/preferences (Proposal 0043)", () => {
  it("fails closed behind Circle + notification interlocks", async () => {
    state.sourceCircle = true; state.envCircle = true; state.envNotif = true; state.flag = { enabled: true };
    const r = await fetch(`${base}/api/communities/c1/notifications/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ deliveryLevel: "muted" }),
    });
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("persists caller delivery preference and blocks non-members", async () => {
    state.sourceCircle = true; state.sourceNotif = true;
    state.envCircle = true; state.envNotif = true;
    state.flag = { enabled: true };

    state.rpc.mockResolvedValueOnce(true);
    const ok = await fetch(`${base}/api/communities/c1/notifications/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ deliveryLevel: "mentions_only" }),
    });
    expect(ok.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_circle_notification_preference_v1", {
      p_community_id: "c1",
      p_user_id: "00000000-0000-4000-8000-000000000001",
      p_delivery_level: "mentions_only",
    });

    state.rpc.mockRejectedValueOnce(new SupabaseError("forbidden", 403, JSON.stringify({ code: "42501" })));
    const denied = await fetch(`${base}/api/communities/c1/notifications/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ deliveryLevel: "all" }),
    });
    expect(denied.status).toBe(403);
  });
});
