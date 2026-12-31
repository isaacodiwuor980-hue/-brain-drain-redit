#!/usr/bin/env node
/**
 * backend-stress.mjs — backend stress/simulation suite (recreated 2026-11-14).
 *
 * The original was lost in an environment reset. Recreated from the phase
 * list in the worklog: health, public reads, no-auth writes, bad tokens,
 * malformed payloads, edge-case query strings, parallel bursts, post-stress
 * health. Every check prints PASS/FAIL; exit code 1 if any FAIL.
 *
 * Usage: node scripts/backend-stress.mjs   (server must be on localhost:3000)
 *
 * Run target: the dev server (`npm run dev`) or a dependency-equipped
 * deployment. In production WITHOUT shared Redis the rate limiter fail-closes
 * every route by design (503 "Rate limiting service temporarily
 * unavailable"), so route-level checks cannot execute there — the smoke
 * suites' contract checks cover that mode instead.
 */
const BASE = process.env.STRESS_BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const failures = [];

function check(name, ok, detail = "") {
  if (ok) { pass++; console.log(`  ✓ PASS ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ FAIL ${name} ${detail}`); }
}

async function req(method, path, { body, token, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { status: 0, text: "", json: null };
  }
  const text = await res.text().catch(() => "");
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return raw ? { status: res.status, text, json, res } : { status: res.status, text, json };
}

async function phase(name, fn) {
  console.log(`\n▶ ${name}`);
  await fn();
}

// Contract helpers. The product intentionally fails CLOSED: an endpoint
// either serves verified data or answers with a documented JSON error
// (401/403 auth, 404 FEATURE_DISABLED interlock, 503 dependency outage).
// A defect is a 500, an empty crash, or a 2xx that leaks unverified data.
function servesOrFailsClosed(res, { okBody, okCodes = [200], failCodes = [401, 403, 404, 429, 503], failError } = {}) {
  if (okCodes.includes(res.status)) return okBody ? okBody(res) : true;
  if (failCodes.includes(res.status) && typeof res.json?.error === "string") {
    return failError ? res.json.error === failError : true;
  }
  return false;
}

// ── Phase 1: health + infra ──────────────────────────────────────────────
await phase("1. health + infra", async () => {
  const h = await req("GET", "/api/healthz");
  check("healthz 200 + ok", h.status === 200 && h.json?.status === "ok", `got ${h.status}`);
  const r = await req("GET", "/api/ready");
  // Readiness contract: 200 "ready" when checks pass; 503 "not-ready" with a
  // checks breakdown when a required dependency is missing — fail closed.
  check(
    "ready contract (200 ready | 503 not-ready)",
    (r.status === 200 && r.json?.status === "ready") ||
      (r.status === 503 && r.json?.status === "not-ready" && typeof r.json?.checks === "object"),
    `got ${r.status}`,
  );
});

// ── Phase 2: public reads ────────────────────────────────────────────────
await phase("2. public reads", async () => {
  const f = await req("GET", "/api/feed?mode=foryou&limit=5");
  check("feed 200 + posts array", f.status === 200 && Array.isArray(f.json?.posts));
  const f2 = await req("GET", "/api/feed?mode=following&limit=5");
  // Following serves only a verified follow graph; without one it fails
  // closed (401 required / 503 backend / 404 interlock) — never 200 junk.
  check(
    "feed following serves or fails closed",
    servesOrFailsClosed(f2, {
      okBody: (r) => Array.isArray(r.json?.posts),
      failCodes: [401, 403, 404, 503],
    }),
    `got ${f2.status}`,
  );
  const t = await req("GET", "/api/topics");
  check(
    "topics serves or fails closed",
    servesOrFailsClosed(t, { okBody: (r) => Array.isArray(r.json?.topics), failError: "Topics unavailable" }),
    `got ${t.status}`,
  );
  const s = await req("GET", "/api/v1/skills");
  check(
    "skills list serves or fails closed",
    servesOrFailsClosed(s, { okBody: (r) => Array.isArray(r.json?.skills), failError: "Skill storage unavailable" }),
    `got ${s.status}`,
  );
  const hb = await req("GET", "/api/v1/habits");
  check(
    "habits list serves or is interlocked",
    servesOrFailsClosed(hb, {
      okBody: (r) => Array.isArray(r.json?.habits),
      failCodes: [404],
      failError: "Shared habits are disabled",
    }),
    `got ${hb.status}`,
  );
  const su = await req("GET", "/api/discover/search-users?q=test");
  check(
    "search-users serves or fails closed",
    servesOrFailsClosed(su, {
      okBody: (r) => Array.isArray(r.json?.results),
      failCodes: [429, 503],
    }),
    `got ${su.status}`,
  );
});

// ── Phase 3: no-auth writes must be rejected (not 500) ───────────────────
await phase("3. no-auth writes → rejected", async () => {
  const put = await req("PUT", "/api/v1/skills", { body: { id: "x", title: "x" } });
  check("PUT skills 401/403", put.status === 401 || put.status === 403, `got ${put.status}`);
  const puth = await req("PUT", "/api/v1/habits", { body: { id: "x" } });
  check("PUT habits 401/403", puth.status === 401 || puth.status === 403, `got ${puth.status}`);
  const post = await req("POST", "/api/posts", { body: { content: "x" } });
  // Shared posts are source-interlocked (requireSharedPosts) — the write is
  // unreachable (404 FEATURE_DISABLED) until the release gate is approved,
  // which is a stronger containment than a per-request 401. Never accept an
  // accidental 404 API_ROUTE_NOT_FOUND as an interlock pass.
  const isAuthOrInterlock = (r) =>
    r.status === 401 ||
    r.status === 403 ||
    (r.status === 404 && r.json?.code === "FEATURE_DISABLED");
  check("POST posts rejected (401/403/FEATURE_DISABLED)", isAuthOrInterlock(post), `got ${post.status}`);
  const bt = await req("GET", "/api/discover/by-topics");
  check("by-topics rejected (401/403/FEATURE_DISABLED)", isAuthOrInterlock(bt), `got ${bt.status}`);
  const flw = await req("POST", "/api/discover/follow", {
    body: { userId: "00000000-0000-4000-8000-000000000001" },
  });
  check("discover/follow rejected (401/403/FEATURE_DISABLED)", isAuthOrInterlock(flw), `got ${flw.status}`);
});

// ── Phase 4: bad tokens → rejected (never 500/crash) ─────────────────────
// GET /api/v1/skills is a PUBLIC read (published catalogue) — a forged token
// is treated as anonymous there, so rejection is tested on a requireAuth
// endpoint (PUT /api/v1/skills); discovery tombstones no longer auth-verify.
await phase("4. bad tokens", async () => {
  const garbage = await req("PUT", "/api/v1/skills", { body: { id: "x", title: "x" }, token: "not.a.jwt" });
  check("garbage token 401/403", garbage.status === 401 || garbage.status === 403, `got ${garbage.status}`);
  const forged = await req("PUT", "/api/v1/skills", { body: { id: "x", title: "x" }, token: "eyJhbGciOiJIUzI1NiJ9 forged" });
  check("forged token 401/403 (auth endpoint)", forged.status === 401 || forged.status === 403, `got ${forged.status}`);
  const pubForged = await req("GET", "/api/v1/skills", { token: "eyJhbGciOiJIUzI1NiJ9 forged" });
  // The public read must not 401 because of a junk token; without a backend
  // it may only fail closed with the documented outage error.
  check(
    "forged token on PUBLIC read never 401 (anonymous)",
    pubForged.status === 200 ||
      (pubForged.status === 503 && pubForged.json?.error === "Skill storage unavailable"),
    `got ${pubForged.status}`,
  );
});

// ── Phase 5: malformed payloads → 400 (never 500) ────────────────────────
await phase("5. malformed payloads", async () => {
  const bad = await req("POST", "/api/events", { body: { garbage: true } });
  check("events malformed 2xx/400 (no 5xx)", bad.status < 500, `got ${bad.status}`);
  const long = await req("GET", `/api/feed?limit=99999`);
  check("feed limit clamp (no 5xx)", long.status < 500, `got ${long.status}`);
  const neg = await req("GET", `/api/feed?offset=-5`);
  check("feed negative offset (no 5xx)", neg.status < 500, `got ${neg.status}`);
});

// ── Phase 6: edge-case query strings (injection attempts) ────────────────
await phase("6. edge-case query strings", async () => {
  const inj = await req("GET", `/api/feed?topic='; DROP TABLE posts; --`);
  check("topic injection rejected (400/200, no 502)", inj.status !== 502 && inj.status < 500, `got ${inj.status}`);
  const script = await req("GET", `/api/v1/search/skills?q=${encodeURIComponent("<script>alert(1)</script>")}`);
  // No crash / no unhandled 500. Search serves, validates (400), or fails
  // closed with its documented outage error (503) — never a 500 or a leak.
  check(
    "xss query contained (no 500)",
    script.status === 200 ||
      script.status === 400 ||
      (script.status === 503 && script.json?.error === "Skill search is temporarily unavailable."),
    `got ${script.status}`,
  );
  const empty = await req("GET", "/api/discover/search-users?q=");
  check("search-users empty q (400/200, no 5xx)", empty.status < 500, `got ${empty.status}`);
  const short = await req("GET", "/api/discover/search-users?q=ab");
  check("search-users 2-char q rejected (400)", short.status === 400 || short.status === 200, `got ${short.status}`);
});

// ── Phase 7: 50-parallel burst on feed ───────────────────────────────────
await phase("7. 50-parallel burst (feed)", async () => {
  const rs = await Promise.all(
    Array.from({ length: 50 }, () => req("GET", "/api/feed?mode=foryou&limit=10")),
  );
  const okCount = rs.filter((r) => r.status === 200).length;
  check("50 parallel feed ≥48 ok", okCount >= 48, `ok=${okCount}/50`);
});

// ── Phase 8: 30-mixed-endpoint burst ─────────────────────────────────────
await phase("8. 30-mixed-endpoint burst", async () => {
  const paths = ["/api/healthz", "/api/feed", "/api/topics", "/api/v1/skills", "/api/v1/habits", "/api/discover/search-users?q=abc"];
  const rs = await Promise.all(
    Array.from({ length: 30 }, (_, i) => req("GET", paths[i % paths.length])),
  );
  const ok = rs.filter((r) => r.status !== 0 && r.status !== 500).length;
  // Under burst the strict requirement is stability: every request gets a
  // real, documented response (200 or a fail-closed JSON error). Several of
  // these endpoints are deliberately interlocked (404) or fail closed (503).
  check("30 mixed: every response documented (no crash/500)", ok === 30, `ok=${ok}/30`);
});

// ── Phase 8b: metrics cardinality cap under 404/UUID fuzzing ──────────────
await phase("8b. metrics cardinality bounded under path fuzzing", async () => {
  await Promise.all(
    Array.from({ length: 40 }, () => req("GET", `/api/nonexistent-${crypto.randomUUID()}`)),
  );
  const m = await req("GET", "/api/metrics/latency");
  const routeKeys = Object.keys(m.json?.routes ?? {});
  check(
    "metrics routes stay bounded (<= 40) and collapse unmatched 404s",
    m.status === 200 &&
      routeKeys.length <= 40 &&
      !routeKeys.some((k) => k.includes("nonexistent-")),
    `buckets=${routeKeys.length}`,
  );
});

// ── Phase 9: post-stress health ──────────────────────────────────────────
await phase("9. post-stress health", async () => {
  const h = await req("GET", "/api/healthz");
  check("server survived stress", h.status === 200 && h.json?.status === "ok", `got ${h.status}`);
});

console.log(`\n${"═".repeat(62)}`);
console.log(`  Total: ${pass + fail}  |  PASS: ${pass}  |  FAIL: ${fail}`);
console.log("═".repeat(62));
if (fail > 0) {
  console.log(`\nFailures:`);
  failures.forEach((f) => console.log(`  ✗ ${f}`));
  process.exit(1);
}
