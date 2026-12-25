import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import {
  CircleIdSchema,
  UsernameSchema,
  UuidSchema,
  databaseErrorCode,
  fingerprintPayload,
  readIdempotencyKey,
  requireSharedCircles,
} from "../lib/circle-route-helpers";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { evaluateAdminAssistRules, type AdminAssistRuleConfig } from "../../../lib/circle-admin-assist";

const router: IRouter = Router();

const ModerationReasonSchema = z.enum(["spam", "harassment", "safety", "off_topic", "repeated_disruption", "other"]);

const IssueEnforcementSchema = z.object({
  memberUsername: UsernameSchema,
  enforcementType: z.enum(["warning", "mute", "suspension"]),
  reasonCode: ModerationReasonSchema,
  notes: z.string().max(1000).default(""),
  durationHours: z.number().int().min(1).max(24 * 90).optional(),
  ruleId: UuidSchema.optional().nullable(),
}).strict();

const AppealSchema = z.object({
  appealNote: z.string().trim().min(5).max(1000),
}).strict();

const AppealResolutionSchema = z.object({
  outcome: z.enum(["upheld", "overturned"]),
}).strict();

const ContentReportSchema = z.object({
  targetType: z.enum(["post", "comment"]),
  targetId: z.string().trim().min(1).max(128),
  reasonCode: ModerationReasonSchema,
  details: z.string().max(1000).default(""),
  ruleId: UuidSchema.optional().nullable(),
}).strict();

const ReportDecisionSchema = z.object({
  decision: z.enum(["removed", "dismissed", "escalated"]),
  decisionNote: z.string().max(1000).default(""),
  policyVersion: z.string().trim().min(1).max(32).default("v1"),
}).strict();

const AdminAssistRuleSchema = z.object({
  ruleName: z.string().trim().min(3).max(80),
  ruleKind: z.enum(["account_age_days", "max_links", "blocked_keyword", "velocity_limit", "profile_incomplete", "manual_keyword_alert"]),
  threshold: z.object({
    minDays: z.number().int().min(1).max(3650).optional(),
    maxLinks: z.number().int().min(0).max(50).optional(),
    keywords: z.array(z.string().trim().min(2).max(60)).max(25).optional(),
    maxRecentActions: z.number().int().min(1).max(200).optional(),
  }).strict().default({}),
  actionMode: z.enum(["review_only", "hold_queue"]).default("review_only"),
  enabled: z.boolean().default(false),
}).strict();

const AdminAssistPreviewSchema = z.object({
  rules: z.array(z.object({
    id: z.string().min(1),
    ruleName: z.string(),
    ruleKind: z.enum(["account_age_days", "max_links", "blocked_keyword", "velocity_limit", "profile_incomplete", "manual_keyword_alert"]),
    actionMode: z.enum(["review_only", "hold_queue"]),
    enabled: z.boolean(),
    version: z.number().int().min(1),
    threshold: z.object({
      minDays: z.number().optional(),
      maxLinks: z.number().optional(),
      keywords: z.array(z.string()).optional(),
      maxRecentActions: z.number().optional(),
    }).strict(),
  })).max(25),
  content: z.string().max(10_000),
  accountAgeDays: z.number().min(0).max(10_000),
  profileComplete: z.boolean(),
  recentActionsInWindow: z.number().int().min(0).max(10_000),
}).strict();

function requireModerationQueue(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.moderationQueue || !config.features.sharedCircleModerationQueueEnabled) {
    res.status(404).json({ error: "Circle moderation queue is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_community_moderation_queue_v1")(_req, res, next);
}

function handleModerationError(error: unknown, res: Response, fallback: string) {
  const code = databaseErrorCode(error);
  if (code === "42501") {
    res.status(403).json({ error: "Your Circle role cannot perform this moderation action.", code: "MODERATION_FORBIDDEN" });
    return;
  }
  if (code === "23505") {
    res.status(409).json({ error: "Request conflicts with an earlier idempotency key.", code: "IDEMPOTENCY_CONFLICT" });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Circle or target member was not found.", code: "NOT_FOUND" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid moderation input.", code: "INVALID_MODERATION_INPUT" });
    return;
  }
  res.status(503).json({ error: fallback, code: "MODERATION_UNAVAILABLE" });
}

router.post("/communities/:id/enforcements", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = IssueEnforcementSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid enforcement request" });
    return;
  }
  if (body.data.enforcementType !== "warning" && typeof body.data.durationHours !== "number") {
    res.status(400).json({ error: "Duration hours required for mute or suspension" });
    return;
  }
  try {
    const target = await supabase.getOne<{ id: string; username: string }>("profiles", {
      select: "id,username",
      filters: { username: `eq.${body.data.memberUsername.toLowerCase()}` },
    });
    if (!target) {
      res.status(404).json({ error: "Target member not found" });
      return;
    }
    const expiresAt = body.data.enforcementType === "warning"
      ? null
      : new Date(Date.now() + body.data.durationHours! * 3600_000).toISOString();
    const fingerprint = fingerprintPayload({
      communityId: id.data,
      targetUserId: target.id,
      enforcementType: body.data.enforcementType,
      reasonCode: body.data.reasonCode,
      notes: body.data.notes,
      durationHours: body.data.durationHours ?? null,
    });
    const rows = await supabase.rpc<Array<{
      enforcement_id: string;
      enforcement_type: string;
      expires_at: string | null;
      created_at: string;
    }>>("issue_community_member_enforcement_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_target_user_id: target.id,
      p_enforcement_type: body.data.enforcementType,
      p_reason_code: body.data.reasonCode,
      p_notes: body.data.notes,
      p_expires_at: expiresAt,
      p_rule_id: body.data.ruleId ?? null,
      p_request_id: requestId,
      p_request_fingerprint: fingerprint,
    });
    const created = Array.isArray(rows) ? rows[0] : undefined;
    if (!created) {
      res.status(503).json({ error: "Moderation service unavailable" });
      return;
    }
    res.status(201).json({
      enforcement: {
        id: created.enforcement_id,
        enforcementType: created.enforcement_type,
        expiresAt: created.expires_at,
        createdAt: created.created_at,
      },
      source: "supabase",
    });
  } catch (error) {
    handleModerationError(error, res, "Failed to issue Circle enforcement");
  }
});

router.delete("/communities/:id/enforcements/:enforcementId", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const enforcementId = UuidSchema.safeParse(req.params.enforcementId);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !enforcementId.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid revocation request" });
    return;
  }
  try {
    const revoked = await supabase.rpc<boolean>("revoke_community_member_enforcement_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_enforcement_id: enforcementId.data,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, enforcementId: enforcementId.data, action: "revoke" }),
    });
    if (revoked !== true) {
      res.status(404).json({ error: "Enforcement not found" });
      return;
    }
    res.json({ enforcementId: enforcementId.data, revoked: true, source: "supabase" });
  } catch (error) {
    handleModerationError(error, res, "Failed to revoke Circle enforcement");
  }
});

router.post("/communities/:id/enforcements/:enforcementId/appeal", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const enforcementId = UuidSchema.safeParse(req.params.enforcementId);
  const body = AppealSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !enforcementId.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid enforcement appeal" });
    return;
  }
  try {
    const submitted = await supabase.rpc<boolean>("submit_community_enforcement_appeal_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_enforcement_id: enforcementId.data,
      p_appeal_note: body.data.appealNote,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, enforcementId: enforcementId.data, appealNote: body.data.appealNote }),
    });
    if (submitted !== true) {
      res.status(409).json({ error: "Enforcement has already been appealed" });
      return;
    }
    res.json({ enforcementId: enforcementId.data, appealed: true, source: "supabase" });
  } catch (error) {
    handleModerationError(error, res, "Failed to submit enforcement appeal");
  }
});

router.post("/communities/:id/enforcements/:enforcementId/appeal/resolve", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const enforcementId = UuidSchema.safeParse(req.params.enforcementId);
  const body = AppealResolutionSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !enforcementId.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid appeal resolution" });
    return;
  }
  try {
    const resolved = await supabase.rpc<boolean>("resolve_community_enforcement_appeal_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_enforcement_id: enforcementId.data,
      p_outcome: body.data.outcome,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, enforcementId: enforcementId.data, outcome: body.data.outcome }),
    });
    if (resolved !== true) {
      res.status(409).json({ error: "No open appeal found for enforcement" });
      return;
    }
    res.json({ enforcementId: enforcementId.data, outcome: body.data.outcome, source: "supabase" });
  } catch (error) {
    handleModerationError(error, res, "Failed to resolve enforcement appeal");
  }
});

router.post("/communities/:id/reports", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = ContentReportSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid content report" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{ report_id: string; status: string; created_at: string }>>("submit_community_content_report_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_target_type: body.data.targetType,
      p_target_id: body.data.targetId,
      p_reason_code: body.data.reasonCode,
      p_details: body.data.details,
      p_rule_id: body.data.ruleId ?? null,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, ...body.data }),
    });
    const report = Array.isArray(rows) ? rows[0] : undefined;
    if (!report) {
      res.status(503).json({ error: "Reporting unavailable" });
      return;
    }
    res.status(201).json({
      report: { id: report.report_id, status: report.status, createdAt: report.created_at },
      source: "supabase",
    });
  } catch (error) {
    handleModerationError(error, res, "Failed to submit Circle report");
  }
});

router.get("/communities/:id/moderation-queue", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const status = z.enum(["open", "removed", "dismissed", "escalated", "all"]).default("open").safeParse(req.query.status);
  if (!id.success || !status.success) {
    res.status(400).json({ error: "Invalid moderation queue query" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      report_id: string;
      target_type: string;
      target_id: string;
      reason_code: string;
      details: string;
      status: string;
      created_at: string;
    }>>("list_community_moderation_queue_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_status: status.data,
      p_limit: 50,
    });
    res.json({
      reports: (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.report_id,
        targetType: row.target_type,
        targetId: row.target_id,
        reasonCode: row.reason_code,
        details: row.details,
        status: row.status,
        createdAt: row.created_at,
      })),
      source: "supabase",
    });
  } catch (error) {
    handleModerationError(error, res, "Failed to read Circle moderation queue");
  }
});

router.post("/communities/:id/moderation-queue/:reportId/decision", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const reportId = UuidSchema.safeParse(req.params.reportId);
  const body = ReportDecisionSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !reportId.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid queue decision" });
    return;
  }
  try {
    const decided = await supabase.rpc<boolean>("decide_community_report_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_report_id: reportId.data,
      p_decision: body.data.decision,
      p_decision_note: body.data.decisionNote,
      p_policy_version: body.data.policyVersion,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, reportId: reportId.data, ...body.data }),
    });
    if (decided !== true) {
      res.status(404).json({ error: "Report not found or already resolved" });
      return;
    }
    res.json({ reportId: reportId.data, decision: body.data.decision, source: "supabase" });
  } catch (error) {
    handleModerationError(error, res, "Failed to record queue decision");
  }
});

router.put("/communities/:id/admin-assist/rules", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = AdminAssistRuleSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Admin Assist rule" });
    return;
  }
  try {
    const ruleId = await supabase.rpc<string>("upsert_community_admin_assist_rule_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_rule_name: body.data.ruleName,
      p_rule_kind: body.data.ruleKind,
      p_threshold_json: body.data.threshold,
      p_action_mode: body.data.actionMode,
      p_enabled: body.data.enabled,
    });
    res.json({ ruleId, source: "supabase" });
  } catch (error) {
    handleModerationError(error, res, "Failed to save Admin Assist rule");
  }
});

router.post("/communities/:id/admin-assist/evaluate", requireSharedCircles, requireModerationQueue, requireAuth, requireMappedIdentity, (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = AdminAssistPreviewSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Admin Assist evaluation input" });
    return;
  }
  const evaluation = evaluateAdminAssistRules(body.data.rules as AdminAssistRuleConfig[], {
    content: body.data.content,
    accountAgeDays: body.data.accountAgeDays,
    profileComplete: body.data.profileComplete,
    recentActionsInWindow: body.data.recentActionsInWindow,
  });
  res.json({ communityId: id.data, ...evaluation, source: "policy_evaluator_v1" });
});

export default router;
