import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const OWNER = "00000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => ({
  sourceCircle: false,
  sourceNotif: false,
  envCircle: false,
  envNotif: false,
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-000000000001" } as { uid?: string },
  rpc: vi.fn(),
  transport: null as null | { send: (input: unknown) => Promise<void> },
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
vi.mock("../lib/email", () => ({
  getEmailTransport: () => state.transport,
}));

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./circle-notifications");

let server: Server, base = "";
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", router);
  await new Promise<void>((r, j) => { server = app.listen(0, "127.0.0.1", (e) => (e ? j(e) : r())); });
  const a = server.address(); if (!a || typeof a === "string") throw new Error("No port");
  base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => { await new Promise<void>((r, j) => server.close((e) => e ? j(e) : r())); });
beforeEach(() => {
  vi.clearAllMocks();
  state.sourceCircle = false; state.sourceNotif = false;
  state.envCircle = false; state.envNotif = false;
  state.flag = { enabled: false };
  state.auth.uid = OWNER;
  state.transport = null;
});

function listOutbox() {
  return fetch(`${base}/api/notifications/circle`);
}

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
      p_user_id: OWNER,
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

describe("GET /api/notifications/circle (Proposal 0036)", () => {
  it("fails closed until source, env, and server feature flags are all enabled", async () => {
    state.sourceNotif = false; state.envNotif = true; state.flag = { enabled: true };
    expect((await listOutbox()).status).toBe(404);
    state.sourceNotif = true; state.envNotif = false; state.flag = { enabled: true };
    expect((await listOutbox()).status).toBe(404);
    state.sourceNotif = true; state.envNotif = true; state.flag = { enabled: false };
    expect((await listOutbox()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("asks for the signed-in owner's rows", async () => {
    state.sourceNotif = true; state.envNotif = true; state.flag = { enabled: true };
    state.rpc.mockResolvedValue([]);
    await listOutbox();
    expect(state.rpc.mock.calls[0][0]).toBe("list_circle_notifications_v1");
    expect(state.rpc.mock.calls[0][1]).toEqual({ p_owner: OWNER, p_limit: 50 });
  });

  it("reports delivery unavailable when no email provider exists", async () => {
    state.sourceNotif = true; state.envNotif = true; state.flag = { enabled: true };
    state.rpc.mockResolvedValue([]);
    const body = await (await listOutbox()).json();
    expect(body.delivery).toBe("unavailable");
    expect(body.deliveryReason).toMatch(/no email provider/iu);
    expect(body.entries).toEqual([]);
  });

  it("maps real rows and drops failed, unknown-kind and malformed ones", async () => {
    state.sourceNotif = true; state.envNotif = true; state.flag = { enabled: true };
    state.transport = { send: async () => undefined };
    state.rpc.mockResolvedValue([
      {
        id: "11111111-1111-4111-8111-111111111111",
        circle_id: "circle-1",
        kind: "circle_reply",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
      { id: "x", circle_id: "circle-1", kind: "circle_reply", status: "sent" },
      {
        id: "y",
        circle_id: "circle-2",
        kind: "nonsense",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
      {
        id: "z",
        circle_id: "circle-3",
        kind: "circle_reply",
        created_at: "2026-12-17T09:00:00.000Z",
        status: "failed",
      },
      null,
    ]);

    const body = await (await listOutbox()).json();
    expect(body.delivery).toBe("email");
    expect(body.entries).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        circleId: "circle-1",
        kind: "circle_reply",
        createdAt: "2026-12-17T09:00:00.000Z",
        status: "sent",
      },
    ]);
  });

  it("answers 503 when the outbox cannot be read", async () => {
    state.sourceNotif = true; state.envNotif = true; state.flag = { enabled: true };
    state.rpc.mockRejectedValue(new Error("down"));
    const response = await listOutbox();
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("CIRCLE_NOTIFICATIONS_UNAVAILABLE");
  });
});
