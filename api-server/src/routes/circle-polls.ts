import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { CIRCLE_RELEASE_GATES } from "../lib/circle-release-gates";
import { CircleIdSchema, UuidSchema, databaseErrorCode, requireSharedCircles } from "../lib/circle-route-helpers";
import { supabase } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();

const PollSchema = z.object({
  question: z.string().trim().min(3).max(300),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(6),
}).strict();
const VoteSchema = z.object({ option: z.number().int().min(0).max(5) }).strict();

function requireCirclePolls(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CIRCLE_RELEASE_GATES.polls) {
    res.status(404).json({ error: "Circle polls are not switched on yet", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}

function fail(error: unknown, res: Response) {
  const code = databaseErrorCode(error);
  if (code === "42501") return res.status(403).json({ error: "Join this Circle to use its polls.", code: "CIRCLE_POLL_FORBIDDEN" });
  if (code === "P0002") return res.status(404).json({ error: "Poll not found.", code: "NOT_FOUND" });
  if (code === "22023" || code === "23514") return res.status(400).json({ error: "Invalid poll input.", code: "INVALID_POLL_INPUT" });
  return res.status(503).json({ error: "Polls are temporarily unavailable.", code: "CIRCLE_POLL_UNAVAILABLE" });
}

const guards = [requireSharedCircles, requireCirclePolls, requireAuth, requireMappedIdentity] as const;

router.get("/communities/:id/polls", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  if (!id.success) return void res.status(400).json({ error: "Invalid Circle ID" });
  try {
    const polls = await supabase.rpc<unknown>("list_circle_polls_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId,
    });
    res.json({ polls: Array.isArray(polls) ? polls : [] });
  } catch (error) {
    fail(error, res);
  }
});

router.post("/communities/:id/polls", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const body = PollSchema.safeParse(req.body);
  if (!id.success || !body.success) return void res.status(400).json({ error: "Invalid poll input.", code: "INVALID_POLL_INPUT" });
  try {
    const pollId = await supabase.rpc<string>("create_circle_poll_v1", {
      p_community_id: id.data,
      p_actor_id: req.mappedUserId,
      p_question: body.data.question,
      p_options: body.data.options,
    });
    res.status(201).json({ id: pollId });
  } catch (error) {
    fail(error, res);
  }
});

router.put("/communities/:id/polls/:pollId/vote", ...guards, async (req, res) => {
  const id = CircleIdSchema.safeParse(req.params.id);
  const pollId = UuidSchema.safeParse(req.params.pollId);
  const body = VoteSchema.safeParse(req.body);
  if (!id.success || !pollId.success || !body.success) return void res.status(400).json({ error: "Invalid poll input.", code: "INVALID_POLL_INPUT" });
  try {
    await supabase.rpc("vote_circle_poll_v1", {
      p_community_id: id.data,
      p_poll_id: pollId.data,
      p_actor_id: req.mappedUserId,
      p_option_no: body.data.option,
    });
    res.status(204).end();
  } catch (error) {
    fail(error, res);
  }
});

export default router;
