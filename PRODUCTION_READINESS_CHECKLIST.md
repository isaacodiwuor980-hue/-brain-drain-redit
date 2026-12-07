> **Current release status (7 December 2026):** This file contains dated historical audit sections, including branch and PR snapshots that have since been superseded. The authoritative current state is [RELEASE_STATUS_2026-12-07.md](RELEASE_STATUS_2026-12-07.md); the active authentication architecture is Supabase Auth-only. Use [SUPABASE_AUTH_STAGING_CHECKLIST.md](SUPABASE_AUTH_STAGING_CHECKLIST.md) for the current staging acceptance workflow. Do not treat older Firebase identity/mapping instructions or historical staging observations below as current instructions.

# Current architecture update — December 7, 2026

The active authentication migration branch is `work/supabase-auth-only-2026-12-07`. Supabase Auth is now the sole provider in the active code path; the browser and API use verified Supabase UUIDs directly. The Firebase SDK, active Firebase auth modules, Firebase configuration and Firebase-specific build chunks have been removed from this branch. Historical Firebase identity SQL, audit notes and migration history are retained and must not be dropped until production inventory, ownership compatibility and backup/restore are verified. The separate auth branch is not yet merged into PR #18.

Current release blockers:
- Exact-head CI for the current auth branch must pass.
- Two real Supabase Auth staging accounts must prove signup, email confirmation, login, Google OAuth, logout, session refresh, password recovery, account switching and cross-account API isolation.
- Supabase Auth browser PKCE and email/OAuth redirect flows need live staging verification.
- Production schema, migration ledger, RLS, grants and compatibility remain unverified; production SQL inspection timed out.
- Backup/off-site Storage object backup and isolated restore drill have not been performed.
- Netlify frontend, separate API hosting, API origin, domain and deployment environment are not verified.
- Shared posts/comments/votes, Stories, messaging, Circles, habits, Following and live TSRG remain disabled. Phone and Gmail contact matching are also paused because their API endpoints are not mounted and the historic per-user-salt design cannot match across users.

Use `SUPABASE_AUTH_ONLY_MIGRATION.md` for the active architecture and required environment. Older Firebase provisioning and mapping sections below are historical release evidence, not current implementation instructions.

---

# Production readiness — prioritized working checklist

Status: **not production-ready**. This is a current-branch checklist, not a deployment or live-security attestation. `FEED_PROGRESS_LOG.md`, `BRAIN_SYNC_EXPERIMENT.md`, `IDENTITY_PROVISIONING_DESIGN.md` and `IDENTITY_VOTE_TSRG_MIGRATION_REQUIREMENTS.md` contain detailed evidence and limitations. Historical documents may describe superseded behavior.

## Current re-verification and blocker matrix

Current review target: open draft PR #18 against `arena/7af7488e-brain-drain-redit`; working branch: `work/supabase-backend-release-fixes-2026-12-04`. The repository default branch is not `main`. The latest fully green exact-head CI is `e89711d56a9ff69f1f10bfe0989e87b3e89b7d94` (GitHub Actions PR run `47683526894`): lint and TypeScript passed; 278 test files / 1,218 tests passed; npm audit reported 0 vulnerabilities; production build, Docker build/runtime smoke and all 9 browser E2E tests across Chromium, Firefox and WebKit passed. The staging deployment job was skipped. The staging Supabase project has now received read-only catalog/ledger/advisor inspection; the application database project is hibernated and its current metadata could not be checked. Its historical snapshot records `user_follows` as TEXT (`follower_id`, `followee_id`) alongside a separate UUID `follows` table, while staging has UUID `user_follows` (`follower_id`, `following_id`). Migration 0062 therefore fails closed on the historical application schema until follow-graph ownership and shape are reconciled. No staging or production migration, DDL/DML, deployment, restore or feature activation occurred. No repository-owned `AGENTS.md` was found.

| Priority / release impact | Evidence and owner/action | Dependency / safe test |
| --- | --- | --- |
| P0 identity: protected features unavailable | Existing mappings are resolved by Firebase subject. Automatic new-account provisioning now has both a false-by-default environment flag and a source-level `IDENTITY_PROVISIONING_RELEASE_APPROVED=false` interlock; a synthetic test proves that manually setting the environment flag and supplying eligible timestamps cannot invoke Auth Admin. The 24-hour creation/5-minute auth-time predicate is only a heuristic and is not used to authorize provisioning. | New signups that need shared Supabase features remain blocked until a server-bound signup/link protocol, historical-account ownership proof, recovery/deletion policy and independent two-account Firebase/Supabase tests are completed. Never link by email or guess a UUID. |
| P0 authorization: cross-account disclosure or mutation | Current reviewed `habits`, `discover`, brain, feed, story, comment, skill, mentor, topic, onboarding, expert, recall, personality and Circle handlers use mapped Supabase identity for account-owned operations and validate returned owners in the hardened paths. Added supabase/rehearsals/authorization_audit_readonly.sql to inventory schema/table/column grants, RLS/policies, SECURITY DEFINER functions, trigger definitions, default privileges and role membership without reading application rows or changing state. | The audit has not been run against the connected project. Still require an authorized operator to execute it, inspect effective function bodies/owners/inherited grants, and perform isolated anon/authenticated/two-account tests. Code scan and catalog report are not proof of live authorization. |
| P0 write integrity | Migrations 0058–0062 add atomic mentorship, receipt-backed onboarding, membership-locked conversation history/list/DM creation and Brain writer revocation. Forward migration 0064 removes direct onboarding table/column DML while retaining service-role SELECT and the two SECURITY DEFINER onboarding RPCs. PGlite covers these contracts. Staging's follow graph is UUID-native, matching 0062. | None of 0058–0064 is applied to staging. Staging still has service_role EXECUTE on legacy `save_brain_atomic` and `advance_onboarding_v1`, plus direct onboarding DML; migrations 0061/0059/0064 must be applied and verified. Conversation RPCs and mentorship lifecycle RPCs are absent. Follow writes remain paused. Brain sync remains unimplemented end-to-end (full model/attachment sync, session binding, offline reconcile, recovery, deletion and multi-device concurrency). Application DB metadata is unverified. |
| P0 voting / points | Migration 0024 has the disposable PGlite protocol suite. Staging read-only inspection found 0024 already applied but legacy `preview_reaction_state` still executable by service_role and `tiered_post_votes` still directly writable by service_role. Added forward migration 0063 to revoke those already-deployed legacy paths without deleting rows, plus a staging-upgrade PGlite test. | 0063 is source-only and not applied. Voting remains disabled; application DB grants could not be inspected (metadata timeout), and production legacy rows/writers, retention and independent-session concurrency remain unverified. No authoritative points ledger exists; do not enable stakes, XP or penalties. |
| P0 TSRG / feed | The feed route now has a source-level `TSRG_LIVE_RELEASE_APPROVED=false` interlock. HTTP tests prove that even when both environment and database flags are true, the feed returns chronological order and does not query vote aggregates, moderation flags or topic-interest signals. The pure ranking function remains separately unit-tested and is not a truth classifier. | Before removing the interlock: audit public/private candidate visibility, blocks, moderation, source quality, independence/Sybil resistance, calibrated fairness, real concurrency, data retention and rollback in isolated staging. Keep live TSRG disabled. |
| P0 recovery / release | Existing live schema notes are partial and migrations differ from local; no isolated project or restore drill verified. Operations owner must reconcile object definitions/grants, prepare rollback and independently exercise recovery. | Approved non-production environment and separate explicit release authorization; skipped CI checks are not evidence. |

## Baseline and safety
- [x] Inspect tracked branch and instructions: no repository `AGENTS.md` found (dependency/build-cache files are not repository instructions); branch clean at start, HEAD `5c9a979` matched remote, no incoming `origin/main` commits.
- [x] PR #3 open, GitHub reported mergeable/clean and quality CI success; Docker, staging and Supabase Preview checks skipped. No deployment/merge authorized.
- [x] Code inspection confirms mounted post reaction, vote-state adapter, Following v2, brain-save API and live TSRG ranking remain disabled/fail closed. This does not constrain direct database writers or old deployments.
- [ ] Reconcile current branch with live schema, complete effective grants/RLS/function/trigger inventory, and independently test real authorization with isolated identities. Existing metadata is partial; current project is live, not disposable. Do not run live tests or migrations without explicit authorization and safeguards.

## Priority 0 — identity, authorization, data integrity
- [x] Automatic Firebase-to-Supabase shadow-account provisioning has a second source-level interlock `IDENTITY_PROVISIONING_RELEASE_APPROVED=false`, in addition to the false-by-default environment flag. The time-based creation/auth-time predicate is not ownership proof and cannot authorize provisioning. Synthetic HTTP tests prove manually enabling only the environment flag cannot invoke Auth Admin. [ ] A server-bound signup/link ceremony, historical-user ownership proof, Auth Admin 422 recovery, duplicate/race behavior, account erasure/recovery and isolated two-account provider tests are still required before removing the source interlock.
- [ ] Complete the mounted service-role endpoint and RPC audit for raw Firebase UID versus Supabase UUID, returned-row ownership, unauthorized projections, hidden direct DB paths and non-atomic ownership checks. A source pass shows mapped identity in the routes listed in the blocker matrix, but does not establish effective database authorization or cover every caller/legacy writer. Verify with isolated role tests; preserve the existing fail-closed gates.
- [x] Onboarding uses the receipt-backed advance_onboarding_v2 migration (0041–0043 + 0059): expected revision, strict step JSON, transactional profile update, operation UUID receipt, exact replay after a lost response, and rejection of operation-ID reuse with changed intent. The mounted route requires the UUID; the client retains the same operation ID and exact submitted payload while the result is uncertain. Disposable PGlite and HTTP tests cover the contract. [ ] Verify the migration chain, independent two-account/concurrent Postgres behavior and exact-head CI in approved isolated staging before relying on it in production.
- [ ] Brain sync: the mounted full-snapshot API remains paused. Migration 0061 revokes service-role EXECUTE on the legacy save_brain_atomic RPC, preserving its function and Brain/node rows while closing the stale server-side writer path. The separate CAS/journal prototype remains unwired and lacks complete Brain/Node serialization, verified session binding, attachment provenance, conflict recovery, deletion/retention semantics, and real independent-device concurrency tests. Do not enable it or claim phone sync.
- [ ] Voting: migration `0024_versioned_two_step_weighted_reactions.sql` has a passing disposable PGlite suite covering remove-before-switch, idempotent replay, stale revisions, private own-state projection, legacy-vote quarantine, post/comment separation, revocation of old `preview_reaction_state`, `set_tiered_post_vote` and direct `tiered_post_votes` grants, plus v2 RPC-only grants. The exact-head core CI passed 276 test files / 1,216 tests. The vote feature remains disabled; actual deployed grants/functions/triggers/jobs, concurrent independent Postgres sessions, production legacy-row reconciliation, retention and cross-device recovery remain unverified.
- [ ] TSRG: validated authorized candidate retrieval, moderation/blocks, stake provenance, eligibility, privacy, calibrated independent evaluation and rollback remain missing. Keep ranking and behavioral tracking off; experimental scores are not proof of truth.

## Priority 1 — operations and product
- [ ] Verify privacy boundaries, account switching, retries, safe failure messages, direct grants, observability/redaction, recovery and rollback in isolated environments with synthetic accounts. A separate Supabase staging project exists and has received read-only catalog inspection, but it has no verified backup/restore drill or staging app deployment; no isolated Firebase test project is verified. Do not mutate either project until the recovery and rollout gates are approved.
- [ ] Restore safe public profile-specific libraries and private account-scoped workspace; do not expose unverified browser caches. Confirm public skills and brain access without private leakage.
- [ ] Confirm exact deployment model, backup/restore, configuration, monitoring and device/browser behavior before a separate deployment authorization. Passing local tests or a skipped preview is not sufficient.

## Completed increment — recall identity and input containment
- Reproduced four failures in `npx vitest run api-server/src/routes/recall.identity.http.test.ts`: unmapped UUID-shaped subject accepted, missing no-store, mismatched owner returned and invalid limit accepted. After fixes, targeted recall/personality/expert identity tests: 3 files / 13 tests passed.
- Recall routes now require a mapped UUID, verify the owner of each privileged query result, return no-store, reject malformed limits and unrepresentable schedules, and avoid logging upstream error bodies. Existing mapped users can use the endpoint; unmapped users fail closed. This does not establish owner provisioning, protect direct DB access, verify referenced brain visibility, or provide idempotent writes and authoritative server-held scheduling; previous SM-2 state is still client supplied. Live schema compatibility is unverified.
- Full `npm test -- --run`: 203 files / 824 tests passed. `npm run lint` (including typecheck) passed with 3 existing warnings; `npm run build` passed with Vite warnings; `git diff --check` passed. Synthetic mocked tests do not prove live authorization. No live data, migrations, deployment or PR merge.
- Next: validate exact-head CI for mentorship migration/API, then run the read-only authorization inventory and approved isolated two-account/RLS/concurrency tests. Keep Brain full-snapshot sync, reaction writes and live TSRG off until their separate integrity and privacy requirements are satisfied.

## Completed increment — onboarding identity and data-loss containment
- `npx vitest run api-server/src/routes/onboarding.identity.http.test.ts` initially failed 4/4 synthetic tests: missing mapped identity, no-store/returned-owner validation, raw-UID insert, and unsafe patch not paused (the test's no-row fixture returned 404, so it demonstrates the missing gate rather than simulating a concurrent overwrite).
- Onboarding GET/start now require the server-resolved mapped UUID and validate the owner returned by the privileged lookup; responses are no-store and upstream error objects are not logged. The frontend GET now sends its authentication token; a load failure is no longer hidden behind the spinner.
- PATCH is temporarily paused to avoid unversioned full-scratch replacement and the incorrectly double-prefixed `eq.eq` update filter. The UI says entries are retained in the open window only. This deliberately blocks onboarding progression, including for mapped accounts; it is not a finished onboarding solution. Start remains a non-atomic check/insert; concurrent starts or lost responses can produce an uncertain outcome and should not be blindly retried. Browser account-switch races, old clients, direct writes and real PostgREST behavior remain unverified.
- `npx vitest run api-server/src/routes/onboarding.identity.http.test.ts lib/api/community.onboarding.test.ts onboarding/onboarding-error-safety.test.ts`: 3 files / 6 tests passed. The UI safety test checks source structure, not a real browser journey. `npm test -- --run`: 206 files / 830 tests passed; `npm run lint` (including typecheck) passed with 3 existing warnings; `npm run build` passed with Vite warnings; `git diff --check` passed.
- Next: design a reviewed conditional revision/CAS plus durable client recovery for onboarding, audit session changes during reads, then audit mentors/habits/discover identity paths. Obtain independently isolated real-role verification before considering any gate release. No live SQL, data, deployment or merge occurred.

## Completed increment — mentorship and Firebase key rotation
- In synthetic mocked HTTP, `npx vitest run api-server/src/routes/mentors.identity.http.test.ts` initially exited 1 with 5 failing tests: unmapped UUID-shaped callers reached reads, missing mapped filters and returned-owner verification, unguarded unversioned mutation, and mapping-outage handling. The branch now requires mapped identity, scopes and independently checks both participant read lists, sends no-store and sanitizes upstream error logging. POST mutations are temporarily paused before their existing handlers because they read/authorize separately from updates, do not enforce status/owner on the actual update, use a double-prefixed filter and lack receipts. This blocks mentorship creation and lifecycle operations; legacy implementations remain in the file and direct/old deployments remain unaffected. Safe restoration needs atomic authorization/state preconditions, consistent idempotency/recovery and isolated concurrent tests. `lib/api/community.ts` requests no-store on both read paths.
- `npx vitest run api-server/src/lib/firebase-auth.key-rotation.test.ts` initially exited 1: after an expired cached signing key disappeared in a successful mocked JWKS refresh, the verifier still accepted a token signed by that expired cached key. The verifier now rejects that key; synthetic signed tests also cover wrong issuer/audience. The cache still trusts keys while their configured max-age is valid; Firebase revocation, provider key rotation behavior, JWKS endpoint abuse/rate limits and real provider integration remain unverified. No secret or real token was used.
- Targeted `npx vitest run api-server/src/lib/firebase-auth.key-rotation.test.ts api-server/src/lib/firebase-auth.email-verification.test.ts api-server/src/routes/mentors.identity.http.test.ts`: exit 0, 3 files / 25 tests passed. After integration `npm test -- --run`: exit 0, 208 files / 839 tests passed; `npm run lint`: exit 0 with 3 existing warnings; explicit `npm run typecheck`: exit 0; `npm run build`: exit 0 with Vite warnings; `git diff --check`: exit 0. Tests use mocked HTTP/synthetic keys, not live provider or DB.
- Next: exact-head CI and approved staging validation remain pending. Keep the mentorship deployment/DB gates off until migration 0058 is reconciled/applied in an approved environment; keep Brain full-snapshot sync, post/comment vote writes and live TSRG off. Execute supabase/rehearsals/authorization_audit_readonly.sql only with an authorized DB role, then use isolated identities to test grants, RLS, RPC authorization and concurrency. No live SQL, user data, deployment, flag enablement or PR merge occurred.


## Current increment — Firebase new-account eligibility guard (December 5, 2026)

- `firebase-auth.ts` now captures the Firebase account `createdAt` value returned by the server-side Identity Toolkit account-status lookup after token verification. Missing or malformed creation metadata remains non-blocking for sign-in but cannot qualify for automatic identity provisioning.
- `identity-provisioning.ts` adds a deterministic eligibility predicate: Firebase account creation must be within 24 hours and signed `auth_time` within five minutes, allowing limited clock skew. The check runs before the Supabase Auth Admin create request.
- `identity-map.ts` checks existing mappings first; only an unmapped caller with the explicit provisioning flag enabled can proceed, and only with the required verified metadata. Ineligible callers fail closed with `NEW_ACCOUNT_PROVISIONING_NOT_ELIGIBLE`.
- Added unit coverage for accepted/rejected timestamps, missing creation metadata and denied legacy/unverifiable callers. The commit that introduced these tests is awaiting the complete CI result; do not treat the new tests as passed until CI reports success for the exact latest PR head.
- Identity provisioning stays disabled by default. No credentials, live accounts, database state or production data were accessed or modified.



## Current increment — onboarding, mentorship and database review (December 5, 2026)

- **Onboarding:** current source no longer has a paused PATCH. The advance_onboarding_v1 RPC performs an expected-revision check, validates each step payload, enforces the allowed state transition, increments the revision and commits profile fields in the same transaction. The route rejects malformed/stale submissions and validates the returned owner. This is locally implemented and synthetic HTTP-tested; live schema compatibility and independent concurrent-client Postgres verification remain open.
- **Mentorship:** replaced the blanket mutation 503/legacy read-then-update path with create_mentorship_request_v1 and transition_mentorship_v1. Migration 0058 adds server-side revision/state/participant checks, one open request per mentee/expert pair, stable operation-ID replay and explicit service-role-only RPC execution while revoking direct service-role table mutation. SUPABASE_MENTORSHIP_ENABLED=false plus DB flag mentorship_v1=false are both required to keep writes off by default. Existing participant reads remain no-store and mapped.
- **Mentorship verification:** added api-server/src/routes/mentorship-lifecycle.migration.test.ts, which builds a disposable PGlite schema and tests create/replay, duplicate/conflicting operations, verified-expert checks, self-mentorship, unique open pair, state/participant/revision enforcement, cancellation and effective test-role grants. One initial test failed because two independent cases reused an idempotency key; the fixture was corrected to use a fresh UUID. Do not mark it passed until exact-head CI succeeds.
- **Client contract:** lib/api/community.ts now requires operationId on request and expectedRevision plus operationId for all transitions; the returned mentorship record includes revision and replayed. There were no other repository call sites found during the code search, but a full UI journey still needs browser E2E.
- **Database authorization:** added supabase/rehearsals/authorization_audit_readonly.sql. It is catalog-only and wrapped in a read-only transaction. It reports schema/table/column privileges, RLS/policies, SECURITY DEFINER function ownership/configuration/effective EXECUTE rights, triggers, default privileges and role membership. It has not been run on the connected project. Run only with explicit database-owner authorization and save the output for review.
- **Current validation:** CI at older head 24ff1a3cdbb17c118d9b81665e856434802a9329 passed 268 test files / 1,165 tests, lint (0 errors, one warning), typecheck, npm audit (0 vulnerabilities), build and Docker smoke test; browser E2E remained in progress. A later CI run that included the new PGlite test reported 269 files / 1,181 tests passed and one failed fixture case; after fixing that fixture, the latest exact-head PR run must complete before the new mentorship implementation can be called validated.
- **Still blocked:** Brain full-snapshot sync, direct/legacy vote writers and live TSRG ranking remain disabled. A client vote route returning 503 does not stop service-role functions, SQL triggers, scheduled jobs or already deployed clients. Verify all database writers, stake/reputation effects, target visibility, comment privacy, account erasure and pending/uncertain action recovery before considering any activation. No live migrations, account writes, backup/restore, deployment or PR merge occurred.


## Current increment — weighted vote migration rehearsal (December 5, 2026)

- Added `api-server/src/routes/weighted-votes.migration.test.ts`, which applies migration `0024_versioned_two_step_weighted_reactions.sql` to a disposable PGlite database with synthetic users, posts, comments and database roles.
- The suite covers first selection and replay, mandatory removal before changing direction or tier, stale-revision rejection, operation-ID intent mismatch, caller-only state projection, quarantine of legacy-default reactions, deleted/missing targets, independent post/comment state, and grants preventing browser/service-role direct table writes while allowing only the two server RPCs.
- This test is a migration-level rehearsal, not proof of effective grants or triggers in the connected Supabase project. It does not validate concurrent independent database sessions, existing production reaction rows, all historical RPC signatures, scheduled jobs or external writers. The live vote and TSRG gates remain disabled.
- Exact-head CI for commit `8bfcd7aae3de2cd763c690906d2f222ea8d65496` has passed lint and typecheck; the full unit/integration test step is still running. Do not mark this increment validated until the run completes successfully.


## Current increment — hard release interlocks and CI baseline (December 5, 2026)

- Identity auto-provisioning is blocked by a source-level constant in addition to its false-by-default environment flag. An otherwise eligible fresh Firebase identity cannot provision a Supabase shadow account until a reviewed signup/link ceremony and ownership-proof workflow exist.
- Live TSRG feed ranking is blocked by a source-level constant even when both feature flags are true. Its route integration tests now assert that no vote-aggregate, moderation or topic-interest query is made for a `ranking=tsrg` request; the feed remains chronological.
- The prior completed exact-head CI at `9fa2cff6fc4dfabe5e5d2af7e6e05fb8d6975d01` passed lint, typecheck, 271 test files / 1,194 tests, npm audit (0 vulnerabilities), production build, Docker runtime smoke test and 9 Playwright browser tests. A React hooks lint warning in `community/CircleRootAdmin.tsx` was addressed by moving state resets into the Sheet close event. The new exact-head CI for the interlocks and warning cleanup is pending.
- No staging deploy was run; the workflow's deploy/verify staging job was skipped. No live SQL, provider account creation, production deployment, flag enablement or merge occurred.


## Current increment — replayable onboarding and privileged Brain writer retirement (December 5, 2026)

- **Onboarding receipt migration:** added `0059_idempotent_onboarding_operations.sql`. The new `advance_onboarding_v2` RPC serializes operation IDs, validates the allowed state machine and strict step data, commits profile/checkpoint/revision atomically, stores a per-user receipt, replays the exact committed result after a lost response and rejects the same ID with changed intent. The old `advance_onboarding_v1` service-role execute grant is revoked. API, client and UI now carry an operation UUID; the client retains the original payload with the ID while the outcome is uncertain.
- **Brain legacy writer:** added `0061_revoke_legacy_brain_snapshot_writer.sql`, which conditionally revokes EXECUTE on `save_brain_atomic(uuid,jsonb,jsonb)` from PUBLIC, anon, authenticated and service_role. The function and Brain/node rows remain intact. Added `api-server/src/routes/brain-save-revocation.migration.test.ts` using disposable PGlite to verify the function remains present but is no longer executable by any client/server role.
- **Vote legacy writers:** migration 0024 now additionally revokes the old preview RPC and the direct `tiered_post_votes` table grants, preserving the table and data. The PGlite migration suite now constructs those old grants and checks they are revoked.
- **Messaging membership:** history requests invoke the atomic membership-checked `read_conversation_messages_v1` RPC. A non-member receives the same 404 response as a nonexistent conversation; invalid cursors are rejected before the RPC. No separate messages SELECT is used.
- **Validation checkpoint:** run 47528364769 included these application/test changes except the final 0060 migration and returned 1,206 tests passing / 3 failing: two old message mock assertions and a migration sequence check before 0060 landed. The current source corrects the message assertions, adds migration 0060 and a direct privilege test. Only a successful newest exact-head CI can validate this integrated state.
- **Release status:** PR #18 remains draft and unmerged. No connected Supabase migration, live account/write, restore, staging deployment, feature activation or production deploy occurred.


## Current increment — atomic shared messaging and legacy writer lockdown (December 5, 2026)

- **Message history:** migration `0060_atomic_conversation_history_authorization.sql` provides a server-only history RPC. It takes a key-share lock on the mapped caller's participant row while returning a bounded keyset page; the API returns a neutral 404 for non-members and rejects malformed cursors before calling the database.
- **Conversation list and DM creation:** migration `0062_atomic_conversation_list_and_dm_creation.sql` adds participant-locked list reads and a deterministic, pair-serialized DM creator that checks and locks the existing follow edge before creating both participant rows. Existing inconsistent deterministic conversations are rejected, not silently repaired. API routes now use these RPCs rather than multiple service-role reads/inserts.
- **Direct database writes:** migration 0062 revokes direct service-role INSERT/UPDATE/DELETE on conversations, conversation_participants and messages. Message sending remains through the idempotent 0054 RPC; history/list/create now use 0060/0062 server-only RPCs. No browser role may execute them.
- **Tests:** added `api-server/src/routes/conversation-rpcs.migration.test.ts` with disposable PGlite coverage for participant-only list results, membership revocation, follow eligibility, deterministic create/replay, inconsistent-pair rejection, invalid IDs and effective function/table privileges. HTTP tests now assert that the route calls these RPCs and does not write these tables directly.
- **Still not proven:** PGlite does not emulate concurrent independent Supabase PostgREST sessions, deployed role inheritance, old APIs or live trigger bodies. Migration 0062 and the preceding migrations have not been applied to the connected Supabase project. Keep both shared-messaging gates off until an authorized operator reconciles schema/grants and completes isolated two-account concurrency and recovery tests.
- **Brain writer:** the old `save_brain_atomic` revocation is migration `0061_revoke_legacy_brain_snapshot_writer.sql`; it preserves the function and data while removing EXECUTE from PUBLIC, anon, authenticated and service_role. The mounted POST remains 503, and the complete Brain sync replacement is still not built.


## Final validation checkpoint — December 5, 2026

- **Exact validated head:** `b023f455965b4b1bd9237e3a8c255e660c8930b7` (working branch `work/supabase-backend-release-fixes-2026-12-04`, PR #18). The same head was validated by GitHub Actions run `47533150967`.
- **Core CI:** lint passed; TypeScript passed; 276 test files / 1,216 tests passed; npm audit reported 0 vulnerabilities; production build passed.
- **Runtime/browser:** Docker build and runtime smoke passed; Playwright passed all 9 tests across Chromium, Firefox and WebKit.
- **Staging:** `Deploy + Verify Staging` was skipped. No staging or production deployment was performed.
- **New conversation-schema guard:** migration 0062 now stops before creating its RPCs when `user_follows.follower_id` / `following_id` are not UUID, and a disposable PGlite test verifies the legacy TEXT schema is unchanged and no functions are created. This is important because historical live metadata conflicts with the repository's UUID-native migration 0028. No live reconciliation or migration occurred.
- **Release status:** PR #18 remains draft, open and unmerged. Git reports clean/mergeable for the branch, but the code is not production-authorized. Required external work remains: actual catalog/ledger/grant review; approved isolated two-account/provider tests; test restore of a full application backup; confirmation of follow-graph ownership/schema; cross-device Brain sync; external writers/old-client cutover; explicit rollout approval.
- **Safety status:** no live migration, app account creation/linking, user-row read/write, backup or restore, feature-flag activation, deployment or merge occurred during this continuation. All high-risk flags remain false; additional source-level interlocks protect identity provisioning and live TSRG.


## 2026-12-06 staging catalog checkpoint

- Read-only metadata inspection was performed on `BRAIN-DRAIN-STAGING`; no user rows, credentials, Storage objects or secrets were read. No migration, DDL/DML, backup/restore, feature activation or deployment occurred.
- Staging migration ledger includes 0024 and the base/Story/Message migrations through 0057. Migrations 0058–0064 are absent. Staging `user_follows` endpoints are UUID, so 0062's schema precondition is satisfied in staging.
- Staging still grants service_role EXECUTE on `save_brain_atomic(uuid,jsonb,jsonb)` and `advance_onboarding_v1(uuid,bigint,text,jsonb)`. The legacy `preview_reaction_state(uuid,text,text)` is also executable by service_role, and `tiered_post_votes` has service_role SELECT/INSERT/UPDATE. This last finding motivated forward migration 0063 because 0024 is already recorded and editing its source cannot update the deployed schema.
- Sampled server-owned tables have RLS enabled and no direct anon/authenticated table privileges. The advisor reports 31 INFO-level RLS-enabled/no-policy findings, 2 unindexed foreign keys and 47 unused indexes; the latter should not be removed without production query telemetry. Health advisor returned no findings.
- The connected application database project timed out on migration-list and table-metadata requests. Its current schema/grants remain unknown. Do not extrapolate staging findings to production.
- Required next gate: review full ordered migration diff 0058–0064 and recovery checkpoint; apply only to staging after explicit operator approval; verify function/table grants, data preservation and false feature flags; run isolated two-account and concurrent Postgres tests. Production remains untouched and not ready.


## 2026-12-06 exact-head validation — commit e89711d

- PR #18 remains open and draft against `arena/7af7488e-brain-drain-redit`; no merge or deployment was performed.
- GitHub Actions PR run `47683526894` passed lint, TypeScript, 278 test files / 1,218 tests, dependency audit (0 vulnerabilities), production build, Docker runtime smoke and browser E2E (9/9 across Chromium, Firefox and WebKit).
- New migration `0063` covers already-applied 0024 legacy weighted-vote grants; new migration `0064` enforces onboarding RPC-only writes while preserving service-role reads. Both have disposable PGlite upgrade tests.
- `Deploy + Verify Staging` was skipped. Migrations 0058–0064 remain source-only; staging and production were not changed.
- The application database project is hibernated and could not be re-inspected. Historical application metadata still conflicts with staging's UUID follow graph; 0062 fails closed until the graph is reconciled.
- Production readiness remains blocked by unverified full backup/restore, production schema/grants, historical identity linking, full Brain sync, and live TSRG/voting rollout validation. Keep all feature gates false.

## 2026-12-07 read-only release re-verification

- Current exact-head CI before this documentation-only checkpoint: commit `e1e0cd4975b245aa21b9909008852ccc2529485c`, run `47684192246`: lint/typecheck/tests/dependency audit/build passed; Docker runtime smoke passed; browser E2E passed; staging deploy/verify was skipped.
- Staging database remains at migration version `20261205120600` (56 ledger entries); migrations 0058–0064 are not applied. Aggregate counts show zero Auth users and zero identity mappings, so two-account authorization testing is not yet possible there.
- Staging retains service-role execution/access on the legacy Brain writer, onboarding v1 writer/table, weighted-vote preview/legacy table and direct conversation/message tables. These are the forward-repair targets in 0059, 0061–0064; apply none until the staging backup/restore and migration review gates are satisfied.
- All 18 staging feature flags are false. Identity provisioning and live TSRG remain hard-disabled.
- Staging advisors: 31 INFO RLS-enabled/no-policy findings, two unindexed foreign keys (`communities.created_by`, `habits.reviewer_id`), and 47 unused-index notices. Do not add broad policies or drop indexes without table-level grant review and query telemetry.
- Production database introspection continues to time out and an advisor call reports hibernation; production schema, migration ledger, privileges and restore state remain unverified.
- PR #18 remains draft/unmerged. No live migration, DDL/DML, flag activation, staging deployment or production deployment occurred during this re-verification.

**Release decision: NOT READY.** Required gates remain: staging backup and isolated restore; approved ordered migration review/application; synthetic Firebase/Supabase identities for two-account and concurrency tests; production catalog/schema/grant reconciliation; production backup/restore verification; and explicit rollout approval.

### Account-linking UX containment — 2026-12-07

- **Implemented in branch, CI pending:** mapped-identity middleware returns stable `IDENTITY_MAPPING_REQUIRED`; the authenticated app shell displays a persistent notice when the profile endpoint reports an unmapped Firebase account.
- The notice clarifies that Firebase authentication alone does not unlock shared Supabase data, no self-service recovery/linking flow is available yet, no account ownership is inferred from email, and local browser data is not deleted by the notice.
- Notice state is cleared when the current session resolves to a mapped profile or changes account/signs out. Mocked regression tests cover unmapped state and account-switch clearing; route tests cover the new response code.
- This is fail-closed UX, **not identity provisioning**. Real account ownership proof, account linking/recovery, two-account staging tests and production schema/grant verification remain release blockers.


## 2026-12-07 — staging release migrations applied and verified

The seven reviewed release migrations were applied sequentially to **BRAIN-DRAIN-STAGING only** after read-only preflight checks. No production database was targeted.

- Applied: `0058_atomic_mentorship_lifecycle`, `0059_idempotent_onboarding_operations`, `0060_atomic_conversation_history_authorization`, `0061_revoke_legacy_brain_snapshot_writer`, `0062_atomic_conversation_list_and_dm_creation`, `0063_reassert_weighted_vote_legacy_revocations`, and `0064_revoke_direct_onboarding_writes`.
- Preflight: no duplicate open mentor/mentee/expert pairs; `user_follows.follower_id` and `following_id` are UUID; required onboarding, expert, conversation and message columns/functions exist.
- Post-apply ledger check: all seven named migration records exist.
- Effective grants verified: `service_role` can execute the new mentorship, onboarding-v2, conversation list/create/history/send RPCs. Legacy Brain writer, onboarding-v1 writer, weighted-vote preview and direct tiered-vote table access are no longer executable/readable by `service_role`. Direct service-role SELECT on conversations/messages and direct UPDATE on onboarding are revoked; onboarding service-role SELECT remains for the current API read path.
- New receipt tables contain zero rows. Identity map remains empty. All 19 server feature flags remain false.
- This validates staging schema compatibility and effective privileges. It does not prove real Firebase token exchange, two-account isolation, concurrent HTTP behavior, old-client compatibility or production schema compatibility.

## 2026-12-07 — backup plan and recovery gate

The Supabase organization is on the **Free** plan. Supabase does not provide downloadable daily database backups for Free projects and PITR is not available on that plan. A production release therefore requires an operator-created, encrypted, off-site logical export and a successful restore into a separate disposable project before any production migration or launch.

Suggested operator runbook (never commit connection strings, passwords or access tokens):

```bash
# Install Supabase CLI and Docker first.
# Set PROD_DB_URL in the shell from the Supabase Connect panel/session pooler.
umask 077
BACKUP_DIR="./private-backups/brain-drain-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"
cd "$BACKUP_DIR"

supabase db dump --db-url "$PROD_DB_URL" -f roles.sql --role-only
supabase db dump --db-url "$PROD_DB_URL" -f schema.sql
supabase db dump --db-url "$PROD_DB_URL" -f data.sql --use-copy --data-only -x "storage.buckets_vectors" -x "storage.vector_indexes"

sha256sum roles.sql schema.sql data.sql > SHA256SUMS
```

Encrypt and upload the dump to an independent private storage destination; verify checksums after download. Back up Supabase Storage objects separately: database dumps contain Storage metadata, not the object bytes. Also preserve the migration history and separately inventory Auth provider settings, secrets, Edge Functions, scheduled jobs and DNS/API configuration.

Restore the logical dump into a **new isolated project**, not over production, using the current Supabase backup/restore guide's single-transaction `psql` procedure. Validate table/row counts, constraints, RLS, grants, functions, triggers, Storage objects and application smoke tests. Preserve `supabase_migrations` history if moving projects. Record measured RPO/RTO and the restore evidence before release.

Status: this runbook is documented only. No production dump was generated, no backup was downloaded, no restore was performed, and no off-site destination is configured. Production recovery remains a blocker.

## 2026-12-07 — identity and feature-release boundary

- `IDENTITY_PROVISIONING_RELEASE_APPROVED` remains hard-coded false. The staging identity map contains zero mappings and there are no real Firebase test accounts in staging. The 24-hour account-age and five-minute `auth_time` checks are necessary controls, but they do not replace a real signup/recovery proof and two-account integration test. Do not turn on provisioning or infer old-account ownership from email.
- All 19 staging flags are false, including shared posts/comments/votes, messaging, Stories, Circles, habits, mentorship, following and every TSRG phase/live flag.
- Live TSRG remains disabled. Current weighted agreement and ranking heuristics must not be presented as truth probabilities, expertise scores, or proven Sybil/brigading resistance.
- Production database SQL/catalog and migration-list requests still time out. Its ledger, follow graph, grants, RLS, backup state and schema are unknown. No staging result may be promoted to production evidence.
- Release status remains **NOT READY**. The staging migration/privilege blocker is closed for this staging project only; identity proof, production catalog, backup/restore, live end-to-end feature tests and rollout remain open.
