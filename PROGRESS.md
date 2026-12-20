# MindSpool Engineering Progress

## 30,000-user synthetic simulation, local reference benchmark & hardening — 19 December 2026

All runs below are local, isolated, and synthetic (zero connected Supabase access, zero mutations, zero production/staging flags changed).

- [x] Added reproducible local harnesses: `scripts/simulate-30k-users.ts` (30,000 synthetic users across 9 core subsystems), `scripts/simulate-30k-http.ts` (30,000 concurrent HTTP requests against the local Express app in dev mode), and `scripts/benchmark-competitors.ts` (local comparison against classic published algorithmic reference proxies — chronological, Reddit-style Hot, HN-style Gravity, binary Wilson lower bound, greedy relevance; not proprietary competitor systems).
- [x] Fixed cycle silent-drop (1,800 comments dropped in 30k-thread sim) and deep-thread stack overflows (depth 5,000 / 15,000) in `lib/comment-tree.ts`.
- [x] Fixed `Object.prototype` key crashes (`__proto__`, `constructor`, `toString`, `valueOf`, `hasOwnProperty`), duplicate custom-reaction users, and negative/NaN legacy count propagation in `lib/post-votes.ts`.
- [x] Fixed negative `kept` stats in `squash`, duplicate node IDs on colliding combined merges, and self-referencing `forked_from_node_id` in `lib/branch-merge.ts`.
- [x] Replaced recursive DFS in `lib/brain-validator.ts` with iterative explicit-stack colored DFS (fixes stack overflow at depth 10,000 / 15,000).
- [x] Normalized UUIDs, long hex tokens, and numeric path segments in `api-server/src/lib/latency-metrics.ts` and capped bucket cardinality (default 250 with `OTHER` overflow). Live 30k-HTTP route cardinality dropped `426 → 16`; heap delta dropped `+26.3 MB → +8.0 MB` (−70%).
- [x] Routed `cite` through `safeUrl()` and rejected backslashes/control chars in `lib/sanitize-html.ts` and `lib/safe-href.ts`; rejected dotless single-word hosts (`localhost`, `foo`) in `lib/safe-href.ts`.
- [x] Added `Cache-Control: no-store` on `/api` body-parser 400/413/415 errors and centralized error responses in `api-server/src/app.ts` (`missingCacheControl` dropped to `0` across 30k HTTP requests).
- [x] Tightened `validateUuid()` in `api-server/src/lib/validators.ts` to canonical `8-4-4-4-12` format; guarded `lib/mission-stats.ts` against non-finite `progress`; added circular/`BigInt`-safe `safePayloadKey()` in `lib/offline-sync.ts`; stripped trailing prose punctuation and validated URLs in `lib/source-links.ts`; validated stored role/visibility values in `lib/room-logic.ts`.
- [x] Replaced O(N² × W) `.filter()`/`.slice()` rolling-window scans with incremental `Map` counts in `lib/tsrg/feed-pipeline.ts` (`diversifyOffline` 1,000 candidates: `66.43 ms → 6.26 ms`; 30k users: `5,118.9 ms → 2,848.2 ms`) and `lib/tsrg/live-v1.ts` (`N=1000`: `14.273 ms → 3.477 ms`, 4.1× faster).
- [x] Added opt-in `interleaveSnapshot()` (weighted deficit round-robin) in `lib/tsrg/snapshot-allocation.ts` delivering `{ top: 14, rising: 3, fairness: 2, discovery: 1 }` in slots 0–19 while preserving `allocateSnapshot()`'s contract untouched. (Wiring into live feeds remains gated behind existing TSRG release interlocks.)
- [x] Bounded dev/single-instance `createInMemoryLimiter` bucket map (`MAX_IN_MEMORY_BUCKETS = 50_000`) with expired-entry pruning and oldest-entry eviction in `api-server/src/lib/rate-limit.ts`.
- [x] Verified gates: `simulate-30k-users.ts` (`findingCount: 0`), `simulate-30k-http.ts` (0 unexpected 500s, 0 non-JSON errors, 0 missing `Cache-Control: no-store`, heap delta `+8.0 MB`), `npm test` (**392/392 test files, 1,899/1,899 tests passed** in 333.73s), `npm run lint` (0 errors, 0 warnings), `npm run typecheck`, `npm run build` (0 warnings), `npm run budget` (all budgets respected), `npm run security:audit` (0 vulnerabilities).
- [x] Resolved all 5 `react-hooks/set-state-in-effect` warnings in `BrainDrawer.tsx` and `BrainWorkspacePanels.tsx` using render-time scope synchronization (and cleared `brainLists` on sign-out when `ownerId` becomes `null`), added `.ts` extension to `./lib/build-version.ts` in `vite.config.ts` (eliminating Vite's native configLoader warning), and made `cleanElement()` in `lib/sanitize-html.ts` iterative (post-order stack) with a 2,500-level deep-nesting regression test.
- [x] Hardened TSRG live-path edge cases (`8ff777c`): strict snapshot page invariants (unique IDs, monotonic `position > afterPosition`, `position <= nextPosition`, `items.length <= limit`) and mid-flight expiry returning `404 SNAPSHOT_NOT_FOUND` instead of `400 SNAPSHOT_CURSOR_INVALID` in `api-server/src/routes/feed-snapshots.ts` and `api-server/src/lib/tsrg-snapshot-store.ts`; `safeCount()` normalization in `api-server/src/routes/feed.ts` `fetchTsrgFeedPage()`. Source-owned release interlocks remain default-off.
- [x] Fixed Report-Only CSP violations breaking Browser E2E on Firefox and WebKit (`8ff777c`): moved `@keyframes bd-loader` out of inline `<style>` in `ui/connection-loader.tsx` into `index.css` (exact bit-for-bit match to Firefox's reported hash `sha256-xQTS7u5Pk8soEkXYEse0hczQAjxRKI7Go5nWtxTZYOs=`) and removed `frame-ancestors` from `buildCspReportOnly()` only (CSP3 forbids it in report-only policies; enforced `buildCsp()` retains `frame-ancestors`).
- [x] GitHub Actions CI on PR #140 (`8ff777c`): **PASS** across `Browser E2E (Chromium + Firefox + WebKit)` (`2m17s`), `Lint + Typecheck + Test + Audit + Build` (`2m41s`), `PostgreSQL 17 TSRG Snapshot Create/Read/Revocation Concurrency` (`33s`), `PostgreSQL 17 Binary Comment Vote Concurrency` (`30s`), and `Encrypted PostgreSQL Backup + Isolated Restore Acceptance` (`26s`). (`Docker Build + Runtime Smoke Test` and `Supabase Preview` skipped.)
- [x] Audited all API routes (`api-server/src/routes/*.ts`) for auth, validation, gating, and `Cache-Control: no-store`: added missing `Cache-Control: no-store` to `POST /api/personality/submit` and `GET /api/personality` in `api-server/src/routes/personality.ts` with regression assertions. Also confirmed `api-server/src/routes/personality.ts` targets `personality_results` (present on staging, absent on primary which retains legacy `personality_tests`).
- [x] Hardened Cloudflare Workers runtime & asset preparation: reused `buildCsp()` from `lib/csp.ts` inside `worker/index.ts`, added strict HTTPS-origin validation, `CANONICAL_ORIGIN` host-header protection via `safeRequestOrigin()`, XML-escaped `sitemap.xml`, `HEAD` support for `/sitemap.xml`, `/llms.txt`, and `/data-quality`, `Retry-After: 60` on maintenance 503 responses, fixed HMAC key-import rejection poisoning & whitespace-only secret bypass in `worker/rate-limit-store.ts`, hardened corrupted-counter recovery & numeric type checks in `worker/rate-limit-counter.ts`, expanded `.assetsignore` & validated `CSP_FRAME_ANCESTORS` in `scripts/prepare-cloudflare-assets.mjs` (with `tests/cloudflare-assets.test.ts`), and expanded CI's local Wrangler runtime smoke test to verify `GET`/`HEAD /sitemap.xml`, `/llms.txt`, and `/data-quality`. (Live Cloudflare account deployment/secrets/DNS remain owner-controlled; Cloudflare connector is unsupported in Arena.)
- [x] Hardened Node, Netlify, and auth-middleware runtime parity: added `Cache-Control: no-store` on `requireAuth` 401/502/500 responses (`api-server/src/middleware/auth.ts`), added `Cache-Control: no-store` + `Retry-After: 60` on maintenance 503 responses and XML-escaped `/sitemap.xml` origin (`server.ts`), added `MAINTENANCE_MODE` gate, `CANONICAL_ORIGIN`, `Retry-After`, `205` null-body handling, and safe JSON `503` error fallback around `expressHandler` (`netlify/functions/api.mts`), and aligned `scripts/prepare-netlify-site.mjs` artifact exclusions (`*.ts`, `*.tsx`, `.dev.vars*`, `wrangler.*`, `.assetsignore`) and validated `CSP_FRAME_ANCESTORS` with Cloudflare.
- [x] Hardened Supabase PostgREST client (`api-server/src/lib/supabase.ts`): added `appendRequiredMatchParams()` to refuse unfiltered `UPDATE`/`DELETE`/`DELETE-NOT-IN` calls with an empty `match`, and fixed backslash-before-quote escaping in `deleteNotIn` (`not.in.(...)`) with regression tests in `api-server/src/lib/supabase.update-matching.test.ts`.
- [x] Fixed local post hide/report/search state pain points (`lib/local-post-prefs.ts`, `lib/local-post-prefs.test.ts`, `feed/PostCard.tsx`, `pages/HomeFeed.tsx`, `pages/SearchPage.tsx`): added safe JSON string-array parsing, `Set` lookup, 500-item bound, strict write-failure detection, and live `bd:hidden-posts-changed` + cross-tab `storage` sync so hiding a post immediately removes it from `HomeFeed` without a refresh. Documented full prioritized plan in `docs/PAIN_POINTS_AND_PLAN_2026-12-19.md`.
- [x] Completed Wave 2 safe refactors: consolidated `parseSupabaseErrorBody()` into `api-server/src/lib/http-errors.ts` (+ `http-errors.test.ts`) across all 11 route files (`dist/server.cjs` `330.3kb → 328.9kb`), migrated `Dashboard.tsx`, `RuntimeEngine.tsx`, `pages/HomeFeed.tsx`, `lib/analytics.ts`, `lib/cold-start-content.ts`, and `lib/hive-mind.ts` to `safeStorage`, and added `scripts/verify-api-rpc-contract.mjs` (56/56 unique API RPC bindings verified).
- [x] Completed Wave 2 follow-up: migrated `auth/AuthContext.tsx`, `hooks/use-mission-reminders.ts`, and `runtime/BrainChatRuntime.tsx` (+ `Array.isArray(saved.pathNodeIds)` guard) to `safeStorage`, and extracted pure config modules `feed/post-creator-config.ts` and `runtime/realtime-session-config.ts` (zero behavior change).
- [x] Read-only connected Supabase re-verification (19 December 2026; zero mutations): recorded full 56-RPC and table contract matrix in `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-19.md` (25 RPCs in both, 25 staging-only, 1 primary-only `read_brain_detail_v2`, 5 proposal-only absent from both).
  - Primary `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`): `ACTIVE_HEALTHY`, Postgres `17.12.0.002`, 37 recorded migrations, 52 public tables, 0 tables without RLS, 0 direct `anon`/`authenticated` table grants, 58 public functions / 50 `SECURITY DEFINER` (0 executable by `anon`/`authenticated`), 27/27 feature flags OFF, 2 Auth users, `password_hibp_enabled: false`, `site_url: http://localhost:3000`, `mailer_autoconfirm: true`, `supabase_admin` default ACLs still grant `anon`/`authenticated` on `S`/`f`/`r` (`postgres` default ACLs are clean), dev branch `main` still `MIGRATIONS_FAILED`.
  - Staging `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`): `ACTIVE_HEALTHY`, Postgres `17.12.0.002`, 83 recorded migrations, 73 public tables, 0 tables without RLS, 0 direct `anon`/`authenticated` table grants, 77 public functions / 70 `SECURITY DEFINER` (0 executable by `anon`/`authenticated`), 27/27 feature flags OFF, 0 Auth users, `supabase_admin` default ACLs still grant `anon`/`authenticated` on `S`/`f`/`r`.
- [ ] External owner-controlled gates remain open (PR #140 remains draft per `AGENTS.md`; step-by-step commands in `docs/OWNER_EXECUTION_RUNBOOK_2026-12-19.md`): branch protection on `main` (HTTP 403 reading via integration token), primary/staging migration reconciliation, `supabase_admin` default ACL cleanup, leaked-password protection & Auth `site_url`/`mailer_autoconfirm` production configuration, primary-derived encrypted backup/restore rehearsal, real two-account signed-JWT staging acceptance, Cloudflare/Netlify secrets/deploy, credential/history cleanup, and explicit owner flip of source release interlocks. (GitHub default branch confirmed `main` on 19 Dec 2026.)

## Latest verified checkpoint — 18 December 2026

This section supersedes earlier dated status statements below where branch, database, or hosting state has since changed. Historical entries remain for traceability.

### Repository and CI

- [x] GitHub default branch and integration target are both `main`; current merge commit is `9aa260fa16d0592a36c4b699f664b4681df82337`.
- [x] Merge PR #117, `fix: make local messaging reliable`, into `main`. It refreshes local IndexedDB-backed message history after writes, preserves stable IDs for uncertain retries, prevents duplicate in-flight sends/conversation creation, enforces the message length contract, disables unsupported base64 photo attachments, and safely renders legacy data-URI messages.
- [x] Exact PR-head CI run [50280261178](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50280261178) passed quality/lint/typecheck/tests/audit/build, PostgreSQL 17 TSRG snapshot concurrency, PostgreSQL 17 binary comment-vote concurrency, encrypted disposable PostgreSQL backup/restore, Docker runtime smoke and Chromium/Firefox/WebKit E2E.
- [x] Post-merge `main` CI run [50281292375](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50281292375) passed all six jobs: quality/build, browser E2E, Docker runtime, PostgreSQL 17 TSRG snapshot concurrency, PostgreSQL 17 comment-vote concurrency and encrypted disposable backup/restore.
- [ ] Protect `main` with required status checks; the branch is currently not protected.

### Connected Supabase state — read-only verification

- [x] Primary `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`) and staging `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) both report `ACTIVE_HEALTHY`.
- [x] Primary and staging Supabase projects both report `ACTIVE_HEALTHY`. The primary project's separate Supabase development branch `main` still reports `MIGRATIONS_FAILED`; a non-destructive rebase attempt did not clear the status. No reset was attempted because Supabase warns it can discard untracked schema/data.
- [x] Primary has 37 recorded migrations; staging has 83. They remain materially divergent and staging must not be copied wholesale into primary.
- [x] Compare repository migration filenames with both live ledgers. Several logical migrations are recorded under different versions: for example, the source Brain snapshot/collaboration migration is `20261213130000`, while primary records `20261215123049` and staging `20261215122521`; the API-only access reassertion source is `20261214080000`, while primary records `20261215121903` and staging `20261215121625`; the private TSRG snapshot source is `20261213170000`, while staging records `20261215134827`; and the post-only weighted-vote source `20261215120000` is recorded on staging as `20261215135240` but is absent from primary. Matching migration names do not prove byte-for-byte SQL equivalence. Do not replay, rename, mark applied or repair migration history by guessing.
- [x] Primary lacks `posts.visibility`, `posts.community_id`, `reactions.tier`, `reactions.reaction_tier_source`, `post_flag_state`, `post_moderation_state`, `user_blocks`, TSRG snapshot/evidence tables, `tiered_post_votes`, and `community_members.membership_status`. Staging contains these newer structures, but this does not establish migration safety or feature readiness.
- [x] Both projects have 27 server feature-flag rows and zero enabled values. Source-owned release gates for shared posts, comments, messaging, Stories, Circles, Following, weighted votes, Brain snapshot/collaboration and TSRG remain false.
- [x] Read-only privilege check: zero direct `anon`/`authenticated` public table-grant rows and zero public tables without RLS on either project.
- [ ] Resolve `supabase_admin` default-ACL ownership: its public-table defaults still grant `anon` and `authenticated`. The current SQL session is non-superuser `postgres` and is not a member of `supabase_admin`; an authorized owner/operator must remove and verify these defaults.
- [ ] Enable leaked-password protection in the primary Supabase Auth settings and re-run the security advisor. The connected toolset has no Auth configuration setter.
- [ ] Complete a primary-derived encrypted recovery rehearsal covering database, Auth configuration/users and Storage bytes. The CI backup/restore job is disposable PostgreSQL only.
- [ ] Complete real signed-JWT two-account authorization tests. Staging currently has zero Auth users; do not use the two existing primary Auth accounts as test fixtures.

### Stories, Circles and Real Human Coordination

- [x] Both projects have a private `stories-media` bucket capped at 10 MiB with the reviewed media MIME allowlist; both have a public `profile-media` bucket capped at 2 MiB.
- [x] Aggregate-only verification found zero Story rows, zero Story media objects, zero upload-registry entries, zero cleanup jobs and zero Brain collaboration grants on both projects.
- [ ] Exercise a real Storage upload, signed read, owner-only delete, expiry cleanup and two-account object-isolation path in staging after test identities and API runtime are available.
- [ ] Verify real owner/expert Supabase Auth sessions for Brain library grants, scoped reads, commit/review/merge, revocation and stale-head conflict recovery before enabling collaboration.
- [ ] Reconcile Circle membership and visibility schemas before discovery, joining or Circle feed reads are enabled.

### TSRG and voting

- [x] Preserve the source-level fail-closed shared-feed and live-TSRG interlocks; no server flag can override them.
- [x] Keep post commitment tiers distinct from binary comment votes; the same-side/cross-side comment-cohort prototype remains offline-only.
- [ ] Resolve the weighted-agreement cold-start discontinuity only through a controlled, consistently parameterized offline comparison and independently reviewed outcome labels. Do not choose an uncalibrated prior or alter live weights by guesswork.
- [ ] Complete provenance-backed domain outcomes, exposure-qualified fairness, measured velocity, eligibility, cursor/page adapter and privacy/opt-out inputs before wiring the 70/15/10/5 allocator to HomeFeed.
- [ ] Reconcile primary schema and run real viewer-bound snapshot authorization/revocation tests before any TSRG source gate or flag is enabled.

### Netlify and production operations

- [x] The existing Netlify `mindspool` site is present; the latest inspection found zero deploys, zero site variables and zero team variables. SSO is required for all deploy contexts.
- [x] CI validates the Netlify static artifact and bundles the Express API Function, but this is not a live deploy or live readiness test.
- [ ] Configure reviewed browser variables and server-only `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, and other required Function secrets in Netlify. Do not put privileged secrets in `VITE_` variables or GitHub source.
- [ ] Verify the shared Redis endpoint, Function `/api/healthz` and `/api/ready`, authentication, rate limiting, same-origin routing, SSO preview access, monitoring and rollback on a deploy preview. Production deployment remains deferred.

**Release decision:** repository CI and the local messaging repair are verified; MindSpool is not production-ready. Keep shared feed, live TSRG, weighted voting, shared Stories, Circles and Brain collaboration disabled until their individual schema, authorization, storage, recovery and real-browser acceptance gates pass.


This checklist records verified repository work and remaining acceptance gates. A checked item means the change is present and its stated verification was completed; it does not imply that a separate connected-service or deployment gate has passed.

## Repository and workflow baseline

- [x] Historical early-audit baseline: GitHub initially used an Arena branch as the repository default. This was superseded on 18 December 2026; the current GitHub default and integration branch is `main`. See the latest verified checkpoint above.
- [x] Identify and exclude the divergent legacy Firebase/Mind/Topics runtime from the active Supabase/MindSpool branch.
- [x] Import the mirrored engineering skill libraries from the legacy tooling branch without importing legacy runtime code.
- [x] Add current MindSpool-specific engineering rules and this release checklist.
- [x] Update ignore rules so both mirrored skill libraries are tracked.

## Verified repository changes

- [x] Merge the MindSpool roadmap cover correction (PR #38): hero, title, summary and document ID now use the MindSpool identity.
- [x] Close the obsolete Android APK workflow PR (#1) after verifying the repository has no Android/Gradle project or root Gradle wrapper; record why workflow-only edits cannot build an APK.
- [x] Remove the orphaned duplicate SQL fragment in the Brain collaboration proposal that caused a PostgreSQL syntax error (PR #39 branch, commit `bbb0692`).
- [x] Normalize the initial Brain repository snapshot with the same validator used by later syncs, fixing first-sync `updated`/ `unchanged` inconsistency (commit `5515875`).
- [x] Fix the auth race-test session mock type and the local Brain branch rename callback dependency (commits `1d70b96` and `98cfd36`).
- [x] Run PR CI for commit `98cfd36`: lint, typecheck, unit/integration tests, dependency audit, production build, Chromium/Firefox/WebKit E2E, PostgreSQL 17 comment-vote concurrency and Docker runtime smoke all passed. Staging deployment was skipped.
- [x] Correct the Real Human Coordination architecture note to distinguish implemented owner snapshot-CAS code from the still-disabled and unverified connected Supabase capability (commit `0bf00d8`).
- [x] Merge PR #40: restore 319 mirrored engineering skills in `.agents/skills/` and `.claude/skills/`, add MindSpool-specific `AGENTS.md` and release checklist, and exclude the reference libraries from application lint. Exact-head lint/typecheck/tests/audit/build, Docker smoke and Chromium/Firefox/WebKit E2E passed; staging deploy was skipped.
- [x] Merge PR #43: add non-overridable source-owned release approvals for Brain snapshot CAS, Brain collaboration, mentorship mutations and feed-interest opt-in. Mentorship mutations require source + deployment + database gates; feed-interest opt-in requires source + DB gates. Opt-out and clear remain available. Exact-head quality, Docker and browser E2E passed; staging deploy was skipped.
- [x] Merge PR #44: remove the last Settings consumer of legacy topic-overlap recommendations, keep a truthful Circle-discovery paused state, remove unused topic-overlap hooks, and preserve independent username-search/follow APIs. Exact-head quality, Docker and browser E2E passed; staging deploy was skipped.
- [x] Audit the reviewed API surfaces: shared posts/comments/Circles/Stories/messaging/habits/Following remain source-gated; post reaction legacy route is a hard `503`; owner-only private reads and privacy-erasure paths remain available. Mentorship and feed-interest opt-in now have explicit source gates.
- [x] Merge PR #41: local Stories now purge expired/invalid records and embedded media on load, and schedule a refresh at the nearest expiry while the feed remains open. Exact-head push and PR CI passed lint, typecheck, unit/integration tests, audit, build and Chromium/Firefox/WebKit E2E; PR CI Docker smoke passed. Staging deployment was skipped.
- [x] Merge PR #42: the bug-report dialog now accurately says **Save Report**, confirms a local browser save only after the write succeeds, preserves existing reports, and reports storage failures without claiming delivery to support. Exact-head push and PR CI passed lint/typecheck/tests/audit/build and Chromium/Firefox/WebKit E2E; Docker smoke passed on PR CI. No server submission endpoint is claimed.

## Active branch verification

- [x] PR #47 adds the deterministic 70/15/10/5 TSRG allocation primitive and unit tests; exact-head lint/typecheck/tests/audit/build, Docker smoke and browser E2E passed. The allocator is a pure primitive and is not yet wired to the live feed.
- [x] PR #48 fixes privacy opt-out behavior when the optional personalization schema is absent; exact-head lint/typecheck/tests/audit/build, Docker smoke and browser E2E passed.
- [x] PR #46 hardens the primary/staging Supabase security surface and records schema reconciliation; exact-head quality, Docker and browser E2E checks passed. Supabase Preview was skipped.
- [x] PR #49 adds legacy-schema-compatible Circle ownership transfer and membership exit; exact-head quality, Docker and browser E2E checks passed. Supabase Preview was skipped.
- [x] PR #39's voting/TSRG work is included in PR #52: post-only weighted-vote API contract, separately gated binary comment-vote API and disabled UI, PostgreSQL 17 concurrency test, SQL proposals, offline comment-cohort aggregation and offline human-contribution scoring. PR #39 exact-head lint/typecheck/tests/audit/build, Docker smoke, browser E2E and PostgreSQL 17 concurrency checks passed; staging deployment was skipped. None of the proposal SQL has been applied to connected databases.
- [x] PR #51's owner-controlled Brain collaboration v1 is included in PR #52: per-Brain grants, scoped access, revocation, durable branches/commits/change requests, review and owner-only merge. PR #51 exact-head quality, Docker and browser E2E checks passed; staging deployment was skipped. Its migration was tested in rollback transactions only and has not been applied to connected databases.
- [x] PR #52 merged the Supabase-first application tree, PR #39 voting/TSRG work, PR #46/#49 remediations and PR #51 Brain collaboration into `main` as `48cb58b02103be9601d271ef246f3e28c4df8572`. Exact-head PR CI run #3509 passed quality, browser E2E, PostgreSQL voting concurrency, encrypted disposable PostgreSQL backup/restore and Docker smoke. Supabase Preview/staging deployment was skipped; connected-service gates remain separate.
- [x] Verified `main` at merge commit `48cb58b02103be9601d271ef246f3e28c4df8572`. The GitHub repository default-branch setting still points to `arena/7af7488e-brain-drain-redit`; the connected GitHub tool cannot change repository settings.


## Deep TSRG v2 follow-up (merged PR #54)

- [x] Add a forward-only migration proposal that defaults existing and new posts to `private`, requires Circle association consistency, creates two-way block edges, and seeds all posts as pending moderation. Not applied to either connected Supabase project.
- [x] Add one private `can_view_post_v1` authorization predicate shared by the service-role candidate RPC and every snapshot-page read. It checks author/viewer Auth standing, audience, current Circle membership, two-way blocks and moderation state before ranking/serving.
- [x] Add atomic, idempotent snapshot creation and bounded page reads that re-check current access; revocations are skipped without revealing IDs or counts. Add HMAC cursors bound to viewer, snapshot, position and expiry.
- [x] Add whole-snapshot 70/15/10/5 quota allocation, deterministic underfill redistribution and duplicate suppression; no unsupported Rising/Fairness exposure signals are fabricated.
- [x] Add append-only, source-versioned domain evidence events and a private derived view. Brier calibration is null until 20 resolved predictions; verified, contested, debunked and honest-error outcomes remain separate. These metrics do not yet affect ranking.
- [x] Add pure and PostgreSQL migration-chain tests for private defaults, authorization, snapshot replay/revocation, evidence calibration, least-privilege grants and RLS. Exact-head PR CI run #3679 passed all 308 test files, lint (zero errors, one warning), TypeScript, zero-vulnerability audit, production build, Netlify artifact upload, Docker runtime smoke, encrypted disposable PostgreSQL backup/restore, Chromium/Firefox/WebKit E2E and PostgreSQL 17 voting concurrency.
- [x] Add explicit Private/Public/Circle composer selection, private default for legacy/offline posts, Circle association validation and a service-role-only idempotent post writer. New posts remain pending moderation; live publishing is not enabled.
- [ ] Integrate the snapshot store into the `/feed` request path and build measured Top/Rising/Fairness/Discovery candidate pools before enabling the feed.
- [x] Run synthetic two-account SQL authorization acceptance in rollback transactions on both connected Supabase projects: private/public/Circle, pending moderation, guest access, Circle membership revocation in an existing snapshot, both block directions, banned/deleted accounts, candidate filtering and snapshot revalidation all passed. No users/schema/migration rows were retained.
- [ ] Run real signed-JWT/PostgREST two-account acceptance; apply the migration only after primary/staging ledger reconciliation and a real connected primary backup/isolated restore.
- [x] Add a source-gated moderator decision API and append-only audit RPC proposal with recent-auth, verified-admin allow-list, server-derived actor UUID, idempotency and PostgreSQL tests (PR #71). Live moderator UI/role provisioning, connected migration, operational acceptance and two-account verification remain open; all new-post visibility gates stay closed.
- [x] Add bounded snapshot cleanup/retention through an indexed, service-role-only cleanup RPC and opportunistic post-insert trigger (PR #56; migration is not applied).
- [x] Add adversarial PostgreSQL 17 snapshot create/read, viewer-isolation, permission-revocation and cleanup-concurrency tests (PR #67); extend them with moderation decision/audit and idempotency-lookup cases (PR #71 and PR #74). The live connected projects remain unmodified.
- [ ] Build independent exposure telemetry before claiming the 10% Fairness pool is functional; build a measured velocity source before claiming Rising is functional.
- [ ] Keep shared feed, live TSRG, audience selection, Circle publishing and reputation-based ranking disabled until all connected-service and deployment gates pass.

## Connected Supabase work verified on 13 December 2026

- [x] Applied the six forward-only primary security remediation migrations to primary and staging: revoke legacy SECURITY DEFINER execution, move policy helpers to the private schema, move `pg_trgm` to extensions, restrict direct content-table access, disable the obsolete identity provisioner, and create default-off server feature flags.
- [x] Applied Circle membership-exit compatibility to primary and staging. Primary uses legacy owner/admin/moderator/member roles; staging preserves its existing steward/contributor implementation. Synthetic transfer/leave tests ran inside transactions and rolled back. RPC execution is service-role-only.
- [x] Revoked stale anon/authenticated DML grants on primary `app_admins` (RLS had no policies); preserved existing service-role access and verified effective privileges. The same migration is idempotent on staging, where the table is absent.
- [x] Optimized 31 primary RLS policies by wrapping direct stable `auth.uid()` calls in scalar subqueries; exact migration was first rehearsed in a rollback transaction. Direct-call count is now zero on primary and staging.
- [x] Added leading-column indexes for missing foreign keys on both schema variants. The migration checks for an existing valid leading-column index before creating one; advisor now reports zero unindexed foreign keys on both projects.
- [x] Confirmed 26 server feature flags are present and disabled. Source-owned gates remain non-overridable.
- [x] Security advisor returned zero critical findings after remediation. Performance advisor now reports zero warnings on staging; primary retains 9 multiple-permissive-policy warnings requiring semantic consolidation review. Unused indexes are not removed without representative workload evidence. Leaked-password protection remains a Dashboard-level Auth setting requiring owner action.
- [x] Add source-only snapshot-page authorization for current audience, bilateral blocks, Circle membership and moderation state, plus a gated moderator decision/audit API (PRs #67, #71 and #74). [ ] Apply only after reconciliation and prove the controls across every legacy content route with real two-account Supabase Auth/PostgREST tests; source/CI checks are not live authorization proof.

## Connected Supabase and authorization — release blockers

- [x] Re-establish supported primary-project database access on 13 December after earlier catalog timeouts. Primary and staging table inventories, migration records, function privileges and security findings were inspected. Continue the full ordered migration/function/policy reconciliation below; do not infer staging parity from table names alone.
- [x] Read-only staging inventory: 58 public tables and 65 applied migration names, all matching repository migration names after stripping numeric prefixes. Migration ledger version/order still differs and requires ordered reconciliation; primary was separately inspected on 13 December and is not schema-equivalent to staging.
- [x] Read-only primary/staging security inventory: the legacy primary schema and newer staging schema differ. Content visibility, post-to-Circle association, bilateral blocks and moderation authorization are not yet complete. Service-role access bypasses RLS; all shared content routes remain source-gated until a centralized authorization boundary is implemented.
- [x] Read-only staging voting inventory: weighted vote read/write RPCs are `SECURITY DEFINER`, fixed search path and service-role-only, but accept both `post` and `comment` targets. Binary comment vote RPCs are absent. PR #39 supplies a post-only weighted proposal and separate binary comment-vote proposal; neither has been deployed.
- [ ] Reconcile primary and staging table definitions, constraints, indexes, triggers, RLS policies, effective grants, RPC bodies, function owners/search paths and every privileged writer against repository source. The 15 Dec catalog comparison now records 4 primary-only tables, 24 staging-only tables and 14 shared tables with column/type drift; it does not yet compare every policy/index/function/grant definition.
- [ ] Establish an encrypted primary backup and restore it into an isolated PostgreSQL 17 environment. Verify representative data, migration history, grants, functions and rollback/recovery procedures.
- [ ] Design and implement one centralized content-authorization boundary for service-role routes and privileged RPCs. It must enforce visibility/audience, Circle membership, bilateral blocks, account restrictions, moderation/deletion state and parent visibility before reads, writes, ranking and idempotency receipt replay.
- [x] Add source-only proposals for post audience/visibility, bilateral blocks, moderation state and an append-only moderation decision log, tested in disposable PostgreSQL 17 (PRs #67 and #71). [ ] Verify the final post-to-Circle association and report/decision data structures against the reconciled canonical schema, then apply only through a separately approved forward migration.
- [ ] Reconcile deployed weighted-reaction RPCs to the reviewed post-only contract. Preserve historical records; weighted commitments must reject comment targets.
- [ ] Apply the binary comment-vote schema/RPC only after reviewed migration sequencing, backup/restore and real connected acceptance tests.
- [ ] Run independent two-account Supabase Auth/PostgREST tests for ownership, private/public/Circle access, bilateral blocks, moderation, comments, votes, retries, revocation and account switching.
- [ ] Decide durable operation-receipt retention and deletion semantics; verify idempotency behavior after content/account deletion.
- [ ] Complete real backup recovery, staging migration, post-migration schema/grant inspection, rollback drill and owner-approved staging deployment before any production promotion.

## TSRG and feed behavior — release blockers

- [ ] Wire an authorization-filtered server candidate pipeline to the live feed; the current bounded-page scorer is not a complete globally stable feed.
- [ ] Implement the intended 70/15/10/5 Top/Rising/Fairness/Discovery allocation with eligible source pools, stable pagination, deduplication and explicit ranking provenance.
- [ ] Define exposure-qualified fairness metrics, privacy/opt-out behavior, anti-brigading evidence, incremental aggregates, cache invalidation and measurable latency/query budgets.
- [ ] Calibrate ranking coefficients on held-out data and measure manipulation resistance, cold-start behavior, drift and subgroup errors. Never label ranking as truth or capability proof.
- [ ] Keep live TSRG and shared-feed gates off until all authorization, data provenance and connected tests pass.

## Stories, Circles and Real Human Coordination

- [x] Preserve Stories composer/viewer and local image/video/file composition; local 24-hour expiry cleanup now removes expired rows/embedded media both on load and while the feed remains open. Shared media authorization, signatures, size limits and server cleanup still require connected acceptance.
- [ ] Validate Stories offline failure recovery and connected shared-media authorization, expiry and deletion against the real storage policies.
- [ ] Complete connected shared-Story authorization, signed media access, expiry and deletion only after storage policies and owner/account boundaries are verified.
- [ ] Keep Circles as the user-facing replacement for Topics; verify all legacy URLs, composer classifications and membership paths without removing compatibility fields prematurely.
- [x] Implement the source-gated Brain collaboration API and branch/commit/proposal/merge authorization path with mocked/isolated tests. [ ] Complete connected owner-to-expert two-account acceptance for grants, revocation, read/comment/contribute/review scopes, isolated branches, stale-head conflicts, proposals and owner-only merge.
- [ ] Keep Brain snapshot-CAS and collaboration database/application gates off until primary schema reconciliation, backup/restore and real two-account authorization acceptance pass.
- [ ] Implement a reviewed signed private-media path before sharing Brain attachments; current shared snapshots intentionally exclude private attachments.
- [ ] Complete branch-aware local Brain editor loading/saving and verify local branches are not represented as server branches.

## Product quality and operations

- [x] Verify contact and Gmail discovery remains in Settings and absent from the main feed. Regression tests confirm HomeFeed has no discovery widgets, the Find Friends shortcut routes to Settings, and contact/Gmail matching remains explicitly paused pending a secure cross-account consent and matching service.
- [ ] Run the full offline-first acceptance pass across IndexedDB-backed edits, account switching, reconnect/retry and data-conflict recovery.
- [ ] Decide and implement server-enforced public/private profile visibility. Current Settings text describes the profile-privacy preference as local-only; public username search returns a limited public-profile projection and is not an account-privacy boundary.
- [ ] Audit all API routes for schema validation, authentication, rate limits, safe JSON errors, authorization and no-store behavior where sensitive.
- [ ] Run accessibility, keyboard, responsive-layout and real-browser regression checks on core Home, Stories, Circles, Brain Studio, Settings, messaging and notifications flows.
- [ ] Complete export, account deletion and cross-store erasure semantics with auditability and verified retention boundaries.
- [ ] Choose and implement a supported Android packaging path (Capacitor or native project) before re-opening an APK build workflow; do not treat the closed workflow-only PR as an APK deliverable.
- [x] Update README, PROGRESS, feed progress and schema-reconciliation release notes from exact-head CI plus current read-only connected-service evidence (15 December 2026). Continue to keep the production status explicitly NOT PRODUCTION-READY until live gates pass.

## Release decision

**Current status: not production-ready.** Repository CI can validate code and disposable infrastructure, but it does not prove the connected primary Supabase schema, service-role authorization, real two-account access, backup/restore or live deployment. Shared feed, shared Stories, live TSRG, weighted voting and collaborative cloud writes remain gated until their specific acceptance criteria pass.


## PR #54 merge and current release state — 13 December 2026

- [x] Squash-merge PR #54 into `main` as `03296dde1738b08276d107b892b8ab00ac0d8071`. The private-by-default audience migration, shared authorization predicate, audience-aware idempotent writer, moderation-pending state, snapshot RPCs/cursor adapter, append-only evidence ledger and tests are now in the mainline repository.
- [x] Exact-head CI run #3679 passed all five job groups: 308 test files; lint with zero errors and one warning; TypeScript; dependency audit with zero vulnerabilities; production build and Netlify-safe artifact; Docker build/runtime smoke; encrypted PostgreSQL 16 disposable backup/restore; Chromium/Firefox/WebKit E2E; PostgreSQL 17 binary-comment-vote concurrency.
- [x] Rehearse the complete PR #54 migration in explicit rollback transactions on primary and staging. Both schema variants accepted the migration. Synthetic two-account database acceptance passed in both projects for audience isolation, current Circle membership, stale-snapshot revocation, bilateral blocks, pending moderation, guest restrictions, banned/deleted accounts and candidate filtering. Follow-up checks confirmed no retained test users, new tables or migration ledger entry.
- [x] Close PR #39, #50 and #53 as superseded, not merged. PR #53's core voting code is already present in main; its divergent Arena history was not merged.
- [ ] Do not apply the PR #54 migration yet. Primary/staging migration histories and Stories/Circle schema remain divergent; a real connected primary backup/restore and signed-JWT/PostgREST acceptance are still required.
- [ ] Keep all shared-content, live TSRG, weighted-vote, binary-comment-vote, shared Stories and Brain collaboration flags disabled. Both connected projects still report these flags false; the PR #54 migration is absent from both migration ledgers.
- [ ] Wire persistent snapshots into the live `/feed` route only after measured candidate pools and authorization tests are complete. The current 70/15/10/5 allocator is a pure primitive; Rising/Fairness/Discovery are not yet measured live pools.
- [x] Implement the source-gated moderator decision endpoint, append-only audit RPC proposal and disposable PostgreSQL idempotency/concurrency tests (PR #71). [ ] Complete moderator UI/role provisioning, exposure telemetry, connected Stories Storage acceptance and Brain collaboration schema migration only after live schema/recovery checks.
- [ ] GitHub still reports `arena/7af7488e-brain-drain-redit` as repository default. All current integration PRs target `main`; changing the repository default branch remains a GitHub Settings action unavailable through the connected repository tools.


## PR #55 merge — TSRG signal semantics

- [x] Squash-merge PR #55 into `main` as `5838fb752dda36395e8c657b3a0e400eea5f9964`.
- [x] Rename the live-v1 weighted-agreement output from the misleading `quality` label to `supportSignal`; keep the numeric ranking formula unchanged and assert the neutral no-vote baseline.
- [x] Document that weighted agreement is support/stance only, not evidence quality, domain expertise or truth confidence. The feed route consumes ranked IDs only; the internal support signal is not returned as a client-facing quality claim.
- [x] Exact-head CI run #3689 passed lint, TypeScript, tests, zero-vulnerability audit, production build, Netlify-safe artifact, encrypted disposable backup/restore, PostgreSQL 17 voting concurrency, Docker runtime smoke and Chromium/Firefox/WebKit E2E.


## PR #56 snapshot retention follow-up — merged 14 December 2026

- [x] Add forward-only migration `20261213190100_tsrg_snapshot_retention_v1.sql` after PR #54's snapshot schema.
- [x] Add an indexed expiry scan, `FOR UPDATE SKIP LOCKED`, bounded manual cleanup (1–5,000 rows), service-role-only execute grant, and opportunistic cleanup of up to 100 expired snapshots on each new snapshot insert.
- [x] Add migration-chain tests for trigger cleanup, cascading snapshot-item deletion, and privilege/batch bounds.
- [x] Execute PR #54 and PR #56 migrations together inside explicit rollback transactions on both connected Supabase projects; both schema variants accepted the SQL. No persistent changes retained.
- [x] Merge PR #56 as `43b02d503e3a184d4a15e4a3bf486876793cec27` after exact-head lint, typecheck, tests, audit, build, browser E2E, Docker runtime, PostgreSQL 17 concurrency and encrypted disposable PostgreSQL restore acceptance passed. Staging deployment was skipped. The migration remains unapplied to both connected projects and no feed flag was enabled.


## 14 December 2026 — continuation and release checkpoint

- [x] Merge PR #57 as `9839f48bde6f013af65d8072b2a1aeb536f7c466`: repaired the mirrored proof-agent shell URL extraction and errexit counters; scheduled local Story cleanup from all local owners (including signed-out/inactive-account records); and removed misleading active people-discovery promises from Settings. Exact PR CI passed lint, typecheck, tests, audit, production build, Docker, browser E2E, PostgreSQL 17 concurrency and encrypted disposable restore.
- [x] Merge PR #58 as `c3a3e259a4cfa8fc8468eb50939d0ca2f770ae75`: aligned install metadata, Brain import errors, runtime and Brain Chat result-sharing text, sample conversation, Settings appearance labels and local export filename to MindSpool. Exact-head PR CI passed lint, typecheck, tests, dependency audit, production build, Docker runtime, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency and encrypted disposable restore. Staging deployment was skipped.
- [x] Re-read connected Supabase ledgers and catalogs on 14 December: primary remains 38 public tables / 23 migration records; staging remains 58 public tables / 75 migration records. All 26 named server feature flags are false in both projects.
- [x] Refresh primary/staging advisors on 14 December: primary has one Auth security warning (leaked-password protection disabled), three informational RLS-enabled/no-policy notices and nine multiple-permissive-policy performance warnings; no health findings. Staging has 34 informational RLS-enabled/no-policy notices and no performance or health findings. The RLS notices are not treated as public exposure without checking grants; privileged service-role paths still require route/RPC authorization.
- [x] Confirm source-only migrations `20261213170000_private_by_default_tsrg_snapshots_v1.sql` and `20261213190100_tsrg_snapshot_retention_v1.sql` exist in the repository and are absent from both connected migration ledgers. Their SQL was tested in rollback transactions and disposable CI, not persisted to either project.
- [ ] Reconcile primary/staging schema differences before applying any structural migration. Primary `user_follows` IDs are text while staging uses UUID; comments/community structures and tables differ. Do not replay the numbered repository chain blindly.
- [ ] Complete an actual encrypted backup and isolated restore of primary including Supabase Auth configuration/users and Storage object bytes. Disposable PostgreSQL CI restore is not this acceptance.
- [ ] Complete signed-JWT/PostgREST two-account HTTP tests for audience/visibility, Circle membership and revocation, both block directions, moderation decisions, comments, votes, Brain grants/revocation, account switching and idempotent retries.
- [ ] Build the moderator UI, provision authorized moderator roles, apply the reviewed audit migration after schema/recovery reconciliation, and complete real two-account operational-audit acceptance before pending-moderation posts can become visible. The source API and disposable SQL tests are implemented, but the route remains hard-disabled.
- [x] Add a separate disabled chronological snapshot transport with persisted storage, signed viewer-bound cursor, idempotent retry recovery and read-time authorization checks (PR #74). [ ] Integrate it into the standard `/api/feed` and HomeFeed path, then implement measured Top/Rising/Fairness/Discovery pools, stable pagination, exposure-qualified fairness, privacy/opt-out, provenance and performance budgets. Do not present the one-bucket transport as the live 70/15/10/5 ranker.
- [ ] Verify a separate Express API host with server-side Supabase service-role credentials and shared Redis, HTTPS origin and `/api/ready`. Netlify project state is verified: new `mindspool` site exists but is unpublished with no site-level variables/deploy history; the older `brain-drain-redit` project has a failed build record. The Express API origin remains unverified; deployment is deliberately deferred.
- [ ] Enable Supabase leaked-password protection in the project Auth dashboard and rerun the security advisor. The connected Supabase toolset does not expose the Auth-security setting update.
- [ ] Resolve the Supabase database branch `main` status `MIGRATIONS_FAILED` through a reviewed operator workflow; do not reset/rebase/merge it as a shortcut.
- [ ] Switch GitHub repository default branch from `arena/7af7488e-brain-drain-redit` to the user-designated `main` in repository Settings. Current PRs target `main`, but the GitHub setting is still separate from the integration convention.

**Release decision on 14 December 2026: NOT PRODUCTION-READY.** Repository CI is strong, but the external data, authorization, recovery, moderation and deployment acceptance gates above remain open. Shared feed, Following, weighted votes, binary comment votes, live TSRG, shared Stories/Circles and Brain collaboration must stay disabled.

## 14 December 2026 — public-schema ACL hardening follow-up (PR #60)

- [x] Add forward-only source migration 20261214080000_api_only_public_schema_access_reassertion.sql. It preserves USAGE on public for Supabase/PostgREST, removes existing PUBLIC/anon/authenticated relation/sequence/function access and explicit column ACLs (including views), and sets default ACLs for objects created by postgres.
- [x] Revoke PostgreSQL's global default PUBLIC EXECUTE for new functions created by postgres. This is global to that owner's new functions, not schema-local; every future public API RPC must explicitly grant service_role in its creating migration.
- [x] Add PGlite tests for existing and future tables, sequences, functions, table/view column grants, PostgREST authenticator and Realtime schema visibility, and pre-existing trigger execution after direct EXECUTE revocation.
- [x] Run the exact migration with synthetic table/view/sequence/function probes inside explicit rollback transactions on primary and staging. Browser effective public table/column/sequence/function access was zero in both rehearsals; public schema/Auth/Storage/Realtime usage remained available; the existing service-role grants and server-function execute counts were unchanged. All probes and migration effects were rolled back.
- [x] Inspect inherited function-execution grants: primary had six custom functions inheriting PUBLIC EXECUTE and staging had two; trigger helpers were verified attached to existing triggers. Three RPC-style primary helpers have no references in the active repository. The active runtime uses the verified Supabase Auth UUID as canonical identity; no secondary identity lookup is performed.
- [x] Record the supabase_admin default-ACL limitation and exact connected rehearsal results in docs/PUBLIC_OBJECT_ACL_REASSERTION_2026-12-14.md.
- [x] Complete exact-head PR #60 CI run #3790: lint, TypeScript, full unit/integration tests, zero-vulnerability dependency audit, production build, Netlify-safe artifact, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency, Docker runtime smoke and encrypted disposable PostgreSQL backup/restore all passed. Staging deploy was skipped; merge commit 1a95767023d269224828a9f8f531092c0dc7b787.
- [ ] Obtain an authorized supabase_admin path or enforce/review a postgres-only public-object creation rule with ownership/ACL release checks. The connected session is postgres, not a member of supabase_admin; its default ACLs cannot be changed by this migration.
- [ ] Reconcile primary/staging migration ledgers and the primary Supabase database branch's MIGRATIONS_FAILED status; verify an actual encrypted primary backup + isolated restore including Auth and Storage; complete real signed-JWT/PostgREST two-account acceptance before applying the migration.
- [ ] Keep shared feed, live TSRG, voting, shared Stories/Circles and Brain collaboration source gates disabled. PR #60 is a bounded ACL repair, not production release approval.

## 14 December 2026 — retired identity bridge cleanup proposal (PR #61 merged)

- [x] Confirm through aggregate-only reads that the legacy identity map contains zero rows on primary and staging; no account values were read.
- [x] Confirm the public provisioner function is already absent on both projects; the private provisioner remains only on staging.
- [x] Inspect catalog dependencies; no external view or foreign-key dependency was found. The remaining dependency entries are the table's own constraints/default/type/storage objects.
- [x] Add a forward-only cleanup migration with an ACCESS EXCLUSIVE table lock before the zero-row check, exact function signatures, and DROP TABLE RESTRICT. A non-empty table aborts the full transaction.
- [x] Add PGlite coverage for zero-row cleanup, non-empty abort/rollback, external-view dependency failure, idempotency and lock-before-count ordering.
- [x] Rehearse the exact migration on primary and staging inside explicit transactions. The in-transaction checks observed the table and both provisioner locations absent; both transactions were rolled back, and no durable objects were removed.
- [x] Rebase PR #61 onto the PR #60 merge commit, repair its two migration-chain test expectations, and pass exact-head PR CI run #3816: lint, TypeScript, full unit/integration tests, dependency audit, production build, Netlify artifact, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency, Docker runtime smoke and encrypted disposable PostgreSQL backup/restore all passed. Staging deploy was skipped.
- [x] Squash-merge PR #61 into `main` as `679389442c7b200826adb5686a8ff949f909e09f`.
- [ ] Keep migration `20261214110000_retire_legacy_identity_bridge.sql` unapplied until a real encrypted primary backup is restored into an isolated target, primary/staging migration ledgers are independently reconciled, and external writers are ruled out. The connected read-only preflight was refreshed after rebase: both projects still have zero rows; public provisioner absent in both; private provisioner exists only in staging; no external relation dependencies. Rollback rehearsals did not persist schema changes.


## 14 December 2026 — Netlify/GitHub live-state verification

- [x] Create the Netlify project `mindspool` (site ID `c590f10a-8c9f-474a-aac3-8552b9220a8a`) in the connected team; retain team SSO protection.
- [x] Merge PR #64 adding `.netlify/` to `.gitignore` as `6908833e32890e4b56d262db18427dfd6434c7f7`; exact-head CI run #3835 passed.
- [x] Verify current Netlify project state: no published deploy, zero site environment variables and no deployment history.
- [x] Verify the Netlify helper only returns a CLI command for execution in the owner's checkout; it does not perform a remote deployment.
- [ ] Connect/verify the repository's Git-based Netlify build configuration and set reviewed public build variables only after a real Express API origin is available.
- [ ] Deploy the Express API to a verified Node host with server-only Supabase service-role credentials and shared Redis; verify HTTPS `/api/healthz` and `/api/ready`.
- [ ] Run remote signed-JWT two-account API acceptance before enabling any shared cloud features.
- [ ] Switch the GitHub repository default branch from `arena/7af7488e-brain-drain-redit` to `main` in repository Settings; current connected GitHub tools cannot perform this repository-settings write.
- [ ] Resolve primary Supabase development branch `MIGRATIONS_FAILED` using the actual failure detail; historical log query returned no retained postgres log rows for the branch creation window, so do not reset/rebase/merge without the failure evidence.
- [ ] Complete real primary backup/isolated restore (including Auth and Storage object bytes), reconcile primary/staging ledgers independently, and close the `supabase_admin` default-ACL gap before applying the pending ACL and identity-cleanup migrations.
- [ ] Enable leaked-password protection in Supabase Auth settings and re-run security checks.
- [ ] Keep the 26 server feature flags off until live authorization, migration and deployment acceptance is complete.

**Release decision remains NOT PRODUCTION-READY.** The connected Netlify project exists but has not received a deploy; repository CI success does not substitute for API hosting, Redis readiness, live Supabase acceptance or recovery proof.


## 14 December 2026 — clarified connected deployment status

- [x] Verify PR #62's main-branch CI eligibility change and PR #63's staging signed-JWT acceptance gate are present in the integration history. Main run #3831 passed its configured code, browser, PostgreSQL concurrency, Docker and disposable database backup/restore jobs; the staging job was skipped.
- [x] Verify PR #64 merged at `6908833e32890e4b56d262db18427dfd6434c7f7`; exact main run #3835 passed the configured checks. The Netlify artifact used placeholder values and was not published.
- [x] Distinguish the two Netlify projects: new `mindspool` has no deploys or site environment variables; older `brain-drain-redit` has the failed production build on the Arena branch at commit `4a96ff11488b1368939a6622938b4720bd2d24ee`.
- [x] Verify the failed legacy site's error is a generic build exit code 2. Its site variable list is empty and the repository helper requires a valid HTTPS API origin for cloud mode; full Netlify console log is unavailable, so retain the precise root cause as unconfirmed.
- [ ] Keep deployment explicitly deferred. Do not change Netlify project settings, add guessed frontend API origins, publish the static placeholder artifact, or deploy the API as part of this source/database remediation phase.
- [x] Complete the source-only moderator decision/audit workflow proposal and separate persisted-candidate snapshot transport without enabling any cloud feature flags or applying connected migrations. [ ] Continue standard feed/client integration and offline Story, Circle and Brain acceptance without opening cloud gates.

## 14 December 2026 — Stories, release ledger and TSRG snapshot acceptance

- [x] Merge PR #65 (verified deployment and release blockers) and PR #66 (stable hidden Story list during account switch).
- [x] Add a Stories regression test proving repeated intermediate account-switch renders reuse one stable empty list while the next owner's local read is pending. This prevents unnecessary effect/timer churn and does not change Story ownership or visibility.
- [x] Add PR #67's PostgreSQL 17 snapshot SQL acceptance harness and merge at `f45aa29219f77f1b38589e77ae234f2fbb0a1522`.
- [x] Verify the exact snapshot migration and retention migration in a fresh disposable PostgreSQL 17 database. Tested concurrent idempotent snapshot creation/retry, conflicting request-ID reuse, viewer isolation, stable pagination, current authorization rechecks after blocks/moderation/audience/Circle membership revocation, bounded concurrent cleanup/cascade, RLS and service-role grants.
- [x] Exact PR run #3861 passed quality/lint/typecheck/tests/audit/build, Netlify-safe artifact preparation, Chromium/Firefox/WebKit E2E, Docker runtime smoke, PostgreSQL 17 binary comment-vote concurrency, PostgreSQL 17 TSRG snapshot concurrency and encrypted disposable PostgreSQL backup/restore. Staging deployment was skipped by design.
- [x] Confirm the new snapshot test is required by the staging/release job's CI dependency list.
- [x] Complete the post-merge `main` technical checks for `f45aa29219f77f1b38589e77ae234f2fbb0a1522`; the transient Playwright apt-source failure was isolated to runner setup and the rerun passed browser E2E. PR #70 subsequently fixes that runner issue for future workflows.
- [x] Add the separate hard-disabled `POST /api/feed/snapshots/candidates-v1` transport, viewer-bound cursor, idempotent retry lookup and same-key race recovery (PR #74); PostgreSQL 17 SQL and HTTP tests pass. [ ] Integrate it into the regular `GET /api/feed` / HomeFeed contract only after measured candidate pools and connected authorization gates are complete.
- [ ] Do not treat the 70/15/10/5 allocator primitive as a complete feed. Trusted rising velocity, exposure-qualified fairness, discovery eligibility, privacy opt-out, candidate source provenance, moderation evidence and load budgets remain missing. Do not fabricate those signals.
- [ ] Do not apply the snapshot/audience migration `20261213170000_private_by_default_tsrg_snapshots_v1.sql`, retention migration `20261213190100_tsrg_snapshot_retention_v1.sql`, moderation migration `20261214113300_post_moderation_decisions_v1.sql` or idempotency lookup migration `20261214124000_tsrg_snapshot_request_lookup_v1.sql` to primary or staging yet. Their ledgers/schemas differ and the primary migration branch remains failed; use object-by-object reconciliation and a primary-derived isolated recovery plan first.
- [ ] Deployment remains deferred. No Netlify settings, environment variables, API/Redis infrastructure, connected Supabase schema, data, feature flags or production deployment were changed in this work.

**Verified boundary:** repository tests prove the source and SQL contracts in disposable CI environments. They do not prove that the connected Supabase projects have the same schema, that live policies behave correctly, that Auth users can pass the real two-account acceptance, or that production backup/Storage recovery is complete.


## 14 December 2026 — moderation, signed cursor and concurrency regression

- [x] Merge PR #69 at `066495207a8d3505284f42ecc65f59e7fe41c1ec`: server-only HMAC-signed TSRG snapshot cursor. The token binds to the authenticated Supabase user through a keyed one-way viewer binding (not the raw Auth UUID), snapshot UUID, page position and expiry. It rejects tampering, alternate Base64URL spellings, cross-account use, expiry violations, malformed payloads and weak secrets.
- [x] Merge PR #70: remove only the unreachable Microsoft Ubuntu 24.04 production apt source from the temporary GitHub Actions runner before Playwright installs dependencies. Browser tests remain mandatory; no app dependency or production image is changed.
- [x] Merge PR #71 at `fdd1bc5f480e23f1cd224f3268bbc9d2635cf726`: add `POST /api/moderation/posts/:postId/decision`, verified-admin allow-list and recent-auth checks, server-owned actor identity, strict request validation, no-store responses, a source-owned hard-off gate and `SUPABASE_POST_MODERATION_ENABLED=false` by default.
- [x] Add source-only proposal `supabase/migrations/20261214113300_post_moderation_decisions_v1.sql`: atomic moderator decision RPC, per-post row locking, request idempotency, conflict rejection and restricted audit-table grants. Moderator Auth erasure sets the audit actor reference to null while retaining the decision.
- [x] Add HTTP tests for source/runtime release gates, recent authentication, verified moderator email allow-list, strict request fields, actor binding to the Auth UUID, idempotent retries and safe error mapping.
- [x] Extend the isolated PostgreSQL 17 contract harness to test concurrent moderator decisions, exactly one original write with other calls replaying, conflict rejection, invalid input, missing post, inactive moderator, audit-table least privilege and Auth account erasure.
- [x] Merge PR #72 at `f1dadd10d50368adb2e9f8e5066132a3748bdef0`: make the concurrent moderation assertion independent of Promise completion order. The old mainline push run exposed the test's order assumption; the corrected assertion counts exactly one original write and eleven replays.
- [x] PR #71's exact-head PR CI passed quality/build, Chromium/Firefox/WebKit E2E, Docker runtime, both PostgreSQL contract jobs and encrypted disposable backup/restore. PR #72's push and PR workflows also passed their applicable quality, browser, PostgreSQL and restore checks; PR CI Docker smoke passed.
- [x] Complete post-merge `main` CI for `f1dadd10d50368adb2e9f8e5066132a3748bdef0`; quality, browser E2E, Docker, PostgreSQL concurrency and disposable restore checks passed.

**Important release boundary:** the moderation endpoint is not active. `CONTENT_RELEASE_GATES.postModerationOperations` is source-owned `false`, the runtime flag defaults to `false`, and the SQL migration has not been applied to either connected Supabase project. There is no moderator dashboard or live role provisioning. The HMAC cursor utility is not yet consumed by the feed route.

**Verified Supabase state at this update:** primary project migration ledger remains 23 records through `20261213133157 index_missing_fk_columns`; staging remains 75 through `20261213133201 index_missing_fk_columns`. Primary development branch still reports `MIGRATIONS_FAILED`. No SQL, data or feature flag was changed in either project.


## 15 December 2026 — PR #74 merged; release remains blocked

- [x] Merge PR #74 at `af84b978a74bc78319031f84469df2c362ef6ae1`.
- [x] Add the separate `POST /api/feed/snapshots/candidates-v1` endpoint. It creates bounded viewer-owned chronological candidate snapshots, reads each page through the RPC that rechecks current authorization, and issues a signed continuation cursor.
- [x] Add idempotency recovery: look up `(verified Supabase viewer UUID, Idempotency-Key)` before candidate retrieval; after a same-key race, re-read and return the winning committed snapshot. Add service-role-only lookup RPC migration `20261214124000_tsrg_snapshot_request_lookup_v1.sql`.
- [x] Put the endpoint under the auth-tier rate limiter before authentication, and set private no-store plus `Vary: Authorization` before Auth. Add route tests, duplicate-candidate tests, existing-snapshot retry tests, same-key race tests and a 21-request limiter test.
- [x] Exact PR CI run #3939 passed quality/lint/typecheck/tests/audit/build, PostgreSQL 17 TSRG snapshot/moderation concurrency, PostgreSQL 17 comment-vote concurrency, encrypted disposable backup/restore, Chromium/Firefox/WebKit E2E and Docker runtime smoke. Staging deployment was skipped.
- [x] Complete post-merge `main` CI run #3940 for `af84b978a74bc78319031f84469df2c362ef6ae1`: quality/build, Chromium/Firefox/WebKit E2E, Docker runtime, PostgreSQL 17 comment-vote concurrency, PostgreSQL 17 TSRG snapshot/moderation concurrency and encrypted disposable backup/restore all passed. The staging deploy/verify job was skipped as intended.
- [x] Add the separate hard-disabled persisted chronological snapshot transport, viewer-bound cursor and idempotent retry recovery (PR #74). [ ] Integrate it into the standard `GET /api/feed` / `useSocial` / HomeFeed only after adding a response adapter for vote aggregates, author/projection data, privacy and pagination; the snapshot endpoint is not a drop-in replacement.
- [ ] Finish the trusted 70/15/10/5 ranking input pipeline: Top evidence/quality eligibility, Rising velocity, exposure-qualified Fairness, Discovery eligibility, privacy opt-out, provenance, page composition/backfill and load budgets. The current endpoint explicitly uses one chronological transport bucket; it is not the finished ranker.
- [ ] Keep source-owned `tsrgCandidateSnapshots=false` and runtime `SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED=false`. Keep the server-only cursor secret unconfigured until a reviewed deployment. No browser client calls the endpoint yet.
- [ ] Continue to keep shared posts/comments, weighted voting, moderation decisions, shared Stories, Circles and Brain collaboration disabled until actual connected-schema and two-account authorization gates pass. No new migration from PR #74 has been applied to primary or staging.

### Connected service and deployment status — 15 December 2026

- Primary Supabase: `ACTIVE_HEALTHY`, 23 migrations through `20261213133157 index_missing_fk_columns`; default development branch `main` still reports `MIGRATIONS_FAILED`.
- Staging Supabase: `ACTIVE_HEALTHY`, 75 migrations through `20261213133201 index_missing_fk_columns`; no development branches.
- Primary security/performance advisor: leaked-password protection remains disabled and nine multiple-permissive-policy warnings remain. Staging currently reports no warning findings.
- A fresh read-only catalog query confirms 38 public base tables on primary versus 58 on staging. A fresh query of `server_feature_flags` confirms 26 rows and zero enabled flags in each project. No user/content rows, tokens, keys or Storage objects were read; no database, Auth, policy or flag setting was changed.
- GitHub still reports `arena/7af7488e-brain-drain-redit` as the repository default branch. `main` is the integration branch; the current GitHub connection cannot edit the repository default-branch setting.
- Deployment remains deferred. Netlify settings and projects were not changed; the new `mindspool` site remains unpublished. The Express API origin and shared Redis service are still unverified.

**Release boundary:** PR #74 adds tested source transport and database SQL, not live database compatibility. The new lookup migration, snapshot/retention migration and moderation migration remain unapplied to connected Supabase. Disposable PostgreSQL CI and encrypted fixture restore do not constitute a primary-derived DB/Auth/Storage recovery drill or real two-account PostgREST acceptance.

## 15 December 2026 — final full catalog and hosting re-check

- [x] Compare public table/column definitions, indexes, constraints, RLS policies, triggers, public function signatures/definition fingerprints, RLS state, direct table/column grants and default ACLs for primary vs staging.
- [x] Confirm all public base tables have RLS enabled in both projects (38/38 and 58/58), but zero have FORCE RLS; primary has direct anon/authenticated SELECT privileges on 29 public tables while staging has none.
- [x] Record exact drift counts: indexes 135/156 (62 primary-only, 83 staging-only, 2 changed); constraints 119/220 (20, 121, 4); policies 80/50 (45, 15, 15); triggers 27/15 (17, 5, 1); public functions 26/47 (21, 42, 5).
- [x] Confirm primary's postgres-owned default ACLs grant browser roles privileges on future public tables and sequences, while staging's postgres defaults grant only service_role. Supabase_admin-owned public defaults still grant browser roles in both projects and cannot be modified by the current postgres session.
- [ ] Inventory and contract-test each direct browser table/column reader/writer, server service-role writer, SECURITY DEFINER function, view and trigger before an ACL revoke.
- [ ] Resolve the supabase_admin default-ACL ownership gap through an authorized owner role or an independently reviewed DDL/grant guard.
- [ ] Complete primary-derived isolated recovery including Auth settings/users and Storage object bytes; synthetic CI database restore is not a substitute.
- [ ] Complete real signed-JWT/PostgREST two-account acceptance across public/private content, blocks, Circles, moderation, Stories media, comments/votes, Brain grants/revocation and account deletion.
- [ ] Apply only separate, reviewed forward migrations after staging rehearsal and exact post-migration catalog/advisor rechecks; promote to primary only after primary-specific rollback readiness.
- [x] Verify Netlify project inventory: mindspool exists but has zero deploys and zero site variables; team SSO login is required for all project deploys. The legacy brain-drain-redit site has one failed production build and no successful current deploy.
- [ ] Deploy the static MindSpool frontend only after a real Express API HTTPS origin and shared Redis are available; configure only reviewed public frontend variables. Keep service-role and Redis secrets on the API host.
- [ ] Do not publish a local-only build as production and do not point cloud-enabled frontend code at a placeholder/non-routable API origin.
- [ ] Change GitHub default branch from arena/7af7488e-brain-drain-redit to main in repository settings; the connected GitHub write tools do not expose this repository property.
- [ ] Enable leaked-password protection through Supabase Auth project settings and re-run security advisor; the connected Supabase toolset has no Auth-config setter.

## 15 December 2026 — weighted-vote database boundary hardening (source-only)

- [x] Trace the mounted weighted-vote route: the active API uses Supabase Auth UUIDs directly; the legacy subject-string RPCs are not called and are conditionally revoked by the v2/reassertion migrations.
- [x] Add source-only migration `20261215120000_post_only_authorized_weighted_votes_v1.sql`: both UUID-native weighted-vote RPCs reject comment targets and call `private.can_view_post_v1` before returning/writing a caller vote.
- [x] Add post-only `NOT VALID` checks to weighted vote revision/operation tables so legacy comment receipts remain stored while new weighted-comment operations are rejected.
- [x] Extend PGlite tests for privacy, Circle membership, bilateral blocks, moderation status, post-only SQL enforcement and preservation of historical comment receipts.
- [x] Merge PR #80 at c6a7122815da7ffcef3b6d1b9c250c73d132d5c3. Exact-head CI run #3992 passed lint, TypeScript, unit/integration tests, dependency audit, production build, Netlify-safe artifact preparation, PostgreSQL 17 snapshot/moderation concurrency, PostgreSQL 17 comment-vote concurrency, Docker runtime smoke, encrypted disposable restore, and 12 Chromium/Firefox/WebKit browser tests. Staging deploy was skipped.
- [ ] Keep the weighted-vote route and client disabled and keep migration 20261215120000_post_only_authorized_weighted_votes_v1.sql unapplied until primary/staging schema reconciliation, primary-derived backup/restore, real two-account signed-JWT/PostgREST and concurrent block/membership/moderation-writer tests pass.
## 15 December 2026 — weighted-vote SQL hardening merged

- [x] Merge PR #80 (c6a7122815da7ffcef3b6d1b9c250c73d132d5c3) on current main.
- [x] Add the source-only migration 20261215120000_post_only_authorized_weighted_votes_v1.sql: both UUID-native weighted vote RPCs reject comment targets, call private.can_view_post_v1 before returning/writing a caller vote, and enforce post-only constraints on new vote revision/operation rows without deleting legacy comment receipts.
- [x] Extend PGlite tests for public/private/Circle membership, bilateral blocks, hidden/pending moderation, comment target refusal and historic receipt preservation.
- [x] Exact-head PR CI #3992 passed quality/build, both PostgreSQL 17 contracts, Docker smoke, encrypted disposable restore and all 12 Chromium/Firefox/WebKit E2E tests; staging deploy skipped.
- [ ] Keep the migration unapplied until primary/staging schema, ACLs and legacy data are reconciled, a primary-derived DB/Auth/Storage restore is verified, and real two-account tests plus concurrent block/membership/moderation-writer locking tests pass.

## 15 December 2026 — active Supabase-only fixture and roadmap cleanup

- [x] Replace legacy bearer-token labels with Supabase session fixtures in active client/API tests.
- [x] Replace external-subject test values with canonical UUID fixtures in current Supabase Auth route tests.
- [x] Remove the Firestore-only invalid-source label from comment API tests; it now uses an explicit unsupported legacy source.
- [x] Correct the current P0 and production-readiness roadmap statements to distinguish Supabase-only runtime from older identity snapshots.
- [x] Extend the Supabase-only provider boundary test to check active API/client fixtures for reintroduced legacy provider labels.
- [ ] Preserve old migration files and dated audit snapshots; retirement of historical identity tables/functions still requires catalog, external-writer and backup/restore review.

## 17 December 2026 — expert-interview system: foundation, phase-2 proof, phase-3 sidebar, production hardening

- [x] Apply the gated expert-interview foundation: `lib/expert/` (release gate literal `false`, draft session with evidence-gated AI proposals and expert locks, confirmed-only `buildBrainFromDraft` with sidecar provenance, replay validation with honesty note and `MIN_CASES_FOR_CLAIM = 10`, validator-driven gap questions, model-free interviewer port) + plan doc with issue register E-01…E-17. Verified: 5 test files / 35 tests, tsc/eslint/build green (commit `56ab34d`).
- [x] Phase-2 offline pipeline proof: 20 synthetic recorded-style interviews (5 domains × 4 variants) through the full pipeline with the stub interviewer; anti-hallucination and overwrite probes asserted rejected; final builds clean (0 errors, 0 warnings, no dropped links); replay honest on given cases only. Removed the creation wizard's dead "Factors" step (traits were never persisted — silent expert data loss). Verified: full suite 332 files / 1606 tests green (commit `a4c204f`).
- [x] Phase-3 interview sidebar (owner-authorized gate flip, recorded in `lib/expert/release-gate.ts`): Interview / Refine / Manual modes over one draft session and one validator; transcript import format + parser + lint CLI; recording kit doc with consent script and replay-case format; boundary test now pins the gate state and allowlists the reviewed runtime importers. Verified: full suite 336 files / 1626 tests green; dev server smoke-tested (commit `fe1e96b`).
- [x] Production-hardening pass (deep testing/debugging): fixed at root cause — (1) cycle brains passed `validateBrain` and could loop the runtime engine forever (colored-DFS `cycle` error added; diamond-safe; self-loops still single-reported; save refused on loops); (2) replay validation no longer silently substitutes a fallback root — broken declared roots invalidate every case; (3) BOM before the first speaker tag broke transcript import; (4) sidebar close now confirms before discarding unsaved interview work; (5) undo-stack truncation and caps pinned by tests. Plan doc §9.3 records the pass.
- [x] Gates this branch: `npm run lint` green; `npm run security:audit` green — 0 vulnerabilities (E-07 vite advisory resolved upstream, lockfile pins 8.3.8); `npm run build` green; full unit suite run recorded in the final commit message of the hardening commit.
- [ ] `npm run test:e2e` NOT RUN in this sandbox: Playwright browser binaries are not installed; CI's Chromium/Firefox/WebKit run is the authority for that gate.
- [ ] Real recorded expert interviews, replay against ≥ 10 real past cases per brain, and any server-side model behind `InterviewerPort` remain outstanding; weighted standing, migrations and institution features stay gated (plan §4–§6, E-08…E-17 owner actions).

## 18 December 2026 — deep testing and bug-fix session (branch `arena/b631532c-brain-drain-redit`)

- [x] Restored the lost variable-reward vote celebration (LEVER 1) at root cause: `lib/confetti.ts` had survived but the PostCard reward-roll wiring had been lost in a later refactor, leaving the canvas module with zero callers. Rebuilt the roll in `lib/vote-reward.ts` (80/15/4/1 light/success/celebration/jackpot, pure and unit-tested), wired it into PostCard's server-confirmed upvote activation with a dynamic `import("@/lib/confetti")` (95% of votes never load the module), finger-origin bursts, haptic tiers, flat light haptic on removal/challenge, and a device-capability gate (`confettiSuppressed()` in `lib/device.ts`, now the single source of truth shared with `lib/confetti.ts`). The roll stays sensoric-only: no XP (containment test `addXPEvent("vote_bonus")` rejects) and no vote analytics (paused in `lib/analytics.ts`). Verified: 4 new test files / 14 new tests; full suite 340 files / 1653 tests green.
- [x] Fixed a real auth defect found by the modernized backend stress suite: malformed bearer tokens such as `not.a.jwt` (three dot-separated non-JWT segments) passed the loose shape check in `verifySupabaseToken` and surfaced the server's configuration error as HTTP 500 "Authentication misconfigured" — a crash class on user input, and inconsistent with two-segment junk which correctly got 401. `looksLikeJwt()` now validates base64url JSON header/payload segments before any configuration check, so junk always classifies as invalid credentials (401). Regression tests pin the unconfigured-server scenario (`api-server/src/lib/supabase-auth.malformed-token.test.ts`). Verified live: `PUT /api/v1/skills` with `not.a.jwt` returns 401; stress suite 26/26 against the dev server.
- [x] Modernized the two feature-smoke harnesses (`scripts/feature-smoke-test.ts`, `.outer.ts`) to assert current contracts instead of retired-era literals: brain editor entry ("Edit nodes" tab, no dead Diagnostic Engine copy), fork-copy logic in `lib/db.ts` (was asserted at the old hook path), `createNotification` (demo seed fixture removed), community check-ins via PostCard (post-`reactToPost` era), config-driven `CSP_FRAME_ANCESTORS` (retired hardcoded space-z.ai host), feed never browser-cached (the SWR shared cache was replaced by the privacy redesign — every `/api` response must stay `no-store`), `/api/ready` probe contract (200 ready / 503 not-ready with checks), IDB stores at version ≥ 19 (currently 21), and the deleted `sw.js` replaced by `sw-killer.js` in the outer variant. Live API checks now accept only exact documented fail-closed error strings (search outage, rate-limiter refusal) — never a blanket pass. Run-mode aware: artifact checks skip on a dev server; full coverage = run against both `npm run dev` and the production build. Verified: dev pass 36/0/2 and 34/0/2 (PASS/FAIL/SKIP); production pass 38/38 and 36/36.
- [x] Modernized `scripts/backend-stress.mjs` to today's deliberate containment contracts (feature-interlocked routes returning 404 `FEATURE_DISABLED`, fail-closed 503s with documented errors, garbage tokens tested against a live `requireAuth` route instead of discovery tombstones); added a run-target note (dev server or dependency-equipped deployment — production without shared Redis fail-closes all routes by design). Verified: 26/26 against the dev server, including 50-parallel and 30-mixed bursts with zero crashes/500s.
- [x] Corrected the stale `server.ts` boot-warmup comment that claimed a feed SWR cache removed by the privacy redesign; the warmup remains as a boot-time feed self-check and upstream connection warm-up.
- [x] Gates this branch: `npm run lint` (eslint + tsc) green; `npm test` 340 files / 1653 tests green; `npm run security:audit` green — 0 vulnerabilities; `npm run build` green.
- [ ] `npm run test:e2e` NOT RUN in this sandbox: Playwright browser binaries cannot download (browser CDN unreachable) and the `agent-browser`-based deep-click/frontend-stress harnesses are unavailable; CI's Chromium/Firefox/WebKit run remains the authority for that gate.
- [ ] `scripts/test/*postgres*` suites NOT RUN: no PostgreSQL endpoint (`PG_TEST_URL`) in this sandbox. PGlite-backed migration tests ran inside `npm test`.

## 2026-12-18 — P1 AUDIT FIXES (M-1, M-3, L-1, L-2) — commits e307331, 655f989, cfde2c8, ebcc69c
Scope: the four P1 findings from docs/PRINCIPAL_ENGINEERING_AUDIT_2026-12-18.md, per owner go-ahead. P0 (upload/ cleanup) still awaiting explicit confirmation; P2/P3/P4 untouched.
- **M-1** (e307331) CircleRootAdmin: pendingAction + runAdminAction serialize the 5 role mutations and Charter Save (disabled + aria-busy while in flight); success toast precedes best-effort fetchMembers, whose failure now says "Member list is out of date — close and reopen to refresh." instead of mis-signalling a failed mutation. circle-admin-safety.test.ts extended to 4 tests pinning the pattern.
- **M-3** (655f989) CommentThread: Post (inline + top-level) and edit-Save carry isSubmitting disabled + aria-busy + Posting…/Saving… labels; saveEdit re-entry guard with try/finally release. feed/comment-busy-affordance.test.ts (3 tests).
- **L-1** (cfde2c8) api-server/src/lib/request-logging.ts pino-http hooks: deliberate fail-closed 503s log warn "request fail-closed (deliberate unavailability contract)" with no synthetic stack and a stable `outcome: "fail_closed"` field; real thrown errors and other 5xx stay error-level; 4xx unchanged. request-logging.test.ts (4 tests).
- **L-2** (ebcc69c) lib/build-version.ts + vite transformIndexHtml plugin: build-version meta stamped as `<date>-<sha>` (RENDER_GIT_COMMIT → COMMIT_REF → SOURCE_COMMIT → git rev-parse → unknown). Built dist/index.html verified stamped `2026-12-18-8817c69` (stale literal gone). tests/build-version.test.ts (3 tests).
- Gates: 343 files / 1,664 tests green; lint clean; security:audit 0 vulns; build green.

## 2026-12-18 — FULL ROADMAP EXECUTION (P0/P2/P3/P4) — commits 8ac074bc..0cc6b83 on rewritten history
Owner directive "finish all task" authorized the remaining audit roadmap (P1 shipped earlier the same day).
- **P0 (H-1)**: upload/ REMOVED from tree + .gitignore + **history purged** via git filter-repo (this branch = 0 artifact objects, force-pushed 5f303df). Backup for retention review: ~/upload-backup-2026-12-18 (destroy after review). **Repo is PUBLIC → credential rotation is MANDATORY now**; ~144 other remote branches still carry the artifacts (5–7 objects each) — owner sweep commands in docs/SECRET_ROTATION_AND_HISTORY_SWEEP_RUNBOOK_2026-12-18.md (session constraints allow force-push to this branch only).
- **P2 (M-2/E7)**: style-CSP migration behind Content-Security-Policy-Report-Only — per-request nonce, style-src-elem 'self' 'nonce-…' + documented style-src-attr residual; enforce header byte-identical (pinned) until clean release. POST /api/csp-report logs ONLY sanitized summaries ({directive, disposition, origins}) per /client-errors privacy doctrine. Live-verified: RO header + 204/405 + warn log.
- **P3 (H-2)**: scripts/acceptance-two-account.ts (fail-loud: exit 2 "GATE NOT RUN" without real credentials — unit-tested) + docs/RELEASE_GATE_STATUS_2026-12-18.md gate matrix. **NO interlock flipped** — shared schema absent, connected migrations unauthorized, PG17/backup gates env-blocked here; AGENTS.md forbids flipping without those gates. CONTENT_RELEASE_GATES stays frozen.
- **P4**: L-3 dead Settings controls REMOVED from BrainDrawer (no-fake-features; honest read-only text + labelled Not-available rows kept). E2 latency metrics (bounded identity-free p50/p95/p99, GET /api/metrics/latency — live-verified). E3 composer draft autosave LABELLED LOCAL (text-only, attachments excluded + honestly reported; Resume/Discard banner; unsaved-work guard preserved). E6 time-to-first-brain LOCAL measurement + server aggregate counters (telemetry sink stays paused). P4-12 bundle budgets in CI (react-vendor ≤ 220 KB, radix-shell ≤ 113 KB; budget green on real build).
- Gates: **350 files / 1,688 tests green**; lint + typecheck clean; security:audit 0 vulns; build green; `npm run budget` respected. Production server restarted on :3000 with all changes; live probes green (headers, stamp `2026-12-18-5f303df6`, csp-report, metrics).

## 2026-12-18 — FEATURE RESTORATION + CAREFUL HISTORY SWEEP — commits 6459ad28, 67605daf

User directive: "dont remove features unless you ask me" — the removed
settings/features are restored and every control drives real behavior —
plus the careful branch sweep, on `arena/b631532c-brain-drain-redit`.

- **Settings restored + real**: editable Name/Description (guarded save),
  Template Brain ("Use template" instantiation copies nodes via the idMap
  clone), Release Immutability (frozen save gate in `lib/brain-freeze.ts`;
  explicit Confirm-unfreeze action), Wikis/Issues/Discussions tab toggles,
  PR merge policy (merge ✓ squash ✓ rebase ✗ defaults preserved).
- **Workspace tabs restored**: Wiki/Issues/Discussions panels backed by
  `lib/brain-workspace.ts` (bounded, owner-keyed, "Saved on this device").
- **Local merge engine**: `lib/branch-merge.ts` plans squash (replace),
  merge-commits (combined + merged PR record), rebase (combined, no record)
  from `forked_from_node_id` provenance — no invented commit history;
  `hooks/use-brain-repo.ts` previewBranchMerge + mergeBranch (atomic save
  first, branch deleted last). BranchManagerSidebar Merge = owner-review
  dialog with live preview + strategy gated by policy.
- **Sweep (verified)**: 122 stale branch refs deleted via `gh api` ref
  deletion (0 failures; 137→15 refs = 10 arena/* + 4 open-PR heads + main);
  recovery map `docs/ref-sha-map-20261218.txt`; residue measured honestly in
  `docs/HISTORY_SWEEP_RESULT_2026-12-18.md` (14 of 15 remaining refs still
  carry upload/ history; full purge = `scripts/history-sweep-owner.sh`,
  owner-coordinated; credential rotation MANDATORY and outstanding).
- **Gates**: 1,709 tests green (1,688 + 21 new), tsc clean, eslint 0 errors,
  bundle budgets respected, production server smoke green (CSP enforce+RO
  headers, /api/feed 503 fail-closed by design).
- **P3 doctrine unchanged**: all `CONTENT_RELEASE_GATES` + binary-comment
  interlocks remain false; flips need real acceptance gates + owner approval.

## 2026-12-18 — REMAINING-TASK FIXES (final sweep) — commit see below

Final "fix all remaining task" pass. Everything the sweep found, sorted by
what is correctable inside this system's authority:

- **Brain lists (was "List management is not connected")** — now real:
  `lib/brain-lists.ts` bounded owner-keyed local store (create/toggle/delete,
  name de-dupe, corrupt-safe) + working drawer dropdown (checkbox membership,
  inline "New list", "Saved on this device"). 5 tests.
- **Single write gate**: `hooks/use-database.ts` now routes saves through
  `saveBrainGuarded` (lib/brain-freeze.ts) — freeze rejection + released
  fingerprint live in exactly one place; pinned.
- **Accuracy**: merged-PR card copy corrected (local owner review exists via
  the branch manager; only shared server review remains unavailable).
- **Verified-not-broken**: L-2 build stamp confirmed working end-to-end
  (vite transformIndexHtml stamps `build-version`; served shell shows the
  current SHA `2026-12-18-eab9e108`); `.gitignore` covers `upload/` (L-4).
- **Left honest, deliberately** (server/product authority, cannot be fixed
  locally): server branch protection / ownership transfer / archive
  protection, shared review + Compare, Circle AI relay/matching/routing,
  people discovery, leaderboard (points un-pause is an owner decision),
  shared circles + age verification. Each keeps an explicit honest label.
- **Gates**: 1,716 tests green, tsc clean, eslint 0 errors, budgets
  respected, full `npm run build` green, server smoke green (fresh stamp,
  CSP enforce+RO+reporting headers, fail-closed API by design).

## 2026-12-18 — DEEP DEBUG / PRODUCTION READINESS — commit see below

Adversarial + operator-style debugging pass. Probed the live server
(path traversal, method/body edge cases, missing assets, header set) and
swept the tree for real bug patterns (storage access, JSON.parse, unhandled
rejections, timer leaks, XSS sinks). Findings fixed:

- **Missing static assets returned 200 HTML** (stale-chunk MIME trap after
  deploys): `lib/static-fallback-policy.ts` + server wiring — missing
  /assets/* and root-level asset files now 404 cleanly; SPA routes and
  /.well-known/* stay shell-eligible. 3 tests + live-verified.
- **CSP violation telemetry was silently fail-closed in prod-without-Redis**
  (the global unavailable limiter 503'd every valid report — E7 evidence
  loop blind exactly when degraded): /api/csp-report now has its own
  bounded in-memory budget (60/min window) and skips the fail-closed
  limiter; every other /api route stays fail-closed. 3 HTTP tests
  (204/503/405) + live-verified.
- **4 unhandled-promise-rejection sites fixed** (BrainDrawer related-brains
  link picker, theme accent ×2, RealtimeSessionView brain load, analytics
  page-hide flush now runs even when the terminal event rejects).
- **Verified sound, recorded**: path traversal safe (SPA fallback, no file
  leaks), private build artifacts blocked (server.cjs/maps), XSS sanitizer
  is allowlist + comment-stripped with tests, all storage access
  try-guarded (incl. ReportBugModal), error boundary present, security
  headers complete (nosniff/HSTS/XFO/Referrer-Policy), no timer leaks,
  JSON.parse guarded outside non-shipped scripts.
- **Gates**: 1,722 tests green, tsc clean, eslint 0 errors, budgets
  respected, live smoke re-verified after rebuild.

## 2026-12-18 — CONFLICT RESOLUTION + DEEP DEBUG ROUND 2 — commit see below

Resolved the remaining conflicts and ran a second deep-debugging pass.

- **vite chunk-config conflict resolved**: `advancedChunks` (deprecated) and
  `manualChunks` (silently ignored by Rolldown) were declared together — two
  competing strategies with warnings implying the wrong one was active. Now a
  single `codeSplitting.groups` declaration: zero build warnings, identical
  6-group chunk layout (react-vendor single-source re-verified).
- **Merge-flow conflict fixed**: merging the branch you are standing on used
  to land content + PR and then fail the branch delete (the store refuses to
  delete the active branch) → false "merge failed" toast. mergeBranch now
  switches to the default branch first; PR ids are deterministic
  (`merge-pr-<branchId>`) so retries cannot duplicate records; empty branches
  are refused (a squash would have wiped main). 3 new hook tests.
- **Host-header injection (SSR) fixed**: /data-quality, /sitemap.xml and
  /llms.txt interpolated the raw Host header — markup injection + canonical/
  sitemap poisoning. New `lib/request-origin.ts` (strict hostname[:port]/
  bracketed-IPv6 validation, poisoned hosts fall back to empty origin) +
  HTML escaping + `</script>`-safe JSON-LD in the template. 6 tests +
  live-verified with poisoned Hosts.
- **Import validation fixed**: `{"brains":[5],"nodes":{}}` used to pass and
  write broken records. New `lib/brain-import.ts` validates shapes with
  precise, brand-correct rejection reasons and bounds file/brain/node sizes.
  4 tests; MindSpool brand pin kept honest.
- **Test hygiene**: act() warning in use-social-cursor eliminated.
- **Gates**: 1,735 tests green, tsc clean, eslint 0 errors, zero build
  deprecation warnings, budgets respected, full live smoke re-verified.

## 2026-12-18 — TASK 8: FULL RECONCILIATION MERGE OF origin/main (unrelated histories resolved), DEEP TESTING, MERGE TO MAIN

- [x] **Conflict resolution (the histories were unrelated):** filter-repo had rewritten our line, so `git merge-base HEAD origin/main` was empty (ours 24 commits vs main 1,933; 244-file tree diff). True three-way base recovered as `38f88fb7` (merge-base of main and the pre-rewrite `arena/d1e3e0d4` line). Classification of the 99 content conflicts against that base: 59 take-main (genuine main-side work since the fork), 27 take-ours, 13 manual three-way merges (identical results under both candidate bases). 64 main-only files came in (54 real work, incl. message-identity binding, owner-scoped search, post-publication outcomes, Cloudflare worker runtime); the 10 `upload/` paste/screenshot artifacts were explicitly kept OUT of the tree (sweep achievement preserved).
- [x] **Manual merges:** `api-server/src/app.ts` (main's Cloudflare-safe pino loader + our L-1 `requestLogHooks`), `feed/PostCreator.tsx` (our E3 local-draft flow + main's idempotent submission/outcome flow: `closeWarning` copy union, `clearComposerDraft` only on `published`), `package.json`/`.gitignore`/`ci.yml` (union), `PROGRESS.md` (ours ⊇ main's checkpoint), `BrainDrawer.tsx` (main's owner-scoped link/relation effect). `hooks/use-recommendations.ts` deleted (zero callers; main retired the behavioral recommendation engine; its `getAnalyticsEvents` import is pinned absent by `lib/analytics.privacy.test.ts`).
- [x] **Post-merge test fixes (deep testing):** `feed/post-creator-save-safety.test.ts` (main's source pins) conformed via `closeWarning` rename; `api-server/src/routes/csp-report.liveness.http.test.ts` moved to the real pino-backed logger (the app's pino-http loads via CJS `createRequire`, so `vi.mock("pino-http")` cannot intercept it — same pattern as main's own app tests); `tests/brain-lists.test.ts` `no-useless-assignment` error fixed (was masked earlier by `| tail`).
- [x] **NEW hardening found by live deep testing — host-header poisoning of valid-format hosts:** `Host: evil.com` (syntactically valid) previously reflected into sitemap/llms/data-quality canonical URLs. `safeRequestOrigin` now takes an operator-configured `CANONICAL_ORIGIN` that wins outright over ANY request Host; wired in `server.ts` (3 SSR routes), set for Netlify production (`netlify.toml`) and documented in `.env.example`. Live-proven with `CANONICAL_ORIGIN=https://mindspool.app`: evil.com leaks 0/0/0, `<loc>` = `https://mindspool.app/`, poisoned-format 0. New pins in `tests/request-origin.test.ts`.
- [x] **Deep testing gates:** full suite **392 files / 1,876 tests green** (`/tmp/merge-final.log`, exit 0); `npm run lint` exit 0 (5 pre-existing non-blocking `react-hooks/set-state-in-effect` warnings in BrainDrawer/BrainWorkspacePanels sync-load/draft-sync patterns, CI runs plain `npx eslint .`); tsc clean; `npm run build` green; budgets respected; production smoke: shell 200 / missing-asset 404 ("Not found") / csp-report 204 / fail-closed 503 / traversal 404 / canonical SSR 200.
- [x] Merge commit created on `arena/b631532c-brain-drain-redit` with `origin/main` (`b0d9ba48`) as second parent; PR → `main` merged via `gh pr merge --merge`.
- [ ] Credential rotation remains MANDATORY and outstanding (public repo history). Owner: run `scripts/history-sweep-owner.sh` (14/15 residue refs carry `upload/`).
- [ ] `npm run test:e2e` and `scripts/test/*postgres*` still not runnable in this sandbox (no browser binaries / no `PG_TEST_URL`) — CI + a DB-equipped environment remain the authorities.
