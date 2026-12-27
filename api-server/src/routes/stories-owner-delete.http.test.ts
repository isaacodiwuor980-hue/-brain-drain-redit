import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  dbEnabled: true,
  configured: true,
  mappedId: "00000000-0000-4000-8000-000000000001",
  getOne: vi.fn(),
  get: vi.fn(),
  rpc: vi.fn(),
  delete: vi.fn(),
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
    features: { get sharedStoriesEnabled() { return state.enabled; } },
    supabase: { url: "https://staging.example.supabase.co", serviceRoleKey: "server-only-test-key" },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    getOne: state.getOne,
    get: state.get,
    rpc: state.rpc,
    delete: state.delete,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "firebase-subject-123" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "firebase-subject-123" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.mappedId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));

import router from "./stories";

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
  state.enabled = true;
  state.dbEnabled = true;
  state.configured = true;
  state.getOne.mockImplementation(async (table: string) =>
    table === "server_feature_flags" ? { enabled: state.dbEnabled } : null);
  state.rpc.mockResolvedValue({ deleted: true, queuedMedia: 2 });
});

describe("owner Story deletion cleanup outbox", () => {
  it("atomically deletes metadata and queues media through the server-only RPC", async () => {
    const response = await fetch(`${baseUrl}/api/stories/story-1`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true, queuedMedia: 2 });
    expect(state.rpc).toHaveBeenCalledWith("delete_story_with_media_cleanup_v1", {
      p_story_id: "story-1",
      p_owner_id: state.mappedId,
    });
    expect(state.delete).not.toHaveBeenCalled();
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("returns not found when the authenticated user does not own the Story", async () => {
    state.rpc.mockResolvedValue({ deleted: false, queuedMedia: 0 });
    const response = await fetch(`${baseUrl}/api/stories/story-1`, { method: "DELETE" });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "STORY_NOT_FOUND" });
    expect(state.delete).not.toHaveBeenCalled();
  });

  it("still permits owner-authorized deletion when both shared Story gates are disabled", async () => {
    state.enabled = false;
    state.dbEnabled = false;
    const response = await fetch(`${baseUrl}/api/stories/story-1`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true, queuedMedia: 2 });
    expect(state.rpc).toHaveBeenCalledWith("delete_story_with_media_cleanup_v1", {
      p_story_id: "story-1",
      p_owner_id: state.mappedId,
    });
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("rejects malformed database confirmations rather than claiming deletion", async () => {
    state.rpc.mockResolvedValue({ deleted: true, queuedMedia: "two" });
    const response = await fetch(`${baseUrl}/api/stories/story-1`, { method: "DELETE" });
    expect(response.status).toBe(503);
  });
});
