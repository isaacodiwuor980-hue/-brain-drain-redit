import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlag: true,
  configured: true,
  mutualMatch: false,
  mutualMatchOptIn: true,
  mappedId: "00000000-0000-4000-8000-000000000001",
  getOne: vi.fn(),
  rpc: vi.fn(),
  update: vi.fn(),
}));
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedPosts: true,
    sharedComments: true,
    sharedStories: true,
    sharedCircles: true,
    following: true,
    weightedVotes: true,
    get mutualMatch() { return state.mutualMatch; },
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedPostsEnabled() { return state.enabled; },
      get mutualMatchEnabled() { return state.mutualMatch; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    getOne: state.getOne,
    rpc: state.rpc,
    update: state.update,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "non-uuid-auth-subject-123", displayName: "Verified User" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
import router from "./posts";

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
  state.enabled = true;
  state.dbFlag = true;
  state.configured = true;
  state.mutualMatch = false;
  state.mutualMatchOptIn = true;
  state.update.mockResolvedValue(undefined);
  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: state.dbFlag };
    if (table === "profiles") return { comm_vector: null, mutual_match_opt_in: state.mutualMatchOptIn };
    return null;
  });
});

const post = {
  id: "post-1", topicId: "technology", content: "A useful post", audience: "public",
  tags: ["engineering"], postType: "post", createdAt: 1,
};

describe("shared post creation", () => {
  it("fails closed unless both server and database feature gates are enabled", async () => {
    state.enabled = false;
    let response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    expect(response.status).toBe(404);
    state.enabled = true;
    state.dbFlag = false;
    response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("uses mapped identity and a server timestamp, ignoring client-createdAt", async () => {
    state.rpc.mockResolvedValue({
      id: "post-1", user_id: state.mappedId, topic_id: "technology",
      content: "A useful post", tags: ["engineering"], post_type: "post",
      event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: false,
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.post.createdAt).toBe(Date.parse("2026-12-05T08:00:00.000Z"));
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_user_id: state.mappedId,
      p_post_id: "post-1",
      p_content: "A useful post",
    }));
    expect(state.rpc.mock.calls[0][1]).not.toHaveProperty("p_created_at");
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain("non-uuid-auth-subject-123");
  });

  it("defaults omitted audience to private and sends explicit audience to the database", async () => {
    state.rpc.mockResolvedValue({
      id: "post-private", user_id: state.mappedId, topic_id: "technology",
      visibility: "private", community_id: null, content: "A private post",
      tags: [], post_type: "post", event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: false,
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, id: "post-private", content: "A private post", audience: undefined }),
    });
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_visibility: "private",
      p_community_id: null,
    }));
  });

  it("requires a Circle ID only for Circle audience and passes it to the RPC", async () => {
    const invalid = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, audience: "circle" }),
    });
    expect(invalid.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();

    state.rpc.mockResolvedValue({
      id: "post-circle", user_id: state.mappedId, topic_id: "technology",
      visibility: "circle", community_id: "circle-1", content: "Circle post",
      tags: [], post_type: "post", event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: false,
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, id: "post-circle", audience: "circle", circleId: "circle-1", content: "Circle post" }),
    });
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_visibility: "circle",
      p_community_id: "circle-1",
    }));
  });

  it("accepts note posts created by the composer", async () => {
    state.rpc.mockResolvedValue({
      id: "note-1", user_id: state.mappedId, topic_id: "technology",
      visibility: "private", community_id: null, content: "A note",
      tags: [], post_type: "note", event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: false,
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, id: "note-1", postType: "note", audience: "private", content: "A note" }),
    });
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_post_type: "note",
      p_visibility: "private",
    }));
  });

  it("returns the same post on an idempotent retry", async () => {
    state.rpc.mockResolvedValue({
      id: "post-1", user_id: state.mappedId, topic_id: "technology",
      content: "A useful post", tags: ["engineering"], post_type: "post",
      event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: true,
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayed: true, post: { id: "post-1" } });
  });

  it("records a stylometry EMA sample on fresh post writes when mutual match is released and opted in", async () => {
    state.mutualMatch = true;
    const longPost = { ...post, content: "Sharing a useful engineering guide for the whole community today" };
    state.rpc.mockResolvedValue({
      id: "post-1", user_id: state.mappedId, topic_id: "technology",
      content: longPost.content, tags: ["engineering"], post_type: "post",
      event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z",
    });
    const response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(longPost),
    });
    expect(response.status).toBe(201);
    await vi.waitFor(() => expect(state.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(true));
    const signal = state.rpc.mock.calls.find(([name]) => name === "record_mutual_match_comm_vector_v1");
    expect(signal?.[1]).toEqual(expect.objectContaining({
      p_uid: state.mappedId,
      p_alpha: 0.2,
      p_sample: expect.arrayContaining([expect.any(Number)]),
    }));
    expect(state.update).not.toHaveBeenCalled();
  });

  it("skips stylometry without explicit opt-in, on idempotent replays, and while gated off", async () => {
    const longPost = { ...post, content: "Sharing a useful engineering guide for the whole community today" };
    // Gated off: fresh write records nothing.
    state.rpc.mockResolvedValue({
      id: "post-1", user_id: state.mappedId, topic_id: "technology",
      content: longPost.content, tags: ["engineering"], post_type: "post",
      event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z",
    });
    let response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(longPost),
    });
    expect(response.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.update).not.toHaveBeenCalled();

    // Released with consent off: the API delegates to the atomic RPC, which
    // returns false without writing because its UPDATE includes the consent predicate.
    state.mutualMatch = true;
    state.mutualMatchOptIn = false;
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "record_mutual_match_comm_vector_v1") return false;
      return {
        id: "post-1", user_id: state.mappedId, topic_id: "technology",
        content: longPost.content, tags: ["engineering"], post_type: "post",
        event: null, comment_count: 0, repost_count: 0,
        created_at: "2026-12-05T08:00:00.000Z",
      };
    });
    response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(longPost),
    });
    expect(response.status).toBe(201);
    await vi.waitFor(() => expect(state.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(true));

    // Released + opted in, but replay of the same post: must not double-blend the EMA.
    state.rpc.mockClear();
    state.mutualMatchOptIn = true;
    state.rpc.mockResolvedValue({
      id: "post-1", user_id: state.mappedId, topic_id: "technology",
      content: longPost.content, tags: ["engineering"], post_type: "post",
      event: null, comment_count: 0, repost_count: 0,
      created_at: "2026-12-05T08:00:00.000Z", replayed: true,
    });
    response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(longPost),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(false);
  });

  it("never derives stylometry from private or Circle posts", async () => {
    state.mutualMatch = true;
    for (const audience of ["private", "circle"] as const) {
      state.rpc.mockClear();
      state.rpc.mockResolvedValue({
        id: `post-${audience}`, user_id: state.mappedId, topic_id: "technology",
        content: "A long enough post with useful details and careful reasoning",
        tags: [], post_type: "post", event: null, comment_count: 0, repost_count: 0,
        visibility: audience, community_id: audience === "circle" ? "circle-1" : null,
        created_at: "2026-12-05T08:00:00.000Z",
      });
      const response = await fetch(`${baseUrl}/api/posts`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
        body: JSON.stringify({ ...post, id: `post-${audience}`, audience, circleId: audience === "circle" ? "circle-1" : undefined }),
      });
      expect(response.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(state.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(false);
    }
  });

  it("rejects unreviewed media and brain attachments rather than publishing them", async () => {
    let response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, mediaUrls: ["https://example.com/image.png"] }),
    });
    expect(response.status).toBe(503);
    response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify({ ...post, brainId: "brain-123" }),
    });
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects filter syntax in IDs, topics, and whitespace-only content", async () => {
    for (const invalid of [
      { ...post, id: "a,or(user_id.not.is.null)" },
      { ...post, topicId: "topic,or(id.not.is.null)" },
      { ...post, content: "   " },
    ]) {
      const response = await fetch(`${baseUrl}/api/posts`, {
        method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
        body: JSON.stringify(invalid),
      });
      expect(response.status).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps Postgres error codes encoded as JSON strings in SupabaseError.body", async () => {
    const { SupabaseError } = await import("../lib/supabase");
    state.rpc.mockRejectedValueOnce(new SupabaseError("conflict", 400, JSON.stringify({ code: "23505" })));
    let response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    expect(response.status).toBe(409);

    state.rpc.mockRejectedValueOnce(new SupabaseError("forbidden", 400, JSON.stringify({ code: "42501" })));
    response = await fetch(`${baseUrl}/api/posts`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer supabase-test-token" },
      body: JSON.stringify(post),
    });
    expect(response.status).toBe(403);
  });
});
