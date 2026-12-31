import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  sourceModeration: true,
  sourceContent: true,
  sourcePlatform: true,
  serverModeration: true,
  serverContent: true,
  serverPlatform: true,
  dbEnabled: true,
  rpc: vi.fn(),
  getOne: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { sharedCircles: true },
}));
vi.mock("../lib/circle-release-gates", () => ({
  CIRCLE_RELEASE_GATES: {
    invitations: false,
    events: false,
    get moderationQueue() { return state.sourceModeration; },
    get communityContent() { return state.sourceContent; },
    get chatSearchBadges() { return state.sourcePlatform; },
  },
}));
vi.mock("../lib/config", () => ({
  config: {
    circleInvitations: { tokenSecret: "" },
    features: {
      sharedCommunitiesEnabled: true,
      get sharedCircleModerationQueueEnabled() { return state.serverModeration; },
      get sharedCircleContentEnabled() { return state.serverContent; },
      get sharedCirclePlatformEnabled() { return state.serverPlatform; },
    },
  },
}));
vi.mock("../lib/supabase", () => ({
  SupabaseError: class SupabaseError extends Error { body = ""; },
  supabase: { isConfigured: () => true, rpc: state.rpc, getOne: state.getOne },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Member" };
    next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.mappedId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature: () => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!state.dbEnabled) {
      res.status(404).json({ code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
}));

import circleModerationRouter from "./circle-moderation";
import circleContentRouter from "./circle-content";
import circlePlatformRouter from "./circle-platform";

let server: Server;
let baseUrl = "";
const reqId = "80000000-0000-4000-8000-000000000001";
const headers = { authorization: "Bearer test", "idempotency-key": reqId, "content-type": "application/json" };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", circleModerationRouter);
  app.use("/api", circleContentRouter);
  app.use("/api", circlePlatformRouter);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceModeration = true;
  state.sourceContent = true;
  state.sourcePlatform = true;
  state.serverModeration = true;
  state.serverContent = true;
  state.serverPlatform = true;
  state.dbEnabled = true;
});

describe("Circle parity routes (moderation, content, platform)", () => {
  it("fails closed when source or server gates are disabled", async () => {
    state.sourceModeration = false;
    state.serverContent = false;
    state.sourcePlatform = false;
    const modRes = await fetch(`${baseUrl}/api/communities/c1/moderation-queue`, { headers });
    const contentRes = await fetch(`${baseUrl}/api/communities/c1/rules`, { headers });
    const platRes = await fetch(`${baseUrl}/api/communities/c1/search?q=test`, { headers });
    expect([modRes.status, contentRes.status, platRes.status]).toEqual([404, 404, 404]);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("evaluates Admin Assist rules strictly as allow / review_only / hold_queue without auto-banning", async () => {
    const res = await fetch(`${baseUrl}/api/communities/c1/admin-assist/evaluate`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        rules: [{
          id: "r1",
          ruleName: "Link limit",
          ruleKind: "max_links",
          actionMode: "hold_queue",
          enabled: true,
          version: 1,
          threshold: { maxLinks: 0 },
        }],
        content: "Visit https://example.org",
        accountAgeDays: 10,
        profileComplete: true,
        recentActionsInWindow: 1,
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "hold_queue", source: "policy_evaluator_v1" });
  });

  it("rejects mismatched bucket/mediaKind and cross-circle storage paths before calling RPC", async () => {
    const res = await fetch(`${baseUrl}/api/communities/c1/media`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        mediaKind: "file",
        title: "Paper",
        storageBucket: "circle-files",
        storagePath: "c2/paper.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1200,
        sha256Hex: "a".repeat(64),
      }),
    });
    expect(res.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("maps 50-member Circle channel cap saturation to 409 CHANNEL_FULL and returns Circle search results", async () => {
    state.rpc.mockResolvedValueOnce("channel_full");
    const joinRes = await fetch(`${baseUrl}/api/communities/c1/chat-channels/${reqId}/join`, {
      method: "POST",
      headers,
    });
    expect(joinRes.status).toBe(409);
    expect(await joinRes.json()).toMatchObject({ code: "CHANNEL_FULL" });

    state.rpc.mockResolvedValueOnce([{
      item_id: "item-1",
      item_kind: "guide",
      title: "Study Guide",
      snippet: "Overview",
      created_at: "2026-12-24T00:00:00.000Z",
    }]);
    const searchRes = await fetch(`${baseUrl}/api/communities/c1/search?q=Study`, { headers });
    expect(searchRes.status).toBe(200);
    expect(await searchRes.json()).toMatchObject({
      communityId: "c1",
      results: [{ id: "item-1", kind: "guide", title: "Study Guide" }],
    });
  });
});
