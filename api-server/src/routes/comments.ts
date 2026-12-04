import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { lookupMappedIdentity, requireMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
const PostIdSchema = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const CommentIdSchema = z.string().uuid();
const ContentSchema = z.string().trim().min(1).max(10_000);

interface PostRow { id: string; user_id: string }
interface CommentRow {
  id: string;
  post_id: string;
  parent_id: string | null;
  user_id: string;
  content: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  is_pinned: boolean;
}
interface ProfileRow { id: string; display_name: string; avatar_url: string | null }

function noStore(_req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  next();
}

function postgrestIn(values: string[]): string {
  return "in.(" + values.map(value => "\"" + value + "\"").join(",") + ")";
}

function mapComment(row: CommentRow, profile: ProfileRow | undefined, viewerId: string | null, postAuthorId: string) {
  return {
    id: row.id,
    postId: row.post_id,
    parentId: row.parent_id,
    authorId: row.user_id,
    authorName: profile?.display_name || "Member",
    ...(profile?.avatar_url ? { authorAvatar: profile.avatar_url } : {}),
    content: row.deleted_at ? "[deleted]" : row.content,
    reactions: {},
    createdAt: new Date(row.created_at).getTime(),
    ...(row.edited_at ? { editedAt: new Date(row.edited_at).getTime() } : {}),
    isDeleted: Boolean(row.deleted_at),
    isPinned: row.is_pinned === true,
    isOwnComment: viewerId !== null && row.user_id === viewerId,
    viewerIsPostAuthor: viewerId !== null && postAuthorId === viewerId,
  };
}

function sendDatabaseError(res: import("express").Response, error: unknown, operation: string): void {
  if (!(error instanceof SupabaseError)) throw error;
  if (error.status === 401 || error.status === 403) { res.status(403).json({ error: operation + " is not permitted" }); return; }
  if (error.status === 404) { res.status(404).json({ error: "Comment not found" }); return; }
  if (error.status === 400 || error.status === 422) { res.status(400).json({ error: "Invalid comment request" }); return; }
  res.status(503).json({ error: "Comment service temporarily unavailable" });
}

/** Public comments are visible for an existing public post. Identity mapping
 * is optional for reading: if no mapping exists, owner-only controls remain off. */
router.get("/posts/:postId/comments", noStore, optionalAuth, async (req, res) => {
  const parsedPostId = PostIdSchema.safeParse(req.params.postId);
  if (!parsedPostId.success) { res.status(400).json({ error: "Invalid post id" }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Comment service unavailable" }); return; }

  try {
    const post = await supabase.getOne<PostRow>("posts", {
      select: "id,user_id", filters: { id: "eq." + parsedPostId.data },
    });
    if (!post) { res.status(404).json({ error: "Post not found" }); return; }

    let viewerId: string | null = null;
    if (req.auth?.uid) {
      try { viewerId = await lookupMappedIdentity(req.auth.uid); }
      catch { viewerId = null; }
    }

    const rows = await supabase.get<CommentRow>("comments", {
      select: "id,post_id,parent_id,user_id,content,created_at,edited_at,deleted_at,is_pinned",
      filters: { post_id: "eq." + parsedPostId.data },
      order: [{ column: "created_at", ascending: true }, { column: "id", ascending: true }],
      limit: 501,
    });
    if (rows.length > 500) {
      res.status(503).json({ error: "This discussion is too large to load safely in one request" });
      return;
    }

    const authorIds = [...new Set(rows.map(row => row.user_id))];
    const profiles = authorIds.length ? await supabase.get<ProfileRow>("profiles", {
      select: "id,display_name,avatar_url",
      filters: { id: postgrestIn(authorIds) },
      limit: authorIds.length,
    }) : [];
    const profilesById = new Map(profiles.map(profile => [profile.id, profile]));
    res.json({ comments: rows.map(row => mapComment(row, profilesById.get(row.user_id), viewerId, post.user_id)) });
  } catch (error) {
    if (error instanceof SupabaseError) { res.status(503).json({ error: "Comment service temporarily unavailable" }); return; }
    throw error;
  }
});

const CreateCommentSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  content: ContentSchema,
}).strict();
router.post("/posts/:postId/comments", noStore, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsedPostId = PostIdSchema.safeParse(req.params.postId);
  const parsedBody = CreateCommentSchema.safeParse(req.body);
  if (!parsedPostId.success) { res.status(400).json({ error: "Invalid post id" }); return; }
  if (!parsedBody.success) { res.status(400).json({ error: "Invalid comment", details: parsedBody.error.flatten() }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Comment service unavailable" }); return; }

  try {
    const created = await supabase.rpc<Record<string, unknown>>("create_post_comment", {
      p_user_id: req.mappedUserId!,
      p_post_id: parsedPostId.data,
      p_parent_id: parsedBody.data.parentId ?? null,
      p_content: parsedBody.data.content,
    });
    if (!created || typeof created.id !== "string" || created.postId !== parsedPostId.data || created.authorId !== req.mappedUserId) {
      res.status(502).json({ error: "Comment save could not be confirmed" });
      return;
    }
    const profile = await supabase.getOne<ProfileRow>("profiles", {
      select: "id,display_name,avatar_url", filters: { id: "eq." + req.mappedUserId! },
    });
    res.status(201).json({ comment: {
      ...created,
      authorName: profile?.display_name || "Member",
      ...(profile?.avatar_url ? { authorAvatar: profile.avatar_url } : {}),
      reactions: {},
      isDeleted: false,
      isPinned: false,
      isOwnComment: true,
      isOptimistic: false,
    } });
  } catch (error) {
    sendDatabaseError(res, error, "Comment creation");
  }
});

const EditCommentSchema = z.object({ content: ContentSchema }).strict();
router.patch("/comments/:commentId", noStore, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsedId = CommentIdSchema.safeParse(req.params.commentId);
  const parsedBody = EditCommentSchema.safeParse(req.body);
  if (!parsedId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  if (!parsedBody.success) { res.status(400).json({ error: "Invalid comment", details: parsedBody.error.flatten() }); return; }
  try {
    const comment = await supabase.rpc("edit_post_comment", {
      p_user_id: req.mappedUserId!, p_comment_id: parsedId.data, p_content: parsedBody.data.content,
    });
    res.json({ comment });
  } catch (error) { sendDatabaseError(res, error, "Comment edit"); }
});

router.delete("/comments/:commentId", noStore, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsedId = CommentIdSchema.safeParse(req.params.commentId);
  if (!parsedId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const comment = await supabase.rpc("delete_post_comment", {
      p_user_id: req.mappedUserId!, p_comment_id: parsedId.data,
    });
    res.json({ comment });
  } catch (error) { sendDatabaseError(res, error, "Comment deletion"); }
});

router.post("/comments/:commentId/restore", noStore, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsedId = CommentIdSchema.safeParse(req.params.commentId);
  if (!parsedId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const comment = await supabase.rpc("restore_post_comment", {
      p_user_id: req.mappedUserId!, p_comment_id: parsedId.data,
    });
    res.json({ comment });
  } catch (error) { sendDatabaseError(res, error, "Comment restore"); }
});

router.post("/comments/:commentId/pin", noStore, requireAuth, requireMappedIdentity, async (req, res) => {
  const parsedId = CommentIdSchema.safeParse(req.params.commentId);
  if (!parsedId.success) { res.status(400).json({ error: "Invalid comment id" }); return; }
  try {
    const result = await supabase.rpc<{ commentId: string; isPinned: boolean }>("toggle_post_comment_pin", {
      p_user_id: req.mappedUserId!, p_comment_id: parsedId.data,
    });
    res.json(result);
  } catch (error) { sendDatabaseError(res, error, "Reply pin"); }
});

export default router;