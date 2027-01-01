/**
 * Frontend runtime configuration.
 *
 * Vite only exposes variables prefixed with VITE_ to the client bundle.
 * Everything is read once here and validated so misconfiguration surfaces
 * immediately instead of causing silent failures deep in the UI.
 */

function readString(name: string, fallback = ""): string {
  const value = import.meta.env[name];
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return fallback;
}

function readBoolean(name: string, fallback: boolean): boolean {
  const raw = import.meta.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(raw).toLowerCase());
}

function readNumber(name: string, fallback: number): number {
  const raw = import.meta.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeBaseUrl(url: string): string {
  if (!url) return "";
  return url.replace(/\/+$/, "");
}

/**
 * True when the app should talk to the backend API.
 *
 * CRITICAL SEMANTICS: an EMPTY VITE_API_BASE_URL means SAME-ORIGIN, not "no
 * API". The production deployment serves the SPA and /api/* from the same
 * host (see api-client.ts buildUrl — `` `${""}/api/feed` `` → "/api/feed"),
 * so an empty base URL is the normal, fully-cloud-connected configuration.
 *
 * The old `if (!env.apiBaseUrl)` guards in the data hooks misread "empty" as
 * "local-only" and silently skipped every API call — the home feed fell back
 * to an empty IndexedDB cache on fresh devices and never showed server posts.
 *
 * To build a genuinely offline/local-only bundle, set VITE_LOCAL_ONLY=1.
 */
const localOnly = readBoolean("VITE_LOCAL_ONLY", false);

export const env = {
  /** Public Supabase project settings; never place a service-role key here. */
  appName: "MindSpool",
  supabase: {
    url: normalizeBaseUrl(readString("VITE_SUPABASE_URL")),
    publishableKey: readString("VITE_SUPABASE_PUBLISHABLE_KEY"),
  },
  apiBaseUrl: normalizeBaseUrl(readString("VITE_API_BASE_URL")),
  /** Whether cloud API calls are attempted at all. Empty base URL = same-origin = enabled. */
  apiEnabled: !localOnly,
  apiTimeoutMs: readNumber("VITE_API_TIMEOUT", 15_000),
  features: {
    /** Temporary, for the run-up to launch: set to false to require an account. */
    guestAccess: readBoolean("VITE_ENABLE_GUEST_ACCESS", true),
    /** Temporary, for the run-up to launch: set to false to hide sample brains. */
    demoContent: readBoolean("VITE_ENABLE_DEMO", true),
    analytics: readBoolean("VITE_ENABLE_ANALYTICS", true),
    notifications: readBoolean("VITE_ENABLE_NOTIFICATIONS", true),
    social: readBoolean("VITE_ENABLE_SOCIAL_FEATURES", true),
    sharedPosts: readBoolean("VITE_ENABLE_SHARED_POSTS", true),
    sharedComments: readBoolean("VITE_ENABLE_SHARED_COMMENTS", false),
    userBlocks: readBoolean("VITE_ENABLE_USER_BLOCKS", false),
    weightedVoting: readBoolean("VITE_ENABLE_WEIGHTED_VOTING", true),
    followingFeed: readBoolean("VITE_ENABLE_FOLLOWING_FEED", false),
    sharedStories: readBoolean("VITE_ENABLE_SHARED_STORIES", false),
    sharedMessaging: readBoolean("VITE_ENABLE_SHARED_MESSAGING", false),
    sharedCommunities: readBoolean("VITE_ENABLE_SHARED_COMMUNITIES", false),
    sharedCircleInvitations: readBoolean("VITE_ENABLE_SHARED_CIRCLE_INVITATIONS", false),
    sharedCircleEvents: readBoolean("VITE_ENABLE_SHARED_CIRCLE_EVENTS", false),
    sharedCircleModerationQueue: readBoolean("VITE_ENABLE_SHARED_CIRCLE_MODERATION_QUEUE", false),
    sharedCircleContent: readBoolean("VITE_ENABLE_SHARED_CIRCLE_CONTENT", false),
    sharedCirclePlatform: readBoolean("VITE_ENABLE_SHARED_CIRCLE_PLATFORM", false),
    xpLeaderboard: readBoolean("VITE_ENABLE_XP_LEADERBOARD", false),
    sharedHabits: readBoolean("VITE_ENABLE_SHARED_HABITS", false),
    experimentalTsrgFeed: readBoolean("VITE_EXPERIMENTAL_TSRG_FEED", false),
    tsrgLive: readBoolean("VITE_ENABLE_TSRG_LIVE", false),
    /** Daily Top Mutual Matches module + Confirm Mutual Help handshake (Phase 3). */
    mutualMatch: readBoolean("VITE_ENABLE_MUTUAL_MATCH", true),
  },
  performance: {
    cacheDurationMs: readNumber("VITE_CACHE_DURATION", 300_000),
    prefetchDelayMs: readNumber("VITE_PREFETCH_DELAY", 1_000),
  },
  isDev: import.meta.env.DEV,
  isProd: import.meta.env.PROD,
} as const;

export type AppEnv = typeof env;
