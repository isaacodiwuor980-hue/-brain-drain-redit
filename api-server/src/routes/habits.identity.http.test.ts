import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const db = vi.hoisted(() => ({ get: vi.fn(), getOne: vi.fn(), insert: vi.fn(), delete: vi.fn(), rpc: vi.fn(), isConfigured: vi.fn(() => true) }));
const identity = vi.hoisted(() => ({ lookupMappedIdentity: vi.fn() }));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { sharedHabits: true },
}));
vi.mock("../lib/config", () => ({
  config: { features: { sharedHabitsEnabled: true } },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../lib/supabase", () => ({
  supabase: db,
  SupabaseError: class extends Error { constructor(public status: number, public body?: unknown) { super("upstream"); } },
}));
vi.mock("../lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: identity.lookupMappedIdentity,
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    void identity.lookupMappedIdentity(req.auth?.uid ?? "").then((id: string | null) => {
      if (!id) { res.status(403).json({ error: "Authenticated account identity is invalid" }); return; }
      req.mappedUserId = id;
      next();
    }).catch(() => res.status(503).json({ error: "Identity service unavailable" }));
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.header("authorization")?.replace("Bearer ", "");
    if (!subject) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: subject === "alice" ? "00000000-0000-4000-8000-000000000001" : subject === "bob" ? "00000000-0000-4000-8000-000000000002" : subject } as express.Request["auth"];
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    const subject = req.header("authorization")?.replace("Bearer ", "");
    if (subject) req.auth = { uid: subject === "alice" ? "00000000-0000-4000-8000-000000000001" : subject === "bob" ? "00000000-0000-4000-8000-000000000002" : subject } as express.Request["auth"];
    next();
  },
}));

import router from "./habits";

const aliceId = "00000000-0000-4000-8000-000000000001";
const published = {
  id: "habit-public",
  new_routine: "Read for ten minutes",
  anchor_habit: "After breakfast",
  timing: "after",
  reward: "Tea",
  topic: "learning",
  milestone_id: null,
  mission_id: null,
  completion_log: [],
  target_streak: 7,
  author_name: "Contributor",
  author_id: aliceId,
  status: "published",
  reviewer_id: null,
  published_at: "2026-01-01T00:00:00.000Z",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const privateHabit = { ...published, id: "habit-private", status: "private", completion_log: ["2026-01-02"] };

let server: Server, base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  db.isConfigured.mockReturnValue(true);
  db.get.mockResolvedValue([]);
  db.getOne.mockResolvedValue({ enabled: true });
  db.insert.mockResolvedValue(undefined);
  db.delete.mockResolvedValue(undefined);
  db.rpc.mockResolvedValue(true);
  identity.lookupMappedIdentity.mockImplementation(async (subject: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subject) ? subject : null);
});
const auth = (subject: string) => ({ authorization: "Bearer " + subject });
const get = (path: string, subject?: string) => fetch(base + path, { headers: subject ? auth(subject) : {} });

describe("habits identity, privacy and availability", () => {
  it("returns only published fields from the public list", async () => {
    db.get.mockResolvedValueOnce([published, privateHabit]);
    const response = await get("/api/v1/habits");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.habits).toHaveLength(1);
    expect(body.habits[0].id).toBe("habit-public");
    expect(JSON.stringify(body)).not.toContain(aliceId);
    expect(JSON.stringify(body)).not.toContain("completion_log");
    expect(db.get).toHaveBeenCalledWith("habits", expect.objectContaining({ filters: { status: "eq.published" } }));
  });

  it("allows the mapped owner to read a private habit", async () => {
    db.get.mockResolvedValueOnce([privateHabit]);
    const response = await get("/api/v1/habits/habit-private", "alice");
    expect(response.status).toBe(200);
    expect((await response.json()).completion_log).toEqual(["2026-01-02"]);
    expect(identity.lookupMappedIdentity).toHaveBeenCalledWith(aliceId);
  });

  it("does not allow a different mapped user to read a private habit", async () => {
    db.get.mockResolvedValueOnce([privateHabit]);
    const response = await get("/api/v1/habits/habit-private", "bob");
    expect(response.status).toBe(403);
  });

  it("rejects a legacy non-UUID identity before exposing a private habit", async () => {
    db.get.mockResolvedValueOnce([privateHabit]);
    const response = await get("/api/v1/habits/habit-private", "legacy-firebase-user");
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("completion_log");
  });

  it("does not expose a private habit after an invalid identity", async () => {
    db.get.mockResolvedValueOnce([privateHabit]);
    const response = await get("/api/v1/habits/habit-private", "legacy-firebase-user");
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("2026-01-02");
  });

  it("rejects invalid private writes but preserves owner-authorized Habit erasure", async () => {
    const put = await fetch(base + "/api/v1/habits", {
      method: "PUT",
      headers: { ...auth("alice"), "content-type": "application/json" },
      body: JSON.stringify({ id: "habit-new", new_routine: "Read", anchor_habit: "Breakfast", timing: "after", reward: "Tea", topic: "learning", status: "published" }),
    });
    expect(put.status).toBe(400);

    const del = await fetch(base + "/api/v1/habits/habit-private", { method: "DELETE", headers: auth("alice") });
    expect(del.status).toBe(204);
    expect(db.rpc).toHaveBeenCalledWith("delete_private_habit_v1", {
      p_habit_id: "habit-private",
      p_author_id: aliceId,
    });
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.delete).not.toHaveBeenCalled();
  });

  it("rejects invalid list and search limits", async () => {
    expect((await get("/api/v1/habits?limit=500")).status).toBe(400);
    expect((await get("/api/v1/habits/search?q=read&limit=500")).status).toBe(400);
    expect(db.get).not.toHaveBeenCalled();
  });

  it("sends the habit search term as a plain-text FTS operand, unquoted", async () => {
    db.get.mockResolvedValueOnce([]);
    const response = await get("/api/v1/habits/search?q=" + encodeURIComponent("read,status.eq.private"));
    expect(response.status).toBe(200);
    expect(db.get).toHaveBeenCalledWith("habits", expect.objectContaining({
      filters: {
        status: "eq.published",
        // PostgREST does not unquote simple-operator operands, so a quoted
        // operand would search for literal `"` characters. `plfts` keeps the
        // comma/dot text as plain terms rather than to_tsquery syntax.
        new_routine: "plfts.read,status.eq.private",
      },
    }));
  });

  it("distinguishes an unavailable store from an empty catalogue", async () => {
    db.isConfigured.mockReturnValue(false);
    const response = await get("/api/v1/habits");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});
