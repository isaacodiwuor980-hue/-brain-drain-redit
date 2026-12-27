import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-000000000001" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { get sharedPosts() { return state.sourceGate; } },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get sharedPostsEnabled() { return state.envGate; } } },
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
const { default: router } = await import("./post-field-audience");

let server: Server, base = "";
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", router);
  await new Promise<void>((r, j) => { server = app.listen(0, "127.0.0.1", (e) => (e ? j(e) : r())); });
  const a = server.address(); if (!a || typeof a === "string") throw new Error("No port");
  base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => { await new Promise<void>((r, j) => server.close((e) => e ? j(e) : r())); });
beforeEach(() => { vi.clearAllMocks(); state.sourceGate = false; state.envGate = false; state.flag = { enabled: false }; });

describe("PUT /api/posts/:id/field-audience (Proposal 0041)", () => {
  it("fails closed while shared-posts triple gate is closed", async () => {
    state.envGate = true; state.flag = { enabled: true };
    const r = await fetch(`${base}/api/posts/p1/field-audience`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ fieldKey: "evidence", audience: "followers" }),
    });
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("validates circle_members scope, passes mapped actor id, and maps author denial to 403", async () => {
    state.sourceGate = true; state.envGate = true; state.flag = { enabled: true };
    const missingCircle = await fetch(`${base}/api/posts/p1/field-audience`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ fieldKey: "attachments", audience: "circle_members" }),
    });
    expect(missingCircle.status).toBe(400);

    state.rpc.mockResolvedValueOnce(true);
    const ok = await fetch(`${base}/api/posts/p1/field-audience`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ fieldKey: "attachments", audience: "circle_members", circleId: "circle-1" }),
    });
    expect(ok.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_post_field_audience_v1", {
      p_post_id: "p1",
      p_actor_id: "00000000-0000-4000-8000-000000000001",
      p_field_key: "attachments",
      p_audience: "circle_members",
      p_circle_id: "circle-1",
    });

    state.rpc.mockRejectedValueOnce(new SupabaseError("forbidden", 403, JSON.stringify({ code: "42501" })));
    const denied = await fetch(`${base}/api/posts/p1/field-audience`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ fieldKey: "metrics", audience: "only_me" }),
    });
    expect(denied.status).toBe(403);
  });
});
