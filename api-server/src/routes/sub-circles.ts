import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { CircleIdSchema, UuidSchema, databaseErrorCode, requireSharedCircles } from "../lib/circle-route-helpers";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

/** Sub-circles, step 1: list, create, join, leader, timed mute/ban. */
const router: IRouter = Router();

const CreateSchema = z.object({
  name: z.string().trim().min(3).max(60),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  language: z.string().regex(/^[a-z]{2,3}$/).nullable().default(null),
  memberLimit: z.number().int().min(50).max(5000).default(100),
}).strict();
const JoinSchema = z.object({
  subCircleId: z.string().uuid().nullable().default(null),
  language: z.string().regex(/^[a-z]{2,3}$/).nullable().default(null),
}).strict();
const LeaderSchema = z.object({ userId: z.string().uuid() }).strict();
const RestrictSchema = z.object({
  userId: z.string().uuid(),
  kind: z.enum(["mute", "ban"]),
  days: z.union([z.literal(1), z.literal(3)]),
  reason: z.string().trim().min(3).max(500),
}).strict();

function requireSubCircles(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.subCircles) {
    res.status(404).json({ error: "Sub-circles are not switched on yet", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}

const FAILURES: Record<string, [number, string, string]> = {
  "42501": [403, "SUB_CIRCLE_FORBIDDEN", "You are not allowed to do that here."],
  P0002: [404, "SUB_CIRCLE_NOT_FOUND", "No matching sub-circle or member."],
  "54000": [429, "SUB_CIRCLE_SWITCH_LIMIT", "You can switch sub-circle once a month."],
  "55000": [409, "SUB_CIRCLE_TOO_SMALL", "Sub-circles start once a Circle has 500 members."],
  "23505": [409, "SUB_CIRCLE_NAME_TAKEN", "That name is already used."],
  "22023": [400, "INVALID_SUB_CIRCLE_INPUT", "Invalid sub-circle input."],
  "23514": [400, "INVALID_SUB_CIRCLE_INPUT", "Invalid sub-circle input."],
};

function fail(error: unknown, res: Response) {
  const [status, code, message] = FAILURES[databaseErrorCode(error)]
    ?? [503, "SUB_CIRCLES_UNAVAILABLE", "Sub-circles are temporarily unavailable."];
  res.status(status).json({ error: message, code });
}

const badInput = (res: Response) =>
  void res.status(400).json({ error: "Invalid sub-circle input.", code: "INVALID_SUB_CIRCLE_INPUT" });

const guards = [requireSharedCircles, requireSubCircles, requireAuth, requireMappedIdentity] as const;

router.get("/communities/:id/sub-circles", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  if (!id.success) return badInput(res);
  try {
    const rows = await supabase.rpc<unknown>("list_sub_circles_v1", {
      p_community_id: id.data, p_actor_id: req.mappedUserId,
    });
    res.json({ subCircles: Array.isArray(rows) ? rows : [] });
  } catch (error) {
    fail(error, res);
  }
});

router.post("/communities/:id/sub-circles", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = CreateSchema.safeParse(req.body);
  if (!id.success || !body.success) return badInput(res);
  try {
    const subCircleId = await supabase.rpc<string>("create_sub_circle_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId,
      p_name: body.data.name,
      p_tags: body.data.tags,
      p_language: body.data.language,
      p_member_limit: body.data.memberLimit,
    });
    res.status(201).json({ id: subCircleId });
  } catch (error) {
    fail(error, res);
  }
});

router.post("/communities/:id/sub-circles/join", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = JoinSchema.safeParse(req.body ?? {});
  if (!id.success || !body.success) return badInput(res);
  try {
    const subCircleId = await supabase.rpc<string>("join_sub_circle_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId,
      p_sub_circle_id: body.data.subCircleId,
      p_language: body.data.language,
    });
    res.json({ subCircleId });
  } catch (error) {
    fail(error, res);
  }
});

router.put("/communities/:id/sub-circles/:subId/leader", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const sub = UuidSchema.safeParse(req.params.subId);
  const body = LeaderSchema.safeParse(req.body);
  if (!id.success || !sub.success || !body.success) return badInput(res);
  try {
    await supabase.rpc("set_sub_circle_leader_v1", {
      p_community_id: id.data,
      p_sub_circle_id: sub.data,
      p_actor_id: req.mappedUserId,
      p_leader_id: body.data.userId,
    });
    res.json({ leaderId: body.data.userId });
  } catch (error) {
    fail(error, res);
  }
});

router.post("/communities/:id/sub-circles/:subId/restrictions", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const sub = UuidSchema.safeParse(req.params.subId);
  const body = RestrictSchema.safeParse(req.body);
  if (!id.success || !sub.success || !body.success) return badInput(res);
  try {
    const expiresAt = await supabase.rpc<string>("restrict_sub_circle_member_v1", {
      p_community_id: id.data,
      p_sub_circle_id: sub.data,
      p_actor_id: req.mappedUserId,
      p_user_id: body.data.userId,
      p_kind: body.data.kind,
      p_days: body.data.days,
      p_reason: body.data.reason,
    });
    res.status(201).json({ expiresAt });
  } catch (error) {
    fail(error, res);
  }
});

export default router;
