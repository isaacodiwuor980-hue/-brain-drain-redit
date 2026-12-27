import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  dbFlag: true,
  getOne: vi.fn(),
  rpc: vi.fn(),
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
vi.mock("../lib/config", () => ({ config: { features: { sharedPostsEnabled: true } } }));
vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, getOne: state.getOne, rpc: state.rpc },
  SupabaseError: class extends Error { status = 500; body?: unknown; },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const supplied = req.header("x-synthetic-user");
    if (!supplied) { res.status(401).json({ error: "Authentication required" }); return; }
    const uid = supplied === "alice" ? "00000000-0000-4000-8000-000000000001" : supplied;
    req.auth = { uid };
    next();
  },
}));
import router from "./posts";

const alice = "00000000-0000-4000-8000-000000000001";
let server: Server, base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.dbFlag = true;
  state.getOne.mockImplementation(async (table: string) => table === "server_feature_flags" ? { enabled: state.dbFlag } : null);
  state.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) => ({
    id: args.p_post_id, user_id: args.p_user_id, topic_id: args.p_topic_id, content: args.p_content, tags: args.p_tags,
    post_type: args.p_post_type, event: args.p_event, media_urls: [], brain_id: null, comment_count: 0, repost_count: 0,
    created_at: "2026-12-05T08:00:00.000Z", replayed: false,
  }));
});
async function create(user?: string, body: unknown = { id: "post-1", topicId: "topic-1", content: "synthetic", audience: "public" }) {
  const response = await fetch(`${base}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user ? { "x-synthetic-user": user } : {}) },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}
describe("post author identity (Supabase Auth and database mocks)", () => {
  it("uses only the authenticated Supabase UUID as the author", async () => {
    const result = await create("alice");
    expect(result.response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({ p_user_id: alice }));
    expect(result.body.post.userId).toBe(alice);
    expect(state.getOne).not.toHaveBeenCalledWith("user_identity_map", expect.anything());
  });
  it("rejects a malformed identity before any post write", async () => {
    const result = await create("not-a-supabase-uuid");
    expect(result.response.status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("fails closed when the server-side feature gate cannot be read", async () => {
    state.getOne.mockRejectedValue(new Error("synthetic private detail"));
    const result = await create("alice");
    expect(result.response.status).toBe(503);
    expect(JSON.stringify(result.body)).not.toContain("synthetic private detail");
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("never accepts a client-selected author", async () => {
    const result = await create("alice", { id: "post-1", topicId: "topic-1", content: "synthetic", audience: "public", userId: "00000000-0000-4000-8000-000000000002" });
    expect(result.response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("defaults omitted audience to private, accepts explicit private, and rejects invalid fields", async () => {
    const legacyClient = await create("alice", { id: "post-1", topicId: "topic-1", content: "synthetic" });
    expect(legacyClient.response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({ p_visibility: "private", p_community_id: null }));
    vi.clearAllMocks();

    const explicitPrivate = await create("alice", { id: "post-2", topicId: "topic-1", content: "synthetic", audience: "private" });
    expect(explicitPrivate.response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({ p_visibility: "private", p_community_id: null }));
    vi.clearAllMocks();

    for (const extra of [
      { audience: "public", roomId: "private-room" },
      { audience: "public", unexpectedField: true },
      { audience: "private", circleId: "circle-1" },
    ]) {
      const result = await create("alice", { id: "post-3", topicId: "topic-1", content: "synthetic", ...extra });
      expect(result.response.status).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
