import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ get: vi.fn(), getOne: vi.fn(), insert: vi.fn(), rpc: vi.fn(), update: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class SupabaseError extends Error { constructor(message: string, public status: number) { super(message); } },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const uid = req.header("x-synthetic-user");
    if (!uid) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid, authTime: Math.floor(Date.now() / 1000) } as express.Request["auth"]; next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) { req.mappedUserId = req.auth!.uid; next(); },
}));
import labels from "./labels";
import coordination from "./coordination";

const alice = "00000000-0000-4000-8000-000000000001", bob = "00000000-0000-4000-8000-000000000002";
let server: Server, base: string;
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use("/api", labels, coordination);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
afterAll(() => { server.close(); });
beforeEach(() => {
  vi.resetAllMocks(); db.isConfigured.mockReturnValue(true);
  db.get.mockResolvedValue([]); db.getOne.mockResolvedValue(null);
});
const call = (path: string, method = "GET", body?: unknown, user = alice) => fetch(base + path, {
  method, headers: { "x-synthetic-user": user, "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const evidence = { userId: bob, domain: "medicine", sourceId: "case-1", sourceVersion: "1", idempotencyKey: alice, type: "correction_accepted" };

describe("labels API", () => {
  it("returns the caller's own self-test style, private by default", async () => {
    db.getOne.mockImplementation(async (table: string) => (table === "personality_results" ? { extraversion: "1.50" } : null));
    const response = await call("/me/labels");
    expect(await response.json()).toEqual({ expertise: [], socialStyle: "Introvert", visibility: { showExpertise: false, showSocialStyle: false } });
  });

  it("keeps other people's labels and the scan behind their gates", async () => {
    expect((await call(`/profiles/${bob}/labels`)).status).toBe(404);
    expect((await call("/moderation/coordination/scan", "POST")).status).toBe(404);
    expect((await call("/me/knowledge-calls")).status).toBe(404);
    expect(db.get).not.toHaveBeenCalled();
  });

  it("refuses evidence from someone who is not an expert in the domain, or about themselves", async () => {
    expect((await call("/expertise/evidence", "POST", evidence)).status).toBe(403);
    expect((await call("/expertise/evidence", "POST", { ...evidence, userId: alice })).status).toBe(403);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("records evidence from a verified expert with that expert as verifier", async () => {
    db.get.mockResolvedValue([{ user_id: alice, expertise_tags: ["Medicine"] }]);
    expect((await call("/expertise/evidence", "POST", evidence)).status).toBe(201);
    expect(db.insert).toHaveBeenCalledWith("tsrg_domain_evidence_events", expect.objectContaining({
      user_id: bob, verified_by: alice, verification_method: "human_adjudication",
    }));
  });
});

describe("knowledge calls when released", () => {
  it("offers only posts in the person's field, without vote numbers", async () => {
    vi.resetModules();
    vi.doMock("../lib/label-release", () => ({ KNOWLEDGE_CALLS_RELEASE_APPROVED: true, PUBLIC_LABELS_RELEASE_APPROVED: false }));
    const app = express();
    app.use("/api", (await import("./labels")).default);
    const released = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const now = new Date().toISOString();
    db.get.mockImplementation(async (table: string) => {
      if (table === "tsrg_domain_evidence_events") {
        return Array.from({ length: 4 }, (_, i) => ({
          user_id: alice, domain_key: "farming", source_id: `s${i}`, event_type: "correction_accepted",
          verification_method: "artifact_verified", verified_by: bob, resolution: null,
          prediction_probability: null, resolved_outcome: null, created_at: now, resolved_at: null,
        }));
      }
      return [];
    });
    const post = (id: string, tags: string[]) => ({ id, user_id: bob, topic_id: null, content: "How do I stop blight?", tags, created_at: now });
    db.rpc.mockResolvedValue([post("p1", ["Farming"]), post("p2", ["law"])]);
    const response = await fetch(`http://127.0.0.1:${(released.address() as { port: number }).port}/api/me/knowledge-calls`, { headers: { "x-synthetic-user": alice } });
    const body = await response.json() as { calls: { postId: string; reasons: string[] }[] };
    expect(body.calls.map((c) => c.postId)).toEqual(["p1"]);
    expect(db.rpc).toHaveBeenCalledWith("get_tsrg_feed_candidates_v1", { p_viewer_id: alice, p_limit: 200 });
    released.close();
    vi.doUnmock("../lib/label-release");
  });
});
