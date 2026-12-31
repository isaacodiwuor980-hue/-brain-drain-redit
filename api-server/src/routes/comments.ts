import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import {
  authorizeCommentAccess,
  authorizePostAccess,
  ContentAuthorizationError,
  filterBlockedAuthorRows,
} from "../lib/content-authorization";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase, SupabaseError } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireMappedIdentity, lookupMappedIdentity } from "../middleware/identity-map";
import { COMMENT_SOURCE_VOTE_RELEASE_APPROVED } from "../lib/label-release";
import { getAllRows } from "../lib/supabase-pages";
import { debateOrder } from "../lib/debate-order";
import { commentSourceLabel } from "../../../lib/comment-source-label";
import { BINARY_COMMENT_VOTE_RELEASE_APPROVED } from "../lib/binary-comment-vote-release";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { recordPublicCommentStylometry } from "../lib/stylometry";

const router: IRouter = Router();

// Independent, code-owned release interlock for binary comment voting.
// It cannot be enabled by environment variables or database flags.
// Keep it false until centralized visibility, block, audience, circle-membership
// and moderation authorization is implemented and verified.
function requireBinaryCommentVoteRelease(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!BINARY_COMMENT_VOTE_RELEASE_APPROVED) {
    res.status(404).json({
      error: "Binary comment voting is not approved for release",
      code: "COMMENT_VOTING_DISABLED",
    });
    return;
  }
  next();
}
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
const BinaryCommentVoteDirection = z.enum(["upvote", "downvote"]);
const BinaryCommentVoteWriteSchema = z.object({
  direction: BinaryCommentVoteDirection.nullable(),
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  operationId: z.string().uuid(),
}).strict();

interface BinaryCommentVoteState {
  commentId: string;
  revision: number;
  direction: "upvote" | "downvote" | null;
}

interface BinaryCommentVoteOperation extends BinaryCommentVoteState {
  replayed: boolean;
}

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

async function requireSharedComments(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedComments) {
    res.status(404).json({ error: "Shared comments are disabled", code: "FEATURE_DISABLED" });
    return;
  }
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
    isConfidential: false,
  };
}

async function sourceSummaries(commentIds: string[], viewerId: string | null) {
  const summaries = new Map(commentIds.map((id) => [id, { house: 0, mouth: 0, mine: null as string | null }]));
  if (commentIds.length) {
    const votes = await getAllRows<{ comment_id: string; user_id: string; source: "house" | "mouth" }>("comment_source_votes", {
      select: "comment_id,user_id,source",
      filters: { comment_id: `in.(${commentIds.map((id) => `"${id}"`).join(",")})` },
      order: [{ column: "comment_id" }, { column: "user_id" }],
    });
    for (const vote of votes) {
      const summary = summaries.get(vote.comment_id);
      if (!summary) continue;
      summary[vote.source]++;
      if (vote.user_id === viewerId) summary.mine = vote.source;
    }
  }
  return new Map([...summaries].map(([id, s]) => [id, { sourceLabel: commentSourceLabel(s.house, s.mouth), sourceMine: s.mine }]));
}

function mapFailure(res: Response, error: unknown, action: string) {
  if (error instanceof ContentAuthorizationError) {
    res.status(error.status).json({ error: action, code: error.code });
    return;
  }
  if (error instanceof SupabaseError) {
    const status = error.status === 401 || error.status === 403 || error.status === 404 || error.status === 409
      ? error.status
      : 503;
    res.status(status).json({ error: action });
    return;
  }
  res.status(503).json({ error: action });
}

function parseBinaryCommentVoteState(
  value: unknown,
  expectedCommentId: string,
): BinaryCommentVoteState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.commentId !== expectedCommentId ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 0
  ) return null;

  let direction: BinaryCommentVoteState["direction"];
  if (row.direction === "upvote") direction = "upvote";
  else if (row.direction === "downvote") direction = "downvote";
  else if (row.direction === null) direction = null;
  else return null;

  return {
    commentId: expectedCommentId,
    revision: row.revision,
    direction,
  };
}

function parseBinaryCommentVoteOperation(
  value: unknown,
  expectedCommentId: string,
): BinaryCommentVoteOperation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const state = parseBinaryCommentVoteState(row, expectedCommentId);
  if (!state || typeof row.replayed !== "boolean") return null;
  return { ...state, replayed: row.replayed };
}

function mapBinaryCommentVoteFailure(res: Response, error: unknown) {
  if (error instanceof SupabaseError) {
    // Never return the raw upstream database response.
    const { code } = parseSupabaseErrorBody(error);

    if (code === "40001") {
      res.status(409).json({
        error: "Comment vote state changed. Refresh and retry.",
        code: "COMMENT_VOTE_REVISION_CONFLICT",
      });
      return;
    }
    if (code === "23505") {
      res.status(409).json({
        error: "Comment vote operation ID conflicts with an earlier request.",
        code: "COMMENT_VOTE_OPERATION_CONFLICT",
      });
      return;
    }
    if (code === "P1001") {
      res.status(409).json({
        error: "Remove your current comment vote before changing direction.",
        code: "COMMENT_VOTE_REMOVE_FIRST",
      });
      return;
    }
    if (code === "42501") {
      res.status(403).json({ error: "Comment voting is not permitted.", code: "COMMENT_VOTE_FORBIDDEN" });
      return;
    }
    if (code === "P0002") {
      res.status(404).json({ error: "Comment vote target unavailable.", code: "COMMENT_VOTE_TARGET_UNAVAILABLE" });
      return;
    }
    if (code === "22023") {
      res.status(400).json({ error: "Invalid comment vote request.", code: "INVALID_COMMENT_VOTE" });
      return;
    }
  }

  res.status(503).json({
    error: "Comment vote service temporarily unavailable.",
    code: "COMMENT_VOTE_UNAVAILABLE",
  });
}

/**
 * After a viewer votes, comments by people who voted the other way are mixed
 * toward the top. The database returns those authors only when the viewer has
 * voted and enough people are on the other side; nobody's vote is sent out.
 * Any failure (including the function not being installed) keeps newest first.
 */
async function debateRanks(postId: string, viewerId: string, rows: CommentRow[]) {
  try {
    const opposing = await supabase.rpc<unknown>("debate_opposing_commenters_v1", {
      p_post_id: postId,
      p_viewer_id: viewerId,
    });
    if (!Array.isArray(opposing) || !opposing.length) return null;
    return debateOrder(
      rows.filter((row) => row.parent_id === null),
      new Set(opposing.filter((id): id is string => typeof id === "string")),
    );
  } catch {
    return null;
  }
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
      let viewerId: string | null = null;
      const subject = req.auth?.uid;
      if (subject) {
        try {
          viewerId = await lookupMappedIdentity(subject);
        } catch {
          // Public comment reading remains available if optional identity
          // resolution is unavailable. Do not guess the caller's ownership.
          viewerId = null;
        }
      }

      const post = await authorizePostAccess(postId.data, viewerId);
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

      // The screen hides a reply whose parent it does not have, so a new reply
      // to a comment outside this page brings that parent chain with it.
      const pageRows = [...rows];
      const have = new Set(pageRows.map((row) => row.id));
      for (let level = 0; level < 10; level += 1) {
        const missing = [...new Set(pageRows
          .map((row) => row.parent_id)
          .filter((id): id is string => typeof id === "string" && SafeId.safeParse(id).success && !have.has(id)))]
          .slice(0, COMMENTS_PAGE_SIZE);
        if (!missing.length) break;
        const parents = await supabase.get<CommentRow>("comments", {
          select: "id,post_id,parent_id,user_id,content,created_at,edited_at,deleted_at,is_pinned",
          filters: { post_id: `eq.${postId.data}`, id: `in.(${missing.map((id) => `"${id}"`).join(",")})` },
          limit: missing.length,
        });
        missing.forEach((id) => have.add(id));
        pageRows.push(...parents.filter((parent) => !pageRows.some((row) => row.id === parent.id)));
      }

      const visibleRows = await filterBlockedAuthorRows(viewerId, pageRows);
      const userIds = [...new Set(visibleRows.map((row) => row.user_id))];
      const profiles = userIds.length
        ? await supabase.get<ProfileRow>("profiles", {
            select: "id,display_name,avatar_url",
            filters: { id: `in.(${userIds.map((id) => `"${id}"`).join(",")})` },
            limit: userIds.length,
          })
        : [];
      const profileById = new Map(profiles.map((profile) => [profile.id, profile]));

      // Only sent while House/Mouth is released, so the client shows the
      // choice only when the server will accept it.
      const sourceByComment = COMMENT_SOURCE_VOTE_RELEASE_APPROVED
        ? await sourceSummaries(visibleRows.map((row) => row.id), viewerId)
        : null;

      // Only the first page is reordered; older pages keep their place.
      const debateRank = viewerId && !cursor
        ? await debateRanks(postId.data, viewerId, visibleRows)
        : null;

      // Shared voting state is read only through vote-state-v2. Do not mix
      // legacy reaction rows into the shared comment representation.
      res.json({
        comments: visibleRows.map((row) => ({
          ...mapComment(row, profileById.get(row.user_id), viewerId, post.authorId),
          ...(row.deleted_at === null ? sourceByComment?.get(row.id) : undefined),
          ...(debateRank?.has(row.id) ? { debateRank: debateRank.get(row.id) } : undefined),
        })),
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
      const authorizedPost = await authorizePostAccess(postId.data, req.mappedUserId!);
      if (!authorizedPost) {
        res.status(404).json({ error: "Post not found" });
        return;
      }

      // No replying to someone who blocked you, or whom you blocked.
      if (parsed.data.parentId) {
        const parent = await authorizeCommentAccess(parsed.data.parentId, req.mappedUserId!);
        if (!parent || parent.postId !== postId.data || parent.isDeleted) {
          res.status(404).json({ error: "The comment you are replying to is unavailable" });
          return;
        }
      }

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
      // Only public non-Circle parent posts may contribute a comment sample.
      // The helper rechecks audience and community association server-side.
      if (result.replayed !== true) {
        void recordPublicCommentStylometry(req.mappedUserId!, postId.data, parsed.data.content);
      }
      res.status(result.replayed === true ? 200 : 201).json({ comment });
    } catch (error) {
      mapFailure(res, error, "Comment could not be saved or verified");
    }
  },
);

// Binary comment voting is deliberately separate from weighted post voting.
// The database owns the authenticated voter ID, vote-time position snapshot,
// revision and operation receipt. The browser sends no identity or snapshot data.
router.get(
  "/comments/:commentId/vote",
  requireBinaryCommentVoteRelease,
  requireSharedComments,
  requireServerFeature("binary_comment_votes_v1"),
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    if (!commentId.success) {
      res.status(400).json({ error: "Invalid comment id", code: "INVALID_COMMENT_ID" });
      return;
    }

    try {
      const authorizedComment = await authorizeCommentAccess(commentId.data, req.mappedUserId!);
      if (!authorizedComment || authorizedComment.isDeleted) {
        res.status(404).json({ error: "Comment vote target unavailable", code: "COMMENT_VOTE_TARGET_UNAVAILABLE" });
        return;
      }

      const result = await supabase.rpc<unknown>("get_own_binary_comment_vote", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
      });
      const state = parseBinaryCommentVoteState(result, commentId.data);
      if (!state) {
        res.status(503).json({ error: "Comment vote state could not be confirmed.", code: "COMMENT_VOTE_UNAVAILABLE" });
        return;
      }
      // Deliberately return only this account's direction and revision.
      // No cohort positions, other voter IDs, counts, or weighted tiers.
      res.json(state);
    } catch (error) {
      mapBinaryCommentVoteFailure(res, error);
    }
  },
);

router.put(
  "/comments/:commentId/vote",
  requireBinaryCommentVoteRelease,
  requireSharedComments,
  requireServerFeature("binary_comment_votes_v1"),
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    const parsed = BinaryCommentVoteWriteSchema.safeParse(req.body);
    if (!commentId.success) {
      res.status(400).json({ error: "Invalid comment id", code: "INVALID_COMMENT_ID" });
      return;
    }
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid binary comment vote request.", code: "INVALID_COMMENT_VOTE" });
      return;
    }

    try {
      const authorizedComment = await authorizeCommentAccess(commentId.data, req.mappedUserId!);
      if (!authorizedComment || authorizedComment.isDeleted) {
        res.status(404).json({ error: "Comment vote target unavailable", code: "COMMENT_VOTE_TARGET_UNAVAILABLE" });
        return;
      }

      const result = await supabase.rpc<unknown>("set_binary_comment_vote", {
        p_user_id: req.mappedUserId,
        p_comment_id: commentId.data,
        p_desired_direction: parsed.data.direction,
        p_expected_revision: parsed.data.expectedRevision,
        p_operation_id: parsed.data.operationId,
      });
      const operation = parseBinaryCommentVoteOperation(result, commentId.data);
      if (!operation) {
        res.status(503).json({ error: "Comment vote result could not be confirmed.", code: "COMMENT_VOTE_UNAVAILABLE" });
        return;
      }
      res.json(operation);
    } catch (error) {
      mapBinaryCommentVoteFailure(res, error);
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
      const authorizedComment = await authorizeCommentAccess(commentId.data, req.mappedUserId!);
      if (!authorizedComment || authorizedComment.isDeleted) {
        res.status(404).json({ error: "Comment not found" });
        return;
      }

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

// Owner-authorized deletion remains available while shared comments are disabled,
// so users can exercise erasure rights without reopening reads or writes.
router.delete(
  "/comments/:commentId",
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
      const authorizedComment = await authorizeCommentAccess(commentId.data, req.mappedUserId!);
      if (!authorizedComment) {
        res.status(404).json({ error: "Comment not found" });
        return;
      }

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
      const authorizedComment = await authorizeCommentAccess(commentId.data, req.mappedUserId!);
      if (!authorizedComment || authorizedComment.isDeleted) {
        res.status(404).json({ error: "Comment not found" });
        return;
      }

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

/** House / Mouth: readers say what kind of source a comment is. */
router.put(
  "/comments/:commentId/source",
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!COMMENT_SOURCE_VOTE_RELEASE_APPROVED) {
      res.status(404).json({ error: "Comment labelling is disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
  requireSharedComments,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    const commentId = SafeId.safeParse(req.params.commentId);
    const body = z.object({ source: z.enum(["house", "mouth"]).nullable() }).strict().safeParse(req.body);
    if (!commentId.success || !body.success) {
      res.status(400).json({ error: "Invalid comment source choice" });
      return;
    }
    try {
      const result = await supabase.rpc<{ houseVotes: number; mouthVotes: number; mine: string | null } | null>(
        "set_comment_source_vote_v1",
        { p_user_id: req.mappedUserId, p_comment_id: commentId.data, p_source: body.data.source },
      );
      if (!result) {
        res.status(404).json({ error: "Comment not found" });
        return;
      }
      res.json({ ...result, label: commentSourceLabel(result.houseVotes, result.mouthVotes) });
    } catch (error) {
      if (error instanceof SupabaseError && parseSupabaseErrorBody(error).code === "22023") {
        res.status(400).json({ error: "You cannot label your own comment", code: "OWN_COMMENT" });
        return;
      }
      mapFailure(res, error, "Comment could not be labelled");
    }
  },
);

export default router;
