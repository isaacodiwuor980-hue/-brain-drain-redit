import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  get: vi.fn(),
  getOne: vi.fn(),
  rpc: vi.fn(),
  lookupMappedIdentity: vi.fn(),
  authorizePostAccess: vi.fn(),
  filterBlockedAuthorRows: vi.fn(),
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    get: state.get,
    getOne: state.getOne,
    rpc: state.rpc,
    isConfigured: () => true,
  },
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

vi.mock("../lib/content-authorization", () => ({
  authorizePostAccess: state.authorizePostAccess,
  filterBlockedAuthorRows: state.filterBlockedAuthorRows,
}));

vi.mock("../middleware/auth", () => ({
  optionalAuth(_req: unknown, _res: unknown, next: () => void) { next(); },
}));

vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: state.lookupMappedIdentity,
}));

import { fetchAuthorizedFollowingPage, fetchAuthorizedForYouPage } from "./feed";

const VIEWER = "00000000-0000-4000-8000-000000000001";
const AUTHOR_OK = "00000000-0000-4000-8000-000000000002";
const AUTHOR_BLOCKED = "00000000-0000-4000-8000-000000000003";

describe("chronological feed central authorization paths", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.lookupMappedIdentity.mockResolvedValue(VIEWER);
    state.filterBlockedAuthorRows.mockImplementation(
      async (_viewerId: string | null, rows: Array<{ user_id: string }>) =>
        rows.filter((r) => r.user_id !== AUTHOR_BLOCKED),
    );
    state.authorizePostAccess.mockResolvedValue(null);
  });

  it("uses get_tsrg_feed_candidates_v1 for offset=0 For You reads instead of reading raw posts", async () => {
    state.rpc.mockResolvedValueOnce([
      {
        id: "post-pub",
        user_id: AUTHOR_OK,
        topic_id: "general",
        content: "public post",
        tags: ["ai"],
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 1,
        created_at: "2026-12-18T10:00:00.000Z",
        comment_count: 0,
        topic_name: "General",
        author_display_name: "Alice",
        author_avatar_url: null,
      },
    ]);
    state.get.mockResolvedValueOnce([]);

    const req = { auth: { uid: VIEWER } } as unknown as Request;
    const page = await fetchAuthorizedForYouPage(req, "general", 20, 0, null);

    expect(state.rpc).toHaveBeenCalledWith("get_tsrg_feed_candidates_v1", {
      p_viewer_id: VIEWER,
      p_topic_id: "general",
      p_after_created_at: null,
      p_after_id: null,
      p_limit: 21,
    });
    expect(state.get.mock.calls.some(([table]) => table === "posts")).toBe(false);
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0].id).toBe("post-pub");
  });

  it("filters blocked authors, non-visible moderation states, private posts, and unauthorized Circle posts in Following reads", async () => {
    const rawPosts = [
      {
        id: "post-public-visible",
        user_id: AUTHOR_OK,
        topic_id: "general",
        content: "public visible",
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 0,
        created_at: "2026-12-18T10:04:00.000Z",
        comment_count: 0,
        visibility: "public",
        topic: null,
        author: null,
      },
      {
        id: "post-blocked-author",
        user_id: AUTHOR_BLOCKED,
        topic_id: "general",
        content: "blocked",
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 0,
        created_at: "2026-12-18T10:03:00.000Z",
        comment_count: 0,
        visibility: "public",
        topic: null,
        author: null,
      },
      {
        id: "post-pending-moderation",
        user_id: AUTHOR_OK,
        topic_id: "general",
        content: "pending",
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 0,
        created_at: "2026-12-18T10:02:00.000Z",
        comment_count: 0,
        visibility: "public",
        topic: null,
        author: null,
      },
      {
        id: "post-circle-denied",
        user_id: AUTHOR_OK,
        topic_id: "general",
        content: "circle secret",
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 0,
        created_at: "2026-12-18T10:01:00.000Z",
        comment_count: 0,
        visibility: "circle",
        topic: null,
        author: null,
      },
      {
        id: "post-circle-allowed",
        user_id: AUTHOR_OK,
        topic_id: "general",
        content: "circle member",
        post_type: "post",
        event: null,
        media_urls: [],
        brain_id: null,
        repost_count: 0,
        created_at: "2026-12-18T10:00:00.000Z",
        comment_count: 0,
        visibility: "circle",
        topic: null,
        author: null,
      },
    ];

    state.get.mockImplementation(async (table: string) => {
      if (table === "posts") return rawPosts;
      if (table === "post_moderation_state") {
        return [
          { post_id: "post-public-visible", status: "visible" },
          { post_id: "post-pending-moderation", status: "pending" },
          { post_id: "post-circle-denied", status: "visible" },
          { post_id: "post-circle-allowed", status: "visible" },
        ];
      }
      if (table === "reactions") return [];
      throw new Error(`Unexpected table read: ${table}`);
    });
    state.authorizePostAccess.mockImplementation(async (postId: string) => (
      postId === "post-circle-allowed"
        ? { postId, authorId: AUTHOR_OK, visibility: "circle", communityId: "circle-1" }
        : null
    ));

    const page = await fetchAuthorizedFollowingPage(
      VIEWER,
      [AUTHOR_OK, AUTHOR_BLOCKED],
      undefined,
      20,
      0,
      null,
    );

    expect(state.get).toHaveBeenCalledWith("posts", expect.objectContaining({
      filters: expect.objectContaining({
        visibility: 'in.("public","circle")',
      }),
    }));
    expect(state.filterBlockedAuthorRows).toHaveBeenCalledWith(VIEWER, rawPosts);
    expect(state.authorizePostAccess).toHaveBeenCalledWith("post-circle-denied", VIEWER);
    expect(state.authorizePostAccess).toHaveBeenCalledWith("post-circle-allowed", VIEWER);
    expect(page.posts.map((post) => post.id)).toEqual([
      "post-public-visible",
      "post-circle-allowed",
    ]);
  });

  it("enforces public visibility, moderation, and blocks on offset > 0 For You reads", async () => {
    state.get.mockImplementation(async (table: string) => {
      if (table === "posts") {
        return [
          {
            id: "post-ok",
            user_id: AUTHOR_OK,
            topic_id: "general",
            content: "ok",
            tags: [],
            post_type: "post",
            event: null,
            media_urls: [],
            brain_id: null,
            repost_count: 0,
            created_at: "2026-12-18T10:00:00.000Z",
            comment_count: 0,
            visibility: "public",
            topic: null,
            author: null,
          },
          {
            id: "post-hidden",
            user_id: AUTHOR_OK,
            topic_id: "general",
            content: "hidden",
            tags: [],
            post_type: "post",
            event: null,
            media_urls: [],
            brain_id: null,
            repost_count: 0,
            created_at: "2026-12-18T09:59:00.000Z",
            comment_count: 0,
            visibility: "public",
            topic: null,
            author: null,
          },
        ];
      }
      if (table === "post_moderation_state") {
        return [
          { post_id: "post-ok", status: "visible" },
          { post_id: "post-hidden", status: "hidden" },
        ];
      }
      if (table === "reactions") return [];
      throw new Error(`Unexpected table read: ${table}`);
    });

    const req = { auth: { uid: VIEWER } } as unknown as Request;
    const page = await fetchAuthorizedForYouPage(req, undefined, 20, 20, null);

    expect(state.get).toHaveBeenCalledWith("posts", expect.objectContaining({
      filters: expect.objectContaining({ visibility: "eq.public" }),
    }));
    expect(page.posts.map((post) => post.id)).toEqual(["post-ok"]);
  });
});
