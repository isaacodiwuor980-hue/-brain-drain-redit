import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  ownerId: "00000000-0000-4000-8000-000000000001",
  supabase: {
    isConfigured: vi.fn(() => true),
    getOne: vi.fn(),
    rpc: vi.fn(),
    get: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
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
    stories: { cleanupSecret: "test-cleanup-secret" },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: state.supabase,
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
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
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.ownerId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.ownerId;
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
  state.supabase.isConfigured.mockReturnValue(true);
  state.supabase.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: true };
    if (table === "profiles") return { display_name: "Test Member", avatar_url: null };
    return null;
  });
  state.supabase.rpc.mockResolvedValue({
    id: "story-http-1",
    user_id: state.ownerId,
    author_name: "Test Member",
    author_avatar: null,
    story_type: "note",
    content: "A shared note",
    attachments: [],
    brain_id: null,
    created_at: "2026-12-05T10:00:00.000Z",
    expires_at: "2026-12-06T10:00:00.000Z",
    replayed: false,
  });
});

async function publish(body: unknown) {
  return fetch(`${baseUrl}/api/stories`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("atomic shared Story publication", () => {
  it("uses the mapped Supabase owner and the atomic RPC instead of a separate table insert", async () => {
    const response = await publish({
      id: "story-http-1",
      type: "note",
      content: "A shared note",
      attachments: [],
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      story: {
        id: "story-http-1",
        userId: state.ownerId,
        type: "note",
        content: "A shared note",
        deliveryState: "shared",
      },
    });
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "create_shared_story_with_registered_uploads_v1",
      expect.objectContaining({
        p_story_id: "story-http-1",
        p_owner_id: state.ownerId,
        p_author_name: "Test Member",
        p_story_type: "note",
        p_content: "A shared note",
        p_attachments: [],
        p_brain_id: null,
      }),
    );
    expect(state.supabase.insert).not.toHaveBeenCalled();
  });

  it("asks the client to re-upload media when orphan cleanup has already claimed it", async () => {
    const { SupabaseError } = await import("../lib/supabase");
    state.supabase.rpc.mockRejectedValueOnce(
      new SupabaseError("upload unavailable", 400, JSON.stringify({ code: "23514" })),
    );
    const response = await publish({
      id: "story-http-1",
      type: "note",
      content: "A shared note",
      attachments: [],
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "STORY_MEDIA_UPLOAD_EXPIRED" });
  });

  it("returns a stable conflict for a reused Story ID with a different payload", async () => {
    const { SupabaseError } = await import("../lib/supabase");
    state.supabase.rpc.mockRejectedValueOnce(
      new SupabaseError("id conflict", 409, JSON.stringify({ code: "23505" })),
    );
    const response = await publish({
      id: "story-http-1",
      type: "note",
      content: "A shared note",
      attachments: [],
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "STORY_ID_CONFLICT" });
  });

  it("rejects media owned by a different mapped identity before calling the RPC", async () => {
    const response = await publish({
      id: "story-http-1",
      type: "media",
      content: "",
      attachments: [{
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        kind: "image",
        url: "00000000-0000-4000-8000-000000000099/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png",
      }],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "STORY_MEDIA_OWNERSHIP_REQUIRED" });
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });
});
