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
  rpc: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      sharedCommentsEnabled: true,
      sharedStoriesEnabled: true,
      sharedPostsEnabled: true,
      sharedHabitsEnabled: true,
      sharedMessagingEnabled: true,
      sharedCommunitiesEnabled: true,
      followingEnabled: true,
      weightedAgreementEnabled: true,
    },
    supabase: {
      url: "https://release-gate.invalid",
      serviceRoleKey: "test-only-service-role-key",
    },
    stories: { cleanupSecret: "test-only-cleanup-secret-with-at-least-32-bytes" },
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
  requireAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) {
    next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) {
    next();
  },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn(),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.mappedUserId = "00000000-0000-4000-8000-000000000001";
    next();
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

import habitsRouter from "./habits";
import commentsRouter from "./comments";
import messagesRouter from "./messages";
import storiesRouter from "./stories";
import weightedVotesRouter from "./vote-state-v2";
import postsRouter from "./posts";
import communitiesRouter from "./communities";
import discoverRouter from "./discover";
import topicsRouter from "./topics";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/", habitsRouter);
  app.use("/", commentsRouter);
  app.use("/", messagesRouter);
  app.use("/", storiesRouter);
  app.use("/", weightedVotesRouter);
  app.use("/", postsRouter);
  app.use("/", communitiesRouter);
  app.use("/", discoverRouter);
  app.use("/", topicsRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No HTTP test port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
});

describe("source-owned shared-content release gates", () => {
  it("keeps owner-authorized erasure available while shared content remains disabled", async () => {
    const ownerId = "00000000-0000-4000-8000-000000000001";
    const objectId = "00000000-0000-4000-8000-000000000002";
    const mediaPath = `${ownerId}/${objectId}.jpg`;

    db.rpc.mockResolvedValueOnce({ queued: 1, paths: [mediaPath] });
    const mediaDelete = await fetch(`${baseUrl}/stories/media`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths: [mediaPath] }),
    });
    expect(mediaDelete.status).toBe(202);
    expect(mediaDelete.headers.get("cache-control")).toBe("no-store");
    expect(await mediaDelete.json()).toEqual({ queued: 1, deleted: 0 });
    expect(db.rpc).toHaveBeenLastCalledWith("queue_unpublished_story_media_delete_v1", {
      p_owner_id: ownerId,
      p_object_paths: [mediaPath],
    });

    db.rpc.mockResolvedValueOnce({ deleted: true, queuedMedia: 0 });
    const storyDelete = await fetch(`${baseUrl}/stories/story-1`, { method: "DELETE" });
    expect(storyDelete.status).toBe(200);
    expect(storyDelete.headers.get("cache-control")).toBe("no-store");
    expect(await storyDelete.json()).toEqual({ deleted: true, queuedMedia: 0 });
    expect(db.rpc).toHaveBeenLastCalledWith("delete_story_with_media_cleanup_v1", {
      p_story_id: "story-1",
      p_owner_id: ownerId,
    });

    db.rpc.mockResolvedValueOnce({ id: "comment-1", deleted: true });
    const commentDelete = await fetch(`${baseUrl}/comments/comment-1`, { method: "DELETE" });
    expect(commentDelete.status).toBe(200);
    expect(commentDelete.headers.get("cache-control")).toBe("no-store");
    expect(await commentDelete.json()).toEqual({ comment: { id: "comment-1", deleted: true } });
    expect(db.rpc).toHaveBeenLastCalledWith("delete_post_comment", {
      p_user_id: ownerId,
      p_comment_id: "comment-1",
    });

    db.rpc.mockResolvedValueOnce("left");
    const circleLeave = await fetch(`${baseUrl}/communities/circle-1/leave`, {
      method: "POST",
    });
    expect(circleLeave.status).toBe(200);
    expect(circleLeave.headers.get("cache-control")).toBe("no-store");
    expect(await circleLeave.json()).toEqual({
      communityId: "circle-1",
      left: true,
      source: "supabase",
    });
    expect(db.rpc).toHaveBeenLastCalledWith("leave_community_v1", {
      p_community_id: "circle-1",
      p_user_id: ownerId,
    });

    const targetUserId = "00000000-0000-4000-8000-000000000002";
    db.rpc.mockResolvedValueOnce({
      followerId: ownerId,
      followingId: targetUserId,
      isFollowing: false,
    });
    const unfollow = await fetch(`${baseUrl}/discover/follow`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: targetUserId, following: false }),
    });
    expect(unfollow.status).toBe(200);
    expect(unfollow.headers.get("cache-control")).toBe("no-store");
    expect(await unfollow.json()).toEqual({ userId: targetUserId, isFollowing: false });
    expect(db.rpc).toHaveBeenLastCalledWith("set_user_follow_v1", {
      p_follower_id: ownerId,
      p_following_id: targetUserId,
      p_follow: false,
    });

    expect(db.get).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
    expect(db.isConfigured).not.toHaveBeenCalled();
    db.get.mockResolvedValueOnce([]);
    const privateHabits = await fetch(`${baseUrl}/v1/habits/mine`);
    expect(privateHabits.status).toBe(200);
    expect(await privateHabits.json()).toEqual({ habits: [], source: "supabase" });
    expect(db.get).toHaveBeenCalledWith("habits", expect.objectContaining({
      filters: { author_id: "eq." + ownerId },
    }));

    db.rpc.mockResolvedValueOnce(true);
    const deleteHabit = await fetch(`${baseUrl}/v1/habits/habit-1`, { method: "DELETE" });
    expect(deleteHabit.status).toBe(204);
    expect(db.rpc).toHaveBeenLastCalledWith("delete_private_habit_v1", {
      p_habit_id: "habit-1",
      p_author_id: ownerId,
    });
    expect(db.rpc).toHaveBeenCalledTimes(6);
  });

  it("blocks every shared content surface even when environment and database flags are enabled", async () => {
    const requests: Array<{ path: string; init?: RequestInit; expectedError: string }> = [
      { path: "/v1/habits", expectedError: "Shared habits are disabled" },
      { path: "/v1/habits/search?q=read", expectedError: "Shared habits are disabled" },
      { path: "/v1/habits/habit-1", expectedError: "Shared habits are disabled" },
      {
        path: "/v1/habits",
        init: {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
            timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
          }),
        },
        expectedError: "Shared habits are disabled",
      },
      {
        path: "/posts",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "post-1", topicId: "general", content: "Test", audience: "public" }),
        },
        expectedError: "Shared posts are disabled",
      },
      { path: "/conversations", expectedError: "Shared messaging is disabled" },
      {
        path: "/conversations",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ recipientUsername: "recipient" }),
        },
        expectedError: "Shared messaging is disabled",
      },
      { path: "/communities", expectedError: "Shared Circles are disabled" },
      {
        path: "/communities",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Test Circle" }),
        },
        expectedError: "Shared Circles are disabled",
      },
      { path: "/discover/by-topics", expectedError: "Topic discovery is disabled" },
      {
        path: "/topics/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topicId: "legacy-topic" }),
        },
        expectedError: "Topic following is disabled",
      },
      { path: "/discover/following", expectedError: "Following is disabled" },
      {
        path: "/discover/follow",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "00000000-0000-4000-8000-000000000002", following: true }),
        },
        expectedError: "Following is disabled",
      },
      { path: "/posts/post-1/comments", expectedError: "Shared comments are disabled" },
      {
        path: "/posts/post-1/comments",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "comment-1", parentId: null, content: "Test" }),
        },
        expectedError: "Shared comments are disabled",
      },
      { path: "/stories", expectedError: "Shared Stories are disabled" },
      {
        path: "/stories",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: "story-1", content: "Test", attachments: [] }),
        },
        expectedError: "Shared Stories are disabled",
      },
      {
        path: "/stories/media",
        init: { method: "POST", headers: { "content-type": "image/jpeg" } },
        expectedError: "Shared Stories are disabled",
      },
      { path: "/posts/post-1/vote-state-v2", expectedError: "Feature unavailable" },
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
        expectedError: "Feature unavailable",
      },
    ];

    for (const request of requests) {
      const response = await fetch(`${baseUrl}${request.path}`, request.init);
      expect(response.status, request.path).toBe(404);
      expect(response.headers.get("cache-control"), request.path).toBe("no-store");
      expect(await response.json(), request.path).toMatchObject({
        error: request.expectedError,
        code: "FEATURE_DISABLED",
      });
    }

    expect(db.isConfigured).not.toHaveBeenCalled();
    expect(db.get).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("keeps binary comment voting behind its independent source-owned release interlock", async () => {
    const read = await fetch(`${baseUrl}/comments/comment-1/vote`);
    expect(read.status).toBe(404);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(await read.json()).toEqual({
      error: "Binary comment voting is not approved for release",
      code: "COMMENT_VOTING_DISABLED",
    });

    const write = await fetch(`${baseUrl}/comments/comment-1/vote`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        direction: "upvote",
        expectedRevision: 0,
        operationId: "00000000-0000-4000-8000-000000000001",
      }),
    });
    expect(write.status).toBe(404);
    expect(await write.json()).toMatchObject({ code: "COMMENT_VOTING_DISABLED" });

    expect(db.isConfigured).not.toHaveBeenCalled();
    expect(db.getOne).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
