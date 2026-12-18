/**
 * Server-only post moderation decisions.
 *
 * This route deliberately requires both a source-owned hard-off switch and
 * an environment switch. It uses the canonical Supabase Auth UUID returned
 * by Auth middleware, a verified allow-listed admin email and recent auth.
 * No client-supplied actor identity is accepted.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();
router.use("/moderation", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
);

const DecisionSchema = z.object({
  decision: z.enum(["visible", "hidden", "deleted"]),
  reasonCode: z.enum([
    "approved",
    "spam",
    "harassment",
    "privacy",
    "misinformation",
    "low_quality",
    "other",
  ]),
  requestId: z.string().uuid(),
}).strict();

interface ModerationDecisionRow {
  post_id: string;
  previous_status: string;
  status: "visible" | "hidden" | "deleted";
  reason_code: string;
  created_at: string;
  replayed?: boolean;
}

function requireModerationReady(_req: Request, res: Response, next: NextFunction): void {
  if (!CONTENT_RELEASE_GATES.postModerationOperations || !config.features.postModerationEnabled) {
    res.status(404).json({ error: "Post moderation is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Moderation storage is not configured", code: "MODERATION_BACKEND_UNAVAILABLE" });
    return;
  }
  next();
}

function requireModerator(req: Request, res: Response, next: NextFunction): void {
  const email = req.auth?.email?.trim().toLowerCase();
  if (!req.auth?.uid || !email || req.auth.emailVerified !== true || !ADMIN_EMAILS.has(email)) {
    res.status(403).json({ error: "Verified moderator access required", code: "MODERATOR_REQUIRED" });
    return;
  }
  next();
}

router.post(
  "/moderation/posts/:postId/decision",
  requireAuth,
  requireRecentAuthentication,
  requireModerationReady,
  requireServerFeature("moderation_v1"),
  requireModerator,
  async (req, res) => {
    const postId = String(req.params.postId ?? "");
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(postId)) {
      res.status(400).json({ error: "Invalid post ID", code: "POST_ID_INVALID" });
      return;
    }

    const parsed = DecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid moderation decision", details: parsed.error.flatten() });
      return;
    }

    const actorId = req.auth!.uid;
    const input = parsed.data;
    try {
      const result = await supabase.rpc<ModerationDecisionRow>("decide_post_moderation_v1", {
        p_post_id: postId,
        p_moderator_id: actorId,
        p_status: input.decision,
        p_reason_code: input.reasonCode,
        p_request_id: input.requestId,
      });

      if (
        !result ||
        result.post_id !== postId ||
        result.status !== input.decision ||
        result.reason_code !== input.reasonCode ||
        typeof result.previous_status !== "string" ||
        typeof result.created_at !== "string"
      ) {
        res.status(503).json({ error: "Moderation decision could not be confirmed", code: "MODERATION_WRITE_UNCONFIRMED" });
        return;
      }

      res.status(result.replayed === true ? 200 : 201).json({
        postId: result.post_id,
        previousStatus: result.previous_status,
        status: result.status,
        reasonCode: result.reason_code,
        createdAt: result.created_at,
        replayed: result.replayed === true,
      });
    } catch (error) {
      if (error instanceof SupabaseError) {
        const pgCode = typeof error.body === "object" && error.body !== null && "code" in error.body
          ? String((error.body as { code?: unknown }).code ?? "")
          : "";
        if (error.status === 404 || pgCode === "P0002") {
          res.status(404).json({ error: "Post not found", code: "POST_NOT_FOUND" });
          return;
        }
        if (error.status === 409 || pgCode === "23505") {
          res.status(409).json({ error: "Moderation request ID conflicts with a prior decision", code: "MODERATION_REQUEST_CONFLICT" });
          return;
        }
        if (pgCode === "22023") {
          res.status(400).json({ error: "Invalid moderation decision", code: "MODERATION_DECISION_INVALID" });
          return;
        }
        if (pgCode === "42501") {
          res.status(403).json({ error: "Moderator operation denied", code: "MODERATOR_REQUIRED" });
          return;
        }
        res.status(502).json({ error: "Could not save moderation decision", code: "MODERATION_WRITE_FAILED" });
        return;
      }
      throw error;
    }
  },
);

export default router;
