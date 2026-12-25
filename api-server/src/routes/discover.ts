import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { supabase, SupabaseError } from "../lib/supabase";
import { parseSupabaseErrorBody } from "../lib/http-errors";
import { config } from "../lib/config";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { requireAuth } from "../middleware/auth";
import { requireMappedIdentity } from "../middleware/identity-map";
import { requireServerFeature } from "../middleware/server-feature-flag";
import { escapePostgRESTLikePattern } from "../lib/validators";

const router: IRouter = Router();

function requireFollowingRelease(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (!CONTENT_RELEASE_GATES.following || !config.features.followingEnabled) {
    res.status(404).json({ error: "Following is disabled", code: "FEATURE_DISABLED" });
    return;
  }
  next();
}

// Removing an existing follow edge is a privacy/relationship-erasure action.
// Only the exact desired state false bypasses the feature gates; positive or
// malformed requests still require source, environment, and DB opt-in.
function requireFollowingRemovalOrRelease(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  if (req.body?.following === false) {
    next();
    return;
  }
  requireFollowingRelease(req, res, next);
}

const requireFollowingServerFeature = requireServerFeature("following_feed_v1");

function requireFollowingServerFlagOrRemoval(req: Request, res: Response, next: NextFunction) {
  if (req.body?.following === false) {
    next();
    return;
  }
  requireFollowingServerFeature(req, res, next);
}

/** Legacy topic-overlap recommendations are closed pending Circle-first discovery. */
router.get(
  "/discover/by-topics",
  (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!CONTENT_RELEASE_GATES.legacyTopicDiscovery) {
      res.status(404).json({ error: "Topic discovery is disabled", code: "FEATURE_DISABLED" });
      return;
    }
    next();
  },
  requireAuth,
  requireMappedIdentity,
  async (req, res) => {
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Discovery service unavailable" });
      return;
    }
    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      res.status(400).json({ error: "Invalid limit" });
      return;
    }
    const currentUserId = req.mappedUserId!;
    try {
      const myFollows = await supabase.get<{ topic_id: string }>("topic_followers", {
        select: "topic_id",
        filters: { user_id: "eq." + currentUserId },
        limit: 200,
      });
      if (myFollows.length === 0) {
        res.json({ suggestions: [], source: "no-topics" });
        return;
      }
      const topicIds = Array.from(new Set(myFollows.map((item) => item.topic_id)));
      if (topicIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id))) {
        res.status(502).json({ error: "Discovery data unavailable" });
        return;
      }
      const topicFilter = "in.(" + topicIds.map((id) => '"' + id + '"').join(",") + ")";
      const overlapRows = await supabase.get<{ user_id: string }>("topic_followers", {
        select: "user_id",
        filters: { topic_id: topicFilter, user_id: "neq." + currentUserId },
        limit: 500,
      });
      const overlapMap = new Map<string, number>();
      for (const row of overlapRows) {
        if (typeof row.user_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.user_id)) {
          res.status(502).json({ error: "Discovery data unavailable" });
          return;
        }
        overlapMap.set(row.user_id, (overlapMap.get(row.user_id) || 0) + 1);
      }
      const ranked = Array.from(overlapMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit);
      if (ranked.length === 0) {
        res.json({ suggestions: [], source: "no-overlap" });
        return;
      }
      const userFilter = "in.(" + ranked.map(([id]) => '"' + id + '"').join(",") + ")";
      const profiles = await supabase.get<{
        id: string; username: string; display_name: string;
        avatar_url: string | null; follower_count: number;
      }>("profiles", {
        select: "id,username,display_name,avatar_url,follower_count",
        filters: { id: userFilter, is_discoverable: "eq.true" },
        limit,
      });
      const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));
      const suggestions = ranked.flatMap(([userId, overlap]) => {
        const profile = profileMap.get(userId);
        return profile ? [{
          id: profile.id,
          username: profile.username,
          displayName: profile.display_name || profile.username,
          avatarUrl: profile.avatar_url,
          followerCount: profile.follower_count,
          overlap,
        }] : [];
      });
      res.json({ suggestions, source: "supabase" });
    } catch (error) {
      if (error instanceof SupabaseError) {
        res.status(502).json({ error: "Discovery service unavailable" });
        return;
      }
      res.status(502).json({ error: "Discovery service unavailable" });
    }
  });

  /** Caller profile counts are keyed by the canonical Supabase Auth UUID. */
  router.get("/discover/follower-count", requireAuth, requireMappedIdentity, async (req, res) => {
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Discovery service unavailable" });
      return;
    }
    try {
      const rows = await supabase.get<{ follower_count: number }>("profiles", {
        select: "follower_count",
        filters: { id: "eq." + req.mappedUserId! },
        limit: 1,
      });
      const count = rows[0]?.follower_count;
      if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) {
        res.status(502).json({ error: "Discovery service unavailable" });
        return;
      }
      res.json({ followerCount: count ?? 0, source: "supabase" });
    } catch {
      res.status(502).json({ error: "Discovery service unavailable" });
    }
  });

  /** Return only the current caller's followed public profile projections. */
  router.get(
    "/discover/following",
    (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
    requireFollowingRelease,
    requireAuth,
    requireMappedIdentity,
    requireServerFeature("following_feed_v1"),
    async (req, res) => {
      if (!supabase.isConfigured()) {
        res.status(503).json({ error: "Following service unavailable", code: "FOLLOWING_BACKEND_UNAVAILABLE" });
        return;
      }
      try {
        const rows = await supabase.get<{ following_id: string }>("user_follows", {
          select: "following_id",
          filters: { follower_id: `eq.${req.mappedUserId}` },
          order: { column: "created_at", ascending: false },
          limit: 501,
        });
        if (rows.length > 500 || rows.some((row) =>
          typeof row.following_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.following_id)
        )) {
          res.status(503).json({ error: "Following list unavailable", code: "FOLLOWING_LIST_UNAVAILABLE" });
          return;
        }
        const ids = [...new Set(rows.map((row) => row.following_id))];
        if (ids.length === 0) {
          res.json({ following: [], source: "supabase" });
          return;
        }
        const idFilter = `in.(${ids.map((id) => `"${id}"`).join(",")})`;
        const profiles = await supabase.get<{
          id: string;
          username: string;
          display_name: string | null;
          avatar_url: string | null;
          follower_count: number;
        }>("profiles", {
          select: "id,username,display_name,avatar_url,follower_count",
          filters: { id: idFilter },
          limit: ids.length,
        });
        const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
        const following = ids.flatMap((id) => {
          const profile = profileById.get(id);
          if (!profile) return [];
          if (
            typeof profile.username !== "string" ||
            !Number.isSafeInteger(profile.follower_count) ||
            profile.follower_count < 0
          ) return [];
          return [{
            id: profile.id,
            username: profile.username,
            displayName: profile.display_name?.trim() || profile.username,
            avatarUrl: profile.avatar_url,
            followerCount: profile.follower_count,
          }];
        });
        if (following.length !== ids.length) {
          res.status(503).json({ error: "Following list unavailable", code: "FOLLOWING_LIST_INCOMPLETE" });
          return;
        }
        res.json({ following, source: "supabase" });
      } catch {
        res.status(503).json({ error: "Following list unavailable", code: "FOLLOWING_LIST_UNAVAILABLE" });
      }
  },
);

/** Relationship with one account, plus who you follow that also follows it. */
router.get(
  "/discover/mutuals/:userId",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  requireFollowingRelease,
  requireAuth,
  requireMappedIdentity,
  requireServerFeature("following_feed_v1"),
  async (req, res) => {
    const targetUserId = String(req.params.userId);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId) ||
      targetUserId === req.mappedUserId
    ) {
      res.status(400).json({ error: "Invalid account", code: "INVALID_FOLLOW_TARGET" });
      return;
    }
    if (!supabase.isConfigured()) {
      res.status(503).json({ error: "Mutual followers unavailable" });
      return;
    }
    try {
      const result = await supabase.rpc<Record<string, unknown>>("get_mutual_followers_v1", {
        p_viewer_id: req.mappedUserId,
        p_target_id: targetUserId,
        p_limit: 3,
      });
      if (!result || typeof result.count !== "number" || !Array.isArray(result.people)) {
        res.status(503).json({ error: "Mutual followers unavailable" });
        return;
      }
      res.json(result);
    } catch (error) {
      const { code } = parseSupabaseErrorBody(error);
      if (code === "P0002") {
        res.status(404).json({ error: "Account unavailable", code: "FOLLOW_TARGET_UNAVAILABLE" });
        return;
      }
      res.status(503).json({ error: "Mutual followers unavailable" });
    }
  },
);

/** Desired-state follow write over the UUID-native graph. */
router.post(
  "/discover/follow",
  requireFollowingRemovalOrRelease,
  requireAuth,
  requireMappedIdentity,
  requireFollowingServerFlagOrRemoval,
  async (req, res) => {
    const targetUserId = typeof req.body?.userId === "string" ? req.body.userId : "";
    const desiredFollowing = req.body?.following === undefined ? true : req.body.following;
    if (Object.keys(req.body ?? {}).some((key) => !["userId", "following"].includes(key))) {
      res.status(400).json({ error: "Invalid follow request", code: "INVALID_FOLLOW_REQUEST" });
      return;
    }
    if (typeof desiredFollowing !== "boolean") {
      res.status(400).json({ error: "Invalid follow state", code: "INVALID_FOLLOW_STATE" });
      return;
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
      res.status(400).json({ error: "Invalid follow target", code: "INVALID_FOLLOW_TARGET" });
      return;
    }
    try {
      const result = await supabase.rpc<unknown>("set_user_follow_v1", {
        p_follower_id: req.mappedUserId,
        p_following_id: targetUserId,
        p_follow: desiredFollowing,
      });
      if (
        !result || typeof result !== "object" || Array.isArray(result) ||
        (result as Record<string, unknown>).followerId !== req.mappedUserId ||
        (result as Record<string, unknown>).followingId !== targetUserId ||
        (result as Record<string, unknown>).isFollowing !== desiredFollowing
      ) {
        res.status(503).json({ error: "Follow result unavailable" });
        return;
      }
      res.status(200).json({ userId: targetUserId, isFollowing: desiredFollowing });
    } catch (error) {
      // Never echo an untrusted Supabase response body.
      const { code } = parseSupabaseErrorBody(error);
      if (code === "P0002") {
        res.status(404).json({ error: "Follow account unavailable", code: "FOLLOW_TARGET_UNAVAILABLE" });
        return;
      }
      if (code === "22023") {
        res.status(400).json({ error: "Invalid follow request", code: "INVALID_FOLLOW_REQUEST" });
        return;
      }
      res.status(503).json({ error: "Follow service unavailable", code: "FOLLOW_SERVICE_UNAVAILABLE" });
    }
  },
);

/** Public username search reads public profile projections, not caller-owned records. */
router.get("/discover/search-users", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const query = String(req.query.q ?? "").trim();
  if (query.length < 3) {
    res.status(400).json({ error: "Query must be at least 3 characters" });
    return;
  }
  if (query.length > 80) {
    res.status(400).json({ error: "Query too long" });
    return;
  }
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined ? 20 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    res.status(400).json({ error: "Invalid limit" });
    return;
  }
  if (!supabase.isConfigured()) {
    // An unavailable directory is not an empty result. Return an explicit
    // failure so the UI does not mislead users into thinking nobody matched.
    res.status(503).json({ error: "User search unavailable", code: "PEOPLE_SEARCH_UNAVAILABLE" });
    return;
  }
  try {
    // Escape LIKE wildcards and PostgREST's star alias so user input is literal.
    const escaped = escapePostgRESTLikePattern(query);
    const rows = await supabase.get<{
      id: string; username: string; display_name: string;
      avatar_url: string | null; follower_count: number;
    }>("profiles", {
      select: "id,username,display_name,avatar_url,follower_count",
      filters: { username: "ilike.*" + escaped + "*", is_discoverable: "eq.true" },
      order: { column: "username", ascending: true },
      limit,
    });
    res.json({
      results: rows.map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name || row.username,
        avatarUrl: row.avatar_url,
        followerCount: row.follower_count,
      })),
      source: "supabase",
    });
  } catch {
    res.status(502).json({ error: "User search unavailable" });
  }
});

export default router;
