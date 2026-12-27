import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  getOne: vi.fn(),
  rpc: vi.fn(),
  enabled: true,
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
  supabase: { isConfigured: () => true, getOne: state.getOne, rpc: state.rpc },
  SupabaseError: class extends Error { constructor(message: string, public status: number) { super(message); } },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "firebase-author" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
import posts from "./posts";
let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", posts);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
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
const input = {
  id: "tagged-post",
  topicId: "coding",
  content: "example",
  audience: "public",
  tags: [" Coding ", "TypeScript"],
};
async function create(body: unknown) {
  return fetch(`${base}/api/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("server-backed public post tags", () => {
  it("normalizes and persists tags through the server-only idempotent RPC", async () => {
    const created = await create(input);
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body.post.tags).toEqual(["Coding", "TypeScript"]);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_tags: ["Coding", "TypeScript"],
      p_user_id: state.mappedId,
    }));
    expect(state.rpc.mock.calls[0][1].p_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    [[" ", "valid"]],
    [["a".repeat(41)]],
    [Array.from({ length: 11 }, () => "tag")],
  ])("rejects invalid tag lists", async (tags: string[]) => {
    const response = await create({ ...input, tags });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("accepts an explicit public post without optional tags", async () => {
    const { tags: _tags, ...oldClient } = input;
    const response = await create(oldClient);
    expect(response.status).toBe(201);
    expect((await response.json()).post.tags).toEqual([]);
    expect(state.rpc).toHaveBeenCalledWith("create_post_with_audience_idempotent_v1", expect.objectContaining({
      p_tags: [],
    }));
  });
});
