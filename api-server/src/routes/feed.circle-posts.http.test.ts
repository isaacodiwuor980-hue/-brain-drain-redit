import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  get: vi.fn(),
  getOne: vi.fn(),
  authorize: vi.fn(),
}));

vi.mock("../lib/supabase", () => ({
  supabase: { isConfigured: () => true, get: state.get, getOne: state.getOne, rpc: vi.fn() },
  SupabaseError: class extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));
vi.mock("../lib/content-authorization", () => ({
  authorizePostAccess: state.authorize,
  filterBlockedAuthorRows: async (_viewer: string, rows: { user_id: string }[]) =>
    rows.filter((row) => row.user_id !== "blocked"),
}));
vi.mock("../middleware/auth", () => ({
  optionalAuth: (req: { auth?: unknown }, _res: unknown, next: () => void) => { req.auth = { uid: "viewer" }; next(); },
}));

import feedRouter, { fetchAuthorizedCirclePosts } from "./feed";

const row = (id: string, user_id = "author") => ({
  id, user_id, topic_id: "general", content: id, tags: [], post_type: "post", event: null,
  media_urls: [], brain_id: null, repost_count: 0, created_at: "2026-12-27T00:00:00Z",
  comment_count: 0, visibility: "circle", topic: null, author: { display_name: "Ann", avatar_url: null },
});

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(feedRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(() => { server.close(); });
beforeEach(() => { state.get.mockReset(); state.getOne.mockReset(); state.authorize.mockReset(); });

describe("Circle posts", () => {
  it("stays closed, without touching the database, while unapproved", async () => {
    const response = await fetch(`${base}/communities/c1/posts`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.get).not.toHaveBeenCalled();
  });

  it("returns only rows the viewer may read", async () => {
    state.get.mockImplementation(async (table: string) => {
      if (table === "posts") return [row("ok"), row("hidden"), row("nonmember"), row("x", "blocked")];
      if (table === "post_moderation_state") {
        return [
          { post_id: "ok", status: "visible" },
          { post_id: "hidden", status: "removed" },
          { post_id: "nonmember", status: "visible" },
          { post_id: "x", status: "visible" },
        ];
      }
      return [];
    });
    state.authorize.mockImplementation(async (id: string) => (id === "nonmember" ? null : { id }));
    const posts = await fetchAuthorizedCirclePosts("c1", "viewer");
    expect(posts.map((p) => p.id)).toEqual(["ok"]);
    expect(state.get.mock.calls[0][1].filters).toEqual({ community_id: "eq.c1", visibility: "eq.circle" });
  });
});
