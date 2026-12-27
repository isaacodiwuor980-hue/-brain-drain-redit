import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  config: {
    stories: { cleanupSecret: "test-cleanup-secret-with-at-least-32-bytes" },
    supabase: {
      url: "https://staging.example.supabase.co",
      serviceRoleKey: "server-only-test-key",
    },
    features: { sharedStoriesEnabled: false },
  },
  cleanupJobs: [] as Array<{
    job_id: string;
    story_id: string;
    owner_id: string;
    object_path: string;
    attempts: number;
    claim_token: string;
  }>,
  supabase: {
    isConfigured: vi.fn(() => true),
    get: vi.fn(),
    getOne: vi.fn(),
    rpc: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("../lib/config", () => ({ config: state.config }));
vi.mock("../lib/supabase", () => ({ supabase: state.supabase, SupabaseError: class extends Error {
  constructor(message: string, public status: number, public body?: unknown) { super(message); }
} }));

import router from "./stories";

// Keep the real client fetch for the HTTP request into Express. The route's
// global fetch remains mockable for outbound Supabase Storage requests.
const request = globalThis.fetch.bind(globalThis);
const ownerId = "00000000-0000-4000-8000-000000000001";
const jobId = "00000000-0000-4000-8000-000000000002";
const objectId = "00000000-0000-4000-8000-000000000003";
const claimToken = "00000000-0000-4000-8000-000000000004";
const objectPath = `${ownerId}/${objectId}.jpg`;
let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No HTTP test port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.config.stories.cleanupSecret = "test-cleanup-secret-with-at-least-32-bytes";
  state.supabase.isConfigured.mockReturnValue(true);
  state.cleanupJobs = [{
    job_id: jobId,
    story_id: "expired-story",
    owner_id: ownerId,
    object_path: objectPath,
    attempts: 0,
    claim_token: claimToken,
  }];
  state.supabase.rpc.mockImplementation(async (name: string) => {
    if (name === "enqueue_expired_story_media_cleanup_v1") {
      return { processed: 1, deletedStories: 1, queuedMedia: 1, skippedInvalidStories: 0, hasMore: false };
    }
    if (name === "enqueue_orphan_story_media_cleanup_v1") {
      return { queuedMedia: 0, attachedUploadsCleared: 0, skippedInvalidUploads: 0, hasMore: false };
    }
    if (name === "claim_story_media_cleanup_jobs_v1") {
      return { jobs: state.cleanupJobs, hasMore: false };
    }
    return true;
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 200 })));
});

afterEach(() => vi.unstubAllGlobals());

async function invoke(secret = "test-cleanup-secret-with-at-least-32-bytes") {
  return request(`${base}/api/internal/stories/cleanup`, {
    method: "POST",
    headers: { "x-story-cleanup-secret": secret },
  });
}

describe("durable Story cleanup endpoint", () => {
  it("requires the timing-safe scheduler secret and does not claim jobs when unauthorized", async () => {
    const response = await invoke("wrong-secret");
    expect(response.status).toBe(401);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("claims expired stories, deletes validated storage objects and completes the matching lease", async () => {
    const response = await invoke();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      processed: 1,
      deletedStories: 1,
      queuedMedia: 1,
      queuedOrphanMedia: 0,
      deletedMedia: 1,
      failedMedia: 0,
      completedJobs: 1,
      skippedInvalidStories: 0,
      hasMore: false,
    });

    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "enqueue_expired_story_media_cleanup_v1",
      expect.objectContaining({ p_limit: 100 }),
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "enqueue_orphan_story_media_cleanup_v1",
      expect.objectContaining({ p_min_age_seconds: 86_400, p_limit: 100 }),
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "claim_story_media_cleanup_jobs_v1",
      expect.objectContaining({ p_limit: 100 }),
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "complete_story_media_cleanup_job_v1",
      { p_job_id: jobId, p_claim_token: claimToken },
    );
    const fetchMock = vi.mocked(fetch);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/storage/v1/object/stories-media"),
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ Authorization: "Bearer server-only-test-key" }),
        body: JSON.stringify({ prefixes: [objectPath] }),
      }),
    );
  });

  it("batches valid leased objects while isolating an invalid path in the same claim", async () => {
    const secondOwnerId = "00000000-0000-4000-8000-000000000005";
    const secondObjectId = "00000000-0000-4000-8000-000000000006";
    const secondClaimToken = "00000000-0000-4000-8000-000000000007";
    const secondPath = `${secondOwnerId}/${secondObjectId}.png`;
    state.cleanupJobs.push(
      {
        job_id: "00000000-0000-4000-8000-000000000008",
        story_id: "expired-story-2",
        owner_id: secondOwnerId,
        object_path: secondPath,
        attempts: 0,
        claim_token: secondClaimToken,
      },
      {
        job_id: "00000000-0000-4000-8000-000000000009",
        story_id: "legacy-invalid-path",
        owner_id: secondOwnerId,
        object_path: `${ownerId}/31234567-89ab-cdef-0123-456789abcdef.jpg`,
        attempts: 0,
        claim_token: "00000000-0000-4000-8000-000000000010",
      },
    );

    const response = await invoke();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      claimedJobs: 3,
      completedJobs: 2,
      deletedMedia: 2,
      failedMedia: 1,
    });

    const fetchMock = vi.mocked(fetch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/storage/v1/object/stories-media"),
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ prefixes: [objectPath, secondPath] }),
      }),
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "complete_story_media_cleanup_job_v1",
      { p_job_id: jobId, p_claim_token: claimToken },
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "complete_story_media_cleanup_job_v1",
      { p_job_id: "00000000-0000-4000-8000-000000000008", p_claim_token: secondClaimToken },
    );
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "fail_story_media_cleanup_job_v1",
      {
        p_job_id: "00000000-0000-4000-8000-000000000009",
        p_claim_token: "00000000-0000-4000-8000-000000000010",
        p_error_code: "INVALID_OBJECT_PATH",
      },
    );
  });

  it("retains a retryable leased job when Storage deletion fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("storage unavailable", { status: 503 })));
    const response = await invoke();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      deletedMedia: 0,
      failedMedia: 1,
      completedJobs: 0,
      deletedStories: 1,
    });
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "fail_story_media_cleanup_job_v1",
      { p_job_id: jobId, p_claim_token: claimToken, p_error_code: "STORAGE_DELETE_FAILED" },
    );
    expect(state.supabase.rpc).not.toHaveBeenCalledWith(
      "complete_story_media_cleanup_job_v1",
      expect.anything(),
    );
  });

  it("does not send a malformed stored path to Storage and releases its lease for retry", async () => {
    state.cleanupJobs = [{
      job_id: jobId,
      story_id: "legacy-story",
      owner_id: ownerId,
      object_path: "other-user/private.jpg",
      attempts: 0,
      claim_token: claimToken,
    }];
    const response = await invoke();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deletedMedia: 0, failedMedia: 1 });
    expect(fetch).not.toHaveBeenCalled();
    expect(state.supabase.rpc).toHaveBeenCalledWith(
      "fail_story_media_cleanup_job_v1",
      { p_job_id: jobId, p_claim_token: claimToken, p_error_code: "INVALID_OBJECT_PATH" },
    );
  });

  it("fails closed when the scheduler secret is missing or shorter than 32 bytes", async () => {
    state.config.stories.cleanupSecret = "";
    const missing = await invoke();
    expect(missing.status).toBe(503);
    expect(await missing.json()).toMatchObject({ code: "STORY_CLEANUP_NOT_CONFIGURED" });

    state.config.stories.cleanupSecret = "short-secret";
    const short = await invoke("short-secret");
    expect(short.status).toBe(503);
    expect(await short.json()).toMatchObject({ code: "STORY_CLEANUP_NOT_CONFIGURED" });

    expect(state.supabase.rpc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
