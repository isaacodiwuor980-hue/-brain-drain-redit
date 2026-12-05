import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  mappedUsers: {
    alice: "00000000-0000-4000-8000-000000000001",
  } as Record<string, string>,
  getOne: vi.fn(),
  rpc: vi.fn(),
  row: {
    user_id: "00000000-0000-4000-8000-000000000001",
    current_step: "profile",
    profile_completed_at: null,
    interests_completed_at: null,
    personality_completed_at: null,
    experts_completed_at: null,
    completed_at: null,
    scratch: {},
    revision: 0,
  } as Record<string, unknown>,
}));
vi.mock("../lib/supabase", () => ({
  supabase: {
    getOne: state.getOne,
    rpc: state.rpc,
  },
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const uid = req.header("x-synthetic-user");
    if (!uid) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid };
    next();
  },
}));
vi.mock("../middleware/identity-map", () => ({
  lookupMappedIdentity: vi.fn(async (subject: string) => state.mappedUsers[subject] ?? null),
  requireMappedIdentity(req: express.Request, res: express.Response, next: express.NextFunction) {
    const id = state.mappedUsers[req.auth?.uid ?? ""];
    if (!id) { res.status(403).json({ error: "Identity mapping required" }); return; }
    (req as express.Request & { mappedUserId?: string }).mappedUserId = id;
    next();
  },
}));
import router from "./onboarding";
import { SupabaseError } from "../lib/supabase";

const aliceId = "00000000-0000-4000-8000-000000000001";
const otherId = "00000000-0000-4000-8000-000000000002";
let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  state.row = {
    user_id: aliceId,
    current_step: "profile",
    profile_completed_at: null,
    interests_completed_at: null,
    personality_completed_at: null,
    experts_completed_at: null,
    completed_at: null,
    scratch: {},
    revision: 0,
  };
  state.getOne.mockResolvedValue(state.row);
  state.rpc.mockImplementation(async (_name: string, args: Record<string, unknown>) => ({
    ...state.row,
    user_id: args.p_user_id,
    current_step: args.p_next_step ?? "profile",
    revision: Number(args.p_expected_revision ?? -1) + 1,
    scratch: { ...(state.row.scratch as object), ...(args.p_scratch as object ?? {}) },
  }));
});
async function request(path: string, user: string, method = "GET", body?: unknown) {
  const response = await fetch(base + "/api/onboarding" + path, {
    method,
    headers: { "x-synthetic-user": user, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, body: await response.json() };
}

describe("versioned onboarding identity and persistence", () => {
  it("rejects unmapped subjects, including UUID-shaped values", async () => {
    const result = await request("", otherId);
    expect(result.response.status).toBe(403);
    expect(state.getOne).not.toHaveBeenCalled();
  });

  it("returns only the mapped user's server-owned scratch state and revision", async () => {
    state.row = { ...state.row, scratch: { displayName: "Alice", interests: ["engineering"] }, revision: 3 };
    const result = await request("", "alice");
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({
      currentStep: "profile",
      scratch: { displayName: "Alice", interests: ["engineering"] },
      revision: 3,
    });
    expect(state.getOne).toHaveBeenCalledWith("onboarding", expect.objectContaining({
      filters: { user_id: `eq.${aliceId}` },
    }));
    expect(JSON.stringify(result.body)).not.toContain(aliceId);
  });

  it("fails closed if PostgREST returns an onboarding row for another owner", async () => {
    state.getOne.mockResolvedValue({ ...state.row, user_id: otherId, scratch: { secret: "synthetic-private" } });
    const result = await request("", "alice");
    expect(result.response.status).toBe(502);
    expect(JSON.stringify(result.body)).not.toContain("synthetic-private");
  });

  it("creates only the mapped user's initial row through the atomic RPC", async () => {
    const result = await request("/start", "alice", "POST");
    expect(result.response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("start_onboarding_v1", { p_user_id: aliceId });
    expect(JSON.stringify(state.rpc.mock.calls)).not.toContain('"alice"');
  });

  it("rejects unversioned step updates before any database write", async () => {
    const result = await request("/step/interests", "alice", "PATCH", { scratch: { interests: ["engineering"] } });
    expect(result.response.status).toBe(400);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("passes the expected revision and only the current step's scratch data", async () => {
    const result = await request("/step/interests", "alice", "PATCH", {
      expectedRevision: 0,
      scratch: { interests: ["engineering", "design"] },
    });
    expect(result.response.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith("advance_onboarding_v1", {
      p_user_id: aliceId,
      p_expected_revision: 0,
      p_next_step: "interests",
      p_scratch: { interests: ["engineering", "design"] },
    });
    expect(result.body).toMatchObject({ currentStep: "interests", revision: 1 });
  });

  it("translates concurrent revision conflicts into HTTP 409 without leaking database details", async () => {
    state.rpc.mockRejectedValueOnce(new SupabaseError("private row details", 400, {
      code: "40001",
      message: "Onboarding revision conflict",
    }));
    const result = await request("/step/interests", "alice", "PATCH", {
      expectedRevision: 0,
      scratch: { interests: ["engineering"] },
    });
    expect(result.response.status).toBe(409);
    expect(result.body).toMatchObject({ code: "ONBOARDING_REVISION_CONFLICT" });
    expect(JSON.stringify(result.body)).not.toContain("private row details");
  });

  it("rejects invalid state transitions and oversized scratch before calling the RPC", async () => {
    let result = await request("/step/done", "alice", "PATCH", {
      expectedRevision: 0,
      scratch: { forged: true },
    });
    expect(result.response.status).toBe(400);
    result = await request("/step/interests", "alice", "PATCH", {
      expectedRevision: 0,
      scratch: { displayName: "x".repeat(20_000) },
    });
    expect(result.response.status).toBe(502);
  });
});
