import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  ownerId: "00000000-0000-4000-8000-000000000001",
  rpc: vi.fn(),
  getOne: vi.fn(),
  isConfigured: vi.fn(() => true),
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
    supabase: {
      url: "https://staging.example.supabase.co",
      serviceRoleKey: "server-only-test-key",
    },
    stories: { cleanupSecret: "test-cleanup-secret-with-at-least-32-bytes" },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: state.isConfigured,
    getOne: state.getOne,
    rpc: state.rpc,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "supabase-subject-test" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "supabase-subject-test" };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.ownerId;
    next();
  },
}));

import router from "./stories";

const ownerId = "00000000-0000-4000-8000-000000000001";
const objectA = "00000000-0000-4000-8000-000000000002";
const objectB = "00000000-0000-4000-8000-000000000003";
const pathA = `${ownerId}/${objectA}.jpg`;
const pathB = `${ownerId}/${objectB}.png`;
let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No media-delete test port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.ownerId = ownerId;
  state.isConfigured.mockReturnValue(true);
  state.getOne.mockResolvedValue({ enabled: true });
  state.rpc.mockResolvedValue({ queued: 2, paths: [pathA, pathB] });
});

async function remove(paths: unknown) {
  return fetch(`${baseUrl}/api/stories/media`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ paths }),
  });
}

describe("Story media deletion", () => {
  it("queues only owner-registered, unpublished media for asynchronous deletion while Stories are disabled", async () => {
    state.enabled = false;
    const response = await remove([pathA, pathB]);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: 2, deleted: 0 });
    expect(state.rpc).toHaveBeenCalledWith("queue_unpublished_story_media_delete_v1", {
      p_owner_id: ownerId,
      p_object_paths: [pathA, pathB],
    });
  });

  it("refuses to delete media already attached to a published Story", async () => {
    const { SupabaseError } = await import("../lib/supabase");
    state.rpc.mockRejectedValueOnce(new SupabaseError(
      "already attached",
      409,
      JSON.stringify({ code: "23514" }),
    ));
    const response = await remove([pathA]);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "STORY_MEDIA_ALREADY_PUBLISHED" });
  });

  it("returns not found for uploads no longer present in the owner's registry", async () => {
    const { SupabaseError } = await import("../lib/supabase");
    state.rpc.mockRejectedValueOnce(new SupabaseError(
      "upload unavailable",
      404,
      JSON.stringify({ code: "P0002" }),
    ));
    const response = await remove([pathA]);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "STORY_MEDIA_UPLOAD_NOT_FOUND" });
  });

  it("rejects malformed and cross-account paths before invoking the RPC", async () => {
    const bad = await remove(["00000000-0000-4000-8000-000000000099/00000000-0000-4000-8000-000000000002.jpg"]);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: "INVALID_STORY_MEDIA_PATH" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects a malformed RPC result instead of claiming deletion was queued", async () => {
    state.rpc.mockResolvedValueOnce({ queued: 1, paths: [pathA] });
    const response = await remove([pathA, pathB]);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "STORIES_SERVICE_UNAVAILABLE" });
  });
});
