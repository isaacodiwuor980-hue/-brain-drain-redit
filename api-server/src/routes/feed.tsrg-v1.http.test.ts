import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sharedPostsEnabled: true,
  tsrgEnabled: true,
  followingEnabled: true,
  configured: true,
  get: vi.fn(),
  getOne: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get sharedPostsEnabled() { return state.sharedPostsEnabled; },
      get tsrgLiveEnabled() { return state.tsrgEnabled; },
      get followingEnabled() { return state.followingEnabled; },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    get: state.get,
    getOne: state.getOne,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    const subject = req.header("x-supabase-subject");
    if (subject) req.auth = { uid: subject };
    next();
  },
}));

import router from "./feed";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sharedPostsEnabled = true;
  state.tsrgEnabled = true;
  state.followingEnabled = true;
  state.configured = true;
  // Even an enabled DB flag cannot override the source-level release interlock.
  state.getOne.mockResolvedValue({ enabled: true });
});

describe("shared feed read release interlock", () => {
  it.each(["foryou", "following"])(
    "blocks %s reads even when environment and database flags are enabled",
    async (mode) => {
      const response = await fetch(`${baseUrl}/api/feed?mode=${mode}&ranking=tsrg`, {
        headers: { "x-supabase-subject": "synthetic-supabase-subject" },
      });
      const body = await response.json();

      expect(response.status).toBe(404);
      expect(body).toEqual({ error: "Shared feed is disabled", code: "FEATURE_DISABLED" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(state.get).not.toHaveBeenCalled();
      expect(state.getOne).not.toHaveBeenCalled();
    },
  );

  it("fails closed if the deployment feature is off", async () => {
    state.sharedPostsEnabled = false;
    const response = await fetch(`${baseUrl}/api/feed?mode=foryou`);
    expect(response.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("does not query Supabase when the source interlock is closed, even if flags are turned on", async () => {
    state.sharedPostsEnabled = true;
    state.tsrgEnabled = true;
    state.followingEnabled = true;
    state.getOne.mockResolvedValue({ enabled: true });
    const response = await fetch(`${baseUrl}/api/feed?ranking=tsrg`);
    expect(response.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("keeps local-only mode empty and does not attempt a shared read", async () => {
    state.configured = false;
    const response = await fetch(`${baseUrl}/api/feed?mode=foryou`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      posts: [],
      hasMore: false,
      source: "degraded",
      ranking: "chronological",
    });
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("rejects invalid feed queries before reaching the feature gate", async () => {
    for (const query of [
      "limit=1000",
      "topic=bad%2Cor%28id.not.is.null%29",
      "cursorId=a",
      "cursorCreatedAt=2026-11-16T12%3A00%3A00Z",
    ]) {
      const response = await fetch(`${baseUrl}/api/feed?${query}`);
      expect(response.status).toBe(400);
    }
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });
});
