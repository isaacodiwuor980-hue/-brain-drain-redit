import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  tsrgEnabled: true,
  databaseFlag: true,
  configured: true,
  mappedUser: "00000000-0000-4000-8000-000000000001",
  get: vi.fn(),
  getOne: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get tsrgLiveEnabled() { return state.tsrgEnabled; },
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
    const subject = req.header("x-firebase-subject");
    if (subject) req.auth = { uid: subject };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn(async () => state.mappedUser),
}));

import router from "./feed";

const mappedUid = "00000000-0000-4000-8000-000000000001";
const voterA = "00000000-0000-4000-8000-000000000011";
const voterB = "00000000-0000-4000-8000-000000000012";
const now = Date.parse("2026-12-04T12:00:00.000Z");

function post(id: string, createdMinutesAgo: number) {
  return {
    id,
    user_id: "00000000-0000-4000-8000-000000000099",
    topic_id: "topic-a",
    content: id,
    tags: [],
    post_type: "post",
    event: null,
    media_urls: [],
    brain_id: null,
    repost_count: 0,
    created_at: new Date(now - createdMinutesAgo * 60_000).toISOString(),
    comment_count: 0,
    topic: { name: "Topic A" },
    author: { display_name: "Author", avatar_url: null },
  };
}

const posts = [
  post("recent-disagreed", 1),
  post("older-supported", 5),
];

function votes() {
  return [
    { target_id: "older-supported", user_id: voterA, reaction_type: "upvote", tier: "life" },
    { target_id: "older-supported", user_id: voterB, reaction_type: "upvote", tier: "house" },
    { target_id: "recent-disagreed", user_id: "00000000-0000-4000-8000-000000000013", reaction_type: "downvote", tier: "life" },
    { target_id: "recent-disagreed", user_id: "00000000-0000-4000-8000-000000000014", reaction_type: "downvote", tier: "house" },
  ];
}

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use("/api", router);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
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
  state.tsrgEnabled = true;
  state.databaseFlag = true;
  state.configured = true;
  state.mappedUser = mappedUid;

  state.getOne.mockImplementation(async (table: string) => {
    if (table === "server_feature_flags") return { enabled: state.databaseFlag };
    return null;
  });

  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "posts") return posts;
    if (table === "reactions") {
      if (options.filters?.reaction_type === "eq.repost") return [];
      return votes();
    }
    if (table === "post_flag_state") return [];
    if (table === "topic_followers") return [{ topic_id: "topic-a" }];
    return [];
  });
});

async function request(ranking = "tsrg", auth = true) {
  const response = await fetch(`${baseUrl}/api/feed?ranking=${ranking}&limit=10`, {
    headers: auth ? { "x-firebase-subject": "synthetic-firebase-subject" } : {},
  });
  return { response, body: await response.json() as Record<string, unknown> };
}

describe("TSRG live feed integration (mocked Supabase HTTP boundary)", () => {
  it("uses the safe chronological feed when the deployment gate is off", async () => {
    state.tsrgEnabled = false;
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("chronological_fallback");
    expect((body.posts as Array<{ id: string }>).map(row => row.id))
      .toEqual(["recent-disagreed", "older-supported"]);
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("uses chronological fallback when the database gate is disabled", async () => {
    state.databaseFlag = false;
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("chronological_fallback");
    expect((body.posts as Array<{ id: string }>).map(row => row.id))
      .toEqual(["recent-disagreed", "older-supported"]);
  });

  it("ranks with explicit server-side votes and keeps private aggregates out of the payload", async () => {
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("tsrg_live_v1");
    expect((body.posts as Array<{ id: string }>).map(row => row.id))
      .toEqual(["older-supported", "recent-disagreed"]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(voterA);
    expect(serialized).not.toContain(voterB);
    expect(serialized).not.toContain("rankingScore");
    expect(serialized).not.toContain("explicitVoteCount");
    expect(state.get).toHaveBeenCalledWith("reactions", expect.objectContaining({
      filters: expect.objectContaining({
        reaction_tier_source: "eq.explicit_choice",
      }),
      limit: 999,
    }));
  });

  it("does not personalize by guessed Firebase subject when no mapping exists", async () => {
    const { lookupMappedIdentity } = await import("../middleware/identity-map");
    vi.mocked(lookupMappedIdentity).mockResolvedValueOnce(null);
    const { response, body } = await request("tsrg", true);
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("tsrg_live_v1");
    expect(state.get).not.toHaveBeenCalledWith("topic_followers", expect.anything());
  });

  it("falls back chronologically if moderation state cannot be read", async () => {
    state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
      if (table === "posts") return posts;
      if (table === "reactions") return options.filters?.reaction_type === "eq.repost" ? [] : votes();
      if (table === "post_flag_state") throw new Error("synthetic private moderation error");
      if (table === "topic_followers") return [];
      return [];
    });
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("chronological_fallback");
    expect((body.posts as Array<{ id: string }>).map(row => row.id))
      .toEqual(["recent-disagreed", "older-supported"]);
  });

  it("does not request TSRG for following mode", async () => {
    const response = await fetch(`${baseUrl}/api/feed?mode=following&ranking=tsrg`);
    expect(response.status).toBe(503);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.get).not.toHaveBeenCalled();
  });
});
