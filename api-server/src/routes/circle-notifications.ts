/**
 * Circle notifications — the reader's view of the outbox (proposal 0036).
 *
 * Read-only by design: notifications are enqueued inside the Circle action that
 * caused them, so there is no client endpoint to "send a notification". While no
 * email transport is configured the list still reports what is queued, and says
 * plainly that delivery is unavailable.
 */
import { Router, type IRouter } from "express";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { getEmailTransport } from "../lib/email";

const router: IRouter = Router();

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

router.get(
  "/notifications/circle",
  requireAuth,
  requireServerFeature("circle_notifications_v1"),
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

export default router;
