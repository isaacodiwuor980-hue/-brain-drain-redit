import express, { type Express } from "express";
import cors from "cors";
import { createRequire } from "node:module";
import type {} from "pino-http";
import router from "./routes/index";
import { logger } from "./lib/logger";
import { config } from "./lib/config";
import { createInMemoryLimiter, createRateLimiter, type RateLimiter } from "./lib/rate-limit";
import { logWorkerRequestCompletion, requestLogHooks } from "./lib/request-logging";
import { metrics, routeLabel } from "./lib/latency-metrics";

const app: Express = express();
const isCloudflareWorker = process.env.WORKER_RUNTIME === "cloudflare";

function loadPinoHttpMiddleware(): typeof import("pino-http").default | null {
  if (isCloudflareWorker) return null;

  const runtimeRequire = createRequire(`${process.cwd()}/package.json`);
  const loaded: unknown = runtimeRequire("pino-http");

  if (typeof loaded === "function") {
    return loaded as typeof import("pino-http").default;
  }
  if (
    loaded &&
    typeof loaded === "object" &&
    "default" in loaded &&
    typeof loaded.default === "function"
  ) {
    return loaded.default as typeof import("pino-http").default;
  }

  throw new Error("pino-http did not export a middleware factory.");
}

const pinoHttpMiddleware = loadPinoHttpMiddleware();

// S-1 fix: configure `trust proxy` so req.ip reflects the real client IP
// (validated from X-Forwarded-For) instead of the proxy's IP. This is what
// the rate limiter keys on. Default "false" = direct mode (req.ip =
// socket.remoteAddress, not spoofable). Set TRUST_PROXY=1 (or the number of
// trusted proxy hops) when deploying behind a reverse proxy.
// Express accepts: boolean, number (hop count), comma-separated CIDRs,
// "loopback", "linklocal", "uniquelocal". We parse the env string into the
// right type.
const tpRaw = config.trustProxy;
if (/^\d+$/.test(tpRaw)) {
  app.set("trust proxy", Number(tpRaw));
} else if (tpRaw === "true" || tpRaw === "false") {
  app.set("trust proxy", tpRaw === "true");
} else if (tpRaw) {
  app.set("trust proxy", tpRaw);
}

// API responses are not embeddable documents. The production site server
// installs the full document Content-Security-Policy before mounting this API
// app. Preserve that policy: replacing it with a frame-ancestors-only policy
// here would silently block Supabase Auth PKCE redirect flow on the SPA routes
// that fall through the API app to the static-file handler. When this API app
// is mounted by itself, retain a restrictive fallback framing policy.
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!res.hasHeader("Content-Security-Policy")) {
    res.setHeader("Content-Security-Policy", `frame-ancestors ${config.frameAncestors.join(" ")};`);
  }
  if (config.nodeEnv === "production") {
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  } else {
    res.removeHeader("X-Frame-Options");
    res.removeHeader("Strict-Transport-Security");
  }
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.removeHeader("X-Powered-By");
  next();
});

if (pinoHttpMiddleware) {
  app.use(
    pinoHttpMiddleware({
      logger,
      // L-1: deliberate fail-closed 503 contracts log at warn without a
      // synthetic stack; genuine 5xx and thrown errors stay error-level.
      ...requestLogHooks,
      // PERF (20k-user scale): health probes are executed every few seconds by
      // the load balancer, and a 200 on /api/healthz carries no diagnostic
      // value. Logging them flooded stdout — and synchronous log writes are a
      // top cause of event-loop stalls under load. Drop successful probes and
      // keep failures (they matter for alerting).
      autoLogging: {
        ignore: (req) =>
          (req.url?.startsWith("/api/healthz") || req.url?.startsWith("/api/ready")) === true,
      },
      serializers: {
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: req.url?.split("?")[0],
          };
        },
        res(res) {
          return {
            statusCode: res.statusCode,
          };
        },
      },
    }),
  );
} else {
  // pino-http reads pino.symbols from its Node export at module evaluation.
  // Cloudflare resolves Pino to its browser-compatible export, which does not
  // expose those internals. Preserve the request logging contract without
  // loading pino-http in the Worker runtime.
  app.use((req, res, next) => {
    const requestId = globalThis.crypto.randomUUID();
    const requestLogger = logger.child({ requestId });

    req.id = requestId;
    req.log = requestLogger;
    res.setHeader("X-Request-Id", requestId);

    const startedAt = Date.now();
    res.once("finish", () => {
      if (req.path === "/api/healthz" || req.path === "/api/ready") return;

      logWorkerRequestCompletion(requestLogger, {
        requestId,
        method: req.method,
        url: req.path,
        statusCode: res.statusCode,
        responseTimeMs: Date.now() - startedAt,
      });
    });

    next();
  });
}

// E2: per-route latency/outcome aggregation (p50/p95/p99, bounded rings,
// identity-free — see lib/latency-metrics.ts). This instrumentation adds no
// cache to the feed path and no per-user history (E2 guardrails).
// Collapse unmatched 404 paths and prefer matched Express route templates so
// arbitrary scanner URLs cannot inflate in-memory telemetry maps.
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const matchedPath = typeof req.route?.path === "string"
      ? `${req.baseUrl || ""}${req.route.path}`
      : null;
    const rawTarget = matchedPath
      ?? (res.statusCode === 404 ? "/:unmatched" : req.originalUrl || req.url || "");
    metrics.recordRoute(routeLabel(req.method, rawTarget), ms, res.statusCode < 500);
  });
  next();
});

const allowedOrigins = config.corsOrigins;

/**
 * Match an origin against the allowed list. Supports exact match and
 * wildcard prefixes (e.g. "https://*.space-z.ai" matches any subdomain).
 */
function originAllowed(origin: string): boolean {
  for (const pattern of allowedOrigins) {
    if (pattern === origin) return true;
    // Wildcard: "https://*.example.com" matches "https://anything.example.com"
    if (pattern.includes("*.")) {
      // Build a regex: escape ALL regex metacharacters (including *), then
      // replace the escaped "\*\." with "[a-zA-Z0-9.-]+\.".
      const escaped = pattern.replace(/[.+?^${}()|[\]\\*]/g, "\\$&");
      const re = "^" + escaped.replace(/\\\*\\\./g, "[a-zA-Z0-9.-]+\\.") + "$";
      if (new RegExp(re).test(origin)) return true;
    }
  }
  return false;
}

/**
 * PERF — header hygiene for compression + shared caching.
 *
 * 1. Drop Express's `X-Powered-By` and add `Vary: Accept-Encoding` before
 *    compression runs, so compressed and identity responses can never be
 *    mixed up by an intermediate cache.
 * 2. `X-Feed-Cache` (HIT/STALE/MISS) is a debugging signal, not a
 *    client-facing contract: calling `res.set()` appends to Vary, and a
 *    response that *isn't* compressed must not vary on that header — that is
 *    a real CDN cache-fragmentation bug (two entries for the same URL). We
 *    strip it from Vary for non-GET responses.
 */
app.use((_req, res, next) => {
  res.setHeader("Vary", "Accept-Encoding");
  next();
});

app.use(
  cors({
    origin(origin, callback) {
      // Same-origin / non-browser requests have no Origin header — allow.
      if (!origin) {
        callback(null, true);
        return;
      }
      // If the operator has not configured any allowed origins, default-deny
      // cross-origin browser requests.
      if (allowedOrigins.length === 0) {
        // callback(null, false) silently rejects (no CORS headers set,
        // browser blocks the request). callback(new Error(...)) would
        // trigger Express's error handler and return HTTP 500, which
        // leaks that the origin was rejected.
        callback(null, false);
        return;
      }
      if (originAllowed(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  }),
);

// B3 (stale-cache fix): without an explicit Cache-Control, browsers may
// heuristic-cache API GETs and serve them WITHOUT contacting the server —
// observed live: a personalized /api/feed?mode=following response was served
// from the HTTP cache even after the underlying data changed. API payloads
// (and error responses such as malformed JSON 400s) are personalized and
// fast-changing; apply no-store BEFORE body parsers so every /api response
// receives it.
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// Cap request bodies to prevent abuse.
//
// verify callback: reject non-JSON content types up front so a malformed
// payload can never reach a route handler half-parsed.
app.use(express.json({ limit: config.bodyLimit, strict: true }));
app.use(express.urlencoded({ extended: true, limit: config.bodyLimit }));

/**
 * MALFORMED-PAYLOAD SHIELD.
 *
 * Express surfaces body-parser failures (bad JSON, wrong charset, payload too
 * large) through the error pipeline. At 20k users a single malformed client
 * looping `POST /api/posts` with truncated JSON produced a stream of 500s and
 * noisy stack traces. This maps every body-parser error to a deterministic
 * 4xx JSON response BEFORE it can reach the generic 500 handler.
 */
app.use(
  (
    err: { type?: string; status?: number; statusCode?: number; message?: string } | null,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    const type = err?.type;
    if (!type) return next(err);
    if (req.path === "/api" || req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
    }
    if (type === "entity.parse.failed") {
      res.status(400).json({ error: "Malformed JSON body." });
      return;
    }
    if (type === "entity.too.large") {
      res.status(413).json({ error: "Payload too large." });
      return;
    }
    if (type === "encoding.unsupported" || type === "charset.unsupported") {
      res.status(415).json({ error: "Unsupported content encoding." });
      return;
    }
    return next(err);
  },
);

// Binary media writes have a separate, tighter shared budget. This prevents
// the larger general auth allowance from becoming an upload bandwidth budget.
const mediaUploadLimiter = createRateLimiter({
  namespace: "media",
  windowMs: config.rateLimit.windowMs,
  max: Math.max(2, Math.round(config.rateLimit.max / 12)),
});

// A stricter limiter for ingest/error endpoints, a more lenient one for reads.
const writeLimiter = createRateLimiter({
  namespace: "write",
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
});
const readLimiter = createRateLimiter({
  namespace: "read",
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max * 5,
});

// Write-tier limiter: cheap rejects for expensive/abusable endpoints.
app.use("/api/events", writeLimiter);
app.use("/api/client-errors", writeLimiter);

/**
 * AUTH TIER — tighter budget than reads, separate from writes.
 *
 * Why a third tier: at 20k concurrent users the expensive paths are the ones
 * that verify a Supabase Auth access token (a network round trip) or hit
 * PostgREST with a write. Letting those share the read budget meant a burst
 * of writes could exhaust the allowance for anonymous feed browsing and make
 * the whole product look down. Writes now have their own (smaller) budget, so
 * read traffic degrades independently.
 */
const authLimiter = createRateLimiter({
  namespace: "auth",
  windowMs: config.rateLimit.windowMs,
  // Writes are ~1/5th of a typical session; give them a proportional slice
  // but never less than 10/min (a human editing a brain legitimately).
  max: Math.max(10, Math.round(config.rateLimit.max / 3)),
});
app.use("/api/posts", authLimiter);
app.use("/api/brains", authLimiter);
app.use("/api/moderation", authLimiter);
app.use("/api/expertise", authLimiter);
app.use("/api/feed-privacy", authLimiter);

// New shared-data and account-state routes perform Supabase access-token verification
// and/or server-side Supabase writes. Keep them on the stricter auth budget
// instead of allowing them to consume the general public-read allowance.
app.use([
  "/api/feed/snapshots",
  "/api/comments",
  "/api/conversations",
  "/api/me/profile-image",
  "/api/me/blocks",
  "/api/me/export",
  "/api/saved-posts",
  "/api/moderation",
  "/api/stories",
  "/api/communities",
  "/api/v1/habits",
  "/api/onboarding",
  "/api/matches",
  "/api/xp",
  "/api/phone",
  "/api/profiles",
  "/api/notifications/circle",
], authLimiter);

// CSP violation telemetry (M-2/E7) must keep working exactly when the app is
// degraded — it is the evidence loop for the report-only → enforce decision,
// and it never touches user data or identity (32kb body cap, summarized
// logging, no persistence). Give it an independent small in-memory budget so
// observability is never blind when Redis is absent, while staying bounded.
// Every other /api route keeps the fail-closed limiter below (deep-debug
// 2026-12-18: valid reports were silently 503'd in prod-no-Redis).
const cspReportLimiter = createInMemoryLimiter({
  windowMs: config.rateLimit.windowMs,
  max: 60,
});
app.use("/api/csp-report", cspReportLimiter);

// Feed responses can include the current viewer's reaction state. Keep the
// API-wide no-store policy even in private browser caches across account
// switching; server-side caching separately personalizes each response.
const readLimiterExceptTelemetry: RateLimiter = (req, res, next) => {
  // Mount-relative path here is "/csp-report" — it already got its own
  // bounded budget above; never fail telemetry closed twice.
  if (req.path === "/csp-report") return next();
  return readLimiter(req, res, next);
};
app.use("/api", readLimiterExceptTelemetry);

// Sensitive account and workflow endpoints receive the shared auth-tier
// budget. Register only the protected methods so public catalogue/search
// reads retain the normal public-read allowance.
// Public For You feed stays on the read budget; authenticated Following
// reads share the protected workflow budget because they query a user graph.
app.get("/api/feed", (req, res, next) => {
  if (req.query.mode !== "following") return next();
  authLimiter(req, res, next);
});

app.get("/api/me", authLimiter);
app.delete("/api/me", authLimiter);
app.get("/api/me/profile", authLimiter);
app.patch("/api/me/profile", authLimiter);
app.post("/api/topics", authLimiter);
app.post("/api/topics/follow", authLimiter);
app.get("/api/discover/by-topics", authLimiter);
app.get("/api/discover/follower-count", authLimiter);
app.get("/api/discover/following", authLimiter);
// Public people search scans profiles via PostgREST; keep it on the tighter budget.
app.get("/api/discover/search-users", authLimiter);
app.post("/api/discover/follow", authLimiter);
app.post("/api/experts", authLimiter);
app.get("/api/experts/me", authLimiter);
app.post("/api/experts/:id/submit", authLimiter);
app.post("/api/experts/:id/verify", authLimiter);
app.post("/api/mentors", authLimiter);
app.get("/api/mentors/me/mentee", authLimiter);
app.get("/api/mentors/me/mentor", authLimiter);
app.post("/api/mentors/:id/accept", authLimiter);
app.post("/api/mentors/:id/start", authLimiter);
app.post("/api/mentors/:id/complete", authLimiter);
app.post("/api/mentors/:id/decline", authLimiter);
app.post("/api/mentors/:id/cancel", authLimiter);
app.post("/api/recall", authLimiter);
app.get("/api/recall/due", authLimiter);
app.get("/api/recall/history", authLimiter);
app.post("/api/personality/submit", authLimiter);
app.get("/api/personality", authLimiter);
app.put("/api/v1/skills", authLimiter);
app.delete("/api/v1/skills/:id", authLimiter);

// Run the tighter binary-media budget after the broad read limiter so the
// returned rate-limit headers describe the effective upload budget.
app.post("/api/me/profile-image/:kind", mediaUploadLimiter);
app.post("/api/stories/media", mediaUploadLimiter);
app.use("/api", router);

// API misses are JSON. An unknown /api path must never fall through to a
// static SPA document or Express's default HTML 404 page.
app.use("/api", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(404).json({ error: "API route not found", code: "API_ROUTE_NOT_FOUND" });
});

// Centralized error handler (body size limits, CORS rejections, etc.).
app.use(
  (
    err: { status?: number; statusCode?: number; type?: string; message?: string } | null | undefined,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (res.headersSent) return;
    if (req.path === "/api" || req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
    }

    const status =
      err?.status ||
      err?.statusCode ||
      (err?.type === "entity.too.large" ? 413 : undefined) ||
      (err?.type === "entity.parse.failed" ? 400 : undefined);

    if (status && status < 500) {
      res.status(status).json({
        error:
          status === 413
            ? "Payload too large."
            : status === 400
              ? "Invalid request."
              : err?.message || "Bad request.",
      });
      return;
    }

    logger.error({ err }, "Request error");
    res.status(500).json({ error: "Internal server error" });
  },
);

app.disable("x-powered-by");

export default app;
