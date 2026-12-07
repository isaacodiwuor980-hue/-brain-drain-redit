import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mock = vi.hoisted(() => ({
  getOne: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  isConfigured: vi.fn(() => true),
}));
const provision = vi.hoisted(() => ({ provisionFirebaseIdentity: vi.fn() }));
vi.mock("../lib/supabase", () => ({ supabase: mock, SupabaseError: class extends Error { status = 409; } }));
vi.mock("../lib/identity-provisioning", () => provision);
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.headers.authorization) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: "firebase-user", displayName: "Firebase Name", photoURL: "https://cdn.example/avatar.png" } as express.Request["auth"];
    next();
  },
}));

import router from "./me";

const mappedId = "00000000-0000-4000-8000-000000000001";
const profileRow = {
  id: mappedId,
  username: "u_000000000000400080000000000000",
  display_name: "Firebase Name",
  bio: "",
  avatar_url: "https://cdn.example/avatar.png",
  cover_url: null,
  category: null,
  pinned_details: null,
  personal_details: {},
  family: {},
  tags: {},
  follower_count: 0,
  following_count: 0,
};

let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  mock.isConfigured.mockReturnValue(true);
  mock.insert.mockResolvedValue(undefined);
  mock.update.mockResolvedValue(undefined);
  provision.provisionFirebaseIdentity.mockResolvedValue(mappedId);
  mock.getOne.mockImplementation(async (table: string) => table === "user_identity_map" ? { supabase_uid: mappedId } : profileRow);
});
const auth = { authorization: "Bearer mock" };

describe("GET /api/me with isolated auth and database mocks", () => {
  it("returns only the caller's mapped UUID with no-store", async () => {
    const res = await fetch(`${base}/api/me`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ uid: mappedId, mapped: true });
    expect(mock.getOne).toHaveBeenCalledWith("user_identity_map", expect.objectContaining({
      filters: { firebase_subject: "eq.firebase-user" },
    }));
  });
  it("rejects an authenticated but unprovisionable caller", async () => {
    mock.getOne.mockResolvedValue(null);
    provision.provisionFirebaseIdentity.mockResolvedValue(null);
    const res = await fetch(`${base}/api/me`, { headers: auth });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
  });
  it("rejects missing authentication and fails closed on database errors", async () => {
    expect((await fetch(`${base}/api/me`)).status).toBe(401);
    mock.getOne.mockRejectedValue(new Error("down"));
    const res = await fetch(`${base}/api/me`, { headers: auth });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Identity service unavailable" });
  });
});

describe("Supabase-backed profile endpoints", () => {
  it("creates a first profile against the mapped UUID without copying Firebase IDs or emails", async () => {
    mock.getOne
      .mockResolvedValueOnce({ supabase_uid: mappedId })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(profileRow);

    const res = await fetch(`${base}/api/me/profile`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.profile.id).toBe(mappedId);
    expect(body.profile.username).toBe(profileRow.username);
    expect(body.profile.username).toHaveLength(32);
    expect(body.profile.username).toMatch(/^u_[0-9a-f]{30}$/);
    expect(mock.insert).toHaveBeenCalledWith("profiles", expect.objectContaining({
      id: mappedId,
      username: profileRow.username,
      display_name: "Firebase Name",
      avatar_url: "https://cdn.example/avatar.png",
    }), "resolution=merge-duplicates");
  });

  it("updates only caller-owned profile columns and confirms the saved row", async () => {
    const updated = { ...profileRow, display_name: "New Display Name", bio: "A short bio" };
    mock.getOne
      .mockResolvedValueOnce({ supabase_uid: mappedId })
      .mockResolvedValueOnce(profileRow)
      .mockResolvedValueOnce(updated);

    const res = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ displayName: "New Display Name", bio: "A short bio", coverUrl: "https://cdn.example/cover.webp" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).profile.displayName).toBe("New Display Name");
    expect(mock.update).toHaveBeenCalledWith("profiles", { id: mappedId }, expect.objectContaining({
      display_name: "New Display Name",
      bio: "A short bio",
      cover_url: "https://cdn.example/cover.webp",
    }));
    expect(JSON.stringify(mock.update.mock.calls)).not.toContain("follower_count");
  });

  it("rejects malformed or privileged fields", async () => {
    const res = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ followerCount: 100000, id: "another-user" }),
    });
    expect(res.status).toBe(400);
    expect(mock.update).not.toHaveBeenCalled();
  });
});
