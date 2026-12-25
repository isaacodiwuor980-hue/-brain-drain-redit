/**
 * Centralized, validated server configuration. Reads environment variables
 * once at startup so misconfiguration fails loudly instead of causing silent
 * runtime bugs.
 */

function readString(name: string, fallback?: string): string {
  const value = process.env[name];
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  if (fallback !== undefined) return fallback;
  return "";
}

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid integer for ${name}: ${raw}`);
  }
  return Math.round(parsed);
}

function readBoolean(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function readList(name: string, fallback: string[] = []): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Parse exact CSP frame-ancestor origins. Wildcards, credentials, paths,
 * query strings and non-local HTTP origins are rejected. An explicitly
 * empty value is invalid rather than silently widening the policy.
 */
function readFrameAncestors(name: string): string[] {
  const raw = process.env[name];
  if (raw === undefined) return ["'self'"];
  if (!raw.trim()) throw new Error(`Invalid ${name}: expected 'self' and/or exact origins.`);

  const values = raw.split(",").map((value) => value.trim());
  if (values.some((value) => !value)) {
    throw new Error(`Invalid ${name}: empty frame ancestor.`);
  }

  const parsed = values.map((value) => {
    if (value === "'self'") return value;
    if (value.includes("*")) throw new Error(`Invalid ${name}: wildcard origins are not allowed.`);

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`Invalid ${name}: each value must be 'self' or an exact origin.`);
    }

    const localHttp = url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !localHttp) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.origin !== value.replace(/\/$/, "")
    ) {
      throw new Error(`Invalid ${name}: only exact HTTPS origins and localhost HTTP origins are allowed.`);
    }
    return url.origin;
  });

  return [...new Set(parsed)];
}

// B-10 fix: previously config.ts threw at import-time when PORT was unset,
// which crashed the server before server.ts's documented 3000 fallback could
// run (server.ts has its own fallback, but it imports apiApp → config.ts
// eagerly, so the throw won). Now we mirror server.ts's fallback here so
// `node dist/server.cjs` works without an explicit PORT env var. PaaS
// deploys that inject PORT=8080 etc. still override the fallback.
const nodeEnv = readString("NODE_ENV", "development");
const rawPort = process.env.PORT;
const port = rawPort ? Number(rawPort) : 3000;
if (!Number.isFinite(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

export const config = {
  port,
  nodeEnv,
  isProduction: nodeEnv === "production",
  logLevel: readString("LOG_LEVEL", "info"),
  corsOrigins: readList("CORS_ORIGIN"),
  frameAncestors: readFrameAncestors("CSP_FRAME_ANCESTORS"),
  bodyLimit: readString("BODY_LIMIT", "256kb"),
  // S-1 fix: Express `trust proxy` setting. Behind a reverse proxy (Render,
  // Railway, Fly, nginx, Cloud Run), set TRUST_PROXY_HOPS to the number of
  // trusted hops between the client and your server (usually 1). This makes
  // req.ip reflect the real client IP (from X-Forwarded-For, validated)
  // instead of the proxy's IP, which is what the rate limiter must key on.
  // Values: number of hops (1, 2, ...), "loopback", "linklocal", "uniquelocal",
  // or any Express-accepted value. Default false (do not trust — direct mode).
  trustProxy: readString("TRUST_PROXY", "false"),
  rateLimit: {
    windowMs: readInt("RATE_LIMIT_WINDOW_MS", 60_000),
    max: readInt("RATE_LIMIT_MAX", 60),
  },
  // When set, the rate limiter uses shared Redis counters across instances.
  // In production, missing or unavailable Redis fails closed with HTTP 503;
  // only development may fall back to per-instance in-memory counters.
  redis: {
    url: readString("REDIS_URL"),
  },
  stories: {
    // A high-entropy secret used only by an external scheduler to invoke
    // POST /api/internal/stories/cleanup. Never expose it to the browser.
    cleanupSecret: readString("STORY_CLEANUP_SECRET"),
  },
  supabase: {
    url: readString("SUPABASE_URL"),
    serviceRoleKey: readString("SUPABASE_SERVICE_ROLE_KEY"),
    publishableKey: readString("SUPABASE_PUBLISHABLE_KEY", readString("SUPABASE_ANON_KEY")),
    analyticsTable: readString("SUPABASE_ANALYTICS_TABLE", "analytics_events"),
    timeoutMs: readInt("SUPABASE_REQUEST_TIMEOUT_MS", 2500),
    get isConfigured() {
      return Boolean(this.url && this.serviceRoleKey);
    },
    get isAuthConfigured() {
      return Boolean(this.url && this.publishableKey);
    },
  },
  analytics: {
    disableSupabase: readBoolean("ANALYTICS_DISABLE_SUPABASE", false),
    disableFileStorage: readBoolean("ANALYTICS_DISABLE_FILE_STORAGE", false),
    eventsFile: readString("ANALYTICS_EVENTS_FILE"),
  },
  // Collaborative Supabase features are opt-in only. Keep disabled until
  // database migrations, identity mapping, backup/recovery and all writers
  // have been verified for the target environment.
  tsrg: {
    // Required for viewer-bound opaque snapshot cursors. Keep unset until
    // snapshot reads are deployed; live TSRG remains source-gated off.
    cursorSecret: readString("TSRG_CURSOR_SECRET"),
  },
  circleInvitations: {
    // Server-only HMAC secret for deriving Circle invitation tokens; never expose to the browser.
    tokenSecret: readString("CIRCLE_INVITATION_TOKEN_SECRET"),
  },
  features: {
    // Post moderation remains off until the source-owned approval and live
    // schema/authorization acceptance have both been completed.
    postModerationEnabled: readBoolean("SUPABASE_POST_MODERATION_ENABLED", false),
    tsrgSnapshotCandidatesEnabled: readBoolean("SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED", false),
    sharedPostsEnabled: readBoolean("SUPABASE_SHARED_POSTS_ENABLED", false),
    savedPostsEnabled: readBoolean("SUPABASE_SAVED_POSTS_ENABLED", false),
    userBlocksEnabled: readBoolean("SUPABASE_USER_BLOCKS_ENABLED", false),
    accountLifecycleEnabled: readBoolean("SUPABASE_ACCOUNT_LIFECYCLE_ENABLED", false),
    sharedCommentsEnabled: readBoolean("SUPABASE_SHARED_COMMENTS_ENABLED", false),
    weightedAgreementEnabled: readBoolean("SUPABASE_WEIGHTED_AGREEMENT_ENABLED", false),
    tsrgLiveEnabled: readBoolean("SUPABASE_TSRG_LIVE_ENABLED", false),
    followingEnabled: readBoolean("SUPABASE_FOLLOWING_ENABLED", false),
    sharedStoriesEnabled: readBoolean("SUPABASE_SHARED_STORIES_ENABLED", false),
    sharedMessagingEnabled: readBoolean("SUPABASE_SHARED_MESSAGING_ENABLED", false),
    sharedHabitsEnabled: readBoolean("SUPABASE_SHARED_HABITS_ENABLED", false),
    sharedCommunitiesEnabled: readBoolean("SUPABASE_SHARED_COMMUNITIES_ENABLED", false),
    sharedCircleInvitationsEnabled: readBoolean("SUPABASE_SHARED_CIRCLE_INVITATIONS_ENABLED", false),
    sharedCircleEventsEnabled: readBoolean("SUPABASE_SHARED_CIRCLE_EVENTS_ENABLED", false),
    sharedCircleModerationQueueEnabled: readBoolean("SUPABASE_SHARED_CIRCLE_MODERATION_QUEUE_ENABLED", false),
    sharedCircleContentEnabled: readBoolean("SUPABASE_SHARED_CIRCLE_CONTENT_ENABLED", false),
    sharedCirclePlatformEnabled: readBoolean("SUPABASE_SHARED_CIRCLE_PLATFORM_ENABLED", false),
    circleNotificationsEnabled: readBoolean("SUPABASE_CIRCLE_NOTIFICATIONS_ENABLED", false),
    liveRoomsEnabled: readBoolean("SUPABASE_LIVE_ROOMS_ENABLED", false),
    phoneVerificationEnabled: readBoolean("SUPABASE_PHONE_VERIFICATION_ENABLED", false),
    xpLedgerEnabled: readBoolean("SUPABASE_XP_LEDGER_ENABLED", false),
    profileFieldVisibilityEnabled: readBoolean("SUPABASE_PROFILE_FIELD_VISIBILITY_ENABLED", false),
    mentorshipEnabled: readBoolean("SUPABASE_MENTORSHIP_ENABLED", false),
    brainCollaborationEnabled: readBoolean("SUPABASE_BRAIN_COLLABORATION_ENABLED", false),
    brainSnapshotCasEnabled: readBoolean("SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED", false),
    // Mutual matching stays off until the source gate, this environment
    // flag, and the mutual_match_v1 server flag are all opened.
    mutualMatchEnabled: readBoolean("SUPABASE_MUTUAL_MATCH_ENABLED", false),
  },
} as const;

export type Config = typeof config;
