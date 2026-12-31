import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rpc: vi.fn(), insert: vi.fn(), delete: vi.fn(), getOne: vi.fn(), get: vi.fn(), isConfigured: () => true,
}));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error { constructor(message: string, public status: number) { super(message); } },
}));
vi.mock("../lib/config", () => ({ config: { features: { sharedPostsEnabled: true } } }));
vi.mock("../lib/stylometry", () => ({ recordStylometry: vi.fn() }));
vi.mock("../middleware/auth", () => ({ requireAuth: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../middleware/identity-map", () => ({
  requireMappedIdentity: (req: { mappedUserId?: string }, _s: unknown, next: () => void) => { req.mappedUserId = "me"; next(); },
}));

import router from "./posts";
import { SupabaseError } from "../lib/supabase";

let server: Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((done) => { server = app.listen(0, () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
  db.getOne.mockReset().mockResolvedValue({ enabled: true });
  db.rpc.mockReset().mockResolvedValue({ authorized: true, visibility: "public" });
  db.insert.mockReset().mockResolvedValue(undefined);
  db.delete.mockReset().mockResolvedValue(undefined);
});
const repost = async (on: boolean) => {
  const res = await fetch(`${base}/api/posts/p1/repost`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }),
  });
  return { status: res.status, body: await res.json() };
};

describe("repost", () => {
  it("records one repost and treats a second as already done", async () => {
    expect((await repost(true)).body).toMatchObject({ reposted: true, changed: true });
    db.insert.mockRejectedValue(new SupabaseError("duplicate", 409));
    expect((await repost(true)).body).toMatchObject({ reposted: true, changed: false });
  });
  it("removes only the caller's own repost", async () => {
    expect((await repost(false)).status).toBe(200);
    expect(db.delete).toHaveBeenCalledWith("reactions", { target_type: "post", target_id: "p1", user_id: "me", reaction_type: "repost" });
  });
  it("never passes on a post that is hidden or not public", async () => {
    db.rpc.mockResolvedValue({ authorized: false });
    expect((await repost(true)).status).toBe(404);
    db.rpc.mockResolvedValue({ authorized: true, visibility: "circle" });
    expect((await repost(true)).status).toBe(403);
    expect(db.insert).not.toHaveBeenCalled();
  });
});
