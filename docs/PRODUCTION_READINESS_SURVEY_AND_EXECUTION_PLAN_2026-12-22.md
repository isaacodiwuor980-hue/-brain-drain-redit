# MindSpool Production Readiness — Survey and Execution Plan

**Updated:** 22 December 2026  
**Working branch:** `arena/10f21561-brain-drain-redit`  
**Production target:** `main`  
**Deployment target:** Cloudflare Workers + Static Assets. Production deployment remains deferred until release gates pass; Netlify is not the target.

## Current release-gate snapshot — 29 December 2026

This dated snapshot supersedes older repository, CI, Supabase, and hosting status statements in the historical workstream notes below. Historical entries are retained for traceability and must not be treated as current live state.

### Exact source and CI

- Integration candidate: PR #159, branch `arena/6d15e837-brain-drain-redit`, head `89af5c5f56238929317e6805b80abf190b0c1704`; PR remains open and unmerged.
- Exact-head PR CI run `52486189744` completed successfully with all 8 jobs green, including lint/typecheck/tests/audits/build, encrypted disposable PostgreSQL restore, Chromium/Firefox/WebKit E2E, PostgreSQL concurrency suites, and Docker runtime smoke.
- Documentation branch head `2f4cf15610ae07f649a8d24cc32bcb93a1cd032f` completed push CI run `52491444086` successfully. Lint, typecheck, tests, RPC/provenance/security audits, production build, bundle checks, Cloudflare Worker dry-run and local Worker runtime smoke passed; the Docker job was skipped by workflow conditions and is not counted as a pass.
- PR #165 remains a draft documentation-only PR based on the integration branch. It must stay dependent on PR #159; its branch needs to be synchronized with the latest integration head before merge.
- GitHub rulesets query returned no rulesets. The current integration could not read classic branch protection (HTTP 403); owner verification/configuration is still required.

### Connected Supabase posture (latest repository-recorded snapshot; not re-queried live in this pass)

- Primary: 80 migration-ledger records; 84/84 public tables RLS-enabled; zero direct browser table/column grants; 2 Auth users; Auth breached-password protection disabled; custom SMTP not configured; development branch `ab279bd1` is recorded as `MIGRATIONS_FAILED`.
- Primary has a critical feature-gate mismatch: `mutual_match_v1 = true` in the database while repository `CONTENT_RELEASE_GATES.mutualMatch` and Cloudflare variable remain `false` (27/28 other Primary flags are false). Do not enable or expose the feature; owner must reconcile the database flag safely and verify it remains dark.
- Staging: 102 migration-ledger records; 28/28 feature flags false; 2 migrations from 28 December remain pending wake/application; the project is recorded as inactive/paused, with live signed-JWT two-account acceptance outstanding.
- No production database setting, migration, ACL, feature flag, or data was changed by this documentation work.

### Remaining production blockers and owners

1. **Supabase owner:** enable breached-password protection and verified custom SMTP; apply and verify proposal `0033` least-privilege default ACLs under the correct owner role; investigate/recover the failed development branch without resetting or discarding data.
2. **Backup/recovery owner:** create and restore a Primary-derived encrypted backup that includes PostgreSQL, Auth and Storage; verify schema, row/object counts, and login behaviour in an isolated target.
3. **Staging acceptance owner:** wake staging through the approved process; provision two controlled accounts; run signed-JWT tests against the actual staging API for ownership and cross-account denial across posts, comments, reactions, follows, messaging, Circles, Brains and Storage; redact evidence and clean up test data.
4. **Cloudflare owner:** verify Worker + Static Assets, bindings, secrets, DNS, TLS, custom domain, environment separation, logs/alerts, health/auth/API smoke tests, rate-limit/burst/capacity measurements and rollback. Do not paste secrets into chat.
5. **GitHub owner:** configure a `main` ruleset requiring successful exact-head CI and review, prohibit force pushes, verify Actions secrets/variables by presence only, and ensure the final candidate has all required checks green.
6. **Accessibility/release owner:** complete keyboard, screen-reader, contrast, responsive and physical-device checks; record backup timestamp, exact release SHA, rollback target and explicit owner sign-off.

Keep all shared features dark-gated. CI is green for the integration candidate, but no production deployment or merge to `main` is authorized by this checklist alone.

## 1. Operating rules

- Continue in the existing Arena implementation. Do not rebuild the application or replace working modules.
- Supabase is the only intended backend and authentication authority.
- Keep all new shared features and server feature flags disabled until their database, API, authorization, media and two-account acceptance gates pass.
- Never run an unreviewed migration chain against primary or staging. Never infer a migration is safe from a green PGlite test alone.
- Preserve all existing content and history. Legacy data with uncertain identity mapping must be retained or rejected, never silently reassigned.
- Prefer free tooling and repository-side preparation. No paid service, production setting or deployment is to be assumed available.
- Report validation only for the exact commit and exact workflow run that passed.

## 2. Current evidence baseline

### 2.1 Repository and CI

- GitHub default branch is `main`; branch protection is currently off.
- The Arena line is integrated into `main` via PR #145 (`67faee0`), PR #148 (`5e4ae82`), PR #149 (`62a8120`), PR #150 (`a93cb74`) and PR #151 (`5d59d25`), 22 December 2026. Each head passed exact-head pull-request CI and a post-merge `main` run with all seven jobs green (latest: run 51109679809 at `5d59d25`). No production deployment has occurred.
- Circle governance idempotency and the 24-index proposal from PR #141 have been ported into Arena.
- People discovery entry points and the local-only post lifecycle changes from PR #143 have been ported into Arena. PR #140's remaining hardening — safe local-storage parsing for hidden/reported post ids (`lib/local-post-prefs.ts`), `.assetsignore` widening plus `CSP_FRAME_ANCESTORS` validation in `scripts/prepare-cloudflare-assets.mjs`, and their tests — is now on `main` as well (port landed on the integration branch after #149).
- The hardcoded synthetic PostCard identity was replaced with the authenticated profile ID. Publication now requires a matching server post ID before the local-only marker is cleared; the latest local record is preserved during that update.
- Story media cleanup path validation was tightened with a forward migration using an explicit literal-dot expression.
- The most recent completed exact Arena validation before the latest local-only confirmation commit passed lint, typecheck, unit/integration tests, audit, build, PostgreSQL concurrency tests, backup/restore test and all three browser suites. Docker was skipped on that push event.
- PR #143's separate validation run passed all seven jobs, including Docker, but its merge ref was based on an earlier Arena commit. It is not proof for the latest Arena head.
- The current Arena head still needs a fresh exact-commit CI run after the most recent source changes.

### 2.2 Connected Supabase projects

Both connected projects are ACTIVE_HEALTHY on PostgreSQL 17.12.

| Metric | Primary | Staging |
|---|---:|---:|
| Migration ledger records | 37 | 83 |
| Public tables | 52 | 73 |
| Public functions | 58 | 77 |
| SECURITY DEFINER functions | 50 | 70 |
| Auth users | 2 | 0 |
| Server feature flags | 27 | 27 |
| Enabled server feature flags | 0 | 0 |
| Direct anon/authenticated grants on public tables | 0 | 0 |

There are 25 staging-only tables, 4 primary-only tables and 15 shared tables with schema differences. Full details are recorded in `docs/SCHEMA_RECONCILIATION_2026-12-22.md`.

### 2.3 Migration provenance

The active repository migration directory contains 92 SQL files. The primary-history reference archive contains 12 exact historical SQL statements recovered from the primary ledger. The offline audit classifies the primary ledger as 7 exact active matches, 17 name/version drifts, 12 archive matches and 1 unmatched historical record. Staging has 0 exact active matches, 22 name/version drifts and 61 ledger-only records.

This is not a common replayable chain. Do not use `supabase db push`, bulk migration repair or staging-to-primary replay until the ledgers and schema effects have been reconciled independently.

### 2.4 Security and feature contract findings

- Explicit browser-role default ACLs exist for future `supabase_admin` objects in `public`, `graphql_public` and `graphql`: 24 entries per schema, 72 per project. PostgreSQL's global default also grants PUBLIC EXECUTE on new functions. Proposal 0033 and PGlite tests cover these defaults; no live ACL change was made.
- Primary has 0 Storage object policies; staging has 4 profile-media policies. Stories media is intentionally server-mediated using the private bucket, service-role API operations, upload registry and short-lived signed URLs. Do not add broad direct browser Storage policies.
- Both projects have 27 feature flags, all disabled.
- Primary leaked-password protection is disabled. Auth settings require an owner-controlled change.
- Primary exposes 0 TSRG functions; staging exposes 5.
- Weighted-vote/reaction function inventory is 1 legacy notification function in primary versus 4 in staging.
- Circle/community functions are 4 in primary and 7 in staging; the new admin governance RPC set is absent from both connected projects.
- Twenty inspected Brain-collaboration functions have matching bodies across primary and staging, but real two-account authorization and revocation acceptance remains outstanding.
- Nine Story functions exist in both projects; one cleanup RPC body differs. The staging version has a weaker extension-separator regex. The new forward correction is not applied.
- Primary `user_follows` is an empty text-key table (`follower_id`, `followee_id`); staging has the UUID-key contract (`follower_id`, `following_id`). The follow-count migration requires the UUID contract and will fail on primary until the migration path is reconciled. The primary table is empty and has no dependent foreign keys, views, triggers or functions, but this does not authorize an automatic schema change.
- Staging's direct `community_members` INSERT policy only checks that the inserted `user_id` equals `auth.uid()`; it does not independently enforce Circle privacy/screening/ban state. Current direct browser grants are zero. Keep membership writes behind server-authorized RPCs and reconcile the policy before any direct grants are introduced.

## 3. Execution workstreams

### W0 — Exact source and CI validation

- [x] Correct the People-search TDZ and missing test mock.
- [x] Add PostgreSQL 17 UUID follow-counter concurrency coverage.
- [x] Add strict TSRG snapshot projection and cursor-order validation.
- [x] Add synthetic TSRG scale/diversification regression coverage.
- [x] Add default-ACL proposal tests, including the global PUBLIC function default.
- [x] Port Circle governance idempotency tests and the foreign-key index proposal.
- [x] Add Story media cleanup regex regression coverage.
- [x] Bind PostCard sharing identity to the authenticated profile.
- [x] Run full CI on the latest exact Arena head, including Docker through a PR validation event: passed repeatedly with all seven jobs — e.g. PR validation runs 51076355238, 51088926188, 51094942873, and post-merge `main` runs 51080859123, 51085188869, 51091278959, 51109679809.

**Acceptance:** exact latest SHA has lint, typecheck, all tests, audit, build, all PostgreSQL concurrency jobs, browser E2E and Docker smoke green.

### W1 — Circle parity and governance

- [x] Port Circle admin governance idempotency and durable replay handling.
- [x] Add PGlite coverage for governance replay and payload mismatch.
- [x] Add proposal 0032 for the 24 staging foreign-key indexes.
- [ ] Complete member request/approve/decline/remove/ban/unban/invite/leave lifecycle. Merged in `5e4ae82` (PR #148): request/approve/decline/remove/ban (timed + permanent)/unban and leave are server-enforced with idempotent mutations and PGlite replay coverage. `invite` is not yet in `main` — it lives in open PR #146 (`work/circle-invitations-v1`).
- [ ] Complete Circle-scoped reports, moderation queue, enforcement, alerts and audit history. Merged in `5e4ae82`: capability-checked ban roster and moderation audit reads, plus join-time ban enforcement. Reports, the moderation queue, alerts and broader enforcement remain open.
- [ ] Implement Events/RSVPs, Photos/albums/media, Files/pins, scheduled posts and activity history.
- [ ] Implement Circle chat and in-Circle search with server-side audience scoping.
- [ ] Connect badges only to verified qualification evidence.
- [ ] Add real two-account authorization tests for every sensitive Circle action.

**Acceptance:** every visible Circle control has a durable server-backed effect; privacy, membership, role and moderation rules are enforced server-side.

### W2 — TSRG and persistent feed

- [x] Add strict snapshot page schema and reject unexpected database fields.
- [x] Validate monotonic cursor ordering and continuation bounds.
- [x] Add synthetic scale/diversification tests.
- [x] Add PostgreSQL 17 snapshot create/read/revocation concurrency CI.
- [ ] Reconcile primary's missing TSRG tables/RPCs and staging's five-function pipeline.
- [ ] Validate candidate freshness, fairness/discovery allocation, per-viewer isolation, visibility revocation, retention and cleanup on a primary-derived copy.
- [ ] Run real signed-JWT two-account snapshot and privacy tests.

**Acceptance:** exact primary schema supports the complete live pipeline and account-isolation/revocation tests pass.

### W3 — Migration and schema reconciliation

- [x] Capture primary and staging migration ledger snapshots.
- [x] Add offline provenance audit and primary-history reference archive.
- [x] Inventory high-impact Story, Circle, TSRG, weighted-vote and Brain RPC differences.
- [ ] Resolve all 17/22 active migration name/version drifts and primary/staging ledger-only records.
- [x] Add proposal 0034 and PGlite tests for empty-primary text-table archival, non-empty fail-closed behavior and staging UUID compatibility.
- [ ] Build a common clean-install and primary-upgrade sequence with explicit preflight/postflight checks.
- [ ] Test the full sequence against a primary-derived isolated restore before any connected migration.

**Acceptance:** one documented, reproducible migration strategy builds a clean schema and upgrades a primary-derived copy without unexplained drift.

### W4 — ACL, RLS and media security

- [x] Add proposal 0033 to revoke global PUBLIC function execution and browser-role defaults in three schemas.
- [x] Add PGlite tests proving future table/sequence/function privileges remain least-privilege.
- [x] Add Story cleanup path regex forward migration and service-role grant preservation.
- [ ] Apply ACL correction in an owner-authorized session after backup and verify catalog postconditions.
- [ ] Classify all RLS-enabled/no-policy tables and reconcile stale broad policies.
- [ ] Validate Story signed URL, upload, delete, expiry and revocation using two real JWTs.
- [ ] Verify scheduled Story cleanup workflow variables and secret on the default branch.

**Acceptance:** catalog and two-account API/PostgREST/Storage tests prove isolation; no broad direct browser grants.

### W5 — Auth and account security

- [ ] Enable leaked-password protection in primary and verify staging/primary Auth configuration.
- [ ] Review site URL, redirect allow-list, email confirmation, SMTP, rate limits and session policies.
- [x] Add a staging-only two-account acceptance harness that creates/cleans two disposable users, checks ownership, denies direct PostgREST reads on 28 sensitive public tables and denies direct listing of the private Stories bucket.
- [ ] Provision/verify staging API environment and run the harness with staging-only credentials.
- [ ] Run feature-specific signed-JWT positive and negative tests for posts, follow/unfollow, comments, weighted votes, Brain collaboration, messaging, Stories and Circles.
- [ ] Verify account deletion, session changes and revocation.

**Acceptance:** all account-bound operations prove positive and negative outcomes using Supabase-issued JWTs.

### W6 — Backup and restore

- [x] Pass encrypted PostgreSQL backup and isolated restore round-trip in CI.
- [ ] Produce a primary-derived backup including database/Auth records, Storage object bytes/digests and project Auth settings. The current `backup-supabase.sh` is PostgreSQL-only and is not sufficient by itself.
- [ ] Restore into an isolated project without production traffic.
- [ ] Verify row counts, object hashes, Auth login, RLS, RPCs, media access and migration ledger.
- [ ] Record timed RPO/RTO and restore evidence.

**Acceptance:** an isolated primary-derived restore passes end-to-end.

### W7 — API and runtime readiness (no deployment)

- [x] Pass production build and Netlify function/Worker bundling checks.
- [x] Pass local Worker runtime smoke in CI.
- [ ] Verify Redis-backed rate-limit configuration and production fail-closed behavior with actual environment secrets.
- [ ] Verify CORS, trusted proxy/IP, health/readiness, request IDs, body limits and graceful shutdown in the intended runtime.
- [ ] Verify API hosting and secret configuration without deploying.

**Acceptance:** production-mode runtime checks pass using fixture secrets; actual deployment remains deferred.

### W8 — Final release governance

- [ ] Enable branch protection for `main` with required checks.
- [ ] Require review for database/security-sensitive changes.
- [x] Reconcile final Arena history against `main` without force-pushing: PR #145 (`67faee0`) and PR #148 (`5e4ae82`) were fast-forward/merge only; no force-push was used.
- [ ] Merge only after all W0–W7 gates pass.
- [ ] Verify the exact `main` SHA and required checks.
- [ ] Keep deployment separate and deferred.

**Acceptance:** `main` contains the verified integration and cannot accept unvalidated changes.

## 4. Owner-controlled dependencies

These actions cannot be truthfully completed from repository source alone:

- Supabase Auth dashboard settings and primary Auth hardening.
- Default ACL correction requiring database-owner authority.
- Primary/staging migration repair and connected migrations.
- Disposable staging test users and real signed-JWT acceptance.
- Primary-derived backup/restore including Storage bytes and project-level Auth settings.
- GitHub branch protection if repository administration permission is unavailable.
- Production Redis/API secrets and runtime configuration.
- Production deployment; intentionally deferred.

Repository-side proposals, tests and runbooks must be ready before each owner action. No production or connected-project mutation is authorized by this plan alone.

## 5. Current priority order

1. W0 — exact-head validation after the latest source changes.
2. W3 — migration provenance and primary follow-graph reconciliation.
3. W4/W5 — owner ACL/Auth actions and two-account security acceptance.
4. W2 — primary-compatible TSRG and weighted-vote contracts.
5. W1 — complete Circle feature parity and security.
6. W6 — primary-derived recovery acceptance.
7. W7 — runtime acceptance without deployment.
8. W8 — protected merge into `main`.

## 6. Evidence log

| Date | Evidence | Result |
|---|---|---|
| 2026-12-22 | Supabase catalog | Primary 37 migrations / 52 tables / 58 functions; staging 83 / 73 / 77 |
| 2026-12-22 | Migration provenance | 92 active source files; primary 7 exact + 17 name/version drift + 12 archive matches + 1 unmatched; staging 0 exact + 22 name/version drift + 61 ledger-only |
| 2026-12-22 | Default ACL | 72 explicit browser-role defaults per project across 3 schemas, plus global PUBLIC function execution default |
| 2026-12-22 | Direct table grants and feature flags | 0 direct browser grants; 0 of 27 flags enabled in each project |
| 2026-12-22 | RPC inventory | Primary TSRG 0 / staging 5; primary weighted-vote 1 legacy function / staging 4; Circle 4 / 7; Brain collaboration 20 matching functions |
| 2026-12-22 | Story media | Private bucket, server-mediated signed URL design; one cleanup RPC regex body differs |
| 2026-12-22 | Follow graph | Primary empty text-key table; staging UUID-key table; proposal 0034 is PGlite-tested and preserves non-empty legacy data by aborting |
| 2026-12-22 | Staging Auth harness | Added a staging-only two-account script covering ownership, 28 direct PostgREST table denials and private Stories Storage listing denial; not yet run against live staging |
| 2026-12-22 | CI run 51023625751 | Completed success on Arena head before latest local-only confirmation commit; Docker skipped on push |
| 2026-12-22 | PR validation run 51022048755 | All seven jobs, including Docker, passed on an earlier merge ref; not current-head proof |

## 7. Final release definition

MindSpool is not production-ready until all workstreams W0–W8 have evidence, all owner-controlled dependencies have been executed and re-verified, every feature flag remains off until its individual acceptance gate passes, and the final protected `main` commit has green required checks.

Do not state that everything is addressed until this definition is met.


## 8. Fresh connected-project advisor and authorization survey (2026-12-22)

A new read-only survey was run against the currently connected projects. Both now report `ACTIVE_HEALTHY` (this does not imply schema parity or authorize mutations).

| Finding | Primary `reemwkxwtchqsjjmtjuh` | Staging `gscuwaoyipuujkbvdefr` |
|---|---:|---:|
| Leaked-password protection disabled | 1 warning | Not reported |
| RLS enabled with no policy | 17 tables | 49 tables |
| Unindexed foreign keys | 22 | 24 |
| Unused indexes reported by advisor | 100 (advisor cap) | 62 |

### Interpretation and required handling

- The 17/49 RLS-without-policy findings are **not automatically vulnerabilities**. Some are intentionally server-only tables accessed through the API with service-role credentials. Do not add permissive browser policies just to silence the advisor.
- The no-policy inventory includes sensitive server-managed objects such as `server_feature_flags`, Story media registries/cleanup jobs, identity mapping, Brain collaboration receipts and private workflow state. These must remain inaccessible to anon/authenticated direct table access unless a specific audited policy is designed and tested.
- The staging finding also includes `communities`; its shared Circle data path must be treated as server-mediated until a policy and signed-JWT test prove the intended public/restricted visibility semantics.
- The primary warning for leaked-password protection remains open and requires an Auth Dashboard owner action. No setting was changed.
- The unindexed-FK findings align with proposal 0032's 24-index staging inventory. Index additions must be checked against current definitions and query plans before applying; advisor-reported unused indexes are not candidates for automatic deletion, especially on a low-traffic or recently migrated project.
- Both projects' selected high-risk tables have RLS enabled and `FORCE ROW LEVEL SECURITY` disabled. That is not by itself a leak: the decisive checks are table grants, policy predicates, function ownership/ACLs and actual PostgREST behavior under anon and two distinct signed JWTs.
- A focused policy catalog query confirmed primary has policies for Circle updates/member updates, while staging's Circle policy surface is materially different. Do not infer that the two projects have equivalent Circle access just because both enable RLS.

### New evidence

- Current project listing: primary and staging both `ACTIVE_HEALTHY`; no pause/resume action was taken.
- Current Supabase advisor: primary `auth_leaked_password_protection` warning; primary 17 and staging 49 RLS-enabled/no-policy findings; 22 and 24 unindexed-FK findings respectively.
- Current table catalog: both projects have RLS enabled on `communities`, `community_members`, and Story media tables; staging additionally has the TSRG snapshot tables in the current public catalog.
- No connected migration, policy, ACL, feature-flag, Auth-setting, or Storage mutation was performed.

### Updated immediate order

1. Classify every RLS-no-policy table as server-only or policy-required; verify grants and service-role-only RPC execution. Never add blanket policies.
2. Resolve Circle primary/staging policy and function differences against actual application call paths, then add signed-JWT positive/negative tests.
3. Reconcile migration provenance and apply proposal 0032/0033/0034 only to an isolated primary-derived database first.
4. Complete the Circle server-side lifecycle and moderation features before exposing corresponding UI controls.
5. Run the staging-only two-account harness with disposable staging credentials; record output without copying secrets into GitHub.
6. Complete Auth, Storage and full primary-derived restore acceptance.
7. Re-run Supabase advisors after verified remediation; classify residual unused-index notices rather than deleting indexes blindly.

This addendum supersedes older assumptions that the primary project was paused. It does not supersede the requirement for a primary-derived restore or authorize production changes.


## 9. Migration-ledger and Supabase branch recheck (2026-12-22)

A fresh live read-only query confirms the migration ledgers remain:

- Primary `reemwkxwtchqsjjmtjuh`: **37** recorded migrations; latest recorded version `20261215143459`.
- Staging `gscuwaoyipuujkbvdefr`: **83** recorded migrations; latest recorded version `20261215135240`.

The primary project's Supabase development-branch listing still reports its default `main` branch as **`MIGRATIONS_FAILED`**, even though the parent project reports `ACTIVE_HEALTHY`. This is a distinct status and cannot be ignored. Do not reset, rebase, merge, or delete this branch until its failure details and recovery path are inspected. Project health is not evidence that the branch migration chain is sound.

### Consequences

- The 22 December repository proposals and migrations are not present in either connected migration ledger.
- The connected primary is not at the current repository migration head.
- Staging's higher migration count is not proof that it is the canonical schema; its ledger contains a different migration history and additional schema objects.
- The next safe database task is to export/inspect the branch failure details, compare every active migration version/name/hash against both ledgers, and rehearse the canonical upgrade from a primary-derived isolated restore. Do not use `db push` or `apply_migration` to try to repair the mismatch.
- The full backup must include Auth and Storage, not only PostgreSQL, before any connected migration or branch recovery.

This status is a release blocker. It remains unresolved and no database branch operation was performed.


## 10. Circle authorization contract recheck (2026-12-22)

The live policy inventory confirms the two connected projects do not expose equivalent Circle authorization surfaces:

| Relation | Primary policies | Staging policies |
|---|---|---|
| `communities` | authenticated create; admin update; owner delete | none reported |
| `community_members` | admin/member update; admin-or-self delete; public join | users join; users leave |

This is a meaningful difference. In particular, staging's `community_members` INSERT policy must not be treated as sufficient privacy enforcement for restricted or invite-only Circles. The API currently rejects invite-only join requests because no verified invitation system exists; keep that behavior.

### Required corrective design

- Keep sensitive Circle writes behind mapped-identity API routes and atomic service-role RPCs.
- Preserve separate membership roles and admin assignments; do not collapse Owner/Admin into `steward/curator/contributor/observer`.
- Add explicit decline/remove/ban/unban/invite operations as service-only RPCs with durable idempotency receipts and append-only audit events.
- Require all member state transitions to lock the Circle and target membership row, validate current membership and admin capability, then commit state plus audit event in one transaction.
- Treat invitation tokens as high-entropy, hashed-at-rest, single-use or bounded-use, expiry-bound, Circle-bound, revocable and non-enumerable. Do not add invite-only UI until that workflow is complete.
- Reports must snapshot the target object and reporter identity, enforce one active report per reporter/target/reason window, and never expose reporter identity to the reported user.
- Moderation actions must record actor, target, object, reason code, prior/new state, request ID, timestamp and appeal/reversal linkage. A moderation queue must not be client-editable.
- Keep RLS enabled with no direct browser grants on service-only tables. Add narrowly scoped read policies only if the product needs direct browser reads; API-only is acceptable when documented and tested.
- Before any feature flag opens, run two distinct signed JWTs through PostgREST and API paths, including unauthorized reads/writes, stale membership, revoked admin, banned user, expired/replayed invitation and privacy-mode transitions.

### Evidence boundary

No Circle migration, policy, RPC, feature flag or connected project was changed in this pass. The current migration ledger and policy difference mean a source-only feature implementation cannot yet be called deployed or safe for activation. The Circle parity workstream remains open.


## 11. Supabase plan and Auth control feasibility (2026-12-22)

The connected Supabase organization currently reports the **Free** plan. The current Auth advisor still reports leaked-password protection disabled on primary. The available connected Supabase actions expose project listing, database inspection/migration and project operations, but do not expose an Auth password-security settings update.

Therefore:
- This control cannot be marked fixed through repository changes or the current connector.
- Do not upgrade the organization or create another paid project under the zero-budget constraint.
- Keep the warning explicitly visible in release evidence. A client-side password-strength check is not equivalent to checking compromised-password lists and must not be represented as equivalent.
- The owner must either accept the documented residual risk for a constrained pilot, or independently enable the control if/when the plan supports it. Full public production release should not claim this control is enabled while the advisor reports it disabled.

No plan change, paid resource creation or Auth configuration mutation was performed.


## 9. Cloudflare deployment target correction (2026-12-22)

The deployment target is Cloudflare, not Netlify. The existing repository already contains a Cloudflare Workers + Static Assets implementation:

- `wrangler.jsonc` binds the Worker entry point, static asset directory and SQLite-backed `RateLimitCounter` Durable Object.
- `worker/index.ts` adapts the existing Express API through the Workers Node compatibility runtime and serves static assets through the Assets binding.
- `worker/request-security.ts` discards caller-controlled forwarding headers and reconstructs the trusted proxy chain from the Cloudflare-provided client address.
- `worker/rate-limit-store.ts` sends only keyed HMAC digests to the Durable Object; raw IP addresses are not persisted there.
- `scripts/prepare-cloudflare-assets.mjs` validates same-origin API configuration and excludes Node bundles/source maps from public assets.
- CI has a Wrangler dry-run and local Worker runtime smoke test. These are not a production deployment and do not validate production secrets, Cloudflare account entitlements, custom-domain routing or real Supabase access.

### Cloudflare release sequence

1. Complete all application, migration, authorization, recovery and security gates before enabling shared feature flags.
2. Confirm the Cloudflare account's current Workers, Static Assets and Durable Objects quotas and free-plan eligibility. Do not assume an allowance or enable paid billing.
3. Verify `wrangler.jsonc` compatibility date, Node compatibility flags, asset routing, Durable Object binding and migration tag against the exact Wrangler version pinned in CI.
4. Build with production browser values, an empty `VITE_API_BASE_URL`, and `VITE_LOCAL_ONLY=false`; run `npm run cloudflare:check` and the local runtime smoke suite.
5. Configure Worker secrets outside source control. At minimum, verify Supabase URL, service-role key, publishable key, rate-limit HMAC secret and any enabled cleanup/cursor secrets. Never place service-role or signing secrets in Vite-prefixed variables.
6. Keep all shared feature flags disabled. Configure explicit CORS origins, CSP frame ancestors, request/body limits and production logging.
7. Validate API health/readiness, SPA routing, Supabase Auth redirect/PKCE, server-side authorization, upload/signed-media flows, rate limiting, malformed-body handling and error responses against a non-production environment.
8. Configure the custom domain and DNS only after the staging Worker passes. Verify TLS, origin routing, cache behavior, security headers and same-origin `/api/*` behavior.
9. Run post-deployment smoke tests and observe logs/metrics. Keep a documented previous Worker version and verify the rollback procedure before any production cutover.
10. Deploy only after the owner explicitly authorizes production publication and the release acceptance record is complete.

### Cloudflare-specific acceptance gaps

- [ ] Confirm account plan and live quotas for Workers, Static Assets, Durable Objects storage/requests and build/deploy operations.
- [ ] Confirm the Durable Object SQLite migration and state persistence behavior on the target account.
- [ ] Verify the Worker runtime with real staging Supabase credentials and two real test accounts.
- [ ] Verify secrets are configured as Worker secrets, not committed vars or client-side build variables.
- [ ] Verify CORS allow-list and custom-domain origin behavior.
- [ ] Verify Auth redirect URLs and email links for the final domain.
- [ ] Verify request-size limits, CPU/runtime limits, subrequest limits and timeout behavior for media and feed endpoints.
- [ ] Verify production rate-limit behavior and fail-closed behavior if the Durable Object is unavailable.
- [ ] Verify logging/observability, alerting, version rollback and data-preservation behavior.
- [ ] Complete the production deployment only after explicit owner authorization.

Netlify-specific build artifacts may remain temporarily in CI as compatibility checks, but no Netlify site, deploy, DNS or production configuration is part of this release plan. They should be removed from the critical CI path once the Cloudflare-only validation path is confirmed stable.


### Verified free-tier constraints to include in capacity planning

Cloudflare's current official documentation (checked 22 December 2026) states:

- Workers Free includes **100,000 Worker requests per day**, a **10 ms CPU limit per invocation**, and **128 MB memory**.
- Workers Static Assets are free and unlimited for static-asset requests. However, every path matched by `run_worker_first` invokes the Worker; when the free Worker request allowance is exceeded, those matching requests can return 429 rather than falling back to static assets.
- SQLite-backed Durable Objects are available on Workers Free. The current free allowance includes **100,000 Durable Object requests per day**, **13,000 GB-s of duration per day**, and **1 GB storage per object**. The current repository binding uses SQLite storage, which is the compatible free-tier backend.
- The Workers Free request budget and Durable Objects request budget are separate. Each API request that invokes the rate-limit Durable Object consumes Worker capacity and Durable Object capacity; capacity planning must account for both, including any additional Durable Object calls.
- The current free-tier request body maximum for a proxied zone is documented as 100 MB, while outbound request bodies sent by a Durable Object are capped at 100 MiB by default. Application upload limits must remain lower and be validated end-to-end.

**Implications for MindSpool:** keep ordinary hashed static assets outside `run_worker_first`; keep only API and genuinely dynamic endpoints on the Worker; measure CPU for representative API routes under the 10 ms ceiling; test the actual Durable Object request rate and storage growth; and retain the current 10 MiB Stories upload cap unless a separately tested requirement justifies a change. Do not enable a paid plan to work around an unmeasured bottleneck.

Official references:
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Static Assets billing and limitations: https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- Workers pricing and Durable Objects free allowance: https://developers.cloudflare.com/workers/platform/pricing/
- Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/


### Cloudflare Durable Objects quota correction and actual MindSpool rate-limit budget

The current Cloudflare documentation (Workers pricing last updated 21 December 2026; Durable Objects limits last updated 13 November 2026) adds important constraints that must be included in the release model:

- Workers Free: 100,000 inbound Worker requests/day, 10 ms CPU per invocation, 128 MB memory and 50 external subrequests per invocation. Static Asset requests are free and unlimited.
- Durable Objects Free: SQLite backend only; 100,000 DO requests/day; 13,000 GB-s duration/day; 5 GB total SQLite storage per account, with a 1 GB per-object ceiling; 5 million SQLite rows read/day and 100,000 rows written/day.
- The current rate limiter's `createWorkerRateLimitStore.consume()` makes one Durable Object request and one counter upsert per limiter invocation. The Express app applies both `authLimiter` to `/api/communities` and `readLimiter` to all `/api` requests. Therefore a Circle API request currently consumes at least two DO requests and two row writes, before cleanup deletes or other middleware. The theoretical ceiling is consequently at most about 50,000 Circle API requests/day if the entire account quota were available to MindSpool; actual capacity is lower because other authenticated API routes and Workers share the account quota.
- `RateLimitCounter.fetch()` now bounds expired-row cleanup to at most `MAX_EXPIRED_CLEANUP_BATCH = 25` rows per sweep and throttles sweeps to one per `EXPIRED_CLEANUP_INTERVAL_MS = 15_000` ms per Durable Object isolate (`worker/rate-limit-counter.ts`). Expired active keys are still reset on read. This removes the previously unbounded delete batch, while each consume still performs a counter upsert and consumes a Durable Object request; account-wide write/request budgets and burst behavior still require representative live measurement.
- Static routes listed in `assets.run_worker_first` (including `/api/*`, sitemap, llms and data-quality) invoke the Worker and consume Worker request/CPU budget; ordinary static assets that bypass the Worker do not.

**New mandatory Cloudflare gate:** optimize or bound Durable Object cleanup; test the actual two-tier middleware call count; measure row writes, row reads, DO requests, CPU and storage under representative concurrency; and prove the Express adapter stays within the 10 ms Free CPU ceiling. Do not assume the nominal 100,000 Worker requests/day is the effective API capacity. No paid upgrade is authorized.

Official references:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/


### 2026-12-22 verified implementation update — Circle member lifecycle

- PR #144 was merged into `arena/10f21561-brain-drain-redit` at `2d927f044b48d56a667e2ea3628981875f3a6a84`.
- Exact-head PR CI run `51058855565` passed all configured jobs: lint, TypeScript, 2,031+ unit/integration tests, dependency audit, production build, Cloudflare Worker dry-run and local runtime smoke, Chromium/Firefox/WebKit E2E, PostgreSQL follow-counter/TSRG snapshot/binary comment-vote concurrency, encrypted PostgreSQL backup/isolated restore, and Docker build/runtime smoke.
- The source slice now supports request decline, member removal, timed/permanent bans, unban, join-time ban enforcement, capability-checked active-ban/audit reads, idempotent mutations and Circle admin UI controls. Curators are limited to request review; moderation requires stewardship or an explicit admin content-moderation capability.
- The new migration files remain proposals in the repository. No connected Supabase migration was applied, no feature flag was enabled, no Auth setting was changed, and no deployment occurred.
- This CI backup test covers PostgreSQL only. It does not prove Supabase Auth and Storage recovery, production signed-JWT isolation, or the full backup/restore gate.

Remaining Circle implementation includes secure invitation lifecycle and invite-only access, suspensions/mutes/appeals, reported-content queue and post/comment moderation, events/RSVP, photos/albums, files/resources, scheduled posts, Circle chat, and Circle-scoped search. These are not production-complete.

The PR merge is an Arena source integration only. It does not authorize merge to GitHub `main`, changing the default branch, applying migrations to primary/staging, or deploying. Those remain gated by migration provenance reconciliation, complete DB/Auth/Storage backup and isolated restore, two-account signed-JWT security acceptance, and Cloudflare Free-plan capacity/runtime acceptance.

### 2026-12-25 verified update — Mutual Match dark-gated port, localOnly & safeStorage fixes, and Circle parity wiring

- Integrated PR #147's Mutual Matching Phases 1–3 (`20261218120000`..`140000`) onto `arena/6d15e837-brain-drain-redit` (branched from `main` at `5413857`) while keeping `20261218150000_mutual_match_explicit_opt_in_v1.sql` (`mutual_match_opt_in = false` default, `set_mutual_match_opt_in_v1`, `403 MATCHING_CONSENT_REQUIRED`), `me.ts` `isSafeHttpUrl`, `SettingsPage.tsx` consent switches, and all 4 gates strictly `false` (`CONTENT_RELEASE_GATES.mutualMatch`, `SUPABASE_MUTUAL_MATCH_ENABLED`, DB `mutual_match_v1`, `VITE_ENABLE_MUTUAL_MATCH`).
- Restored `feed/PostCard.tsx` `post.localOnly` link-copy/native-share guard (`#139`), migrated remaining browser storage callers onto `safeStorage` (`#140`), and wired remaining `lib/api/circle-parity.ts` mutations + gated moderation/sub-channel controls in `hooks/use-circle-parity.ts` and `community/CircleParityPanels.tsx`.
- Active repo migrations now stand at `98` (`28` `server_feature_flags`); live Primary (`reemwkxwtchqsjjmtjuh`, `37` migrations) and Staging (`gscuwaoyipuujkbvdefr`, `83` migrations) remain strictly read-only (`0` enabled flags).

### 2026-12-28 verified update — PR #159 / PR #163 sync & current W0–W8+ status

Since the 22 December 2026 baseline survey above, all repository-side and connected-migration milestones listed in `PROGRESS.md` and `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md` have landed on `main` / `arena/6d15e837-brain-drain-redit` (`PR #159`, synced with `PR #163`), while keeping all `28` `server_feature_flags` and source release gates strictly `false`:

- **W1 (Circle parity):** Member lifecycle (including invitations via `0038`/`0040`), reports/moderation queue/enforcement/appeals/audit, events/RSVPs, media/resources, scheduled posts/activity, sub-channel chat/search, and admin badges/qualifications are implemented behind frozen `CIRCLE_RELEASE_GATES` / `CONTENT_RELEASE_GATES` and verified in unit/PGlite/HTTP tests (`community/CircleParityPanels.test.tsx`, `api-server/src/routes/communities*.test.ts`). Two-account live JWT execution against a running staging API remains open.
- **W2/W3/W4 (Schema reconciliation & catalog hardening):** Primary (`reemwkxwtchqsjjmtjuh`, `78` migrations in `docs/audit-artifacts/supabase-primary-migrations-2026-12-26.json`) and Staging (`gscuwaoyipuujkbvdefr`, `102` migrations in `docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json`) were reconciled and upgraded (`0` unresolved provenance drift, `0` unindexed FKs, `0` uncached `auth.*` RLS policies, `0` browser table/column grants, all `public` tables RLS-enabled). Remaining owner-only DB gates: running `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql` under `supabase_admin`/owner, inspecting/recovering Primary dev branch `ab279bd1` (`MIGRATIONS_FAILED`), and waking paused Staging (`gscuwaoyipuujkbvdefr`).
- **W5/W6/W7/W8 & Cloudflare Free-plan readiness:** `scripts/backup-supabase-bundle.mjs`, `scripts/verify-supabase-restore.mjs`, `scripts/supabase-staging-auth-smoke.mjs` (`38` tables), `scripts/acceptance-two-account.ts` (`AUTHZ-01`..`AUTHZ-11`), bounded SQLite `RateLimitCounter` DO cleanup, Cloudflare `_headers` `/assets/*` `! Cache-Control`, `not_found_handling: "none"` + `HEAD`/`404 no-store` Worker parity, per-request `lib/production-index.ts` serving, and `npm run cloudflare:benchmark` (`0.871`–`2.775 ms` Express CPU `< 10 ms` Free ceiling) are verified in repo/CI. Remaining external/credential/approval gates: Auth HIBP + custom SMTP, real isolated Primary DB+Auth+Storage restore drill, live Staging API/Auth smoke & two-account acceptance, GitHub `main` ruleset + Action secrets/vars, Cloudflare Worker secrets/DNS/TLS, physical-device assistive-technology testing, and post-acceptance release-gate sign-off.

