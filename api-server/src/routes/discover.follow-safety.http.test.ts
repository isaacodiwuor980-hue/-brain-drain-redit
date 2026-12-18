import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ insert: vi.fn(), get: vi.fn(), isConfigured: vi.fn(() => true) }));
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    sharedPosts: false,
    sharedMessaging: false,
    sharedComments: false,
    sharedStories: false,
    sharedCircles: false,
    following: true,
    legacyTopicDiscovery: true,
    weightedVotes: false,
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error { constructor(public status: number, public body: unknown) { super("upstream"); } },
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: "non-uuid-auth-subject" };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (req.headers["x-test-unmapped"]) {
      res.status(403).json({ error: "Identity mapping required" });
      return;
    }
    req.mappedUserId = "00000000-0000-4000-8000-000000000001";
    next();
  },
}));

import router from "./discover";

let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
  db.get.mockResolvedValue([]);
});
async function get(path: string, unmapped = false) {
  return fetch(base + "/api" + path, { headers: unmapped ? { "x-test-unmapped": "1" } : {} });
}
async function follow() {
  return fetch(base + "/api/discover/follow", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002" }),
  });
}

describe("discovery identity and follow containment", () => {
  it("uses the mapped UUID for topic-overlap queries", async () => {
    const response = await get("/discover/by-topics");
    expect(response.status).toBe(200);
    expect(db.get).toHaveBeenCalledWith("topic_followers", expect.objectContaining({
      filters: { user_id: "eq.00000000-0000-4000-8000-000000000001" },
    }));
    expect(JSON.stringify(db.get.mock.calls)).not.toContain("non-uuid-auth-subject");
  });

  it("excludes opted-out accounts from topic-overlap recommendations", async () => {
    const targetId = "00000000-0000-4000-8000-000000000002";
    db.get.mockImplementation(async (table: string, options: { filters?: Record<string, string> }) => {
      if (table === "topic_followers" && options.filters?.user_id === "eq.00000000-0000-4000-8000-000000000001") {
        return [{ topic_id: "topic-1" }];
      }
      if (table === "topic_followers" && options.filters?.topic_id === 'in.("topic-1")') {
        return [{ user_id: targetId }];
      }
      if (table === "profiles") {
        return [{
          id: targetId,
          username: "discoverable_user",
          display_name: "Discoverable User",
          avatar_url: null,
          follower_count: 2,
        }];
      }
      return [];
    });

    const response = await get("/discover/by-topics");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      suggestions: [{ id: targetId, username: "discoverable_user" }],
      source: "supabase",
    });
    expect(db.get).toHaveBeenCalledWith("profiles", expect.objectContaining({
      filters: { id: 'in.("' + targetId + '")', is_discoverable: "eq.true" },
    }));
  });

  it("uses the mapped UUID for follower-count queries", async () => {
    db.get.mockResolvedValueOnce([{ follower_count: 4 }]);
    const response = await get("/discover/follower-count");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ followerCount: 4, source: "supabase" });
    expect(db.get).toHaveBeenCalledWith("profiles", expect.objectContaining({
      filters: { id: "eq.00000000-0000-4000-8000-000000000001" },
    }));
    expect(JSON.stringify(db.get.mock.calls)).not.toContain("non-uuid-auth-subject");
  });

  it("rejects unmapped users before running owner-scoped discovery reads", async () => {
    const response = await get("/discover/follower-count", true);
    expect(response.status).toBe(403);
    expect(db.get).not.toHaveBeenCalled();
  });

  it("keeps the new UUID follow API disabled by default", async () => {
    const response = await follow();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.get).not.toHaveBeenCalled();
  });

  it("filters public people search to accounts that opted into discoverability", async () => {
    db.get.mockResolvedValueOnce([{
      id: "00000000-0000-4000-8000-000000000002",
      username: "discoverable_user",
      display_name: "Discoverable User",
      avatar_url: null,
      follower_count: 2,
    }]);
    const response = await get("/discover/search-users?q=discoverable");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      results: [{ username: "discoverable_user" }],
      source: "supabase",
    });
    expect(db.get).toHaveBeenCalledWith("profiles", expect.objectContaining({
      filters: { username: "ilike.*discoverable*", is_discoverable: "eq.true" },
    }));
  });

  it("does not query storage when discovery is unconfigured", async () => {
    db.isConfigured.mockReturnValueOnce(false);
    const response = await get("/discover/by-topics");
    expect(response.status).toBe(503);
    expect(db.get).not.toHaveBeenCalled();
  });

  it("rejects malformed recommendation limits", async () => {
    const response = await get("/discover/by-topics?limit=200");
    expect(response.status).toBe(400);
    expect(db.get).not.toHaveBeenCalled();
  });
});
