import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("./supabase", () => ({
  supabase: {
    get: mocks.get,
    rpc: mocks.rpc,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
      super(message);
      this.name = "SupabaseError";
    }
  },
}));

import { SupabaseError } from "./supabase";
import {
  authorizeCommentAccess,
  authorizePostAccess,
  ContentAuthorizationError,
  filterBlockedAuthorRows,
} from "./content-authorization";

const VIEWER = "00000000-0000-4000-8000-000000000001";
const AUTHOR = "00000000-0000-4000-8000-000000000002";
const BLOCKED = "00000000-0000-4000-8000-000000000003";

describe("centralized server content authorization helper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns normalized target info for authorized post reads and null for denied reads", async () => {
    mocks.rpc.mockResolvedValueOnce({
      authorized: true,
      postId: "post-1",
      authorId: AUTHOR.toUpperCase(),
      visibility: "circle",
      communityId: "circle-1",
    });

    await expect(authorizePostAccess("post-1", VIEWER)).resolves.toEqual({
      postId: "post-1",
      authorId: AUTHOR,
      visibility: "circle",
      communityId: "circle-1",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("authorize_post_access_v1", {
      p_post_id: "post-1",
      p_viewer_id: VIEWER,
    });

    mocks.rpc.mockResolvedValueOnce({ authorized: false });
    await expect(authorizePostAccess("post-private", VIEWER)).resolves.toBeNull();

    mocks.rpc.mockRejectedValueOnce(new SupabaseError("missing", 400, JSON.stringify({ code: "P0002" })));
    await expect(authorizePostAccess("post-missing", null)).resolves.toBeNull();
  });

  it("fails closed on malformed post authorization responses, mismatched IDs, or RPC outages", async () => {
    for (const payload of [
      null,
      {},
      { authorized: true, postId: "other-post", authorId: AUTHOR, visibility: "public", communityId: null },
      { authorized: true, postId: "post-1", authorId: "not-a-uuid", visibility: "public", communityId: null },
      { authorized: true, postId: "post-1", authorId: AUTHOR, visibility: "circle", communityId: null },
      { authorized: true, postId: "post-1", authorId: AUTHOR, visibility: "public", communityId: "circle-1" },
    ]) {
      mocks.rpc.mockResolvedValueOnce(payload);
      await expect(authorizePostAccess("post-1", VIEWER)).rejects.toBeInstanceOf(ContentAuthorizationError);
    }

    mocks.rpc.mockRejectedValueOnce(new Error("network failure"));
    await expect(authorizePostAccess("post-1", VIEWER)).rejects.toBeInstanceOf(ContentAuthorizationError);
  });

  it("validates comment authorization targets and rejects invalid payloads", async () => {
    mocks.rpc.mockResolvedValueOnce({
      authorized: true,
      commentId: "comment-1",
      postId: "post-1",
      commentAuthorId: AUTHOR,
      postAuthorId: VIEWER,
      visibility: "public",
      communityId: null,
      isDeleted: false,
    });

    await expect(authorizeCommentAccess("comment-1", VIEWER)).resolves.toEqual({
      commentId: "comment-1",
      postId: "post-1",
      commentAuthorId: AUTHOR,
      postAuthorId: VIEWER,
      visibility: "public",
      communityId: null,
      isDeleted: false,
    });

    mocks.rpc.mockResolvedValueOnce({ authorized: false });
    await expect(authorizeCommentAccess("comment-blocked", VIEWER)).resolves.toBeNull();

    mocks.rpc.mockResolvedValueOnce({
      authorized: true,
      commentId: "comment-1",
      postId: "post-1",
      commentAuthorId: AUTHOR,
      postAuthorId: VIEWER,
      visibility: "public",
      communityId: null,
    });
    await expect(authorizeCommentAccess("comment-1", VIEWER)).rejects.toBeInstanceOf(ContentAuthorizationError);
  });

  it("filters bilateral blocks for authenticated viewers without querying for anonymous reads", async () => {
    const rows = [
      { id: "r1", user_id: AUTHOR },
      { id: "r2", user_id: BLOCKED },
      { id: "r3", user_id: VIEWER },
    ];

    await expect(filterBlockedAuthorRows(null, rows)).resolves.toEqual(rows);
    expect(mocks.get).not.toHaveBeenCalled();

    mocks.get.mockResolvedValueOnce([
      { blocker_id: BLOCKED, blocked_id: VIEWER },
    ]);
    await expect(filterBlockedAuthorRows(VIEWER, rows)).resolves.toEqual([
      { id: "r1", user_id: AUTHOR },
      { id: "r3", user_id: VIEWER },
    ]);
    expect(mocks.get).toHaveBeenCalledWith("user_blocks", {
      select: "blocker_id,blocked_id",
      filters: {
        or: `(blocker_id.eq.${VIEWER},blocked_id.eq.${VIEWER})`,
      },
      limit: 1001,
    });
  });

  it("fails closed if block graph lookup exceeds cap or returns unrelated/malformed edges", async () => {
    const rows = [{ id: "r1", user_id: AUTHOR }];

    mocks.get.mockResolvedValueOnce(
      Array.from({ length: 1001 }, (_, i) => ({
        blocker_id: VIEWER,
        blocked_id: `00000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}`,
      })),
    );
    await expect(filterBlockedAuthorRows(VIEWER, rows)).rejects.toBeInstanceOf(ContentAuthorizationError);

    mocks.get.mockResolvedValueOnce([
      { blocker_id: AUTHOR, blocked_id: BLOCKED },
    ]);
    await expect(filterBlockedAuthorRows(VIEWER, rows)).rejects.toBeInstanceOf(ContentAuthorizationError);

    mocks.get.mockRejectedValueOnce(new Error("db error"));
    await expect(filterBlockedAuthorRows(VIEWER, rows)).rejects.toBeInstanceOf(ContentAuthorizationError);
  });
});
