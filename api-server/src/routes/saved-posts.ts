/**
 * Cross-device saved posts.
 *
 * The device already keeps a local saved list; this route makes it follow the
 * account. It is owner-scoped from the verified Auth uid only — no actor id is
 * accepted from the client — and stays behind a server feature flag so nothing
 * writes to storage that has not been migrated yet (proposal 0031).
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireServerFeature } from "../middleware/server-feature-flag";

const router: IRouter = Router();

const POST_ID = /^[A-Za-z0-9_-]{1,120}$/;
const SetSchema = z.object({ saved: z.boolean() }).strict();

interface SetSavedRow {
  post_id: string;
  saved: boolean;
  saved_at: string | null;
  unchanged?: boolean;
}

interface SavedEntry {
  post_id: string;
  saved_at: string;
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof SupabaseError)) return null;
  const body = error.body;
  if (typeof body !== "string") return null;
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

router.get(
  "/saved-posts",
  requireAuth,
  requireServerFeature("saved_posts_v1"),
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }
    try {
      const rows = await supabase.rpc<SavedEntry[] | null>("list_saved_posts_v1", {
        p_owner: ownerId,
        p_limit: 100,
      });
      const entries = Array.isArray(rows)
        ? rows.filter(
            (row) =>
              row && typeof row.post_id === "string" && typeof row.saved_at === "string",
          )
        : [];
      res.json({
        entries: entries.map((row) => ({ postId: row.post_id, savedAt: row.saved_at })),
        scope: "account",
      });
    } catch {
      res.status(503).json({ error: "Saved posts are unavailable", code: "SAVED_POSTS_UNAVAILABLE" });
    }
  },
);

router.post(
  "/saved-posts/:postId",
  requireAuth,
  requireServerFeature("saved_posts_v1"),
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const postId = String(req.params.postId ?? "");
    if (!POST_ID.test(postId)) {
      res.status(400).json({ error: "Invalid post ID", code: "POST_ID_INVALID" });
      return;
    }
    const parsed = SetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid saved-post request",
        code: "SAVED_POST_REQUEST_INVALID",
        details: parsed.error.flatten(),
      });
      return;
    }
    const ownerId = req.auth?.uid;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    try {
      const result = await supabase.rpc<SetSavedRow>("set_saved_post_v1", {
        p_owner: ownerId,
        p_post_id: postId,
        p_saved: parsed.data.saved,
      });
      if (!result || result.post_id !== postId || result.saved !== parsed.data.saved) {
        res.status(503).json({
          error: "Save could not be confirmed",
          code: "SAVED_POST_WRITE_UNCONFIRMED",
        });
        return;
      }
      res.json({
        postId: result.post_id,
        saved: result.saved,
        savedAt: result.saved_at,
        unchanged: result.unchanged === true,
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === "P0002") {
        res.status(404).json({ error: "Post not found", code: "POST_NOT_FOUND" });
        return;
      }
      if (code === "42501" || code === "22023") {
        res.status(400).json({ error: "Invalid saved-post request", code: "SAVED_POST_REQUEST_INVALID" });
        return;
      }
      res.status(503).json({ error: "Saved posts are unavailable", code: "SAVED_POSTS_UNAVAILABLE" });
    }
  },
);

export default router;
