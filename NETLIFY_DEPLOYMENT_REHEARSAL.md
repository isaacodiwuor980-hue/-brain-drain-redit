# Netlify beta deployment rehearsal — planning only

The owner selected Netlify as the intended beta host. The connected-app lookup for Netlify reported **unsupported**, so this session cannot inspect the actual Netlify site, settings, deploy history, environment, build hooks or domains through that connector. Do not claim a deployment occurred, request credentials, use a guessed site ID, create a site, or change settings. A production deployment or PR merge still requires the exact separately authorized operation.

## Repository facts to reconcile with the real host

- `npm run build` creates the Vite browser build and an Express Node server bundle (`dist/server.cjs`). The Express server mounts `/api/*`, handles health checks and SPA fallback, and uses server-only configuration. `netlify.toml` now configures `npm run build:netlify` and publishes only `dist-netlify`; `scripts/prepare-netlify-site.mjs` excludes server artifacts/source maps, adds security headers and makes unknown `/api/*` paths return JSON 404. This static site does **not** run the Express API. No Netlify Functions adapter is configured.
- The browser defaults to same-origin `/api`; absent an actual reviewed backend route/proxy, a static-host SPA fallback may return HTML or 404 for API requests. A green static build is not evidence that feed, authorization, persistence or health routes work. Server CSP, CORS, proxy trust, rate limits, caching and secrets handling must be tested against the actual architecture; never embed service-role secrets in a client bundle.
- `dist/` includes server output as well as browser output. Do not expose server artifacts or source maps via a static site without reviewing the publish directory and contents. Supabase Storage images are not yet integrated or verified.
- PR #3 was MERGEABLE at recent heads; checks vary by head. Supabase Preview was skipped, not a pass. Live schema contains differently typed follow tables; identity migration and effective permissions are not verified. The existing backup script is unsafe/unverified.

## Local-only rehearsal sequence

1. Inventory required UI routes, `/api/*` endpoints, runtime dependencies, environment variable *names* and expected health behavior from source; do not retrieve or print values. Identify separately which public assets and server outputs are produced by build.
2. Propose a concrete architecture: either an independently reviewed serverless adapter or an existing separately hosted Express API behind an appropriately configured same-origin proxy. Do not create or modify infrastructure during planning. Compare request/response handling, cold starts, timeouts, stream/body limits, concurrent requests, availability, CORS, auth and cost against the existing Express app. No architecture is selected or proven by this document.
3. Use synthetic identities and data against local or separately approved isolated infrastructure. Verify SPA deep links, `/api/healthz`, `/api/ready`, unknown API paths returning JSON rather than HTML, authenticated/anonymous authorization, privacy, static caching, HTTP errors, upload limits, graceful failures and safe log redaction. Simulate network failures, account changes and concurrent actions. No production content or live writes.
4. Review build artifact exposure, secret isolation, public/private caching and browser security headers with independent security review. Measure baseline latency and bundle sizes before optimization; record results and retain rollback/canary and monitoring plans. Provider functionality, free-tier limits and pricing are not established.
5. Once the owner/operator has identified the exact existing Netlify site and backend, establish deploy target and build command, branch/commit SHA, required environment variable names, reviewed routing, trusted proxy configuration, scope, rollback and health verification. Do not access or reveal secret values. Verify recovery and schema compatibility and seek explicit approval for that exact stage before modifying live systems. Do not merge PR #3 without separate authorization.

## Verified repository state — 14 December 2026

- `netlify.toml` is present and sets Node 22, build command `npm run build:netlify`, and publish directory `dist-netlify`.
- `scripts/prepare-netlify-site.mjs` validates HTTPS origins for `VITE_API_BASE_URL` and Supabase Auth, refuses symlinks/environment files/server artifacts/source maps in the publish directory, adds CSP/security headers, and creates an explicit JSON 404 target for API paths.
- The CI workflow builds a Netlify-safe artifact with deliberately non-routable placeholder values and uploads it for inspection. **That artifact is not deployable.** A successful CI artifact is not a live Netlify deployment.
- The Express API remains a separate Node service. The API must be deployed and healthy before the static site is pointed at its HTTPS origin. Netlify must receive only public `VITE_*` values; the Supabase service-role key and Redis credentials belong only on the API host.
- The GitHub workflow's optional staging deployment uses a Render deploy hook and is disabled by default. It is not a Netlify deployment.
- The Netlify connector search returned no Netlify integration. The actual Netlify site, domain, deploy history, Git link and environment values remain unverified. No Netlify site or settings were changed and no deployment was performed.
- PR #52 and the later source-only security/feed work are already merged into `main`. The latest repository code changes still do not constitute a Netlify deployment. No connected Netlify site, domain, Git integration, deploy history or environment has been verified.

## Migration coupling

Browser-local and Firebase data were identified as potential sources, not evidence of their contents, ownership or safe mapping. Migrate only after a reviewed inventory, verified identity bindings, data-preserving behavior, isolated rehearsal and a specific stage plan. Do not infer links from email, clear local data, automatically replay uncertain writes, or assume a database backup covers image objects. No live data was inspected or moved in this rehearsal.

## Local Express rehearsal result

A production build was run locally with a scrubbed environment and no configured Supabase or Firebase credentials; the process was stopped afterward. `/api/healthz` and `/api/ready` returned 200 JSON, but readiness explicitly skips Supabase when it is unconfigured, so this is **not** evidence of backend availability. Unknown `/api` paths returned 404 JSON. `/server.cjs`, an encoded spelling, `/server.cjs.map` and an asset sourcemap path returned 404/no-store after adding an Express static guard; `/` and `/.well-known/assetlinks.json` still returned 200. This was not Netlify, a remote environment, a live security test or a load benchmark. The Express guard does not apply to a Netlify static publish; isolate/inspect the actual publish artifact before any deployment.

## 2026-12-07 implementation update

A repository Netlify static-site build path has now been added on the release branch: `netlify.toml`, `scripts/prepare-netlify-site.mjs`, its tests, and the `build:netlify` npm script. It publishes only `dist-netlify/`; it rejects missing cloud API URL configuration and excludes the Node server bundle and source maps. This is not a Netlify deployment and does not supply an Express API host. See `NETLIFY_DEPLOYMENT.md` for the required two-service arrangement and release checks.


## 14 December 2026 — deployment status re-check

- The static Netlify build path is unchanged: `npm run build:netlify` publishes only `dist-netlify/`. `netlify.toml` sends `/api` and `/api/*` to a deliberate JSON 404 because the Express API is not hosted by Netlify.
- CI injects `https://api.example.invalid` and a placeholder Supabase publishable key when preparing the artifact. It explicitly comments that the CI artifact is not deployable. Uploading that artifact is a packaging check, not a live deployment.
- The API is a separate Express Node service. Before the static site can serve real app traffic, a separately hosted API must be built and deployed with a real HTTPS origin, Supabase URL/service-role credentials and Redis URL held only on the server. The browser build receives only public `VITE_*` settings.
- The connected-app/plugin inventory has no Netlify integration or verified Netlify site. No site ID, domain, deploy history, environment-variable names/values, deploy hook or DNS configuration was retrieved. No Netlify site was created or modified.
- The optional GitHub staging workflow uses a Render deploy hook and remains disabled; it is not a Netlify deploy.
- No production build has been published to the user's Netlify site, no Express API has been deployed to a verified host, and no remote `/api/ready` or authenticated end-to-end smoke has been completed.

**Deployment status: NOT DEPLOYED.** Do not point Netlify at the current placeholder artifact or call CI artifact upload a production deployment.


## 14 December 2026 — connected Netlify verification update

The Netlify connector is now available and the project was created in the authenticated team.

- Project: `mindspool` (site ID `c590f10a-8c9f-474a-aac3-8552b9220a8a`).
- Project dashboard: https://app.netlify.com/projects/mindspool
- Site hostname: `mindspool.netlify.app`; team SSO protection is enabled.
- The project has no published deploy and no site-scoped environment variables. The deploy history query returned zero deploys and the current published deploy is empty.
- No verified API origin or shared Redis endpoint has been provided to this deployment. The static build cannot serve the Express API; `/api` and `/api/*` intentionally return JSON 404.
- The Netlify deployment helper returns a CLI command for the owner to run in the checked-out repository; it does not itself publish the site. No production deployment has occurred.
- PR #64 merged the `.netlify/` ignore rule as `6908833e32890e4b56d262db18427dfd6434c7f7`; exact-head CI run #3835 passed.
- The GitHub repository is still configured with `arena/7af7488e-brain-drain-redit` as its default branch. The connected GitHub tools expose repository reads and code/PR operations but not the repository-settings write needed to change that setting.

**Current deployment decision: NOT DEPLOYED.** Do not publish the CI placeholder artifact or point the app at a fabricated API URL. First deploy and verify the Express API with Supabase and shared Redis, then configure only the public browser variables on Netlify and run a real Netlify build plus remote smoke tests.
