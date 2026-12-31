import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceCircle: false,
  sourceLive: false,
  envCircle: false,
  envLive: false,
  flag: { enabled: false },
  recentAuth: true,
  auth: { uid: "00000000-0000-4000-8000-000000000001" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get sharedCircles() { return state.sourceCircle; },
    get liveRooms() { return state.sourceLive; },
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedCommunitiesEnabled() { return state.envCircle; },
      get liveRoomsEnabled() { return state.envLive; },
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
vi.mock("../middleware/recent-auth", () => ({
  requireRecentAuthentication(_req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.recentAuth) { res.status(403).json({ error: "Recent auth required" }); return; }
    next();
  },
}));

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./live-rooms");

let server: Server, base = "";
const roomId = "20000000-0000-4000-8000-000000000001";
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", router);
  await new Promise<void>((r, j) => { server = app.listen(0, "127.0.0.1", (e) => (e ? j(e) : r())); });
  const a = server.address(); if (!a || typeof a === "string") throw new Error("No port");
  base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => { await new Promise<void>((r, j) => server.close((e) => e ? j(e) : r())); });
beforeEach(() => {
  vi.clearAllMocks();
  state.sourceCircle = false; state.sourceLive = false;
  state.envCircle = false; state.envLive = false;
  state.flag = { enabled: false }; state.recentAuth = true;
});

function openGates() {
  state.sourceCircle = true; state.sourceLive = true;
  state.envCircle = true; state.envLive = true;
  state.flag = { enabled: true };
}

describe("Circle live room presence & unanimous recording consent (Proposal 0045)", () => {
  it("fails closed behind release interlocks", async () => {
    const r = await fetch(`${base}/api/communities/c1/live-rooms/${roomId}/join`, { method: "POST" });
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("enforces Circle membership, consent reset on join, recent auth on recording start, and unanimous consent", async () => {
    openGates();
    state.rpc.mockResolvedValueOnce(true);
    const join = await fetch(`${base}/api/communities/c1/live-rooms/${roomId}/join`, {
      method: "POST",
      headers: { authorization: "Bearer s" },
    });
    expect(join.status).toBe(200);
    await expect(join.json()).resolves.toMatchObject({ joined: true, recordingConsent: false });
    expect(state.rpc).toHaveBeenCalledWith("join_circle_live_room_v1", {
      p_room_id: roomId,
      p_community_id: "c1",
      p_user_id: "00000000-0000-4000-8000-000000000001",
    });

    state.rpc.mockResolvedValueOnce(true);
    const consent = await fetch(`${base}/api/communities/c1/live-rooms/${roomId}/recording-consent`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ consent: true }),
    });
    expect(consent.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_live_room_recording_consent_v1", {
      p_room_id: roomId,
      p_community_id: "c1",
      p_user_id: "00000000-0000-4000-8000-000000000001",
      p_consent: true,
    });

    // Cross-circle roomId mismatch fails closed with 404 on join.
    state.rpc.mockResolvedValueOnce(false);
    const crossCircle = await fetch(`${base}/api/communities/other-circle/live-rooms/${roomId}/join`, {
      method: "POST",
      headers: { authorization: "Bearer s" },
    });
    expect(crossCircle.status).toBe(404);
    expect(state.rpc).toHaveBeenLastCalledWith("join_circle_live_room_v1", {
      p_room_id: roomId,
      p_community_id: "other-circle",
      p_user_id: "00000000-0000-4000-8000-000000000001",
    });

    state.recentAuth = false;
    expect((await fetch(`${base}/api/communities/c1/live-rooms/${roomId}/recording/start`, {
      method: "POST",
      headers: { authorization: "Bearer s" },
    })).status).toBe(403);

    state.recentAuth = true;
    state.rpc.mockRejectedValueOnce(new SupabaseError("unanimous consent", 403, JSON.stringify({ code: "42501" })));
    const blocked = await fetch(`${base}/api/communities/c1/live-rooms/${roomId}/recording/start`, {
      method: "POST",
      headers: { authorization: "Bearer s" },
    });
    expect(blocked.status).toBe(403);
    await expect(blocked.json()).resolves.toMatchObject({ code: "LIVE_ROOM_CONSENT_REQUIRED" });
  });
});
