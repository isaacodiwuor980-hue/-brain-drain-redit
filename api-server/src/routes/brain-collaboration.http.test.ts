import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  supabase: {
    rpc: vi.fn(),
    getOne: vi.fn(),
    isConfigured: vi.fn(() => true),
  },
  flags: { enabled: true, codeGate: true },
}));
vi.mock("../lib/supabase", () => ({
  supabase: state.supabase,
  SupabaseError: class extends Error {
    constructor(message: string, public status: number, public body?: unknown) { super(message); }
  },
}));
vi.mock("../lib/config", () => ({
  config: { features: { get brainCollaborationEnabled() { return state.flags.codeGate; } } },
}));
vi.mock("../middleware/auth", () => ({
  requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const subject = req.headers.authorization?.replace("Bearer ", "");
    if (!subject) { res.status(401).json({ error: "Authentication required" }); return; }
    const uid = subject === "owner"
      ? "00000000-0000-4000-8000-000000000001"
      : subject === "expert"
        ? "00000000-0000-4000-8000-000000000002"
        : subject;
    const rawAuthTime = req.headers["x-test-auth-time"];
    const authTime = typeof rawAuthTime === "string" ? Number(rawAuthTime) : Math.floor(Date.now() / 1000);
    req.auth = { uid, authTime } as express.Request["auth"];
    next();
  },
}));
vi.mock("../middleware/recent-auth", () => ({
  requireRecentAuthentication(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!req.auth?.authTime || Math.floor(Date.now() / 1000) - req.auth.authTime > 300) {
      res.status(403).json({ error: "Recent authentication required" });
      return;
    }
    next();
  },
}));

import { SupabaseError } from "../lib/supabase";
import router from "./brain-collaboration";

const ownerId = "00000000-0000-4000-8000-000000000001";
const expertId = "20000000-0000-4000-8000-000000000001";
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  state.flags.codeGate = true;
  state.flags.enabled = true;
  state.supabase.isConfigured.mockReturnValue(true);
  state.supabase.getOne.mockImplementation(async (table: string) =>
    table === "server_feature_flags" ? { enabled: state.flags.enabled } : null,
  );
  state.supabase.rpc.mockResolvedValue({ ok: true });
});

const auth = (user: "owner" | "expert") => ({ authorization: `Bearer ${user}` });
const brainId = "text-brain-id";
const operationId = "10000000-0000-4000-8000-000000000001";

describe("Brain collaboration access API", () => {
  it("fails closed unless both the code and database feature gates are enabled", async () => {
    state.flags.codeGate = false;
    const codeOff = await fetch(`${base}/api/brains/shared`, { headers: auth("expert") });
    expect(codeOff.status).toBe(404);
    expect(state.supabase.getOne).not.toHaveBeenCalled();
    state.flags.codeGate = true;
    state.flags.enabled = false;
    const databaseOff = await fetch(`${base}/api/brains/shared`, { headers: auth("expert") });
    expect(databaseOff.status).toBe(404);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

  it("requires a verified authenticated identity before listing shared Brains", async () => {
    expect((await fetch(`${base}/api/brains/shared`)).status).toBe(401);
    const invalid = await fetch(`${base}/api/brains/shared`, { headers: { authorization: "Bearer not-a-uuid" } });
    expect(invalid.status).toBe(403);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

  it("lists only the caller's shared Brain summaries using the server-derived identity", async () => {
    state.supabase.rpc.mockResolvedValueOnce([{ brain: { id: brainId }, grant: { permission: "view" } }]);
    const response = await fetch(`${base}/api/brains/shared`, { headers: auth("expert") });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ brains: [{ brain: { id: brainId } }], source: "supabase" });
    expect(state.supabase.rpc).toHaveBeenCalledWith("brain_collaboration_list_shared_v1", { p_actor_id: "00000000-0000-4000-8000-000000000002" });
  });

  it("loads a shared Brain by the verified caller's identity, never a body-supplied actor", async () => {
    state.supabase.rpc.mockResolvedValueOnce({
      brain: { id: brainId }, nodes: [], access: { permission: "comment" },
    });
    const response = await fetch(`${base}/api/brains/${brainId}/collaboration`, { headers: auth("expert") });
    expect(response.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenCalledWith("brain_collaboration_read_detail_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
    });
  });

  it("lets the owner list grants for one selected Brain", async () => {
    state.supabase.rpc.mockResolvedValueOnce([{ id: "grant-1", expertId, displayName: "Verified Expert", expertise: "Systems", permission: "contribute" }]);
    const response = await fetch(`${base}/api/brains/${brainId}/access-grants`, { headers: auth("owner") });
    expect(response.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenCalledWith("brain_collaboration_list_grants_v1", {
      p_actor_id: ownerId,
      p_brain_id: brainId,
    });
  });

  it("validates verified expert profile identifiers and permission values", async () => {
    const self = await fetch(`${base}/api/brains/${brainId}/access-grants`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ expertId: "not-a-uuid", permission: "view", operationId }),
    });
    expect(self.status).toBe(400);
    const invalidPermission = await fetch(`${base}/api/brains/${brainId}/access-grants`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ expertId, permission: "admin", operationId }),
    });
    expect(invalidPermission.status).toBe(400);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

  it("grants only the submitted Brain scope and derives owner identity from Supabase Auth", async () => {
    state.supabase.rpc.mockResolvedValueOnce({ grant: { id: "grant-1", permission: "contribute" }, replayed: false });
    const response = await fetch(`${base}/api/brains/${brainId}/access-grants`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({
        expertId,
        permission: "contribute",
        operationId,
       }),
    });
    expect(response.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenCalledWith("brain_collaboration_set_grant_v1", {
      p_actor_id: ownerId,
      p_brain_id: brainId,
      p_expert_id: expertId,
      p_permission: "contribute",
      p_expires_at: null,
      p_operation_id: operationId,
    });
  });

  it("requires recent authentication for grant mutations", async () => {
    const response = await fetch(`${base}/api/brains/${brainId}/access-grants`, {
      method: "POST",
      headers: { ...auth("owner"), "x-test-auth-time": String(Math.floor(Date.now() / 1000) - 600), "content-type": "application/json" },
      body: JSON.stringify({ expertId, permission: "view", operationId }),
    });
    expect(response.status).toBe(403);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

  it("revokes one grant with an idempotency operation ID", async () => {
    state.supabase.rpc.mockResolvedValueOnce({ grantId: "20000000-0000-4000-8000-000000000001", status: "revoked" });
    const grantId = "20000000-0000-4000-8000-000000000001";
    const response = await fetch(`${base}/api/brains/${brainId}/access-grants/${grantId}`, {
      method: "DELETE",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(response.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenCalledWith("brain_collaboration_revoke_grant_v1", {
      p_actor_id: ownerId,
      p_brain_id: brainId,
      p_grant_id: grantId,
      p_operation_id: operationId,
    });
  });

  it("maps database authorization failures without leaking database details", async () => {
    state.supabase.rpc.mockRejectedValueOnce(new SupabaseError(
      "Database authorization failure",
      400,
      JSON.stringify({ code: "42501", message: "internal authorization detail" }),
    ));
    const response = await fetch(`${base}/api/brains/${brainId}/access-grants`, { headers: auth("expert") });
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("internal authorization detail");
  });
});
