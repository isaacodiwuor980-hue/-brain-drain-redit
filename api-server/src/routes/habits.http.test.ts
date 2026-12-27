import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  enabled: true,
  releaseApproved: true,
  dbFlagEnabled: true,
  configured: true,
  rpc: vi.fn(),
  get: vi.fn(),
  getOne: vi.fn(),
  mappedId: "00000000-0000-4000-8000-000000000001",
  habit: {
    id: "habit-1",
    author_id: "00000000-0000-4000-8000-000000000001",
    new_routine: "Read",
    anchor_habit: "Breakfast",
    timing: "after",
    reward: "Tea",
    topic: "learning",
    milestone_id: null,
    mission_id: null,
    completion_log: [],
    target_streak: 7,
    author_name: "Mapped User",
    status: "private",
    reviewer_id: null,
    published_at: null,
    created_at: "2026-12-05T07:00:00.000Z",
    updated_at: "2026-12-05T07:00:00.000Z",
  },
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get sharedHabits() { return state.releaseApproved; },
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get sharedHabitsEnabled() { return state.enabled; } } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => state.configured,
    rpc: state.rpc,
    get: state.get,
    getOne: state.getOne,
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    req.auth = { uid: state.mappedId, displayName: "Verified Member" };
    next();
  },
  optionalAuth(req: express.Request, _res: express.Response, next: express.NextFunction) {
    if (req.header("authorization")) {
      req.auth = { uid: state.mappedId, displayName: "Verified Member" };
    } else {
      req.auth = undefined;
    }
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn().mockResolvedValue(state.mappedId),
  requireMappedIdentity(req: express.Request, _res: express.Response, next: express.NextFunction) {
    (req as express.Request & { mappedUserId?: string }).mappedUserId = state.mappedId;
    next();
  },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature: () => (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!state.dbFlagEnabled) {
      res.status(404).json({ error: "Feature unavailable", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
}));

import router from "./habits";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.releaseApproved = true;
  state.dbFlagEnabled = true;
  state.configured = true;
  state.rpc.mockResolvedValue(undefined);
  state.getOne.mockResolvedValue(state.habit);
});

describe("private habit persistence route", () => {
  it("fails closed while the server or database feature gate is disabled", async () => {
    state.enabled = false;
    let response = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
      }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    expect(state.rpc).not.toHaveBeenCalled();

    state.enabled = true;
    state.dbFlagEnabled = false;
    response = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
      }),
    });
    expect(response.status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("blocks public Habit reads and writes while the source release approval is false", async () => {
    state.releaseApproved = false;
    for (const request of [
      fetch(`${baseUrl}/api/v1/habits`),
      fetch(`${baseUrl}/api/v1/habits/search?q=read`),
      fetch(`${baseUrl}/api/v1/habits/habit-1`),
      fetch(`${baseUrl}/api/v1/habits`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
        body: JSON.stringify({
          id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
          timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
        }),
      }),
    ]) {
      const response = await request;
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ code: "FEATURE_DISABLED" });
    }
    expect(state.get).not.toHaveBeenCalled();
    expect(state.getOne).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("keeps a private Habit detail available to its mapped owner while shared gates are off", async () => {
    state.enabled = false;
    state.releaseApproved = false;
    state.dbFlagEnabled = false;
    state.get.mockResolvedValueOnce([state.habit]);

    const response = await fetch(`${baseUrl}/api/v1/habits/habit-1`, {
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      id: "habit-1",
      status: "private",
      completion_log: [],
    });
    expect(state.get).toHaveBeenCalledWith("habits", expect.objectContaining({
      filters: { id: "eq.habit-1", author_id: `eq.${state.mappedId}` },
    }));
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("keeps private owner reads and deletion available while shared Habit gates are disabled", async () => {
    state.enabled = false;
    state.releaseApproved = false;
    state.dbFlagEnabled = false;
    state.get.mockResolvedValueOnce([]);

    const mine = await fetch(`${baseUrl}/api/v1/habits/mine`, {
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(mine.status).toBe(200);
    expect(mine.headers.get("cache-control")).toBe("no-store");
    expect(await mine.json()).toEqual({ habits: [], source: "supabase" });
    expect(state.get).toHaveBeenCalledWith("habits", expect.objectContaining({
      filters: { author_id: `eq.${state.mappedId}` },
    }));

    state.rpc.mockResolvedValueOnce(true);
    const deleted = await fetch(`${baseUrl}/api/v1/habits/habit-1`, {
      method: "DELETE",
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(deleted.status).toBe(204);
    expect(state.rpc).toHaveBeenCalledWith("delete_private_habit_v1", {
      p_habit_id: "habit-1",
      p_author_id: state.mappedId,
    });
  });

  it("saves private habits with the canonical Supabase Auth UUID and verified display name", async () => {
    const response = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
      }),
    });
    expect(response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("save_private_habit_v1", expect.objectContaining({
      p_author_id: state.mappedId,
      p_author_name: "Verified Member",
      p_habit_id: "habit-1",
      p_completion_log: [],
    }));
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain("supabase-token");
  });

  it("accepts valid ISO completion dates and rejects malformed dates", async () => {
    const valid = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-2", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning",
        completionLog: ["2026-12-04", "2026-12-05"], targetStreak: 7,
      }),
    });
    expect(valid.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("save_private_habit_v1", expect.objectContaining({
      p_completion_log: ["2026-12-04", "2026-12-05"],
    }));

    state.rpc.mockClear();
    const invalid = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-3", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning",
        completionLog: ["yesterday"], targetStreak: 7,
      }),
    });
    expect(invalid.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("rejects forged moderation or ownership fields", async () => {
    const response = await fetch(`${baseUrl}/api/v1/habits`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: "Bearer supabase-token" },
      body: JSON.stringify({
        id: "habit-1", newRoutine: "Read", anchorHabit: "Breakfast",
        timing: "after", reward: "Tea", topic: "learning", completionLog: [], targetStreak: 7,
        authorId: "attacker", reviewerId: "attacker", status: "published",
      }),
    });
    expect(response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("deletes only a private habit owned by the mapped UUID", async () => {
    state.rpc.mockResolvedValueOnce(true);
    const response = await fetch(`${baseUrl}/api/v1/habits/habit-1`, {
      method: "DELETE",
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(response.status).toBe(204);
    expect(state.rpc).toHaveBeenCalledWith("delete_private_habit_v1", {
      p_habit_id: "habit-1",
      p_author_id: state.mappedId,
    });

    state.rpc.mockResolvedValueOnce(false);
    const missing = await fetch(`${baseUrl}/api/v1/habits/habit-1`, {
      method: "DELETE",
      headers: { authorization: "Bearer supabase-token" },
    });
    expect(missing.status).toBe(404);
  });
});
