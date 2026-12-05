import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  mappedUsers: {
    alice: "00000000-0000-4000-8000-000000000001",
    bob: "00000000-0000-4000-8000-000000000002",
  } as Record<string, string>,
  dbFlag: true,
  getOne: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("../lib/config", () => ({
  config: { features: { sharedPostsEnabled: true } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
    getOne: state.getOne,
    rpc: state.rpc,
  },
  SupabaseError: class extends Error { status = 500; body?: unknown; },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const uid = req.header("x-synthetic-user");
    if (!uid) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid };
    next();
  },
}));
import router from "./posts";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.dbFlag = true;
  state.getOne.mockImplementation(async (table: string, options: { filters?: Record<string, string> } = {}) => {
    if (table === "server_feature_flags") return { enabled: state.dbFlag };
    if (table === "user_identity_map") {
      const subject = (options.filters?.firebase_subject ?? "").replace(/^eq\./, "");
      const id = state.mappedUsers[subject];
      return id ? { supabase_uid: id } : null;
    }
    return null;
  });
  state.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) => ({
    id: args.p_post_id,
    user_id: args.p_user_id,
    topic_id: args.p_topic_id,
    content: args.p_content,
    tags: args.p_tags,
    post_type: args.p_post_type,
    event: args.p_event,
    media_urls: [],
    brain_id: null,
    comment_count: 0,
    repost_count: 0,
    created_at: "2026-12-05T08:00:00.000Z",
    replayed: false,
  }));
});
async function create(user?: string, body: unknown = {
  id: "post-1", topicId: "topic-1", content: "synthetic", audience: "public",
}) {
  const response = await fetch(`${base}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user ? { "x-synthetic-user": user } : {}) },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

describe("post author identity (mocked Firebase and database)", () => {
  it("inserts only the server-resolved mapped author", async () => {
    const result = await create("alice");
    expect(result.response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_public_post_idempotent_v1", expect.objectContaining({
      p_user_id: alice,
    }));
    expect(result.body.post.userId).toBe(alice);
  });
  it("rejects unmapped subjects even if their Firebase UID looks like another user UUID", async () => {
    expect((await create(bob)).response.status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("blocks writes on mapping failure without leaking upstream details", async () => {
    state.getOne.mockImplementation(async (table: string) => {
      if (table === "server_feature_flags") return { enabled: true };
      throw new Error("synthetic private detail");
    });
    const result = await create("alice");
    expect(result.response.status).toBe(503);
    expect(JSON.stringify(result.body)).not.toContain("synthetic private detail");
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("never accepts a client-selected author", async () => {
    const result = await create("alice", {
      id: "post-1", topicId: "topic-1", content: "synthetic", audience: "public", userId: bob,
    });
    expect(result.response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("requires explicit public audience and rejects private or unknown fields", async () => {
    for (const extra of [
      {},
      { audience: "private" },
      { audience: "public", roomId: "private-room" },
      { audience: "public", event: { title: "event", startsAt: 1, communityId: "room" } },
    ]) {
      const result = await create("alice", { id: "post-1", topicId: "topic-1", content: "synthetic", ...extra });
      expect(result.response.status).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
