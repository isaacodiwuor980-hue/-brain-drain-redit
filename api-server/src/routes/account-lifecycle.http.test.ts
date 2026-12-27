import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  flag: { enabled: false },
  recentAuth: true,
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get accountLifecycle() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    supabase: {
      url: "https://account-lifecycle.example.invalid",
      serviceRoleKey: "test-service-role-key",
    },
    features: {
      get accountLifecycleEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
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

vi.mock("../middleware/recent-auth", () => ({
  requireRecentAuthentication(_req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.recentAuth) {
      res.status(403).json({ error: "Recent sign-in required", code: "RECENT_AUTH_REQUIRED" });
      return;
    }
    next();
  },
}));

const { default: router } = await import("./account-lifecycle");

let server: Server;
let baseUrl = "";
const alice = "00000000-0000-4000-8000-00000000000a";
const reqId = "10000000-0000-4000-8000-000000000099";

const realFetch = globalThis.fetch;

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
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.fetch = realFetch;
  state.sourceGate = false;
  state.envGate = false;
  state.flag = { enabled: false };
  state.recentAuth = true;
  state.auth = { uid: alice };
});

function openGates() {
  state.sourceGate = true;
  state.envGate = true;
  state.flag = { enabled: true };
}

describe("W5 account lifecycle routes (/api/me/export & DELETE /api/me)", () => {
  it("fails closed while triple release gates are off", async () => {
    state.envGate = true;
    state.flag = { enabled: true };
    const exp = await realFetch(`${baseUrl}/api/me/export`);
    expect(exp.status).toBe(404);
    expect(exp.headers.get("cache-control")).toBe("no-store");

    const del = await realFetch(`${baseUrl}/api/me`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE MY ACCOUNT", requestId: reqId }),
    });
    expect(del.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("exports caller data only when recent authentication passes", async () => {
    openGates();
    state.recentAuth = false;
    expect((await realFetch(`${baseUrl}/api/me/export`, { headers: { authorization: "Bearer s" } })).status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();

    state.recentAuth = true;
    state.rpc.mockResolvedValueOnce({ schemaVersion: 1, ownerId: alice, posts: [] });
    const ok = await realFetch(`${baseUrl}/api/me/export`, { headers: { authorization: "Bearer s" } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    await expect(ok.json()).resolves.toMatchObject({ source: "supabase", export: { ownerId: alice } });
  });

  it("requires typed confirmation, purges storage + Auth user, and fails closed if Auth delete fails", async () => {
    openGates();
    const badConfirm = await realFetch(`${baseUrl}/api/me`, {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ confirm: "delete", requestId: reqId }),
    });
    expect(badConfirm.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();

    const adminCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://account-lifecycle.example.invalid/")) {
        adminCalls.push(`${init?.method ?? "GET"} ${url}`);
        return new Response("{}", { status: 200 });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    state.rpc.mockResolvedValueOnce({
      erased: true,
      replayed: false,
      requestId: reqId,
      erasedAt: "2026-12-18T12:00:00Z",
      storagePaths: [{ bucket: "stories-media", path: `${alice}/pic.jpg` }],
      deletedCounts: { posts: 1 },
    });

    const del = await realFetch(`${baseUrl}/api/me`, {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ confirm: "DELETE MY ACCOUNT", requestId: reqId }),
    });
    expect(del.status).toBe(200);
    await expect(del.json()).resolves.toMatchObject({ erased: true, requestId: reqId });
    expect(adminCalls).toEqual([
      `DELETE https://account-lifecycle.example.invalid/storage/v1/object/stories-media/${alice}/pic.jpg`,
      `DELETE https://account-lifecycle.example.invalid/storage/v1/object/profile-media/${alice}/profile/avatar`,
      `DELETE https://account-lifecycle.example.invalid/storage/v1/object/profile-media/${alice}/profile/cover`,
      `DELETE https://account-lifecycle.example.invalid/auth/v1/admin/users/${alice}`,
    ]);

    // Fail closed if Supabase Auth deletion fails or throws!
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/admin/users/")) {
        throw new Error("network reset");
      }
      if (url.startsWith("https://account-lifecycle.example.invalid/")) {
        return new Response("{}", { status: 200 });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    state.rpc.mockResolvedValueOnce({
      erased: true,
      replayed: true,
      requestId: reqId,
      erasedAt: "2026-12-18T12:00:00Z",
      storagePaths: [],
    });

    const failedAuthDelete = await realFetch(`${baseUrl}/api/me`, {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: "Bearer s" },
      body: JSON.stringify({ confirm: "DELETE MY ACCOUNT", requestId: reqId }),
    });
    expect(failedAuthDelete.status).toBe(503);
    await expect(failedAuthDelete.json()).resolves.toMatchObject({ code: "ACCOUNT_ERASURE_INCOMPLETE" });
  });
});
