import { Router, type IRouter, type RequestHandler } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();

const CreatePostSchema = z.object({
  id: z.string().min(1).max(120),
  topicId: z.string().min(1).max(80),
  content: z.string().min(1).max(10_000),
  // Only an explicit public audience is supported; never silently strip a
  // private/Room audience from an older client and publish the post publicly.
  audience: z.literal("public"),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  postType: z.enum(["post", "question", "answer"]).default("post"),
  event: z
    .object({
      title: z.string().max(200),
      startsAt: z.number().int().positive(),
      endsAt: z.number().int().positive().optional(),
      location: z.string().max(200).optional(),
    }).strict()
    .optional(),
  mediaUrls: z.array(z.string().url().max(2000)).max(10).optional(),
  // PostgREST filters below accept only simple IDs, not filter syntax.
  brainId: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
  // Date.toISOString throws outside the JavaScript Date range.
  createdAt: z.number().int().positive().max(8_640_000_000_000_000).optional(),
}).strict();

const ReactSchema = z.object({
  reactionType: z.enum(["upvote", "downvote", "repost"]),
});

/**
 * Create a post. Authenticated users only. Posts are written to Supabase and
 * also reflected back to the client for optimistic IndexedDB caching.
 */
router.post("/posts", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, requireMappedIdentity, async (req, res) => {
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

  const row = {
    id: input.id,
    user_id: req.mappedUserId!,
    topic_id: input.topicId,
    content: input.content,
    tags: input.tags ?? [],
    post_type: input.postType,
    event: input.event ?? null,
    media_urls: input.mediaUrls ?? [],
    brain_id: input.brainId ?? null,
    created_at: new Date(input.createdAt ?? Date.now()).toISOString(),
  };

  try {
    await supabase.insert("posts", row);
    res.status(201).json({
      post: {
        id: row.id,
        userId: row.user_id,
        topicId: row.topic_id,
        content: row.content,
        tags: row.tags,
        postType: row.post_type,
        event: row.event,
        mediaUrls: row.media_urls,
        brainId: row.brain_id,
        // Do not expose vote counts, even placeholder zeros; match feed privacy.
        reactions: { repost: 0 },
        commentCount: 0,
        repostCount: 0,
        createdAt: new Date(row.created_at).getTime(),
      },
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      // A 409 does not prove the existing row belongs to this caller or
      // matches this request. Never acknowledge an unverified write as saved.
      // Safe idempotent retries require a separately verified atomic design.
      if (error.status === 409) {
        res.status(409).json({ error: "Post conflict could not be verified" });
        return;
      }
      res.status(502).json({ error: "Could not create post" });
      return;
    }
    throw error;
  }
});

/** Server-authorized atomic post vote/repost mutation. Vote totals and voter identities are never returned. */
const WeightedReactSchema = z.object({
  reactionType: z.enum(["upvote", "downvote", "repost"]),
  tier: z.enum(["mouth", "lunch", "house", "life"]).optional(),
}).strict().refine(value => value.reactionType === "repost" ? value.tier === undefined : value.tier !== undefined);

router.post("/posts/:id/react", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const parsed = WeightedReactSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid reaction", details: parsed.error.flatten() }); return; }
  const postId = String(req.params.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(postId)) { res.status(400).json({ error: "Invalid post id" }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Reaction service unavailable" }); return; }
  try {
    const result = await supabase.rpc<{ targetType: string; targetId: string; active: boolean; reactionType: string | null; tier: string | null }>("toggle_weighted_reaction", {
      p_user_id: req.auth!.uid, p_target_type: "post", p_target_id: postId,
      p_direction: parsed.data.reactionType, p_tier: parsed.data.tier ?? null,
    });
    if (!result || result.targetType !== "post" || result.targetId !== postId || typeof result.active !== "boolean") {
      res.status(502).json({ error: "Reaction result could not be verified" }); return;
    }
    res.json({ postId, active: result.active, reactionType: result.reactionType, tier: result.tier });
  } catch (error) {
    if (error instanceof SupabaseError) {
      if (error.status === 404) { res.status(404).json({ error: "Post not found" }); return; }
      if (error.status === 400 || error.status === 422) { res.status(400).json({ error: "Invalid reaction" }); return; }
      res.status(503).json({ error: "Reaction service temporarily unavailable" }); return;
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
