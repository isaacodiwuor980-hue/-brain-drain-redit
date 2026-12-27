import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  configured: true,
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get userBlocks() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get userBlocksEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    getOne: async () => state.flag,
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) {
      res.status(401).json({ error: "Authentication required" });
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
const { default: router } = await import("./blocks");

let server: Server;
let baseUrl = "";
const alice = "00000000-0000-4000-8000-00000000000a";
const bob = "00000000-0000-4000-8000-00000000000b";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceGate = false;
  state.envGate = false;
  state.flag = { enabled: false };
  state.configured = true;
  state.auth = { uid: alice };
});

function openGates() {
  state.sourceGate = true;
  state.envGate = true;
  state.flag = { enabled: true };
}

describe("AUTHZ-04 /api/me/blocks route", () => {
  it("fails closed unless source interlock, env flag, and DB flag are all enabled", async () => {
    state.envGate = true;
    state.flag = { enabled: true };
    const r1 = await fetch(`${baseUrl}/api/me/blocks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ userId: bob }),
    });
    expect(r1.status).toBe(404);
    expect(r1.headers.get("cache-control")).toBe("no-store");

    state.sourceGate = true;
    state.envGate = false;
    expect((await fetch(`${baseUrl}/api/me/blocks`)).status).toBe(404);

    state.envGate = true;
    state.flag = { enabled: false };
    expect((await fetch(`${baseUrl}/api/me/blocks`)).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("lists caller blocks, rejects self-blocks, and performs idempotent block/unblock", async () => {
    openGates();
    const selfRes = await fetch(`${baseUrl}/api/me/blocks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ userId: alice }),
    });
    expect(selfRes.status).toBe(400);
    await expect(selfRes.json()).resolves.toMatchObject({ code: "CANNOT_BLOCK_SELF" });
    expect(state.rpc).not.toHaveBeenCalled();

    state.rpc.mockResolvedValueOnce({
      blockerId: alice,
      blockedId: bob,
      isBlocked: true,
      blockedAt: "2026-12-18T00:00:00Z",
    });
    const blockRes = await fetch(`${baseUrl}/api/me/blocks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ userId: bob }),
    });
    expect(blockRes.status).toBe(200);
    expect(blockRes.headers.get("cache-control")).toBe("no-store");
    await expect(blockRes.json()).resolves.toEqual({
      userId: bob,
      isBlocked: true,
      blockedAt: "2026-12-18T00:00:00Z",
    });
    expect(state.rpc).toHaveBeenCalledWith("set_user_block_v1", {
      p_blocker_id: alice,
      p_blocked_id: bob,
      p_blocked: true,
    });

    state.rpc.mockResolvedValueOnce([
      {
        user_id: bob,
        username: "bob",
        display_name: "Bob",
        avatar_url: null,
        blocked_at: "2026-12-18T00:00:00Z",
      },
    ]);
    const listRes = await fetch(`${baseUrl}/api/me/blocks`, { headers: { authorization: "Bearer s" } });
    expect(listRes.status).toBe(200);
    await expect(listRes.json()).resolves.toEqual({
      blocks: [
        {
          userId: bob,
          username: "bob",
          displayName: "Bob",
          avatarUrl: null,
          blockedAt: "2026-12-18T00:00:00Z",
        },
      ],
      source: "supabase",
    });

    state.rpc.mockResolvedValueOnce({
      blockerId: alice,
      blockedId: bob,
      isBlocked: false,
      blockedAt: null,
    });
    const unblockRes = await fetch(`${baseUrl}/api/me/blocks/${bob}`, {
      method: "DELETE",
      headers: { authorization: "Bearer s" },
    });
    expect(unblockRes.status).toBe(200);
    await expect(unblockRes.json()).resolves.toEqual({
      userId: bob,
      isBlocked: false,
      blockedAt: null,
    });
  });

  it("maps missing targets to 404 and unconfirmed writes to 503", async () => {
    openGates();
    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 404, JSON.stringify({ code: "P0002" })));
    const missing = await fetch(`${baseUrl}/api/me/blocks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ userId: bob }),
    });
    expect(missing.status).toBe(404);

    state.rpc.mockResolvedValueOnce({ blockerId: alice, blockedId: bob, isBlocked: false, blockedAt: null });
    const unconfirmed = await fetch(`${baseUrl}/api/me/blocks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ userId: bob }),
    });
    expect(unconfirmed.status).toBe(503);
  });
});
