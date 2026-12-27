import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Saved-posts route: owner-scoped from the verified mapped session, closed
 * behind the source-owned release interlock, env flag, and DB flag, and
 * enforces centralized post authorization before creating or surfacing saves.
 */

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  configured: true,
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  authorizePostAccess: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get savedPosts() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get savedPostsEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/content-authorization", () => ({
  authorizePostAccess: state.authorizePostAccess,
  ContentAuthorizationError: class MockContentAuthorizationError extends Error {
    status = 503;
    code = "CONTENT_AUTHORIZATION_UNAVAILABLE";
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    getOne: async () => state.flag,
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(
      message: string,
      public status: number,
      public body?: unknown,
    ) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    req.auth = { uid: state.auth.uid };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.auth?.uid) {
      res.status(403).json({ error: "Identity mapping required" });
      return;
    }
    req.mappedUserId = req.auth.uid;
    next();
  },
}));

const { SupabaseError } = await import("../lib/supabase");
const { ContentAuthorizationError } = await import("../lib/content-authorization");
const { default: router } = await import("./saved-posts");

let server: Server;
let baseUrl = "";
const postId = "post-123";
const savedRow = {
  post_id: postId,
  saved: true,
  saved_at: "2026-12-17T10:00:00.000Z",
  unchanged: false,
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceGate = false;
  state.envGate = false;
  state.flag = { enabled: false };
  state.configured = true;
  state.auth = { uid: "00000000-0000-4000-8000-00000000000a" };
  state.authorizePostAccess.mockResolvedValue({
    postId,
    authorId: "00000000-0000-4000-8000-00000000000b",
    visibility: "public",
    communityId: null,
  });
  state.rpc.mockResolvedValue(savedRow);
});

const openAllGates = () => {
  state.sourceGate = true;
  state.envGate = true;
  state.flag = { enabled: true };
};

const save = (body: unknown = { saved: true }, id = postId) =>
  fetch(`${baseUrl}/api/saved-posts/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer session" },
    body: JSON.stringify(body),
  });

const list = () =>
  fetch(`${baseUrl}/api/saved-posts`, { headers: { authorization: "Bearer session" } });

describe("cross-device saved posts", () => {
  it("fails closed when the source interlock or server feature flag is off", async () => {
    state.sourceGate = false;
    state.envGate = true;
    state.flag = { enabled: true };
    expect((await save()).status).toBe(404);
    expect((await list()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();

    state.sourceGate = true;
    state.envGate = false;
    expect((await save()).status).toBe(404);
    expect((await list()).status).toBe(404);

    state.envGate = true;
    state.flag = { enabled: false };
    expect((await save()).status).toBe(404);
    expect((await list()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("acts only on the verified session owner after confirming post authorization", async () => {
    openAllGates();
    const response = await save();
    expect(response.status).toBe(200);
    expect(state.authorizePostAccess).toHaveBeenCalledWith(postId, "00000000-0000-4000-8000-00000000000a");
    expect(state.rpc).toHaveBeenCalledWith("set_saved_post_v1", {
      p_owner: "00000000-0000-4000-8000-00000000000a",
      p_post_id: postId,
      p_saved: true,
    });
  });

  it("refuses to save private, blocked, or non-member Circle posts", async () => {
    openAllGates();
    state.authorizePostAccess.mockResolvedValueOnce(null);
    const denied = await save({ saved: true });
    expect(denied.status).toBe(404);
    await expect(denied.json()).resolves.toMatchObject({ code: "POST_NOT_FOUND" });
    expect(state.rpc).not.toHaveBeenCalled();

    // Unsaving an old bookmark still succeeds so users can remove stale entries.
    state.rpc.mockResolvedValueOnce({ ...savedRow, saved: false, saved_at: null });
    const unsave = await save({ saved: false });
    expect(unsave.status).toBe(200);
    expect(state.authorizePostAccess).toHaveBeenCalledTimes(1);
  });

  it("fails closed with 503 if post authorization verification cannot complete", async () => {
    openAllGates();
    state.authorizePostAccess.mockRejectedValueOnce(new ContentAuthorizationError());
    const response = await save({ saved: true });
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("ignores a client-supplied owner field", async () => {
    openAllGates();
    const response = await save({ saved: true, ownerId: "someone-else" });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("validates the post id and body", async () => {
    openAllGates();
    expect((await save({ saved: true }, "bad id!")).status).toBe(400);
    expect((await save({ saved: "yes" })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("lists authorized saved posts for the session owner and drops unauthorized ones", async () => {
    openAllGates();
    state.rpc.mockResolvedValue([
      { post_id: "p1", saved_at: "2026-12-17T10:00:00.000Z" },
      { post_id: "p2-private", saved_at: "2026-12-17T09:00:00.000Z" },
    ]);
    state.authorizePostAccess
      .mockResolvedValueOnce({ postId: "p1", authorId: "00000000-0000-4000-8000-00000000000b", visibility: "public", communityId: null })
      .mockResolvedValueOnce(null);

    const response = await list();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      entries: [{ postId: "p1", savedAt: "2026-12-17T10:00:00.000Z" }],
      scope: "account",
    });
    expect(state.rpc).toHaveBeenCalledWith("list_saved_posts_v1", {
      p_owner: "00000000-0000-4000-8000-00000000000a",
      p_limit: 100,
    });
  });

  it("drops malformed rows instead of surfacing them", async () => {
    openAllGates();
    state.rpc.mockResolvedValue([{ post_id: "p1" }, null, { post_id: 7, saved_at: "x" }]);
    const response = await list();
    await expect(response.json()).resolves.toMatchObject({ entries: [] });
  });

  it("maps a missing post and refuses to confirm an unconfirmed write", async () => {
    openAllGates();

    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 404, JSON.stringify({ code: "P0002" })));
    expect((await save()).status).toBe(404);

    state.rpc.mockResolvedValueOnce({ ...savedRow, saved: false });
    const unconfirmed = await save();
    expect(unconfirmed.status).toBe(503);
  });

  it("reports an unavailable backend rather than an empty list", async () => {
    openAllGates();
    state.rpc.mockRejectedValueOnce(new Error("network"));
    const response = await list();
    expect(response.status).toBe(503);
  });
});
