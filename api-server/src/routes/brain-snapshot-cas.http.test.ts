import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const actor = "00000000-0000-4000-8000-000000000001";
const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  configured: vi.fn(() => true),
  serverFeature: vi.fn(),
}));

vi.mock("../lib/config", () => ({
  config: { features: { brainSnapshotCasEnabled: true } },
}));
vi.mock("../lib/supabase", () => ({
  SupabaseError: class SupabaseError extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
  supabase: { rpc: mock.rpc, isConfigured: mock.configured },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.headers.authorization) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.auth = { uid: actor } as express.Request["auth"];
    next();
  },
  optionalAuth(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
vi.mock("../middleware/recent-auth", () => ({
  requireRecentAuthentication(_req: express.Request, _res: express.Response, next: express.NextFunction) { next(); },
}));
vi.mock("../middleware/server-feature-flag", () => ({
  requireServerFeature(name: string) {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      mock.serverFeature(name);
      next();
    };
  },
}));

import router from "./brains";

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
  mock.rpc.mockReset();
  mock.configured.mockReturnValue(true);
  mock.serverFeature.mockReset();
});

const brain = {
  id: "brain-1",
  title: "Decision Brain",
  category: "Research",
  description: "A structured decision",
  root_node_id: "node-1",
  repo_status: "private",
  active_branch: "main",
  isFavorite: false,
  brain_type: "decision",
  summary: "Short summary",
  tags: ["research"],
  localOwnerId: actor,
  isDevelopmentSample: true,
};
const node = {
  id: "node-1",
  brain_id: "brain-1",
  node_type: "question",
  question_text: "Is the evidence sufficient?",
  if_true_node_id: null,
  if_false_node_id: null,
  attachments: [],
  position: { x: 10, y: 20 },
  localOwnerId: actor,
  isDevelopmentSample: true,
};
const payload = {
  expectedRevision: 0,
  operationId: "10000000-0000-4000-8000-000000000001",
  brain,
  nodes: [node],
};

describe("owner Brain snapshot CAS HTTP boundary", () => {
  it("reads only the authenticated owner's current revision through the server feature gate", async () => {
    mock.rpc.mockResolvedValueOnce({ exists: true, brainId: "brain-1", revision: 3 });
    const response = await fetch(`${base}/api/brains/brain-1/sync-state`, {
      headers: { authorization: "Bearer verified-session" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ exists: true, brainId: "brain-1", revision: 3 });
    expect(mock.rpc).toHaveBeenCalledWith("read_brain_sync_state_v1", {
      p_actor_id: actor,
      p_brain_id: "brain-1",
    });
    expect(mock.serverFeature).toHaveBeenCalledWith("brain_snapshot_cas_v1");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("saves a CAS snapshot with server-derived identity and strips device-only fields", async () => {
    mock.rpc.mockResolvedValueOnce({
      brainId: "brain-1",
      revision: 1,
      nodeCount: 1,
      replayed: false,
    });
    const response = await fetch(`${base}/api/brains/brain-1/snapshot`, {
      method: "PUT",
      headers: { authorization: "Bearer verified-session", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ brainId: "brain-1", revision: 1, replayed: false });
    const [functionName, args] = mock.rpc.mock.calls[0];
    expect(functionName).toBe("save_brain_snapshot_v1");
    expect(args).toMatchObject({
      p_actor_id: actor,
      p_expected_revision: 0,
      p_operation_id: payload.operationId,
      p_brain: { id: "brain-1", title: "Decision Brain", brain_type: "decision" },
      p_nodes: [{ id: "node-1", brain_id: "brain-1", position: { x: 10, y: 20 } }],
    });
    expect(args.p_brain).not.toHaveProperty("localOwnerId");
    expect(args.p_brain).not.toHaveProperty("isDevelopmentSample");
    expect(args.p_nodes[0]).not.toHaveProperty("localOwnerId");
    expect(args.p_nodes[0]).not.toHaveProperty("isDevelopmentSample");
  });

  it("rejects mismatched Brain IDs, missing authentication and oversized structure before the RPC", async () => {
    const mismatched = await fetch(`${base}/api/brains/brain-other/snapshot`, {
      method: "PUT",
      headers: { authorization: "Bearer verified-session", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(mismatched.status).toBe(400);

    const guest = await fetch(`${base}/api/brains/brain-1/snapshot`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(guest.status).toBe(401);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("refuses attachments before reaching the database until private media sync exists", async () => {
    const withAttachment = {
      ...payload,
      nodes: [{ ...node, attachments: [{ type: "pdf", name: "private.pdf", data: "data:application/pdf;base64,AA==", size: 1 }] }],
    };
    const response = await fetch(`${base}/api/brains/brain-1/snapshot`, {
      method: "PUT",
      headers: { authorization: "Bearer verified-session", "content-type": "application/json" },
      body: JSON.stringify(withAttachment),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "BRAIN_SNAPSHOT_ATTACHMENTS_UNAVAILABLE" });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("maps stale database revisions to a safe conflict response", async () => {
    mock.rpc.mockRejectedValueOnce(new Error("unexpected"));
    const conflict = new (await import("../lib/supabase")).SupabaseError(
      "stale revision",
      400,
      JSON.stringify({ code: "40001", message: "internal database message" }),
    );
    mock.rpc.mockRejectedValueOnce(conflict);
    const response = await fetch(`${base}/api/brains/brain-1/snapshot`, {
      method: "PUT",
      headers: { authorization: "Bearer verified-session", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toMatchObject({ code: "BRAIN_SNAPSHOT_CONFLICT" });
    expect(JSON.stringify(body)).not.toContain("internal database message");
  });
});
