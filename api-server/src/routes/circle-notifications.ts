/**
 * Circle notifications (Proposals 0036 & 0043):
 *   - `GET /api/notifications/circle`: reader outbox view (`list_circle_notifications_v1`)
 *   - `PUT /api/communities/:id/notifications/preferences`: per-Circle delivery
 *     preference (`set_circle_notification_preference_v1`)
 *
 * Both endpoints remain fail-closed behind the non-overridable triple interlock
 * (`CONTENT_RELEASE_GATES.circleNotifications`, `config.features.circleNotificationsEnabled`,
 * and `requireServerFeature("circle_notifications_v1")`).
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { CircleIdSchema, databaseErrorCode, requireSharedCircles } from "../lib/circle-route-helpers";
import { getEmailTransport } from "../lib/email";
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

interface NotificationRow {
  id?: string;
  circle_id?: string;
  kind?: string;
  created_at?: string;
  status?: string;
}

const KINDS = new Set([
  "circle_join_request",
  "circle_join_approved",
  "circle_reply",
  "circle_mention",
]);

function requireCircleNotifications(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.circleNotifications || !config.features.circleNotificationsEnabled) {
    res.status(404).json({ error: "Circle notifications are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("circle_notifications_v1")(req, res, next);
}

router.get(
  "/notifications/circle",
  requireCircleNotifications,
  requireAuth,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    try {
      const rows = await supabase.rpc<NotificationRow[] | null>("list_circle_notifications_v1", {
        p_owner: ownerId,
        p_limit: 50,
      });

      const entries = (Array.isArray(rows) ? rows : [])
        .filter(
          (row) =>
            row &&
            typeof row.id === "string" &&
            typeof row.circle_id === "string" &&
            typeof row.created_at === "string" &&
            typeof row.kind === "string" &&
            KINDS.has(row.kind) &&
            (row.status === "queued" || row.status === "sending" || row.status === "sent"),
        )
        .map((row) => ({
          id: row.id,
          circleId: row.circle_id,
          kind: row.kind,
          createdAt: row.created_at,
          status: row.status,
        }));

      res.json({
        entries,
        delivery: getEmailTransport() ? "email" : "unavailable",
        deliveryReason: getEmailTransport()
          ? null
          : "No email provider is configured on this server",
      });
    } catch {
      res.status(503).json({
        error: "Circle notifications are unavailable",
        code: "CIRCLE_NOTIFICATIONS_UNAVAILABLE",
      });
    }
  },
);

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
