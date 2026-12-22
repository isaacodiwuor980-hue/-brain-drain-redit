import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Saved-posts route: owner-scoped from the verified session, closed while the
 * server feature flag is off, and honest about an unconfirmed write.
 */

const state = vi.hoisted(() => ({
  flag: { enabled: false },
  configured: true,
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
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

const { SupabaseError } = await import("../lib/supabase");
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
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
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
  state.flag = { enabled: false };
  state.configured = true;
  state.auth = { uid: "00000000-0000-4000-8000-00000000000a" };
  state.rpc.mockResolvedValue(savedRow);
});

const save = (body: unknown = { saved: true }, id = postId) =>
  fetch(`${baseUrl}/api/saved-posts/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer session" },
    body: JSON.stringify(body),
  });

const list = () =>
  fetch(`${baseUrl}/api/saved-posts`, { headers: { authorization: "Bearer session" } });

describe("cross-device saved posts", () => {
  it("is closed while the server feature flag is off", async () => {
    expect((await save()).status).toBe(404);
    expect((await list()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("acts only on the verified session owner", async () => {
    state.flag = { enabled: true };
    const response = await save();
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("set_saved_post_v1", {
      p_owner: "00000000-0000-4000-8000-00000000000a",
      p_post_id: postId,
      p_saved: true,
    });
  });

  it("ignores a client-supplied owner field", async () => {
    state.flag = { enabled: true };
    const response = await save({ saved: true, ownerId: "someone-else" });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("validates the post id and body", async () => {
    state.flag = { enabled: true };
    expect((await save({ saved: true }, "bad id!")).status).toBe(400);
    expect((await save({ saved: "yes" })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("lists saved posts for the session owner", async () => {
    state.flag = { enabled: true };
    state.rpc.mockResolvedValue([{ post_id: "p1", saved_at: "2026-12-17T10:00:00.000Z" }]);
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
    state.flag = { enabled: true };
    state.rpc.mockResolvedValue([{ post_id: "p1" }, null, { post_id: 7, saved_at: "x" }]);
    const response = await list();
    await expect(response.json()).resolves.toMatchObject({ entries: [] });
  });

  it("maps a missing post and refuses to confirm an unconfirmed write", async () => {
    state.flag = { enabled: true };

    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 404, JSON.stringify({ code: "P0002" })));
    expect((await save()).status).toBe(404);

    state.rpc.mockResolvedValueOnce({ ...savedRow, saved: false });
    const unconfirmed = await save();
    expect(unconfirmed.status).toBe(503);
  });

  it("reports an unavailable backend rather than an empty list", async () => {
    state.flag = { enabled: true };
    state.rpc.mockRejectedValueOnce(new Error("network"));
    const response = await list();
    expect(response.status).toBe(503);
  });
});
