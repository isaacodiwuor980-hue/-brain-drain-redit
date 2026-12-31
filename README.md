# MindSpool

> **Release status (29 December 2026): NOT PRODUCTION-READY.** The latest merged `main` baseline is `c738ed2` (PR #163, following PR #158 `7be3610e` / PR #160 `3dd28da` / PR #161 `0b631af`). GitHub reports `main` as the default branch. Active repository migrations total `100` (including Mutual Match `20261218120000`..`20261218150000` and `20261228111211`..`20261228111229`), and canonical `server_feature_flags` definitions total `28`. On connected Supabase projects (PostgreSQL `17.12`), Primary (`reemwkxwtchqsjjmtjuh`, `ACTIVE_HEALTHY`, `2` auth users) records `80` migration ledger entries (`84` public tables all RLS-enabled, `0` direct browser table/column grants, `0` unindexed foreign keys, vote release interlocks `false`, Auth `site_url = "https://mindspool.app"` / `mailer_autoconfirm = false`, and `100%` legacy data preserved), while `mutual_match_v1` is `true` in live Primary even though repository `CONTENT_RELEASE_GATES.mutualMatch` and `wrangler.jsonc` `SUPABASE_MUTUAL_MATCH_ENABLED` remain `false` (`27/28` other Primary flags `false`). Staging (`gscuwaoyipuujkbvdefr`, `0` auth users) holds `102` ledger records (`2` post-`2026-12-25` migrations `2026122811*` pending wake, `28/28` flags `false`, matching Auth redirect settings; currently `INACTIVE`). PR #159 integration candidate `89af5c5f56238929317e6805b80abf190b0c1704` passed all 8 exact-head CI jobs in run `52486189744`; documentation head `2f4cf15610ae07f649a8d24cc32bcb93a1cd032f` passed push CI run `52491444086` (Cloudflare dry-run and local Worker smoke included; Docker job skipped). Production acceptance still requires owner-only gates: enabling `password_hibp_enabled` and custom SMTP in Supabase Auth, owner-role `0033` `supabase_admin` default ACL hardening, primary-derived encrypted backup/restore (DB + Auth + Storage) and dev-branch `ab279bd1` (`MIGRATIONS_FAILED`) recovery, waking Staging for live signed-JWT two-account authorization tests (`test:supabase:staging-auth-smoke`), GitHub `main` branch protection rulesets and Actions secrets/vars, Cloudflare Workers secrets/`mindspool.app` DNS/TLS/capacity verification, and physical-device accessibility testing. Production deployment remains deferred; the current deployment target is Cloudflare Workers + Static Assets (Netlify is not the target). See [PROGRESS.md](PROGRESS.md), [FEED_PROGRESS_LOG.md](FEED_PROGRESS_LOG.md), [docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md](docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md), [docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md](docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md), and [NETLIFY_DEPLOYMENT_REHEARSAL.md](NETLIFY_DEPLOYMENT_REHEARSAL.md).

> A social intelligence network for exchanging ideas, asking questions, and building practical collective knowledge. Local-first PWA (IndexedDB) with Supabase Auth and a Supabase-backed application data API.

## Quick Start

```bash
# 1. Install dependencies
npm ci

# 2. Copy env config (works with zero cloud config for local-only mode)
cp .env.example .env

# 3. Development (Vite HMR + Express API on :3000)
npm run dev

# 4. Production build + start
npm run build
NODE_ENV=production npm start
# → http://localhost:3000
#
# `npm start` runs scripts/serve.js — a resilience wrapper that:
#   • auto-builds (runs `npm run build`) if dist/ is missing, so a fresh
#     clone works with just `npm install && npm start`;
#   • respawns the server on any crash (bounded restart budget so a real
#     bug surfaces instead of looping forever);
#   • forwards SIGINT/SIGTERM so a single Ctrl-C tears the whole tree down.
# Run it from a persistent terminal / process manager (pm2, systemd, Docker,
# a host platform) for a preview that survives across sessions.
```

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Start dev server with Vite HMR middleware |
| `npm run build` | Build client (`dist/`) + bundle server (`dist/server.cjs`) |
| `npm start` | Run production server (`node dist/server.cjs`) |
| `npm test` | Run the Vitest unit and integration suite |
| `npm run lint` | ESLint (0 warnings/errors) + TypeScript strict type-check |
| `npm run typecheck` | TypeScript strict type-check |
| `npm run format` / `format:check` | Prettier write / verify |
| `npm run budget` | Verify eager JS bundle stays within first-load budget |
| `npm run audit:rpc-contract` | Verify API RPC calls against repository migrations & proposals |
| `npm run audit:migration-provenance` | Verify connected Primary & Staging migration ledgers vs active SQL |
| `npm run security:audit` | Run `npm audit --audit-level=low` |
| `npm run cloudflare:check` | Build + prepare protected Cloudflare assets + Wrangler `--dry-run` |
| `npm run cloudflare:benchmark` | Measure Express CPU & local `workerd` Durable Object limiter headroom |
| `npm run backup:supabase:bundle` | Create AES-256-GCM encrypted Supabase backup bundle (direct-TCP) |
| `npm run verify:supabase:restore` | Isolated PostgreSQL restore + catalog/privilege parity acceptance |
| `npm run test:supabase:staging-auth-smoke` | Disposable two-account live Supabase Auth + PostgREST deny smoke |
| `bash scripts/deploy.sh` | Build + graceful restart (zero-downtime) |
| `bash scripts/ensure-server.sh` | Start auto-restarting server (setsid) |
| `scripts/backup-supabase.sh` | Legacy script: unsafe/unverified; do not run as a recovery plan |
| `k6 run scripts/load-test.js` | Run load test (smoke/load/stress/spike) |

## Environment Variables

See [`.env.example`](.env.example) for the full list with descriptions. Key variables:

- `PORT` — server port (default 3000)
- `NODE_ENV` — MUST be `production` for the server to serve the built bundle
- `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — cloud sync (optional; app runs local-only without)
- `SUPABASE_PUBLISHABLE_KEY` — API-side Supabase Auth user verification
- `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` — browser authentication
- `CORS_ORIGIN` — comma-separated allowed origins
- `MAINTENANCE_MODE` — `true` returns 503 on all routes except health
- `REDIS_URL` — required in production; all API instances must use the same shared Redis endpoint for atomic, distributed rate limits. Missing/unreachable Redis fails closed with 503; in-memory fallback is development-only. `/api/healthz` is liveness and `/api/ready` checks Redis plus cloud dependencies. Authentication is Supabase Auth (Google OAuth + email/password + PKCE recovery). Configure the Supabase Auth providers and redirect allow-list before enabling sign-in. Supabase Auth is the sole active application identity provider; the verified Supabase UUID is canonical.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Browser (PWA)                                          │
│  ├── React 19 + wouter + TanStack Query                 │
│  ├── IndexedDB (17 stores, local-first)                 │
│  ├── Legacy SW Cleanup (/sw-killer.js; no active SW)    │
│  └── Supabase Auth (Google OAuth + email/password)      │
└───────────────┬─────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼─────────────────────────────────────────┐
│  Express 5 Server (server.ts → dist/server.cjs)         │
│  ├── Security headers (CSP, HSTS, X-Frame-Options)      │
│  ├── Rate limiting (shared Redis in prod; memory in dev)│
│  ├── /api/* routes (Zod validation + requireAuth)       │
│  ├── SSR routes (/sitemap.xml, /llms.txt, /data-quality)│
│  └── Static dist/ serving (production)                  │
└───────┬───────────────────────┬─────────────────────────┘
        │                       │
┌───────────────────────────────────────────────────────┐
│  Supabase                                              │
│  ├── Auth (email/password, Google OAuth, PKCE)         │
│  ├── Postgres + Storage                                │
│  └── Canonical Auth UUIDs for application ownership    │
└───────────────────────────────────────────────────────┘
```

**Data flow:** IndexedDB stores guest data, drafts and other device-local records. The browser uses Supabase Auth sessions and sends Supabase access tokens to the API. The API verifies tokens through Supabase Auth and uses the returned Supabase UUID as the application identity; there is no secondary identity map or shadow-user provisioning in the active request path. Supabase Postgres/Storage hold supported cloud-backed profile and feature data. Collaborative features remain feature-gated, and not every local record syncs to the cloud. Real two-account staging and production authorization checks remain outstanding.

## Testing

```bash
npm test                    # Vitest unit and integration suite
npm run typecheck           # TypeScript strict
k6 run scripts/load-test.js # Load test
```

## Deployment

See [DEPLOYMENT.md](DEPLOYMENT.md) for the step-by-step go-live guide.

## How to keep it stable (vibecoding checklist)

Small habits that prevent 90% of the incidents this app has ever had:

- **Never bypass the gates.** `npm run typecheck && npm test && npm run build` must pass before every commit. The smoke (`scripts/feature-smoke-test.ts`) and stress (`scripts/backend-stress.mjs`) suites run against a live server after deploy.
- **Keep the first-load budget.** The eager chunk graph is ~193 KB gzip (~3.9 s on Slow 3G). New heavy libraries (Supabase Auth client, d3, charts) must stay inside lazy route chunks — check `dist/index.html` after adding a dependency; if a new big chunk appears there, fix `manualChunks` in `vite.config.ts`.
- **Server changes**: read PORT from env, never crash on a bad request (the `uncaughtException`/`unhandledRejection` handlers + the central error middleware in `api-server/src/app.ts` exist for this — don't remove them), and mount new middleware BEFORE the SPA catch-all.
- **New API routes** go in `api-server/src/routes/`, get zod validation + a rate-limit tier, and return JSON errors via the shared helpers (`api-server/src/lib/http-errors.ts`) — never leak stack traces.
- **Local-first writes** must always succeed offline: wrap cloud sync in try/catch, log ONE compact line (`…deferred: <message>`), keep the IDB copy (see `hooks/use-social.ts` pattern).
- **Never register a service worker** — stale SWs caused the historical "preview disappears / blank page" incidents. `/sw-killer.js` actively unregisters them; leave it in `index.html`.
- **Restart recipe** (dev and prod are the same shape): `npm run build`, then `node dist/server.cjs`. Verify `curl localhost:3000/api/healthz` → 200 (liveness) and `curl localhost:3000/api/ready` → 200 (readiness; requires Supabase Auth, Supabase data access and Redis) before calling it deployed.

## Operations

See [RUNBOOK.md](RUNBOOK.md) for incident response, rollback, and common failures.

## License

Private. All rights reserved.
