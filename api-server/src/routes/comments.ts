import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { optionalAuth, requireAuth } from "../middleware/auth";

const router: IRouter = Router();
const PostId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const CommentId = z.string().uuid();
const Tier = z.enum(["mouth", "lunch", "house", "life"]);

interface CommentRow {
  id: string; post_id: string; parent_id: string | null; user_id: string; content: string;
  created_at: string; edited_at: string | null; deleted_at: string | null; is_pinned: boolean;
}
interface ProfileRow { id: string; display_name: string; avatar_url: string | null }

function mapComment(row: CommentRow, profile: ProfileRow | undefined, ownVote?: { reaction_type: string; tier: string }) {
  return {
    id: row.id,
    postId: row.post_id,
    parentId: row.parent_id,
    authorId: row.user_id,
    authorName: profile?.display_name || "Member",
    authorAvatar: profile?.avatar_url ?? undefined,
    content: row.deleted_at ? "[deleted]" : row.content,
    reactions: {},
    createdAt: new Date(row.created_at).getTime(),
    ...(row.edited_at ? { editedAt: new Date(row.edited_at).getTime() } : {}),
    isDeleted: Boolean(row.deleted_at),
    isPinned: row.is_pinned === true,
    ...(ownVote && (ownVote.reaction_type === "upvote" || ownVote.reaction_type === "downvote")
      ? { myVote: ownVote.reaction_type === "upvote" ? "up" : "down", myVoteTier: ownVote.tier } : {}),
  };
}

router.get("/posts/:postId/comments", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, optionalAuth, async (req, res) => {
  const postId = PostId.safeParse(req.params.postId);
  if (!postId.success) { res.status(400).json({ error: "Invalid post id" }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Comments are temporarily unavailable" }); return; }
  try {
    const rows = await supabase.get<CommentRow>("comments", {
      select: "id,post_id,parent_id,user_id,content,created_at,edited_at,deleted_at,is_pinned",
      filters: { post_id: "eq." + postId.data },
      order: [{ column: "created_at", ascending: true }, { column: "id", ascending: true }],
      limit: 500,
    });
    const userIds = [...new Set(rows.map(row => row.user_id))];
    const profiles = userIds.length ? await supabase.get<ProfileRow>("profiles", {
      select: "id,display_name,avatar_url",
      filters: { id: "in.(" + userIds.map(id => "\"" + id + "\"").join(",") + ")" },
      limit: userIds.length,
    }) : [];
    const profileById = new Map(profiles.map(profile => [profile.id, profile]));
    const ownVotes = req.auth?.uid && rows.length ? await supabase.get<{ target_id: string; reaction_type: string; tier: string }>("reactions", {
      select: "target_id,reaction_type,tier",
      filters: {
        target_type: "eq.comment",
        target_id: "in.(" + rows.map(row => "\"" + row.id + "\"").join(",") + ")",
        user_id: "eq." + req.auth.uid,
        reaction_type: "in.(upvote,downvote)",
      },
      limit: rows.length,
    }) : [];
    const votesById = new Map(ownVotes.map(vote => [vote.target_id, vote]));
    res.json({ comments: rows.map(row => mapComment(row, profileById.get(row.user_id), votesById.get(row.id))) });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(503).json({ error: "Comments are temporarily unavailable" }); return; }
    throw error;
  }
});

const CreateCommentSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  content: z.string().trim().min(1).max(10000),
}).strict();
router.post("/posts/:postId/comments", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const postId = PostId.safeParse(req.params.postId);
  const parsed = CreateCommentSchema.safeParse(req.body);
  if (!postId.success) { res.status(400).json({ error: "Invalid post id" }); return; }
  if (!parsed.success) { res.status(400).json({ error: "Invalid comment", details: parsed.error.flatten() }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Comments are temporarily unavailable" }); return; }
  try {
    const created = await supabase.rpc<Record<string, unknown>>("create_post_comment", {
      p_user_id: req.auth!.uid, p_post_id: postId.data, p_parent_id: parsed.data.parentId ?? null, p_content: parsed.data.content,
    });
    if (!created || typeof created.id !== "string" || created.postId !== postId.data) {
      res.status(503).json({ error: "Comment save could not be confirmed" }); return;
    }
    const profile = await supabase.getOne<ProfileRow>("profiles", {
      select: "id,display_name,avatar_url", filters: { id: "eq." + req.auth!.uid },
    });
    res.status(201).json({ comment: { ...created, authorName: profile?.display_name || req.auth?.displayName || "Member", authorAvatar: profile?.avatar_url ?? undefined, reactions: {}, isOptimistic: false } });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(400).json({ error: "Comment could not be saved" }); return; }
    throw error;
  }
});

const EditCommentSchema = z.object({ content: z.string().trim().min(1).max(10000) }).strict();
router.patch("/comments/:commentId", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const commentId = CommentId.safeParse(req.params.commentId);
  const parsed = EditCommentSchema.safeParse(req.body);
  if (!commentId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  if (!parsed.success) { res.status(400).json({ error: "Invalid comment", details: parsed.error.flatten() }); return; }
  try {
    const updated = await supabase.rpc<Record<string, unknown>>("edit_post_comment", { p_user_id: req.auth!.uid, p_comment_id: commentId.data, p_content: parsed.data.content });
    res.json({ comment: updated });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(error.status === 403 ? 403 : 404).json({ error: "Comment could not be edited" }); return; }
    throw error;
  }
});

router.delete("/comments/:commentId", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const commentId = CommentId.safeParse(req.params.commentId);
  if (!commentId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const deleted = await supabase.rpc<Record<string, unknown>>("delete_post_comment", { p_user_id: req.auth!.uid, p_comment_id: commentId.data });
    res.json({ comment: deleted });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(error.status === 403 ? 403 : 404).json({ error: "Comment could not be deleted" }); return; }
    throw error;
  }
});

router.post("/comments/:commentId/restore", requireAuth, async (req, res) => {
  const commentId = CommentId.safeParse(req.params.commentId);
  if (!commentId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const restored = await supabase.rpc<Record<string, unknown>>("restore_post_comment", { p_user_id: req.auth!.uid, p_comment_id: commentId.data });
    res.json({ comment: restored });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(error.status === 403 ? 403 : 404).json({ error: "Comment could not be restored" }); return; }
    throw error;
  }
});
router.post("/comments/:commentId/pin", requireAuth, async (req, res) => {
  const commentId = CommentId.safeParse(req.params.commentId);
  if (!commentId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const result = await supabase.rpc<{ commentId: string; isPinned: boolean }>("toggle_post_comment_pin", { p_user_id: req.auth!.uid, p_comment_id: commentId.data });
    res.json(result);
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(error.status === 403 ? 403 : 404).json({ error: "Reply could not be pinned" }); return; }
    throw error;
  }
});

const CommentReactionSchema = z.object({ reactionType: z.enum(["upvote", "downvote"]), tier: Tier }).strict();
router.post("/comments/:commentId/react", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, requireAuth, async (req, res) => {
  const commentId = CommentId.safeParse(req.params.commentId);
  const parsed = CommentReactionSchema.safeParse(req.body);
  if (!commentId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  if (!parsed.success) { res.status(400).json({ error: "Invalid weighted reaction" }); return; }
  try {
    const result = await supabase.rpc("toggle_weighted_reaction", {
      p_user_id: req.auth!.uid, p_target_type: "comment", p_target_id: commentId.data,
      p_direction: parsed.data.reactionType, p_tier: parsed.data.tier,
    });
    res.json({ commentId: commentId.data, result });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(error.status === 404 ? 404 : 503).json({ error: "Comment reaction unavailable" }); return; }
    throw error;
  }
});

export default router;