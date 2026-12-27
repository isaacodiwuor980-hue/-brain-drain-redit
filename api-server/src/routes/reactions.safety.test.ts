import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({
  get: vi.fn(),
  getOne: vi.fn(),
  insert: vi.fn(),
  delete: vi.fn(),
  rpc: vi.fn(),
  isConfigured: vi.fn(() => true),
  mappedId: "00000000-0000-4000-8000-000000000001",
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
vi.mock("../lib/config", () => ({
  config: { features: { sharedPostsEnabled: true } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status = 500) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "user-1" } as express.Request["auth"];
    next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) {
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = db.mappedId;
    next();
  },
}));
import posts, { legacyReactionHandlerForTests } from "./posts";
import feed from "./feed";
let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Synthetic route only: production never mounts this legacy reaction handler.
  app.post("/api-legacy/posts/:id/react", (req, _res, next) => {
    req.auth = { uid: "user-1" } as express.Request["auth"];
    next();
  }, legacyReactionHandlerForTests);
  app.use("/api", posts, feed);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
  db.getOne.mockImplementation(async (table: string) =>
    table === "server_feature_flags" ? { enabled: true } : null,
  );
  db.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) => ({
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

describe("unmounted legacy behavior and ordinary feed in synthetic fixtures", () => {
  it("writes a regular legacy reaction only through the unmounted test handler", async () => {
    db.getOne.mockResolvedValue({ id: "post1" });
    db.get.mockResolvedValueOnce([]).mockResolvedValueOnce([{ reaction_type: "upvote" }]);
    db.insert.mockResolvedValue({});
    const response = await fetch(`${base}/api-legacy/posts/post1/react`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-enable-feature": "false" },
      body: JSON.stringify({ reactionType: "upvote" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ postId: "post1", reactions: { upvote: 1, downvote: 0, repost: 0 } });
    expect(db.insert).toHaveBeenCalledOnce();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.getOne.mock.calls.every((call) => call[0] !== "server_feature_flags")).toBe(true);
  });

  it("serves a degraded public feed while keeping following paused without a database", async () => {
    db.isConfigured.mockReturnValue(false);
    const foryou = await fetch(`${base}/api/feed?mode=foryou`);
    expect(foryou.status).toBe(200);
    expect(await foryou.json()).toMatchObject({ posts: [], hasMore: false });
    const following = await fetch(`${base}/api/feed?mode=following`);
    expect(following.status).toBe(503);
    expect(await following.json()).toMatchObject({ error: expect.stringContaining("unavailable") });
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

describe("unmounted legacy reaction transitions with a mocked database", () => {
  it.each([
    { label: "switches up to down", existing: [{ id: "vote-up", reaction_type: "upvote" }], next: "downvote", deleted: ["vote-up"], insert: true },
    { label: "switches down to up", existing: [{ id: "vote-down", reaction_type: "downvote" }], next: "upvote", deleted: ["vote-down"], insert: true },
    { label: "toggles the active vote off", existing: [{ id: "vote-up", reaction_type: "upvote" }], next: "upvote", deleted: ["vote-up"], insert: false },
    { label: "cleans inconsistent legacy votes when toggled off", existing: [{ id: "vote-down", reaction_type: "downvote" }, { id: "vote-up", reaction_type: "upvote" }], next: "upvote", deleted: ["vote-down", "vote-up"], insert: false },
  ])("$label", async ({ existing, next, deleted, insert }) => {
    db.getOne.mockResolvedValueOnce({ id: "post1" });
    db.get.mockResolvedValueOnce(existing).mockResolvedValueOnce([]);
    db.delete.mockResolvedValue(undefined);
    db.insert.mockResolvedValue(undefined);
    const response = await fetch(`${base}/api-legacy/posts/post1/react`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reactionType: next }),
    });
    expect(response.status).toBe(200);
    expect(db.delete.mock.calls.map((call) => call[1].id)).toEqual(deleted);
    expect(db.insert).toHaveBeenCalledTimes(insert ? 1 : 0);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

describe("server-side post timestamp handling", () => {
  it("rejects an out-of-range client timestamp before writing", async () => {
    const response = await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "post1", topicId: "topic1", content: "hello", audience: "public",
        createdAt: 8_640_000_000_000_001,
      }),
    });
    expect(response.status).toBe(400);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("ignores a client timestamp and returns the database timestamp", async () => {
    const clientTimestamp = 1_700_000_000_000;
    const response = await fetch(`${base}/api/posts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "post1", topicId: "topic1", content: "hello", audience: "public",
        createdAt: clientTimestamp,
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.post.createdAt).toBe(Date.parse("2026-12-05T08:00:00.000Z"));
    expect(body.post.createdAt).not.toBe(clientTimestamp);
    expect(db.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_post_id: "post1",
      p_user_id: db.mappedId,
    }));
    expect(db.insert).not.toHaveBeenCalled();
  });
});
