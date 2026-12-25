import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { config } from "../lib/config";
import { supabase } from "../lib/supabase";
import {
  CircleIdSchema,
  UuidSchema,
  databaseErrorCode,
  fingerprintPayload,
  readIdempotencyKey,
  requireSharedCircles,
} from "../lib/circle-route-helpers";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const RuleSchema = z.object({
  sortOrder: z.number().int().min(1).max(50),
  title: z.string().trim().min(3).max(120),
  description: z.string().max(1500).default(""),
}).strict();

const MediaRegistrationSchema = z.object({
  mediaKind: z.enum(["file", "photo"]),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(1000).default(""),
  storageBucket: z.enum(["circle-files", "circle-photos"]),
  storagePath: z.string().trim().min(3).max(400).refine((value) => !value.includes(".."), "Invalid storage path"),
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.number().int().min(1).max(26_214_400),
  sha256Hex: z.string().regex(/^[a-f0-9]{64}$/),
  isPinned: z.boolean().default(false),
}).strict().superRefine((value, ctx) => {
  const expectedBucket = value.mediaKind === "file" ? "circle-files" : "circle-photos";
  if (value.storageBucket !== expectedBucket) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["storageBucket"], message: "Bucket does not match media kind" });
  }
});

const SchedulePostSchema = z.object({
  title: z.string().trim().min(1).max(160).optional().nullable(),
  content: z.string().trim().min(1).max(10_000),
  scheduledFor: z.string().datetime({ offset: true }),
}).strict();

function requireCircleContent(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.communityContent || !config.features.sharedCircleContentEnabled) {
    res.status(404).json({ error: "Circle content features are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  return requireServerFeature("shared_community_content_v1")(_req, res, next);
}

function handleContentError(error: unknown, res: Response, fallback: string) {
  const code = databaseErrorCode(error);
  if (code === "42501") {
    res.status(403).json({ error: "Circle permission required for this resource.", code: "CIRCLE_CONTENT_FORBIDDEN" });
    return;
  }
  if (code === "23505") {
    res.status(409).json({ error: "Idempotency key conflict.", code: "IDEMPOTENCY_CONFLICT" });
    return;
  }
  if (code === "P0002") {
    res.status(404).json({ error: "Circle or resource not found.", code: "NOT_FOUND" });
    return;
  }
  if (code === "22023") {
    res.status(400).json({ error: "Invalid Circle content input.", code: "INVALID_CONTENT_INPUT" });
    return;
  }
  res.status(503).json({ error: fallback, code: "CIRCLE_CONTENT_UNAVAILABLE" });
}

router.get("/communities/:id/rules", requireSharedCircles, requireCircleContent, optionalAuth, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: "Invalid Circle ID" });
    return;
  }
  try {
    const actorId = req.auth?.uid ? await lookupMappedIdentity(req.auth.uid).catch(() => null) : null;
    const rows = await supabase.rpc<Array<{
      rule_id: string;
      sort_order: number;
      title: string;
      description: string;
      version: number;
    }>>("list_community_rules_v1", {
      p_community_id: id.data,
      p_actor_id: actorId,
    });
    res.json({
      rules: (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.rule_id,
        sortOrder: row.sort_order,
        title: row.title,
        description: row.description,
        version: row.version,
      })),
      source: "supabase",
    });
  } catch (error) {
    handleContentError(error, res, "Failed to list Circle rules");
  }
});

router.put("/communities/:id/rules", requireSharedCircles, requireCircleContent, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = RuleSchema.safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Invalid Circle rule" });
    return;
  }
  try {
    const ruleId = await supabase.rpc<string>("upsert_community_rule_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_sort_order: body.data.sortOrder,
      p_title: body.data.title,
      p_description: body.data.description,
    });
    res.json({ ruleId, source: "supabase" });
  } catch (error) {
    handleContentError(error, res, "Failed to update Circle rule");
  }
});

router.get("/communities/:id/media", requireSharedCircles, requireCircleContent, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const kind = z.enum(["file", "photo"]).optional().safeParse(req.query.kind);
  if (!id.success || !kind.success) {
    res.status(400).json({ error: "Invalid Circle media query" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      media_id: string;
      media_kind: "file" | "photo";
      title: string;
      description: string;
      storage_path: string;
      mime_type: string;
      size_bytes: number;
      is_pinned: boolean;
      created_at: string;
    }>>("list_community_media_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_media_kind: kind.data ?? null,
      p_limit: 50,
    });
    res.json({
      items: (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.media_id,
        mediaKind: row.media_kind,
        title: row.title,
        description: row.description,
        storagePath: row.storage_path,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        isPinned: row.is_pinned,
        createdAt: row.created_at,
      })),
      source: "supabase",
    });
  } catch (error) {
    handleContentError(error, res, "Failed to list Circle media");
  }
});

router.post("/communities/:id/media", requireSharedCircles, requireCircleContent, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = MediaRegistrationSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid Circle media upload" });
    return;
  }
  if (!body.data.storagePath.startsWith(`${id.data}/`)) {
    res.status(400).json({ error: "Storage path must stay inside the Circle namespace" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      media_id: string;
      media_kind: string;
      storage_path: string;
      is_pinned: boolean;
      created_at: string;
    }>>("register_community_media_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_media_kind: body.data.mediaKind,
      p_title: body.data.title,
      p_description: body.data.description,
      p_storage_bucket: body.data.storageBucket,
      p_storage_path: body.data.storagePath,
      p_mime_type: body.data.mimeType,
      p_size_bytes: body.data.sizeBytes,
      p_sha256_hex: body.data.sha256Hex,
      p_is_pinned: body.data.isPinned,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, ...body.data }),
    });
    const item = Array.isArray(rows) ? rows[0] : undefined;
    if (!item) {
      res.status(503).json({ error: "Media registration unavailable" });
      return;
    }
    res.status(201).json({
      item: {
        id: item.media_id,
        mediaKind: item.media_kind,
        storagePath: item.storage_path,
        isPinned: item.is_pinned,
        createdAt: item.created_at,
      },
      source: "supabase",
    });
  } catch (error) {
    handleContentError(error, res, "Failed to register Circle media");
  }
});

router.delete("/communities/:id/media/:mediaId", requireSharedCircles, requireCircleContent, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const mediaId = UuidSchema.safeParse(req.params.mediaId);
  if (!id.success || !mediaId.success) {
    res.status(400).json({ error: "Invalid Circle media delete request" });
    return;
  }
  try {
    const deleted = await supabase.rpc<boolean>("delete_community_media_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_media_id: mediaId.data,
    });
    if (deleted !== true) {
      res.status(404).json({ error: "Media item not found" });
      return;
    }
    res.json({ mediaId: mediaId.data, deleted: true, source: "supabase" });
  } catch (error) {
    handleContentError(error, res, "Failed to delete Circle media");
  }
});

router.post("/communities/:id/scheduled-posts", requireSharedCircles, requireCircleContent, requireAuth, requireMappedIdentity, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = SchedulePostSchema.safeParse(req.body);
  const requestId = readIdempotencyKey(req, res);
  if (!id.success || !body.success || !requestId) {
    if (!res.headersSent) res.status(400).json({ error: "Invalid scheduled post" });
    return;
  }
  try {
    const rows = await supabase.rpc<Array<{
      scheduled_post_id: string;
      scheduled_for: string;
      status: string;
    }>>("schedule_community_post_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId!,
      p_title: body.data.title ?? null,
      p_content: body.data.content,
      p_scheduled_for: body.data.scheduledFor,
      p_request_id: requestId,
      p_request_fingerprint: fingerprintPayload({ communityId: id.data, ...body.data }),
    });
    const scheduled = Array.isArray(rows) ? rows[0] : undefined;
    if (!scheduled) {
      res.status(503).json({ error: "Scheduled post service unavailable" });
      return;
    }
    res.status(201).json({
      scheduledPost: {
        id: scheduled.scheduled_post_id,
        scheduledFor: scheduled.scheduled_for,
        status: scheduled.status,
      },
      source: "supabase",
    });
  } catch (error) {
    handleContentError(error, res, "Failed to schedule Circle post");
  }
});

export default router;
