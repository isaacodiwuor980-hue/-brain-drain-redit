import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * Gated Circle settings endpoint. The gate itself is frozen off in production
 * (`content-release-gates.ts`), so these tests are the only place the write path
 * is exercised end to end: gate refusal, body validation against the shared
 * curated taxonomy, stewardship refusal from the RPC, and the success mapping.
 */

const state = vi.hoisted(() => ({
  enabled: true,
  dbFlagEnabled: true,
  rpc: vi.fn(),
  get: vi.fn(),
  getOne: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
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
  config: {
    features: {
      get sharedCommunitiesEnabled() {
        return state.enabled;
      },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, rpc: state.rpc, get: state.get, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Creator" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Circle Creator" };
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
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature:
    () => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!state.dbFlagEnabled) {
        res.status(404).json({ code: "FEATURE_DISABLED" });
        return;
      }
      next();
    },
}));

import router from "./communities";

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
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});
beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.dbFlagEnabled = true;
});

const circleRow = (overrides: Record<string, unknown> = {}) => ({
  id: "circle-1",
  name: "Renamed Circle",
  description: "Fresh description",
  image: null,
  icon: null,
  member_count: 12,
  weekly_goal: null,
  created_at: "2026-12-05T07:00:00.000Z",
  created_by: state.mappedId,
  privacy: "restricted",
  category: null,
  tags: ["coding", "research"],
  language: null,
  location: null,
  allow_mature: false,
  cover_image: null,
  charter_mission: null,
  charter_scope: null,
  is_active: true,
  ...overrides,
});
const stewardRow = {
  community_id: "circle-1",
  user_id: state.mappedId,
  role: "steward",
  membership_status: "active" as const,
  joined_at: "2026-12-05T07:00:00.000Z",
};

const patchSettings = (body: unknown) =>
  fetch(`${baseUrl}/api/communities/circle-1/settings`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
    body: JSON.stringify(body),
  });

describe("PATCH /api/communities/:id/settings", () => {
  it("stays behind the shared Circles gate", async () => {
    state.enabled = false;
    const response = await patchSettings({ name: "Anything" });
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("FEATURE_DISABLED");
    expect(state.rpc).not.toHaveBeenCalled();

    state.enabled = true;
    state.dbFlagEnabled = false;
    const dbGated = await patchSettings({ name: "Anything" });
    expect(dbGated.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("gates invite-only privacy when disabled and rejects empty, oversized and unknown-tag payloads", async () => {
    const privateResponse = await patchSettings({ privacy: "private" });
    expect(privateResponse.status).toBe(404);
    expect((await privateResponse.json()).code).toBe("FEATURE_DISABLED");

    for (const body of [
      {},
      { name: "ab" },
      { tags: ["coding", "research", "art"] },
      { tags: ["not-a-real-tag"] },
      { tags: ["coding", "coding"] },
      { createdBy: "attacker" },
    ]) {
      const response = await patchSettings(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("refuses when the caller is not the steward", async () => {
    state.rpc.mockResolvedValueOnce(false);
    const response = await patchSettings({ name: "Hijacked" });
    expect(response.status).toBe(403);
    expect(state.rpc).toHaveBeenCalledWith(
      "update_community_admin_v1",
      expect.objectContaining({
        p_community_id: "circle-1",
        p_actor_id: state.mappedId,
        p_name: "Hijacked",
        p_description: null,
        p_tags: null,
        p_privacy: null,
      }),
    );
  });

  it("sends only the supplied fields and returns the mapped Circle", async () => {
    state.rpc.mockResolvedValueOnce(true);
    state.getOne.mockImplementation(async (table: string) =>
      table === "communities" ? circleRow() : stewardRow,
    );
    const response = await patchSettings({
      tags: ["coding"],
      privacy: "restricted",
      name: "  Renamed Circle  ",
    });
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("update_community_admin_v1", {
      p_community_id: "circle-1",
      p_actor_id: state.mappedId,
      p_name: "Renamed Circle",
      p_description: null,
      p_tags: ["coding"],
      p_privacy: "restricted",
    });
    const body = await response.json();
    expect(body.source).toBe("supabase");
    expect(body.community).toMatchObject({
      id: "circle-1",
      name: "Renamed Circle",
      privacy: "restricted",
      tags: ["coding", "research"],
      role: "steward",
      joinStatus: "member",
    });
  });

  it("reports an unavailable service instead of a silent success", async () => {
    state.rpc.mockRejectedValueOnce(new Error("boom"));
    const response = await patchSettings({ name: "Renamed Circle" });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("CIRCLES_UNAVAILABLE");
  });
});

describe("POST /api/communities tag validation", () => {
  const create = (body: unknown) =>
    fetch(`${baseUrl}/api/communities`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify(body),
    });

  it("accepts at most two curated tags", async () => {
    const tooMany = await create({
      name: "Learning",
      description: "",
      tags: ["coding", "research", "art"],
    });
    expect(tooMany.status).toBe(400);
    const unknown = await create({ name: "Learning", description: "", tags: ["freeform"] });
    expect(unknown.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("creates the Circle with the curated tags that were sent", async () => {
    state.rpc.mockResolvedValueOnce({ id: "circle-1" });
    state.getOne.mockImplementation(async (table: string) =>
      table === "communities" ? circleRow({ tags: ["coding", "research"] }) : stewardRow,
    );
    const response = await create({
      name: "Learning",
      description: "Shared knowledge",
      tags: ["coding", "research"],
    });
    expect(response.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith(
      "create_community_v1",
      expect.objectContaining({
        p_tags: ["coding", "research"],
      }),
    );
  });
});
