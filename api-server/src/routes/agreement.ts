import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import {
  createFirestoreDocument,
  deleteFirestoreDocument,
  FirestoreRestError,
  getFirestoreDocument,
} from "../lib/firestore-rest";
import { extractBearerToken } from "../lib/firebase-auth";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const TIERS = ["mouth", "lunch", "house", "life"] as const;
const WEIGHT: Record<(typeof TIERS)[number], number> = {
  mouth: 1,
  lunch: 2,
  house: 3,
  life: 4,
};

type AgreementTier = (typeof TIERS)[number];
type AgreementDirection = "agree" | "disagree";
interface AgreementDocument extends Record<string, unknown> {
  userId: string;
  targetType: "post" | "comment";
  targetId: string;
  postId: string;
  topicId: string;
  direction: AgreementDirection;
  tier: AgreementTier;
  weight: number;
  createdAt: number;
}
interface TargetContext {
  collectionPath: string;
  targetType: "post" | "comment";
  targetId: string;
  postId: string;
  topicId: string;
}

const ChoiceSchema = z.object({
  direction: z.enum(["agree", "disagree"]),
  tier: z.enum(TIERS),
}).strict();

function bearer(req: Request): string | null {
  return extractBearerToken(req.headers.authorization);
}

function mapError(res: Response, error: unknown, message: string) {
  if (error instanceof FirestoreRestError) {
    const status = error.status === 0 ? 503
      : [400, 401, 403, 404, 409, 429].includes(error.status)
        ? error.status
        : error.status >= 500 ? 502 : 400;
    res.status(status).json({ error: message });
    return;
  }
  res.status(502).json({ error: message });
}

async function resolveTarget(
  req: Request,
  token: string,
  targetType: "post" | "comment",
): Promise<TargetContext> {
  const postId = String(req.params.postId ?? "");
  if (!SAFE_ID.test(postId)) throw new FirestoreRestError(400, "Invalid post ID");
  const post = await getFirestoreDocument<Record<string, unknown>>(`posts/${postId}`, token);
  if (post.data.isPublic !== true || typeof post.data.topicId !== "string" || !post.data.topicId) {
    throw new FirestoreRestError(404, "Target unavailable");
  }
  if (targetType === "post") {
    return {
      collectionPath: `posts/${postId}/reactions`,
      targetType: "post",
      targetId: postId,
      postId,
      topicId: post.data.topicId,
    };
  }

  const commentId = String(req.params.commentId ?? "");
  if (!SAFE_ID.test(commentId)) throw new FirestoreRestError(400, "Invalid comment ID");
  const comment = await getFirestoreDocument<Record<string, unknown>>(
    `posts/${postId}/comments/${commentId}`,
    token,
  );
  if (comment.data.isDeleted === true || comment.data.isConfidential === true) {
    throw new FirestoreRestError(404, "Target unavailable");
  }
  return {
    collectionPath: `posts/${postId}/comments/${commentId}/reactions`,
    targetType: "comment",
    targetId: commentId,
    postId,
    topicId: post.data.topicId,
  };
}

async function getOwnReaction(
  context: TargetContext,
  userId: string,
  token: string,
): Promise<AgreementDocument | null> {
  try {
    const row = await getFirestoreDocument<AgreementDocument>(
      `${context.collectionPath}/${userId}`,
      token,
    );
    if (
      row.data.userId !== userId ||
      row.data.targetType !== context.targetType ||
      row.data.targetId !== context.targetId ||
      row.data.postId !== context.postId ||
      row.data.topicId !== context.topicId ||
      !["agree", "disagree"].includes(String(row.data.direction)) ||
      !TIERS.includes(row.data.tier)
    ) {
      throw new FirestoreRestError(502, "Invalid own reaction record");
    }
    return row.data;
  } catch (error) {
    if (error instanceof FirestoreRestError && error.status === 404) return null;
    throw error;
  }
}

function responseShape(reaction: AgreementDocument | null) {
  if (!reaction) return { reaction: null };
  // Never expose aggregates, other voters, or a post-level score.
  return {
    reaction: {
      direction: reaction.direction,
      tier: reaction.tier,
      weight: reaction.weight,
      createdAt: reaction.createdAt,
    },
  };
}

function makeHandlers(targetType: "post" | "comment") {
  const suffix = targetType === "post"
    ? "/posts/:postId/agreement"
    : "/posts/:postId/comments/:commentId/agreement";

  router.get(suffix, requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.auth?.uid;
    const token = bearer(req);
    if (!userId || !token) { res.status(401).json({ error: "Authentication required" }); return; }
    try {
      const context = await resolveTarget(req, token, targetType);
      const current = await getOwnReaction(context, userId, token);
      res.json(responseShape(current));
    } catch (error) {
      mapError(res, error, "Your current position is unavailable");
    }
  });

  router.post(suffix, requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.auth?.uid;
    const token = bearer(req);
    if (!userId || !token) { res.status(401).json({ error: "Authentication required" }); return; }
    const parsed = ChoiceSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Invalid agreement choice" }); return; }

    try {
      const context = await resolveTarget(req, token, targetType);
      const existing = await getOwnReaction(context, userId, token);
      if (existing) {
        if (existing.direction === parsed.data.direction && existing.tier === parsed.data.tier) {
          res.json(responseShape(existing));
        } else {
          res.status(409).json({ error: "Remove your current position before choosing another." });
        }
        return;
      }

      const reaction: AgreementDocument = {
        userId,
        targetType,
        targetId: context.targetId,
        postId: context.postId,
        topicId: context.topicId,
        direction: parsed.data.direction,
        tier: parsed.data.tier,
        weight: WEIGHT[parsed.data.tier],
        createdAt: Date.now(),
      };

      try {
        await createFirestoreDocument<AgreementDocument>(
          context.collectionPath,
          userId,
          reaction,
          token,
        );
        res.status(201).json(responseShape(reaction));
      } catch (error) {
        // A competing device may have created the user's one allowed choice.
        // Re-read and treat an identical choice as idempotent; never overwrite it.
        if (!(error instanceof FirestoreRestError) || error.status !== 409) throw error;
        const current = await getOwnReaction(context, userId, token);
        if (current && current.direction === reaction.direction && current.tier === reaction.tier) {
          res.json(responseShape(current));
        } else {
          res.status(409).json({ error: "A position already exists. Remove it before choosing again." });
        }
      }
    } catch (error) {
      mapError(res, error, "Could not save your position");
    }
  });

  router.delete(suffix, requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.auth?.uid;
    const token = bearer(req);
    if (!userId || !token) { res.status(401).json({ error: "Authentication required" }); return; }
    try {
      const context = await resolveTarget(req, token, targetType);
      const current = await getOwnReaction(context, userId, token);
      if (!current) { res.json({ removed: false }); return; }
      await deleteFirestoreDocument(`${context.collectionPath}/${userId}`, token);
      res.json({ removed: true });
    } catch (error) {
      mapError(res, error, "Could not remove your position");
    }
  });
}

makeHandlers("post");
makeHandlers("comment");

export default router;
