import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  released: true,
  admin: false,
  rpc: vi.fn(), get: vi.fn(), update: vi.fn(),
  Fail: class extends Error { constructor(message: string, public status: number, public body?: unknown) { super(message); } },
}));
vi.mock("../lib/content-release-gates", () => ({ CONTENT_RELEASE_GATES: { get sharedPosts() { return state.released; } } }));
vi.mock("../lib/config", () => ({ config: { features: { sharedPostsEnabled: true } } }));
vi.mock("../lib/admin", () => ({ isAdminAuth: () => state.admin }));
vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, update: state.update },
  SupabaseError: state.Fail,
}));
vi.mock("../middleware/auth", () => ({ requireAuth: (req: express.Request, _res: unknown, next: () => void) => { req.auth = { uid: "u" }; next(); } }));
vi.mock("../middleware/identity-map", () => ({ requireMappedIdentity: (req: express.Request, _res: unknown, next: () => void) => { req.mappedUserId = "viewer"; next(); } }));
vi.mock("../middleware/recent-auth", () => ({ requireRecentAuthentication: (_req: unknown, _res: unknown, next: () => void) => next() }));

import router from "./post-reports";

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
afterAll(() => { server.close(); });
beforeEach(() => { vi.clearAllMocks(); state.released = true; state.admin = false; });

const report = () => fetch(`${base}/posts/p1/report`, { method: "POST" });

describe("post reports", () => {
  it("is closed until shared posts are released", async () => {
    state.released = false;
    expect((await report()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("sends the server's identity, never one from the request", async () => {
    state.rpc.mockResolvedValue("reported");
    expect((await report()).status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("submit_post_report_v1", { p_post_id: "p1", p_reporter_id: "viewer" });
  });
  it.each([["P0002", 404], ["54000", 429], ["XX000", 503]])("maps database code %s", async (code, status) => {
    state.rpc.mockRejectedValue(new state.Fail("x", 400, JSON.stringify({ code })));
    expect((await report()).status).toBe(status);
  });
  it("shows the queue to admins only", async () => {
    expect((await fetch(`${base}/moderation/queue`)).status).toBe(403);
    expect(state.get).not.toHaveBeenCalled();
    state.admin = true;
    state.get.mockImplementation(async (table: string) => ({
      post_reports: [{ post_id: "p1" }, { post_id: "p1" }],
      post_flag_state: [{ post_id: "p2", brigade_until: "2999-01-01T00:00:00Z", ring_until: null }],
      posts: [{ id: "p1", content: "<b>hi</b>" }, { id: "p2", content: "there" }],
    })[table]);
    const body = await (await fetch(`${base}/moderation/queue`)).json();
    expect(body.items).toEqual([
      { postId: "p1", excerpt: " hi ", reports: 2, flags: [] },
      { postId: "p2", excerpt: "there", reports: 0, flags: ["burst of new accounts"] },
    ]);
  });
});
