/** Admin-run brigade / ring scan that writes post_flag_state for the ranker. */
import { Router, type IRouter } from "express";
import { detectCoordination, detectDownvoteBursts } from "../../../lib/tsrg/coordination-detector";
import { supabase, SupabaseError } from "../lib/supabase";
import { getAllRows } from "../lib/supabase-pages";
import { isAdminAuth } from "../lib/admin";
import { COORDINATION_SCAN_RELEASE_APPROVED } from "../lib/label-release";
import { requireAuth } from "../middleware/auth";
import { requireRecentAuthentication } from "../middleware/recent-auth";

const router: IRouter = Router();
const WINDOW_MS = 30 * 86_400_000;
const chunks = <T>(items: T[], size = 100): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const inList = (ids: string[]) => `in.(${ids.map((id) => `"${id.replace(/["\\]/g, "")}"`).join(",")})`;

interface VoteRow { target_id: string; user_id: string; created_at: string; tier: "lunch" | "house" | "life" }
const recentVotes = (reactionType: "upvote" | "downvote", now: number) =>
  getAllRows<VoteRow>("reactions", {
    select: "target_id,user_id,created_at,tier",
    filters: {
      target_type: "eq.post",
      reaction_type: `eq.${reactionType}`,
      // Only votes the ranker counts: see coordination-detector.ts.
      reaction_tier_source: "eq.explicit_choice",
      tier: "in.(lunch,house,life)",
      created_at: `gte.${new Date(now - WINDOW_MS).toISOString()}`,
    },
    order: [{ column: "created_at" }, { column: "id" }],
  });
const toVote = (r: VoteRow) =>
  ({ postId: r.target_id, voterId: r.user_id, at: Date.parse(r.created_at), tier: r.tier });

export async function runCoordinationScan(now = Date.now()) {
  const reactions = await recentVotes("upvote", now);
  const downvotes = await recentVotes("downvote", now);
  const accountCreatedAt = new Map<string, number>();
  for (const ids of chunks([...new Set([...reactions, ...downvotes].map((r) => r.user_id))])) {
    const rows = await supabase.get<{ id: string; created_at: string }>("profiles", {
      select: "id,created_at", filters: { id: inList(ids) }, limit: ids.length,
    });
    for (const row of rows) accountCreatedAt.set(row.id, Date.parse(row.created_at));
  }
  const authorByPost = new Map<string, string>();
  for (const ids of chunks([...new Set(reactions.map((r) => r.target_id))])) {
    const rows = await supabase.get<{ id: string; user_id: string }>("posts", {
      select: "id,user_id", filters: { id: inList(ids) }, limit: ids.length,
    });
    for (const row of rows) authorByPost.set(row.id, row.user_id);
  }
  const experts = await getAllRows<{ user_id: string }>("experts", {
    select: "user_id", filters: { credential_status: "eq.verified" }, order: { column: "id" },
  });
  const flags = detectCoordination({
    upvotes: reactions.map(toVote),
    downvotes: downvotes.map(toVote),
    verifiedExperts: new Set(experts.map((row) => row.user_id)),
    accountCreatedAt,
    authorByPost,
    now,
  });
  for (const [postId, flag] of flags) {
    if (!authorByPost.has(postId)) continue;
    await supabase.update<Record<string, unknown>>("post_flag_state", { post_id: postId }, {
      ...(flag.brigade ? { brigade_damping: flag.brigade.damping, brigade_until: new Date(flag.brigade.until).toISOString() } : {}),
      ...(flag.ring ? { ring_damping: flag.ring.damping, ring_until: new Date(flag.ring.until).toISOString() } : {}),
      updated_at: new Date(now).toISOString(),
    });
  }
  return {
    assessedVotes: reactions.length + downvotes.length,
    flaggedPosts: flags.size,
    // For a moderator to check; nothing is written and no ranking changes.
    downvoteReview: detectDownvoteBursts({ downvotes: downvotes.map(toVote), accountCreatedAt, now }),
  };
}

router.post("/moderation/coordination/scan", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!COORDINATION_SCAN_RELEASE_APPROVED) {
    res.status(404).json({ error: "Coordination scan is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}, requireAuth, requireRecentAuthentication, async (req, res) => {
  if (!isAdminAuth(req.auth)) { res.status(403).json({ error: "Admin only" }); return; }
  if (!supabase.isConfigured()) { res.status(503).json({ error: "Storage not configured" }); return; }
  try {
    res.json(await runCoordinationScan());
  } catch (error) {
    if (!(error instanceof SupabaseError)) throw error;
    req.log?.error?.({ status: error.status }, "Coordination scan failed");
    res.status(503).json({ error: "Coordination scan could not complete" });
  }
});

export default router;
