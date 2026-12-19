# Comment and rating completion plan — 19 December 2026

## Purpose and scope

This plan closes verification gaps for shared comments, post ratings/weighted votes, and feed-rating/TSRG behavior. It does not approve feature-gate activation, deployment, live data changes, or migration execution. It distinguishes repository implementation from what is present and verified in connected Supabase projects.

## What was rechecked

Read-only Supabase checks were run against primary `reemwkxwtchqsjjmtjuh` and staging `gscuwaoyipuujkbvdefr` on 19 December 2026. No content rows, credentials, or secrets were queried; no mutation was performed.

- Migration ledgers: primary has 37 entries through `20261215143459 consolidate_primary_rls_policy_overlaps_v1`; staging has 83 through `20261215135240 post_only_authorized_weighted_votes_v1`. The repository has 88 SQL migration files through `20261216150000_tsrg_default_coordination_state.sql`. Version and name differences mean the source migration files in Codex/the checkout are not evidence that their SQL was applied to the connected project.
- Primary catalog: `posts.visibility`/`community_id` are absent; `comments` uses `updated_at`, `source_links`, `is_deleted`; `reactions` has no `tier` or `reaction_tier_source`; weighted vote revision/operation, block, moderation, post flag, snapshot and evidence relations are absent. This does not support enabling the current shared-post/rating path on primary.
- Staging catalog: newer `posts.visibility`/`community_id`, comment lifecycle fields (`edited_at`, `deleted_at`, `is_pinned`), reaction tier/provenance, weighted vote revisions/operations, block/moderation/post-flag and TSRG snapshot/evidence relations are present. These metadata checks do not prove route authorization, exact migration SQL provenance, correct grants, or application-level privacy.
- Neither inspected catalog returned comment-vote tables. Binary comment voting remains disabled/proposal-only; do not confuse this with post weighted voting.
- All 27 `server_feature_flags` entries are false on both projects. No flag was changed.
- Both Auth configurations still report `site_url=http://localhost:3000` and an empty redirect allowlist. The user previously chose to defer Auth changes until exact origins are provided; no Auth settings were modified.

A previous query attempted an unknown feature-flag column (`flag_key`) and was rejected by PostgreSQL. It was corrected by inspecting `information_schema` and selecting the actual `name, enabled` columns. The rejected query made no changes.

## Work already completed in the current branch

- Comment read failures expose error/retry state and no longer display “No replies yet” during an error.
- Vote action accessibility copy distinguishes offline, sign-in, checking, deployment-disabled, and service-error states.
- Added synthetic feed-scale regression coverage and retained the Rolldown `codeSplitting` configuration change.
- Validation after dependency install: full suite 358 files / 1,706 tests; TypeScript; production build; changed-file ESLint; focused tests (13); changed-file Prettier check; and `git diff --check` passed.
- The 20,000-user feed simulation is synthetic only. It is not real user research, a deployed service load test, or production evidence.

## Dependency-ordered remaining plan

### 1. Keep safe release interlocks in force — complete/maintain

- Keep source gates and all database flags false until the remaining checks pass.
- Do not expose hidden vote totals or wire binary comment vote controls without the separately reviewed privacy and data contracts.
- Never use staging as a schema template to copy into primary.

**Acceptance evidence:** source-gate tests, read-only flag check, no production-setting changes. This remains the active state.

### 2. Reconcile migration history and schema provenance — blocked on authorized operator workflow

- Compare every live ledger version/name with the repository migration set and review divergent logical names/timestamps.
- For migrations with matching names but different versions, establish the exact SQL/object provenance rather than marking versions applied or replaying source files by guess.
- Reconcile the primary Supabase development branch status `MIGRATIONS_FAILED` with Supabase/operator diagnostics; do not reset, rebase, merge or repair history as a shortcut.
- Design a primary-compatible forward migration plan from primary's schema, data lifecycle, and authorization contract. Do not wholesale-copy staging.
- Rehearse each reviewed migration against an isolated primary-derived backup before any live staging rehearsal.

**Acceptance:** signed-off migration map; isolated restore; exact SQL/catalog pre- and post-checks; tested rollback/forward recovery; explicit authorization per environment. No live migration was run in this task because scope remains read-only.

### 3. Complete authorization and service-role route review — not proven by catalog checks

- Trace each comments/posts/weighted-vote route through verified Supabase Auth UUID, ownership, content visibility, blocks, deletion and moderation checks.
- Review function owner, `SECURITY DEFINER`, fixed `search_path`, EXECUTE grants, RLS, service-role bypass, and all application writers.
- Add/retain root-router tests proving source release gates fail closed; add negative cross-owner/private/blocked/deleted/moderated tests for actual route behavior.

**Acceptance:** executable API tests and real restricted JWT/PostgREST tests in disposable staging; catalog evidence by itself does not pass this gate.

### 4. Resolve comments and binary comment votes — not released

- Align the selected CRUD contract with primary's current comment column names and lifecycle.
- Review a dedicated binary vote schema/RPC proposal for immutable author/voter parent-post positions, self-vote prohibition, one current vote, idempotency receipts, revision conflicts, concurrency, cleanup and privacy.
- Keep totals and voter identities private per existing contract; do not reuse weighted post-vote RPCs.
- Wire controls only after schema, authorization and privacy gates pass.

**Acceptance:** disposable PostgreSQL concurrency/replay tests plus two distinct authenticated staging accounts. Live comment vote schema is not present in the inspected projects.

### 5. Resolve post rating / weighted vote compatibility — staging only, primary blocked

- Reconcile primary reaction schema and weighted vote revision/operation/RPC contract from primary forward.
- Verify remove-first tier/direction changes, self-vote rules, idempotency, stale revisions, uncertain-write reconciliation, privacy, block and moderation races.
- Keep client controls/API source-gated until primary compatibility and real JWT route tests are complete.

**Acceptance:** SQL contract tests, concurrent writer tests, exact live schema/grant checks, and two-account tests. Staging metadata alone is insufficient.

### 6. Finish TSRG/feed data and service validation — incomplete

- Build and validate provenance-backed eligibility inputs, privacy opt-out, exposure-qualified fairness, stable multi-page snapshots and ranking composition; do not describe the current synthetic score/simulation as production validation.
- Run browser E2E only in a browser-equipped CI/runtime against a controlled test deployment.
- Run API load/spike/soak tests only against an explicitly approved isolated deployment with Redis and reviewed synthetic writes; do not point write tests at live projects.

**Acceptance:** score reproducibility and controlled offline evaluation, browser results, service metrics, and evidence that synthetic testing is not represented as human research or production load evidence.

### 7. Complete owner-provisioned staging acceptance — blocked on environment and accounts

- The previous smoke harness requires `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_PUBLISHABLE_KEY`, `STAGING_SUPABASE_SERVICE_ROLE_KEY`, and `STAGING_API_BASE_URL`; these were absent in the repository environment.
- Use owner-provisioned disposable accounts and a secure secret-injection mechanism; never put credentials in chat or this repository.
- Test public/private content, cross-owner isolation, blocks, Circle membership, moderation, comments, post votes, private media and deletion lifecycle as applicable.

**Acceptance:** sanitized result record containing no secrets or personal content. No accounts have been created by this work.

### 8. Auth and deployment work — deferred by user

- Auth needs the exact approved production and staging origins and redirect paths. Both current Auth configurations point to localhost with no allowlisted redirects. Do not guess origins.
- API/frontend deployment, service-role/Redis secrets, feature flags, and publishing require explicit deployment authorization and verified API/Redis endpoints.

**Acceptance:** approved origins and separate authorization for each project/configuration/deployment action. Not performed.

## TSRG production-readiness determination

**Decision: NOT READY FOR PRODUCTION.** This is a source-and-metadata determination, not a claim that any production user data was tested.

Reasons, each independently release-blocking:

1. `api-server/src/routes/feed.ts` has `SHARED_POST_FEED_READ_RELEASE_APPROVED = false` and `TSRG_LIVE_RELEASE_APPROVED = false`. That is correct while the service-role shared-feed privacy contract is unverified.
2. `api-server/src/routes/feed-snapshots.ts` is explicitly a chronological candidate transport, with one bucket and no completed Top/Rising/Fairness/Discovery ranker. Its source release gate and runtime flag are off. It is not the live 70/15/10/5 ranker and is not connected to the HomeFeed response adapter.
3. Primary lacks visibility, weighted vote tier/provenance, revisions/operations, block, moderation, snapshot and evidence structures observed in staging. The new repository migrations have not been reconciled/applied there.
4. Both projects have all 27 server feature flags false. Staging has some relevant structures but does not establish correct actor/ownership/privacy behavior for service-role routes.
5. No real signed-JWT two-account acceptance, primary-derived database/Auth/Storage recovery drill, browser E2E against a deployed service, or service load test has been evidenced in this execution.
6. Evidence and fairness inputs are not complete/validated for deployment. The synthetic 20,000-user simulation is useful regression evidence only; it is neither production load testing nor human feedback research.

### Safe actions taken against this determination

- Preserved both hard-false source interlocks and all database flags; did not enable or route traffic to the snapshot endpoint.
- Refreshed primary/staging migration ledgers, targeted schema metadata, and Auth URL metadata; all queries were read-only.
- Ran the local full test suite (358 files / 1,706 tests), typecheck, production build, changed-file ESLint and formatting checks, 13 focused regression tests, and `git diff --check`; all passed. Passing local tests does not close the external acceptance gates above.
- Recorded the missing inputs and dependency order so schema, route authorization, candidate quality, client integration, browser acceptance, and load validation are not conflated.

### Remaining TSRG execution sequence

1. Establish exact SQL provenance and primary-compatible schema plan; rehearse on isolated primary-derived restore.
2. Complete and test central server-side candidate authorization for visibility, Circle membership, bilateral blocks, moderation and deletion. Include service-role route tests; RLS alone is insufficient.
3. Complete trustworthy eligibility/provenance signals and measured Top/Rising/Fairness/Discovery pools, privacy/opt-out, stable allocation/backfill and exposure accounting. Keep unsupported ranking buckets absent rather than fabricate them.
4. Add the feed response adapter and multi-page client integration only after the candidate response, privacy projection, cursor semantics, vote aggregates policy, author metadata and pagination contracts are approved.
5. Run isolated SQL concurrency/privacy tests, signed-JWT two-account staging acceptance, browser E2E, recovery drill and approved API load/soak tests.
6. Obtain separate release authorization before any migration, deploy, or flag change. Re-check live catalogs/advisors and preserve source gates until acceptance is complete.

## Execution result for this request

Executed the safe, available portion: refreshed migration ledgers, narrow schema presence checks, feature-flag values, Auth URL metadata, local full-suite/build/typecheck/lint checks, and recorded the dependency-ordered plan here. No live writes, migration application/repair, account creation, feature activation, Auth change, or deployment occurred.

The remaining tasks requiring owner input or controlled infrastructure are intentionally not claimed complete. The repository changes remain uncommitted on the active Arena branch.
