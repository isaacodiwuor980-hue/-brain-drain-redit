import { createServer } from "node:http";
import { handleAsNodeRequest } from "cloudflare:node";
import { buildCsp } from "../lib/csp";
import { renderDataQualityPage } from "../lib/data-quality-page";
import { safeRequestOrigin } from "../lib/request-origin";
import { createWorkerRateLimitStore } from "./rate-limit-store";
import { createTrustedApiRequest } from "./request-security";

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectNamespaceBinding {
  idFromName(name: string): unknown;
  get(id: unknown): {
    fetch(input: string, init?: RequestInit): Promise<Response>;
  };
}

interface WorkerEnv {
  ASSETS: AssetsBinding;
  RATE_LIMITER: DurableObjectNamespaceBinding;
  RATE_LIMIT_HASH_SECRET: string;
  [key: string]: unknown;
}

const WORKER_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "CORS_ORIGIN",
  "CANONICAL_ORIGIN",
  "CSP_FRAME_ANCESTORS",
  "LOG_LEVEL",
  "BODY_LIMIT",
  "RATE_LIMIT_WINDOW_MS",
  "RATE_LIMIT_MAX",
  "SUPABASE_ANALYTICS_TABLE",
  "SUPABASE_REQUEST_TIMEOUT_MS",
  "ANALYTICS_DISABLE_SUPABASE",
  "ANALYTICS_DISABLE_FILE_STORAGE",
  "STORY_CLEANUP_SECRET",
  "TSRG_CURSOR_SECRET",
  "ADMIN_EMAILS",
  "MAINTENANCE_MODE",
  "SUPABASE_POST_MODERATION_ENABLED",
  "SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED",
  "SUPABASE_SHARED_POSTS_ENABLED",
  "SUPABASE_SHARED_COMMENTS_ENABLED",
  "SUPABASE_WEIGHTED_AGREEMENT_ENABLED",
  "SUPABASE_TSRG_LIVE_ENABLED",
  "SUPABASE_FOLLOWING_ENABLED",
  "SUPABASE_SHARED_STORIES_ENABLED",
  "SUPABASE_SHARED_MESSAGING_ENABLED",
  "SUPABASE_SHARED_HABITS_ENABLED",
  "SUPABASE_SHARED_COMMUNITIES_ENABLED",
  "SUPABASE_MENTORSHIP_ENABLED",
  "SUPABASE_BRAIN_COLLABORATION_ENABLED",
  "SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED",
] as const;

const API_SERVER_PORT = 8787;
let apiServerPromise: Promise<void> | null = null;

function safeErrorSummary(error: unknown, env: WorkerEnv): string {
  const raw = error instanceof Error
    ? `${error.name}: ${error.message}`
    : "Unknown runtime error";
  let safe = raw;

  for (const [key, value] of Object.entries(env)) {
    if (
      typeof value === "string" &&
      value.length >= 4 &&
      /(KEY|SECRET|TOKEN|PASSWORD|URL)/i.test(key)
    ) {
      safe = safe.split(value).join("[redacted]");
    }
  }

  return safe.slice(0, 500);
}

function initializeWorkerEnvironment(env: WorkerEnv): void {
  for (const key of WORKER_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string") process.env[key] = value;
  }

  // Workers use the platform's trusted client IP and a one-hop Express proxy.
  // Do not create a Redis socket or use a filesystem-backed analytics fallback.
  process.env.TRUST_PROXY = "1";
  process.env.WORKER_RUNTIME = "cloudflare";
  process.env.REDIS_URL = "";
  process.env.ANALYTICS_DISABLE_FILE_STORAGE = "true";
}

async function ensureApiServer(env: WorkerEnv): Promise<void> {
  if (!apiServerPromise) {
    const initialization = (async () => {
      initializeWorkerEnvironment(env);

      // Configure the shared, strongly consistent counter before importing
      // the Express app; config.ts and rate-limit.ts read environment at import.
      const rateLimitModule = await import("../api-server/src/lib/rate-limit");
      rateLimitModule.configureSharedRateLimitStore(
        createWorkerRateLimitStore(env.RATE_LIMITER, env.RATE_LIMIT_HASH_SECRET),
      );

      const { default: app } = await import("../api-server/src/app");
      const server = createServer(app);
      // In Workers this is a routing key, not a TCP listener.
      server.listen(API_SERVER_PORT);
    })();

    apiServerPromise = initialization.catch((error: unknown) => {
      console.error(
        "[mindspool-worker] Express API initialization failed:",
        safeErrorSummary(error, env),
      );
      apiServerPromise = null;
      throw error;
    });
  }

  await apiServerPromise;
}

function getFrameAncestors(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "'self'";
  const values = raw.split(",").map((value) => value.trim());
  if (values.some((value) => !value)) return "'self'";

  const safe = values.map((value) => {
    if (value === "'self'") return value;
    try {
      const url = new URL(value);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash &&
        url.origin === value.replace(/\/$/, "")
      ) {
        return url.origin;
      }
    } catch {
      // Invalid entries are omitted below.
    }
    return "";
  }).filter(Boolean);

  return safe.length ? [...new Set(safe)].join(" ") : "'self'";
}

function getSupabaseOrigin(env: WorkerEnv): string {
  const value = env.SUPABASE_URL;
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return "";
    }
    return url.origin;
  } catch {
    return "";
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildHtmlCsp(env: WorkerEnv): string {
  return buildCsp({
    supabaseAuthOrigin: getSupabaseOrigin(env),
    frameAncestors: getFrameAncestors(env.CSP_FRAME_ANCESTORS),
  });
}

function withSecurityHeaders(response: Response, env: WorkerEnv): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("Content-Security-Policy", buildHtmlCsp(env));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function sitemapResponse(origin: string, env: WorkerEnv, headOnly = false): Response {
  const now = new Date().toISOString().slice(0, 10);
  const safeOrigin = escapeXml(origin);
  const pages = [
    { loc: "/", priority: "1.0", changefreq: "hourly" },
    { loc: "/data-quality", priority: "0.9", changefreq: "daily" },
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((page) => `  <url>\n    <loc>${safeOrigin}${page.loc}</loc>\n    <lastmod>${now}</lastmod>\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`).join("\n")}
</urlset>`;
  return withSecurityHeaders(
    new Response(headOnly ? null : xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
  );
}

function llmsResponse(origin: string, env: WorkerEnv, headOnly = false): Response {
  const body = `# MindSpool

> A social intelligence network for sharing ideas, asking questions, and building practical knowledge together.

## Crawlable pages
- ${origin}/
- ${origin}/data-quality
`;
  return withSecurityHeaders(
    new Response(headOnly ? null : body, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
  );
}

function dataQualityResponse(origin: string, env: WorkerEnv, headOnly = false): Response {
  return withSecurityHeaders(
    new Response(headOnly ? null : renderDataQualityPage({ origin }), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
  );
}

function jsonUnavailable(): Response {
  return Response.json(
    { error: "API runtime temporarily unavailable." },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": "5",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const isApiPath = url.pathname === "/api" || url.pathname.startsWith("/api/");

    if (isApiPath) {
      if (env.MAINTENANCE_MODE === "true" && url.pathname !== "/api/healthz") {
        return withSecurityHeaders(
          Response.json(
            { error: "Maintenance in progress." },
            { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } },
          ),
          env,
        );
      }

      const trustedRequest = createTrustedApiRequest(
        request,
        request.headers.get("cf-connecting-ip") ?? "",
      );
      if (!trustedRequest) return withSecurityHeaders(jsonUnavailable(), env);

      try {
        await ensureApiServer(env);
        // This bridge routes the Request to the Node HTTP server registered
        // above. httpServerHandler() returns a Worker handler object and is
        // intended for a top-level export, not to be called as a function here.
        return withSecurityHeaders(
          await handleAsNodeRequest(API_SERVER_PORT, trustedRequest),
          env,
        );
      } catch (error) {
        console.error(
          "[mindspool-worker] Express API request failed:",
          safeErrorSummary(error, env),
        );
        return withSecurityHeaders(jsonUnavailable(), env);
      }
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const headOnly = request.method === "HEAD";
      const canonical = typeof env.CANONICAL_ORIGIN === "string" ? env.CANONICAL_ORIGIN : "";
      const safeOrigin = safeRequestOrigin(
        url.protocol.slice(0, -1),
        url.host,
        "",
        canonical,
      );
      if (url.pathname === "/sitemap.xml") return sitemapResponse(safeOrigin, env, headOnly);
      if (url.pathname === "/llms.txt") return llmsResponse(safeOrigin, env, headOnly);
      if (url.pathname === "/data-quality") return dataQualityResponse(safeOrigin, env, headOnly);
    }

    return env.ASSETS.fetch(request);
  },
};

export { RateLimitCounter } from "./rate-limit-counter";
