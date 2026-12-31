import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  supabase: {
    rpc: vi.fn(),
    getOne: vi.fn(),
    isConfigured: vi.fn(() => true),
  },
  flags: { enabled: true, codeGate: true, sourceGate: true },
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
vi.mock("../lib/content-release-gates", () => ({
  CONTENT_RELEASE_GATES: { get brainCollaboration() { return state.flags.sourceGate; } },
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
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve())); });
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
  state.flags.sourceGate = true;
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
  it("cannot be enabled by environment or database flags without source approval", async () => {
    state.flags.codeGate = true;
    state.flags.enabled = true;
    state.flags.sourceGate = false;
    const response = await fetch(`${base}/api/brains/shared`, { headers: auth("expert") });
    expect(response.status).toBe(404);
    expect(state.supabase.getOne).not.toHaveBeenCalled();
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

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

  it("lists branches through the grant-scoped branch RPC", async () => {
    const branchId = "20000000-0000-4000-8000-000000000041";
    state.supabase.rpc.mockResolvedValueOnce([
      { id: "main", brainId, name: "main", isMain: true, state: "active" },
      { id: branchId, brainId, name: "expert/analysis", isMain: false, state: "active" },
    ]);
    const response = await fetch(`${base}/api/brains/${brainId}/branches`, { headers: auth("expert") });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ branches: [{ name: "main" }, { id: branchId, name: "expert/analysis" }] });
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_list_branches_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
    });
  });

  it("routes owner initialization and contributor branch operations through verified identity", async () => {
    const branchId = "20000000-0000-4000-8000-000000000011";
    const commitId = "20000000-0000-4000-8000-000000000012";

    state.supabase.rpc.mockResolvedValueOnce({ branchId, commitId, replayed: false });
    const initialized = await fetch(`${base}/api/brains/${brainId}/repository/init`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(initialized.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_init_repository_v1", {
      p_actor_id: ownerId,
      p_brain_id: brainId,
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce({ branchId, brainId, name: "expert/analysis", baseCommitId: commitId, headCommitId: commitId, replayed: false });
    const created = await fetch(`${base}/api/brains/${brainId}/branches`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ name: "expert/analysis", operationId }),
    });
    expect(created.status).toBe(201);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_create_branch_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
      p_name: "expert/analysis",
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce({
      branch: { id: branchId, brainId, name: "expert/analysis", headCommitId: commitId },
      commit: { id: commitId, snapshot: { brain: { id: brainId }, nodes: [] } },
    });
    const loaded = await fetch(`${base}/api/brains/${brainId}/branches/${branchId}`, { headers: auth("expert") });
    expect(loaded.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_read_branch_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
      p_branch_id: branchId,
    });
  });

  it("routes commit, change-request, review and merge operations through the collaboration RPCs", async () => {
    const branchId = "20000000-0000-4000-8000-000000000021";
    const changeRequestId = "20000000-0000-4000-8000-000000000022";
    const snapshot = { brain: { id: brainId, title: "Updated" }, nodes: [] };

    state.supabase.rpc.mockResolvedValueOnce({ status: "committed", branchId, commitId: "20000000-0000-4000-8000-000000000023" });
    const committed = await fetch(`${base}/api/brains/${brainId}/branches/${branchId}/commits`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ expectedHeadCommitId: "20000000-0000-4000-8000-000000000024", message: "Improve the answer", snapshot, operationId }),
    });
    expect(committed.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_append_commit_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
      p_branch_id: branchId,
      p_expected_head_commit_id: "20000000-0000-4000-8000-000000000024",
      p_message: "Improve the answer",
      p_snapshot: snapshot,
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce({ changeRequestId, status: "open", replayed: false });
    const opened = await fetch(`${base}/api/brains/${brainId}/change-requests`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ branchId, title: "Proposed solution", description: "Why this helps", operationId }),
    });
    expect(opened.status).toBe(201);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_open_change_request_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
      p_source_branch_id: branchId,
      p_title: "Proposed solution",
      p_description: "Why this helps",
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce([{ id: changeRequestId, status: "open" }]);
    const listed = await fetch(`${base}/api/brains/${brainId}/change-requests`, { headers: auth("owner") });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ changeRequests: [{ id: changeRequestId }] });

    state.supabase.rpc.mockResolvedValueOnce({ request: { id: changeRequestId }, baseSnapshot: snapshot, proposedSnapshot: snapshot, comments: [] });
    const detail = await fetch(`${base}/api/change-requests/${changeRequestId}`, { headers: auth("owner") });
    expect(detail.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_get_change_request_v1", {
      p_actor_id: ownerId,
      p_change_request_id: changeRequestId,
    });

    state.supabase.rpc.mockResolvedValueOnce({ commentId: "comment-1", changeRequestId, replayed: false });
    const comment = await fetch(`${base}/api/change-requests/${changeRequestId}/comments`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ nodeId: "node-1", body: "Add supporting evidence", operationId }),
    });
    expect(comment.status).toBe(201);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_review_comment_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_change_request_id: changeRequestId,
      p_node_id: "node-1",
      p_body: "Add supporting evidence",
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce({ changeRequestId, status: "changes_requested", replayed: false });
    const reviewed = await fetch(`${base}/api/change-requests/${changeRequestId}/review`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ decision: "changes_requested", operationId }),
    });
    expect(reviewed.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_review_change_request_v1", {
      p_actor_id: ownerId,
      p_change_request_id: changeRequestId,
      p_decision: "changes_requested",
      p_operation_id: operationId,
    });

    state.supabase.rpc.mockResolvedValueOnce({ status: "merged", changeRequestId, commitId: "commit-merge" });
    const merged = await fetch(`${base}/api/change-requests/${changeRequestId}/merge`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(merged.status).toBe(200);
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_merge_change_request_v1", {
      p_actor_id: ownerId,
      p_change_request_id: changeRequestId,
      p_operation_id: operationId,
    });
  });

  it("resubmits requested changes through the original proposal ID", async () => {
    const changeRequestId = "20000000-0000-4000-8000-000000000051";
    state.supabase.rpc.mockResolvedValueOnce({
      status: "open",
      changeRequestId,
      sourceCommitId: "20000000-0000-4000-8000-000000000052",
      baseTargetCommitId: "20000000-0000-4000-8000-000000000053",
      replayed: false,
    });
    const response = await fetch(`${base}/api/change-requests/${changeRequestId}/resubmit`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ title: "Revised proposal", description: "Addressed owner feedback", operationId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "open", changeRequestId, replayed: false });
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_resubmit_change_request_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_change_request_id: changeRequestId,
      p_title: "Revised proposal",
      p_description: "Addressed owner feedback",
      p_operation_id: operationId,
    });
  });

  it("maps a resubmission with no new commit to a safe HTTP conflict", async () => {
    const changeRequestId = "20000000-0000-4000-8000-000000000071";
    state.supabase.rpc.mockRejectedValueOnce(new SupabaseError(
      "The branch has no new commit",
      400,
      JSON.stringify({ code: "55000", message: "internal proposal state detail" }),
    ));
    const response = await fetch(`${base}/api/change-requests/${changeRequestId}/resubmit`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ title: "Revised proposal", operationId }),
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toMatchObject({ code: "BRAIN_COLLABORATION_STATE_CONFLICT" });
    expect(JSON.stringify(body)).not.toContain("internal proposal state detail");
  });

  it("returns HTTP conflict when the main branch moved before proposal resubmission", async () => {
    const changeRequestId = "20000000-0000-4000-8000-000000000061";
    state.supabase.rpc.mockResolvedValueOnce({
      status: "conflicted",
      changeRequestId,
      expectedTargetCommitId: "20000000-0000-4000-8000-000000000062",
      currentTargetCommitId: "20000000-0000-4000-8000-000000000063",
      replayed: false,
    });
    const response = await fetch(`${base}/api/change-requests/${changeRequestId}/resubmit`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ title: "Revised proposal", operationId }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ status: "conflicted", changeRequestId });
  });

  it("returns HTTP conflict when a contributor commit loses the branch-head compare-and-swap", async () => {
    const branchId = "20000000-0000-4000-8000-000000000031";
    const expectedHeadCommitId = "20000000-0000-4000-8000-000000000032";
    const currentHeadCommitId = "20000000-0000-4000-8000-000000000033";
    state.supabase.rpc.mockResolvedValueOnce({ status: "conflict", expectedHeadCommitId, currentHeadCommitId });
    const response = await fetch(`${base}/api/brains/${brainId}/branches/${branchId}/commits`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ expectedHeadCommitId, message: "Concurrent edit", snapshot: { brain: { id: brainId }, nodes: [] }, operationId }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ status: "conflict", expectedHeadCommitId, currentHeadCommitId });
  });

  it("syncs an owner-saved Brain snapshot into main through the authenticated route", async () => {
    state.supabase.rpc.mockResolvedValueOnce({
      status: "updated",
      brainId,
      branchId: "20000000-0000-4000-8000-000000000081",
      previousCommitId: "20000000-0000-4000-8000-000000000082",
      commitId: "20000000-0000-4000-8000-000000000083",
      conflictedRequests: 2,
      replayed: false,
    });
    const response = await fetch(`${base}/api/brains/${brainId}/repository/sync-main`, {
      method: "POST",
      headers: { ...auth("owner"), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "updated",
      brainId,
      conflictedRequests: 2,
      replayed: false,
    });
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_sync_main_snapshot_v1", {
      p_actor_id: ownerId,
      p_brain_id: brainId,
      p_operation_id: operationId,
    });
  });

  it("does not allow an expert to sync the owner's main snapshot", async () => {
    state.supabase.rpc.mockRejectedValueOnce(new SupabaseError(
      "Owner only",
      400,
      JSON.stringify({ code: "42501", message: "internal owner detail" }),
    ));
    const response = await fetch(`${base}/api/brains/${brainId}/repository/sync-main`, {
      method: "POST",
      headers: { ...auth("expert"), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("internal owner detail");
    expect(state.supabase.rpc).toHaveBeenLastCalledWith("brain_collaboration_sync_main_snapshot_v1", {
      p_actor_id: "00000000-0000-4000-8000-000000000002",
      p_brain_id: brainId,
      p_operation_id: operationId,
    });
  });

  it("requires recent authentication for main snapshot sync", async () => {
    const response = await fetch(`${base}/api/brains/${brainId}/repository/sync-main`, {
      method: "POST",
      headers: {
        ...auth("owner"),
        "x-test-auth-time": String(Math.floor(Date.now() / 1000) - 600),
        "content-type": "application/json",
      },
      body: JSON.stringify({ operationId }),
    });
    expect(response.status).toBe(403);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
  });

  it("requires recent authentication for repository initialization", async () => {
    const response = await fetch(`${base}/api/brains/${brainId}/repository/init`, {
      method: "POST",
      headers: { ...auth("owner"), "x-test-auth-time": String(Math.floor(Date.now() / 1000) - 600), "content-type": "application/json" },
      body: JSON.stringify({ operationId }),
    });
    expect(response.status).toBe(403);
    expect(state.supabase.rpc).not.toHaveBeenCalled();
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
