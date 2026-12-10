# MindSpool Engineering Progress

This checklist records verified repository work and remaining acceptance gates. A checked item means the change is present and its stated verification was completed; it does not imply that a separate connected-service or deployment gate has passed.

## Repository and workflow baseline

- [x] Confirm the GitHub default branch is `arena/7af7488e-brain-drain-redit`; do not treat the legacy `main` branch as the active product baseline.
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

- [x] Verify exact-head push and pull-request CI for PR #39 combined head `9f49f99` after synchronizing the latest default branch and release ledger. Push run #3187 and PR run #3188 passed lint, typecheck, all 300 test files / 1,403 tests, dependency audit (0 vulnerabilities), production build, Chromium/Firefox/WebKit E2E and PostgreSQL 17 independent-connection binary-comment concurrency. Docker build/runtime smoke passed on PR run #3188; it was skipped on push run #3187. Deploy + Verify Staging was skipped on both runs and is not counted as a pass. The exact-head source code did not change after the preceding green application head; this commit only records the verification result.
- [ ] Re-check all open PRs and branch drift after each merge; preserve a single active default branch and do not merge the legacy `main` tree wholesale.

## Connected Supabase and authorization — release blockers

- [ ] Resolve repeated primary-project schema/catalog/migration-ledger timeouts using a supported read-only access route. Project metadata reports `ACTIVE_HEALTHY` on Supabase Postgres 17.11, but `SELECT 1`, table/catalog and migration-list requests still terminate on connection timeout; the security advisor reports the database as hibernated. Verify the actual project identity and full ordered migration history before migration.
- [x] Read-only staging inventory: 58 public tables and 65 applied migration names, all matching repository migration names after stripping numeric prefixes. Migration ledger version/order still differs and requires ordered reconciliation; primary timed out, so staging does not prove primary state.
- [x] Latest 10 December staging Supabase advisor run completed security, performance and health checks with no warning-level findings. Informational findings: 33 RLS-enabled/no-policy tables, 3 unindexed foreign keys (`communities.created_by`, `habits.reviewer_id`, `mentorship_operations.mentorship_id`) and 46 unused-index notices. The sampled no-policy tables had no direct anon/authenticated grants; service-role callers still require explicit authorization. Do not drop indexes without query/workload telemetry. These are staging-only observations.
- [x] Read-only staging security inventory: `communities`/`community_members` exist, but `posts` has no Circle association or audience/visibility field, `comments` has no audience scope, and no block/moderation/visibility tables were found. A precise grant check found no table-level `anon`/`authenticated` grants on 17 sampled high-risk tables, no column-level grants on sampled content/profile tables, and no `public` schema USAGE for those browser roles. The sampled weighted-vote, comment-write and mentorship RPCs are `SECURITY DEFINER`, use fixed `search_path=pg_catalog, public` and grant EXECUTE only to `service_role`; legacy weighted preview/toggle functions are not executable by app roles. The live weighted setter still accepts both `post` and `comment` targets. This narrows the direct PostgREST exposure assessment but does not secure service-role API routes, which bypass RLS and require explicit authorization.
- [x] Read-only staging voting inventory: weighted vote read/write RPCs are `SECURITY DEFINER`, fixed search path and service-role-only, but accept both `post` and `comment` targets. Binary comment vote RPCs are absent. PR #39 supplies a post-only weighted proposal and separate binary comment-vote proposal; neither has been deployed.
- [ ] Reconcile primary and staging table definitions, constraints, indexes, triggers, RLS policies, effective grants, RPC bodies, function owners/search paths and every privileged writer against repository source.
- [ ] Establish an encrypted primary backup and restore it into an isolated PostgreSQL 17 environment. Verify representative data, migration history, grants, functions and rollback/recovery procedures.
- [ ] Design and implement one centralized content-authorization boundary for service-role routes and privileged RPCs. It must enforce visibility/audience, Circle membership, bilateral blocks, account restrictions, moderation/deletion state and parent visibility before reads, writes, ranking and idempotency receipt replay.
- [ ] Add verified post-to-Circle association, audience/visibility, block and moderation/report decision data structures after schema reconciliation. Do not invent production schema based only on staging.
- [ ] Reconcile deployed weighted-reaction RPCs to the reviewed post-only contract. Preserve historical records; weighted commitments must reject comment targets.
- [ ] Apply the binary comment-vote schema/RPC only after reviewed migration sequencing, backup/restore and real connected acceptance tests.
- [ ] Run independent two-account Supabase Auth/PostgREST tests for ownership, private/public/Circle access, bilateral blocks, moderation, comments, votes, retries, revocation and account switching.
- [ ] Decide durable operation-receipt retention and deletion semantics; verify idempotency behavior after content/account deletion.
- [ ] Complete real backup recovery, staging migration, post-migration schema/grant inspection, rollback drill and owner-approved staging deployment before any production promotion.

## TSRG and feed behavior — release blockers

- [x] Add `docs/TSRG_PRODUCTION_ARCHITECTURE_AND_GATES_2026-12-10.md`: documents stable snapshot pagination, authorization-before-ranking, 70/15/10/5 scarcity behavior, exposure-qualified fairness, anti-brigading, idempotency replay and release acceptance gates. This is a design contract, not a live implementation or activation.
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
- [ ] Complete connected owner-to-expert Brain collaboration tests for grants, revocation, read/comment/contribute/review scopes, isolated branches, stale-head conflicts, proposals and owner-only merge.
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
- [ ] Update release notes and production readiness status only from current exact-head and connected-service evidence.

## Release decision

**Current status: not production-ready.** Repository CI can validate code and disposable infrastructure, but it does not prove the connected primary Supabase schema, service-role authorization, real two-account access, backup/restore or live deployment. Shared feed, shared Stories, live TSRG, weighted voting and collaborative cloud writes remain gated until their specific acceptance criteria pass.
