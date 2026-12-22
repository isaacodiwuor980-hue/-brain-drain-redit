# MindSpool Production Readiness — Survey and Execution Plan

**Survey date:** 2026-12-22  
**Implementation line:** `arena/10f21561-brain-drain-redit`  
**Release target:** `main`  
**Backend authority:** Supabase only  
**Deployment boundary:** No Netlify or production deployment work in this phase.

This is an evidence-led execution plan. A checkbox is not complete because code exists: it requires an exact-commit validation result and, for connected services, a read-only or explicitly approved acceptance result.

## 1. Operating rules

1. Extend the existing Arena application and its current Circle, feed, TSRG, auth, messaging and API architecture. Do not create parallel replacements.
2. Preserve Supabase as the sole database and authentication authority.
3. Keep release gates and database feature flags disabled until the matching server, schema, authorization and client paths are accepted together.
4. Do not replay staging migrations wholesale into primary. Reconcile schema and data contracts first.
5. Do not run production DDL, alter Auth security settings, change default ACLs, provision real accounts, or deploy without an approved maintenance window and verified recovery path.
6. Do not mark a connected-service gate complete based on PGlite, mock tests or disposable CI PostgreSQL alone.
7. Keep all changes zero-cost and avoid introducing a paid service dependency.
8. Do not merge into `main` until the exact final integration commit passes the full required checks and the external gates are signed off.

## 2. Current evidence baseline

### 2.1 Repository and CI

- The GitHub default branch is `main`; it is currently not protected.
- The Arena integration branch is separate from `main`.
- The most recent Circle governance PR (#141) is still draft and unmerged.
- PR #140 is a broad hardening and live Supabase RPC contract audit based on `main`; it remains draft. Its work must be reviewed and selectively reconciled, not blindly merged over Arena.
- PR #143 adds Discover rail People-search entry points; it is open against Arena.
- PR #137 contains UUID follow-counter migration work; PR #139 contains comment/vote availability UX work. Their exact relationship to the current Arena tree must be checked before any additional port.
- The latest CI run on PR #143 (run `51016331778`, head `8683c6e38f78431725883b61bbfbfa4cfc19c3bf`) failed at TypeScript typecheck. The fetched job log reports five `Post.localOnly` type errors, while the PR head's fetched `PostCard.tsx` blob did not contain those references. This discrepancy must be resolved by checking the exact workflow checkout and log provenance rather than assuming the run corresponds to the current branch contents.
- A corrective source commit `7e2ca30d6d881d411802391ce964c270486f47bf` adds the missing optional `Post.localOnly` field to the Arena `Post` type. It has not yet been validated by a completed exact-head CI run.
- The latest failure log also shows 393 test files / 1,986 tests passing, dependency audit reporting zero vulnerabilities, and the production build completing. These successes do not override the failed TypeScript gate.
- The PostgreSQL 17 UUID follow-counter concurrency job passed. Other dependent PostgreSQL, backup/restore, Docker and browser jobs were skipped after the quality job failed.

### 2.2 Connected Supabase projects

The current connected projects are both `ACTIVE_HEALTHY` on PostgreSQL 17.12:

| Role | Project | Migration records | Public tables | Public functions | SECURITY DEFINER functions |
|---|---|---:|---:|---:|---:|
| Primary | `reemwkxwtchqsjjmtjuh` | 37 | 52 | 58 | 50 |
| Staging | `gscuwaoyipuujkbvdefr` | 83 | 73 | 77 | 70 |

A separate project named `ISO BRAIN SOCIAL` is `INACTIVE`; it is not part of the current primary/staging pair and must not be resumed or modified as part of this work.

Observed drift from the latest schema inventory:

- 25 tables exist only in staging.
- 4 tables exist only in primary.
- 15 shared tables have column, type, default, check or comment differences.
- Known incompatible contracts include `habits.completion_log` (JSONB vs text[]), `skills.reviewer_id` (UUID vs text), differing `user_follows` identity/column contracts, and different Circle membership-role contracts.
- The 19 December RPC inventory found 56 route-bound RPCs: 25 in both projects, 25 staging-only, 1 primary-only and 5 absent from both.
- Staging-only RPCs include core TSRG snapshot operations, weighted-vote operations, Circle membership/settings operations, comments, messaging, habits, mentorship, onboarding and follow operations. Therefore a green source build does not prove primary runtime compatibility.

### 2.3 Database security and storage

A fresh read-only catalog query on both projects found:

- 0 direct `anon` or `authenticated` grants on public tables.
- 24 default-ACL entries per project that grant `anon` and/or `authenticated` privileges for future objects created by `supabase_admin` in `public` (table, sequence and function classes). This is a default-privilege risk even though current direct browser table grants are zero.
- 27 server feature flags on each project; 0 are enabled.
- 17 RLS-enabled public tables with no policy in primary and 49 in staging. This is not automatically a vulnerability because direct browser grants are closed, but each table must be classified as service-only, RPC-only or requiring a policy. Do not add blanket policies.
- Primary has 0 Storage object policies. Staging has 4 policies, all scoped to owner operations on `profile-media`.
- Both projects have a private `stories-media` bucket with a 10 MiB object limit. Its private status is correct; the missing primary Storage policies mean a real authenticated upload/read/delete acceptance path is still required before shared Stories media can be enabled.
- Primary Supabase Auth currently reports leaked-password protection disabled. Auth URL allow-list, production site URL, mailer auto-confirm and SMTP configuration require a fresh settings review before launch.

### 2.4 Feature status

- **Circles:** existing Circle page/admin components and core API work are present. Remaining work includes the full member lifecycle, Circle-scoped moderation/reporting, event registration, photo albums, files/pins, scheduled posts, activity/audit history, in-Circle search, Circle chat and verified badge eligibility. Unsupported surfaces must remain clearly unavailable until their complete server-side paths exist.
- **TSRG:** source ranking, candidate allocation and persistent snapshot work exist in the repository. Primary does not yet expose the complete snapshot RPC set. Production candidate freshness, allocation correctness, privacy filtering, cursor replay, revocation and retention must be verified against the target schema.
- **Weighted voting/comments:** source and SQL contracts exist in different stages, but live primary/staging compatibility and two-account authorization remain unaccepted.
- **Stories:** private bucket and cleanup/upload registry objects exist; primary policy and real account access tests are incomplete.
- **Brain collaboration:** repository/API/migration work exists; real signed-JWT two-account permission and revocation tests are incomplete.
- **API runtime:** source has Node/Express and worker/adapter hardening work. Production API hosting, Redis/rate-limit durability, CORS and secret configuration have not been accepted.
- **Backup/restore:** disposable PostgreSQL encrypted backup/restore tests have passed on prior exact commits. A primary-derived restore that includes database, Auth configuration/users and Storage bytes is not yet evidenced.
- **Release:** no production deployment has been performed; Netlify remains intentionally untouched.

## 3. Execution workstreams and acceptance gates

### W0 — Establish a trustworthy source and CI baseline
- [ ] Confirm the exact current head SHA of the Arena integration branch and all open PR heads.
- [ ] Resolve the mismatch between PR #143's TypeScript log and its fetched Git tree.
- [ ] Validate the `Post.localOnly` type correction on the exact current branch.
- [ ] Run lint, TypeScript, all unit/integration tests, dependency audit, production build and all independent PostgreSQL/browser/Docker jobs.
- [ ] Ensure quality failure does not silently skip unrelated independent security/concurrency checks where the workflow can safely run them.
- [ ] Reconcile PR #121/#143, #140, #141, #139 and #137 by path and commit ancestry; preserve Arena implementation and avoid stale overwrites.
- **Done when:** exact integration head is green across all required CI jobs and PR state/ancestry is unambiguous.

### W1 — Circle parity and governance
- [ ] Audit the current CirclePage, CircleRootAdmin, CircleMemberList, hooks, API routes, RPCs, migration chain and tests against the Facebook Groups-like requirement.
- [ ] Complete server-enforced member join/request/approve/decline/remove/ban/unban/leave flows, with privacy-aware access and audit records.
- [ ] Complete owner/co-owner/admin/moderator capabilities and safe transfer/revocation; finish PR #141's idempotency and exact-head validation.
- [ ] Implement Circle-scoped reports, moderation queue, enforcement, member alerts and audit history.
- [ ] Implement Events and RSVP/registration, Photos/albums and media access, Files/pins, scheduled posts and Circle activity.
- [ ] Implement Circle chat and in-Circle search only after access scoping and retention rules are specified and tested.
- [ ] Connect badges to a verified qualification pipeline; do not grant badges from clicks or unverified counters.
- [ ] Add PGlite migration replay/rollback tests, API tests, UI interaction tests and two-account access tests for each capability.
- **Done when:** every visible Circle control has a real server-backed effect, every sensitive operation is server-authorized, and unauthorized access is denied in tests.

### W2 — TSRG live ranking and feed snapshots
- [ ] Reconcile the complete RPC/table contract required by the feed API between source, staging and primary.
- [ ] Verify candidate-generation inputs, scorer/allocator versioning, fairness/discovery buckets, per-viewer isolation, request idempotency, cursor monotonicity, expiry and cleanup.
- [ ] Verify that blocks, membership, moderation and visibility changes revoke access to previously issued snapshot items.
- [ ] Verify that no hidden/private post, internal moderation field or cross-account record can leak through snapshot responses.
- [ ] Add representative synthetic load and fairness tests; measure query plans and bounded work.
- [ ] Keep the feed snapshot feature disabled on primary until migrations and signed-JWT tests pass.
- **Done when:** the exact primary schema supports the full live pipeline and real-account concurrency/revocation tests pass.

### W3 — Schema and migration reconciliation
- [ ] Build a complete inventory of tables, columns, types, defaults, constraints, indexes, triggers, enums, functions, owners, SECURITY DEFINER/search_path, execute grants, RLS policies and Storage policies.
- [ ] Create a migration-by-migration dependency map from primary and staging. Identify divergent or semantically conflicting migrations.
- [ ] Reconcile data types and identity contracts before adding dependent RPCs.
- [ ] Resolve the primary Supabase development branch `main` migration failure without replaying staging wholesale.
- [ ] Prepare forward-only, reviewed migrations and reversible data transformations with explicit preflight and postflight assertions.
- [ ] Run every proposed migration against disposable PostgreSQL/PGlite and a disposable Supabase branch only if the quoted cost is zero and no production data is copied.
- **Done when:** the same ordered migration chain can build a clean schema and safely upgrade a primary-derived clone with no unexplained drift.

### W4 — Default ACL, RLS, function and Storage hardening
- [ ] Prepare an owner-executable correction for `supabase_admin` default ACLs; verify future table/sequence/function defaults do not grant browser roles.
- [ ] Confirm current object grants and SECURITY DEFINER function grants for every exposed function.
- [ ] Classify every RLS-enabled/no-policy table and preserve service-only boundaries; add narrow policies only when direct client access is intentionally required.
- [ ] Add private Stories Storage upload/read/delete authorization bound to account, story, Circle membership, expiry and moderation status.
- [ ] Test object path traversal, cross-account reads/writes, deleted-story cleanup, expired upload leases and revocation.
- **Done when:** catalog checks show least privilege, and two-account API/PostgREST/Storage tests prove isolation.

### W5 — Auth and account security
- [ ] Re-check primary/staging Auth configuration: leaked-password protection, site URL, redirect allow-list, email confirmation, SMTP, rate limits and password/session policies.
- [ ] Produce a safe settings change list and owner-controlled application sequence.
- [ ] Provision dedicated staging test accounts only after owner approval; never use real user credentials in CI.
- [ ] Run two-account signed-JWT tests for private/public/Circle posts, follow/unfollow, comments, weighted votes, Brain collaboration, messaging, Stories and Storage.
- [ ] Verify account deletion/revocation and session-change behavior.
- **Done when:** all account-bound actions prove positive and negative access outcomes using real Supabase-issued JWTs.

### W6 — Backup, restore and disaster recovery
- [ ] Define recovery point and recovery time objectives for the initial release.
- [ ] Create an encrypted primary-derived backup including database, Auth configuration/users, Storage object inventory and bytes, and required project settings.
- [ ] Restore into an isolated project with no production traffic.
- [ ] Verify row counts, object digests, Auth login, RLS, RPCs, media access and migration ledger after restore.
- [ ] Document restore command sequence, key custody and rollback.
- **Done when:** a timed isolated restore passes end-to-end and produces an auditable evidence record.

### W7 — API and runtime readiness (without deployment)
- [ ] Verify Node/Express API route parity and the currently intended hosting adapter.
- [ ] Verify Redis-backed rate limiting, startup fail-closed behavior, health/readiness endpoints, request IDs, body limits, CORS, trusted proxy/IP handling and graceful shutdown.
- [ ] Inventory required secrets and confirm none are committed or exposed to browser bundles.
- [ ] Verify production configuration using fixture secrets in CI and local runtime smoke tests.
- [ ] Keep actual hosting configuration and deployment for a later authorized phase.
- **Done when:** local production-mode and container/worker runtime checks pass with no production deployment required.

### W8 — Release governance and final merge
- [ ] Enable GitHub branch protection for `main` with required quality, security, database and E2E checks.
- [ ] Require review for schema/security-sensitive changes.
- [ ] Reconcile the final Arena tree against `main`; preserve history and avoid force pushes.
- [ ] Merge only the validated final integration PR after all gates are accepted.
- [ ] Verify `main` commit, required status checks and release notes.
- [ ] Leave deployment disabled until the separate hosting phase is approved.
- **Done when:** `main` contains the verified integration commit and branch protection prevents unvalidated changes.

## 4. External owner-controlled dependencies

The following cannot be truthfully completed from repository code alone:

- Supabase Auth dashboard settings that require owner-level control.
- Default ACL corrections requiring the correct database owner/administrator role.
- Production migrations and release-flag activation.
- Creation of staging test identities and real signed-JWT acceptance.
- Primary-derived backup and restore where project backup/export permissions or Storage bytes are unavailable.
- Branch-protection configuration if the connected GitHub identity lacks repository administration permission.
- Production hosting secrets and deployment.

For each dependency, repository-side preparation, migration scripts, tests and runbooks should be completed first. The actual external operation must be explicitly authorized and verified after execution.

## 5. Current priority order

1. W0 — exact source/CI baseline and PR reconciliation.
2. W3 — full schema/migration contract map.
3. W4 + W5 — authorization, ACL, Auth and Storage.
4. W2 — primary-compatible TSRG and feed correctness.
5. W1 — complete Circle server-backed feature set.
6. W6 — primary-derived recovery acceptance.
7. W7 — API runtime acceptance without deployment.
8. W8 — protected final merge into `main`.

## 6. Evidence log

| Date | Evidence | Result |
|---|---|---|
| 2026-12-22 | Connected project status | Primary and staging both ACTIVE_HEALTHY; separate legacy project inactive |
| 2026-12-22 | Supabase catalog counts | Primary 37 migrations / 52 tables / 58 functions; staging 83 / 73 / 77 |
| 2026-12-22 | Default ACL and grants query | 24 browser-role default ACL entries on each project; 0 direct browser table grants |
| 2026-12-22 | Feature flags | 0 of 27 enabled on each project |
| 2026-12-22 | Storage policy query | Primary 0 object policies; staging 4 profile-media owner policies |
| 2026-12-22 | Supabase Auth issue scan | Primary leaked-password protection disabled |
| 2026-12-22 | GitHub Actions | Follow-counter PostgreSQL 17 job passed; quality job failed TypeScript; downstream jobs skipped |
| 2026-12-22 | Source correction | Added optional `Post.localOnly` field to the Arena Post type; exact-head validation pending |

## 7. Final release definition

MindSpool is not production-ready until all workstreams W0–W8 have evidence, all external dependencies have been executed and re-verified, all production feature flags remain off until their individual acceptance gates pass, and the final protected `main` commit has green required checks.

No statement that “everything is addressed” is valid before that definition is met.
