import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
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
    throw new Error("Could not determine API test server port");
  }
  baseUrl = "http://127.0.0.1:" + address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function request(path: string, init?: RequestInit) {
  const response = await fetch(baseUrl + "/api" + path, init);
  const body: unknown = await response.json().catch(() => null);
  return { response, body };
}

describe("central API release-gate wiring", () => {
  it("mounts weighted post voting but stops at the source-owned release gate", async () => {
    const { response, body } = await request("/posts/post-1/vote-state-v2");

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      error: "Feature unavailable",
      code: "FEATURE_DISABLED",
    });
  });

  it("keeps binary comment voting behind its independent source-owned interlock", async () => {
    const { response, body } = await request("/comments/comment-1/vote");

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      error: "Binary comment voting is not approved for release",
      code: "COMMENT_VOTING_DISABLED",
    });
  });

  it("keeps all pre-auth source-gated shared surfaces closed on the central router", async () => {
    const cases: Array<{ path: string; init?: RequestInit; error: string }> = [
      {
        path: "/posts",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "test" }),
        },
        error: "Shared posts are disabled",
      },
      { path: "/saved-posts", error: "Saved posts are disabled" },
      { path: "/notifications/circle", error: "Circle notifications are disabled" },
      {
        path: "/xp/events",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "post_created", idempotencyKey: "post-abc-123" }),
        },
        error: "XP and leaderboards are disabled",
      },
      { path: "/xp/leaderboard", error: "XP and leaderboards are disabled" },
      {
        path: "/phone/verification/request",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ phone: "+254712345678" }),
        },
        error: "Phone verification is disabled",
      },
      { path: "/profiles/00000000-0000-4000-8000-000000000001/fields", error: "Profile field visibility is disabled" },
      { path: "/me/blocks", error: "User blocking is disabled" },
      { path: "/me/export", error: "Account lifecycle operations are disabled" },
      {
        path: "/me",
        init: {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "DELETE MY ACCOUNT", requestId: "00000000-0000-4000-8000-000000000001" }),
        },
        error: "Account lifecycle operations are disabled",
      },
      {
        path: "/posts/post-1/field-audience",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fieldKey: "evidence", audience: "followers" }),
        },
        error: "Shared posts are disabled",
      },
      {
        path: "/communities/circle-1/notifications/preferences",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deliveryLevel: "muted" }),
        },
        error: "Shared Circles are disabled",
      },
      {
        path: "/communities/circle-1/live-rooms/00000000-0000-4000-8000-000000000001/join",
        init: { method: "POST" },
        error: "Shared Circles are disabled",
      },
      { path: "/posts/post-1/comments", error: "Shared comments are disabled" },
      { path: "/stories", error: "Shared Stories are disabled" },
      { path: "/communities", error: "Shared Circles are disabled" },
      { path: "/conversations", error: "Shared messaging is disabled" },
      { path: "/v1/habits", error: "Shared habits are disabled" },
      { path: "/discover/following", error: "Following is disabled" },
      {
        path: "/discover/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002", following: true }),
        },
        error: "Following is disabled",
      },
      { path: "/discover/by-topics", error: "Topic discovery is disabled" },
      {
        path: "/topics/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topicId: "general" }),
        },
        error: "Topic following is disabled",
      },
      { path: "/matches/daily", error: "Mutual matching is disabled" },
      {
        path: "/matches/geo",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lat: 0, lng: 0 }),
        },
        error: "Mutual matching is disabled",
      },
      {
        path: "/matches/activity",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hour: 12 }),
        },
        error: "Mutual matching is disabled",
      },
      {
        path: "/matches/handshake",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002" }),
        },
        error: "Mutual matching is disabled",
      },
    ];

    for (const testCase of cases) {
      const { response, body } = await request(testCase.path, testCase.init);
      expect(response.status, testCase.path).toBe(404);
      expect(response.headers.get("cache-control"), testCase.path).toContain("no-store");
      expect(body, testCase.path).toMatchObject({
        error: testCase.error,
        code: "FEATURE_DISABLED",
      });
    }

    const forYouFeed = await request("/feed");
    expect(forYouFeed.response.status).toBe(200);
    expect(forYouFeed.body).toMatchObject({ posts: [], hasMore: false, source: "degraded" });

    const followingFeed = await request("/feed?mode=following");
    expect(followingFeed.response.status).toBe(503);
    expect(followingFeed.body).toMatchObject({ code: "FOLLOW_BACKEND_UNAVAILABLE" });
  });

  it("keeps legacy kill-switches and untrusted telemetry sinks closed on the central router", async () => {
    const unavailable503 = [
      { path: "/feed/following-v2", method: "GET" },
      { path: "/brains", method: "POST" },
    ];
    for (const entry of unavailable503) {
      const { response } = await request(entry.path, { method: entry.method });
      expect(response.status, `${entry.method} ${entry.path}`).toBe(503);
      expect(response.headers.get("cache-control"), `${entry.method} ${entry.path}`).toContain("no-store");
    }

    const events = await request("/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: [] }),
    });
    expect(events.response.status).toBe(403);

    const clientErrors = await request("/client-errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "test" }),
    });
    expect(clientErrors.response.status).toBe(403);

    const tsrgStatus = await request("/tsrg/status");
    expect(tsrgStatus.response.status).toBe(200);
    expect(tsrgStatus.body).toMatchObject({ experimental_feed_available: false });

    const recommendations = await request("/recommendations/brains");
    expect(recommendations.response.status).toBe(200);
    expect(recommendations.body).toMatchObject({
      source: { currentMode: "disabled" },
      recommendations: [],
    });
  });

  it("fails closed with 401 before database access on auth-first gated endpoints", async () => {
    const authFirstPaths = [
      { path: "/feed/snapshots/candidates-v1", method: "POST" },
      { path: "/posts/post-1/react", method: "POST" },
      { path: "/moderation/posts/post-1/decision", method: "POST" },
      { path: "/feed-privacy", method: "PUT" },
      { path: "/mentors", method: "POST" },
      { path: "/brains/brain-1/sync-state", method: "GET" },
      { path: "/brains/brain-1/snapshot", method: "PUT" },
      { path: "/brains/shared", method: "GET" },
      { path: "/brains/brain-1/access-grants", method: "POST" },
      { path: "/topics", method: "POST" },
    ];

    for (const entry of authFirstPaths) {
      const { response } = await request(entry.path, {
        method: entry.method,
        headers: { "content-type": "application/json" },
        body: entry.method === "GET" ? undefined : "{}",
      });
      expect(response.status, `${entry.method} ${entry.path}`).toBe(401);
    }
  });
});
