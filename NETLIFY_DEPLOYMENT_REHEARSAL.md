> **SUPERSEDED — 22 December 2026.** Cloudflare Workers + Static Assets is the only selected deployment target. This document is retained solely as historical evidence; do not deploy or configure Netlify. Use [the Cloudflare production execution plan](docs/CLOUDFLARE_PRODUCTION_EXECUTION_PLAN_2026-12-22.md) and [Cloudflare runtime guide](docs/CLOUDFLARE_RUNTIME.md) instead.

# Netlify deployment rehearsal — same-site Function integration

**Status checked 17 December 2026 after merge.** Netlify remains the selected beta host. PR #106 is merged to main as 44a3d49a2e5b1fa5ec949039b435c7940fb48a0d. The exact-head PR CI run 50013423858 passed all six jobs. The separate post-merge main push CI run 50015030464 also passed all six jobs. A second push run 50015200488 was cancelled and is not counted as a pass. No production publishing is authorized by this code merge.

## Verified account state

- Existing site: mindspool, site ID c590f10a-8c9f-474a-aac3-8552b9220a8a.
- Team: Isaac Odiwuor's team, Free plan.
- Netlify returned no deploy records for this site.
- Site-level and team-level environment-variable lists were empty.
- Team SSO is currently required for all deploy contexts.
- No setting was changed, no secret was read, and no deployment was started. The latest deployment inspection returned no deploy records and no active deploys.

## Architecture decision

The intended architecture is one Netlify project, not a second API host:

1. Vite publishes static browser assets from dist-netlify.
2. A Netlify Function with custom paths /api and /api/* adapts the existing Express application.
3. The Function imports api-server/src/app.ts and never imports server.ts or opens a listening port.
4. Supabase remains the only database, Auth and Storage platform.
5. Redis remains the production rate-limit store; missing Redis produces fail-closed API responses.

The Vite client already uses same-origin /api when VITE_API_BASE_URL is empty. Netlify build preparation treats empty as the expected same-site setup while retaining strict validation for an optional external origin. The static publish directory excludes server bundles, source maps, environment files and Function source.

## Function boundary and security requirements

The Function adapter builds an Express-compatible request from the incoming Web Request, preserves the original URL and query string, and supplies Netlify's trusted context.ip as the remote socket address. The adapter forces Express TRUST_PROXY=false and does not promote arbitrary X-Forwarded-For values into the trusted client IP. The Express app keeps its own auth verification, identity mapping, CORS rules, JSON parser limits, body-parser error handling and Redis rate limits.

Unknown /api paths return JSON 404, never index.html. API responses are no-store. Function response security headers are set in the Express application because static _headers files do not control Function responses.

Netlify synchronous Functions have a 60-second execution limit and a 6 MB buffered payload limit. This architecture is not a replacement for a long-running server when workloads require WebSockets, durable in-memory state or long background work.

## Build and test evidence

The repository CI workflow is intended to run:
- npm ci and the lint/typecheck/unit-integration suite.
- The dependency security audit and production Vite build.
- Netlify-safe static artifact generation.
- An esbuild bundle and syntax check for the Netlify API Function.
- Existing PostgreSQL concurrency, encrypted backup/restore, Docker smoke and browser E2E jobs.

A green build or synthetic adapter test does not establish that production environment variables, the Netlify Function runtime, Supabase Auth, effective database permissions or Redis are configured correctly. Exact-head CI and a deploy-preview acceptance run must be recorded separately.

## Remaining release gates

1. Owner configures VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_LOCAL_ONLY=false and BASE_PATH=/ in the browser build environment. VITE_API_BASE_URL remains empty or unset for same-origin API calls.
2. Owner configures SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY and REDIS_URL in Function runtime scope. Do not expose these server settings through VITE_ variables.
3. Redis readiness must succeed. The application deliberately returns 503 for normal production API routes if Redis is missing or unavailable; do not downgrade to process-local memory.
4. Site SSO currently protects every deploy context. The owner must decide how preview reviewers and intended public visitors will access it; do not change visitor controls in this repository task.
5. Run a deploy preview, test /api/healthz and /api/ready, verify Function runtime logs and confirm real Supabase Auth/two-account isolation with disposable staging accounts.
6. Validate upload payload sizes, API error JSON, browser deep links, cache privacy, and rollback before any production publication.

No production deploy, access-control change, environment-variable write, Supabase migration, schema/data mutation or feature-flag activation is part of this rehearsal.

## Automatic build pause

The Netlify connector used for this review does not expose the site's Build status control. The site currently has no active deploy reported, but automatic builds have not been globally paused.

To stop all future builds, open the mindspool project and use **Project configuration → Developer settings → Continuous deployment → Build settings → Configure → Build status → Stopped builds**. Do not use only **Stop auto publishing** if the goal is to stop builds entirely. See the [Netlify stop-builds documentation](https://docs.netlify.com/build/configure-builds/stop-or-activate-builds/).

The PR title and merge commit use [skip netlify] so the reviewed merge is skipped by Git-triggered Netlify builds. This is a one-commit safeguard, not a substitute for the site-wide stopped-builds setting.