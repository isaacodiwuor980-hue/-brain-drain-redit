import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  secret: "unit-test-secret-with-more-than-thirty-two-bytes",
}));

vi.mock("./config", () => ({
  config: { tsrg: { cursorSecret: mocks.secret } },
}));
vi.mock("./supabase", () => ({
  supabase: { rpc: mocks.rpc },
  SupabaseError: class SupabaseError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

import { createTsrgSnapshot, readTsrgSnapshotPage } from "./tsrg-snapshot-store";
import { decodeTsrgCursor, encodeTsrgCursor } from "./tsrg-cursor";

const viewerId = "11111111-1111-4111-8111-111111111111";
const snapshotId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";

function page(overrides: Record<string, unknown> = {}) {
  return {
    snapshotId,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    items: [{
      position: 0,
      bucket: "top",
      id: "post-1",
      userId: viewerId,
      topicId: "general",
      content: "Private test fixture",
      tags: [],
      postType: "post",
      event: null,
      mediaUrls: [],
      brainId: null,
      repostCount: 0,
      createdAt: new Date().toISOString(),
      commentCount: 0,
      topicName: "General",
      authorDisplayName: "Owner",
      authorAvatarUrl: null,
    }],
    nextPosition: 0,
    hasMore: false,
    ...overrides,
  };
}

describe("TSRG snapshot store adapter", () => {
  beforeEach(() => mocks.rpc.mockReset());

  it("creates a server-owned snapshot using a stable idempotency request ID", async () => {
    mocks.rpc.mockResolvedValue(snapshotId);
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const result = await createTsrgSnapshot({
      viewerId,
      requestId,
      scorerVersion: "tsrg-v2",
      allocatorVersion: "70-15-10-5-v1",
      seed: 42,
      expiresAt,
      items: [{ position: 0, post_id: "post-1", bucket: "top" }],
    });
    expect(result).toBe(snapshotId);
    expect(mocks.rpc).toHaveBeenCalledWith("create_tsrg_feed_snapshot_v1", expect.objectContaining({
      p_viewer_id: viewerId,
      p_request_id: requestId,
      p_seed: 42,
      p_items: [{ position: 0, post_id: "post-1", bucket: "top" }],
    }));
  });

  it("rejects malformed or non-contiguous snapshot items before RPC", async () => {
    await expect(createTsrgSnapshot({
      viewerId, requestId, scorerVersion: "v1", allocatorVersion: "a1", seed: 1,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      items: [{ position: 1, post_id: "post-1", bucket: "top" }],
    })).rejects.toThrow(RangeError);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("reads a page and returns no cursor after the final page", async () => {
    mocks.rpc.mockResolvedValue(page());
    const result = await readTsrgSnapshotPage({ viewerId, snapshotId });
    expect(result.items).toHaveLength(1);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledWith("read_tsrg_feed_snapshot_page_v1", {
      p_viewer_id: viewerId,
      p_snapshot_id: snapshotId,
      p_after_position: -1,
      p_limit: 20,
    });
  });

  it("issues a signed cursor bound to the snapshot and viewer", async () => {
    mocks.rpc.mockResolvedValue(page({ hasMore: true, nextPosition: 9 }));
    const result = await readTsrgSnapshotPage({ viewerId, snapshotId });
    expect(result.nextCursor).toBeTruthy();
    const decoded = decodeTsrgCursor(result.nextCursor!, viewerId, mocks.secret);
    expect(decoded).toMatchObject({ viewerId, snapshotId, position: 9, v: 1 });
  });

  it("rejects a cursor from another viewer before querying Supabase", async () => {
    const token = encodeTsrgCursor({
      v: 1,
      viewerId: "44444444-4444-4444-8444-444444444444",
      snapshotId,
      position: 4,
      expiresAt: Math.floor(Date.now() / 1000) + 300,
    }, mocks.secret);
    await expect(readTsrgSnapshotPage({ viewerId, snapshotId, cursor: token })).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed server page payloads", async () => {
    mocks.rpc.mockResolvedValue(page({ items: [{ id: "duplicate" }, { id: "duplicate" }] }));
    await expect(readTsrgSnapshotPage({ viewerId, snapshotId })).rejects.toThrow();
  });

  it("rejects non-advancing positions and expired snapshots when continuing pagination", async () => {
    const cursor = encodeTsrgCursor({
      v: 1,
      viewerId,
      snapshotId,
      position: 5,
      expiresAt: Math.floor(Date.now() / 1000) + 300,
    }, mocks.secret);

    mocks.rpc.mockResolvedValue(page({
      hasMore: true,
      nextPosition: 5,
      items: [{ ...page().items[0], position: 5 }],
    }));
    await expect(readTsrgSnapshotPage({ viewerId, snapshotId, cursor })).rejects.toThrow(/ordering/i);

    mocks.rpc.mockResolvedValue(page({
      hasMore: true,
      nextPosition: 8,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      items: [{ ...page().items[0], position: 6 }],
    }));
    await expect(readTsrgSnapshotPage({ viewerId, snapshotId, cursor })).rejects.toThrow(/expired/i);
  });
});
