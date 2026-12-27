import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceGate: false,
  runtimeGate: false,
  configured: true,
  getOne: vi.fn(),
  auth: {
    uid: "00000000-0000-4000-8000-000000000001",
    email: "moderator@example.com",
    emailVerified: true,
    authTime: Math.floor(Date.now() / 1000),
  },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get postModerationOperations() { return state.sourceGate; },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get postModerationEnabled() { return state.runtimeGate; },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    rpc: state.rpc,
    getOne: state.getOne,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(
      message: string,
      public status: number,
      public body?: unknown,
    ) { super(message); }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { ...state.auth };
    next();
  },
}));

process.env.ADMIN_EMAILS = "moderator@example.com";
const { default: router } = await import("./moderation");

let server: Server;
let baseUrl = "";
const postId = "post-123";
const requestId = "10000000-0000-4000-8000-000000000001";
const responseRow = {
  post_id: postId,
  previous_status: "pending",
  status: "visible",
  reason_code: "approved",
  created_at: "2026-12-14T12:00:00.000Z",
  replayed: false,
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
  state.sourceGate = false;
  state.runtimeGate = false;
  state.configured = true;
  state.getOne.mockReset();
  state.getOne.mockResolvedValue({ enabled: false });
  state.auth = {
    uid: "00000000-0000-4000-8000-000000000001",
    email: "moderator@example.com",
    emailVerified: true,
    authTime: Math.floor(Date.now() / 1000),
  };
  state.rpc.mockResolvedValue(responseRow);
});

function enableModeration() {
  state.sourceGate = true;
  state.runtimeGate = true;
  state.getOne.mockResolvedValue({ enabled: true });
}

async function decide(body: unknown = {
  decision: "visible",
  reasonCode: "approved",
  requestId,
}, id = postId) {
  return fetch(`${baseUrl}/api/moderation/posts/${id}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer synthetic-supabase-session" },
    body: JSON.stringify(body),
  });
}

describe("server-side post moderation decisions", () => {
  it("fails closed while the source-owned release approval is false", async () => {
    state.runtimeGate = true;
    const response = await decide();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed while the runtime moderation switch is false", async () => {
    state.sourceGate = true;
    const response = await decide();
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires a configured server-side Supabase service connection", async () => {
    state.sourceGate = true;
    state.runtimeGate = true;
    state.configured = false;
    const response = await decide();
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires the persisted moderation kill switch even when source and runtime gates are enabled", async () => {
    state.sourceGate = true;
    state.runtimeGate = true;
    state.getOne.mockResolvedValue({ enabled: false });
    const response = await decide();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Feature unavailable" });
    expect(state.getOne).toHaveBeenCalledWith("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.moderation_v1" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed when the persisted moderation flag cannot be read", async () => {
    state.sourceGate = true;
    state.runtimeGate = true;
    state.getOne.mockRejectedValue(new Error("database unavailable"));
    const response = await decide();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Feature service unavailable" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires recent authentication before any moderation decision", async () => {
    state.auth.authTime = undefined as unknown as number;
    const response = await decide();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "Recent sign-in required" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires a verified moderator email in the server allow-list", async () => {
    enableModeration();
    state.auth.emailVerified = false;
    let response = await decide();
    expect(response.status).toBe(403);

    state.auth.emailVerified = true;
    state.auth.email = "ordinary-user@example.com";
    response = await decide();
    expect(response.status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects an invalid post ID and unknown fields in the strict decision body", async () => {
    enableModeration();
    let response = await decide(undefined, "bad.id");
    expect(response.status).toBe(400);

    response = await decide({
      decision: "visible",
      reasonCode: "approved",
      requestId,
      moderatorId: "00000000-0000-4000-8000-000000000099",
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("uses the Auth-verified actor UUID and writes one atomic decision", async () => {
    enableModeration();
    const response = await decide();
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      postId,
      previousStatus: "pending",
      status: "visible",
      reasonCode: "approved",
      createdAt: responseRow.created_at,
      replayed: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("decide_post_moderation_v1", {
      p_post_id: postId,
      p_moderator_id: state.auth.uid,
      p_status: "visible",
      p_reason_code: "approved",
      p_request_id: requestId,
    });
  });

  it("returns 200 for an idempotent retry without creating a new decision", async () => {
    enableModeration();
    state.rpc.mockResolvedValueOnce({ ...responseRow, replayed: true });
    const response = await decide();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayed: true, status: "visible" });
  });

  it("maps missing posts and conflicting request IDs without leaking database details", async () => {
    enableModeration();
    const { SupabaseError } = await import("../lib/supabase");
    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 404, { code: "P0002" }));
    let response = await decide();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "POST_NOT_FOUND" });

    state.rpc.mockRejectedValueOnce(new SupabaseError("conflict", 409, { code: "23505" }));
    response = await decide();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "MODERATION_REQUEST_CONFLICT" });

    state.rpc.mockRejectedValueOnce(new SupabaseError("conflict-json", 400, JSON.stringify({ code: "23505" })));
    response = await decide();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "MODERATION_REQUEST_CONFLICT" });
  });

  it("evaluates ADMIN_EMAILS dynamically per request rather than freezing at module import", async () => {
    enableModeration();
    const prev = process.env.ADMIN_EMAILS;
    try {
      process.env.ADMIN_EMAILS = "other-admin@example.com";
      const denied = await decide();
      expect(denied.status).toBe(403);

      process.env.ADMIN_EMAILS = "moderator@example.com";
      const allowed = await decide();
      expect(allowed.status).toBe(201);
    } finally {
      if (prev === undefined) delete process.env.ADMIN_EMAILS;
      else process.env.ADMIN_EMAILS = prev;
    }
  });
});
