import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  configured: true,
  envEnabled: true,
  serverFlagEnabled: true,
  sharedPostsEnabled: true,
  sharedCommentsEnabled: true,
  serverFeatureFlags: {
    weighted_votes_v2: true,
    shared_posts_v1: true,
    shared_comments_v1: true,
  },
  rpc: vi.fn(),
  get: vi.fn(),
  mappedUsers: new Map<string, string>([
    ["alice", "00000000-0000-4000-8000-000000000001"],
    ["bob", "00000000-0000-4000-8000-000000000002"],
  ]),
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
      get weightedAgreementEnabled() { return state.envEnabled; },
      get sharedPostsEnabled() { return state.sharedPostsEnabled; },
      get sharedCommentsEnabled() { return state.sharedCommentsEnabled; },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    rpc: state.rpc,
    get: state.get,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.header("x-synthetic-user");
    if (!subject) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const syntheticAuthTime = req.header("x-synthetic-auth-time");
    const authTime = syntheticAuthTime === undefined
      ? Math.floor(Date.now() / 1000)
      : syntheticAuthTime === "missing"
        ? undefined
        : Number(syntheticAuthTime);
    req.auth = {
      uid: subject,
      ...(authTime === undefined ? {} : { authTime }),
    };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.auth?.uid ?? "";
    const mapped = state.mappedUsers.get(subject);
    if (!mapped) {
      res.status(403).json({ error: "Identity mapping required" });
      return;
    }
    (req as express.Request & { mappedUserId?: string }).mappedUserId = mapped;
    next();
  },
}));

vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature(name: string) {
    return (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!state.configured) {
        res.status(503).json({ error: "Feature service unavailable" });
        return;
      }
      if (name === "weighted_votes_v2" && !state.serverFlagEnabled) {
        res.status(404).json({ error: "Feature unavailable" });
        return;
      }
      if (name !== "weighted_votes_v2" && !state.serverFeatureFlags[name as keyof typeof state.serverFeatureFlags]) {
        res.status(404).json({ error: "Content feature unavailable" });
        return;
      }
      next();
    };
  },
}));

import router from "./vote-state-v2";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const baseState = {
  targetType: "post",
  targetId: "post-1",
  revision: 3,
  status: "ready",
  reaction: { direction: "upvote", tier: "life" },
};
const opId = "10000000-0000-4000-8000-000000000001";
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
  state.configured = true;
  state.envEnabled = true;
  state.serverFlagEnabled = true;
  state.sharedPostsEnabled = true;
  state.sharedCommentsEnabled = true;
  state.serverFeatureFlags = {
    weighted_votes_v2: true,
    shared_posts_v1: true,
    shared_comments_v1: true,
  };
  state.mappedUsers = new Map([
    ["alice", alice],
    ["bob", bob],
  ]);
  state.rpc.mockReset();
  state.rpc.mockResolvedValue(baseState);
  state.get.mockResolvedValue([{ user_id: bob }]);
});

/** The route reads the saved revision before it writes. */
function mockWrite(outcome: { value: unknown } | { error: unknown }, current: unknown = baseState) {
  state.rpc.mockImplementation(async (name: string) => {
    if (name === "get_weighted_reaction_state") return current;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  });
}
const writes = () => state.rpc.mock.calls.filter(([name]) => name === "set_weighted_reaction_two_step");

async function request(
  method: "GET" | "POST",
  target: "posts" | "comments" = "posts",
  id = "post-1",
  user = "alice",
  body?: unknown,
  authTime?: number | "missing",
) {
  const response = await fetch(`${baseUrl}/api/${target}/${encodeURIComponent(id)}/vote-state-v2`, {
    method,
    headers: {
      ...(user ? { "x-synthetic-user": user } : {}),
      ...(authTime !== undefined ? { "x-synthetic-auth-time": String(authTime) } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { response, body: await response.json() };
}

describe("versioned weighted vote API (mocked Supabase HTTP boundary)", () => {
  it("refuses a vote on the caller's own post but still lets them remove one", async () => {
    state.get.mockResolvedValue([{ user_id: alice }]);
    const write = (direction: string | null, tier: string | null) =>
      request("POST", "posts", "post-1", "alice", { direction, tier, expectedRevision: 3, operationId: opId });
    const refused = await write("upvote", "life");
    expect(refused.response.status).toBe(403);
    expect(refused.body.code).toBe("SELF_VOTE");
    expect(state.rpc).not.toHaveBeenCalled();
    await write(null, null);
    expect(writes()).toHaveLength(1);
  });

  it("does not record a vote when the author cannot be checked", async () => {
    state.get.mockRejectedValue(new Error("down"));
    const result = await request("POST", "posts", "post-1", "alice", { direction: "upvote", tier: "life", expectedRevision: 3, operationId: opId });
    expect(result.response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("keeps the route closed unless both deployment and server flags are enabled", async () => {
    state.envEnabled = false;
    expect((await request("GET")).response.status).toBe(404);
    state.envEnabled = true;
    state.serverFlagEnabled = false;
    expect((await request("GET")).response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires the parent shared-content feature gates for post and comment votes", async () => {
    state.sharedPostsEnabled = false;
    const postsEnvOff = await request("GET", "posts");
    expect(postsEnvOff.response.status).toBe(404);
    expect(postsEnvOff.body.code).toBe("CONTENT_FEATURE_DISABLED");

    state.sharedPostsEnabled = true;
    state.serverFeatureFlags.shared_posts_v1 = false;
    const postsServerOff = await request("GET", "posts");
    expect(postsServerOff.response.status).toBe(404);

    state.serverFeatureFlags.shared_posts_v1 = true;
    state.sharedCommentsEnabled = false;
    const commentsEnvOff = await request("GET", "comments", "comment-1");
    expect(commentsEnvOff.response.status).toBe(404);
    expect(commentsEnvOff.body.code).toBe("CONTENT_FEATURE_DISABLED");

    state.sharedCommentsEnabled = true;
    state.serverFeatureFlags.shared_comments_v1 = false;
    const commentsServerOff = await request("GET", "comments", "comment-1");
    expect(commentsServerOff.response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires verified Supabase authentication and an identity mapping", async () => {
    expect((await request("GET", "posts", "post-1", "")).response.status).toBe(401);
    expect((await request("GET", "posts", "post-1", "unknown")).response.status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("reads only the mapped caller's own state and never exposes aggregates", async () => {
    state.rpc.mockResolvedValueOnce({
      ...baseState,
      total: 99,
      voters: ["synthetic-private-user"],
      score: 1000,
    });
    const { response, body } = await request("GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual(baseState);
    expect(JSON.stringify(body)).not.toContain("synthetic-private-user");
    expect(state.rpc).toHaveBeenCalledWith("get_weighted_reaction_state", {
      p_user_id: alice,
      p_target_type: "post",
      p_target_id: "post-1",
    });
  });

  it("rejects weighted comment vote-state reads and writes before the SQL RPC", async () => {
    const read = await request("GET", "comments", "comment-1");
    expect(read.response.status).toBe(409);
    expect(read.body.code).toBe("COMMENT_VOTES_BINARY_ONLY");

    const write = await request("POST", "comments", "comment-1", "alice", {
      direction: "upvote",
      tier: "life",
      expectedRevision: 0,
      operationId: opId,
    });
    expect(write.response.status).toBe(409);
    expect(write.body.code).toBe("COMMENT_VOTES_BINARY_ONLY");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("returns needs_review without fabricating a vote from legacy state", async () => {
    state.rpc.mockResolvedValueOnce({
      targetType: "post",
      targetId: "post-1",
      revision: 0,
      status: "needs_review",
      reaction: null,
    });
    const { response, body } = await request("GET");
    expect(response.status).toBe(200);
    expect(body.status).toBe("needs_review");
    expect(body.reaction).toBeNull();
  });

  it("keeps own vote-state reads available to an authenticated but older session", async () => {
    const now = Math.floor(Date.now() / 1000);
    const result = await request("GET", "posts", "post-1", "alice", undefined, now - 301);
    expect(result.response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("get_weighted_reaction_state", {
      p_user_id: alice,
      p_target_type: "post",
      p_target_id: "post-1",
    });
  });

  it("writes a selected tier using the mapped user, expected revision and idempotency key", async () => {
    mockWrite({ value: {
      targetType: "post",
      targetId: "post-1",
      revision: 4,
      direction: "downvote",
      tier: "house",
      replayed: false,
    } });
    const { response, body } = await request("POST", "posts", "post-1", "alice", {
      direction: "downvote",
      tier: "house",
      expectedRevision: 3,
      operationId: opId,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      targetType: "post",
      targetId: "post-1",
      revision: 4,
      direction: "downvote",
      tier: "house",
      replayed: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("set_weighted_reaction_two_step", {
      p_user_id: alice,
      p_target_type: "post",
      p_target_id: "post-1",
      p_desired_direction: "downvote",
      p_desired_tier: "house",
      p_expected_revision: 3,
      p_operation_id: opId,
    });
  });

  it("supports explicit vote removal as a separate operation for post targets", async () => {
    mockWrite({ value: {
      targetType: "post",
      targetId: "post-1",
      revision: 4,
      direction: null,
      tier: null,
      replayed: false,
    } });
    const result = await request("POST", "posts", "post-1", "bob", {
      direction: null,
      tier: null,
      expectedRevision: 3,
      operationId: opId,
    });
    expect(result.response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_weighted_reaction_two_step", {
      p_user_id: bob,
      p_target_type: "post",
      p_target_id: "post-1",
      p_desired_direction: null,
      p_desired_tier: null,
      p_expected_revision: 3,
      p_operation_id: opId,
    });
  });

  it("rejects invalid IDs and invalid or mismatched direction/tier payloads", async () => {
    expect((await request("GET", "posts", "bad),id")).response.status).toBe(400);
    expect((await request("POST", "posts", "post-1", "alice", {
      direction: "upvote", tier: null, expectedRevision: 0, operationId: opId,
    })).response.status).toBe(400);
    expect((await request("POST", "posts", "post-1", "alice", {
      direction: "upvote", tier: "unsupported", expectedRevision: 0, operationId: opId,
    })).response.status).toBe(400);
    expect((await request("POST", "posts", "post-1", "alice", {
      direction: null, tier: "life", expectedRevision: 0, operationId: opId,
    })).response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps stale revisions and remove-first conflicts to stable client errors", async () => {
    const SupabaseError = (await import("../lib/supabase")).SupabaseError;
    mockWrite({ error: new SupabaseError("conflict", 400, JSON.stringify({ code: "40001" })) });
    const stale = await request("POST", "posts", "post-1", "alice", {
      direction: "upvote", tier: "life", expectedRevision: 3, operationId: opId,
    });
    expect(stale.response.status).toBe(409);
    expect(stale.body.code).toBe("VOTE_REVISION_CONFLICT");

    mockWrite({ error: new SupabaseError("conflict", 400, JSON.stringify({ code: "23514", message: "Remove your current position before selecting another" })) });
    const removeFirst = await request("POST", "posts", "post-1", "alice", {
      direction: "downvote", tier: "house", expectedRevision: 3, operationId: opId,
    });
    expect(removeFirst.response.status).toBe(409);
    expect(removeFirst.body.code).toBe("REMOVE_POSITION_FIRST");

    mockWrite({ error: new SupabaseError("conflict", 400, JSON.stringify({ code: "23514", message: "Existing vote requires review" })) });
    const review = await request("POST", "posts", "post-1", "alice", {
      direction: null, tier: null, expectedRevision: 3, operationId: opId,
    });
    expect(review.response.status).toBe(409);
    expect(review.body.code).toBe("VOTE_NEEDS_REVIEW");
  });

  it("never sends a stale revision to the writer", async () => {
    mockWrite({ value: null });
    const stale = await request("POST", "posts", "post-1", "alice", {
      direction: "downvote", tier: "house", expectedRevision: 2, operationId: opId,
    });
    expect(stale.response.status).toBe(409);
    expect(stale.body.code).toBe("VOTE_REVISION_CONFLICT");

    const retried = await request("POST", "posts", "post-1", "alice", {
      direction: "upvote", tier: "life", expectedRevision: 2, operationId: opId,
    });
    expect(retried.response.status).toBe(200);
    expect(retried.body).toMatchObject({ revision: 3, replayed: true });
    expect(writes()).toHaveLength(0);
  });

  it("treats the PT409 database conflict like a revision conflict", async () => {
    const SupabaseError = (await import("../lib/supabase")).SupabaseError;
    mockWrite({ error: new SupabaseError("conflict", 409, JSON.stringify({ code: "PT409" })) });
    const result = await request("POST", "posts", "post-1", "alice", {
      direction: "upvote", tier: "life", expectedRevision: 3, operationId: opId,
    });
    expect(result.response.status).toBe(409);
    expect(result.body.code).toBe("VOTE_REVISION_CONFLICT");
  });

  it("does not leak database errors or malformed RPC responses", async () => {
    state.rpc.mockRejectedValueOnce(new Error("synthetic-private-database-detail"));
    const failed = await request("GET");
    expect(failed.response.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain("synthetic-private-database-detail");

    state.rpc.mockResolvedValueOnce({ ...baseState, targetId: "another-post" });
    const malformed = await request("GET");
    expect(malformed.response.status).toBe(503);
  });
});
