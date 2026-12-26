/** Reader reports and the moderator's queue. Open exactly when shared posts are. */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { isAdminAuth } from "../lib/admin";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { supabase, SupabaseError } from "../lib/supabase";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireRecentAuthentication } from "../middleware/recent-auth";

const router: IRouter = Router();
const PostId = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);

function ready(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.sharedPosts || !config.features.sharedPostsEnabled) {
    res.status(404).json({ error: "Reporting is not switched on", code: "FEATURE_DISABLED" });
    return;
  }
  if (!supabase.isConfigured()) {
    res.status(503).json({ error: "Reporting is unavailable", code: "REPORTS_UNAVAILABLE" });
    return;
  }
  next();
}

function admin(req: Request, res: Response, next: NextFunction): void {
  if (!isAdminAuth(req.auth)) { res.status(403).json({ error: "Admin only" }); return; }
  next();
}

function fail(req: Request, res: Response, error: unknown): void {
  if (!(error instanceof SupabaseError)) throw error;
  const { code } = parseSupabaseErrorBody(error);
  if (code === "P0002") { res.status(404).json({ error: "Post not found", code: "POST_NOT_FOUND" }); return; }
  if (code === "54000") { res.status(429).json({ error: "Daily report limit reached", code: "REPORT_LIMIT" }); return; }
  req.log?.error?.({ status: error.status }, "Report operation failed");
  res.status(503).json({ error: "Reporting is unavailable", code: "REPORTS_UNAVAILABLE" });
}

router.post("/posts/:postId/report", ready, requireAuth, requireMappedIdentity, async (req, res) => {
  const postId = PostId.safeParse(req.params.postId);
  if (!postId.success) { res.status(400).json({ error: "Invalid post ID" }); return; }
  try {
    const result = await supabase.rpc<string>("submit_post_report_v1", {
      p_post_id: postId.data,
      p_reporter_id: req.mappedUserId,
    });
    if (result !== "reported" && result !== "already_reported") {
      res.status(503).json({ error: "Report could not be confirmed", code: "REPORTS_UNAVAILABLE" });
      return;
    }
    res.status(result === "reported" ? 201 : 200).json({ result });
  } catch (error) { fail(req, res, error); }
});

router.get("/moderation/queue", ready, requireAuth, admin, async (req, res) => {
  try {
    const now = new Date().toISOString();
    const reports = await supabase.get<{ post_id: string; created_at: string }>("post_reports", {
      select: "post_id,created_at", filters: { resolved_at: "is.null" },
      order: { column: "created_at" }, limit: 500,
    });
    const flags = await supabase.get<{ post_id: string; brigade_until: string | null; ring_until: string | null }>("post_flag_state", {
      select: "post_id,brigade_until,ring_until",
      filters: { or: `(brigade_until.gt.${now},ring_until.gt.${now})` },
      order: { column: "post_id" }, limit: 100,
    });
    const counts = new Map<string, number>();
    for (const row of reports) counts.set(row.post_id, (counts.get(row.post_id) ?? 0) + 1);
    const ids = [...new Set([...counts.keys(), ...flags.map((f) => f.post_id)])].filter((id) => PostId.safeParse(id).success).slice(0, 100);
    const posts = ids.length
      ? await supabase.get<{ id: string; content: string }>("posts", {
          select: "id,content", filters: { id: `in.(${ids.map((id) => `"${id}"`).join(",")})` }, limit: ids.length,
        })
      : [];
    const text = new Map(posts.map((p) => [p.id, p.content.replace(/<[^>]*>/g, " ").slice(0, 240)]));
    const flagged = new Map(flags.map((f) => [f.post_id, [
      f.brigade_until && f.brigade_until > now ? "burst of new accounts" : null,
      f.ring_until && f.ring_until > now ? "same group of voters" : null,
    ].filter(Boolean)]));
    res.json({
      items: ids.map((postId) => ({
        postId,
        excerpt: text.get(postId) ?? "",
        reports: counts.get(postId) ?? 0,
        flags: flagged.get(postId) ?? [],
      })).sort((a, b) => b.reports - a.reports),
    });
  } catch (error) { fail(req, res, error); }
});

router.post("/moderation/reports/:postId/resolve", ready, requireAuth, requireRecentAuthentication, requireMappedIdentity, admin, async (req, res) => {
  const postId = PostId.safeParse(req.params.postId);
  if (!postId.success) { res.status(400).json({ error: "Invalid post ID" }); return; }
  try {
    await supabase.update<Record<string, unknown>>("post_reports", { post_id: postId.data }, {
      resolved_at: new Date().toISOString(),
      resolved_by: req.mappedUserId,
    });
    res.json({ ok: true });
  } catch (error) { fail(req, res, error); }
});

export default router;
