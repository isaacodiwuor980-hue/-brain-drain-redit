import { Router, type IRouter, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { config } from "../lib/config";
import { optionalAuth } from "../middleware/auth";
import { lookupMappedIdentity } from "../middleware/identity-map";
import { rankLiveTsrgWindow, type LiveTsrgVote } from "../../../lib/tsrg/live-v1";
import { isFeedCursor, isFeedCursorTimestamp, type FeedCursor } from "../../../lib/feed-cursor";

// Release interlock: keep live TSRG serving disabled until privacy, moderation,
// account-isolation, writer inventory and calibrated ranking evaluation are signed
// off. Environment and database feature flags cannot override this source gate.
const TSRG_LIVE_RELEASE_APPROVED = false;

const router: IRouter = Router();

const FeedQuerySchema = z.object({
  mode: z.enum(["foryou", "following"]).default("foryou"),
  ranking: z.enum(["chronological", "tsrg"]).default("chronological"),
  // Strict slug format — alphanumeric + dash + underscore only.
  // Prevents PostgREST filter-injection (e.g. topic='; DROP TABLE posts; --)
  // which would otherwise 502 on the eq.<value> filter.
  topic: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/, "topic must be a slug")
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  cursorCreatedAt: z.string().refine(isFeedCursorTimestamp).optional(),
  cursorId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional(),
}).refine(data => (data.cursorCreatedAt === undefined) === (data.cursorId === undefined) &&
  (data.cursorId === undefined || data.offset === 0));

interface PostRow {
  id: string;
  user_id: string;
  topic_id: string;
  content: string;
  tags: string[] | null;
  post_type: string;
  event: unknown;
  media_urls: string[] | null;
  brain_id: string | null;
  repost_count: number;
  created_at: string;
  comment_count: number;
  topic: { name: string } | null;
  author: { display_name: string; avatar_url: string | null } | null;
}

/** Shared cache stores aggregate repost counts only, never voter identities. */
interface CachedFeed {
  posts: Array<Record<string, unknown>>;
  hasMore: boolean;
  repostsByPost: Record<string, number>;
  nextCursor: FeedCursor | null;
}

/**
 * Normalize the DB post_type to the frontend PostType union
 * ("post" | "question" | "answer" | "note").
 *
 * The posts table has no CHECK constraint on post_type, so legacy/manual
 * rows can carry values like "text" — the frontend PostCard renders NO body
 * for unknown types, making those posts look empty. Unknown/missing values
 * fall back to "post" so every post always renders its content.
 */
const VALID_POST_TYPES = new Set(["post", "question", "answer", "note"]);
function normalizePostType(raw: string | null | undefined): "post" | "question" | "answer" | "note" {
  if (raw && VALID_POST_TYPES.has(raw)) return raw as "post" | "question" | "answer" | "note";
  return "post";
}

/** Attach repost totals without returning individual reactions.
 * Vote totals are deliberately not exposed; this does not restrict direct DB
 * access or other routes. Verify linked brains per response.
 * Until ownership mapping is proven, even an author's private brain is omitted.
 */
async function renderFeedPosts(entry: CachedFeed) {
  const ids = [...new Set(entry.posts.map(row => row.brainId).filter((id): id is string =>
    typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id)))];
  const publicIds = new Set<string>();
  if (ids.length) {
    try {
      const rows = await supabase.get<{id: string; is_public: boolean}>("brains", {
        select: "id,is_public", filters: { id: `in.(${ids.map(id => `"${id}"`).join(",")})`, is_public: "eq.true" }, limit: ids.length,
      });
      for (const row of rows) if (row && row.is_public === true && ids.includes(row.id)) publicIds.add(row.id);
    } catch {
      // Missing metadata or an upstream failure means no links can be proven public.
    }
  }
  return entry.posts.map((row) => {
    return {
      ...row,
      brainId: typeof row.brainId === "string" && publicIds.has(row.brainId) ? row.brainId : null,
      reactions: {
        repost: ((row as { repostCount?: number }).repostCount ?? 0) + (entry.repostsByPost[(row as { id: string }).id] ?? 0),
      },
    };
  });
}

// A flag cannot establish feed authorization, graph provenance, blocks or
// moderation. This route stays disabled even if the flag is turned on.
router.get("/feed/following-v2", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: "Following feed temporarily unavailable" });
});

/** Unmounted prototype for synthetic testing only; not a privacy boundary. */
export const followingV2HandlerForTests: RequestHandler = async (req, res) => {
    const parsed = FeedQuerySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "Invalid feed query" }); return; }
    try {
      const following = await supabase.get<{ following_id: string }>("follows", {
        select: "following_id", filters: { follower_id: `eq.${req.mappedUserId}` }, limit: 501,
      });
      // Do not silently return an incomplete graph; replace with a server-side
      // paginated join before raising this cap. Deployment must verify that the
      // PostgREST row limit is at least 501, or truncation remains possible.
      if (following.length > 500) { res.status(503).json({ error: "Following graph exceeds supported size" }); return; }
      const ids = following.map(row => row.following_id);
      if (ids.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
        res.status(502).json({ error: "Feed data source unavailable" }); return;
      }
      if (ids.length === 0) { res.json({ posts: [], hasMore: false, source: "following" }); return; }
      const { topic, limit, offset, cursorId, cursorCreatedAt } = parsed.data;
      const cursor = cursorId && cursorCreatedAt ? {id:cursorId,createdAt:cursorCreatedAt} : null;
      const page = await fetchFeedPage("following", topic, limit, offset, ids, false, cursor);
      res.json({ posts: await renderFeedPosts(page), hasMore: page.hasMore, nextCursor: page.nextCursor, source: "following" });
    } catch {
      // Do not return or log upstream payloads which may contain user data.
      res.status(502).json({ error: "Feed data source unavailable" });
    }
};

router.get("/feed", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, optionalAuth, async (req, res) => {
  const parsed = FeedQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid feed query" });
    return;
  }
  const { mode, topic, limit, offset, cursorId, cursorCreatedAt, ranking } = parsed.data;
  const cursor = cursorId && cursorCreatedAt ? {id:cursorId,createdAt:cursorCreatedAt} : null;

  if (!supabase.isConfigured()) {
    if (mode === "following") {
      res.status(503).json({
        error: "Following data unavailable while the backend is not configured",
        code: "FOLLOW_BACKEND_UNAVAILABLE",
      });
      return;
    }
    res.json({ posts: [], hasMore: false, source: "degraded", ranking: "chronological" });
    return;
  }

  // Do not serve old post bodies after deletion or a visibility change. A
  // no-store header also prevents compliant intermediaries from caching them.

  try {
    if (mode === "following") {
      if (!config.features.followingEnabled) {
        res.status(404).json({ error: "Following is disabled", code: "FEATURE_DISABLED" });
        return;
      }
      if (!req.auth?.uid) {
        res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
        return;
      }
      const feature = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
        select: "enabled",
        filters: { name: "eq.following_feed_v1" },
      });
      if (feature?.enabled !== true) {
        res.status(404).json({ error: "Following is disabled", code: "FEATURE_DISABLED" });
        return;
      }
      const mappedUserId = await lookupMappedIdentity(req.auth.uid);
      if (!mappedUserId) {
        res.status(403).json({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
        return;
      }
      const follows = await supabase.get<{ following_id: string }>("user_follows", {
        select: "following_id",
        filters: { follower_id: `eq.${mappedUserId}` },
        limit: 501,
      });
      if (follows.length > 500) {
        res.status(503).json({ error: "Following graph exceeds supported size", code: "FOLLOW_GRAPH_TOO_LARGE" });
        return;
      }
      const followedIds = follows.map((row) => row.following_id);
      if (followedIds.some((id) =>
        typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      )) {
        res.status(502).json({ error: "Following data unavailable", code: "FOLLOW_GRAPH_INVALID" });
        return;
      }
      const uniqueFollowedIds = [...new Set(followedIds)];
      if (uniqueFollowedIds.length === 0) {
        res.json({ posts: [], hasMore: false, nextCursor: null, source: "following", ranking: "chronological" });
        return;
      }
      const followingPage = await fetchFeedPage(
        "following", topic, limit, offset, uniqueFollowedIds, false, cursor,
      );
      const followingPosts = await renderFeedPosts(followingPage);
      res.header("X-Feed-Cache", "MISS");
      res.json({
        posts: followingPosts,
        hasMore: followingPage.hasMore,
        nextCursor: followingPage.nextCursor,
        source: "following",
        ranking: "chronological",
      });
      return;
    }

    if (
      TSRG_LIVE_RELEASE_APPROVED &&
      ranking === "tsrg" &&
      mode === "foryou" &&
      config.features.tsrgLiveEnabled
    ) {
      try {
        const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
          select: "enabled",
          filters: { name: "eq.tsrg_live_v1" },
        });
        if (flag?.enabled === true) {
          const ranked = await fetchTsrgFeedPage(req, topic, limit, offset, cursor);
          const posts = await renderFeedPosts(ranked);
          res.header("X-Feed-Cache", "MISS");
          res.json({
            posts,
            hasMore: ranked.hasMore,
            nextCursor: ranked.nextCursor,
            source: mode,
            ranking: "tsrg_live_v1",
          });
          return;
        }
      } catch {
        // Ranking is an optional enhancement. If its gate, aggregate query or
        // moderation dampening source is unavailable, return the safe,
        // chronological public feed below rather than a partial ranked page.
        req.log?.warn?.({ stage: "tsrg-v1" }, "TSRG ranking unavailable; using chronological feed");
      }
    }

    const fresh = await fetchFeedPage(mode, topic, limit, offset, null, true, cursor);
    const posts = await renderFeedPosts(fresh);
    res.header("X-Feed-Cache", "MISS");
    res.json({
      posts,
      hasMore: fresh.hasMore,
      nextCursor: fresh.nextCursor,
      source: mode,
      ...(ranking === "tsrg" ? { ranking: "chronological_fallback" } : {}),
    });
  } catch (error) {
    if (error instanceof SupabaseError) {
      req.log?.error?.({ status: error.status }, "Feed query failed");
      res.status(502).json({ error: "Feed data source unavailable" });
      return;
    }
    req.log?.error?.({}, "Feed query failed");
    res.status(502).json({ error: "Feed data source unavailable" });
  }
});

/**
 * Rank one cursor-bounded candidate page using server-owned signals only.
 * Vote aggregates are read in memory and never included in the client payload.
 * If reaction volume exceeds the bounded aggregate cap, or moderation dampening
 * cannot be verified, the caller falls back to chronological ordering.
 */
async function fetchTsrgFeedPage(
  req: Request,
  topic: string | undefined,
  limit: number,
  offset: number,
  cursor: FeedCursor | null,
): Promise<CachedFeed> {
  const page = await fetchFeedPage("foryou", topic, limit, offset, null, true, cursor);
  const ids = page.posts.map((row) => String(row.id));
  if (!ids.length) return page;
  const idList = `in.(${ids.map((id) => `"${id}"`).join(",")})`;

  const [reactionRows, flagRows] = await Promise.all([
    supabase.get<{
      target_id: string;
      user_id: string;
      reaction_type: "upvote" | "downvote";
      tier: "mouth" | "lunch" | "house" | "life";
    }>("reactions", {
      select: "target_id,user_id,reaction_type,tier",
      filters: {
        target_type: "eq.post",
        target_id: idList,
        reaction_type: "in.(upvote,downvote)",
        reaction_tier_source: "eq.explicit_choice",
      },
      // 999 is intentionally below the typical PostgREST hard cap. At the cap
      // we cannot prove we received every explicit vote, so ranking falls back.
      limit: 999,
    }),
    supabase.get<{
      post_id: string;
      brigade_damping: number;
      brigade_until: string | null;
      ring_damping: number;
      ring_until: string | null;
    }>("post_flag_state", {
      select: "post_id,brigade_damping,brigade_until,ring_damping,ring_until",
      filters: { post_id: idList },
      limit: ids.length,
    }),
  ]);

  if (reactionRows.length >= 999) throw new SupabaseError("TSRG vote aggregate cap reached", 503);
  const idSet = new Set(ids);
  const votes: LiveTsrgVote[] = reactionRows.map((row) => {
    if (
      !idSet.has(row.target_id) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.user_id) ||
      (row.reaction_type !== "upvote" && row.reaction_type !== "downvote") ||
      !["mouth", "lunch", "house", "life"].includes(row.tier)
    ) throw new SupabaseError("Invalid TSRG vote aggregate row", 503);
    return {
      postId: row.target_id,
      voterId: row.user_id,
      direction: row.reaction_type === "upvote" ? "agree" : "disagree",
      tier: row.tier,
    };
  });

  const flags = new Map(flagRows.map((row) => {
    if (
      !idSet.has(row.post_id) ||
      !Number.isFinite(row.brigade_damping) || row.brigade_damping < 0 || row.brigade_damping > 1 ||
      !Number.isFinite(row.ring_damping) || row.ring_damping < 0 || row.ring_damping > 1 ||
      (row.brigade_until !== null && !Number.isFinite(Date.parse(row.brigade_until))) ||
      (row.ring_until !== null && !Number.isFinite(Date.parse(row.ring_until)))
    ) throw new SupabaseError("Invalid TSRG moderation state", 503);
    return [row.post_id, row] as const;
  }));

  let followedTopics = new Set<string>();
  const subject = req.auth?.uid;
  if (subject) {
    try {
      const mapped = await lookupMappedIdentity(subject);
      if (mapped) {
        const followedRows = await supabase.get<{ topic_id: string }>("topic_followers", {
          select: "topic_id",
          filters: { user_id: `eq.${mapped}` },
          limit: 501,
        });
        // Excessive or malformed preferences are ignored, not truncated into
        // a false preference set. They do not change the public candidate set.
        if (followedRows.length <= 500 && followedRows.every((row) =>
          typeof row.topic_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(row.topic_id)
        )) {
          followedTopics = new Set(followedRows.map((row) => row.topic_id));
        }
      }
    } catch {
      // Missing/invalid mapping means no personalization; ranking remains
      // public and does not infer identity from an unverified token subject.
      followedTopics = new Set();
    }
  }

  const now = Date.now();
  const ranked = rankLiveTsrgWindow(
    page.posts.map((post) => {
      const flag = flags.get(String(post.id));
      return {
        id: String(post.id),
        authorId: String(post.userId),
        topicId: String(post.topicId),
        createdAt: Number(post.createdAt),
        commentCount: Number(post.commentCount ?? 0),
        repostCount: Number(post.repostCount ?? 0),
        brigadeDamping: flag?.brigade_damping ?? 1,
        brigadeUntil: flag?.brigade_until ? Date.parse(flag.brigade_until) : null,
        ringDamping: flag?.ring_damping ?? 1,
        ringUntil: flag?.ring_until ? Date.parse(flag.ring_until) : null,
      };
    }),
    votes,
    followedTopics,
    now,
  );
  const byId = new Map(page.posts.map((post) => [String(post.id), post]));
  const ordered = ranked.map((row) => byId.get(row.id)).filter((post): post is Record<string, unknown> => Boolean(post));
  if (ordered.length !== page.posts.length) throw new SupabaseError("TSRG candidate reconciliation failed", 503);
  return { ...page, posts: ordered };
}

/**
 * Fetch one page of the feed from Supabase: posts (with topic + author
 * embedded), then repost-only counts for those posts. Returns a cache-shaped
 * entry with no voter identities. The response is not stored in a shared cache.
 */
async function fetchFeedPage(
  mode: string,
  topic: string | undefined,
  limit: number,
  offset: number,
  followeeIds: string[] | null = null,
  includeTags = true,
  cursor: FeedCursor | null = null,
): Promise<CachedFeed> {
  const filters: Record<string, string> = {};
  if (topic) filters.topic_id = `eq.${topic}`;
  if (cursor) {
    // Both fields have already passed strict validation; do not interpolate
    // arbitrary user strings into PostgREST expression syntax.
    filters.or = `(created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.gt."${cursor.id}"))`;
  }
  // B3: when rendering the Following feed, restrict to the caller's follow
  // graph (PostgREST in.() filter). null = no restriction (For You).
  if (followeeIds) {
    filters.user_id = `in.(${followeeIds.map((id) => `"${id}"`).join(",")})`;
  }

  // Return newest first; live TSRG ranking and behavioral personalization
  // remain disabled until their security and privacy gates are verified.
  const rows = await supabase.get<PostRow>("posts", {
    select: `
      id,user_id,topic_id,content,${includeTags ? "tags," : ""}post_type,event,media_urls,brain_id,
      repost_count,created_at,comment_count,
      topic:topics(name),
      author:profiles(display_name,avatar_url)
    `,
    filters,
    order: [{ column: "created_at", ascending: false }, { column: "id", ascending: true }],
    limit: limit + 1,
    offset,
  });

  const page = rows.slice(0, limit);
  const postIds = page.map((r) => r.id);
  const hasMore = rows.length > limit;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? {id:last.id,createdAt:last.created_at} : null;
  if (hasMore && !isFeedCursor(nextCursor)) throw new SupabaseError("Invalid feed cursor", 502);
  // Database contents can be malformed or supplied by other writers. Never
  // interpolate unchecked values into a PostgREST in-list filter.
  if (postIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(id))) {
    throw new SupabaseError("Invalid feed data", 502);
  }

  const repostsByPost: Record<string, number> = {};
  if (postIds.length > 0) {
    const reposts = await supabase.get<{target_id: string; reaction_type: string}>("reactions", {
      select: "target_id,reaction_type",
      filters: {
        target_type: "eq.post",
        target_id: `in.(${postIds.map((id) => `"${id}"`).join(",")})`,
        reaction_type: "eq.repost",
      },
    });
    // Validate again even if a mock or upstream violates the requested filter.
    for (const row of reposts) {
      if (row.reaction_type === "repost" && postIds.includes(row.target_id)) {
        repostsByPost[row.target_id] = (repostsByPost[row.target_id] ?? 0) + 1;
      }
    }
  }

  return {
    posts: page.map((row) => ({
      id: row.id,
      userId: row.user_id,
      topicId: row.topic_id,
      content: row.content,
      tags: row.tags ?? [],
      postType: normalizePostType(row.post_type),
      event: row.event,
      mediaUrls: row.media_urls || [],
      brainId: row.brain_id,
      repostCount: row.repost_count,
      createdAt: new Date(row.created_at).getTime(),
      commentCount: row.comment_count || 0,
      authorName: row.author?.display_name || "Anonymous",
      authorAvatar: row.author?.avatar_url,
      topicName: row.topic?.name,
    })),
    hasMore,
    repostsByPost,
    nextCursor,
  };
}

export default router;
