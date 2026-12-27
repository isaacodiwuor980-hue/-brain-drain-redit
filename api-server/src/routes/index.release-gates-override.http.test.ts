import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({
  isConfigured: vi.fn(() => true),
  get: vi.fn(),
  getOne: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  deleteMatchingIds: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: {
    port: 3000,
    nodeEnv: "test",
    isProduction: false,
    logLevel: "silent",
    corsOrigins: [],
    frameAncestors: ["'self'"],
    bodyLimit: "256kb",
    trustProxy: "false",
    rateLimit: { windowMs: 60_000, max: 60 },
    redis: { url: "" },
    stories: { cleanupSecret: "test-only-cleanup-secret-with-at-least-32-bytes" },
    tsrg: { cursorSecret: "test-only-cursor-secret-with-at-least-32-bytes" },
    analytics: { disableSupabase: true, disableFileStorage: true, eventsFile: "" },
    supabase: {
      url: "https://release-gate.invalid",
      serviceRoleKey: "test-only-service-role-key",
      publishableKey: "test-only-publishable-key",
      analyticsTable: "analytics_events",
      timeoutMs: 2500,
      isConfigured: true,
      isAuthConfigured: true,
    },
    features: {
      postModerationEnabled: true,
      tsrgSnapshotCandidatesEnabled: true,
      sharedPostsEnabled: true,
      savedPostsEnabled: true,
      userBlocksEnabled: true,
      accountLifecycleEnabled: true,
      sharedCommentsEnabled: true,
      weightedAgreementEnabled: true,
      tsrgLiveEnabled: true,
      followingEnabled: true,
      sharedStoriesEnabled: true,
      sharedMessagingEnabled: true,
      sharedHabitsEnabled: true,
      sharedCommunitiesEnabled: true,
      sharedCircleInvitationsEnabled: true,
      sharedCircleEventsEnabled: true,
      sharedCircleModerationQueueEnabled: true,
      sharedCircleContentEnabled: true,
      sharedCirclePlatformEnabled: true,
      circleNotificationsEnabled: true,
      liveRoomsEnabled: true,
      phoneVerificationEnabled: true,
      xpLedgerEnabled: true,
      profileFieldVisibilityEnabled: true,
      mentorshipEnabled: true,
      brainCollaborationEnabled: true,
      brainSnapshotCasEnabled: true,
      mutualMatchEnabled: true,
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = {
      uid: "00000000-0000-4000-8000-000000000001",
      email: "mod@example.com",
      emailVerified: true,
      authTime: Math.floor(Date.now() / 1000),
    };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = {
      uid: "00000000-0000-4000-8000-000000000001",
      email: "mod@example.com",
      emailVerified: true,
      authTime: Math.floor(Date.now() / 1000),
    };
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn(async () => "00000000-0000-4000-8000-000000000001"),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.mappedUserId = "00000000-0000-4000-8000-000000000001";
    next();
  },
  mappedIdentity() {
    return (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.mappedUserId = "00000000-0000-4000-8000-000000000001";
      next();
    };
  },
}));

vi.mock("../middleware/recent-auth", () => ({
  requireRecentAuthentication(_req: express.Request, _res: express.Response, next: express.NextFunction) {
    next();
  },
}));

vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature(_name: string) {
    return (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();
  },
}));

import apiRouter from "./index";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", apiRouter);

  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine central override test server port");
  }
  baseUrl = "http://127.0.0.1:" + address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
  db.getOne.mockResolvedValue({ enabled: true });
});

describe("central root router source-owned release gates under simulated env + DB overrides", () => {
  it("blocks every source-gated surface through the real root apiRouter even when env and DB flags are true", async () => {
    const gated404Requests: Array<{ path: string; init?: RequestInit; expectedCode?: string }> = [
      { path: "/feed" },
      { path: "/feed?mode=following" },
      { path: "/feed?ranking=tsrg" },
      {
        path: "/feed/snapshots/candidates-v1",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ limit: 20 }),
        },
      },
      {
        path: "/posts",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "post-1", topicId: "general", content: "Hello", audience: "public" }),
        },
      },
      { path: "/saved-posts" },
      { path: "/notifications/circle" },
      {
        path: "/xp/events",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "post_created", idempotencyKey: "post-abc-123" }),
        },
      },
      { path: "/xp/leaderboard" },
      {
        path: "/phone/verification/request",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ phone: "+254712345678" }),
        },
      },
      { path: "/profiles/00000000-0000-4000-8000-000000000001/fields" },
      {
        path: "/saved-posts/post-1",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ saved: true }),
        },
      },
      { path: "/me/blocks" },
      {
        path: "/me/blocks",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002" }),
        },
      },
      { path: "/me/export" },
      {
        path: "/me",
        init: {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "DELETE MY ACCOUNT", requestId: "00000000-0000-4000-8000-000000000001" }),
        },
      },
      {
        path: "/posts/post-1/field-audience",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fieldKey: "evidence", audience: "followers" }),
        },
      },
      {
        path: "/communities/circle-1/notifications/preferences",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deliveryLevel: "muted" }),
        },
      },
      {
        path: "/communities/circle-1/live-rooms/00000000-0000-4000-8000-000000000001/join",
        init: { method: "POST" },
      },
      {
        path: "/posts/post-1/remove",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId: "00000000-0000-4000-8000-000000000001" }),
        },
      },
      { path: "/posts/post-1/vote-state-v2" },
      {
        path: "/posts/post-1/vote-state-v2",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            direction: "upvote",
            tier: "life",
            expectedRevision: 0,
            operationId: "00000000-0000-4000-8000-000000000001",
          }),
        },
      },
      {
        path: "/moderation/posts/post-1/decision",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            decision: "visible",
            reasonCode: "approved",
            requestId: "00000000-0000-4000-8000-000000000001",
          }),
        },
      },
      { path: "/comments/comment-1/vote", expectedCode: "COMMENT_VOTING_DISABLED" },
      {
        path: "/comments/comment-1/vote",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            direction: "upvote",
            expectedRevision: 0,
            operationId: "00000000-0000-4000-8000-000000000001",
          }),
        },
        expectedCode: "COMMENT_VOTING_DISABLED",
      },
      { path: "/posts/post-1/comments" },
      { path: "/stories" },
      {
        path: "/stories/media",
        init: { method: "POST", headers: { "content-type": "image/jpeg" } },
      },
      { path: "/communities" },
      {
        path: "/communities/circle-1/settings",
        init: {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Updated Circle" }),
        },
      },
      {
        path: "/communities/circle-1/invitations/preview",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "sample-token" }),
        },
      },
      { path: "/communities/circle-1/invitations" },
      { path: "/communities/circle-1/events" },
      {
        path: "/communities/circle-1/events",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Town Hall" }),
        },
      },
      { path: "/communities/circle-1/moderation-queue" },
      {
        path: "/communities/circle-1/moderation-queue/00000000-0000-4000-8000-000000000001/decision",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "dismissed" }),
        },
      },
      {
        path: "/communities/circle-1/enforcements",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ memberUsername: "member", enforcementType: "warning", reasonCode: "spam" }),
        },
      },
      {
        path: "/communities/circle-1/enforcements/00000000-0000-4000-8000-000000000001",
        init: { method: "DELETE" },
      },
      {
        path: "/communities/circle-1/enforcements/00000000-0000-4000-8000-000000000001/appeal",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ appealNote: "Please reconsider this action." }),
        },
      },
      {
        path: "/communities/circle-1/enforcements/00000000-0000-4000-8000-000000000001/appeal/resolve",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ outcome: "upheld" }),
        },
      },
      {
        path: "/communities/circle-1/reports",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ targetType: "post", targetId: "post-1", reasonCode: "spam" }),
        },
      },
      {
        path: "/communities/circle-1/admin-assist/rules",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ruleName: "Spam links", ruleKind: "max_links" }),
        },
      },
      {
        path: "/communities/circle-1/admin-assist/evaluate",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            rules: [],
            content: "hello",
            accountAgeDays: 1,
            profileComplete: false,
            recentActionsInWindow: 0,
          }),
        },
      },
      { path: "/communities/circle-1/rules" },
      {
        path: "/communities/circle-1/rules",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sortOrder: 1, title: "Be constructive" }),
        },
      },
      { path: "/communities/circle-1/media" },
      {
        path: "/communities/circle-1/media",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Doc" }),
        },
      },
      {
        path: "/communities/circle-1/media/00000000-0000-4000-8000-000000000001",
        init: { method: "DELETE" },
      },
      {
        path: "/communities/circle-1/scheduled-posts",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "Scheduled" }),
        },
      },
      {
        path: "/communities/circle-1/chat-channels",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "study-room", title: "Study Room" }),
        },
      },
      {
        path: "/communities/circle-1/chat-channels/00000000-0000-4000-8000-000000000001/join",
        init: { method: "POST" },
      },
      {
        path: "/communities/circle-1/chat-channels/00000000-0000-4000-8000-000000000001/messages",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", content: "Hello" }),
        },
      },
      { path: "/communities/circle-1/search?q=test" },
      {
        path: "/communities/circle-1/badges/evaluate",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ badgeKey: "rising_contributor" }),
        },
      },
      { path: "/conversations" },
      { path: "/v1/habits" },
      { path: "/discover/following" },
      {
        path: "/discover/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002", following: true }),
        },
      },
      { path: "/discover/by-topics" },
      {
        path: "/topics/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topicId: "general" }),
        },
      },
      { path: "/matches/daily" },
      {
        path: "/matches/geo",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lat: 0, lng: 0 }),
        },
      },
      {
        path: "/matches/activity",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hour: 12 }),
        },
      },
      {
        path: "/matches/handshake",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002" }),
        },
      },
      {
        path: "/feed-privacy",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        },
      },
      {
        path: "/mentors",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expertId: "00000000-0000-4000-8000-000000000002",
            operationId: "00000000-0000-4000-8000-000000000003",
          }),
        },
      },
      { path: "/brains/brain-1/sync-state" },
      {
        path: "/brains/brain-1/snapshot",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRevision: 0,
            operationId: "00000000-0000-4000-8000-000000000001",
            brain: { id: "brain-1", title: "Private" },
            nodes: [],
          }),
        },
      },
      { path: "/brains/shared" },
      {
        path: "/brains/brain-1/access-grants",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expertId: "00000000-0000-4000-8000-000000000002",
            permission: "view",
            operationId: "00000000-0000-4000-8000-000000000003",
          }),
        },
      },
    ];

    for (const reqSpec of gated404Requests) {
      const response = await fetch(`${baseUrl}/api${reqSpec.path}`, reqSpec.init);
      expect(response.status, `${reqSpec.init?.method ?? "GET"} ${reqSpec.path}`).toBe(404);
      expect(response.headers.get("cache-control"), reqSpec.path).toContain("no-store");
      expect(await response.json(), reqSpec.path).toMatchObject({
        code: reqSpec.expectedCode ?? "FEATURE_DISABLED",
      });
    }

    expect(db.get).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
    expect(db.deleteMatchingIds).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
