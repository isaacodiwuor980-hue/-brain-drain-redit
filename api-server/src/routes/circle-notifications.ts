/**
 * Item K (proposal 0043): Per-Circle notification preferences.
 *
 * Requires active Circle membership enforced atomically inside
 * `set_circle_notification_preference_v1` and stays behind the triple release
 * interlock (`circleNotifications` + env + server flag).
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { CircleIdSchema, databaseErrorCode, requireSharedCircles } from "../lib/circle-route-helpers";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const PreferenceSchema = z
  .object({
    deliveryLevel: z.enum(["all", "mentions_only", "muted"]),
  })
  .strict();

function requireCircleNotifications(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.circleNotifications || !config.features.circleNotificationsEnabled) {
    res.status(404).json({ error: "Circle notifications are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("circle_notifications_v1")(req, res, next);
}

router.put(
  "/communities/:id/notifications/preferences",
  requireSharedCircles,
  requireCircleNotifications,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const circleId = CircleIdSchema.safeParse(req.params.id);
    const body = PreferenceSchema.safeParse(req.body);
    if (!circleId.success || !body.success) {
      res.status(400).json({ error: "Invalid Circle notification preference", code: "INVALID_NOTIFICATION_PREFERENCE" });
      return;
    }

    try {
      const ok = await supabase.rpc<boolean>("set_circle_notification_preference_v1", {
        p_community_id: circleId.data,
        p_user_id: req.mappedUserId!,
        p_delivery_level: body.data.deliveryLevel,
      });
      if (ok !== true) {
        res.status(503).json({
          error: "Notification preference could not be confirmed",
          code: "NOTIFICATION_PREFERENCE_UNCONFIRMED",
        });
        return;
      }
      res.json({
        communityId: circleId.data,
        deliveryLevel: body.data.deliveryLevel,
        source: "supabase",
      });
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === "42501") {
        res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid notification preference", code: "INVALID_NOTIFICATION_PREFERENCE" });
        return;
      }
      res.status(503).json({ error: "Notification preferences unavailable", code: "NOTIFICATION_PREFERENCE_UNAVAILABLE" });
    }
  },
);

export default router;
