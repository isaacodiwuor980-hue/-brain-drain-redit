/**
 * Cross-device saved posts.
 *
 * The device already keeps a local saved list; this route makes it follow the
 * account. It is owner-scoped from the verified Auth uid / mapped UUID only —
 * no actor id is accepted from the client — and stays behind both the source-
 * owned release gate and the server feature flag so nothing writes to storage
 * that has not been migrated or approved yet (proposal 0031).
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../lib/config";
import { authorizePostAccess, ContentAuthorizationError } from "../lib/content-authorization";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { supabase } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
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

function savedPostsFeatureGate(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.savedPosts || !config.features.savedPostsEnabled) {
    res.status(404).json({ error: "Saved posts are disabled", code: "FEATURE_DISABLED" });
    return;
  }
  void requireServerFeature("saved_posts_v1")(req, res, next);
}

router.get(
  "/saved-posts",
  savedPostsFeatureGate,
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ownerId = req.mappedUserId;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }
    try {
      const rows = await supabase.rpc<SavedEntry[] | null>("list_saved_posts_v1", {
        p_owner: ownerId,
        p_limit: 100,
      });
      const valid = Array.isArray(rows)
        ? rows.filter(
            (row): row is SavedEntry =>
              Boolean(row && typeof row.post_id === "string" && typeof row.saved_at === "string"),
          )
        : [];

      const authorizedFlags = await Promise.all(
        valid.map((entry) => authorizePostAccess(entry.post_id, ownerId)),
      );
      const visibleEntries = valid.filter((_entry, index) => authorizedFlags[index] !== null);

      res.json({
        entries: visibleEntries.map((row) => ({ postId: row.post_id, savedAt: row.saved_at })),
        scope: "account",
      });
    } catch {
      res.status(503).json({ error: "Saved posts are unavailable", code: "SAVED_POSTS_UNAVAILABLE" });
    }
  },
);

router.post(
  "/saved-posts/:postId",
  savedPostsFeatureGate,
  requireAuth,
  requireMappedIdentity,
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
    const ownerId = req.mappedUserId;
    if (!ownerId) {
      res.status(401).json({ error: "Sign in required", code: "AUTH_REQUIRED" });
      return;
    }

    try {
      if (parsed.data.saved) {
        const authorized = await authorizePostAccess(postId, ownerId);
        if (!authorized) {
          res.status(404).json({ error: "Post not found", code: "POST_NOT_FOUND" });
          return;
        }
      }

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
      if (error instanceof ContentAuthorizationError) {
        res.status(503).json({ error: "Saved posts are unavailable", code: "SAVED_POSTS_UNAVAILABLE" });
        return;
      }
      const code = parseSupabaseErrorBody(error).code;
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
