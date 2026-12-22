# MindSpool — Cloudflare-first production execution plan

Date: 2026-12-22  
Target host: **Cloudflare Workers + Static Assets**  
Budget: **$0**  
Backend/auth: **Supabase only**  
Deployment state: **not deployed by this plan**

## 1. Hosting decision

Cloudflare Workers with Static Assets is the intended production target. Netlify is not the deployment target, and this plan does not authorize a Netlify deployment, a Vercel deployment, Render, or a paid hosting upgrade.

The existing Cloudflare implementation is the basis to finish, not a greenfield rebuild:

- `wrangler.jsonc` declares `worker/index.ts` as the Worker entrypoint and `dist/` as Static Assets.
- The Worker routes `/api/*` through the Node-compatible Express server using Cloudflare's Node HTTP bridge.
- Static SPA routes are served from the Assets binding.
- Durable Objects provide shared rate-limit counters.
- Supabase remains the only application database and authentication provider.

The CI workflow now validates the Cloudflare Worker bundle and local runtime only; legacy Netlify artifact and Function packaging steps have been removed from the release pipeline. Historical Netlify configuration files are not part of the production path and should be retired only after a repository-wide reference check.

## 2. Hard constraints

1. No paid Cloudflare plan or paid third-party service.
2. No credentials in Git, source files, `wrangler.jsonc`, browser bundles, or CI logs.
3. Supabase service-role key and Worker-only secrets are set as Wrangler secrets, never as `VITE_*` variables.
4. Supabase remains the sole auth and database backend; do not add a second backend.
5. All shared-content and experimental release flags remain false until their own authorization and data-integrity gates pass.
6. No production deployment until database provenance, complete backup/restore, signed-JWT security, and Worker capacity checks pass.
7. Deployment must be reversible to a known-good Worker version.

## 3. Workstreams and acceptance gates

### A. Repository and build integrity

- Confirm the release commit is on the intended Arena integration branch and all selected PRs are reviewed.
- Run clean install, lint, TypeScript, unit/integration, dependency audit, production build, and all browser E2E suites.
- Run `node scripts/prepare-cloudflare-assets.mjs`.
- Run `wrangler deploy --dry-run` against the exact release commit.
- Run the local Wrangler Worker smoke suite, including health, headers, CORS, malformed JSON, unknown API routes, rate limiting, and private bundle exclusion.
- Ensure no source maps, Node server bundles, test fixtures, or secrets are served as public assets.

**Pass condition:** the exact release SHA has a fully green required CI matrix. A skipped or cancelled job is not a pass.

### B. Cloudflare Worker runtime

- Verify Node compatibility flags and the `cloudflare:node` HTTP bridge on the selected Workers runtime.
- Verify Express startup, request/response streaming, body limits, trusted proxy handling, CORS, CSP, HSTS, request IDs, and structured error handling.
- Verify static assets bypass Worker execution except paths explicitly listed in `run_worker_first`.
- Verify cold start, memory, CPU time, subrequest count, and error behavior under representative concurrency.
- Bound expired Durable Object rate-limit row cleanup; the implementation now runs cleanup once per 256 requests and caps each cleanup to 16 expired rows, with a unit test. Keep the capacity measurement gate open.
- Verify rate-limit fail-closed behavior when the Durable Object is unavailable.
- Measure the actual number of Durable Object requests and SQLite reads/writes per API call; avoid double-counting the same request across middleware.

**Pass condition:** Worker runtime smoke and representative load/capacity tests pass within the current Free-plan limits, with no paid-plan assumption.

### C. Supabase production readiness

- Establish one canonical migration chain and reconcile repository migrations with both connected project ledgers.
- Resolve the failed primary development branch and staging schema drift only after identifying the canonical migration source.
- Produce and verify a full database backup plus Auth and Storage export.
- Restore into an isolated project and verify row counts, Auth identities, Storage objects, RLS, grants, function ownership and RPC behavior.
- Verify all security-definer functions have a fixed search path and narrow execute grants.
- Review RLS policies and grants table-by-table; do not add blanket permissive policies to every RLS-enabled table.
- Run signed-JWT tests with at least two independent accounts for public, restricted and private resources.
- Record the leaked-password protection setting as a release residual until it can be enabled on the available Supabase plan; client-side password validation is not equivalent.

**Pass condition:** migration provenance is known, backup/restore is accepted, and two-account authorization tests pass. No blind `db push`.

### D. Application security and feature gates

- Keep shared Circles, private Circle invitations, Stories, messaging, shared posts/comments, TSRG live snapshots, weighted voting and brain collaboration disabled until each has its own acceptance tests.
- For private Circles, every content endpoint must enforce active membership server-side: Circle detail, posts, comments, media, files, events, chat, search, notifications, and moderation.
- Verify invitation tokens are high entropy, hashed at rest, expiry-bound, revocable, target-account-bound when requested, and never logged.
- Verify admin capability checks against the canonical Circle governance model; UI role labels never authorize writes.
- Run replay, race, revocation, expiry, banned-account, removed-member and idempotency tests.
- Validate rate limits for authentication, invitation preview/accept, search, upload, and other abuse-sensitive routes.

**Pass condition:** a feature's source, environment, database, and browser flags are all independently controlled and the two-account tests pass before enabling it.

### E. Cloudflare account and production configuration

This is a manual, credentialed gate; source changes alone do not complete it.

- Confirm the intended Cloudflare account, Worker name, zone/domain and DNS ownership.
- Confirm Workers Static Assets are configured from `wrangler.jsonc`.
- Set secrets with `wrangler secret put`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RATE_LIMIT_HASH_SECRET`, and any explicitly approved server-only secrets.
- Set `CORS_ORIGIN` to the exact production origin(s); keep `CSP_FRAME_ANCESTORS` narrow.
- Keep all shared-content flags false by default.
- Verify DNS, TLS, custom domain, security headers and same-origin `/api` routing.
- Do not expose `SUPABASE_SERVICE_ROLE_KEY` or any server-only secret to the client.
- Do not paste secrets into chat, PR descriptions, or issue comments.

**Pass condition:** a named owner has configured the Worker secrets and domain in Cloudflare and the resulting deployment can be smoke-tested without revealing credentials.

### F. Controlled release and rollback

1. Deploy a preview/non-production Worker from the exact green release SHA.
2. Run health, auth, database read/write, upload/storage, rate-limit, CORS, CSP and browser smoke tests.
3. Verify production API origin and static asset caching.
4. Promote the exact tested Worker version to production.
5. Run post-deploy smoke tests and monitor Worker errors, CPU, request count, Durable Object usage, Supabase errors and auth failures.
6. Record the deployed commit SHA and Worker version.
7. If any critical test fails, roll back to the last known-good Worker version and keep feature gates closed.

**Pass condition:** production URL, exact release SHA, successful smoke suite and rollback target are recorded.

## 4. Current known blockers

- Supabase primary/staging migration ledgers are not reconciled; primary development branch previously reported `MIGRATIONS_FAILED`.
- Complete database + Auth + Storage backup/restore has not been accepted.
- Signed-JWT two-account security acceptance is incomplete.
- Supabase leaked-password protection is disabled on the current Free plan.
- Cloudflare Free-plan capacity needs representative measurements; local smoke is not capacity proof.
- Durable Object expired-row cleanup now runs once per 256 requests per instance and removes at most 16 expired rows per cleanup; representative Free-plan row-write/concurrency measurements are still required.
- The Circle invitation implementation is a gated candidate; private Circle content authorization is incomplete, so its source gate must stay false.
- CI's Netlify artifact and Function packaging steps have been removed. The Netlify site config, Function adapter, static packaging script and their tests are retired. Cloudflare dry-run and local Worker smoke remain mandatory.
- No production Cloudflare deployment has been performed in this task.

## 5. Execution order

1. Finish and validate the current Circle source slice without enabling its feature gates.
2. Repair CI lint/typecheck failures and obtain a fully green exact-head pipeline.
3. Fix Worker rate-limit cleanup and verify Cloudflare runtime/resource behavior.
4. Reconcile Supabase migrations and complete DB/Auth/Storage backup + isolated restore.
5. Complete two-account JWT/RLS/RPC security acceptance.
6. Finish private Circle content authorization and remaining Circle lifecycle features.
7. Confirm CI is Cloudflare-only and retire dead Netlify deployment configuration. **Completed in PR #146:** the Netlify site config, Function adapter, static packaging script and their tests were removed; historical deployment notes are marked superseded.
8. Configure Cloudflare secrets/domain with the authorized account owner.
9. Deploy preview, test, promote, smoke-test, and document rollback.
10. Only after all gates pass, merge the approved integration into GitHub `main` and change the repository default branch.

No step is considered complete merely because code exists or a workflow was started. Each step needs an exact commit, test result, and acceptance evidence.


## Additional Cloudflare Free-plan acceptance gate — 22 December 2026

The official Cloudflare limits were rechecked. Workers Free allows 100,000 dynamic Worker requests per day, 10 ms CPU per HTTP invocation, 128 MB memory and 50 subrequests per invocation. Static asset requests are free and unlimited. SQLite-backed Durable Objects are available on Free, with 100,000 DO requests/day, 13,000 GB-s/day and 5 GB total SQLite storage per account; the application uses one DO class and 256 named shards. The Workers Paid plan starts at $5/month and is not an assumed option under the current zero-dollar budget.

The 10 ms CPU limit is the key risk: Cloudflare documents that heavier authentication, SSR and large-payload parsing workloads commonly use 10–20 ms. A local Wrangler runtime smoke test cannot prove production CPU compliance. Add a real Cloudflare preview profile for representative API paths, record p50/p95/p99 CPU, and optimize any path that exceeds the Free limit before traffic cutover. If the Express bridge plus authentication cannot stay within 10 ms, the Free plan is not a safe production target without architectural optimization. See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), and [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/).
