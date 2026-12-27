import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

/**
 * XP route invariants:
 *   * amounts are never accepted from the client;
 *   * both endpoints are closed until their server feature flags are set;
 *   * a leaderboard is exactly what the ledger says — malformed rows are dropped,
 *     never invented.
 */

const state = vi.hoisted(() => ({
  sourceGate: false,
  envGate: false,
  ledgerFlag: { enabled: false },
  boardFlag: { enabled: false },
  auth: { uid: "00000000-0000-4000-8000-00000000000a" } as { uid?: string },
  rpc: vi.fn(),
}));

vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: {
    get xpLedger() {
      return state.sourceGate;
    },
  },
}));

vi.mock("../lib/config", () => ({
  config: {
    features: {
      get xpLedgerEnabled() {
        return state.envGate;
      },
    },
  },
}));

vi.mock("../lib/supabase", () => ({
  supabase: {
    isConfigured: () => true,
    getOne: async (_table: string, options: { filters?: { name?: string } }) => {
      const name = options?.filters?.name ?? "";
      if (name === "eq.xp_ledger_v1") return state.ledgerFlag;
      if (name === "eq.xp_leaderboard_v1") return state.boardFlag;
      return { enabled: false };
    },
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(
      message: string,
      public status: number,
      public body?: unknown,
    ) {
      super(message);
    }
  },
}));

vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!state.auth.uid) {
      res.status(401).json({ error: "Sign in required" });
      return;
    }
    req.auth = { uid: state.auth.uid };
    next();
  },
}));

const { SupabaseError } = await import("../lib/supabase");
const { default: router } = await import("./xp");

let server: Server;
let baseUrl = "";
const awardRow = {
  owner_id: "00000000-0000-4000-8000-00000000000a",
  action: "post_created",
  amount: 10,
  awarded_at: "2026-12-17T10:00:00.000Z",
  total: 35,
  replayed: false,
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

beforeEach(() => {
  vi.clearAllMocks();
  state.sourceGate = true;
  state.envGate = true;
  state.ledgerFlag = { enabled: false };
  state.boardFlag = { enabled: false };
  state.auth = { uid: "00000000-0000-4000-8000-00000000000a" };
  state.rpc.mockResolvedValue(awardRow);
});

const award = (body: unknown = { action: "post_created", idempotencyKey: "post-abc-123" }) =>
  fetch(`${baseUrl}/api/xp/events`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer session" },
    body: JSON.stringify(body),
  });

const board = (window = "weekly") =>
  fetch(`${baseUrl}/api/xp/leaderboard?window=${window}`, {
    headers: { authorization: "Bearer session" },
  });

describe("server-authoritative XP", () => {
  it("is closed while its source, env, or server flags are off", async () => {
    state.sourceGate = false;
    state.envGate = true;
    state.ledgerFlag = { enabled: true };
    state.boardFlag = { enabled: true };
    expect((await award()).status).toBe(404);
    expect((await board()).status).toBe(404);

    state.sourceGate = true;
    state.envGate = false;
    expect((await award()).status).toBe(404);
    expect((await board()).status).toBe(404);

    state.envGate = true;
    state.ledgerFlag = { enabled: false };
    state.boardFlag = { enabled: false };
    expect((await award()).status).toBe(404);
    expect((await board()).status).toBe(404);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("never accepts an amount from the client", async () => {
    state.ledgerFlag = { enabled: true };
    const tampered = await award({
      action: "post_created",
      idempotencyKey: "post-abc-123",
      amount: 999999,
    });
    expect(tampered.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();

    const honest = await award();
    expect(honest.status).toBe(201);
    expect(state.rpc).toHaveBeenCalledWith("award_xp_v1", {
      p_owner: "00000000-0000-4000-8000-00000000000a",
      p_action: "post_created",
      p_idempotency_key: "post-abc-123",
    });
  });

  it("rejects malformed actions and short idempotency keys", async () => {
    state.ledgerFlag = { enabled: true };
    expect((await award({ action: "POST Created", idempotencyKey: "post-abc-123" })).status).toBe(
      400,
    );
    expect((await award({ action: "post_created", idempotencyKey: "short" })).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("reports a replay as 200 rather than a second award", async () => {
    state.ledgerFlag = { enabled: true };
    state.rpc.mockResolvedValue({ ...awardRow, replayed: true });
    const response = await award();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ replayed: true, amount: 10 });
  });

  it("refuses to confirm an award the database did not return", async () => {
    state.ledgerFlag = { enabled: true };
    state.rpc.mockResolvedValue({ ...awardRow, amount: 0 });
    expect((await award()).status).toBe(503);
  });

  it("maps unknown actions and ineligible accounts", async () => {
    state.ledgerFlag = { enabled: true };
    state.rpc.mockRejectedValueOnce(
      new SupabaseError("bad action", 400, JSON.stringify({ code: "22023" })),
    );
    expect((await award()).status).toBe(400);

    state.rpc.mockRejectedValueOnce(
      new SupabaseError("denied", 403, JSON.stringify({ code: "42501" })),
    );
    expect((await award()).status).toBe(403);
  });

  it("returns an empty board rather than inventing one", async () => {
    state.boardFlag = { enabled: true };
    state.rpc.mockResolvedValue({ window: "weekly", since: null, entries: [] });
    const response = await board();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ window: "weekly", entries: [] });
    expect(state.rpc).toHaveBeenCalledWith("leaderboard_v1", { p_window: "weekly", p_limit: 20 });
  });

  it("drops malformed ranking rows", async () => {
    state.boardFlag = { enabled: true };
    state.rpc.mockResolvedValue({
      window: "weekly",
      entries: [
        { owner_id: "owner-a", score: 30, rank: 1 },
        { owner_id: "owner-b", score: "30", rank: 2 },
        { owner_id: null, score: 10, rank: 3 },
        null,
      ],
    });
    const response = await board();
    await expect(response.json()).resolves.toEqual({
      window: "weekly",
      entries: [{ ownerId: "owner-a", score: 30, rank: 1 }],
    });
  });

  it("rejects an unknown window", async () => {
    state.boardFlag = { enabled: true };
    expect((await board("monthly")).status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("reports an unavailable ledger instead of a zero score", async () => {
    state.ledgerFlag = { enabled: true };
    state.rpc.mockRejectedValueOnce(new Error("network"));
    expect((await award()).status).toBe(503);
  });
});
