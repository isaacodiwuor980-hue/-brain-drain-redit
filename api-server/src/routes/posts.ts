import { createHash } from "node:crypto";
import { Router, type IRouter, type RequestHandler } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { recordStylometry } from "../lib/stylometry";
import type { NextFunction, Request, Response } from "express";

const router: IRouter = Router();

const CreatePostSchema = z.object({
  id: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/),
  topicId: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
  content: z.string().trim().min(1).max(10_000),
  // Missing audience is private for older clients; new clients send the
  // author's explicit Public, Circle or Private choice.
  audience: z.enum(["private", "public", "circle"]).default("private"),
  circleId: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  postType: z.enum(["post", "question", "answer", "note"]).default("post"),
  event: z
    .object({
      title: z.string().max(200),
      startsAt: z.number().int().positive(),
      endsAt: z.number().int().positive().optional(),
      location: z.string().max(200).optional(),
    }).strict()
    .refine((event) => event.endsAt === undefined || event.endsAt > event.startsAt, {
      message: "Event end must be later than its start",
      path: ["endsAt"],
    })
    .optional(),
  mediaUrls: z.array(z.string().url().max(2000)).max(10).optional(),
  // PostgREST filters below accept only simple IDs, not filter syntax.
  brainId: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
  // Accepted for backwards compatibility only. The server never trusts it;
  // the database function stamps created_at with the server transaction time.
  createdAt: z.number().int().positive().max(8_640_000_000_000_000).optional(),
}).strict().superRefine((post, context) => {
  if (post.audience === "circle" && !post.circleId) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Circle audience requires a Circle", path: ["circleId"] });
  }
  if (post.audience !== "circle" && post.circleId) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Circle ID is only valid for Circle audience", path: ["circleId"] });
  }
});

async function requireSharedPosts(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedPosts) {
    res.status(404).json({ error: "Shared posts are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!config.features.sharedPostsEnabled) {
    res.status(404).json({ error: "Shared posts are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Post storage is not configured", code: "POST_BACKEND_UNAVAILABLE" });
    return;
  }
  try {
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_posts_v1" },
    });
    if (flag?.enabled !== true) {
      res.status(404).json({ error: "Shared posts are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: "Post feature status unavailable", code: "FEATURE_STATUS_UNAVAILABLE" });
  }
}

const ReactSchema = z.object({
  reactionType: z.enum(["upvote", "downvote", "repost"]),
});

/**
 * Create a post. Authenticated users only. Posts are written to Supabase and
 * also reflected back to the client for optimistic IndexedDB caching.
 */
router.post("/posts", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireSharedPosts, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsed = CreatePostSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid post", details: parsed.error.flatten() });
    return;
  }

  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Post storage is not configured" });
    return;
  }

  const input = parsed.data;

  if (input.brainId) {
    // The current visibility check and post insert are separate transactions.
    // A concurrent privacy change can otherwise attach a now-private Brain.
    // Keep this capability unavailable until the reviewed database trigger/RPC
    // is applied and verified against the live schema.
    res.status(503).json({ error: "Brain attachments temporarily unavailable" });
    return;
  }

  if (input.mediaUrls?.length) {
    res.status(503).json({ error: "Media post uploads are not enabled yet", code: "POST_MEDIA_UNAVAILABLE" });
    return;
  }

  const normalizedTags = (input.tags ?? []).map((tag) => tag.trim());
  const fingerprint = createHash("sha256").update(JSON.stringify({
    topicId: input.topicId,
    content: input.content,
    tags: normalizedTags,
    postType: input.postType,
    event: input.event ?? null,
    audience: input.audience,
    circleId: input.circleId ?? null,
  })).digest("hex");
  try {
    const saved = await supabase.rpc<Record<string, unknown>>("create_post_with_audience_idempotent_v1", {
      p_post_id: input.id,
      p_user_id: req.mappedUserId!,
      p_topic_id: input.topicId,
      p_content: input.content,
      p_tags: normalizedTags,
      p_post_type: input.postType,
      p_event: input.event ?? null,
      p_visibility: input.audience,
      p_community_id: input.circleId ?? null,
      p_fingerprint: fingerprint,
    });
    if (!saved || saved.id !== input.id || saved.user_id !== req.mappedUserId ||
        saved.topic_id !== input.topicId || typeof saved.created_at !== "string") {
      res.status(503).json({ error: "Post save could not be confirmed" });
      return;
    }

    // Stylometry EMA on fresh writes only — an idempotent replay already
    // recorded the same text; re-blending would skew the vector. Gated off
    // unless mutual match is fully released; never fails the post write.
    if (saved.replayed !== true) {
      void recordStylometry(req.mappedUserId!, input.content);
    }
    res.status(saved.replayed === true ? 200 : 201).json({
      post: {
        id: saved.id,
        userId: saved.user_id,
        topicId: saved.topic_id,
        audience: saved.visibility,
        communityId: saved.community_id ?? null,
        content: saved.content,
        tags: saved.tags ?? [],
        postType: saved.post_type,
        event: saved.event ?? null,
        mediaUrls: [],
        brainId: null,
        reactions: { repost: 0 },
        commentCount: Number(saved.comment_count ?? 0),
        repostCount: Number(saved.repost_count ?? 0),
        createdAt: Date.parse(saved.created_at),
      },
      replayed: saved.replayed === true,
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      const pgCode = parseSupabaseErrorBody(error).code;
      if (error.status === 409 || pgCode === "23505") {
        res.status(409).json({ error: "Post ID is already used by a different post", code: "POST_ID_CONFLICT" });
        return;
      }
      if (pgCode === "42501") {
        res.status(403).json({ error: "The selected audience is not available to this account", code: "POST_AUDIENCE_FORBIDDEN" });
        return;
      }
      if (pgCode === "22023") {
        res.status(400).json({ error: "Invalid post audience or content", code: "POST_INVALID" });
        return;
      }
      res.status(502).json({ error: "Could not create post" });
      return;
    }
    throw error;
  }
});

/**
 * Legacy writer is intentionally unavailable: it cannot establish mapped
 * identity, enforce recent sign-in, handle idempotent retries or hide counts.
 * No client header or feature flag can enable it. This API gate does not
 * prevent direct database or privileged-function writes.
 */
router.post("/posts/:id/react", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: "Voting temporarily unavailable" });
});

const RepostSchema = z.object({ on: z.boolean() }).strict();

/**
 * Repost or undo. Only public posts can be passed on, so a repost can never
 * widen who sees something. One row per person per post; repeats are harmless.
 */
router.post("/posts/:id/repost", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireSharedPosts, requireAuth, requireMappedIdentity, async (req, res) => {
  const body = RepostSchema.safeParse(req.body);
  const postId = String(req.params.id ?? "");
  if (!body.success || !/^[A-Za-z0-9_-]{1,120}$/.test(postId)) {
    res.status(400).json({ error: "Invalid repost" });
    return;
  }
  const userId = req.mappedUserId!;
  const row = { target_type: "post", target_id: postId, user_id: userId, reaction_type: "repost" };
  try {
    const access = await supabase.rpc<{ authorized?: boolean; visibility?: string }>("authorize_post_access_v1", {
      p_post_id: postId, p_viewer_id: userId,
    });
    if (access?.authorized !== true) {
      res.status(404).json({ error: "Post not found" });
      return;
    }
    if (access.visibility !== "public") {
      res.status(403).json({ error: "Only public posts can be reposted" });
      return;
    }
    let changed = true;
    if (body.data.on) {
      try {
        await supabase.insert("reactions", row);
      } catch (error) {
        if (!(error instanceof SupabaseError) || error.status !== 409) throw error;
        changed = false;
      }
    } else {
      await supabase.delete("reactions", {
        target_type: "post", target_id: postId, user_id: userId, reaction_type: "repost",
      });
    }
    res.json({ postId, reposted: body.data.on, changed });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Repost failed");
      res.status(502).json({ error: "Could not record the repost" });
      return;
    }
    throw error;
  }
});

/** Unmounted legacy implementation retained solely for synthetic regression
 * tests and migration analysis. Never mount in a live router. */
export const legacyReactionHandlerForTests: RequestHandler = async (req, res) => {
  const parsed = ReactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid reaction" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Reaction storage is not configured" });
    return;
  }

  const postId = String(req.params.id ?? "");
  // Strict slug/UUID validation — prevents PostgREST filter-injection on eq.<id>.
  if (!/^[A-Za-z0-9_-]+$/.test(postId)) {
    res.status(400).json({ error: "Invalid post id" });
    return;
  }
  const userId = req.auth!.uid;
  const { reactionType } = parsed.data;

  try {
    // Fetch the post to ensure it exists.
    const post = await supabase.getOne<{ id: string }>("posts", {
      filters: { id: `eq.${postId}` },
    });
    if (!post) {
      res.status(404).json({ error: "Post not found" });
      return;
    }

    // Fetch this user's current votes on the post.
    const existing = await supabase.get<{ id: string; reaction_type: string }>(
      "reactions",
      {
        filters: {
          target_type: "eq.post",
          target_id: `eq.${postId}`,
          user_id: `eq.${userId}`,
        },
      },
    );

    const currentRepost = existing.find((r) => r.reaction_type === "repost");

    if (reactionType === "repost") {
      if (currentRepost) {
        await supabase.delete("reactions", { id: currentRepost.id });
      } else {
        await supabase.insert("reactions", {
          target_type: "post",
          target_id: postId,
          user_id: userId,
          reaction_type: "repost",
        });
      }
    } else {
      // Remove each existing vote at most once, even if legacy data contains
      // both directions. The active direction toggles off; otherwise switch.
      const votes = existing.filter((r) => r.reaction_type === "upvote" || r.reaction_type === "downvote");
      const isActive = votes.some((r) => r.reaction_type === reactionType);
      for (const vote of votes) {
        await supabase.delete("reactions", { id: vote.id });
      }
      if (!isActive) {
        await supabase.insert("reactions", {
          target_type: "post",
          target_id: postId,
          user_id: userId,
          reaction_type: reactionType,
        });
      }
    }

    // Return fresh counts.
    const all = await supabase.get<{ reaction_type: string }>("reactions", {
      filters: { target_type: "eq.post", target_id: `eq.${postId}` },
    });
    const counts = {
      upvote: all.filter((r) => r.reaction_type === "upvote").length,
      downvote: all.filter((r) => r.reaction_type === "downvote").length,
      repost: all.filter((r) => r.reaction_type === "repost").length,
    };

    res.json({ postId, reactions: counts });
  } catch (error) {
    if (error instanceof SupabaseError) {
      res.status(502).json({ error: "Could not record reaction" });
      return;
    }
    throw error;
  }
};

export default router;
