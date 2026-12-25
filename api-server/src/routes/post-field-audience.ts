/**
 * Item I (proposal 0041): Per-field post audience controls.
 *
 * Strictly author-only (`set_post_field_audience_v1`) and gated behind the
 * shared-posts triple release interlock.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const PostIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const FieldAudienceSchema = z
  .object({
    fieldKey: z.enum(["body", "evidence", "attachments", "circle_context", "metrics"]),
    audience: z.enum(["public", "followers", "circle_members", "only_me"]),
    circleId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).nullable().optional(),
  })
  .strict()
  .refine(
    (data) => data.audience !== "circle_members" || Boolean(data.circleId && data.circleId.trim().length > 0),
    "circleId is required when audience is circle_members",
  );

function requirePostFieldAudience(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedPosts || !config.features.sharedPostsEnabled) {
    res.status(404).json({ error: "Shared posts are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("shared_posts_v1")(req, res, next);
}

router.put(
  "/posts/:id/field-audience",
  requirePostFieldAudience,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const postId = PostIdSchema.safeParse(req.params.id);
    const body = FieldAudienceSchema.safeParse(req.body);
    if (!postId.success || !body.success) {
      res.status(400).json({ error: "Invalid field audience request", code: "INVALID_FIELD_AUDIENCE" });
      return;
    }

    try {
      const updated = await supabase.rpc<boolean>("set_post_field_audience_v1", {
        p_post_id: postId.data,
        p_actor_id: req.mappedUserId!,
        p_field_key: body.data.fieldKey,
        p_audience: body.data.audience,
        p_circle_id: body.data.audience === "circle_members" ? body.data.circleId! : null,
      });
      if (updated !== true) {
        res.status(503).json({
          error: "Field audience update could not be confirmed",
          code: "FIELD_AUDIENCE_UNCONFIRMED",
        });
        return;
      }
      res.json({
        postId: postId.data,
        fieldKey: body.data.fieldKey,
        audience: body.data.audience,
        circleId: body.data.audience === "circle_members" ? body.data.circleId : null,
      });
    } catch (error) {
      const code = parseSupabaseErrorBody(error).code;
      if (code === "42501") {
        res.status(403).json({ error: "Only the post author can update field audience", code: "FORBIDDEN" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid field audience request", code: "INVALID_FIELD_AUDIENCE" });
        return;
      }
      res.status(503).json({ error: "Field audience service unavailable", code: "FIELD_AUDIENCE_UNAVAILABLE" });
    }
  },
);

export default router;
