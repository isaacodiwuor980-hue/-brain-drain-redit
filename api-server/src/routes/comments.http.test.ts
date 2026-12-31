import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlagEnabled: true,
  binaryVoteDbFlagEnabled: true,
  binaryVoteFlagUnavailable: false,
  configured: true,
  mutualMatch: false,
  mutualMatchOptIn: true,
  postVisibility: "public",
  postCommunityId: null as string | null,
  get: vi.fn(),
  getOne: vi.fn(),
  rpc: vi.fn(),
  update: vi.fn(),
  lookup: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
  authEnabled: true,
}));

vi.mock("../lib/binary-comment-vote-release", () => ({
  BINARY_COMMENT_VOTE_RELEASE_APPROVED: true,
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedComments: true,
    sharedStories: true,
    weightedVotes: true,
    get mutualMatch() { return state.mutualMatch; },
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedCommentsEnabled() { return state.enabled; },
      get weightedAgreementEnabled() { return false; },
      get mutualMatchEnabled() { return state.mutualMatch; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    get: state.get,
    getOne: state.getOne,
    rpc: state.rpc,
    update: state.update,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.authEnabled) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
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

import { SupabaseError } from "../lib/supabase";
import router from "./comments";

let server: Server;
let baseUrl = "";
const post = { id: "post-1", visibility: "public", community_id: null as string | null };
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
  state.dbFlagEnabled = true;
  state.binaryVoteDbFlagEnabled = true;
  state.binaryVoteFlagUnavailable = false;
  state.configured = true;
  state.mutualMatch = false;
  state.mutualMatchOptIn = true;
  state.postVisibility = "public";
  state.postCommunityId = null;
  state.update.mockResolvedValue(undefined);
  state.mappedId = mappedUser;
  state.authEnabled = true;
  state.lookup.mockResolvedValue(mappedUser);
  state.getOne.mockImplementation(async (table: string, query: { filters?: { name?: string } } = {}) => {
    if (table === "server_feature_flags") {
      if (query.filters?.name === "eq.binary_comment_votes_v1") {
        if (state.binaryVoteFlagUnavailable) throw new Error("database unavailable");
        return { enabled: state.binaryVoteDbFlagEnabled };
      }
      if (query.filters?.name === "eq.mutual_match_v1") {
        return { enabled: state.mutualMatch };
      }
      return { enabled: state.dbFlagEnabled };
    }
    if (table === "posts") return { ...post, visibility: state.postVisibility, community_id: state.postCommunityId, user_id: "00000000-0000-4000-8000-000000000002" };
    if (table === "profiles") {
      return {
        id: mappedUser,
        display_name: "Mapped Member",
        avatar_url: "https://example.test/avatar.png",
        comm_vector: null,
        mutual_match_opt_in: state.mutualMatchOptIn,
      };
    }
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
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "authorize_post_access_v1") {
      return {
        authorized: true,
        postId: args.p_post_id,
        authorId: "00000000-0000-4000-8000-000000000002",
        visibility: "public",
        communityId: null,
      };
    }
    if (name === "authorize_comment_access_v1") {
      return {
        authorized: true,
        commentId: args.p_comment_id,
        postId: "post-1",
        commentAuthorId: "00000000-0000-4000-8000-000000000002",
        postAuthorId: "00000000-0000-4000-8000-000000000002",
        visibility: "public",
        communityId: null,
        isDeleted: false,
      };
    }
    return {
      id: args.p_comment_id,
      postId: args.p_post_id,
      parentId: args.p_parent_id ?? null,
      authorId: args.p_user_id,
      content: args.p_content ?? "A sourced response",
      createdAt: Date.parse("2026-12-04T08:00:00.000Z"),
      isDeleted: false,
      isPinned: false,
      replayed: false,
    };
  });
});

function authorizedPostPayload(postId = "post-1") {
  return {
    authorized: true,
    postId,
    authorId: "00000000-0000-4000-8000-000000000002",
    visibility: "public",
    communityId: null,
  };
}

function authorizedCommentPayload(commentId = "comment-1", isDeleted = false) {
  return {
    authorized: true,
    commentId,
    postId: "post-1",
    commentAuthorId: "00000000-0000-4000-8000-000000000002",
    postAuthorId: "00000000-0000-4000-8000-000000000002",
    visibility: "public",
    communityId: null,
    isDeleted,
  };
}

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

  it("sends the parent of a reply that falls outside the page", async () => {
    const reply = { ...row, id: "reply-1", parent_id: "old-comment", created_at: "2026-12-05T08:00:00.000Z" };
    const parent = { ...row, id: "old-comment", created_at: "2026-11-01T08:00:00.000Z" };
    state.get.mockImplementation(async (table: string, query: { filters?: { id?: string } } = {}) => {
      if (table === "comments") return query.filters?.id ? [parent] : [reply];
      return [];
    });

    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    const body = await response.json();
    expect(body.comments.map((comment: { id: string }) => comment.id)).toEqual(["reply-1", "old-comment"]);
  });

  it("refuses a reply when the parent comment is not available to the writer", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "authorize_post_access_v1") {
        return { authorized: true, postId: "post-1", authorId: mappedUser, visibility: "public", communityId: null };
      }
      return { authorized: false };
    });

    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "comment-2", parentId: "comment-1", content: "A reply" }),
    });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalledWith("create_post_comment_idempotent", expect.anything());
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

  it("records a public non-Circle comment stylometry update scoped by explicit opt-in", async () => {
    state.mutualMatch = true;
    const longContent = "Thanks for sharing this detailed source with the whole community today";
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "styled-comment-public", parentId: null, content: longContent }),
    });
    expect(response.status).toBe(201);
    await vi.waitFor(() => expect(state.update).toHaveBeenCalledTimes(1));
    expect(state.update).toHaveBeenCalledWith(
      "profiles",
      { id: mappedUser, mutual_match_opt_in: "true" },
      { comm_vector: expect.arrayContaining([expect.any(Number)]) },
    );
  });

  it("does not derive comment stylometry from private or Circle posts", async () => {
    state.mutualMatch = true;
    const longContent = "Thanks for sharing this detailed source with the whole community today";
    for (const target of [
      { visibility: "private", communityId: null },
      { visibility: "public", communityId: "circle-1" },
    ]) {
      state.postVisibility = target.visibility;
      state.postCommunityId = target.communityId;
      state.update.mockClear();
      const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
        body: JSON.stringify({ id: `styled-comment-${target.visibility}`, parentId: null, content: longContent }),
      });
      expect(response.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(state.update).not.toHaveBeenCalled();
    }
  });

  it("enforces explicit opt-in consent and skips idempotent replays", async () => {
    state.mutualMatch = true;
    state.mutualMatchOptIn = false;
    const longContent = "Thanks for sharing this detailed source with the whole community today";
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "styled-comment-consent-off", parentId: null, content: longContent }),
    });
    expect(response.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.update).not.toHaveBeenCalled();

    state.update.mockClear();
    state.mutualMatchOptIn = true;
    state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "authorize_post_access_v1") return authorizedPostPayload(String(args.p_post_id));
      return { id: "styled-comment-replay", postId: "post-1", replayed: true };
    });
    const replay = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "styled-comment-replay", parentId: null, content: longContent }),
    });
    expect(replay.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.update).not.toHaveBeenCalled();
  });

  it("returns 200 for a replayed stable comment and rejects spoofed identity fields", async () => {
    state.rpc
      .mockResolvedValueOnce(authorizedPostPayload())
      .mockResolvedValueOnce({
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

  it("returns only the authenticated account's own binary comment-vote state", async () => {
    state.rpc
      .mockResolvedValueOnce(authorizedCommentPayload())
      .mockResolvedValueOnce({
        commentId: "comment-1",
        revision: 3,
        direction: "downvote",
      });
    const response = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      commentId: "comment-1",
      revision: 3,
      direction: "downvote",
    });
    expect(body).not.toHaveProperty("voterParentPostPosition");
    expect(body).not.toHaveProperty("authorPosition");
    expect(body).not.toHaveProperty("tier");
    expect(body).not.toHaveProperty("upvotes");
    expect(body).not.toHaveProperty("downvotes");
    expect(state.rpc).toHaveBeenCalledWith("get_own_binary_comment_vote", {
      p_user_id: mappedUser,
      p_comment_id: "comment-1",
    });
  });

  it("writes desired binary comment state and removal with server-derived identity only", async () => {
    state.rpc
      .mockResolvedValueOnce(authorizedCommentPayload())
      .mockResolvedValueOnce({
        commentId: "comment-1",
        revision: 1,
        direction: "upvote",
        replayed: false,
      })
      .mockResolvedValueOnce(authorizedCommentPayload())
      .mockResolvedValueOnce({
        commentId: "comment-1",
        revision: 2,
        direction: null,
        replayed: false,
      });

    const operationId = "10000000-0000-4000-8000-000000000001";
    const write = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ direction: "upvote", expectedRevision: 0, operationId }),
    });
    expect(write.status).toBe(200);
    expect(await write.json()).toEqual({
      commentId: "comment-1",
      revision: 1,
      direction: "upvote",
      replayed: false,
    });
    expect(state.rpc).toHaveBeenLastCalledWith("set_binary_comment_vote", {
      p_user_id: mappedUser,
      p_comment_id: "comment-1",
      p_desired_direction: "upvote",
      p_expected_revision: 0,
      p_operation_id: operationId,
    });

    const remove = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({
        direction: null,
        expectedRevision: 1,
        operationId: "10000000-0000-4000-8000-000000000002",
      }),
    });
    expect(remove.status).toBe(200);
    expect(await remove.json()).toMatchObject({ revision: 2, direction: null });
    expect(state.rpc).toHaveBeenLastCalledWith("set_binary_comment_vote", {
      p_user_id: mappedUser,
      p_comment_id: "comment-1",
      p_desired_direction: null,
      p_expected_revision: 1,
      p_operation_id: "10000000-0000-4000-8000-000000000002",
    });
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain("voterParentPostPosition");
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain("tier");
  });

  it("rejects tier, voter ID and snapshot claims from the client", async () => {
    for (const body of [
      { direction: "upvote", expectedRevision: 0, operationId: "10000000-0000-4000-8000-000000000003", tier: "life" },
      { direction: "upvote", expectedRevision: 0, operationId: "10000000-0000-4000-8000-000000000004", userId: "attacker" },
      { direction: "downvote", expectedRevision: 0, operationId: "10000000-0000-4000-8000-000000000005", voterParentPostPosition: "agree" },
    ]) {
      const response = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_COMMENT_VOTE" });
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires authentication and rejects malformed comment vote targets", async () => {
    state.authEnabled = false;
    const unauthenticated = await fetch(`${baseUrl}/api/comments/comment-1/vote`);
    expect(unauthenticated.status).toBe(401);
    expect(state.rpc).not.toHaveBeenCalled();

    state.authEnabled = true;
    const invalid = await fetch(`${baseUrl}/api/comments/not-valid!/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "INVALID_COMMENT_ID" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps revision, operation, self-vote and missing-target database errors safely", async () => {
    const sqlError = (code: string) => new SupabaseError(
      "Database error",
      400,
      JSON.stringify({ code, message: "private database detail" }),
    );

    const cases = [
      ["40001", 409, "COMMENT_VOTE_REVISION_CONFLICT"],
      ["23505", 409, "COMMENT_VOTE_OPERATION_CONFLICT"],
      ["P1001", 409, "COMMENT_VOTE_REMOVE_FIRST"],
      ["42501", 403, "COMMENT_VOTE_FORBIDDEN"],
      ["P0002", 404, "COMMENT_VOTE_TARGET_UNAVAILABLE"],
      ["22023", 400, "INVALID_COMMENT_VOTE"],
    ] as const;
    for (const [code, status, responseCode] of cases) {
      state.rpc
        .mockResolvedValueOnce(authorizedCommentPayload())
        .mockRejectedValueOnce(sqlError(code));
      const response = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
        body: JSON.stringify({
          direction: "upvote",
          expectedRevision: 0,
          operationId: "10000000-0000-4000-8000-000000000006",
        }),
      });
      expect(response.status).toBe(status);
      const body = await response.json();
      expect(body).toMatchObject({ code: responseCode });
      if (code === "P1001") {
        expect(body.error).toBe("Remove your current comment vote before changing direction.");
      }
      expect(JSON.stringify(body)).not.toContain("private database detail");
    }
  });

  it("keeps binary comment voting behind both the deployment and database comment gates", async () => {
    state.enabled = false;
    const deploymentDisabled = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(deploymentDisabled.status).toBe(404);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();

    state.enabled = true;
    state.dbFlagEnabled = false;
    const databaseDisabled = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    const databaseDisabledWrite = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({
        direction: "upvote",
        expectedRevision: 0,
        operationId: "10000000-0000-4000-8000-000000000007",
      }),
    });
    expect(databaseDisabled.status).toBe(404);
    expect(databaseDisabledWrite.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires the dedicated binary-comment-vote database kill switch", async () => {
    state.binaryVoteDbFlagEnabled = false;
    const read = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    const write = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({
        direction: "upvote",
        expectedRevision: 0,
        operationId: "10000000-0000-4000-8000-000000000021",
      }),
    });
    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect(await read.json()).toEqual({ error: "Feature unavailable" });
    expect(await write.json()).toEqual({ error: "Feature unavailable" });
    expect(state.getOne).toHaveBeenCalledWith("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.binary_comment_votes_v1" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed when the binary-comment-vote database flag cannot be read", async () => {
    state.binaryVoteFlagUnavailable = true;
    const response = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Feature service unavailable" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns no-store for comment reads, creation and binary vote state", async () => {
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const write = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "comment-2", parentId: null, content: "Hello" }),
    });
    expect(write.headers.get("cache-control")).toBe("no-store");

    state.rpc
      .mockResolvedValueOnce(authorizedCommentPayload())
      .mockResolvedValueOnce({ commentId: "comment-1", revision: 0, direction: null });
    const voteRead = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(voteRead.headers.get("cache-control")).toBe("no-store");

    state.rpc
      .mockResolvedValueOnce(authorizedCommentPayload())
      .mockResolvedValueOnce({
        commentId: "comment-1",
        revision: 1,
        direction: "upvote",
        replayed: false,
      });
    const voteWrite = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({
        direction: "upvote",
        expectedRevision: 0,
        operationId: "10000000-0000-4000-8000-000000000008",
      }),
    });
    expect(voteWrite.headers.get("cache-control")).toBe("no-store");
  });

  it("denies private, unmoderated, blocked, or non-member Circle comment reads with 404 before reading comments", async () => {
    state.rpc.mockResolvedValueOnce({ authorized: false });
    const response = await fetch(`${baseUrl}/api/posts/post-private/comments`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Post not found" });
    expect(state.rpc).toHaveBeenCalledWith("authorize_post_access_v1", {
      p_post_id: "post-private",
      p_viewer_id: mappedUser,
    });
    expect(state.get).not.toHaveBeenCalled();
  });

  it("fails closed with 503 if post authorization fails on comment reads", async () => {
    state.rpc.mockRejectedValueOnce(new Error("authorization rpc down"));
    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "CONTENT_AUTHORIZATION_UNAVAILABLE" });
    expect(state.get).not.toHaveBeenCalled();
  });

  it("excludes comments from bilaterally blocked authors on readable posts", async () => {
    const blockedAuthor = "00000000-0000-4000-8000-000000000099";
    state.get.mockImplementation(async (table: string) => {
      if (table === "comments") {
        return [
          row,
          { ...row, id: "comment-blocked", user_id: blockedAuthor, content: "Should stay hidden" },
        ];
      }
      if (table === "user_blocks") {
        return [{ blocker_id: blockedAuthor, blocked_id: mappedUser }];
      }
      if (table === "profiles") {
        return [{ id: mappedUser, display_name: "Mapped Member", avatar_url: null }];
      }
      return [];
    });

    const response = await fetch(`${baseUrl}/api/posts/post-1/comments`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.comments.map((item: { id: string }) => item.id)).toEqual(["comment-1"]);
  });

  it("denies unauthorized comment mutations and binary votes before invoking write RPCs while keeping owner delete open", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "authorize_post_access_v1" || name === "authorize_comment_access_v1") {
        return { authorized: false };
      }
      return {
        id: "comment-1",
        postId: "post-1",
        isDeleted: true,
      };
    });

    const createDenied = await fetch(`${baseUrl}/api/posts/post-private/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ id: "comment-new", parentId: null, content: "Hello" }),
    });
    expect(createDenied.status).toBe(404);

    const editDenied = await fetch(`${baseUrl}/api/comments/comment-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ content: "Edited" }),
    });
    expect(editDenied.status).toBe(404);

    const restoreDenied = await fetch(`${baseUrl}/api/comments/comment-1/restore`, {
      method: "POST",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(restoreDenied.status).toBe(404);

    const pinDenied = await fetch(`${baseUrl}/api/comments/comment-1/pin`, {
      method: "POST",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(pinDenied.status).toBe(404);

    const voteReadDenied = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(voteReadDenied.status).toBe(404);

    const voteWriteDenied = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({
        direction: "upvote",
        expectedRevision: 0,
        operationId: "10000000-0000-4000-8000-000000000031",
      }),
    });
    expect(voteWriteDenied.status).toBe(404);

    const calledNames = state.rpc.mock.calls.map((call) => call[0]);
    expect(calledNames).not.toContain("create_post_comment_idempotent");
    expect(calledNames).not.toContain("edit_post_comment");
    expect(calledNames).not.toContain("restore_post_comment");
    expect(calledNames).not.toContain("toggle_post_comment_pin");
    expect(calledNames).not.toContain("get_own_binary_comment_vote");
    expect(calledNames).not.toContain("set_binary_comment_vote");

    const ownerDelete = await fetch(`${baseUrl}/api/comments/comment-1`, {
      method: "DELETE",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(ownerDelete.status).toBe(200);
    expect(state.rpc).toHaveBeenLastCalledWith("delete_post_comment", {
      p_user_id: mappedUser,
      p_comment_id: "comment-1",
    });
  });

  it("allows restore on an authorized soft-deleted comment while blocking edit/pin/vote on deleted comments", async () => {
    state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "authorize_comment_access_v1") {
        return authorizedCommentPayload(String(args.p_comment_id), true);
      }
      return { id: args.p_comment_id, postId: "post-1", isDeleted: false };
    });

    const editDeleted = await fetch(`${baseUrl}/api/comments/comment-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: "Bearer verified-test-token" },
      body: JSON.stringify({ content: "Edited" }),
    });
    expect(editDeleted.status).toBe(404);

    const voteDeleted = await fetch(`${baseUrl}/api/comments/comment-1/vote`, {
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(voteDeleted.status).toBe(404);

    const restoreDeleted = await fetch(`${baseUrl}/api/comments/comment-1/restore`, {
      method: "POST",
      headers: { authorization: "Bearer verified-test-token" },
    });
    expect(restoreDeleted.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("restore_post_comment", {
      p_user_id: mappedUser,
      p_comment_id: "comment-1",
    });
  });
});
