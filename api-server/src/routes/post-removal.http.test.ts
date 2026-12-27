import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Owner content removal route: closed by default (frozen release gate), and when
 * open it only ever acts on the authenticated author's own post.
 */

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: true,
  configured: true,
  auth: { uid: "00000000-0000-4000-8000-000000000001" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get postModerationOperations() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get postModerationEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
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
const { default: router } = await import("./post-removal");

let server: Server;
let baseUrl = "";
const postId = "post-123";
const requestId = "10000000-0000-4000-8000-000000000001";
const row = {
  post_id: postId,
  previous_status: "visible",
  status: "deleted" as const,
  request_id: requestId,
  created_at: "2026-12-17T10:00:00.000Z",
  replayed: false,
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
  state.configured = true;
  state.auth = { uid: "00000000-0000-4000-8000-000000000001" };
  state.rpc.mockResolvedValue(row);
});

async function remove(body: unknown = { requestId }, id = postId) {
  return fetch(`${baseUrl}/api/posts/${id}/remove`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer session" },
    body: JSON.stringify(body),
  });
}

describe("owner post removal", () => {
  it("fails closed while the release gate is off", async () => {
    const response = await remove();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("reports an unconfigured backend instead of pretending success", async () => {
    state.sourceGate = true;
    state.configured = false;
    const response = await remove();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "REMOVAL_BACKEND_UNAVAILABLE" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed ids and request bodies", async () => {
    state.sourceGate = true;

    const badId = await remove({ requestId }, "not a valid id!");
    expect(badId.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();

    const badBody = await remove({ requestId: "nope" });
    expect(badBody.status).toBe(400);

    const extraField = await remove({ requestId, postId: "someone-elses" });
    expect(extraField.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("removes the caller's own post and reports it created", async () => {
    state.sourceGate = true;
    const response = await remove();
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      postId,
      previousStatus: "visible",
      status: "deleted",
      replayed: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("remove_own_post_v1", {
      p_post_id: postId,
      p_author_id: "00000000-0000-4000-8000-000000000001",
      p_request_id: requestId,
    });
  });

  it("returns 200 for a replayed request without treating it as a new removal", async () => {
    state.sourceGate = true;
    state.rpc.mockResolvedValue({ ...row, replayed: true });
    const response = await remove();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ replayed: true });
  });

  it("never leaks ownership: another author's post is a flat 403", async () => {
    state.sourceGate = true;
    state.rpc.mockRejectedValue(new SupabaseError("denied", 403, JSON.stringify({ code: "42501" })));
    const response = await remove();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "NOT_POST_AUTHOR" });
  });

  it("maps missing and already-removed posts", async () => {
    state.sourceGate = true;

    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 404, JSON.stringify({ code: "P0002" })));
    expect((await remove()).status).toBe(404);

    state.rpc.mockRejectedValueOnce(
      new SupabaseError("already", 409, JSON.stringify({ code: "23514" })),
    );
    const already = await remove();
    expect(already.status).toBe(409);
    await expect(already.json()).resolves.toMatchObject({ code: "POST_ALREADY_REMOVED" });
  });

  it("refuses to report a removal the database did not confirm", async () => {
    state.sourceGate = true;
    state.rpc.mockResolvedValue({ ...row, status: "visible" });
    const response = await remove();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "REMOVAL_WRITE_UNCONFIRMED" });
  });

  it("returns 401 without a session", async () => {
    state.sourceGate = true;
    state.auth = {};
    expect((await remove()).status).toBe(401);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
