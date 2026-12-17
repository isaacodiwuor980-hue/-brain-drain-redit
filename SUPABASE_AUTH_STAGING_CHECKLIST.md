# Supabase Auth-only staging acceptance checklist


## Current verified staging status — 7 December 2026

- [x] Staging project reports ACTIVE_HEALTHY.
- [x] Public schema metadata, table grants, RLS policies, server functions, view options, Storage buckets/policies and server feature flags inspected.
- [x] No public-schema USAGE or direct public-table grants for anon/authenticated; service-role server grants are present.
- [x] All 19 shared-feature/TSRG flags inspected are disabled.
- [x] Migration 0065 applied to staging as ledger version 20261207144120, name queue_unpublished_story_media_deletes.
- [x] Confirmed the cleanup RPC exists and EXECUTE is denied to anon/authenticated and granted only to service_role.
- [ ] Real Supabase Auth test accounts and OAuth lifecycle tests. Staging currently has zero Auth users.
- [ ] Two-account API isolation tests.
- [ ] Backup/Storage coverage and isolated restore rehearsal.
- [ ] Staging deployment and health/readiness verification.
- [ ] Feature-specific acceptance tests before any shared feature gate is enabled.

The staging project had zero Auth users, Stories, upload-registry rows, cleanup jobs and Storage objects at preflight. This is a clean test environment, not evidence that real-user flows or backup recovery work.

**Purpose:** verify the active authentication architecture and gated application APIs without relying on Firebase identity mapping or touching production.

**Current staging target:** BRAIN-DRAIN-STAGING (`gscuwaoyipuujkbvdefr`, eu-west-1). This is the selected isolated test project. The separate primary project was not changed. On 8 December the project lookup returned ACTIVE_HEALTHY while database metadata/SQL tools timed out and the issues endpoint reported hibernation; its actual migration ledger and schema remain unverified.

**Stop condition:** never use this checklist against the primary project. Do not create/switch projects or run destructive operations. A migration may be applied to staging only after its exact SQL, prerequisites and scope have been reviewed; migrations 0065 and 0066 below are already applied there.

## Circle-first UI migration — 8 December 2026

- [x] PR #22 merged to default branch at `897c2024a9e467efaab02939dc13fd519ed75c6e`.
- [x] Legacy Topics routes redirect to Circles; old standalone Topics pages and Saved Topics component removed.
- [x] Search, command palette, Library, Home feed, post cards, and post/question/note composer UX use Circles.
- [x] Existing topic IDs and database relationships preserved as hidden compatibility metadata; new posts use `general` rather than arbitrary first-topic classification.
- [x] Composer discloses that Circle selection is currently a local label while shared delivery is paused.
- [x] PR CI run `48018655357` passed lint/typecheck/tests/audit/build, Docker smoke, and Chromium/Firefox/WebKit E2E.
- [x] PR #27 merged at `fe00b7d2e5f4b6f05dd52fd287daba1109e9c9fb`; answer posts no longer inherit legacy sample IDs `t1`, `t2` or `t3`.
- [x] PR #27 exact-head CI run `48022495087` passed lint/typecheck/tests/audit/build, Docker smoke and Chromium/Firefox/WebKit E2E.
- [x] Post-merge default-branch CI run `48023294041` passed lint/typecheck/tests/audit/build, Docker smoke and Chromium/Firefox/WebKit E2E; staging deployment was skipped.
- [x] Post-merge default-branch run `48019495764` passed lint/typecheck/tests/audit/build, Docker smoke and Chromium/Firefox/WebKit E2E; deployment was skipped.
- [ ] Keep shared-Circle delivery disabled until real two-account membership, content authorization, moderation, and privacy tests pass.

## 1. Confirm the environment

- [ ] Confirm the project is the intended isolated staging project; record its non-secret project name/region privately.
- [ ] Confirm the staging Netlify site origin, same-origin /api Function routes, Supabase URL and configured Google OAuth callback/redirect allow-list.
- [ ] Confirm VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are correct for the browser build and VITE_API_BASE_URL is empty/unset for same-origin /api.
- [ ] Confirm SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, server-only SUPABASE_SERVICE_ROLE_KEY and REDIS_URL are configured in Netlify Function runtime scope; keep all secrets out of browser build variables.
- [ ] Confirm no service-role key, DB URL, Redis credential or scheduler secret appears in client variables, build artifacts, logs or responses.
- [ ] Confirm shared-feature flags and the live TSRG source interlock remain off for the initial auth-only tests.

## 2. Prepare test identities

- [ ] Create two disposable Supabase Auth users, A and B, in the isolated staging project using the approved test method.
- [ ] Keep their credentials outside chat, logs, source control and test artifacts.
- [ ] Do not create Firebase identities, shadow users or rows in user_identity_map; that is not the active architecture.
- [ ] Keep any existing experimental accounts untouched.

## 3. Verify the Supabase Auth lifecycle

For both A and B, test and record sanitized outcomes for:

- [ ] Signup and email confirmation.
- [ ] Email/password login and invalid/expired password behavior.
- [ ] Google OAuth through the real browser PKCE redirect/callback flow, including allowed and rejected redirect origins.
- [ ] Session restoration after page reload and access-token refresh.
- [ ] Logout and subsequent rejection of the old session.
- [ ] Password recovery request, callback, password change and fresh login.
- [ ] Account switch in the same tab and across multiple tabs; old account caches and in-flight requests must not be shown as the new account.
- [ ] Expired, malformed, wrong-project, anon-role and service-role tokens must not be accepted as authenticated user sessions.
- [ ] Auth upstream outage and missing server configuration must fail closed without exposing upstream payloads or tokens.

## 4. Verify API authorization and recent authentication

- [ ] Verify /api/healthz liveness and /api/ready readiness against staging; readiness must include the configured cloud dependencies and shared Redis.
- [ ] Verify /api/me (or the current equivalent) returns only the authenticated user's own canonical Supabase UUID and is not publicly cacheable.
- [ ] For each enabled private API route, test A can access A's records and cannot read, create on behalf of, update or delete B's records.
- [ ] Repeat in reverse: B cannot access or mutate A's records.
- [ ] Test unauthenticated, malformed token, stale session, wrong-owner and unavailable database responses.
- [ ] For sensitive writes protected by requireRecentAuthentication, verify recent authentication succeeds and a session older than the configured five-minute window is rejected; verify the timestamp comes from server-verified Supabase claims, not a caller header.
- [ ] Confirm browser/API responses never expose service-role keys, voter identities, private fields, raw upstream SQL errors or private content in caches.

## 5. Reconcile migrations and database security before enabling features

- [ ] Re-read the actual migration ledger and compare it with the repository files; do not assume repository numbering matches Supabase's applied migration names.
- [ ] Inspect only metadata first: tables/columns, indexes, constraints, RLS flags and policies, table/column grants, role membership, function signatures/owners/bodies/EXECUTE grants, triggers and Storage buckets/policies.
- [ ] Check the actual follow graph shape; do not assume follows and user_follows are interchangeable.
- [ ] Identify any already-applied SQL by actual ledger version and object definitions. Never edit/replay an applied migration.
- [ ] Verify database and Storage backup/recovery coverage. Database backup alone does not include Storage object bytes or all Auth/project settings.
- [x] Migration 0065_queue_unpublished_story_media_deletes.sql has been reviewed and applied to BRAIN-DRAIN-STAGING only. Ledger version 20261207144120 records name queue_unpublished_story_media_deletes. Post-apply RPC existence and service-role-only EXECUTE grants were verified.
- [x] Migration 0066_seed_general_legacy_topic_classification.sql is present in the default branch. Staging ledger version 20261208082805 records `seed_general_legacy_topic_classification`; a read-only query verified the single General row and the existing NOT NULL `posts.topic_id` foreign key. Do not replay the already-applied staging migration.
- [ ] For every proposed migration, record exact SQL, intended objects, lock/availability impact, preconditions, verification queries and recovery plan. Obtain separate explicit approval before applying it.

## 6. Test features only after their own approval

Keep all feature gates off while completing auth verification. When a vertical is separately approved, test it with both accounts:

- [ ] Shared posts: idempotent create/replay, conflicting ID rejection, deletion/visibility behavior and author isolation.
- [ ] Comments: nested replies, edit/delete/restore/pin, keyset pagination and cross-account isolation.
- [ ] Weighted reactions: own-state reads only, revision conflicts, operation replay, remove-then-select behavior, uncertain response reconciliation, recent-auth policy and zero public voter/count leakage.
- [ ] Stories: image/video/PDF validation, upload-size limits, signed URL expiry, partial upload cleanup, atomic publish, delete-versus-publish race and retry after Storage failure.
- [ ] Following: correct UUID-native graph, bounded pagination, ownership checks and graceful failure.
- [ ] Brain attachment/media post flows: keep unavailable until visibility checking and upload authorization are atomic and tested.
- [ ] TSRG: keep live serving disabled. Validate candidate visibility/moderation first, then trusted signal provenance, globally stable pagination, minority-evidence handling, fairness, adversarial/coordination tests, privacy and rollback in a separately reviewed process.
- [ ] Points, stakes, truth adjudication and automatic rewards/penalties: remain out of scope until there is a trusted ledger and approved outcome process.

## 7. Scheduled Story cleanup verification

- [x] GitHub Actions workflow `.github/workflows/stories-cleanup.yml` is enabled and contains an hourly schedule plus manual dispatch.
- [ ] Confirm repository variable `STORY_CLEANUP_STAGING_ENABLED=true` for scheduled staging runs.
- [ ] Confirm `STORY_CLEANUP_STAGING_BASE_URL` targets the staging API over HTTPS.
- [ ] Confirm `STORY_CLEANUP_STAGING_SECRET` is present in GitHub Actions secrets and matches the API's `STORY_CLEANUP_SECRET`; never paste or log the value.
- [ ] Manually dispatch the staging workflow and verify HTTP 200, completed batches and zero failed cleanup jobs. Latest observed scheduled invocation `47979272764` (8 December 2026) skipped both cleanup jobs; there is no successful cleanup execution and no manual dispatch run yet.
- [ ] Keep production cleanup disabled until the primary API deployment and production URL/secret are independently verified.

## 8. Release evidence

- [ ] Attach exact commit SHA and exact Actions run links.
- [ ] Record browser/device and account-isolation results without credentials, emails, tokens, private content or complete account IDs.
- [ ] Record actual migration ledger and sanitized metadata diffs.
- [ ] Record tested backup recovery scope, including Storage and other external services.
- [ ] Record feature flags and source-level interlocks left disabled or enabled, with approval reference.
- [ ] Record deployment origin, health/readiness result, monitoring and rollback details.
- [ ] Mark a gate complete only when its real test evidence exists. Mocks, synthetic PGlite tests and green CI must be labeled as such.

**Expected result before staging sign-off:** both test accounts pass the Auth lifecycle and account isolation checks, the exact environment and schema are known, recovery is verified, and every feature left enabled has passed its own two-account tests. The current staging result remains BLOCKED until real Auth identities, account isolation, backup/restore and deployment checks pass. The primary project must be reconciled separately; do not infer its state from staging.
