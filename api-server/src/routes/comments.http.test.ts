import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlagEnabled: true,
  configured: true,
  get: vi.fn(),
  getOne: vi.fn(),
  rpc: vi.fn(),
  lookup: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedComments: true,
    sharedStories: true,
    weightedVotes: true,
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedCommentsEnabled() { return state.enabled; },
      get weightedAgreementEnabled() { return false; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    get: state.get,
    getOne: state.getOne,
    rpc: state.rpc,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "00000000-0000-4000-8000-000000000002", displayName: "Supabase User", email: "person@example.test" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "00000000-0000-4000-8000-000000000002", displayName: "Supabase User", email: "person@example.test" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: state.lookup,
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));

import router from "./comments";

let server: Server;
let baseUrl = "";
const post = { id: "post-1" };
const mappedUser = "00000000-0000-4000-8000-000000000001";
const row = {
  id: "comment-1",
  post_id: "post-1",
  parent_id: null,
  user_id: mappedUser,
  content: "A sourced response",
  created_at: "2026-12-04T08:00:00.000Z",
  edited_at: null,
  deleted_at: null,
  is_pinned: false,
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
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
  state.dbFlagEnabled = true;
  state.configured = true;
  state.mappedId = mappedUser;
  state.lookup.mockResolvedValue(mappedUser);
  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: state.dbFlagEnabled };
    if (table === "posts") return { ...post, user_id: "00000000-0000-4000-8000-000000000002" };
    if (table === "profiles") return { id: mappedUser, display_name: "Mapped Member", avatar_url: "https://example.test/avatar.png" };
    return null;
  });
  state.get.mockImplementation(async (table: string) => {
    if (table === "comments") return [row];
    if (table === "profiles") return [{ id: mappedUser, display_name: "Mapped Member", avatar_url: null }];
    if (table === "reactions") return [{
      target_id: "comment-1",
      reaction_type: "upvote",
      tier: "house",
    }];
    return [];
  });
  state.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) => ({
    id: args.p_comment_id,
    postId: args.p_post_id,
    parentId: args.p_parent_id ?? null,
    authorId: args.p_user_id,
    content: args.p_content ?? "A sourced response",
    createdAt: Date.parse("2026-12-04T08:00:00.000Z"),
    isDeleted: false,
    isPinned: false,
    replayed: false,
  }));
});

describe("Supabase shared comment routes", () => {
  it("keeps shared comments disabled when the deployment gate is off", async () => {
    state.enabled = false;
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("keeps shared comments disabled when the database gate is off", async () => {
    state.dbFlagEnabled = false;
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    expect(state.getOne).toHaveBeenCalledTimes(1);
    expect(state.get).not.toHaveBeenCalled();
  });

  it("returns public comments without reading legacy reaction rows or vote totals", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.source).toBe("supabase");
    expect(body.comments[0]).toMatchObject({
      id: "comment-1",
      authorId: mappedUser,
      authorName: "Mapped Member",
      content: "A sourced response",
      isOwn: true,
      isPostAuthor: false,
      deliveryState: "shared",
      reactions: {},
    });
    expect(body.comments[0]).not.toHaveProperty("myVote");
    expect(body.comments[0]).not.toHaveProperty("myVoteTier");
    expect(body.comments[0]).not.toHaveProperty("upvotes");
    expect(body.comments[0]).not.toHaveProperty("downvotes");
    expect(body.comments[0]).not.toHaveProperty("voters");
    expect(state.lookup).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000002");
    expect(state.get.mock.calls.some((call) => call[0] === "reactions")).toBe(false);
  });

  it("returns the first bounded page and a cursor instead of failing large discussions", async () => {
    state.get.mockResolvedValueOnce(Array.from({ length: 201 }, (_, index) => ({
      ...row,
      id: `comment-${index + 1}`,
      created_at: new Date(Date.parse(row.created_at) - index * 1000).toISOString(),
    })));
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.comments).toHaveLength(200);
    expect(body.hasMore).toBe(true);
    expect(typeof body.nextCursor).toBe("string");
    const commentQuery = state.get.mock.calls.find((call) => call[0] === "comments");
    expect(commentQuery?.[1].limit).toBe(201);
    expect(commentQuery?.[1].order).toEqual([
      { column: "created_at", ascending: false },
      { column: "id", ascending: false },
    ]);
  });

  it("uses the supplied cursor as a stable timestamp-and-ID keyset filter", async () => {
    const createdAt = "2026-12-04T08:00:00.000Z";
    const cursor = Buffer.from(JSON.stringify({ createdAt, id: "comment-200" })).toString("base64url");
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments?cursor=${cursor}`);
    expect(response.status).toBe(200);
    const commentQuery = state.get.mock.calls.find((call) => call[0] === "comments");
    expect(commentQuery?.[1].filters.or).toBe(
      `(created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.comment-200))`,
    );
  });

  it("rejects an invalid comment cursor before querying the thread", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments?cursor=not-a-valid-cursor`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_COMMENT_CURSOR" });
    expect(state.get).not.toHaveBeenCalled();
  });

  it("preserves public comment reads when optional identity mapping is unavailable", async () => {
    state.lookup.mockRejectedValue(new Error("identity service unavailable"));
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.comments[0]).not.toHaveProperty("myVote");
    expect(state.get).toHaveBeenCalledTimes(2);
  });

  it("creates a comment with a stable client ID and mapped UUID, never the raw Supabase subject", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "stable-comment-id", parentId: null, content: "New comment" }),
    });
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("create_post_comment_idempotent", {
      p_user_id: mappedUser,
      p_comment_id: "stable-comment-id",
      p_post_id: "post-1",
      p_parent_id: null,
      p_content: "New comment",
    });
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain("00000000-0000-4000-8000-000000000002");
    expect(body.comment.authorId).toBe(mappedUser);
  });

  it("returns 200 for a replayed stable comment and rejects spoofed identity fields", async () => {
    state.rpc.mockResolvedValueOnce({
      id: "comment-1",
      postId: "post-1",
      replayed: true,
    });
    const replay = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "comment-1", parentId: null, content: "A sourced response" }),
    });
    expect(replay.status).toBe(200);

    state.rpc.mockClear();
    const spoofed = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "comment-2", parentId: null, content: "Hello", userId: "attacker" }),
    });
    expect(spoofed.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps edits, soft deletes, restores and pins to the authenticated Supabase UUID", async () => {
    const edit = await fetch(`${baseUrl}/api/comments/comment-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ content: "Edited comment" }),
    });
    expect(edit.status).toBe(200);
    expect(state.rpc).toHaveBeenLastCalledWith("edit_post_comment", {
      p_user_id: mappedUser, p_comment_id: "comment-1", p_content: "Edited comment",
    });

    const remove = await fetch(`${baseUrl}/api/comments/comment-1`, {
      method: "DELETE",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(remove.status).toBe(200);
    expect(state.rpc).toHaveBeenLastCalledWith("delete_post_comment", {
      p_user_id: mappedUser, p_comment_id: "comment-1",
    });

    const restore = await fetch(`${baseUrl}/api/comments/comment-1/restore`, {
      method: "POST",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(restore.status).toBe(200);
    expect(state.rpc).toHaveBeenLastCalledWith("restore_post_comment", {
      p_user_id: mappedUser, p_comment_id: "comment-1",
    });

    const pin = await fetch(`${baseUrl}/api/comments/comment-1/pin`, {
      method: "POST",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(pin.status).toBe(200);
    expect(state.rpc).toHaveBeenLastCalledWith("toggle_post_comment_pin", {
      p_user_id: mappedUser, p_comment_id: "comment-1",
    });
  });

  it("returns no-store for comment reads and writes", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const write = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "comment-2", parentId: null, content: "Hello" }),
    });
    expect(write.headers.get("cache-control")).toBe("no-store");
  });
});
