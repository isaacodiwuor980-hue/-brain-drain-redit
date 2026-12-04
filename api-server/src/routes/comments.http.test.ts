import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mock = vi.hoisted(() => ({
  maps: new Map<string, string>(),
  comments: [] as Array<Record<string, unknown>> ,
  profiles: [] as Array<Record<string, unknown>> ,
  rpc: vi.fn(),
  get: vi.fn(),
  getOne: vi.fn(),
  isConfigured: vi.fn(() => true),
  SupabaseError: class extends Error { constructor(message: string, public status: number, public body?: unknown) { super(message); } },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: mock.isConfigured,
    get: mock.get,
    getOne: mock.getOne,
    rpc: mock.rpc,
  },
  SupabaseError: mock.SupabaseError,
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.headers.authorization?.replace(/^Bearer\s+/, "");
    if (!subject) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: subject } as express.Request["auth"];
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    const subject = req.headers.authorization?.replace(/^Bearer\s+/, "");
    if (subject) req.auth = { uid: subject } as express.Request["auth"];
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  async lookupMappedIdentity(subject: string) {
    return mock.maps.get(subject) ?? null;
  },
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    const mapped = req.auth?.uid ? mock.maps.get(req.auth.uid) : null;
    if (!mapped) { res.status(403).json({ error: "Identity mapping required" }); return; }
    req.mappedUserId = mapped;
    next();
  },
}));

import router from "./comments";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const commentId = "00000000-0000-4000-8000-000000000099";
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  mock.maps = new Map([["firebase-alice", alice], ["firebase-bob", bob]]);
  mock.comments = [{
    id: commentId, post_id: "post-1", parent_id: null, user_id: alice, content: "A useful reply",
    created_at: "2026-12-04T09:00:00.000Z", edited_at: null, deleted_at: null, is_pinned: false,
  }, {
    id: "00000000-0000-4000-8000-000000000100", post_id: "post-1", parent_id: commentId, user_id: bob, content: "A response",
    created_at: "2026-12-04T09:01:00.000Z", edited_at: null, deleted_at: null, is_pinned: false,
  }];
  mock.profiles = [
    { id: alice, display_name: "Alice", avatar_url: "https://images.example/alice.png" },
    { id: bob, display_name: "Bob", avatar_url: null },
  ];
  mock.isConfigured.mockReturnValue(true);
  mock.getOne.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "user_identity_map") {
      const subject = options.filters?.firebase_subject?.replace(/^eq\./, "") ?? "";
      const id = mock.maps.get(subject);
      return id ? { supabase_uid: id } : null;
    }
    if (table === "posts") return { id: "post-1", user_id: alice };
    if (table === "profiles") {
      const id = options.filters?.id?.replace(/^eq\./, "") ?? "";
      return mock.profiles.find(profile => profile.id === id) ?? null;
    }
    return null;
  });
  mock.get.mockImplementation(async (table: string) => {
    if (table === "comments") return mock.comments;
    if (table === "profiles") return mock.profiles;
    return [];
  });
  mock.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "create_post_comment") return {
      id: commentId, postId: args.p_post_id, parentId: args.p_parent_id, authorId: args.p_user_id,
      content: args.p_content, createdAt: 1796374800000, editedAt: null, isDeleted: false, isPinned: false,
    };
    if (fn === "edit_post_comment") return { id: commentId, postId: "post-1", content: args.p_content };
    if (fn === "delete_post_comment") return { id: commentId, isDeleted: true };
    if (fn === "restore_post_comment") return { id: commentId, isDeleted: false };
    if (fn === "toggle_post_comment_pin") return { commentId, isPinned: true };
    throw new Error("Unexpected RPC " + fn);
  });
});

async function request(path: string, options: RequestInit = {}, subject?: string) {
  return fetch(base + path, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(subject ? { authorization: "Bearer " + subject } : {}),
      ...(options.headers ?? {}),
    },
  });
}

describe("mapped identity comment API", () => {
  it("returns public threaded comments with viewer ownership derived from the identity map", async () => {
    const response = await request("/api/posts/post-1/comments", {}, "firebase-alice");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.comments).toHaveLength(2);
    expect(body.comments[0]).toMatchObject({
      id: commentId, authorId: alice, authorName: "Alice", authorAvatar: "https://images.example/alice.png",
      isOwnComment: true, viewerIsPostAuthor: true, isDeleted: false, isPinned: false,
    });
    expect(body.comments[1]).toMatchObject({ authorId: bob, authorName: "Bob", isOwnComment: false, viewerIsPostAuthor: true });
    expect(body.comments[1].reactions).toEqual({});
    expect(JSON.stringify(body)).not.toContain("userReactions");
  });

  it("keeps public reads available to an unmapped Firebase account without granting owner controls", async () => {
    const response = await request("/api/posts/post-1/comments", {}, "firebase-unmapped");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.comments[0]).toMatchObject({ isOwnComment: false, viewerIsPostAuthor: false });
  });

  it("creates a comment with the mapped Supabase UUID, never a caller-supplied author", async () => {
    const response = await request("/api/posts/post-1/comments", {
      method: "POST", body: JSON.stringify({ parentId: null, content: "A new reply" }),
    }, "firebase-alice");
    expect(response.status).toBe(201);
    expect(mock.rpc).toHaveBeenCalledWith("create_post_comment", {
      p_user_id: alice, p_post_id: "post-1", p_parent_id: null, p_content: "A new reply",
    });
    expect((await response.json()).comment).toMatchObject({ authorId: alice, authorName: "Alice", isOwnComment: true });
  });

  it("rejects an unmapped writer and strict body fields before calling the database", async () => {
    const unmapped = await request("/api/posts/post-1/comments", {
      method: "POST", body: JSON.stringify({ parentId: null, content: "Try" }),
    }, "firebase-unmapped");
    expect(unmapped.status).toBe(403);
    const injected = await request("/api/posts/post-1/comments", {
      method: "POST", body: JSON.stringify({ parentId: null, content: "Try", authorId: bob }),
    }, "firebase-alice");
    expect(injected.status).toBe(400);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each(["PATCH", "DELETE"])("uses the mapped owner for %s and never accepts browser identity", async method => {
    const path = "/api/comments/" + commentId;
    const options = method === "PATCH" ? { method, body: JSON.stringify({ content: "Edited reply" }) } : { method };
    const response = await request(path, options, "firebase-alice");
    expect(response.status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith(method === "PATCH" ? "edit_post_comment" : "delete_post_comment", expect.objectContaining({ p_user_id: alice, p_comment_id: commentId }));
  });

  it.each(["restore", "pin"])("routes %s through the server-only ownership function", async action => {
    const response = await request("/api/comments/" + commentId + "/" + action, { method: "POST", body: "{}" }, "firebase-alice");
    expect(response.status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith(action === "restore" ? "restore_post_comment" : "toggle_post_comment_pin", { p_user_id: alice, p_comment_id: commentId });
  });

  it("does not leak database error bodies for owner-only actions", async () => {
    mock.rpc.mockRejectedValueOnce(new mock.SupabaseError("permission denied", 403, "synthetic-sensitive-db-detail"));
    const response = await request("/api/comments/" + commentId, { method: "DELETE" }, "firebase-alice");
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("synthetic-sensitive-db-detail");
  });
});