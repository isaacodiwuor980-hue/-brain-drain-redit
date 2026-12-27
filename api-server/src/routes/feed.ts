import { Router, type IRouter, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { supabase, SupabaseError } from "../lib/supabase";
import { getAllRows } from "../lib/supabase-pages";
import { voterStanding } from "../../../lib/tsrg/voter-standing";
import { config } from "../lib/config";
import { authorizePostAccess, filterBlockedAuthorRows } from "../lib/content-authorization";
import { CONTENT_RELEASE_GATES } from "../lib/content-release-gates";
import { optionalAuth } from "../middleware/auth";
import { lookupMappedIdentity } from "../middleware/identity-map";
import { rankLiveTsrgWindow, type LiveTsrgVote } from "../../../lib/tsrg/live-v1";
import { indexCompleteTsrgCoordinationSignals } from "../../../lib/tsrg/coordination-state";
import { isFeedCursor, isFeedCursorTimestamp, type FeedCursor } from "../../../lib/feed-cursor";

// Release interlocks: no shared post body may be read through this service-role
// API until the stored audience/visibility model, blocks, moderation, account
// isolation and writer inventory are verified. RLS does not protect service-role
// reads, and the current posts schema has no visibility column or block table.
// Chronological ordering is not a safe fallback until those protections exist.
const SHARED_POST_FEED_READ_RELEASE_APPROVED = false;

// TSRG remains a separate, stricter release gate and cannot override the
// shared-content privacy interlock above.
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
  visibility?: "private" | "public" | "circle" | null;
  topic: { name: string } | null;
  author: { display_name: string; avatar_url: string | null } | null;
}

interface TsrgCandidateRow {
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
  topic_name: string | null;
  author_display_name: string | null;
  author_avatar_url: string | null;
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
      const page = await fetchLegacyFollowingFixturePage("following", topic, limit, offset, ids, false, cursor);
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

  // Fail closed for BOTH For You and Following. The current posts table has no
  // persisted audience/visibility state, the service-role query bypasses RLS,
  // and blocks/moderation are not enforced by this read path. Neither an
  // environment flag nor a database flag can override this source-level gate.
  if (!SHARED_POST_FEED_READ_RELEASE_APPROVED || !config.features.sharedPostsEnabled) {
    res.status(404).json({ error: "Shared feed is disabled", code: "FEATURE_DISABLED" });
    return;
  }

  // A future release must pass the source approval above and the normal
  // deployment/database gates. An unavailable flag is a failure, never allow.
  try {
    const sharedPostsFlag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
      select: "enabled",
      filters: { name: "eq.shared_posts_v1" },
    });
    if (sharedPostsFlag?.enabled !== true) {
      res.status(404).json({ error: "Shared feed is disabled", code: "FEATURE_DISABLED" });
      return;
    }
  } catch {
    res.status(503).json({ error: "Shared feed status unavailable", code: "FEATURE_STATUS_UNAVAILABLE" });
    return;
  }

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
        // Someone who follows more than this sees their 500 latest follows,
        // rather than losing the feed altogether.
        order: { column: "created_at", ascending: false },
        limit: 500,
      });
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
      const followingPage = await fetchAuthorizedFollowingPage(
        mappedUserId, uniqueFollowedIds, topic, limit, offset, cursor,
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
        // coordination-risk signal data is unavailable, return the safe,
        // chronological public feed below rather than a partial ranked page.
        req.log?.warn?.({ stage: "tsrg-v1" }, "TSRG ranking unavailable; using chronological feed");
      }
    }

    const fresh = await fetchAuthorizedForYouPage(req, topic, limit, offset, cursor);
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

const FEED_POST_ID = /^[A-Za-z0-9_-]{1,120}$/;

function isMissingPreferenceSchema(error: unknown): boolean {
  return !!error && typeof error === "object" &&
    "status" in error && (error as { status?: unknown }).status === 404;
}

async function isFeedPersonalizationEnabled(mappedUserId: string | null): Promise<boolean> {
  if (!mappedUserId) return false;
  try {
    const pref = await supabase.getOne<{ enabled: boolean }>("feed_personalization_preferences", {
      select: "enabled",
      filters: { user_id: `eq.${mappedUserId}` },
    });
    if (pref && typeof pref.enabled !== "boolean") {
      throw new SupabaseError("Invalid personalization preference row", 503);
    }
    return pref?.enabled === true;
  } catch (error) {
    if (!CONTENT_RELEASE_GATES.feedInterestTracking && isMissingPreferenceSchema(error)) {
      return false;
    }
    throw error;
  }
}

async function loadRepostCounts(postIds: string[]): Promise<Record<string, number>> {
  if (postIds.some((id) => typeof id !== "string" || !FEED_POST_ID.test(id))) {
    throw new SupabaseError("Invalid feed data", 502);
  }
  const repostsByPost: Record<string, number> = {};
  if (postIds.length === 0) return repostsByPost;

  const reposts = await supabase.get<{ target_id: string; reaction_type: string }>("reactions", {
    select: "target_id,reaction_type",
    filters: {
      target_type: "eq.post",
      target_id: `in.(${postIds.map((id) => `"${id}"`).join(",")})`,
      reaction_type: "eq.repost",
    },
  });
  for (const row of reposts) {
    if (row.reaction_type === "repost" && postIds.includes(row.target_id)) {
      repostsByPost[row.target_id] = (repostsByPost[row.target_id] ?? 0) + 1;
    }
  }
  return repostsByPost;
}

function serializeFeedPost(row: PostRow, includeTags: boolean): Record<string, unknown> {
  return {
    id: row.id,
    userId: row.user_id,
    topicId: row.topic_id,
    content: row.content,
    tags: includeTags ? (row.tags ?? []) : [],
    postType: normalizePostType(row.post_type),
    event: row.event,
    mediaUrls: row.media_urls || [],
    brainId: row.brain_id,
    repostCount: row.repost_count,
    createdAt: new Date(row.created_at).getTime(),
    commentCount: row.comment_count || 0,
    authorName: row.author?.display_name || "Anonymous",
    authorAvatar: row.author?.avatar_url ?? null,
    topicName: row.topic?.name ?? undefined,
  };
}

function normalizeCandidateRows(raw: unknown): PostRow[] {
  if (!Array.isArray(raw)) {
    throw new SupabaseError("Invalid TSRG candidate payload", 503);
  }
  const seenIds = new Set<string>();
  return raw.map((entry) => {
    if (!entry || typeof entry !== "object") {
      throw new SupabaseError("Invalid TSRG candidate row", 503);
    }
    const row = entry as Partial<TsrgCandidateRow>;
    if (
      typeof row.id !== "string" ||
      !FEED_POST_ID.test(row.id) ||
      seenIds.has(row.id) ||
      typeof row.user_id !== "string" ||
      row.user_id.length === 0 ||
      typeof row.topic_id !== "string" ||
      row.topic_id.length === 0 ||
      typeof row.content !== "string" ||
      typeof row.created_at !== "string" ||
      Number.isNaN(Date.parse(row.created_at))
    ) {
      throw new SupabaseError("Invalid TSRG candidate row", 503);
    }
    seenIds.add(row.id);
    return {
      id: row.id,
      user_id: row.user_id,
      topic_id: row.topic_id,
      content: row.content,
      tags: Array.isArray(row.tags) ? row.tags : [],
      post_type: typeof row.post_type === "string" ? row.post_type : "post",
      event: row.event ?? null,
      media_urls: Array.isArray(row.media_urls) ? row.media_urls : [],
      brain_id: typeof row.brain_id === "string" ? row.brain_id : null,
      repost_count: typeof row.repost_count === "number" ? row.repost_count : 0,
      created_at: row.created_at,
      comment_count: typeof row.comment_count === "number" ? row.comment_count : 0,
      topic: typeof row.topic_name === "string" && row.topic_name.length > 0 ? { name: row.topic_name } : null,
      author:
        typeof row.author_display_name === "string" || typeof row.author_avatar_url === "string"
          ? {
              display_name: row.author_display_name ?? "",
              avatar_url: row.author_avatar_url ?? null,
            }
          : null,
    };
  });
}

async function fetchAuthorizedTsrgCandidatePage(
  mappedViewerId: string | null,
  topic: string | undefined,
  limit: number,
  cursor: FeedCursor | null,
): Promise<CachedFeed> {
  const rawCandidates = await supabase.rpc<unknown>("get_tsrg_feed_candidates_v1", {
    p_viewer_id: mappedViewerId,
    p_topic_id: topic ?? null,
    p_after_created_at: cursor?.createdAt ?? null,
    p_after_id: cursor?.id ?? null,
    p_limit: Math.min(limit + 1, 200),
  });
  const rows = normalizeCandidateRows(rawCandidates);
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? { id: last.id, createdAt: last.created_at } : null;
  if (hasMore && !isFeedCursor(nextCursor)) throw new SupabaseError("Invalid feed cursor", 502);

  const postIds = page.map((row) => row.id);
  const repostsByPost = await loadRepostCounts(postIds);
  return {
    posts: page.map((row) => serializeFeedPost(row, true)),
    hasMore,
    repostsByPost,
    nextCursor,
  };
}

/**
 * Fetch an authorized For You feed page: offset=0 / cursor reads execute
 * central PostgreSQL authorization (`get_tsrg_feed_candidates_v1` /
 * `private.can_view_post_v1`); legacy offset>0 reads enforce public
 * visibility, `post_moderation_state = 'visible'`, and bilateral blocks.
 */
export async function fetchAuthorizedForYouPage(
  req: Request,
  topic: string | undefined,
  limit: number,
  offset: number,
  cursor: FeedCursor | null,
): Promise<CachedFeed> {
  const mappedViewerId = req.auth?.uid ? await lookupMappedIdentity(req.auth.uid) : null;
  if (offset === 0) {
    return fetchAuthorizedTsrgCandidatePage(mappedViewerId, topic, limit, cursor);
  }

  const filters: Record<string, string> = { visibility: "eq.public" };
  if (topic) filters.topic_id = `eq.${topic}`;
  const rows = await supabase.get<PostRow>("posts", {
    select: `
      id,user_id,topic_id,content,tags,post_type,event,media_urls,brain_id,
      repost_count,created_at,comment_count,visibility,
      topic:topics(name),
      author:profiles(display_name,avatar_url)
    `,
    filters,
    order: [{ column: "created_at", ascending: false }, { column: "id", ascending: true }],
    limit: limit + 1,
    offset,
  });

  const rawWindow = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const lastScanned = rawWindow[rawWindow.length - 1];
  const nextCursor = hasMore && lastScanned ? { id: lastScanned.id, createdAt: lastScanned.created_at } : null;
  if (hasMore && !isFeedCursor(nextCursor)) throw new SupabaseError("Invalid feed cursor", 502);

  const authorizedRows = await filterAuthorizedFeedRows(rawWindow, mappedViewerId, false);
  const repostsByPost = await loadRepostCounts(authorizedRows.map((row) => row.id));
  return {
    posts: authorizedRows.map((row) => serializeFeedPost(row, true)),
    hasMore,
    repostsByPost,
    nextCursor,
  };
}

/**
 * Fetch an authorized Following feed page: enforces non-private visibility,
 * bilateral user blocks, `post_moderation_state = 'visible'`, and central
 * `authorizePostAccess` verification for Circle-scoped posts.
 */
export async function fetchAuthorizedFollowingPage(
  mappedViewerId: string,
  followeeIds: string[],
  topic: string | undefined,
  limit: number,
  offset: number,
  cursor: FeedCursor | null,
): Promise<CachedFeed> {
  const filters: Record<string, string> = {
    user_id: `in.(${followeeIds.map((id) => `"${id}"`).join(",")})`,
    visibility: 'in.("public","circle")',
  };
  if (topic) filters.topic_id = `eq.${topic}`;
  if (cursor) {
    filters.or = `(created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.gt."${cursor.id}"))`;
  }

  const rows = await supabase.get<PostRow>("posts", {
    select: `
      id,user_id,topic_id,content,post_type,event,media_urls,brain_id,
      repost_count,created_at,comment_count,visibility,
      topic:topics(name),
      author:profiles(display_name,avatar_url)
    `,
    filters,
    order: [{ column: "created_at", ascending: false }, { column: "id", ascending: true }],
    limit: limit + 1,
    offset,
  });

  const rawWindow = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const lastScanned = rawWindow[rawWindow.length - 1];
  const nextCursor = hasMore && lastScanned ? { id: lastScanned.id, createdAt: lastScanned.created_at } : null;
  if (hasMore && !isFeedCursor(nextCursor)) throw new SupabaseError("Invalid feed cursor", 502);

  const authorizedRows = await filterAuthorizedFeedRows(rawWindow, mappedViewerId, true);
  const repostsByPost = await loadRepostCounts(authorizedRows.map((row) => row.id));
  return {
    posts: authorizedRows.map((row) => serializeFeedPost(row, false)),
    hasMore,
    repostsByPost,
    nextCursor,
  };
}

const CIRCLE_PAGE_SIZE = 30;

/** Newest posts of one Circle that this viewer may read. Every row goes through
 *  the same block, moderation and membership checks as the rest of the feed. */
export async function fetchAuthorizedCirclePosts(
  circleId: string,
  mappedViewerId: string,
): Promise<Record<string, unknown>[]> {
  const rows = await supabase.get<PostRow>("posts", {
    select: `
      id,user_id,topic_id,content,post_type,event,media_urls,brain_id,
      repost_count,created_at,comment_count,visibility,
      topic:topics(name),
      author:profiles(display_name,avatar_url)
    `,
    filters: { community_id: `eq.${circleId}`, visibility: "eq.circle" },
    order: [{ column: "created_at", ascending: false }, { column: "id", ascending: true }],
    limit: CIRCLE_PAGE_SIZE,
  });
  const allowed = await filterAuthorizedFeedRows(rows, mappedViewerId, true);
  const repostsByPost = await loadRepostCounts(allowed.map((row) => row.id));
  return renderFeedPosts({
    posts: allowed.map((row) => serializeFeedPost(row, false)),
    hasMore: false,
    repostsByPost,
    nextCursor: null,
  });
}

router.get(
  "/communities/:id/posts",
  (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); },
  optionalAuth,
  async (req, res) => {
    const circleId = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).safeParse(req.params.id);
    if (!circleId.success) {
      res.status(400).json({ error: "Invalid Circle", code: "INVALID_CIRCLE" });
      return;
    }
    // Same source approval as the shared feed: a flag alone never opens it.
    if (!SHARED_POST_FEED_READ_RELEASE_APPROVED || !CONTENT_RELEASE_GATES.sharedCircles ||
        !config.features.sharedPostsEnabled || !config.features.sharedCommunitiesEnabled) {
      res.status(404).json({ error: "Shared Circle posts are disabled", code: "FEATURE_DISABLED" });
      return;
    }
    if (!req.auth?.uid) {
      res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
      return;
    }
    try {
      for (const name of ["shared_posts_v1", "shared_communities_v1"]) {
        const flag = await supabase.getOne<{ enabled: boolean }>("server_feature_flags", {
          select: "enabled",
          filters: { name: `eq.${name}` },
        });
        if (flag?.enabled !== true) {
          res.status(404).json({ error: "Shared Circle posts are disabled", code: "FEATURE_DISABLED" });
          return;
        }
      }
      const viewerId = await lookupMappedIdentity(req.auth.uid);
      if (!viewerId) {
        res.status(403).json({ error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" });
        return;
      }
      res.json({ posts: await fetchAuthorizedCirclePosts(circleId.data, viewerId) });
    } catch {
      res.status(502).json({ error: "Circle posts unavailable", code: "CIRCLE_POSTS_UNAVAILABLE" });
    }
  },
);

async function filterAuthorizedFeedRows(
  rows: PostRow[],
  mappedViewerId: string | null,
  allowCircleViaCentralCheck: boolean,
): Promise<PostRow[]> {
  if (rows.length === 0) return [];
  const candidateIds = rows.map((row) => row.id);
  if (candidateIds.some((id) => typeof id !== "string" || !FEED_POST_ID.test(id))) {
    throw new SupabaseError("Invalid feed data", 502);
  }

  const unblocked = await filterBlockedAuthorRows(mappedViewerId, rows);
  if (unblocked.length === 0) return [];

  const unblockedIds = unblocked.map((row) => row.id);
  const modRows = await supabase.get<{ post_id: string; status: string }>("post_moderation_state", {
    select: "post_id,status",
    filters: { post_id: `in.(${unblockedIds.map((id) => `"${id}"`).join(",")})` },
    limit: unblockedIds.length,
  });
  const modStatusByPost = new Map(modRows.map((row) => [row.post_id, row.status]));

  const visiblePublicOrPendingCircle: PostRow[] = [];
  for (const row of unblocked) {
    if (modStatusByPost.get(row.id) !== "visible") continue;
    if (row.visibility === "public") {
      visiblePublicOrPendingCircle.push(row);
    } else if (allowCircleViaCentralCheck && row.visibility === "circle" && mappedViewerId) {
      visiblePublicOrPendingCircle.push(row);
    }
  }

  if (!allowCircleViaCentralCheck || !mappedViewerId) {
    return visiblePublicOrPendingCircle;
  }

  const verified: PostRow[] = [];
  for (const row of visiblePublicOrPendingCircle) {
    if (row.visibility === "public") {
      verified.push(row);
      continue;
    }
    const auth = await authorizePostAccess(row.id, mappedViewerId);
    if (auth) {
      verified.push(row);
    }
  }
  return verified;
}

/** Ranking looks at this many of the newest posts at once, not just one screen. */
const TSRG_WINDOW = 100;
const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TsrgReactionRow {
  id?: string;
  target_id: string;
  user_id: string;
  reaction_type: "upvote" | "downvote";
  tier: "mouth" | "lunch" | "house" | "life";
}

/** Account age and verified status for every voter, read from the server only. */
async function loadVoterStanding(voterIds: string[], now: number) {
  const createdAt = new Map<string, number>();
  if (!voterIds.length) return (id: string) => voterStanding(createdAt.get(id), false, now);
  for (let i = 0; i < voterIds.length; i += 200) {
    const chunk = voterIds.slice(i, i + 200);
    const rows = await supabase.get<{ id: string; created_at: string }>("profiles", {
      select: "id,created_at",
      filters: { id: `in.(${chunk.map((id) => `"${id}"`).join(",")})` },
      limit: chunk.length,
    });
    for (const row of rows) createdAt.set(row.id, Date.parse(row.created_at));
  }
  const experts = await getAllRows<{ user_id: string }>("experts", {
    select: "user_id", filters: { credential_status: "eq.verified" }, order: { column: "id" },
  });
  const verified = new Set(experts.map((row) => row.user_id));
  return (id: string) => voterStanding(createdAt.get(id), verified.has(id), now);
}

/**
 * Rank one cursor-bounded candidate window using server-owned signals only.
 * Central authorization (`get_tsrg_feed_candidates_v1`) runs BEFORE candidate
 * reads and ranking; personalization reads respect `feed_personalization_preferences`.
 * Vote aggregates are read in memory and never included in the client payload.
 */
export async function fetchTsrgFeedPage(
  req: Request,
  topic: string | undefined,
  limit: number,
  offset: number,
  cursor: FeedCursor | null,
): Promise<CachedFeed> {
  if (offset !== 0) {
    throw new SupabaseError("TSRG live ranking requires cursor pagination", 400);
  }

  const mappedViewerId = req.auth?.uid ? await lookupMappedIdentity(req.auth.uid) : null;
  // The whole window is returned in ranked order; the cursor then continues
  // after the oldest post in it, so nothing is repeated or skipped.
  const page = await fetchAuthorizedTsrgCandidatePage(mappedViewerId, topic, Math.max(limit, TSRG_WINDOW), cursor);
  const ids = page.posts.map((row) => String(row.id));
  if (!ids.length) return page;
  const idList = `in.(${ids.map((id) => `"${id}"`).join(",")})`;

  const [reactionRows, coordinationSignalRows] = await Promise.all([
    // Every vote is read in pages; past the cap this throws and the feed
    // falls back to chronological order.
    getAllRows<TsrgReactionRow>("reactions", {
      select: "id,target_id,user_id,reaction_type,tier",
      filters: {
        target_type: "eq.post",
        target_id: idList,
        reaction_type: "in.(upvote,downvote)",
        reaction_tier_source: "eq.explicit_choice",
      },
      order: { column: "id" },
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

  const idSet = new Set(ids);
  // A vote written while paging can repeat a row; that is not a second vote.
  const rowsById = [...new Map(reactionRows.map((row, i) => [row.id ?? String(i), row])).values()];
  const now = Date.now();
  const standingOf = await loadVoterStanding(
    [...new Set(rowsById.map((row) => row.user_id).filter((id) => UUID_ID.test(id)))], now,
  );
  const votes: LiveTsrgVote[] = rowsById.map((row) => {
    if (
      !idSet.has(row.target_id) ||
      !UUID_ID.test(row.user_id) ||
      (row.reaction_type !== "upvote" && row.reaction_type !== "downvote") ||
      !["mouth", "lunch", "house", "life"].includes(row.tier)
    ) throw new SupabaseError("Invalid TSRG vote aggregate row", 503);
    return {
      postId: row.target_id,
      voterId: row.user_id,
      direction: row.reaction_type === "upvote" ? "agree" : "disagree",
      tier: row.tier,
      ...standingOf(row.user_id),
    };
  });

  const coordinationSignals = indexCompleteTsrgCoordinationSignals(ids, coordinationSignalRows);

  let followedTopics = new Set<string>();
  if (mappedViewerId) {
    const personalizationEnabled = await isFeedPersonalizationEnabled(mappedViewerId);
    if (personalizationEnabled) {
      try {
        const followedRows = await supabase.get<{ topic_id: string }>("topic_followers", {
          select: "topic_id",
          filters: { user_id: `eq.${mappedViewerId}` },
          limit: 501,
        });
        // Excessive or malformed preferences are ignored, not truncated into
        // a false preference set. They do not change the public candidate set.
        if (followedRows.length <= 500 && followedRows.every((row) =>
          typeof row.topic_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(row.topic_id)
        )) {
          followedTopics = new Set(followedRows.map((row) => row.topic_id));
        }
      } catch {
        followedTopics = new Set();
      }
    }
  }

  const ranked = rankLiveTsrgWindow(
    page.posts.map((post) => {
      const coordinationSignal = coordinationSignals.get(String(post.id));
      return {
        id: String(post.id),
        authorId: String(post.userId),
        topicId: String(post.topicId),
        createdAt: Number(post.createdAt),
        commentCount: Number(post.commentCount ?? 0),
        repostCount: Number(post.repostCount ?? 0),
        brigadeDamping: coordinationSignal?.brigade_damping ?? 1,
        brigadeUntil: coordinationSignal?.brigade_until ? Date.parse(coordinationSignal.brigade_until) : null,
        ringDamping: coordinationSignal?.ring_damping ?? 1,
        ringUntil: coordinationSignal?.ring_until ? Date.parse(coordinationSignal.ring_until) : null,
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
 * Unmounted legacy prototype helper retained solely for `followingV2HandlerForTests`.
 * Live routes use `fetchAuthorizedForYouPage`, `fetchAuthorizedFollowingPage`,
 * and `fetchTsrgFeedPage`.
 */
async function fetchLegacyFollowingFixturePage(
  _mode: string,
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
    filters.or = `(created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.gt."${cursor.id}"))`;
  }
  if (followeeIds) {
    filters.user_id = `in.(${followeeIds.map((id) => `"${id}"`).join(",")})`;
  }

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
  const repostsByPost = await loadRepostCounts(postIds);

  return {
    posts: page.map((row) => serializeFeedPost(row, includeTags)),
    hasMore,
    repostsByPost,
    nextCursor,
  };
}

export default router;
