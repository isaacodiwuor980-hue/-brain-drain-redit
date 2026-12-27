import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { signTsrgSnapshotCursor, verifyTsrgSnapshotCursor } from "../lib/tsrg-snapshot-cursor";

const state = vi.hoisted(() => ({
  sourceGate: false,
  runtimeGate: false,
  configured: true,
  cursorSecret: "test-only-cursor-secret-with-at-least-thirty-two-bytes",
  auth: { uid: "00000000-0000-4000-8000-000000000001" as string } as { uid: string } | null,
  rpc: vi.fn(),
  getOne: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get tsrgCandidateSnapshots() { return state.sourceGate; },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get tsrgSnapshotCandidatesEnabled() { return state.runtimeGate; },
    },
    tsrg: {
      get cursorSecret() { return state.cursorSecret; },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    rpc: state.rpc,
    getOne: state.getOne,
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.auth = { uid: state.auth.uid };
    next();
  },
}));

const { default: router } = await import("./feed-snapshots");

let server: Server;
let baseUrl = "";
const VIEWER = "00000000-0000-4000-8000-000000000001";
const OTHER_VIEWER = "00000000-0000-4000-8000-000000000002";
const SNAPSHOT = "10000000-0000-4000-8000-000000000001";
const IDEMPOTENCY_KEY = "20000000-0000-4000-8000-000000000001";
const expiresAt = () => new Date(Date.now() + 8 * 60_000).toISOString();

function page(overrides: Record<string, unknown> = {}) {
  return {
    snapshotId: SNAPSHOT,
    expiresAt: expiresAt(),
    items: [
      {
        position: 0,
        bucket: "top",
        id: "post-1",
        userId: "30000000-0000-4000-8000-000000000001",
        topicId: "topic-tsrg-example",
        content: "Synthetic post one",
        tags: ["test"],
        postType: "post",
        event: null,
        mediaUrls: null,
        brainId: "brain-tsrg-example",
        repostCount: 0,
        createdAt: new Date().toISOString(),
        commentCount: 0,
        topicName: "Test topic",
        authorDisplayName: "Synthetic author",
        authorAvatarUrl: null,
      },
      {
        position: 1,
        bucket: "top",
        id: "post-2",
        userId: "30000000-0000-4000-8000-000000000002",
        topicId: "topic-tsrg-example",
        content: "Synthetic post two",
        tags: ["test"],
        postType: "post",
        event: null,
        mediaUrls: null,
        brainId: null,
        repostCount: 0,
        createdAt: new Date().toISOString(),
        commentCount: 0,
        topicName: "Test topic",
        authorDisplayName: "Synthetic author",
        authorAvatarUrl: null,
      },
    ],
    nextPosition: 1,
    hasMore: true,
    ...overrides,
  };
}
async function request(body: unknown = {}, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}/api/feed/snapshots/candidates-v1`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer synthetic-supabase-session",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function enableFeature() {
  state.sourceGate = true;
  state.runtimeGate = true;
  state.getOne.mockResolvedValue({ enabled: true });
}

function mockInitialSnapshot() {
  state.rpc.mockImplementation(async (name: string) => {
    if (name === "find_tsrg_feed_snapshot_v1") return null;
    if (name === "get_tsrg_feed_candidates_v1") {
      return [{ id: "post-1" }, { id: "post-2" }];
    }
    if (name === "create_tsrg_feed_snapshot_v1") return SNAPSHOT;
    if (name === "read_tsrg_feed_snapshot_page_v1") return page();
    throw new Error(`Unexpected RPC: ${name}`);
  });
}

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
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceGate = false;
  state.runtimeGate = false;
  state.configured = true;
  state.cursorSecret = "test-only-cursor-secret-with-at-least-thirty-two-bytes";
  state.auth = { uid: VIEWER };
  state.rpc.mockReset();
  state.getOne.mockReset();
  state.getOne.mockResolvedValue({ enabled: false });
});

describe("persisted TSRG candidate snapshot transport", () => {
  it("fails closed while the source-owned approval is false", async () => {
    state.runtimeGate = true;
    mockInitialSnapshot();
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toContain("Authorization");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed while the runtime switch is false", async () => {
    state.sourceGate = true;
    mockInitialSnapshot();
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires the database kill switch even when source and runtime gates are enabled", async () => {
    enableFeature();
    state.getOne.mockResolvedValue({ enabled: false });
    mockInitialSnapshot();
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(state.getOne).toHaveBeenCalledWith("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.tsrg_snapshot_v1" },
    });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("fails closed when the database feature flag cannot be read", async () => {
    enableFeature();
    state.getOne.mockRejectedValue(new Error("database unavailable"));
    mockInitialSnapshot();
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Feature service unavailable" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("sets private no-store headers even when authentication fails", async () => {
    state.auth = null;
    const response = await request();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toContain("Authorization");
  });

  it("requires configured Supabase storage and a server-only cursor secret", async () => {
    enableFeature();
    state.configured = false;
    let response = await request();
    expect(response.status).toBe(503);

    state.configured = true;
    state.cursorSecret = "too-short";
    response = await request();
    expect(response.status).toBe(503);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("requires a UUID idempotency key before creating the first snapshot", async () => {
    enableFeature();
    mockInitialSnapshot();
    const response = await request();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "IDEMPOTENCY_KEY_REQUIRED" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("creates a viewer-owned chronological snapshot and returns a signed continuation cursor", async () => {
    enableFeature();
    mockInitialSnapshot();

    const response = await request({ limit: 2 }, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();

    expect(body).toMatchObject({
      snapshotId: SNAPSHOT,
      hasMore: true,
      rankingMode: "chronological_candidate_snapshot_v1",
      allocatorVersion: "single_bucket_top_transport_v1",
    });
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(["post-1", "post-2"]);
    expect(typeof body.nextCursor).toBe("string");

    const cursor = verifyTsrgSnapshotCursor(body.nextCursor, state.cursorSecret, VIEWER);
    expect(cursor.snapshotId).toBe(SNAPSHOT);
    expect(cursor.afterPosition).toBe(1);

    expect(state.rpc).toHaveBeenNthCalledWith(1, "find_tsrg_feed_snapshot_v1", {
      p_viewer_id: VIEWER,
      p_request_id: IDEMPOTENCY_KEY,
    });
    expect(state.rpc).toHaveBeenNthCalledWith(2, "get_tsrg_feed_candidates_v1", {
      p_viewer_id: VIEWER,
      p_topic_id: null,
      p_after_created_at: null,
      p_after_id: null,
      p_limit: 200,
    });
    expect(state.rpc).toHaveBeenNthCalledWith(3, "create_tsrg_feed_snapshot_v1", expect.objectContaining({
      p_viewer_id: VIEWER,
      p_request_id: IDEMPOTENCY_KEY,
      p_scorer_version: "chronological_candidate_snapshot_v1",
      p_allocator_version: "single_bucket_top_transport_v1",
      p_seed: 0,
      p_items: [
        { position: 0, post_id: "post-1", bucket: "top" },
        { position: 1, post_id: "post-2", bucket: "top" },
      ],
    }));
    expect(state.rpc).toHaveBeenNthCalledWith(4, "read_tsrg_feed_snapshot_page_v1", {
      p_viewer_id: VIEWER,
      p_snapshot_id: SNAPSHOT,
      p_after_position: -1,
      p_limit: 2,
    });
  });

  it("fails closed rather than forwarding unexpected database fields", async () => {
    enableFeature();
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") return SNAPSHOT;
      if (name === "read_tsrg_feed_snapshot_page_v1") {
        const result = page();
        (result.items[0] as Record<string, unknown>).internalModerationNotes = "must not leak";
        return result;
      }
      throw new Error(`Unexpected RPC: ${name}`);
    });

    const response = await request({}, { "idempotency-key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "SNAPSHOT_PAGE_UNCONFIRMED" });
  });

  it("rejects non-monotonic page positions before returning a continuation cursor", async () => {
    enableFeature();
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") return SNAPSHOT;
      if (name === "read_tsrg_feed_snapshot_page_v1") {
        const result = page();
        result.items.reverse();
        return result;
      }
      throw new Error(`Unexpected RPC: ${name}`);
    });

    const response = await request({}, { "idempotency-key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "SNAPSHOT_PAGE_UNCONFIRMED" });
  });

  it("replays an existing snapshot before querying current candidates", async () => {
    enableFeature();
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") return SNAPSHOT;
      if (name === "read_tsrg_feed_snapshot_page_v1") return page();
      throw new Error(`Unexpected RPC during idempotent replay: ${name}`);
    });

    const response = await request({ limit: 2 }, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenNthCalledWith(1, "find_tsrg_feed_snapshot_v1", {
      p_viewer_id: VIEWER,
      p_request_id: IDEMPOTENCY_KEY,
    });
    expect(state.rpc).toHaveBeenNthCalledWith(2, "read_tsrg_feed_snapshot_page_v1", {
      p_viewer_id: VIEWER,
      p_snapshot_id: SNAPSHOT,
      p_after_position: -1,
      p_limit: 2,
    });
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });

  it("recovers the winning snapshot when concurrent creation loses the same-key race", async () => {
    enableFeature();
    let lookups = 0;
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") {
        lookups += 1;
        return lookups === 1 ? null : SNAPSHOT;
      }
      if (name === "get_tsrg_feed_candidates_v1") return [{ id: "post-1" }, { id: "post-2" }];
      if (name === "create_tsrg_feed_snapshot_v1") throw { code: "23505" };
      if (name === "read_tsrg_feed_snapshot_page_v1") return page();
      throw new Error(`Unexpected RPC: ${name}`);
    });

    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ snapshotId: SNAPSHOT });
    expect(state.rpc.mock.calls.filter(([name]) => name === "find_tsrg_feed_snapshot_v1")).toHaveLength(2);
    expect(state.rpc).toHaveBeenLastCalledWith("read_tsrg_feed_snapshot_page_v1", {
      p_viewer_id: VIEWER,
      p_snapshot_id: SNAPSHOT,
      p_after_position: -1,
      p_limit: 20,
    });
  });

  it("uses only the page RPC for a continuation cursor", async () => {
    enableFeature();
    const cursor = signTsrgSnapshotCursor({
      snapshotId: SNAPSHOT,
      afterPosition: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 480,
    }, state.cursorSecret, VIEWER);
    state.rpc.mockResolvedValue(page({ items: [], nextPosition: 1, hasMore: false }));

    const response = await request({ limit: 10, cursor });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("read_tsrg_feed_snapshot_page_v1", {
      p_viewer_id: VIEWER,
      p_snapshot_id: SNAPSHOT,
      p_after_position: 1,
      p_limit: 10,
    });
  });

  it("rejects a cursor bound to a different authenticated account before database access", async () => {
    enableFeature();
    const cursor = signTsrgSnapshotCursor({
      snapshotId: SNAPSHOT,
      afterPosition: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 480,
    }, state.cursorSecret, VIEWER);
    state.auth = { uid: OTHER_VIEWER };

    const response = await request({ cursor });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "SNAPSHOT_CURSOR_INVALID" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects duplicate or malformed candidate rows without creating a snapshot", async () => {
    enableFeature();
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") return null;
      if (name === "get_tsrg_feed_candidates_v1") return [{ id: "post-1" }, { id: "post-1" }];
      throw new Error(`Unexpected RPC: ${name}`);
    });
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "CANDIDATE_SOURCE_INVALID" });
    expect(state.rpc).toHaveBeenCalledTimes(2);
  });

  it("maps a conflicting idempotency request to a safe 409 response", async () => {
    enableFeature();
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "find_tsrg_feed_snapshot_v1") return null;
      if (name === "get_tsrg_feed_candidates_v1") return [];
      if (name === "create_tsrg_feed_snapshot_v1") throw { code: "23505" };
      throw new Error(`Unexpected RPC: ${name}`);
    });
    const response = await request({}, { "Idempotency-Key": IDEMPOTENCY_KEY });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "SNAPSHOT_IDEMPOTENCY_CONFLICT" });
  });

  it("rejects non-advancing snapshot positions and expired mid-flight continuations", async () => {
    enableFeature();
    const cursor = signTsrgSnapshotCursor({
      snapshotId: SNAPSHOT,
      afterPosition: 2,
      expiresAt: Math.floor(Date.now() / 1000) + 480,
    }, state.cursorSecret, VIEWER);

    state.rpc.mockResolvedValue(page({
      items: [{ ...page().items[0], position: 2 }],
      nextPosition: 2,
      hasMore: true,
    }));
    const backward = await request({ limit: 10, cursor });
    expect(backward.status).toBe(503);
    expect(await backward.json()).toMatchObject({ code: "SNAPSHOT_PAGE_UNCONFIRMED" });

    state.rpc.mockResolvedValue(page({
      items: [{ ...page().items[0], position: 3 }],
      nextPosition: 3,
      hasMore: true,
      expiresAt: new Date(Date.now() - 30_000).toISOString(),
    }));
    const expired = await request({ limit: 10, cursor });
    expect(expired.status).toBe(404);
    expect(await expired.json()).toMatchObject({ code: "SNAPSHOT_NOT_FOUND" });
  });
});
