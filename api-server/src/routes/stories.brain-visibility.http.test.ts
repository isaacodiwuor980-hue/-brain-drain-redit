import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  featureEnabled: true,
  configured: true,
  failBrainLookup: false,
  stories: [] as Array<Record<string, unknown>>,
  brains: [] as Array<{ id: string; is_public: boolean }>,
  get: vi.fn(),
  getOne: vi.fn(),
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
    features: {
      get sharedStoriesEnabled() { return state.featureEnabled; },
    },
    supabase: { url: "https://supabase.invalid", serviceRoleKey: "test-service-role" },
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
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId =
      "00000000-0000-4000-8000-000000000001";
    next();
  },
  lookupMappedIdentity: vi.fn(async () => null),
}));

import router from "./stories";

let server: Server;
let baseUrl = "";

function story(id: string, brainId: string | null) {
  return {
    id,
    user_id: "00000000-0000-4000-8000-000000000001",
    author_name: "Synthetic Author",
    author_avatar: null,
    story_type: "note",
    content: `Story ${id}`,
    attachments: [],
    brain_id: brainId,
    created_at: "2026-12-05T10:00:00.000Z",
    expires_at: "2099-01-06T10:00:00.000Z",
    visibility: "public",
  };
}

beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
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
  state.featureEnabled = true;
  state.configured = true;
  state.failBrainLookup = false;
  state.stories = [];
  state.brains = [];
  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: true };
    return null;
  });
  state.get.mockImplementation(async (table: string) => {
    if (table === "stories") return state.stories;
    if (table === "brains") {
      if (state.failBrainLookup) throw new Error("synthetic Brain lookup outage");
      return state.brains;
    }
    return [];
  });
});

async function fetchStories() {
  const response = await fetch(`${baseUrl}/api/stories`);
  return { response, body: await response.json() as { stories?: Array<Record<string, unknown>> } };
}

describe("Story Brain visibility boundary", () => {
  it("returns only currently public Brain references without hiding the Stories", async () => {
    state.stories = [
      story("story-public-brain", "brain-public"),
      story("story-private-brain", "brain-private"),
      story("story-deleted-brain", "brain-deleted"),
      story("story-no-brain", null),
    ];
    state.brains = [
      { id: "brain-public", is_public: true },
      { id: "brain-private", is_public: false },
    ];

    const { response, body } = await fetchStories();

    expect(response.status).toBe(200);
    expect(body.stories).toHaveLength(4);
    expect(body.stories?.[0]).toHaveProperty("brainId", "brain-public");
    expect(body.stories?.[1]).not.toHaveProperty("brainId");
    expect(body.stories?.[2]).not.toHaveProperty("brainId");
    expect(body.stories?.[3]).not.toHaveProperty("brainId");
  });

  it("omits rows that do not prove public and unexpired visibility", async () => {
    state.stories = [
      story("story-valid", null),
      { ...story("story-private", null), visibility: "private" },
      { ...story("story-expired", null), expires_at: "2020-01-01T00:00:00.000Z" },
      { ...story("story-missing-visibility", null), visibility: undefined },
    ];
    const { response, body } = await fetchStories();
    expect(response.status).toBe(200);
    expect(body.stories?.map((story) => story.id)).toEqual(["story-valid"]);
  });

  it("fails closed on Brain lookup errors while keeping public Story content readable", async () => {
    state.stories = [story("story-lookup-failure", "brain-public")];
    state.failBrainLookup = true;

    const { response, body } = await fetchStories();

    expect(response.status).toBe(200);
    expect(body.stories).toHaveLength(1);
    expect(body.stories?.[0]).toMatchObject({ id: "story-lookup-failure", content: "Story story-lookup-failure" });
    expect(body.stories?.[0]).not.toHaveProperty("brainId");
  });
});
