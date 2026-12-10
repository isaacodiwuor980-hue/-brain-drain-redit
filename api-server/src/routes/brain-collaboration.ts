/**
 * Owner-controlled access to selected Brain-library material.
 *
 * This API is intentionally gated three ways: source-owned release approval,
 * deployment configuration and a database feature flag. It does not create
 * shared branches or merge edits;
 * those operations require the durable repository/commit API that follows
 * this grant layer.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();
const UUID = z.string().uuid();
const BrainId = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const Permission = z.enum(["view", "comment", "contribute", "review"]);
const GrantSchema = z.object({
  expertId: UUID,
  permission: Permission,
  expiresAt: z.string().datetime().optional(),
  operationId: UUID,
}).strict();
const RevokeSchema = z.object({ operationId: UUID }).strict();

interface AccessGrant {
  id: string;
  brainId: string;
  expertId: string;
  displayName: string;
  expertise: string;
  permission: z.infer<typeof Permission>;
  status: "active" | "revoked";
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string | null;
}

function featureGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.brainCollaboration || !config.features.brainCollaborationEnabled) {
    res.status(404).json({ error: "Brain collaboration is unavailable.", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("brain_collaboration_v1")(req, res, next);
}

function parseDatabaseError(error: unknown): { code: string } {
  if (!(error instanceof SupabaseError) || typeof error.body !== "string") return { code: "" };
  try {
    const parsed = JSON.parse(error.body) as Record<string, unknown>;
    return { code: typeof parsed.code === "string" ? parsed.code : "" };
  } catch {
    return { code: "" };
  }
}

function fail(res: Response, error: unknown, fallback: string): void {
  const { code } = parseDatabaseError(error);
  if (code === "42501") {
    res.status(403).json({ error: "You are not authorized to access this Brain collaboration resource.", code: "BRAIN_COLLABORATION_FORBIDDEN" });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Brain collaboration resource not found.", code: "BRAIN_COLLABORATION_NOT_FOUND" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid Brain collaboration request.", code: "INVALID_BRAIN_COLLABORATION_REQUEST" });
    return;
  }
  if (code === "40001" || code === "23505") {
    res.status(409).json({ error: "Brain collaboration changed in another request. Refresh and retry.", code: "BRAIN_COLLABORATION_CONFLICT" });
    return;
  }
  if (code === "55000") {
    res.status(409).json({ error: "This collaboration action is no longer valid for the current branch or proposal state. Refresh and review the latest version.", code: "BRAIN_COLLABORATION_STATE_CONFLICT" });
    return;
  }
  res.status(503).json({ error: fallback, code: "BRAIN_COLLABORATION_UNAVAILABLE" });
}

function requireStorage(res: Response): boolean {
  if (supabase.isConfigured()) return true;
  res.status(503).json({ error: "Brain collaboration storage is not configured.", code: "BRAIN_COLLABORATION_UNAVAILABLE" });
  return false;
}

// Verified Supabase Auth UUID is the only actor identity. The request body
// cannot choose owner_id or actor_id. Apply auth to these routes only; ordinary
// public Brain reads are handled by the existing Brain router.
router.get("/brains/shared", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_list_shared_v1", {
      p_actor_id: req.mappedUserId!,
    });
    if (!Array.isArray(result) || result.length > 100) {
      res.status(502).json({ error: "Shared Brain list unavailable." });
      return;
    }
    res.json({ brains: result, source: "supabase" });
  } catch (error) {
    fail(res, error, "Shared Brain list unavailable.");
  }
});

router.get("/brains/:id/collaboration", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const parsed = BrainId.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid Brain ID." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_read_detail_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: parsed.data,
    });
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      res.status(404).json({ error: "Shared Brain not found." });
      return;
    }
    res.json({ ...result as Record<string, unknown>, source: "supabase" });
  } catch (error) {
    fail(res, error, "Shared Brain unavailable.");
  }
});

router.get("/brains/:id/access-grants", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const parsed = BrainId.safeParse(req.params.id);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid Brain ID." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const grants = await supabase.rpc<unknown>("brain_collaboration_list_grants_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: parsed.data,
    });
    if (!Array.isArray(grants) || grants.length > 500) {
      res.status(502).json({ error: "Brain access grants unavailable." });
      return;
    }
    res.json({ grants: grants as AccessGrant[] });
  } catch (error) {
    fail(res, error, "Brain access grants unavailable.");
  }
});

router.post("/brains/:id/access-grants", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const parsed = GrantSchema.safeParse(req.body);
  if (!brain.success || !parsed.success) {
    res.status(400).json({ error: "Invalid Brain access grant request." });
    return;
  }
   if (parsed.data.expiresAt && Date.parse(parsed.data.expiresAt) <= Date.now()) {
    res.status(400).json({ error: "Grant expiry must be in the future." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_set_grant_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_expert_id: parsed.data.expertId,
      p_permission: parsed.data.permission,
      p_expires_at: parsed.data.expiresAt ?? null,
      p_operation_id: parsed.data.operationId,
    });
    res.status(200).json(result);
  } catch (error) {
    fail(res, error, "Brain access grant could not be saved.");
  }
});

router.delete("/brains/:id/access-grants/:grantId", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const grant = UUID.safeParse(req.params.grantId);
  const parsed = RevokeSchema.safeParse(req.body);
  if (!brain.success || !grant.success || !parsed.success) {
    res.status(400).json({ error: "Invalid Brain access revocation request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_revoke_grant_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_grant_id: grant.data,
      p_operation_id: parsed.data.operationId,
    });
    res.json(result);
  } catch (error) {
    fail(res, error, "Brain access could not be revoked.");
  }
});

const OperationSchema = z.object({ operationId: UUID }).strict();
const BranchSchema = z.object({ name: z.string().trim().min(1).max(80), operationId: UUID }).strict();
const CommitSchema = z.object({
  expectedHeadCommitId: UUID,
  message: z.string().trim().min(1).max(500),
  snapshot: z.record(z.string(), z.unknown()),
  operationId: UUID,
}).strict();
const ChangeRequestSchema = z.object({
  branchId: UUID,
  title: z.string().trim().min(1).max(160),
  description: z.string().max(20000).optional(),
  operationId: UUID,
}).strict();
const ResubmitChangeRequestSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().max(20000).optional(),
  operationId: UUID,
}).strict();
const ReviewCommentSchema = z.object({
  nodeId: z.string().trim().min(1).max(128).optional(),
  body: z.string().trim().min(1).max(10000),
  operationId: UUID,
}).strict();
const ReviewDecisionSchema = z.object({
  decision: z.enum(["changes_requested", "rejected"]),
  operationId: UUID,
}).strict();

router.post("/brains/:id/repository/init", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const parsed = OperationSchema.safeParse(req.body);
  if (!brain.success || !parsed.success) {
    res.status(400).json({ error: "Invalid Brain repository initialization request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_init_repository_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_operation_id: parsed.data.operationId,
    });
    res.status(200).json(result);
  } catch (error) {
    fail(res, error, "Brain repository could not be initialized.");
  }
});

router.post("/brains/:id/repository/sync-main", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const parsed = OperationSchema.safeParse(req.body);
  if (!brain.success || !parsed.success) {
    res.status(400).json({ error: "Invalid main repository sync request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_sync_main_snapshot_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_operation_id: parsed.data.operationId,
    });
    const value = result && typeof result === "object" && !Array.isArray(result)
      ? result as Record<string, unknown>
      : null;
    if (!value || value.brainId !== brain.data || !["updated", "unchanged"].includes(String(value.status)) ||
        typeof value.replayed !== "boolean" || !Number.isSafeInteger(value.conflictedRequests) ||
        Number(value.conflictedRequests) < 0) {
      res.status(502).json({ error: "Main repository sync result could not be verified." });
      return;
    }
    res.status(200).json(value);
  } catch (error) {
    fail(res, error, "Main Brain repository could not be synchronized.");
  }
});

router.get("/brains/:id/branches", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  if (!brain.success) {
    res.status(400).json({ error: "Invalid Brain ID." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_list_branches_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
    });
    if (!Array.isArray(result) || result.length > 250) {
      res.status(502).json({ error: "Brain branch list unavailable." });
      return;
    }
    res.json({ branches: result });
  } catch (error) {
    fail(res, error, "Brain branches could not be loaded.");
  }
});

router.post("/brains/:id/branches", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const parsed = BranchSchema.safeParse(req.body);
  if (!brain.success || !parsed.success) {
    res.status(400).json({ error: "Invalid Brain branch request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_create_branch_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_name: parsed.data.name,
      p_operation_id: parsed.data.operationId,
    });
    res.status(201).json(result);
  } catch (error) {
    fail(res, error, "Contributor branch could not be created.");
  }
});

router.get("/brains/:id/branches/:branchId", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const branchId = UUID.safeParse(req.params.branchId);
  if (!brain.success || !branchId.success) {
    res.status(400).json({ error: "Invalid Brain branch identifier." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_read_branch_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_branch_id: branchId.data,
    });
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      res.status(404).json({ error: "Brain branch not found." });
      return;
    }
    res.json(result);
  } catch (error) {
    fail(res, error, "Brain branch could not be loaded.");
  }
});

router.post("/brains/:id/branches/:branchId/commits", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const branchId = UUID.safeParse(req.params.branchId);
  const parsed = CommitSchema.safeParse(req.body);
  if (!brain.success || !branchId.success || !parsed.success) {
    res.status(400).json({ error: "Invalid Brain commit request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<Record<string, unknown>>("brain_collaboration_append_commit_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_branch_id: branchId.data,
      p_expected_head_commit_id: parsed.data.expectedHeadCommitId,
      p_message: parsed.data.message,
      p_snapshot: parsed.data.snapshot,
      p_operation_id: parsed.data.operationId,
    });
    res.status(result.status === "conflict" ? 409 : 200).json(result);
  } catch (error) {
    fail(res, error, "Brain commit could not be saved.");
  }
});

router.get("/brains/:id/change-requests", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  if (!brain.success) {
    res.status(400).json({ error: "Invalid Brain ID." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_list_change_requests_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
    });
    if (!Array.isArray(result)) {
      res.status(502).json({ error: "Change request list unavailable." });
      return;
    }
    res.json({ changeRequests: result });
  } catch (error) {
    fail(res, error, "Change requests could not be loaded.");
  }
});

router.post("/brains/:id/change-requests", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const brain = BrainId.safeParse(req.params.id);
  const parsed = ChangeRequestSchema.safeParse(req.body);
  if (!brain.success || !parsed.success) {
    res.status(400).json({ error: "Invalid change request." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_open_change_request_v1", {
      p_actor_id: req.mappedUserId!,
      p_brain_id: brain.data,
      p_source_branch_id: parsed.data.branchId,
      p_title: parsed.data.title,
      p_description: parsed.data.description ?? "",
      p_operation_id: parsed.data.operationId,
    });
    res.status(201).json(result);
  } catch (error) {
    fail(res, error, "Change request could not be opened.");
  }
});

router.get("/change-requests/:changeRequestId", requireAuth, requireMappedIdentity, featureGate, async (req, res) => {
  const changeRequestId = UUID.safeParse(req.params.changeRequestId);
  if (!changeRequestId.success) {
    res.status(400).json({ error: "Invalid change request identifier." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_get_change_request_v1", {
      p_actor_id: req.mappedUserId!,
      p_change_request_id: changeRequestId.data,
    });
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      res.status(404).json({ error: "Change request not found." });
      return;
    }
    res.json(result);
  } catch (error) {
    fail(res, error, "Change request could not be loaded.");
  }
});

router.post("/change-requests/:changeRequestId/resubmit", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const changeRequestId = UUID.safeParse(req.params.changeRequestId);
  const parsed = ResubmitChangeRequestSchema.safeParse(req.body);
  if (!changeRequestId.success || !parsed.success) {
    res.status(400).json({ error: "Invalid change-request resubmission." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<Record<string, unknown>>("brain_collaboration_resubmit_change_request_v1", {
      p_actor_id: req.mappedUserId!,
      p_change_request_id: changeRequestId.data,
      p_title: parsed.data.title,
      p_description: parsed.data.description ?? "",
      p_operation_id: parsed.data.operationId,
    });
    res.status(result.status === "conflicted" ? 409 : 200).json(result);
  } catch (error) {
    fail(res, error, "Requested Brain revisions could not be resubmitted.");
  }
});

router.post("/change-requests/:changeRequestId/comments", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const changeRequestId = UUID.safeParse(req.params.changeRequestId);
  const parsed = ReviewCommentSchema.safeParse(req.body);
  if (!changeRequestId.success || !parsed.success) {
    res.status(400).json({ error: "Invalid review comment." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_review_comment_v1", {
      p_actor_id: req.mappedUserId!,
      p_change_request_id: changeRequestId.data,
      p_node_id: parsed.data.nodeId ?? null,
      p_body: parsed.data.body,
      p_operation_id: parsed.data.operationId,
    });
    res.status(201).json(result);
  } catch (error) {
    fail(res, error, "Review comment could not be saved.");
  }
});

router.post("/change-requests/:changeRequestId/review", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const changeRequestId = UUID.safeParse(req.params.changeRequestId);
  const parsed = ReviewDecisionSchema.safeParse(req.body);
  if (!changeRequestId.success || !parsed.success) {
    res.status(400).json({ error: "Invalid change request review." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<unknown>("brain_collaboration_review_change_request_v1", {
      p_actor_id: req.mappedUserId!,
      p_change_request_id: changeRequestId.data,
      p_decision: parsed.data.decision,
      p_operation_id: parsed.data.operationId,
    });
    res.json(result);
  } catch (error) {
    fail(res, error, "Change request review could not be recorded.");
  }
});

router.post("/change-requests/:changeRequestId/merge", requireAuth, requireMappedIdentity, requireRecentAuthentication, featureGate, async (req, res) => {
  const changeRequestId = UUID.safeParse(req.params.changeRequestId);
  const parsed = OperationSchema.safeParse(req.body);
  if (!changeRequestId.success || !parsed.success) {
    res.status(400).json({ error: "Invalid change request merge." });
    return;
  }
  if (!requireStorage(res)) return;
  try {
    const result = await supabase.rpc<Record<string, unknown>>("brain_collaboration_merge_change_request_v1", {
      p_actor_id: req.mappedUserId!,
      p_change_request_id: changeRequestId.data,
      p_operation_id: parsed.data.operationId,
    });
    res.status(result.status === "conflicted" ? 409 : 200).json(result);
  } catch (error) {
    fail(res, error, "Change request could not be merged.");
  }
});

export default router;
