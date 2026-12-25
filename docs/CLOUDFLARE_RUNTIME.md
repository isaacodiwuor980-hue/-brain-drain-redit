# Cloudflare Workers runtime

## Target architecture

MindSpool uses Cloudflare Workers for the API runtime and Workers Static Assets for the existing React/Vite build. The Worker registers the existing Express application on Cloudflare's Node HTTP server compatibility layer and dispatches each API `Request` through `handleAsNodeRequest(port, request)`. The existing Node server entrypoint is deliberately not imported; `httpServerHandler` is not used as an ordinary request function.

Supabase remains the only application backend and system of record:
- Supabase Auth remains the identity provider.
- Supabase Postgres/PostgREST remains the application database.
- Supabase Storage remains the application media store.
- The Supabase service-role key is available only to the Worker as a server secret.

Cloudflare Durable Objects are used only for operational rate-limit counters. They do not store posts, accounts, comments, messages, stories, brains, votes, or other application records.

## Runtime compatibility decisions

1. **Express adapter:** `worker/index.ts` initializes Worker bindings and `WORKER_RUNTIME=cloudflare` before dynamically importing the Express app. The Node runtime keeps the existing `pino-http` middleware. The Worker uses a request-scoped Pino browser logger with generated request IDs and status/latency completion logs, avoiding `pino-http`'s dependency on internal `pino.symbols` exports that are not present in Pino's browser-compatible Worker export.
2. **Trusted proxy:** the Worker replaces caller-supplied forwarding headers with the platform-provided `CF-Connecting-IP`, request host, and protocol. Express trusts exactly one proxy hop.
3. **Rate limiting:** Node deployments continue to use their existing Redis implementation. The Worker injects an atomic, fixed-window store backed by 256 sharded SQLite Durable Objects. The store uses HMAC-SHA-256 with a private Worker secret to key the namespace and client IP before persisting a counter key. If the counter store fails, production rejects the request with HTTP 503; it does not downgrade to per-instance memory or Cloudflare's approximate regional limiter.
4. **Analytics:** `ANALYTICS_DISABLE_FILE_STORAGE=true` prevents the Worker from relying on a local filesystem. The current `POST /api/events` route deliberately returns HTTP 403 and does not ingest events. This hosting change does not turn analytics collection on. Any future ingestion change needs its own consent, retention, authorization and Supabase-only storage review; the Worker must keep file fallback disabled.
5. **Static assets:** `scripts/prepare-cloudflare-assets.mjs` writes a `.assetsignore` file so `dist/server.cjs`, CJS bundles, and source maps are never public. It also generates Workers Static Assets `_headers` rules with the existing restrictive CSP, HSTS, and cache policy.
6. **SSR routes:** `/sitemap.xml`, `/llms.txt`, and `/data-quality` are implemented as Worker routes. React client-side routes use the SPA fallback.
7. **Release gates:** every Worker variable for shared feed, moderation, weighted agreement, following, messaging, communities, mentorship, live TSRG, and mutual matching is explicitly set to `false`. The Worker forwards `SUPABASE_MUTUAL_MATCH_ENABLED` into the Node-compatible runtime; the committed default remains `false`.

The Node server's Vite middleware, filesystem static server, Node Sentry bootstrap, and Netlify adapter are not part of the Worker entrypoint.

## API authentication and upload boundaries

The existing API contract uses **Supabase access tokens in the Bearer authorization header**. The Worker forwards the authorization header to Express, where the API verifies the token with Supabase Auth and checks the project issuer, authenticated role, audience, and subject. Do not treat a Cloudflare Access identity, client-supplied user ID, cookie, or Worker request header as a substitute for this verification. The API does not introduce a separate Cloudflare cookie-session mechanism.

Binary profile and Story uploads use Express raw-body parsing and existing server-side Supabase Storage operations. The server derives object ownership from the verified Supabase Auth UUID; the browser never receives the service-role key. Story media remains private and is signed through the existing application flow. A local fixture smoke test cannot prove real-account ownership or storage authorization, so those must be exercised with two real test accounts before traffic cutover.

## Required build-time browser settings

Set these variables in the shell before building. They are public browser configuration, not secrets:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY` (or the repository's supported `VITE_SUPABASE_ANON_KEY`)
- `VITE_API_BASE_URL` must be empty so browser API calls use the same-origin `/api` Worker.
- `VITE_LOCAL_ONLY=false`

The Cloudflare asset preparation script deliberately fails if local-only mode is enabled, the Supabase browser configuration is missing, or an external API origin is configured.

## Required Worker secrets

Set server-only values with Wrangler secrets; never put these values in `wrangler.jsonc`, `VITE_*` variables, source files, or GitHub:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_PUBLISHABLE_KEY` (or `SUPABASE_ANON_KEY`, if the environment still uses that name)
- `RATE_LIMIT_HASH_SECRET` (generate a random value with at least 32 characters, for example `openssl rand -hex 32`; used only to HMAC client-IP rate-limit keys)
- `STORY_CLEANUP_SECRET`, only if the scheduled/internal cleanup route is used
- `TSRG_CURSOR_SECRET`, only when snapshot cursor functionality is separately approved and configured

Operational configuration such as CORS origins, log level, body limit, and rate-limit thresholds can be added as Worker variables. The committed configuration deliberately contains no credentials.

For local testing, create an untracked `.dev.vars` file with the required secret values. It is covered by the repository's environment-file ignore rule.

## Commands

- `npm run cloudflare:check` builds the existing application, prepares the protected static asset directory, then runs Wrangler's **dry-run** bundler. It does not deploy.
- `npm run cloudflare:dev` starts Wrangler's local Worker runtime after building. Its launcher forces the Worker bundle into production mode even in local simulation, so production-only authorization and fail-closed rate-limit behavior are exercised. It requires valid build-time Supabase browser settings and local Worker secrets.
- `npm run cloudflare:deploy` is the explicit deployment command. It is included for a later owner-approved release; it has not been run as part of this migration work.

Use Node.js 22.19.0 or later for the pinned Wrangler CLI (4.175.0). The CI workflow runs the same static-asset preparation and Wrangler dry-run validation, then starts a local Wrangler Worker to test health, request IDs, CORS allow/deny behavior, POST body parsing, JSON API misses, security headers, and private-bundle exclusion. These fixture-only checks do not authenticate to Cloudflare, validate real Supabase credentials, or publish a Worker.

## Cost and scaling notes

Static asset delivery is designed to use Workers Static Assets directly; only `/api/*` and the three dynamic document routes invoke the Worker. API traffic, Durable Object operations, and CPU usage must be measured against the account's current plan before a public launch. The 256-shard rate-limit layout avoids a single global counter object, but it still requires load testing with realistic IP distributions and request bursts.

## Cloudflare deployment runbook (no production deployment performed)

The selected target is **Cloudflare Workers + Workers Static Assets**, with Supabase as the only application backend. Do not configure or deploy the legacy Netlify target.

1. Install Node.js 22 and authenticate Wrangler in the owner's Cloudflare account with `npx wrangler@4.175.0 login`. Confirm the selected account and Worker name `mindspool-cloudflare` before any publish.
2. Build the public browser bundle with the actual Supabase project URL and publishable key:
   `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE_URL=`, and `VITE_LOCAL_ONLY=false`.
3. Configure Worker secrets in Cloudflare/Wrangler (never commit them): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`, and `RATE_LIMIT_HASH_SECRET` (at least 32 random characters). Add `STORY_CLEANUP_SECRET` and `TSRG_CURSOR_SECRET` only when their respective server routes are approved. Use `wrangler secret put NAME` for each secret.
4. Set `CORS_ORIGIN` to the exact production origin. Keep `SUPABASE_MUTUAL_MATCH_ENABLED=false` and all other shared-feature variables false until their own schema, authorization, recovery and two-account acceptance gates pass. Do not use `wrangler secret put` for browser `VITE_*` values.
5. Run `npm ci`, then `npm run cloudflare:check`. This must pass Wrangler dry-run validation. Run `npm run cloudflare:dev` with local-only test credentials and pass the Worker smoke checks before any preview.
6. Only after release acceptance, publish with `npm run cloudflare:deploy`. This command is intentionally absent from CI. Verify `/api/healthz`, `/api/ready`, auth callback, uploads, Story access, CORS, rate limiting, browser navigation, and real-account authorization against the deployed Worker.
7. Attach a custom domain and DNS route in Cloudflare only after the owner confirms the exact domain and account. Do not guess a domain or redirect traffic. Keep the previous Cloudflare Worker version available for rollback.
8. Record the deployed Worker version, commit SHA, route/domain, Supabase project reference, feature flags, smoke-test evidence, and rollback target in the release log. Never include secrets.

Useful Wrangler commands after authentication:
```sh
npx wrangler@4.175.0 whoami
npx wrangler@4.175.0 secret put SUPABASE_URL
npx wrangler@4.175.0 secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler@4.175.0 secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler@4.175.0 secret put RATE_LIMIT_HASH_SECRET
npx wrangler@4.175.0 deployments list
```

The first four secret commands are interactive; supply values only in the local terminal or Cloudflare dashboard, never in ChatGPT. `wrangler deploy` is a production change and must not be run until the release gates and account/domain are verified.

## Not completed by this configuration

This is a repository-side runtime adapter and build validation, not a completed production migration. No Cloudflare account secrets, deployment, custom domain, DNS, traffic cutover, Supabase schema migration, feature-flag change, or release-gate change has been performed. Cloudflare is the selected deployment target. Netlify is not the target or the planned rollback platform; do not configure, deploy, or cut traffic to Netlify. A rollback must use a previously verified Cloudflare Worker version and preserve Supabase data.


## Free-plan capacity gates (verified 22 December 2026)

Cloudflare's official Workers documentation currently lists the following Workers Free limits:

- 100,000 Worker requests per day across the account.
- 10 ms CPU time per Worker invocation and 128 MB memory.
- 50 subrequests per Worker invocation.
- 64 Worker environment variables, each with a 5 KB size limit.
- 20,000 static asset files per Worker version and 25 MiB maximum per asset file.
- SQLite-backed Durable Objects are available on Workers Free; the documented allowance is 100,000 Durable Object requests per day, 13,000 GB-s duration per day, and 1 GB storage per object.

Workers Static Asset requests are free and unlimited, but requests matching `run_worker_first` invoke the Worker and consume Worker request allowance. Therefore, keep ordinary hashed JS/CSS/image assets outside `run_worker_first`; only the API and dynamic routes should be routed through the Worker.

**Release acceptance:** run representative API and media workloads on the Free plan and inspect actual CPU time, subrequest counts, Worker requests, Durable Object requests/duration and storage. The 10 ms CPU ceiling is a material risk for the Express compatibility adapter; a passing local smoke test does not prove that every production route fits. If a required route exceeds free limits, optimize it or defer that capability—do not silently incur a paid-plan charge.

Official references:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/


## MindSpool-specific Free-plan capacity model (verified 22 December 2026)

The current official Cloudflare limits are stricter than the headline Worker request allowance:

| Resource | Workers Free allowance |
|---|---:|
| Worker inbound requests | 100,000/day |
| Worker CPU | 10 ms/invocation |
| Worker memory | 128 MB |
| External subrequests | 50/invocation |
| Durable Object requests | 100,000/day |
| Durable Object duration | 13,000 GB-s/day |
| SQLite Durable Object storage | 5 GB/account total; 1 GB/object |
| SQLite rows read | 5 million/day |
| SQLite rows written | 100,000/day |
| Durable Object storage backend | SQLite only |

Static Asset requests that bypass the Worker are free and unlimited. Requests matching `assets.run_worker_first` invoke the Worker and consume its request/CPU budget.

### Rate-limit accounting in the current code

- Each call to `createWorkerRateLimitStore.consume()` performs one Durable Object request, one SQLite lookup and one SQLite upsert.
- `api-server/src/app.ts` applies both the auth-tier limiter to `/api/communities` and the global read-tier limiter to all `/api` requests. Circle API calls therefore consume at least two Durable Object requests and two row writes apiece.
- The nominal free quota therefore gives a theoretical ceiling of about 50,000 Circle API requests/day before other API traffic, account-wide Worker usage, expired-row cleanup writes or other Workers consume quota.
- `worker/rate-limit-counter.ts` currently deletes all expired rows on every counter request. This unbounded cleanup can consume extra SQLite row writes and must be changed to bounded maintenance before production.

A passing local Wrangler smoke test is not proof of Free-plan capacity. Production acceptance requires representative concurrency measurements for CPU time, DO request count, SQLite row reads/writes, object/account storage, subrequests and fail-closed behavior. No paid plan is authorized under the zero-budget constraint.
