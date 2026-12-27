import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const VIEWER = "00000000-0000-4000-8000-000000000001";
const ALLOWED_AUTHOR = "00000000-0000-4000-8000-000000000002";
const BLOCKED_AUTHOR = "00000000-0000-4000-8000-000000000003";
const BLOCKING_AUTHOR = "00000000-0000-4000-8000-000000000004";

const state = vi.hoisted(() => ({
  authUid: "00000000-0000-4000-8000-000000000001" as string | null,
  blockError: false,
  blocks: [] as Array<{ blocker_id: string; blocked_id: string }>,
  stories: [] as Array<Record<string, unknown>>,
  get: vi.fn(),
  getOne: vi.fn(),
  signedCalls: [] as string[][],
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedStories: true,
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      sharedStoriesEnabled: true,
    },
    supabase: {
      url: "https://supabase.invalid",
      serviceRoleKey: "test-service-role",
    },
    stories: {
      cleanupSecret: "test-cleanup-secret",
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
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
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) {
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (state.authUid) {
      req.auth = { uid: state.authUid };
    }
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (state.authUid) {
      (req as express.Request & { mappedUserId?: string }).mappedUserId = state.authUid;
    }
    next();
  },
  lookupMappedIdentity: vi.fn(async (uid: string) => uid),
}));

import router from "./stories";

let server: Server;
let baseUrl = "";
const originalFetch = globalThis.fetch;

function story(id: string, userId: string, attachmentPath?: string) {
  return {
    id,
    user_id: userId,
    author_name: `Author ${id}`,
    author_avatar: null,
    story_type: attachmentPath ? "media" : "note",
    content: `Story ${id}`,
    attachments: attachmentPath
      ? [{
          id: "11111111-1111-4111-8111-111111111111",
          kind: "image",
          url: attachmentPath,
        }]
      : [],
    brain_id: null,
    created_at: new Date(Date.now() - 3_600_000).toISOString(),
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    visibility: "public",
  };
}

beforeAll(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (target.startsWith("https://supabase.invalid/storage/v1/object/sign/")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] };
      const paths = body.paths ?? [];
      state.signedCalls.push(paths);
      return new Response(
        JSON.stringify(paths.map((path) => ({ path, signedURL: `https://signed.invalid/${path}` }))),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  state.authUid = VIEWER;
  state.blockError = false;
  state.blocks = [];
  state.stories = [];
  state.signedCalls = [];

  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: true };
    return null;
  });
  state.get.mockImplementation(async (table: string) => {
    if (table === "stories") return state.stories;
    if (table === "user_blocks") {
      if (state.blockError) throw new Error("user_blocks unreachable");
      return state.blocks;
    }
    if (table === "story_views") return [];
    return [];
  });
});

describe("Story bilateral block authorization", () => {
  it("excludes stories from blocked and blocking authors before signing private media URLs", async () => {
    const allowedMedia = `${ALLOWED_AUTHOR}/11111111-1111-4111-8111-111111111112.png`;
    const blockedMedia = `${BLOCKED_AUTHOR}/11111111-1111-4111-8111-111111111113.png`;
    const blockingMedia = `${BLOCKING_AUTHOR}/11111111-1111-4111-8111-111111111114.png`;

    state.stories = [
      story("story-allowed", ALLOWED_AUTHOR, allowedMedia),
      story("story-viewer-blocked", BLOCKED_AUTHOR, blockedMedia),
      story("story-blocked-viewer", BLOCKING_AUTHOR, blockingMedia),
    ];
    state.blocks = [
      { blocker_id: VIEWER, blocked_id: BLOCKED_AUTHOR },
      { blocker_id: BLOCKING_AUTHOR, blocked_id: VIEWER },
    ];

    const response = await fetch(`${baseUrl}/api/stories`, {
      headers: { authorization: "Bearer test" },
    });
    const body = await response.json() as { stories: Array<{ id: string }> };

    expect(response.status).toBe(200);
    expect(body.stories.map((item) => item.id)).toEqual(["story-allowed"]);
    expect(state.signedCalls).toEqual([[allowedMedia]]);
  });

  it("fails closed with 503 when block enforcement cannot be verified for an authenticated viewer", async () => {
    state.stories = [story("story-allowed", ALLOWED_AUTHOR)];
    state.blockError = true;

    const response = await fetch(`${baseUrl}/api/stories`, {
      headers: { authorization: "Bearer test" },
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "STORIES_SERVICE_UNAVAILABLE" });
    expect(state.signedCalls).toEqual([]);
  });
});
