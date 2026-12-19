/**
 * Owner content removal — "Manage your content".
 *
 * An author removes one of their own posts. The database function
 * (`remove_own_post_v1`, proposal 0029) enforces ownership, idempotency and the
 * audit row; this route only validates input, passes the *verified* Auth uid and
 * maps outcomes. No client-supplied actor identity is accepted.
 *
 * Like every shared-content write path, it stays behind the frozen
 * `postModerationOperations` release gate: the code is ready and tested, the
 * surface is off until the owner opens the gate.
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();

const RemoveSchema = z
  .object({
    requestId: z.string().uuid(),
  })
  .strict();

interface RemovalRow {
  post_id: string;
  previous_status: "pending" | "visible" | "hidden" | "deleted";
  status: "deleted";
  request_id: string;
  created_at: string;
  replayed?: boolean;
}

const POST_ID = /^[A-Za-z0-9_-]{1,120}$/;

function errorCode(error: unknown): string | null {
  if (!(error instanceof SupabaseError)) return null;
  const body = error.body;
  if (typeof body === "string") {
    try {
      const parsed = JSON.parse(body) as { code?: unknown };
      return typeof parsed.code === "string" ? parsed.code : null;
    } catch {
      return null;
    }
  }
  if (body && typeof body === "object" && typeof (body as { code?: unknown }).code === "string") {
    return (body as { code: string }).code;
  }
  return null;
}

router.post(
  "/posts/:id/remove",
  requireAuth,
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!CONTENT_RELEASE_GATES.postModerationOperations) {
      res.status(404).json({ error: "Content removal is disabled", code: "FEATURE_DISABLED" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({
        error: "Removal storage is not configured",
        code: "REMOVAL_BACKEND_UNAVAILABLE",
      });
      return;
    }
    next();
  },
  async (req, res) => {
    const postId = String(req.params.id ?? "");
    if (!POST_ID.test(postId)) {
      res.status(400).json({ error: "Invalid post ID", code: "POST_ID_INVALID" });
      return;
    }

    const parsed = RemoveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid removal request",
        code: "REMOVAL_REQUEST_INVALID",
        details: parsed.error.flatten(),
      });
      return;
    }

    const authorId = req.auth?.uid;
    if (!authorId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    try {
      const result = await supabase.rpc<RemovalRow>("remove_own_post_v1", {
        p_post_id: postId,
        p_author_id: authorId,
        p_request_id: parsed.data.requestId,
      });

      if (
        !result ||
        result.post_id !== postId ||
        result.status !== "deleted" ||
        typeof result.previous_status !== "string" ||
        typeof result.created_at !== "string"
      ) {
        res.status(503).json({
          error: "Removal could not be confirmed",
          code: "REMOVAL_WRITE_UNCONFIRMED",
        });
        return;
      }

      res.status(result.replayed === true ? 200 : 201).json({
        postId: result.post_id,
        previousStatus: result.previous_status,
        status: result.status,
        replayed: result.replayed === true,
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === "42501") {
        // Same answer for "not yours" and "not a live account": the caller must
        // not be able to probe ownership of someone else's post.
        res.status(403).json({ error: "You can only remove your own post", code: "NOT_POST_AUTHOR" });
        return;
      }
      if (code === "P0002") {
        res.status(404).json({ error: "Post not found", code: "POST_NOT_FOUND" });
        return;
      }
      if (code === "23514") {
        res.status(409).json({ error: "Post is already removed", code: "POST_ALREADY_REMOVED" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid removal request", code: "REMOVAL_REQUEST_INVALID" });
        return;
      }
      res.status(503).json({
        error: "Removal could not be recorded",
        code: "REMOVAL_UNAVAILABLE",
      });
    }
  },
);

export default router;
