import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const mock = vi.hoisted(() => ({
  authUid: "00000000-0000-4000-8000-000000000001",
  mutualMatch: false,
  mutualMatchOptIn: false,
  getOne: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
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
import { SupabaseError } from "../lib/supabase";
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
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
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
  mock.mutualMatchOptIn = false;
  mock.isConfigured.mockReturnValue(true);
  mock.insert.mockResolvedValue(undefined);
  mock.update.mockResolvedValue(undefined);
  mock.rpc.mockResolvedValue(true);
  mock.getOne.mockImplementation(async (table: string, query?: { select?: string }) => {
    if (table === "server_feature_flags") return { enabled: mock.mutualMatch };
    if (table === "profiles" && query?.select === "mutual_match_opt_in") {
      return { mutual_match_opt_in: mock.mutualMatchOptIn };
    }
    if (table === "profiles" && query?.select?.includes("comm_vector")) {
      return { comm_vector: null, mutual_match_opt_in: mock.mutualMatchOptIn };
    }
    return profileRow;
  });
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
    }));
  });

  it("keeps an existing profile when first-login creation races another request", async () => {
    const existing = {
      ...profileRow,
      display_name: "Existing Name",
      bio: "Keep this bio",
      personal_details: { location: "Nairobi" },
    };
    let stored: typeof profileRow | null = null;
    let profileReads = 0;
    mock.getOne.mockImplementation(async (table: string, query?: { select?: string }) => {
      if (table !== "profiles") return null;
      if (query?.select === "mutual_match_opt_in") return { mutual_match_opt_in: false };
      profileReads += 1;
      // The first read sees no row; another request creates it before our insert.
      return profileReads === 1 ? null : stored;
    });
    mock.insert.mockImplementation(async (_table, row, prefer) => {
      // The competing first-login request wins immediately before this insert.
      stored = existing;
      if (prefer === "resolution=merge-duplicates") {
        // Model PostgREST upsert semantics: the initial defaults overwrite the
        // concurrently-created row instead of producing a duplicate conflict.
        stored = { ...stored!, ...row };
        return;
      }
      throw new SupabaseError("duplicate profile", 409);
    });

    const response = await fetch(`${base}/api/me/profile`, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      profile: {
        displayName: "Existing Name",
        bio: "Keep this bio",
        personalDetails: { location: "Nairobi" },
      },
    });
    expect(stored).toMatchObject({
      display_name: "Existing Name",
      bio: "Keep this bio",
      personal_details: { location: "Nairobi" },
    });
    expect(mock.insert).toHaveBeenCalledWith("profiles", expect.objectContaining({ id: uid }));
    expect(mock.insert.mock.calls[0]).toHaveLength(2);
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

  it("blends the bio into the stylometry EMA only when released, opted in, and changed", async () => {
    const newBio = "Building calmer mornings with steady habits and good coffee";
    let response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mock.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(false);
    expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))).toBe(false);

    mock.mutualMatch = true;
    mock.mutualMatchOptIn = true;
    mock.getOne.mockImplementation(async (table: string, query?: { select?: string }) => {
      if (table === "server_feature_flags") return { enabled: true };
      if (table === "profiles" && query?.select === "mutual_match_opt_in") {
        return { mutual_match_opt_in: true };
      }
      if (table === "profiles" && query?.select?.includes("comm_vector")) {
        return { comm_vector: null, mutual_match_opt_in: true };
      }
      return { ...profileRow, bio: "old bio" };
    });
    response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(mock.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(true);
    });
    const stylometryRpc = mock.rpc.mock.calls.find(([name]) => name === "record_mutual_match_comm_vector_v1")!;
    expect(stylometryRpc[1]).toEqual(expect.objectContaining({ p_uid: uid, p_alpha: 0.2 }));
    const vector = (stylometryRpc[1] as { p_sample: number[] }).p_sample;
    expect(vector).toHaveLength(4);
    expect(vector.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))).toBe(false);

    mock.update.mockClear();
    mock.rpc.mockClear();
    mock.getOne.mockImplementation(async (table: string, query?: { select?: string }) => {
      if (table === "server_feature_flags") return { enabled: true };
      if (table === "profiles" && query?.select === "mutual_match_opt_in") {
        return { mutual_match_opt_in: true };
      }
      return { ...profileRow, bio: newBio };
    });
    response = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ bio: newBio }),
    });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mock.rpc.mock.calls.some(([name]) => name === "record_mutual_match_comm_vector_v1")).toBe(false);
    expect(mock.update.mock.calls.some(([, , changes]: unknown[]) =>
      isStylometryWrite(changes))).toBe(false);
  });

  it("blocks enabling mutualMatchOptIn while matching is dark and records explicit consent once released", async () => {
    const blocked = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ mutualMatchOptIn: true }),
    });
    expect(blocked.status).toBe(404);
    expect(await blocked.json()).toMatchObject({ code: "FEATURE_DISABLED" });

    mock.mutualMatch = true;
    const optedIn = await fetch(`${base}/api/me/profile`, {
      method: "PATCH",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ mutualMatchOptIn: true }),
    });
    expect(optedIn.status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith("set_mutual_match_opt_in_v1", {
      p_uid: uid,
      p_enabled: true,
    });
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
