import { createServer } from "node:http";
import { handleAsNodeRequest } from "cloudflare:node";
import { buildCspReportOnly, createCspNonce, injectStyleNonces } from "../lib/csp";
import { renderDataQualityPage } from "../lib/data-quality-page";
import { safeRequestOrigin } from "../lib/request-origin";
import { isPrivateBuildArtifact } from "../lib/static-artifact-policy";
import { isMissingAssetRequest } from "../lib/static-fallback-policy";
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
  CANONICAL_ORIGIN?: string;
  [key: string]: unknown;
}

export const WORKER_ENV_KEYS = [
  "NODE_ENV",
  "CANONICAL_ORIGIN",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "CORS_ORIGIN",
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
  "CIRCLE_INVITATION_TOKEN_SECRET",
  "ADMIN_EMAILS",
  "PHONE_HASH_SECRET",
  "SMS_PROVIDER_URL",
  "SMS_PROVIDER_TOKEN",
  "EMAIL_PROVIDER_URL",
  "EMAIL_PROVIDER_TOKEN",
  "SENTRY_DSN",
  "SENTRY_RELEASE",
  "MAINTENANCE_MODE",
  "PHONE_HASH_SECRET",
  "SMS_PROVIDER_URL",
  "SMS_PROVIDER_TOKEN",
  "EMAIL_PROVIDER_URL",
  "EMAIL_PROVIDER_TOKEN",
  "SUPABASE_POST_MODERATION_ENABLED",
  "SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED",
  "SUPABASE_SHARED_POSTS_ENABLED",
  "SUPABASE_SAVED_POSTS_ENABLED",
  "SUPABASE_USER_BLOCKS_ENABLED",
  "SUPABASE_ACCOUNT_LIFECYCLE_ENABLED",
  "SUPABASE_SHARED_COMMENTS_ENABLED",
  "SUPABASE_WEIGHTED_AGREEMENT_ENABLED",
  "SUPABASE_TSRG_LIVE_ENABLED",
  "SUPABASE_FOLLOWING_ENABLED",
  "SUPABASE_SHARED_STORIES_ENABLED",
  "SUPABASE_SHARED_MESSAGING_ENABLED",
  "SUPABASE_SHARED_HABITS_ENABLED",
  "SUPABASE_SHARED_COMMUNITIES_ENABLED",
  "SUPABASE_SHARED_CIRCLE_INVITATIONS_ENABLED",
  "SUPABASE_SHARED_CIRCLE_EVENTS_ENABLED",
  "SUPABASE_SHARED_CIRCLE_MODERATION_QUEUE_ENABLED",
  "SUPABASE_SHARED_CIRCLE_CONTENT_ENABLED",
  "SUPABASE_SHARED_CIRCLE_PLATFORM_ENABLED",
  "SUPABASE_CIRCLE_NOTIFICATIONS_ENABLED",
  "SUPABASE_LIVE_ROOMS_ENABLED",
  "SUPABASE_PHONE_VERIFICATION_ENABLED",
  "SUPABASE_XP_LEDGER_ENABLED",
  "SUPABASE_PROFILE_FIELD_VISIBILITY_ENABLED",
  "SUPABASE_MENTORSHIP_ENABLED",
  "SUPABASE_BRAIN_COLLABORATION_ENABLED",
  "SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED",
  "SUPABASE_MUTUAL_MATCH_ENABLED",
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
    const url = new URL(value);
    return url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
}

function buildHtmlCsp(env: WorkerEnv): string {
  const supabaseOrigin = getSupabaseOrigin(env);
  const connect = supabaseOrigin ? ["'self'", supabaseOrigin, "https://api.pwnedpasswords.com"] : ["'self'"];
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data: https:",
    `connect-src ${connect.join(" ")}`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${getFrameAncestors(env.CSP_FRAME_ANCESTORS)}`,
  ].join("; ");
}

function withSecurityHeaders(
  response: Response,
  env: WorkerEnv,
  cspNonce?: string,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("Content-Security-Policy", buildHtmlCsp(env));
  headers.set("Reporting-Endpoints", 'csp-endpoint="/api/csp-report"');
  if (cspNonce) {
    headers.set(
      "Content-Security-Policy-Report-Only",
      buildCspReportOnly({
        nonce: cspNonce,
        supabaseAuthOrigin: getSupabaseOrigin(env),
        frameAncestors: getFrameAncestors(env.CSP_FRAME_ANCESTORS),
      }),
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function sitemapResponse(origin: string, env: WorkerEnv, method: string): Response {
  const now = new Date().toISOString().slice(0, 10);
  const pages = [
    { loc: "/", priority: "1.0", changefreq: "hourly" },
    { loc: "/data-quality", priority: "0.9", changefreq: "daily" },
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((page) => `  <url>\n    <loc>${origin}${page.loc}</loc>\n    <lastmod>${now}</lastmod>\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`).join("\n")}
</urlset>`;
  return withSecurityHeaders(
    new Response(method === "HEAD" ? null : xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
  );
}

function llmsResponse(origin: string, env: WorkerEnv, method: string): Response {
  const body = `# MindSpool

> A social intelligence network for sharing ideas, asking questions, and building practical knowledge together.

## Crawlable pages
- ${origin}/
- ${origin}/data-quality
`;
  return withSecurityHeaders(
    new Response(method === "HEAD" ? null : body, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
  );
}

function dataQualityResponse(origin: string, env: WorkerEnv, method: string): Response {
  const cspNonce = createCspNonce();
  return withSecurityHeaders(
    new Response(
      method === "HEAD" ? null : injectStyleNonces(renderDataQualityPage({ origin }), cspNonce),
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache, no-store, must-revalidate",
        },
      },
    ),
    env,
    cspNonce,
  );
}

async function spaFallbackResponse(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const shell = await env.ASSETS.fetch(new Request(new URL("/", url.origin), { method: "GET" }));
  if (!shell.ok) {
    if (request.method === "HEAD") {
      await shell.body?.cancel?.().catch(() => undefined);
      return withSecurityHeaders(
        new Response(null, { status: shell.status, statusText: shell.statusText, headers: shell.headers }),
        env,
      );
    }
    return withSecurityHeaders(shell, env);
  }
  const html = await shell.text();
  const cspNonce = createCspNonce();
  return withSecurityHeaders(
    new Response(request.method === "HEAD" ? null : injectStyleNonces(html, cspNonce), {
      status: shell.status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    }),
    env,
    cspNonce,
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

function resolveWorkerOrigin(url: URL, env: WorkerEnv): string {
  const configured = typeof env.CANONICAL_ORIGIN === "string"
    ? env.CANONICAL_ORIGIN.trim().replace(/\/+$/, "")
    : "";
  return safeRequestOrigin(
    url.protocol.replace(":", ""),
    url.host,
    "",
    configured,
  );
}

export default {
  /** Cron: look for brigades and vote rings without waiting for an admin. */
  async scheduled(_event: unknown, env: WorkerEnv): Promise<void> {
    const { COORDINATION_SCAN_RELEASE_APPROVED } = await import("../api-server/src/lib/label-release");
    if (!COORDINATION_SCAN_RELEASE_APPROVED || env.MAINTENANCE_MODE === "true") return;
    await ensureApiServer(env);
    const { supabase } = await import("../api-server/src/lib/supabase");
    if (!supabase.isConfigured()) return;
    const { runCoordinationScan } = await import("../api-server/src/routes/coordination");
    await runCoordinationScan();
  },

  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const isApiPath = url.pathname === "/api" || url.pathname.startsWith("/api/");

    if (isApiPath) {
      if (env.MAINTENANCE_MODE === "true" && url.pathname !== "/api/healthz") {
        return withSecurityHeaders(
          Response.json(
            { error: "Maintenance in progress." },
            { status: 503, headers: { "Cache-Control": "no-store" } },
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

    if (isPrivateBuildArtifact(url.pathname)) {
      return withSecurityHeaders(
        new Response(request.method === "HEAD" ? null : "Not Found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
          },
        }),
        env,
      );
    }

    if (request.method === "GET" || request.method === "HEAD") {
      if (url.pathname === "/sitemap.xml") {
        return sitemapResponse(resolveWorkerOrigin(url, env), env, request.method);
      }
      if (url.pathname === "/llms.txt") {
        return llmsResponse(resolveWorkerOrigin(url, env), env, request.method);
      }
      if (url.pathname === "/data-quality") {
        return dataQualityResponse(resolveWorkerOrigin(url, env), env, request.method);
      }
      if (isMissingAssetRequest(url.pathname)) {
        return withSecurityHeaders(
          new Response(request.method === "HEAD" ? null : "Not Found", {
            status: 404,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store",
            },
          }),
          env,
        );
      }
      return spaFallbackResponse(request, url, env);
    }

    return env.ASSETS.fetch(request);
  },
};

export { RateLimitCounter } from "./rate-limit-counter";
