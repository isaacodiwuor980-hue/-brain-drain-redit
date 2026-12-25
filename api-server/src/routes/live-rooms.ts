/**
 * Item N (proposal 0045): Circle-bound live rooms & unanimous recording consent.
 *
 * Enforces active Circle membership on join, resets consent to false on every
 * join/re-join, and allows starting recording only by the host once every
 * active participant has explicitly consented.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { CircleIdSchema, UuidSchema, databaseErrorCode, requireSharedCircles } from "../lib/circle-route-helpers";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const ConsentSchema = z.object({ consent: z.boolean() }).strict();

function requireLiveRooms(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.liveRooms || !config.features.liveRoomsEnabled) {
    res.status(404).json({ error: "Live rooms are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("live_rooms_v1")(req, res, next);
}

router.post(
  "/communities/:id/live-rooms/:roomId/join",
  requireSharedCircles,
  requireLiveRooms,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const circleId = CircleIdSchema.safeParse(req.params.id);
    const roomId = UuidSchema.safeParse(req.params.roomId);
    if (!circleId.success || !roomId.success) {
      res.status(400).json({ error: "Invalid live room join request", code: "INVALID_LIVE_ROOM_REQUEST" });
      return;
    }

    try {
      const joined = await supabase.rpc<boolean>("join_circle_live_room_v1", {
        p_room_id: roomId.data,
        p_community_id: circleId.data,
        p_user_id: req.mappedUserId!,
      });
      if (!joined) {
        res.status(404).json({ error: "Active live room not found", code: "LIVE_ROOM_NOT_FOUND" });
        return;
      }
      res.json({ communityId: circleId.data, roomId: roomId.data, joined: true, recordingConsent: false });
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === "42501") {
        res.status(403).json({ error: "Active Circle membership required", code: "CIRCLE_MEMBERSHIP_REQUIRED" });
        return;
      }
      res.status(503).json({ error: "Live room service unavailable", code: "LIVE_ROOM_UNAVAILABLE" });
    }
  },
);

router.put(
  "/communities/:id/live-rooms/:roomId/recording-consent",
  requireSharedCircles,
  requireLiveRooms,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const circleId = CircleIdSchema.safeParse(req.params.id);
    const roomId = UuidSchema.safeParse(req.params.roomId);
    const body = ConsentSchema.safeParse(req.body);
    if (!circleId.success || !roomId.success || !body.success) {
      res.status(400).json({ error: "Invalid recording consent request", code: "INVALID_CONSENT_REQUEST" });
      return;
    }

    try {
      const ok = await supabase.rpc<boolean>("set_live_room_recording_consent_v1", {
        p_room_id: roomId.data,
        p_community_id: circleId.data,
        p_user_id: req.mappedUserId!,
        p_consent: body.data.consent,
      });
      if (!ok) {
        res.status(404).json({ error: "Active live room participant not found", code: "LIVE_ROOM_NOT_FOUND" });
        return;
      }
      res.json({ communityId: circleId.data, roomId: roomId.data, consent: body.data.consent });
    } catch {
      res.status(503).json({ error: "Recording consent unavailable", code: "LIVE_ROOM_UNAVAILABLE" });
    }
  },
);

router.post(
  "/communities/:id/live-rooms/:roomId/recording/start",
  requireSharedCircles,
  requireLiveRooms,
  requireAuth,
  requireMappedIdentity,
  requireRecentAuthentication,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const circleId = CircleIdSchema.safeParse(req.params.id);
    const roomId = UuidSchema.safeParse(req.params.roomId);
    if (!circleId.success || !roomId.success) {
      res.status(400).json({ error: "Invalid recording start request", code: "INVALID_LIVE_ROOM_REQUEST" });
      return;
    }

    try {
      const started = await supabase.rpc<boolean>("start_circle_live_room_recording_v1", {
        p_room_id: roomId.data,
        p_community_id: circleId.data,
        p_actor_id: req.mappedUserId!,
      });
      if (!started) {
        res.status(409).json({ error: "Live room cannot start recording", code: "LIVE_ROOM_RECORDING_BLOCKED" });
        return;
      }
      res.json({ communityId: circleId.data, roomId: roomId.data, recordingActive: true });
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === "42501") {
        res.status(403).json({
          error: "Host permission and unanimous participant consent are required before recording.",
          code: "LIVE_ROOM_CONSENT_REQUIRED",
        });
        return;
      }
      res.status(503).json({ error: "Live room recording service unavailable", code: "LIVE_ROOM_UNAVAILABLE" });
    }
  },
);

export default router;
