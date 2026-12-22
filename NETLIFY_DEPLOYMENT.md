> **SUPERSEDED — 22 December 2026.** Cloudflare Workers + Static Assets is the only selected deployment target. Do not follow this historical guide or configure Netlify. Use [the Cloudflare production execution plan](docs/CLOUDFLARE_PRODUCTION_EXECUTION_PLAN_2026-12-22.md) and [Cloudflare runtime guide](docs/CLOUDFLARE_RUNTIME.md) instead.

# Netlify deployment guide — one site, frontend and API

**Status checked 17 December 2026 after merge.** PR #106 was merged into main as commit 44a3d49a2e5b1fa5ec949039b435c7940fb48a0d. Its exact-head CI run 50013423858 passed all six jobs. The post-merge push CI run 50015030464 also completed successfully on the merge commit across all six jobs; a second overlapping run 50015200488 was cancelled and is not counted as a pass. The mindspool Netlify project returned no deploy records and no active deploys. Team SSO is required for all deploy contexts; site- and team-level environment-variable lists were empty at the last inspection. The PR title and merge commit include [skip netlify]; this skips the corresponding Git-triggered build but does not pause all future builds. No deployment or Netlify setting was changed.

## Target architecture

Use the existing mindspool Netlify project for both parts of the application:

- The Vite/React browser app is published from dist-netlify.
- A Netlify Function wraps the existing exported Express app and owns /api and /api/*.
- The Function imports api-server/src/app.ts only. It does not import server.ts, call app.listen(), open a TCP port or start feed warmup/scheduler work.
- Supabase remains the sole application database, Auth and Storage platform.
- Redis remains required for production distributed rate limiting.

The browser's API client already treats an empty VITE_API_BASE_URL as a same-origin URL, so the normal Netlify setting is to leave that variable empty or unset. Do not configure a second API host.

## Repository configuration

The intended Netlify settings are:

- Base directory: repository root.
- Build command: npm run build:netlify.
- Publish directory: dist-netlify.
- Node version: 22.
- Function directory: netlify/functions.
- Function bundler: esbuild.
- The api Function is routed directly to /api and /api/* before the SPA fallback.

The static publishing script copies only the browser output, refuses environment files and symbolic links, and excludes server bundles and source maps. Function source is outside dist-netlify. Static _headers rules do not apply to Function responses; security headers are set by the Express app.

The Function uses Netlify's platform-provided context.ip as the remote address passed to Express. Client-supplied X-Forwarded-For is not used as the trusted source IP. Production mode is forced inside the Function so missing or unavailable Redis cannot silently downgrade rate limiting to process-local memory.

## Request and platform limits

Netlify synchronous Functions have a 60-second execution limit and a 6 MB buffered request/response limit. The Express app is stateless at the Function boundary; do not add in-memory sessions, WebSockets, local schedulers or background feed refresh. Large media uploads need a separate, explicitly reviewed upload design rather than exceeding the Function payload limit.

The API preserves the existing Express JSON parsing, body-size checks, authentication, account mapping, Supabase access controls, rate-limit tiers and API error handling. Unknown /api routes return JSON 404 and never the SPA index.html.

## Environment variables — manual owner setup remains

No values are currently configured on the mindspool site or its team. Add variables in the Netlify UI only after reviewing this PR and the site-access implications. Do not put server secrets in build variables or any VITE_ variable.

Browser build variables (Builds scope):

| Name | Value |
| --- | --- |
| VITE_SUPABASE_URL | The selected Supabase project URL |
| VITE_SUPABASE_PUBLISHABLE_KEY | The public Supabase publishable key |
| VITE_LOCAL_ONLY | false |
| BASE_PATH | / |
| VITE_API_BASE_URL | Leave empty or unset for same-origin /api |

Function runtime variables (Functions scope):

| Name | Purpose |
| --- | --- |
| SUPABASE_URL | Supabase project URL used by the API |
| SUPABASE_PUBLISHABLE_KEY | Public key used by the API to verify Supabase Auth sessions |
| SUPABASE_SERVICE_ROLE_KEY | Server-only privileged Supabase key |
| REDIS_URL | Shared Redis-compatible endpoint for production rate limits |

Optional Function-scoped variables are read by the existing API configuration when needed: CORS_ORIGIN (exact origins only for approved cross-origin callers), BODY_LIMIT, RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX, SUPABASE_REQUEST_TIMEOUT_MS, SUPABASE_ANALYTICS_TABLE, CSP_FRAME_ANCESTORS, STORY_CLEANUP_SECRET, TSRG_CURSOR_SECRET, ADMIN_EMAILS, SENTRY_DSN and SENTRY_RELEASE. The Function uses the Netlify runtime environment API to load only an explicit allowlist before the Express app is imported.

The Function forces Express TRUST_PROXY=false and supplies Netlify's trusted context.ip directly to the Express request socket; arbitrary forwarded headers are not trusted. Keep any cross-origin CORS allowlist exact. Same-origin browser requests do not need a separate API origin.

## Redis is a production release gate

The current rate limiter deliberately fails closed in production when REDIS_URL is absent or Redis is unavailable. API routes other than health probes will return HTTP 503 rather than silently switch to per-instance memory. /api/ready reports not-ready until Supabase Auth, Supabase data access and Redis are healthy. Do not disable this behavior or create a paid service. The owner must select and configure an approved Redis-compatible endpoint before the API can be considered ready.

## Current Netlify account blockers

The inspected mindspool project is on the Free team. The connector returned no deploy records and the site- and team-level environment-variable lists were empty. Visitor access currently requires team SSO for all deploy contexts. These settings were not changed. A public launch requires the owner to review and deliberately change the access policy; do not turn off SSO as part of code integration.

A passing GitHub build or Function bundle check is not a Netlify deploy-preview test. There is no verified Function deployment, live /api/healthz result, real Supabase Auth test, Redis readiness result or two-account isolation acceptance yet.

## Release checklist

Before the first deploy preview:

1. Review PR #106 and ensure exact-head CI passes.
2. Configure the browser build variables listed above using the intended Supabase project.
3. Configure SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY and REDIS_URL in the Function runtime secret store. Never paste secrets into chat, GitHub files, VITE_ variables or CI artifacts.
4. Confirm SSO and preview access are suitable for the people performing acceptance; do not weaken site access without the owner deciding.
5. Build a deploy preview, not production, and verify the Function bundle appears under Netlify Functions.
6. Test /api/healthz, /api/ready, JSON 404 behavior, malformed JSON, body limits, authentication, mapped identity, account isolation and rate limiting against an isolated Supabase project and the configured Redis endpoint.
7. Test browser sign-in, page deep links and same-origin API fetches through the preview URL.
8. Verify no server.cjs, source maps, env files or service-role keys are present in the static publish artifact or browser responses.
9. Record the exact deploy commit, Function logs and rollback procedure.

Keep all collaborative feature flags, weighted-vote activation, snapshot feed serving and live TSRG disabled until their separate schema, identity, authorization, source-provenance and fairness gates pass. No Supabase migration or data mutation is part of the Netlify code integration.

## Pausing automatic builds

The Netlify integration available during this audit can inspect deployments but cannot change the site's Build status. No active deploy is currently reported, but the global build-pause state has not been verified.

To stop all automatic Netlify builds (including production deploys, Deploy Previews and branch deploys):

1. Open the [mindspool Netlify project](https://app.netlify.com/projects/mindspool).
2. Go to **Project configuration → Developer settings → Continuous deployment → Build settings**.
3. Select **Configure**.
4. Set **Build status** to **Stopped builds** and save.

This is stronger than **Stop auto publishing**: stopping auto publishing still allows builds to run. Re-enable **Active builds** only when a deploy is intentionally authorized. See the [Netlify stop-builds documentation](https://docs.netlify.com/build/configure-builds/stop-or-activate-builds/).