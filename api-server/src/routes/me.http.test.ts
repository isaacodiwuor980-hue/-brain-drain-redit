import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mock = vi.hoisted(() => ({
  authUid: "00000000-0000-4000-8000-000000000001",
  mutualMatch: false,
  getOne: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  isConfigured: vi.fn(() => true),
}));
vi.mock("../lib/supabase", () => ({
  supabase: mock,
  SupabaseError: class extends Error { status = 409; },
}));
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get mutualMatch() { return mock.mutualMatch; },
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get mutualMatchEnabled() { return mock.mutualMatch; } } },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.headers.authorization) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: mock.authUid, displayName: "Supabase Name", photoURL: "https://cdn.example/avatar.png" } as express.Request["auth"];
    next();
  },
}));
import router from "./me";

const uid = "00000000-0000-4000-8000-000000000001";
const profileRow = {
  id: uid,
  username: "u_000000000000400080000000000000",
  display_name: "Supabase Name",
  bio: "",
  avatar_url: "https://cdn.example/avatar.png",
  cover_url: null,
  category: null,
  pinned_details: null,
  personal_details: {},
  family: {},
  tags: {},
  offers_tags: [] as string[],
  needs_tags: [] as string[],
  accessibility_tags: [] as string[],
  follower_count: 0,
  following_count: 0,
  is_discoverable: true,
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
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  mock.authUid = uid;
  mock.mutualMatch = false;
  mock.isConfigured.mockReturnValue(true);
  mock.insert.mockResolvedValue(undefined);
  mock.update.mockResolvedValue(undefined);
  mock.getOne.mockResolvedValue(profileRow);
});
const auth = { authorization: "Bearer supabase-token" };

const isStylometryWrite = (changes: unknown): boolean =>
  typeof changes === "object" && changes !== null && "comm_vector" in changes;

describe("GET /api/me in Supabase Auth-only mode", () => {
  it("returns the verified Supabase UUID directly without an identity-map lookup", async () => {
    const response = await fetch(`${base}/api/me`, { headers: auth });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ uid, mapped: true });
    expect(mock.getOne).not.toHaveBeenCalled();
  });
  it("rejects a malformed authenticated identity before database access", async () => {
    mock.authUid = "legacy-firebase-subject";
    const response = await fetch(`${base}/api/me`, { headers: auth });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Authenticated account identity is invalid" });
    expect(mock.getOne).not.toHaveBeenCalled();
  });
  it("rejects missing authentication", async () => {
    expect((await fetch(`${base}/api/me`)).status).toBe(401);
  });
});

describe("Supabase-backed profile endpoints", () => {
  it("creates a first profile under the authenticated Supabase UUID", async () => {
    mock.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(profileRow);
    const response = await fetch(`${base}/api/me/profile`, { headers: auth });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.profile.id).toBe(uid);
    expect(body.profile.username).toHaveLength(32);
    expect(body.profile.username).toMatch(/^u_[0-9a-f]{30}$/);
    expect(mock.insert).toHaveBeenCalledWith("profiles", expect.objectContaining({
      id: uid,
      username: profileRow.username,
      display_name: "Supabase Name",
      avatar_url: "https://cdn.example/avatar.png",
      is_discoverable: true,
    }), "resolution=merge-duplicates");
  });

  it("updates only caller-owned profile columns and confirms the saved row", async () => {
    const updated = { ...profileRow, display_name: "New Display Name", bio: "A short bio", is_discoverable: false };
    mock.getOne.mockResolvedValueOnce(profileRow).mockResolvedValueOnce(updated);
    const response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ displayName: "New Display Name", bio: "A short bio", coverUrl: "https://cdn.example/cover.webp", isDiscoverable: false }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).profile).toMatchObject({ displayName: "New Display Name", isDiscoverable: false });
    expect(mock.update).toHaveBeenCalledWith("profiles", { id: uid }, expect.objectContaining({
      display_name: "New Display Name",
      bio: "A short bio",
      cover_url: "https://cdn.example/cover.webp",
      is_discoverable: false,
    }));
    expect(JSON.stringify(mock.update.mock.calls)).not.toContain("follower_count");
  });

  it("blends the bio into the stylometry EMA only when released and the bio changed", async () => {
    const newBio = "Building calmer mornings with steady habits and good coffee";
    // Gated off (default): profile updates but records no stylometry.
    let response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))).toBe(false);

    // Released: bio change blends the EMA (getOne returns the pre-update row).
    mock.mutualMatch = true;
    mock.getOne.mockResolvedValue({ ...profileRow, bio: "old bio" });
    response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
        isStylometryWrite(changes))).toBe(true);
    });
    const stylometryWrite = mock.update.mock.calls.find(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))!;
    const vector = (stylometryWrite[2] as { comm_vector: number[] }).comm_vector;
    expect(vector).toHaveLength(4);
    expect(vector.every((value) => value >= 0 && value <= 1)).toBe(true);

    // Released but unchanged bio: no redundant blend.
    mock.update.mockClear();
    mock.getOne.mockResolvedValue({ ...profileRow, bio: newBio });
    response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))).toBe(false);
  });

  it("rejects malformed or privileged fields before writing", async () => {
    const response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ followerCount: 100000, id: "another-user" }),
    });
    expect(response.status).toBe(400);
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("rejects non-HTTP schemes in websiteLinks and socialLinks", async () => {
    for (const field of ["websiteLinks", "socialLinks"] as const) {
      for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "https://user:pass@example.com"]) {
        const response = await fetch(`${base}/api/me/profile`, {
          method: "PATCH",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ personalDetails: { [field]: [bad] } }),
        });
        expect(response.status).toBe(400);
      }
    }
    expect(mock.update).not.toHaveBeenCalled();
  });
});
