# MindSpool

> **Release status (18 December 2026): NOT PRODUCTION-READY.** GitHub's default and integration branch is now `main`, currently at `9aa260fa16d0592a36c4b699f664b4681df82337`. PR [#117](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/pull/117) fixes local messaging reliability and has passed all six exact-head CI jobs, including Chromium/Firefox/WebKit E2E; post-merge `main` CI run [50281292375](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50281292375) also passed all six jobs, including browser E2E, Docker, PostgreSQL concurrency and encrypted disposable restore. Both connected Supabase projects are `ACTIVE_HEALTHY`, but their migration ledgers remain 37 (primary) versus 83 (staging), with material schema drift. The primary project's separate development branch still reports `MIGRATIONS_FAILED`; a non-destructive rebase did not clear it, and no reset was attempted because it may discard untracked schema/data. Primary is missing post visibility/Circle fields, weighted-reaction provenance, moderation/block/TSRG snapshot structures and the newer Circle membership status. All 27 server feature flags remain disabled and source-owned release gates remain false. Direct browser table grants are currently zero and public tables have RLS enabled, but `supabase_admin` default privileges still grant browser roles access to future public objects; the connected SQL role cannot change that owner ACL. Primary Auth leaked-password protection remains disabled. Stories' private media bucket exists on both projects, but there are no Story rows, media objects, upload-registry entries or cleanup jobs; staging has no Auth users, and no real two-account acceptance has passed. The Netlify `mindspool` project has no deployments and no site- or team-level environment variables; SSO is required for all deploy contexts. The Express Function has passed CI bundling/smoke checks, but no live API deployment or shared Redis readiness is verified. Deployment remains deliberately deferred. Do not bulk-apply staging migrations, enable shared features, or treat disposable CI restore tests as a primary-derived Auth/Storage recovery rehearsal. See [PROGRESS.md](PROGRESS.md), [the 17 December schema drift audit](docs/SUPABASE_SCHEMA_DRIFT_AUDIT_2026-12-17.md), [the TSRG QA audit](docs/TSRG_PARALLEL_QA_AUDIT_2026-12-16.md), and [the Netlify deployment guide](NETLIFY_DEPLOYMENT.md).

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
