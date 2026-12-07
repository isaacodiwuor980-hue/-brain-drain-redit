import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  tsrgEnabled: true,
  followingEnabled: true,
  databaseFlag: true,
  followingFlag: true,
  configured: true,
  mappedUser: "00000000-0000-4000-8000-000000000001",
  get: vi.fn(),
  getOne: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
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

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn(async () => state.mappedUser),
}));

import router from "./feed";

const mappedUid = "00000000-0000-4000-8000-000000000001";
const now = Date.parse("2026-12-04T12:00:00.000Z");

function post(id: string, createdMinutesAgo: number) {
  return {
    id,
    user_id: id === "older-supported"
      ? "00000000-0000-4000-8000-000000000099"
      : "00000000-0000-4000-8000-000000000098",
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
  state.followingEnabled = true;
  state.databaseFlag = true;
  state.followingFlag = true;
  state.configured = true;
  state.mappedUser = mappedUid;

  state.getOne.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "server_feature_flags") {
      return { enabled: options.filters?.name === "eq.following_feed_v1" ? state.followingFlag : state.databaseFlag };
    }
    return null;
  });

  state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
    if (table === "user_follows") return [{ following_id: posts[1].user_id }];
    if (table === "posts") {
      const requested = options.filters?.user_id;
      if (requested?.startsWith("in.(")) return posts.filter(row => requested.includes(row.user_id));
      return posts;
    }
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
    headers: auth ? { "x-supabase-subject": "synthetic-supabase-subject" } : {},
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

  it("keeps live ranking disabled even when both deployment flags are enabled", async () => {
    state.tsrgEnabled = true;
    state.databaseFlag = true;
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("chronological_fallback");
    expect((body.posts as Array<{ id: string }>).map(row => row.id))
      .toEqual(["recent-disagreed", "older-supported"]);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.get).not.toHaveBeenCalledWith("post_flag_state", expect.anything());
    expect(state.get).not.toHaveBeenCalledWith("topic_followers", expect.anything());
    expect(state.get).not.toHaveBeenCalledWith("reactions", expect.objectContaining({
      filters: expect.objectContaining({ reaction_type: "in.(upvote,downvote)" }),
    }));
  });

  it("does not query vote aggregates or moderation signals for a TSRG request", async () => {
    state.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
      if (table === "posts") return posts;
      if (table === "reactions" && options.filters?.reaction_type === "eq.repost") return [];
      throw new Error("TSRG aggregate query must remain unreachable");
    });
    const { response, body } = await request();
    expect(response.status).toBe(200);
    expect(body.ranking).toBe("chronological_fallback");
    expect(state.get).toHaveBeenCalledWith("posts", expect.anything());
    expect(state.get).toHaveBeenCalledWith("reactions", expect.objectContaining({
      filters: expect.objectContaining({ reaction_type: "eq.repost" }),
    }));
  });

  it("requires authentication for Following and does not query the graph for guests", async () => {
    const response = await fetch(`${baseUrl}/api/feed?mode=following&ranking=tsrg`);
    expect(response.status).toBe(401);
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("keeps Following disabled unless both server rollout gates are enabled", async () => {
    state.followingEnabled = false;
    const disabledByEnv = await fetch(`${baseUrl}/api/feed?mode=following`, {
      headers: { "x-supabase-subject": "synthetic-supabase-subject" },
    });
    expect(disabledByEnv.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();

    state.followingEnabled = true;
    state.followingFlag = false;
    const disabledByDatabase = await fetch(`${baseUrl}/api/feed?mode=following`, {
      headers: { "x-supabase-subject": "synthetic-supabase-subject" },
    });
    expect(disabledByDatabase.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();
  });

  it("requires a verified mapped account for Following", async () => {
    const unauthenticated = await fetch(`${baseUrl}/api/feed?mode=following`);
    expect(unauthenticated.status).toBe(401);
    const { lookupMappedIdentity } = await import("../middleware/identity-map");
    vi.mocked(lookupMappedIdentity).mockResolvedValueOnce(null);
    const unmapped = await fetch(`${baseUrl}/api/feed?mode=following`, {
      headers: { "x-supabase-subject": "synthetic-supabase-subject" },
    });
    expect(unmapped.status).toBe(403);
    expect(state.get).not.toHaveBeenCalledWith("user_follows", expect.anything());
  });

  it("serves only posts authored by UUIDs in the mapped user's follow graph", async () => {
    const response = await fetch(`${baseUrl}/api/feed?mode=following&limit=10`, {
      headers: { "x-supabase-subject": "synthetic-supabase-subject" },
    });
    const body = await response.json() as { posts: Array<{ id: string }>; source: string };
    expect(response.status).toBe(200);
    expect(body.source).toBe("following");
    expect(body.posts.map(row => row.id)).toEqual(["older-supported"]);
    expect(state.get).toHaveBeenCalledWith("user_follows", expect.objectContaining({
      filters: { follower_id: `eq.${mappedUid}` },
      limit: 501,
    }));
    expect(state.get).toHaveBeenCalledWith("posts", expect.objectContaining({
      filters: expect.objectContaining({ user_id: `in.("${posts[1].user_id}")` }),
    }));
  });

  it("fails closed instead of silently truncating a large follow graph", async () => {
    state.get.mockImplementation(async (table: string) => {
      if (table === "user_follows") return Array.from({ length: 501 }, (_, index) => ({
        following_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      }));
      return [];
    });
    const response = await fetch(`${baseUrl}/api/feed?mode=following`, {
      headers: { "x-supabase-subject": "synthetic-supabase-subject" },
    });
    expect(response.status).toBe(503);
  });
});
