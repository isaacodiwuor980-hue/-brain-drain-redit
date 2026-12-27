import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  isConfigured: vi.fn(() => true),
  getOne: vi.fn(),
  rpc: vi.fn(),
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
  supabase: { isConfigured: state.isConfigured, getOne: state.getOne, rpc: state.rpc },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "synthetic-user" };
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
import { SupabaseError } from "../lib/supabase";
let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.isConfigured.mockReturnValue(true);
  state.getOne.mockResolvedValue({ enabled: true });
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
async function send(options: { brainId?: string; mediaUrls?: string[]; id?: string } = {}) {
  return fetch(`${base}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: options.id ?? "synthetic-post",
      topicId: "synthetic-topic",
      content: "synthetic",
      audience: "public",
      ...(options.brainId === undefined ? {} : { brainId: options.brainId }),
      ...(options.mediaUrls === undefined ? {} : { mediaUrls: options.mediaUrls }),
    }),
  });
}

describe("public post attachment safety (mocked storage)", () => {
  it("rejects all Brain attachments until an atomic visibility guard is verified", async () => {
    expect((await send({ brainId: "synthetic-private" })).status).toBe(503);
    expect((await send({ brainId: "synthetic-public" })).status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("does not attach media through a client-controlled URL", async () => {
    const response = await send({ mediaUrls: ["https://example.com/image.png"] });
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed on feature metadata errors and rejects unsafe filters", async () => {
    state.getOne.mockRejectedValueOnce(new Error("synthetic-upstream-secret"));
    const failed = await send();
    expect(failed.status).toBe(503);
    expect(JSON.stringify(await failed.json())).not.toContain("synthetic-upstream-secret");
    // Malformed identifiers are rejected by the request schema before any
    // database query; well-formed Brain IDs are still refused until access
    // verification is implemented.
    expect((await send({ brainId: "a),injected" })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("creates a plain public post with the mapped owner and no unverified attachment fields", async () => {
    const response = await send();
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.post.userId).toBe(state.mappedId);
    expect(body.post.reactions).toEqual({ repost: 0 });
    expect(body.post).not.toHaveProperty("userReactions");
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_user_id: state.mappedId,
    }));
  });

  it("does not claim success for a reused post ID with a conflicting payload", async () => {
    state.rpc.mockRejectedValueOnce(new SupabaseError("synthetic confidential upstream", 409));
    const response = await send();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Post ID is already used by a different post",
      code: "POST_ID_CONFLICT",
    });
  });
});
