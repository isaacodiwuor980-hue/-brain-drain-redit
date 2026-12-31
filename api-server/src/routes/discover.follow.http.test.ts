import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  followingEnabled: true,
  configured: true,
  featureEnabled: true,
  mappedUser: "00000000-0000-4000-8000-000000000001",
  rpc: vi.fn(),
  get: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedPosts: true,
    sharedComments: true,
    sharedStories: true,
    sharedCircles: true,
    following: true,
    weightedVotes: true,
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get followingEnabled() { return state.followingEnabled; } } },
}));

vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => state.configured, rpc: state.rpc, get: state.get },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.header("x-firebase-subject")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.auth = { uid: req.header("x-firebase-subject")! };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.mappedUser) {
      res.status(403).json({ error: "Identity mapping required" });
      return;
    }
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedUser;
    next();
  },
}));

vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature(name: string) {
    return (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (name !== "following_feed_v1" || !state.featureEnabled) {
        res.status(404).json({ error: "Feature unavailable" });
        return;
      }
      next();
    };
  },
}));

import router from "./discover";

const mappedUser = "00000000-0000-4000-8000-000000000001";
const targetUser = "00000000-0000-4000-8000-000000000002";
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
  state.followingEnabled = true;
  state.configured = true;
  state.featureEnabled = true;
  state.mappedUser = mappedUser;
  state.rpc.mockResolvedValue({ followerId: mappedUser, followingId: targetUser, isFollowing: true });
  state.get.mockImplementation(async (table: string, _options?: { filters?: Record<string, string> }) => {
    if (table === "user_follows") return [{ following_id: targetUser }];
    if (table === "profiles") return [{
      id: targetUser,
      username: "followed-person",
      display_name: "Followed Person",
      avatar_url: null,
      follower_count: 7,
    }];
    return [];
  });
});

async function request(headers: Record<string,string>, body: unknown) {
  return fetch(`${baseUrl}/api/discover/follow`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("UUID-native follow API", () => {
  it("escapes people-search wildcards and returns an explicit unavailable response", async () => {
    const response = await fetch(`${baseUrl}/api/discover/search-users?q=ab_%*`);
    expect(response.status).toBe(200);
    expect(state.get).toHaveBeenCalledWith("profiles", expect.objectContaining({
      filters: { username: "ilike.*ab\\_\\%\\**", is_discoverable: "eq.true" },
    }));

    state.configured = false;
    const unavailable = await fetch(`${baseUrl}/api/discover/search-users?q=alice`);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: "PEOPLE_SEARCH_UNAVAILABLE" });
  });

  it("requires both the deployment and database feature gates", async () => {
    state.followingEnabled = false;
    expect((await request({ "x-firebase-subject": "alice" }, { userId: targetUser })).status).toBe(404);
    state.followingEnabled = true;
    state.featureEnabled = false;
    expect((await request({ "x-firebase-subject": "alice" }, { userId: targetUser })).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires authentication and mapped Supabase identity", async () => {
    expect((await request({}, { userId: targetUser })).status).toBe(401);
    state.mappedUser = "";
    expect((await request({ "x-firebase-subject": "alice" }, { userId: targetUser })).status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("writes a desired-state follow with mapped caller identity", async () => {
    const response = await request({ "x-firebase-subject": "alice" }, { userId: targetUser });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: targetUser, isFollowing: true });
    expect(state.rpc).toHaveBeenCalledWith("set_user_follow_v1", {
      p_follower_id: mappedUser,
      p_following_id: targetUser,
      p_follow: true,
    });
  });

  it("requires both gates and a mapped identity for Following list reads", async () => {
    state.followingEnabled = false;
    const disabled = await fetch(`${baseUrl}/api/discover/following`, {
      headers: { "x-firebase-subject": "alice" },
    });
    expect(disabled.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();

    state.followingEnabled = true;
    state.featureEnabled = false;
    const dbDisabled = await fetch(`${baseUrl}/api/discover/following`, {
      headers: { "x-firebase-subject": "alice" },
    });
    expect(dbDisabled.status).toBe(404);
    expect(state.get).not.toHaveBeenCalled();

    state.featureEnabled = true;
    state.mappedUser = "";
    const unmapped = await fetch(`${baseUrl}/api/discover/following`, {
      headers: { "x-firebase-subject": "alice" },
    });
    expect(unmapped.status).toBe(403);
    expect(state.get).not.toHaveBeenCalled();
  });

  it("lists only accounts followed by the mapped caller", async () => {
    const response = await fetch(`${baseUrl}/api/discover/following`, {
      headers: { "x-firebase-subject": "alice" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      following: [{
        id: targetUser,
        username: "followed-person",
        displayName: "Followed Person",
        avatarUrl: null,
        followerCount: 7,
      }],
      source: "supabase",
    });
    expect(state.get).toHaveBeenNthCalledWith(1, "user_follows", expect.objectContaining({
      filters: { follower_id: `eq.${mappedUser}` },
      limit: 500,
    }));
  });

  it("allows relationship removal while both Following feature gates are disabled", async () => {
    state.followingEnabled = false;
    state.featureEnabled = false;
    state.rpc.mockResolvedValueOnce({
      followerId: mappedUser,
      followingId: targetUser,
      isFollowing: false,
    });

    const response = await request({ "x-firebase-subject": "alice" }, {
      userId: targetUser,
      following: false,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ userId: targetUser, isFollowing: false });
    expect(state.rpc).toHaveBeenCalledWith("set_user_follow_v1", {
      p_follower_id: mappedUser,
      p_following_id: targetUser,
      p_follow: false,
    });
    expect(state.get).not.toHaveBeenCalled();
  });

  it("supports desired-state unfollow through the same RPC", async () => {
    state.rpc.mockResolvedValueOnce({ followerId: mappedUser, followingId: targetUser, isFollowing: false });
    const response = await request({ "x-firebase-subject": "alice" }, {
      userId: targetUser,
      following: false,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ userId: targetUser, isFollowing: false });
    expect(state.rpc).toHaveBeenCalledWith("set_user_follow_v1", {
      p_follower_id: mappedUser,
      p_following_id: targetUser,
      p_follow: false,
    });
  });

  it("rejects invalid follow states and unknown body fields", async () => {
    expect((await request({ "x-firebase-subject": "alice" }, {
      userId: targetUser, following: "false",
    })).status).toBe(400);
    expect((await request({ "x-firebase-subject": "alice" }, {
      userId: targetUser, admin: true,
    })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed target IDs and never calls the database", async () => {
    expect((await request({ "x-firebase-subject": "alice" }, { userId: "alice" })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps an unavailable target without leaking database internals", async () => {
    const SupabaseError = (await import("../lib/supabase")).SupabaseError;
    state.rpc.mockRejectedValueOnce(new SupabaseError("missing", 400, JSON.stringify({ code: "P0002" })));
    const response = await request({ "x-firebase-subject": "alice" }, { userId: targetUser });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FOLLOW_TARGET_UNAVAILABLE" });
  });
});

describe("mutual followers API", () => {
  const get = (id: string) => fetch(`${baseUrl}/api/discover/mutuals/${id}`, { headers: { "x-firebase-subject": "alice" } });

  it("looks up only the signed-in viewer's connections", async () => {
    state.rpc.mockResolvedValue({ youFollow: true, followsYou: true, mutual: true, count: 0, people: [] });
    const response = await get(targetUser);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mutual: true, count: 0 });
    expect(state.rpc).toHaveBeenCalledWith("get_mutual_followers_v1", { p_viewer_id: mappedUser, p_target_id: targetUser, p_limit: 3 });
  });

  it("refuses bad targets and stays closed while a gate is off", async () => {
    expect((await get("not-a-uuid")).status).toBe(400);
    expect((await get(mappedUser)).status).toBe(400);
    state.featureEnabled = false;
    expect((await get(targetUser)).status).toBe(404);
    state.featureEnabled = true;
    state.followingEnabled = false;
    expect((await get(targetUser)).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
