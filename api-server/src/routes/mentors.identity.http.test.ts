import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  mentorshipEnabled: false,
  databaseFlag: true,
  sourceGate: true,
  db: {
    get: vi.fn(),
    getOne: vi.fn(),
    rpc: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    isConfigured: vi.fn(() => true),
  },
}));

vi.mock("../lib/config", () => ({
  config: { features: { get mentorshipEnabled() { return state.mentorshipEnabled; } } },
}));
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { get mentorship() { return state.sourceGate; } },
}));
vi.mock("../lib/supabase", () => ({
  supabase: state.db,
  SupabaseError: class MockSupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const uid = req.header("x-synthetic-user");
    if (!uid) { res.status(401).json({ error: "Authentication required" }); return; }
    req.auth = { uid: testAuthUid(uid) };
    next();
  },
}));

import router from "./mentors";
import { SupabaseError } from "../lib/supabase";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const outsider = "not-a-supabase-uuid";
const testAuthUid = (value: string) => value === "alice" ? alice : value === "bob" ? bob : value;
const expertId = "10000000-0000-4000-8000-000000000001";
const mentorshipId = "20000000-0000-4000-8000-000000000001";
const operationId = "30000000-0000-4000-8000-000000000001";
const transitionOperationId = "30000000-0000-4000-8000-000000000002";

let server: Server;
let base: string;

const row = (overrides: Record<string, unknown> = {}) => ({
  id: mentorshipId,
  expert_id: expertId,
  mentor_user_id: bob,
  mentee_user_id: alice,
  topic_id: "learning",
  status: "requested",
  goal: "Learn systems design",
  started_at: null,
  ends_at: null,
  completed_at: null,
  completion_notes: null,
  created_at: "2026-12-05T10:00:00.000Z",
  revision: 0,
  replayed: false,
  ...overrides,
});

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.mentorshipEnabled = false;
  state.databaseFlag = true;
  state.sourceGate = true;
  state.db.isConfigured.mockReturnValue(true);
  state.db.get.mockResolvedValue([]);
  state.db.getOne.mockImplementation(async (table: string, _options: { filters?: Record<string, string> }) => {
    if (table === "server_feature_flags") return { enabled: state.databaseFlag };
    return null;
  });
  state.db.rpc.mockResolvedValue(row());
});

async function request(user: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(base + "/api/mentors" + path, {
    method,
    headers: {
      "x-synthetic-user": user,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, body: response.status === 204 ? null : await response.json() };
}

const createBody = {
  expertId,
  topicId: "learning",
  goal: "Learn systems design",
  operationId,
};

describe("mentorship mapped identity, feature gates and atomic writes", () => {
  it("rejects malformed legacy identity subjects before database reads", async () => {
    const { response } = await request(outsider, "/me/mentee");
    expect(response.status).toBe(403);
    expect(state.db.get).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("scopes reads by server-resolved owner for both participant roles", async () => {
    state.db.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await request("alice", "/me/mentee")).response.status).toBe(200);
    expect(state.db.get).toHaveBeenCalledWith("mentors", expect.objectContaining({
      filters: { mentee_user_id: `eq.${alice}` },
    }));
    expect((await request("bob", "/me/mentor")).response.status).toBe(200);
    expect(state.db.get).toHaveBeenCalledWith("mentors", expect.objectContaining({
      filters: { mentor_user_id: `eq.${bob}` },
    }));
  });

  it("does not expose a mismatched row returned by the privileged database client", async () => {
    state.db.get.mockResolvedValueOnce([row({ mentee_user_id: bob, goal: "synthetic secret" })]);
    const { response, body } = await request("alice", "/me/mentee");
    expect(response.status).toBe(503);
    expect(JSON.stringify(body)).not.toContain("synthetic secret");
  });

  it("keeps every mutation disabled until the deployment gate is enabled", async () => {
    const create = await request("alice", "", "POST", createBody);
    const accept = await request("bob", `/${mentorshipId}/accept`, "POST", {
      expectedRevision: 0, operationId: transitionOperationId,
    });
    expect(create.response.status).toBe(404);
    expect(accept.response.status).toBe(404);
    expect(state.db.rpc).not.toHaveBeenCalled();
  });

  it("requires the independent database flag even when deployment config is enabled", async () => {
    state.mentorshipEnabled = true;
    state.databaseFlag = false;
    const { response } = await request("alice", "", "POST", createBody);
    expect(response.status).toBe(404);
    expect(state.db.rpc).not.toHaveBeenCalled();
  });

  it("cannot be enabled by deployment and database flags without source approval", async () => {
    state.mentorshipEnabled = true;
    state.databaseFlag = true;
    state.sourceGate = false;
    const { response } = await request("alice", "", "POST", createBody);
    expect(response.status).toBe(404);
    expect(state.db.getOne).not.toHaveBeenCalled();
    expect(state.db.rpc).not.toHaveBeenCalled();
  });

  it("creates a request with the mapped mentee UUID and a stable operation ID", async () => {
    state.mentorshipEnabled = true;
    state.db.rpc.mockResolvedValueOnce(row());
    const { response, body } = await request("alice", "", "POST", createBody);
    expect(response.status).toBe(201);
    expect(body.mentorship).toMatchObject({ id: mentorshipId, status: "requested", revision: 0 });
    expect(state.db.rpc).toHaveBeenCalledWith("create_mentorship_request_v1", {
      p_mentee_user_id: alice,
      p_expert_id: expertId,
      p_topic_id: "learning",
      p_goal: "Learn systems design",
      p_ends_at: null,
      p_operation_id: operationId,
    });
    expect(state.db.insert).not.toHaveBeenCalled();
    expect(state.db.update).not.toHaveBeenCalled();
  });

  it("returns 200 for an idempotent replay", async () => {
    state.mentorshipEnabled = true;
    state.db.rpc.mockResolvedValueOnce(row({ replayed: true }));
    const { response, body } = await request("alice", "", "POST", createBody);
    expect(response.status).toBe(200);
    expect(body.mentorship.replayed).toBe(true);
  });

  it("uses the expected revision and operation ID for lifecycle transitions", async () => {
    state.mentorshipEnabled = true;
    state.db.rpc.mockResolvedValueOnce(row({ status: "accepted", revision: 1 }));
    const { response, body } = await request("bob", `/${mentorshipId}/accept`, "POST", {
      expectedRevision: 0,
      operationId: transitionOperationId,
    });
    expect(response.status).toBe(200);
    expect(body.mentorship).toMatchObject({ status: "accepted", revision: 1 });
    expect(state.db.rpc).toHaveBeenCalledWith("transition_mentorship_v1", {
      p_actor_id: bob,
      p_mentorship_id: mentorshipId,
      p_action: "accept",
      p_expected_revision: 0,
      p_operation_id: transitionOperationId,
      p_completion_notes: null,
    });
  });

  it("rejects malformed body and transition parameters before calling the database", async () => {
    state.mentorshipEnabled = true;
    expect((await request("alice", "", "POST", { ...createBody, unexpected: true })).response.status).toBe(400);
    expect((await request("bob", `/${mentorshipId}/accept`, "POST", {
      expectedRevision: -1, operationId: transitionOperationId,
    })).response.status).toBe(400);
    expect((await request("bob", "/not-a-uuid/accept", "POST", {
      expectedRevision: 0, operationId: transitionOperationId,
    })).response.status).toBe(400);
    expect(state.db.rpc).not.toHaveBeenCalled();
  });

  it("maps revision conflicts to a safe 409 without returning database internals", async () => {
    state.mentorshipEnabled = true;
    state.db.rpc.mockRejectedValueOnce(new SupabaseError(
      "private row payload",
      409,
      JSON.stringify({ code: "40001", message: "private row payload" }),
    ));
    const { response, body } = await request("bob", `/${mentorshipId}/accept`, "POST", {
      expectedRevision: 0, operationId: transitionOperationId,
    });
    expect(response.status).toBe(409);
    expect(body.code).toBe("MENTORSHIP_REVISION_CONFLICT");
    expect(JSON.stringify(body)).not.toContain("private row payload");
  });

  it("rejects non-Supabase legacy subjects before database reads", async () => {
    const { response, body } = await request("legacy-firebase-subject", "/me/mentor");
    expect(response.status).toBe(403);
    expect(body).toEqual({ error: "Authenticated account identity is invalid" });
    expect(state.db.get).not.toHaveBeenCalled();
  });
});
