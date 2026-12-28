#!/usr/bin/env tsx
/**
 * Cloudflare Workers Free-plan capacity and Express adapter CPU benchmark.
 *
 * Exercises two complementary layers without touching any connected database
 * or Cloudflare account:
 *   1. Direct Express compatibility adapter microbenchmark (NODE_ENV=production,
 *      WORKER_RUNTIME=cloudflare) measuring actual V8 CPU ms/request via
 *      process.cpuUsage() against the 10 ms Cloudflare Free CPU ceiling, plus
 *      exact SharedRateLimitStore.consume() calls per route tier.
 *   2. Live local Wrangler `workerd` + SQLite RateLimitCounter Durable Object
 *      concurrent HTTP benchmark measuring wall-time p50/p95/p99, DO tier
 *      headers, rate-limit 429 enforcement, and Free-plan daily headroom.
 *
 * Usage:
 *   npm run cloudflare:benchmark
 */
import { spawn } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPIRED_CLEANUP_INTERVAL_MS,
  MAX_EXPIRED_CLEANUP_BATCH,
} from "../worker/rate-limit-counter";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_VARS_PATH = path.join(ROOT, ".dev.vars");
const WRANGLER_DIR = path.join(ROOT, ".wrangler");

const FREE_LIMITS = {
  workerRequestsPerDay: 100_000,
  workerCpuMsPerInvocation: 10,
  doRequestsPerDay: 100_000,
  sqliteRowWritesPerDay: 100_000,
  sqliteRowReadsPerDay: 5_000_000,
} as const;

interface RouteSpec {
  name: string;
  method: "GET" | "POST";
  path: string;
  body?: string;
  expectedDoCalls: number;
  acceptedStatuses: number[];
}

const ROUTE_SPECS: RouteSpec[] = [
  {
    name: "healthz",
    method: "GET",
    path: "/api/healthz",
    expectedDoCalls: 0,
    acceptedStatuses: [200],
  },
  {
    name: "search_skills",
    method: "GET",
    path: "/api/v1/search/skills?q=mindspool",
    expectedDoCalls: 1,
    acceptedStatuses: [200, 503],
  },
  {
    name: "communities",
    method: "GET",
    path: "/api/communities",
    expectedDoCalls: 2,
    acceptedStatuses: [200, 404, 503],
  },
  {
    name: "feed_foryou",
    method: "GET",
    path: "/api/feed?mode=foryou",
    expectedDoCalls: 1,
    acceptedStatuses: [200, 404, 503],
  },
  {
    name: "stories_media",
    method: "POST",
    path: "/api/stories/media",
    body: JSON.stringify({}),
    expectedDoCalls: 3,
    acceptedStatuses: [401, 404, 503],
  },
];

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(3));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function runConcurrentBatch<T>(
  total: number,
  concurrency: number,
  fn: (index: number) => Promise<T>,
): Promise<T[]> {
  const results: T[] = new Array(total);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const i = cursor++;
      if (i >= total) return;
      results[i] = await fn(i);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  return results;
}

async function benchmarkExpressCpu() {
  process.env.WORKER_RUNTIME = "cloudflare";
  process.env.NODE_ENV = "production";
  process.env.TRUST_PROXY = "1";
  process.env.REDIS_URL = "";
  process.env.LOG_LEVEL = "silent";
  process.env.ANALYTICS_DISABLE_FILE_STORAGE = "true";
  process.env.ANALYTICS_DISABLE_SUPABASE = "true";
  process.env.SUPABASE_URL = "https://benchmark-placeholder.supabase.co";
  process.env.SUPABASE_PUBLISHABLE_KEY = "benchmark-publishable-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "benchmark-service-role-key";
  process.env.RATE_LIMIT_WINDOW_MS = "60000";
  process.env.RATE_LIMIT_MAX = "60";

  const rateLimit = await import("../api-server/src/lib/rate-limit");
  const namespaceCalls: string[] = [];
  rateLimit.configureSharedRateLimitStore({
    async consume(input) {
      namespaceCalls.push(input.namespace);
      return {
        count: 1,
        resetAtEpochSec: Math.ceil((Date.now() + input.windowMs) / 1000),
      };
    },
    async check() {
      return true;
    },
  });

  const { default: app } = await import("../api-server/src/app");
  let server: Server;
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
  });

  const addr = server!.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Could not bind in-process Express benchmark server.");
  }
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const iterations = 250;
    const concurrency = 10;
    const rows = [];

    for (const spec of ROUTE_SPECS) {
      // Warmup JIT and middleware paths before CPU sampling.
      await runConcurrentBatch(30, 5, async (i) => {
        const res = await fetch(`${base}${spec.path}`, {
          method: spec.method,
          headers: {
            "x-forwarded-for": `198.51.100.${(i % 200) + 1}`,
            ...(spec.body ? { "content-type": "application/json" } : {}),
          },
          body: spec.body,
        });
        await res.arrayBuffer();
      });

      namespaceCalls.length = 0;
      const cpuBefore = process.cpuUsage();
      const wallBefore = performance.now();

      const results = await runConcurrentBatch(iterations, concurrency, async (i) => {
        const started = performance.now();
        const res = await fetch(`${base}${spec.path}`, {
          method: spec.method,
          headers: {
            "x-forwarded-for": `203.0.113.${(i % 200) + 1}`,
            ...(spec.body ? { "content-type": "application/json" } : {}),
          },
          body: spec.body,
        });
        await res.arrayBuffer();
        return {
          status: res.status,
          ms: performance.now() - started,
        };
      });

      const wallMs = performance.now() - wallBefore;
      const cpuDelta = process.cpuUsage(cpuBefore);
      const totalCpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
      const cpuMsPerRequest = Number((totalCpuMs / iterations).toFixed(3));
      const doCallsPerRequest = Number((namespaceCalls.length / iterations).toFixed(2));
      const latencies = results.map((r) => r.ms).sort((a, b) => a - b);

      if (doCallsPerRequest !== spec.expectedDoCalls) {
        throw new Error(
          `Expected ${spec.expectedDoCalls} DO calls for ${spec.name}, measured ${doCallsPerRequest}`,
        );
      }

      const unexpected = results.filter((r) => !spec.acceptedStatuses.includes(r.status));
      if (unexpected.length > 0) {
        throw new Error(
          `Unexpected HTTP status on ${spec.name}: ${unexpected[0].status}`,
        );
      }

      rows.push({
        route: spec.name,
        method: spec.method,
        path: spec.path,
        requests: iterations,
        cpuMsPerRequest,
        within10MsFreeCeiling: cpuMsPerRequest < FREE_LIMITS.workerCpuMsPerInvocation,
        wallP50Ms: percentile(latencies, 50),
        wallP95Ms: percentile(latencies, 95),
        wallP99Ms: percentile(latencies, 99),
        throughputRps: Number(((iterations / wallMs) * 1000).toFixed(1)),
        doCallsPerRequest,
      });
    }

    return rows;
  } finally {
    rateLimit.configureSharedRateLimitStore(null);
    server!.closeAllConnections?.();
    await new Promise<void>((resolve, reject) =>
      server!.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

async function ensurePreparedDist(): Promise<void> {
  if (!(await exists(path.join(ROOT, "dist", "index.html"))) || !(await exists(path.join(ROOT, "dist", "server.cjs")))) {
    throw new Error("dist/index.html or dist/server.cjs missing — run `npm run build` first.");
  }

  const { prepareCloudflareAssets } = await import("./prepare-cloudflare-assets.mjs");
  await prepareCloudflareAssets({
    env: {
      ...process.env,
      VITE_LOCAL_ONLY: "false",
      VITE_API_BASE_URL: "",
      VITE_SUPABASE_URL:
        process.env.VITE_SUPABASE_URL || "https://benchmark-placeholder.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY:
        process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "benchmark-publishable-key",
    },
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/healthz`, {
        signal: AbortSignal.timeout(3_000),
      });
      await res.body?.cancel?.().catch(() => undefined);
      if (res.status === 200) return;
    } catch {
      // Wrangler still starting up.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for Wrangler dev server at ${baseUrl}`);
}

async function benchmarkWranglerWorker() {
  await ensurePreparedDist();

  const hadDevVars = await exists(DEV_VARS_PATH);
  const hadWranglerDir = await exists(WRANGLER_DIR);
  const port = 8791;
  const baseUrl = `http://127.0.0.1:${port}`;
  let wranglerLogs = "";

  if (!hadDevVars) {
    await writeFile(
      DEV_VARS_PATH,
      [
        "SUPABASE_URL=https://benchmark-placeholder.supabase.co",
        "SUPABASE_PUBLISHABLE_KEY=benchmark-publishable-key",
        "SUPABASE_SERVICE_ROLE_KEY=benchmark-service-role-key",
        "RATE_LIMIT_HASH_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "RATE_LIMIT_MAX=60",
      ].join("\n") + "\n",
      "utf8",
    );
  }

  const executable = process.platform === "win32" ? "npx.cmd" : "npx";
  const child = spawn(
    executable,
    ["--yes", "wrangler@4.175.0", "dev", "--local", "--port", String(port)],
    {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  child.stdout?.on("data", (chunk) => {
    wranglerLogs += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    wranglerLogs += String(chunk);
  });

  try {
    await waitForHealth(baseUrl);

    const workerSpecs = [
      { name: "healthz", method: "GET" as const, path: "/api/healthz", requests: 40, concurrency: 8, doCalls: 0 },
      { name: "sitemap_ssr", method: "GET" as const, path: "/sitemap.xml", requests: 40, concurrency: 8, doCalls: 0 },
      { name: "search_1do", method: "GET" as const, path: "/api/v1/search/skills?q=mindspool", requests: 30, concurrency: 6, doCalls: 1 },
      { name: "communities_2do", method: "GET" as const, path: "/api/communities", requests: 18, concurrency: 6, doCalls: 2 },
    ];

    const summary = [];
    for (const spec of workerSpecs) {
      const results = await runConcurrentBatch(spec.requests, spec.concurrency, async (i) => {
        const started = performance.now();
        const res = await fetch(`${baseUrl}${spec.path}`, {
          method: spec.method,
          headers: { "cf-connecting-ip": `198.51.100.${(i % 200) + 1}` },
        });
        await res.arrayBuffer();
        return {
          status: res.status,
          ms: performance.now() - started,
          requestId: res.headers.get("x-request-id"),
          rateLimitHeader: res.headers.get("x-ratelimit-limit"),
        };
      });

      const unexpected5xx = results.filter((r) => r.status >= 500 && r.status !== 503);
      if (unexpected5xx.length > 0) {
        throw new Error(`Unexpected 5xx on Wrangler ${spec.name}: ${unexpected5xx[0].status}`);
      }

      const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
      const statuses = results.reduce<Record<string, number>>((acc, item) => {
        acc[String(item.status)] = (acc[String(item.status)] ?? 0) + 1;
        return acc;
      }, {});

      summary.push({
        route: spec.name,
        requests: spec.requests,
        concurrency: spec.concurrency,
        statuses,
        doCallsPerRequest: spec.doCalls,
        wallP50Ms: percentile(latencies, 50),
        wallP95Ms: percentile(latencies, 95),
        wallP99Ms: percentile(latencies, 99),
      });
    }

    // Verify 3-tier media limiter enforcement (5 allowed, 6th returns 429) on local DO SQLite.
    const mediaStatuses: number[] = [];
    let mediaLimitHeader: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${baseUrl}/api/stories/media`, {
        method: "POST",
        headers: {
          "cf-connecting-ip": "203.0.113.250",
          "content-type": "application/json",
        },
        body: "{}",
      });
      await res.arrayBuffer();
      mediaStatuses.push(res.status);
      if (i === 0) mediaLimitHeader = res.headers.get("x-ratelimit-limit");
    }
    if (mediaLimitHeader !== "5" || mediaStatuses[5] !== 429) {
      throw new Error(
        `Media rate-limit DO verification failed: limit=${mediaLimitHeader}, statuses=${JSON.stringify(mediaStatuses)}`,
      );
    }

    return {
      routes: summary,
      mediaLimiterCheck: {
        limitHeader: mediaLimitHeader,
        statuses: mediaStatuses,
        enforced429OnSixth: mediaStatuses[5] === 429,
      },
    };
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n--- Wrangler output ---\n${wranglerLogs.slice(-2000)}`,
      { cause: error },
    );
  } finally {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
        resolve();
      }, 2_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    child.stdout?.destroy();
    child.stderr?.destroy();

    if (!hadDevVars) {
      await rm(DEV_VARS_PATH, { force: true });
    }
    if (!hadWranglerDir) {
      await rm(WRANGLER_DIR, { recursive: true, force: true });
    }
  }
}

function buildDailyHeadroomModel() {
  // Per DO `/consume` call:
  //   - Steady burst (within EXPIRED_CLEANUP_INTERVAL_MS): 1 SELECT + 1 INSERT/UPDATE upsert = 1 read, 1 write.
  //   - Periodic cleanup sweep (at most once every 15s per shard, max 25 expired rows):
  //     <=25 index/row reads + <=25 deletes, amortized across steady traffic.
  const maxDailyByTier = (doCallsPerReq: number) => ({
    doCallsPerRequest: doCallsPerReq,
    steadySqliteReadsPerRequest: doCallsPerReq,
    steadySqliteWritesPerRequest: doCallsPerReq,
    maxRequestsBeforeWorkerQuota: FREE_LIMITS.workerRequestsPerDay,
    maxRequestsBeforeDoAndWriteQuota:
      doCallsPerReq === 0
        ? FREE_LIMITS.workerRequestsPerDay
        : Math.floor(
            Math.min(FREE_LIMITS.doRequestsPerDay, FREE_LIMITS.sqliteRowWritesPerDay) /
              doCallsPerReq,
          ),
  });

  return {
    freeLimits: FREE_LIMITS,
    cleanupPolicy: {
      maxExpiredBatchPerSweep: MAX_EXPIRED_CLEANUP_BATCH,
      minSweepIntervalMsPerShard: EXPIRED_CLEANUP_INTERVAL_MS,
    },
    tiers: {
      healthzOrSsr: maxDailyByTier(0),
      publicRead1Do: maxDailyByTier(1),
      protectedAuthRead2Do: maxDailyByTier(2),
      binaryMediaUpload3Do: maxDailyByTier(3),
    },
  };
}

async function main() {
  const expressCpu = await benchmarkExpressCpu();
  const wranglerWorkerd = await benchmarkWranglerWorker();
  const capacityModel = buildDailyHeadroomModel();

  const report = {
    measuredAt: new Date().toISOString(),
    expressAdapterCpu: expressCpu,
    wranglerLocalWorkerd: wranglerWorkerd,
    cloudflareFreeCapacityModel: capacityModel,
  };

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
