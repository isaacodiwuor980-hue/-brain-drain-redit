import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { SupabaseError, supabase } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { serializeByKey } from "../lib/serialize-by-key";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();
const SafeId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const Direction = z.enum(["upvote", "downvote"]);
const Tier = z.enum(["mouth", "lunch", "house", "life"]);

const WriteSchema = z.object({
  direction: Direction.nullable(),
  tier: Tier.nullable(),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  operationId: z.string().uuid(),
}).strict().superRefine((value, context) => {
  if ((value.direction === null) !== (value.tier === null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Direction and tier must both be selected or both be null.",
    });
  }
});

interface VoteState {
  targetType: "post" | "comment";
  targetId: string;
  revision: number;
  status: "ready" | "needs_review";
  reaction: { direction: "upvote" | "downvote"; tier: "mouth" | "lunch" | "house" | "life" } | null;
}

function unavailable(res: Response) {
  res.status(503).json({ error: "Vote service temporarily unavailable", code: "VOTE_SERVICE_UNAVAILABLE" });
}

function revisionConflict(res: Response) {
  res.status(409).json({ error: "Vote state changed. Refresh and retry.", code: "VOTE_REVISION_CONFLICT" });
}

function featureGate(_req: Request, res: Response, next: NextFunction) {
  if (!CONTENT_RELEASE_GATES.weightedVotes) {
    res.status(404).json({ error: "Feature unavailable", code: "FEATURE_DISABLED" });
    return;
  }
  // Two independent gates are required: deployment operator opt-in and
  // database-controlled server flag. Neither is supplied by the browser.
  if (!config.features.weightedAgreementEnabled) {
    res.status(404).json({ error: "Feature unavailable", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}

function targetFeatureGate(targetType: "post" | "comment") {
  return (_req: Request, res: Response, next: NextFunction) => {
    const enabled = targetType === "post"
      ? config.features.sharedPostsEnabled
      : config.features.sharedCommentsEnabled;
    if (!enabled) {
      res.status(404).json({ error: "Content service unavailable", code: "CONTENT_FEATURE_DISABLED" });
      return;
    }
    next();
  };
}

/**
 * Weighted tiers belong to original posts only. Comment votes are binary and
 * must use a separate endpoint/storage contract; never forward comment targets
 * to the generic weighted-vote RPC.
 */
function postOnlyWeightedVoteGate(targetType: "post" | "comment") {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (targetType === "comment") {
      res.status(409).json({
        error: "Comment votes are binary and cannot use the weighted vote endpoint.",
        code: "COMMENT_VOTES_BINARY_ONLY",
      });
      return;
    }
    next();
  };
}

function parseVoteState(value: unknown, expectedType: "post" | "comment", expectedId: string): VoteState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.targetType !== expectedType ||
    row.targetId !== expectedId ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    (row.status !== "ready" && row.status !== "needs_review")
  ) return null;

  let reaction: VoteState["reaction"] = null;
  if (row.reaction !== null) {
    if (!row.reaction || typeof row.reaction !== "object" || Array.isArray(row.reaction)) return null;
    const own = row.reaction as Record<string, unknown>;
    if (
      (own.direction !== "upvote" && own.direction !== "downvote") ||
      (own.tier !== "mouth" && own.tier !== "lunch" && own.tier !== "house" && own.tier !== "life")
    ) return null;
    reaction = { direction: own.direction, tier: own.tier };
  }
  if (row.status === "needs_review" && reaction !== null) return null;
  return {
    targetType: expectedType,
    targetId: expectedId,
    revision: row.revision,
    status: row.status,
    reaction,
  };
}

function parseOperationResult(value: unknown, targetType: "post" | "comment", targetId: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.targetType !== targetType ||
    row.targetId !== targetId ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0 ||
    typeof row.replayed !== "boolean" ||
    !(row.direction === null || row.direction === "upvote" || row.direction === "downvote") ||
    !(row.tier === null || row.tier === "mouth" || row.tier === "lunch" || row.tier === "house" || row.tier === "life") ||
    ((row.direction === null) !== (row.tier === null))
  ) return null;
  return {
    targetType,
    targetId,
    revision: row.revision,
    direction: row.direction,
    tier: row.tier,
    replayed: row.replayed,
  };
}

function databaseFailure(res: Response, error: unknown) {
  if (error instanceof SupabaseError) {
    // The raw upstream body must never be returned to the caller.
    const { code, message } = parseSupabaseErrorBody(error);
    if (code === "40001") {
      revisionConflict(res);
      return;
    }
    if (code === "23514") {
      const needsReview = /requires review/i.test(message);
      res.status(409).json({
        error: needsReview ? "This existing vote needs reconciliation." : "Remove your current position before changing it.",
        code: needsReview ? "VOTE_NEEDS_REVIEW" : "REMOVE_POSITION_FIRST",
      });
      return;
    }
    if (code === "23505") {
      res.status(409).json({ error: "Vote operation ID conflict.", code: "VOTE_OPERATION_CONFLICT" });
      return;
    }
    if (code === "P0002") {
      res.status(404).json({ error: "Vote target unavailable.", code: "VOTE_TARGET_UNAVAILABLE" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Invalid vote request.", code: "INVALID_VOTE_REQUEST" });
      return;
    }
    if (code === "42501" && /own post/i.test(message)) {
      res.status(403).json({ error: "You cannot vote on your own post.", code: "SELF_VOTE" });
      return;
    }
  }
  unavailable(res);
}

async function readOwnVote(req: Request, res: Response) {
  const parsedId = SafeId.safeParse(req.params.id);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid vote target.", code: "INVALID_VOTE_TARGET" });
    return;
  }
  const targetType = req.params.targetType as "post" | "comment";
  try {
    const result = await supabase.rpc<unknown>("get_weighted_reaction_state", {
      p_user_id: req.mappedUserId,
      p_target_type: targetType,
      p_target_id: parsedId.data,
    });
    const state = parseVoteState(result, targetType, parsedId.data);
    if (!state) {
      unavailable(res);
      return;
    }
    res.json(state);
  } catch (error) {
    databaseFailure(res, error);
  }
}

async function writeOwnVote(req: Request, res: Response) {
  const parsedId = SafeId.safeParse(req.params.id);
  const parsedBody = WriteSchema.safeParse(req.body);
  if (!parsedId.success) {
    res.status(400).json({ error: "Invalid vote target.", code: "INVALID_VOTE_TARGET" });
    return;
  }
  if (!parsedBody.success) {
    res.status(400).json({ error: "Invalid vote request.", code: "INVALID_VOTE_REQUEST" });
    return;
  }
  const targetType = req.params.targetType as "post" | "comment";
  const input = parsedBody.data;
  try {
    // Authors cannot vote on their own post. Removing a position stays allowed.
    if (targetType === "post" && input.direction !== null) {
      const [post] = await supabase.get<{ user_id: string }>("posts", {
        select: "user_id", filters: { id: `eq.${parsedId.data}` }, limit: 1,
      });
      if (post?.user_id === req.mappedUserId) {
        res.status(403).json({ error: "You cannot vote on your own post.", code: "SELF_VOTE" });
        return;
      }
    }
    // PostgREST retries the database's 40001 conflict without limit, so a stale
    // revision must be refused here and never sent to the writer.
    await serializeByKey(`vote:${req.mappedUserId}:${targetType}:${parsedId.data}`, async () => {
      const current = parseVoteState(await supabase.rpc<unknown>("get_weighted_reaction_state", {
        p_user_id: req.mappedUserId,
        p_target_type: targetType,
        p_target_id: parsedId.data,
      }), targetType, parsedId.data);
      if (!current) {
        unavailable(res);
        return;
      }
      if (current.revision !== input.expectedRevision) {
        // A retry after a lost response: the requested position is already saved.
        if (
          current.status === "ready" &&
          (current.reaction?.direction ?? null) === input.direction &&
          (current.reaction?.tier ?? null) === input.tier
        ) {
          res.json({
            targetType, targetId: parsedId.data, revision: current.revision,
            direction: input.direction, tier: input.tier, replayed: true,
          });
          return;
        }
        revisionConflict(res);
        return;
      }
      const result = await supabase.rpc<unknown>("set_weighted_reaction_two_step", {
        p_user_id: req.mappedUserId,
        p_target_type: targetType,
        p_target_id: parsedId.data,
        p_desired_direction: input.direction,
        p_desired_tier: input.tier,
        p_expected_revision: input.expectedRevision,
        p_operation_id: input.operationId,
      });
      const operation = parseOperationResult(result, targetType, parsedId.data);
      if (!operation) {
        unavailable(res);
        return;
      }
      res.json(operation);
    });
  } catch (error) {
    databaseFailure(res, error);
  }
}

for (const targetType of ["post", "comment"] as const) {
  const resource = targetType === "post" ? "posts" : "comments";
  const contentFeature = targetType === "post" ? "shared_posts_v1" : "shared_comments_v1";
  router.get(
    `/${resource}/:id/vote-state-v2`,
    (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
    featureGate,
    targetFeatureGate(targetType),
    requireServerFeature(contentFeature),
    requireServerFeature("weighted_votes_v2"),
    requireAuth,
    requireMappedIdentity,
    postOnlyWeightedVoteGate(targetType),
    (req, res) => {
      req.params.targetType = targetType;
      void readOwnVote(req, res);
    },
  );

  router.post(
    `/${resource}/:id/vote-state-v2`,
    (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
    featureGate,
    targetFeatureGate(targetType),
    requireServerFeature(contentFeature),
    requireServerFeature("weighted_votes_v2"),
    // No recent-password rule: a vote is reversible, and the rule would block
    // everyone who signed in more than five minutes ago.
    requireAuth,
    requireMappedIdentity,
    postOnlyWeightedVoteGate(targetType),
    (req, res) => {
      req.params.targetType = targetType;
      void writeOwnVote(req, res);
    },
  );
}

export default router;
