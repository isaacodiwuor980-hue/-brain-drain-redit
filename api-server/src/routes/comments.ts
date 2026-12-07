import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { supabase, SupabaseError } from "../lib/supabase";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireMappedIdentity, lookupMappedIdentity } from "../middleware/identity-map";

const router: IRouter = Router();
const SafeId = z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/);
const CommentsCursorSchema = z.object({
  createdAt: z.string().datetime({ offset: true }),
  id: SafeId,
}).strict();
const COMMENTS_PAGE_SIZE = 200;
const CreateCommentSchema = z.object({
  id: SafeId,
  parentId: SafeId.nullable(),
  content: z.string().trim().min(1).max(10000),
}).strict();
const EditCommentSchema = z.object({ content: z.string().trim().min(1).max(10000) }).strict();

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
interface ProfileRow {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
}
interface OwnVoteRow {
  target_id: string;
  reaction_type: "upvote" | "downvote";
  tier: "mouth" | "lunch" | "house" | "life";
}

async function requireSharedComments(_req: Request, res: Response, next: NextFunction) {
  if (!config.features.sharedCommentsEnabled) {
    res.status(404).json({ error: "Shared comments are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Comment storage is unavailable", code: "COMMENT_BACKEND_UNAVAILABLE" });
    return;
  }
  try {
    const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_comments_v1" },
    });
    if (flag?.enabled !== true) {
      res.status(404).json({ error: "Shared comments are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: "Comment feature status unavailable", code: "FEATURE_STATUS_UNAVAILABLE" });
  }
}

function mapComment(
  row: CommentRow,
  profile: ProfileRow | undefined,
  ownVote?: OwnVoteRow,
  viewerId?: string | null,
  postAuthorId?: string,
) {
  const isDeleted = row.deleted_at !== null;
  return {
    id: row.id,
    postId: row.post_id,
    parentId: row.parent_id,
    authorId: row.user_id,
    authorName: profile?.display_name?.trim() || "Member",
    authorAvatar: profile?.avatar_url ?? undefined,
    content: isDeleted ? "[deleted]" : row.content,
    reactions: {},
    createdAt: Date.parse(row.created_at),
    ...(row.edited_at ? { editedAt: Date.parse(row.edited_at) } : {}),
    isDeleted,
    isPinned: row.is_pinned === true,
    deliveryState: "shared" as const,
    isOwn: Boolean(viewerId && viewerId === row.user_id),
    isPostAuthor: Boolean(viewerId && postAuthorId && viewerId === postAuthorId),
    ...(ownVote ? {
      myVote: ownVote.reaction_type === "upvote" ? "up" : "down",
      myVoteTier: ownVote.tier,
    } : {}),
    isConfidential: false,
  };
}

function mapFailure(res: Response, error: unknown, action: string) {
  if (error instanceof SupabaseError) {
    const status = error.status === 401 || error.status === 403 || error.status === 404 || error.status === 409
      ? error.status
      : 503;
    res.status(status).json({ error: action });
    return;
  }
  res.status(503).json({ error: action });
}

// Public comment reads never disclose vote totals, individual voters, or
// private comment state. Only the authenticated caller's own vote is queried.
router.get(
  "/posts/:postId/comments",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  optionalAuth,
  async (req, res) => {
    const postId = SafeId.safeParse(req.params.postId);
    const cursorToken = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional()
      .safeParse(req.query.cursor);
    if (!postId.success) {
      res.status(400).json({ error: "Invalid post id" });
      return;
    }
    if (!cursorToken.success) {
      res.status(400).json({ error: "Invalid comment cursor", code: "INVALID_COMMENT_CURSOR" });
      return;
    }

    let cursor: z.infer<typeof CommentsCursorSchema> | null = null;
    if (cursorToken.data) {
      try {
        cursor = CommentsCursorSchema.parse(
          JSON.parse(Buffer.from(cursorToken.data, "base64url").toString("utf8")),
        );
      } catch {
        res.status(400).json({ error: "Invalid comment cursor", code: "INVALID_COMMENT_CURSOR" });
        return;
      }
    }

    try {
      const post = await supabase.getOne<{ id: string; user_id: string }>("posts", {
        select: "id,user_id",
        filters: { id: `eq.${postId.data}` },
      });
      if (!post) {
        res.status(404).json({ error: "Post not found" });
        return;
      }

      const commentFilters: Record<string, string> = {
        post_id: `eq.${postId.data}`,
      };
      if (cursor) {
        // Descending keyset pagination is stable when new comments are added;
        // unlike offset pagination, new rows cannot shift an older page.
        commentFilters.or = `(created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id}))`;
      }
      const fetchedRows = await supabase.get<CommentRow>("comments", {
        select: "id,post_id,parent_id,user_id,content,created_at,edited_at,deleted_at,is_pinned",
        filters: commentFilters,
        order: [
          { column: "created_at", ascending: false },
          { column: "id", ascending: false },
        ],
        limit: COMMENTS_PAGE_SIZE + 1,
      });
      const hasMore = fetchedRows.length > COMMENTS_PAGE_SIZE;
      const rows = fetchedRows.slice(0, COMMENTS_PAGE_SIZE);
      const lastRow = rows[rows.length - 1];
      const nextCursor = hasMore && lastRow
        ? Buffer.from(JSON.stringify({
            createdAt: new Date(lastRow.created_at).toISOString(),
            id: lastRow.id,
          })).toString("base64url")
        : null;

      const userIds = [...new Set(rows.map((row) => row.user_id))];
      const profiles = userIds.length
        ? await supabase.get<ProfileRow>("profiles", {
            select: "id,display_name,avatar_url",
            filters: { id: `in.(${userIds.map((id) => `"${id}"`).join(",")})` },
            limit: userIds.length,
          })
        : [];
      const profileById = new Map(profiles.map((profile) => [profile.id, profile]));

      let ownVotes: OwnVoteRow[] = [];
      let viewerId: string | null = null;
      const subject = req.auth?.uid;
      if (subject && rows.length) {
        try {
          viewerId = await lookupMappedIdentity(subject);
          if (viewerId) {
            const ids = rows.map((row) => row.id);
            ownVotes = await supabase.get<OwnVoteRow>("reactions", {
              select: "target_id,reaction_type,tier",
              filters: {
                target_type: "eq.comment",
                target_id: `in.(${ids.map((id) => `"${id}"`).join(",")})`,
                user_id: `eq.${viewerId}`,
                reaction_type: "in.(upvote,downvote)",
              },
              limit: ids.length,
            });
          }
        } catch {
          // Public comment reading remains available if optional own-state
          // lookup is unavailable. Do not guess the caller's identity.
          ownVotes = [];
        }
      }

      const votesByComment = new Map(ownVotes.map((vote) => [vote.target_id, vote]));
      res.json({
        comments: rows.map((row) => mapComment(
          row,
          profileById.get(row.user_id),
          votesByComment.get(row.id),
          viewerId,
          post.user_id,
        )),
        source: "supabase",
        hasMore,
        nextCursor,
      });
    } catch (error) {
      mapFailure(res, error, "Comments are temporarily unavailable");
    }
  },
);

// Client-generated stable IDs let an uncertain write be verified/replayed
// without creating a second comment. The backend always supplies the owner.
router.post(
  "/posts/:postId/comments",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const postId = SafeId.safeParse(req.params.postId);
    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!postId.success) {
      res.status(400).json({ error: "Invalid post id" });
      return;
    }
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid comment", details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await supabase.rpc<Record<string, unknown>>("create_post_comment_idempotent", {
        p_user_id: req.mappedUserId,
        p_comment_id: parsed.data.id,
        p_post_id: postId.data,
        p_parent_id: parsed.data.parentId,
        p_content: parsed.data.content,
      });
      if (!result || result.id !== parsed.data.id || result.postId !== postId.data) {
        res.status(503).json({ error: "Comment save could not be confirmed" });
        return;
      }

      const profile = await supabase.getOne<ProfileRow>("profiles", {
        select: "id,display_name,avatar_url",
        filters: { id: `eq.${req.mappedUserId}` },
      });
      const comment = {
        ...result,
        authorId: req.mappedUserId,
        authorName: profile?.display_name?.trim() || req.auth?.displayName || "Member",
        authorAvatar: profile?.avatar_url ?? undefined,
        reactions: {},
        deliveryState: "shared",
        isOwn: true,
        isConfidential: false,
        isOptimistic: false,
      };
      res.status(result.replayed === true ? 200 : 201).json({ comment });
    } catch (error) {
      mapFailure(res, error, "Comment could not be saved or verified");
    }
  },
);

router.patch(
  "/comments/:commentId",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    const parsed = EditCommentSchema.safeParse(req.body);
    if (!commentId.success || !parsed.success) {
      res.status(400).json({ error: "Invalid comment update" });
      return;
    }
    try {
      const comment = await supabase.rpc("edit_post_comment", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
        p_content: parsed.data.content,
      });
      res.json({ comment });
    } catch (error) {
      mapFailure(res, error, "Comment could not be edited");
    }
  },
);

router.delete(
  "/comments/:commentId",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    if (!commentId.success) {
      res.status(400).json({ error: "Invalid comment id" });
      return;
    }
    try {
      const comment = await supabase.rpc("delete_post_comment", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
      });
      res.json({ comment });
    } catch (error) {
      mapFailure(res, error, "Comment could not be deleted");
    }
  },
);

router.post(
  "/comments/:commentId/restore",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    if (!commentId.success) {
      res.status(400).json({ error: "Invalid comment id" });
      return;
    }
    try {
      const comment = await supabase.rpc("restore_post_comment", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
      });
      res.json({ comment });
    } catch (error) {
      mapFailure(res, error, "Comment could not be restored");
    }
  },
);

router.post(
  "/comments/:commentId/pin",
  requireSharedComments,
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    if (!commentId.success) {
      res.status(400).json({ error: "Invalid comment id" });
      return;
    }
    try {
      const result = await supabase.rpc<{ commentId: string; isPinned: boolean }>("toggle_post_comment_pin", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
      });
      res.json(result);
    } catch (error) {
      mapFailure(res, error, "Reply could not be pinned");
    }
  },
);

export default router;
