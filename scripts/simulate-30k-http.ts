#!/usr/bin/env tsx
/**
 * 30,000-request live HTTP simulation against the real Express API app.
 *
 * Uses NODE_ENV=development (in-memory rate limiter, zero live Supabase access,
 * zero external network calls). Tests concurrency bursts, UUID path cardinality,
 * malformed payloads, oversized bodies, injection attempts, bad tokens, CORS,
 * security headers, and memory growth.
 */
import http from "node:http";
import { performance } from "node:perf_hooks";

// Ensure dev mode & generous rate limit so route handlers are exercised.
process.env.NODE_ENV = "development";
process.env.RATE_LIMIT_MAX = "1000000";
process.env.RATE_LIMIT_WINDOW_MS = "60000";
delete process.env.REDIS_URL;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const TOTAL_REQUESTS = 30_000;
const CONCURRENCY = 60;

async function main() {
  const { default: app } = await import("../api-server/src/app");
  const { metrics } = await import("../api-server/src/lib/latency-metrics");
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY });

  function doReq(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders; ms: number }>((resolve) => {
      const start = performance.now();
      const req = http.request(
        `${base}${path}`,
        { method, headers, agent },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            if (data.length < 4096) data += chunk;
          });
          res.on("end", () => {
            resolve({ status: res.statusCode ?? 0, body: data, headers: res.headers, ms: performance.now() - start });
          });
        },
      );
      req.on("error", () => {
        resolve({ status: 0, body: "", headers: {}, ms: performance.now() - start });
      });
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  const heapBeforeMb = process.memoryUsage().heapUsed / 1024 / 1024;
  const started = performance.now();

  const statusCounts: Record<number, number> = {};
  const latencies: number[] = [];
  const unexpected500s: Array<{ route: string; status: number; body: string }> = [];
  const nonJsonErrors: Array<{ route: string; status: number; contentType: string }> = [];
  const missingCacheControl: string[] = [];

  const scenarios = (i: number): { label: string; method: string; path: string; body?: string; headers?: Record<string, string> } => {
    const bucket = i % 20;
    const uuid = `${i.toString(16).padStart(8, "0")}-e29b-41d4-a716-446655440000`;
    switch (bucket) {
      case 0:
      case 1:
      case 2:
        return { label: "healthz", method: "GET", path: "/api/healthz" };
      case 3:
      case 4:
      case 5:
        return { label: "feed-foryou", method: "GET", path: "/api/feed?mode=foryou&limit=10" };
      case 6:
        return { label: "feed-following", method: "GET", path: "/api/feed?mode=following&limit=10" };
      case 7:
        return { label: "feed-bad-cursor", method: "GET", path: "/api/feed?mode=foryou&cursor=not-json&limit=-5" };
      case 8:
        return { label: "feed-injection", method: "GET", path: `/api/feed?topic=${encodeURIComponent("'; DROP TABLE posts; --")}` };
      case 9:
        return { label: "topics", method: "GET", path: "/api/topics" };
      case 10:
        return { label: "brain-uuid-read", method: "GET", path: `/api/brains/${uuid}` };
      case 11:
        return { label: "skills-search", method: "GET", path: `/api/v1/search/skills?q=${encodeURIComponent("test_%*<script>")}&limit=10` };
      case 12:
        return { label: "discover-users", method: "GET", path: `/api/discover/search-users?q=user${i % 50}` };
      case 13:
        return { label: "post-malformed-json", method: "POST", path: "/api/posts", body: '{"broken":', headers: { "Content-Type": "application/json" } };
      case 14:
        return { label: "post-unauth", method: "POST", path: "/api/posts", body: JSON.stringify({ content: "hi" }), headers: { "Content-Type": "application/json" } };
      case 15:
        return { label: "skill-bad-token", method: "PUT", path: "/api/v1/skills", body: JSON.stringify({ id: "x", title: "x" }), headers: { "Content-Type": "application/json", Authorization: "Bearer not.a.jwt" } };
      case 16:
        return { label: "events-bad", method: "POST", path: "/api/events", body: JSON.stringify({ bad: true }), headers: { "Content-Type": "application/json" } };
      case 17:
        return { label: "unknown-route", method: "GET", path: `/api/nonexistent-${i % 100}` };
      case 18:
        return { label: "csp-report", method: "POST", path: "/api/csp-report", body: JSON.stringify({ "csp-report": { "blocked-uri": "inline" } }), headers: { "Content-Type": "application/csp-report" } };
      default:
        return { label: "habits-list", method: "GET", path: "/api/v1/habits" };
    }
  };

  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= TOTAL_REQUESTS) break;
      const sc = scenarios(i);
      const res = await doReq(sc.method, sc.path, sc.body, sc.headers);
      statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;
      latencies.push(res.ms);

      if (res.status === 500 || res.status === 0) {
        if (unexpected500s.length < 10) unexpected500s.push({ route: sc.label, status: res.status, body: res.body.slice(0, 200) });
      }
      if (res.status >= 400 && !String(res.headers["content-type"] || "").includes("application/json")) {
        if (nonJsonErrors.length < 10) nonJsonErrors.push({ route: sc.label, status: res.status, contentType: String(res.headers["content-type"] || "") });
      }
      if (sc.path.startsWith("/api/") && sc.label !== "healthz" && !String(res.headers["cache-control"] || "").includes("no-store")) {
        if (missingCacheControl.length < 10) missingCacheControl.push(`${sc.label} (${res.status}): ${res.headers["cache-control"]}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const elapsedMs = performance.now() - started;
  const heapAfterMb = process.memoryUsage().heapUsed / 1024 / 1024;
  const snap = metrics.snapshot();
  const routeKeys = Object.keys(snap.routes);
  const sorted = [...latencies].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;

  // Test oversized body (>1mb)
  const bigRes = await doReq("POST", "/api/events", JSON.stringify({ data: "x".repeat(2_000_000) }), { "Content-Type": "application/json" });
  // Test bad content encoding
  const encRes = await doReq("POST", "/api/events", "abc", { "Content-Type": "application/json", "Content-Encoding": "bogus-enc" });
  // Test invalid URL percent encoding
  const badUrlRes = await doReq("GET", "/api/feed?q=%E0%A4%A");
  // Test CORS with disallowed origin
  const corsRes = await doReq("GET", "/api/healthz", undefined, { Origin: "https://evil.attacker.example" });
  // Test malformed Content-Length / prototype JSON payload
  const protoRes = await doReq("POST", "/api/posts", '{"__proto__":{"polluted":true},"content":"hi"}', { "Content-Type": "application/json" });

  agent.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  console.log(JSON.stringify({
    totalRequests: TOTAL_REQUESTS,
    concurrency: CONCURRENCY,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    rps: Number((TOTAL_REQUESTS / (elapsedMs / 1000)).toFixed(1)),
    latencyMs: {
      p50: Number(pct(50).toFixed(2)),
      p95: Number(pct(95).toFixed(2)),
      p99: Number(pct(99).toFixed(2)),
      max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    },
    statusCounts,
    unexpected500s,
    nonJsonErrors,
    missingCacheControl,
    heapBeforeMb: Number(heapBeforeMb.toFixed(1)),
    heapAfterMb: Number(heapAfterMb.toFixed(1)),
    heapDeltaMb: Number((heapAfterMb - heapBeforeMb).toFixed(1)),
    metricsRouteCardinality: routeKeys.length,
    sampleMetricsRoutes: routeKeys.filter((k) => k.includes("/api/brains/")).slice(0, 5),
    edgeChecks: {
      oversizedStatus: bigRes.status,
      badEncodingStatus: encRes.status,
      badUrlEncodingStatus: badUrlRes.status,
      corsAllowedHeaderOnEvilOrigin: corsRes.headers["access-control-allow-origin"] ?? null,
      protoPayloadStatus: protoRes.status,
      protoPolluted: ({} as Record<string, unknown>).polluted === true,
    },
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
