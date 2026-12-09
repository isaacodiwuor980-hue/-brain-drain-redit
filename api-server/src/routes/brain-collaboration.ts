/**
 * Owner-controlled access to selected Brain-library material.
 *
 * This API is intentionally gated twice: a code-owned environment switch and
 * a database feature flag. It does not create shared branches or merge edits;
 * those operations require the durable repository/commit API that follows
 * this grant layer.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { config } from "../lib/config";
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
  collaboratorId: UUID,
  permission: Permission,
  expiresAt: z.string().datetime().optional(),
  operationId: UUID,
}).strict();
const RevokeSchema = z.object({ operationId: UUID }).strict();

interface AccessGrant {
  id: string;
  brainId: string;
  collaboratorId: string;
  permission: z.infer<typeof Permission>;
  status: "active" | "revoked";
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string | null;
}

function featureGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!config.features.brainCollaborationEnabled) {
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
  if (parsed.data.collaboratorId.toLowerCase() === req.mappedUserId!.toLowerCase()) {
    res.status(400).json({ error: "You cannot grant Brain access to yourself." });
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
      p_collaborator_id: parsed.data.collaboratorId,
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

export default router;
