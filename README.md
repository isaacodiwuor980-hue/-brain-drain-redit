> **Release status (22 December 2026): NOT PRODUCTION-READY.** The active working branch is `work/circle-invitations-v1`, based on `arena/10f21561-brain-drain-redit`. The invitation/Cloudflare checkpoint `f6137796aff108d567222964aeb259b6d0886a19` passed all seven exact-head pull-request CI jobs, including lint, typecheck, unit/integration, dependency audit, production build, browser E2E, PostgreSQL concurrency, encrypted database backup/restore and Docker runtime. Subsequent Circle Events work is in progress and has not yet passed CI. Cloudflare Workers + Static Assets is the sole deployment target; the Netlify site config, Function adapter and CI packaging path have been retired. No production Cloudflare deployment, DNS change, production secret mutation or connected Supabase migration has been performed.

The connected primary and staging Supabase projects remain ACTIVE_HEALTHY, but their migration ledgers are materially different (37 primary records versus 83 staging records; latest recorded versions `20261215143459` and `20261215135240`). Primary still reports leaked-password protection disabled, 17 RLS-without-policy informational findings and 22 unindexed foreign keys; staging reports 49 RLS-without-policy informational findings and 24 unindexed foreign keys. These require grant-aware review, not blanket RLS policies or index deletion. Production acceptance still requires canonical migration reconciliation, complete database/Auth/Storage backup and isolated restore, signed-JWT two-account authorization tests, Supabase Auth security acceptance, Circle content/privacy acceptance, and a real Cloudflare preview profile proving the 10 ms Free-plan CPU budget and Durable Object quotas. The Cloudflare Free plan is not considered production-accepted until those measurements pass. See [PROGRESS.md](PROGRESS.md), [Cloudflare production execution plan](docs/CLOUDFLARE_PRODUCTION_EXECUTION_PLAN_2026-12-22.md), [Cloudflare runtime](docs/CLOUDFLARE_RUNTIME.md), and [Circle Events release gates](docs/CIRCLE_EVENTS_RELEASE_GATES.md).

> **Release status (22 December 2026): NOT PRODUCTION-READY.** The latest fully tested Arena code baseline (before the release-status documentation-only commits) is `a23d9237baeee7f601aa5781802afcc37d7b52c2`. Its successful push CI run passed lint, typecheck, unit/integration tests, dependency audit, production build, browser E2E, PostgreSQL TSRG and comment-vote concurrency, and encrypted disposable backup/restore; Docker runtime was skipped in that run. Circle governance PR #141 extends that baseline. Its earlier exact-head CI passed all six jobs, including Docker; after a fresh staging advisor read exposed two additional foreign-key gaps, the proposal and PGlite replay test were expanded from 22 to 24. Both push and pull-request CI runs on the updated PR head passed, including all six jobs on the pull-request workflow. The PR remains draft pending connected-service acceptance. GitHub reports `main` as the default branch; Arena and `main` have diverged in both directions and must be reconciled before integration. The connected project inventory identifies `BRAIN DRAIN REDIT` (primary, `reemwkxwtchqsjjmtjuh`) and `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) as ACTIVE_HEALTHY on PostgreSQL 17.12. Their migration ledgers differ: 37 records on primary and 83 on staging. Both have 27 server feature flags with zero enabled. Current advisors report 17 informational RLS-without-policy findings, one leaked-password-protection warning and 22 unindexed foreign keys on primary; staging reports 49 informational RLS-without-policy findings and 24 unindexed foreign keys. The no-policy findings require grant-aware review; do not add blanket policies or drop unused indexes. The FK-index change remains proposal-only. No connected migration or feature flag was changed. Production acceptance still requires primary/staging schema and migration reconciliation, Auth security configuration, signed-JWT two-account authorization tests, primary-derived backup/restore including Auth and Storage, verification of Express API/shared Redis hosting, and live acceptance of the gated shared-content surfaces. Cloudflare Workers + Static Assets is now the sole deployment target. The Netlify configuration, Function adapter, and CI packaging path have been retired; historical Netlify notes are superseded and must not be used for deployment. PR #146 adds a gated Circle invitation lifecycle and private-Circle access checks. Its initial exact-head CI run passed all seven jobs; the follow-up run is validating the Cloudflare-only CI pipeline and new PGlite invitation migration tests. No Cloudflare production deployment, secret mutation, DNS change, or Supabase migration has been performed. See [PROGRESS.md](PROGRESS.md), [FEED_PROGRESS_LOG.md](FEED_PROGRESS_LOG.md), [Cloudflare production execution plan](docs/CLOUDFLARE_PRODUCTION_EXECUTION_PLAN_2026-12-22.md), and [Cloudflare runtime](docs/CLOUDFLARE_RUNTIME.md).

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
| `npm test` | Run the Vitest suite |
| `npm run typecheck` | TypeScript strict type-check |
| `bash scripts/deploy.sh` | Build + graceful restart (zero-downtime) |
| `bash scripts/ensure-server.sh` | Start auto-restarting server (setsid) |
| `scripts/backup-supabase.sh` | Legacy script: unsafe/unverified; do not run as a recovery plan |
| `k6 run scripts/load-test.js` | Run load test (smoke/load/stress/spike) |
| `npm run lint` | ESLint (0 errors enforced) + TypeScript typecheck |
| `npm run test` | Vitest unit suites |
| `npm run typecheck` | TypeScript project check |
| `npm run format` / `format:check` | Prettier write / verify |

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
│  ├── Service Worker (offline shell + cache-first)       │
│  └── Supabase Auth (Google OAuth + email/password)               │
└───────────────┬─────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼─────────────────────────────────────────┐
│  Express 5 Server (server.ts → dist/server.cjs)         │
│  ├── Security headers (CSP, HSTS, X-Frame-Options)      │
│  ├── Rate limiting (shared Redis in prod; memory in dev)│
│  ├── /api/* routes (Zod validation + requireAuth)       │
│  ├── SSR routes (/verify/:userId, /brain/:brainId)      │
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
- **New API routes** go in `api-server/src/routes/`, get zod validation + a rate-limit tier, and return JSON errors via the shared helpers (`lib/http-errors.ts`) — never leak stack traces.
- **Local-first writes** must always succeed offline: wrap cloud sync in try/catch, log ONE compact line (`…deferred: <message>`), keep the IDB copy (see `hooks/use-social.ts` pattern).
- **Never register a service worker** — stale SWs caused the historical "preview disappears / blank page" incidents. `/sw-killer.js` actively unregisters them; leave it in `index.html`.
- **Restart recipe** (dev and prod are the same shape): `npm run build`, then `node dist/server.cjs`. Verify `curl localhost:3000/api/healthz` → 200 (liveness) and `curl localhost:3000/api/ready` → 200 (readiness; requires Supabase Auth, Supabase data access and Redis) before calling it deployed.

## Operations

See [RUNBOOK.md](RUNBOOK.md) for incident response, rollback, and common failures.

## License

Private. All rights reserved.
