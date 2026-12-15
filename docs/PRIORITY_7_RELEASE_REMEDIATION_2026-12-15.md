# Priority 7 release remediation — 15 December 2026

Status: **critical database browser-grant exposure contained; the seven workstreams are not all production-ready.** This record captures verified actions and remaining acceptance gates. It is not production clearance and does not authorize enabling features or deploying services.

## Release baseline

- Repository: `isaacodiwuor980-hue/-brain-drain-redit`
- Code branch: `main`
- Main commit at this report's preparation: `7c6435558143f9aecfe16e269a7456d72b19bfaa`
- The repository's GitHub **default branch is still** `arena/7af7488e-brain-drain-redit`. The `main` branch exists; see repository Settings → Branches to change the default to `main`.
- Netlify: only the intended `mindspool` project is currently returned by the connected account. It has no deployment history or site-scoped build variables. Team SSO is enabled. No deploy or settings mutation was performed.
- The Express API is a separate Node service, not a Netlify static function. No verified production HTTPS API origin or shared Redis endpoint is available. No live API deployment or readiness smoke test has been completed.

## 1. Account privacy

### Completed

- Removed the device-local `Private Profile` toggle from Settings because it only saved an IndexedDB value and did not enforce server-side visibility.
- Removed the obsolete local preference when Settings are saved.
- Replaced it with an explicit message that account-wide profile privacy is not available and that the old local value cannot make profile details, posts or Brains private.
- The change is merged in PR #86 (merge commit `7c643555`) and its exact-head CI passed lint, typecheck, unit/integration tests, dependency audit, production build, Docker smoke, browser E2E, PostgreSQL concurrency and disposable backup/restore checks.

### Remaining blockers

- `collectLocalExport` remains a **local IndexedDB export**, not a complete account export of server data, Storage media, Auth, settings, messages, Stories, Circles, reports or other service-side records.
- There is no complete server-side account-deletion lifecycle. A user-facing “delete account” action must not claim deletion of cloud content, private media, logs, analytics and Auth identity until each is covered and verified.
- The discovery/profile API still publishes its existing public profile projection; there is no fully enforced private-profile/follow-request model spanning discovery, profiles, posts, Brains, search, caches and exports.
- Notification and activity controls still have local-only or partial behavior. Local preferences are not server authorization.
- Do not advertise private-account protection, full account export or complete erasure as available.

## 2. Stories

### Database foundation completed

- The primary project now has the Stories schema and private `stories-media` bucket. The ordered source migration chain was applied successfully:
  - `0034_shared_stories_and_private_media` — 15 Dec 12:33:11 UTC
  - `0046_story_media_cleanup_outbox` — 15 Dec 12:33:17 UTC
  - `0048_story_owner_delete_cleanup_outbox` — 15 Dec 12:33:22 UTC
  - `0049_fix_story_owner_delete_media_path_regex` — 15 Dec 12:33:29 UTC
  - `0052_story_upload_registry_and_cleanup_leases` — 15 Dec 12:33:36 UTC
  - `0053_atomic_story_publication_consumes_uploads` — 15 Dec 12:33:43 UTC
  - `0056_story_brain_visibility_atomicity` — 15 Dec 12:33:49 UTC
  - `0065_queue_unpublished_story_media_deletes` — 15 Dec 12:33:56 UTC
- Primary `profile-media` bucket was also created from the existing migration `0055_profile_media_bucket` at 12:51:36 UTC, matching staging.
- Both projects now have RLS enabled on the Stories tables and zero direct `anon`/`authenticated` table grants for them. Story RPCs are callable by `service_role`, not by browser roles.
- `stories-media` is private, capped at 10 MiB, and restricted to JPEG, PNG, WebP, GIF, MP4, WebM and PDF. `profile-media` is intentionally public for display assets, capped at 2 MiB, and restricted to JPEG, PNG and WebP.
- The `shared_stories_v1` feature flag and source/config release gates remain off.

### Synthetic acceptance passed on primary and staging

Rollback-only SQL tests verified:
- A synthetic owner can publish a Story through the atomic upload-registry publication RPC.
- A viewer can register a view.
- A non-owner cannot delete the Story.
- The owner can delete it and the media path is queued to the cleanup outbox.
- A cleanup worker can claim the outbox row with a lease.
- Story and view rows are deleted as expected.

All synthetic records were rolled back; post-test checks found no fixture accounts, Stories, uploads or cleanup jobs.

### Remaining blockers

- No real image/video/PDF object was uploaded in this acceptance; it exercised the database registry and outbox, not the physical Storage upload/sign/read/delete path.
- The Express API is not deployed, and no scheduler is configured to call `POST /api/internal/stories/cleanup` with a production cleanup secret. Expired Story metadata and media cleanup therefore are not production-proven.
- No real two-account browser acceptance or real signed-URL/private-object access test has passed.
- Keep Stories publication disabled until the API host, cleanup scheduler, Storage object lifecycle and browser acceptance are verified.

## 3. Real Human Coordination (RHC)

### Database foundation and synthetic acceptance completed

- The existing `20261213130000_brain_snapshot_cas_and_collaboration_v1.sql` migration was applied to both databases:
  - Primary: `20261215123049`
  - Staging: `20261215122521`
- It creates owner-scoped grants, revocation, repository branches, commits, change requests, review comments, operation receipts, events and snapshot CAS state.
- RLS is enabled. Grant-table reads and the RHC RPCs are not directly available to browser roles; the approved service-role RPC path remains available.
- Rollback-only synthetic tests passed on **both** databases. They covered grant creation, branch creation, contributor commit, change-request submission, denial of collaborator merge, owner-only merge, access revocation and private attachment isolation. Test fixtures were rolled back.

### Remaining blockers

- There has been no real Supabase Auth two-account browser acceptance using separate owner and expert sessions.
- Expert credential/identity onboarding and real user lifecycle remain unverified.
- The source release gate, runtime configuration gate and `brain_collaboration_v1` flag remain off.
- Do not enable collaboration or expose owner libraries to real experts until those real-session tests pass.

## 4. TSRG

### Containment verified

- The live feed source gate `SHARED_POST_FEED_READ_RELEASE_APPROVED` is false; the TSRG gate `TSRG_LIVE_RELEASE_APPROVED` is false.
- The persisted candidate snapshot endpoint explicitly identifies itself as chronological candidate transport, with one bucket and no complete ranking allocation.
- The bounded `rankLiveTsrgWindow` baseline maps the four vote tiers as mouth 0, lunch 0.33, house 0.67 and life 1. It includes recency/topic weighting, ambiguity damping, moderation dampening and author/topic concentration caps.
- The baseline sets voter trust to 1 and does not establish domain expertise, verified truth, global exposure fairness, discovery eligibility or calibrated confidence.
- The candidate snapshot schema/RPCs are absent from both live projects. All TSRG feature flags remain disabled.
- CI includes PostgreSQL 17 snapshot concurrency tests, but those run against disposable test databases, not the connected primary.

### Remaining blockers

- The real feed does not consume a completed, persisted TSRG ranking pipeline. The snapshot endpoint remains chronological transport, not a truth or quality ranker.
- Required live signals and provenance—including server-owned moderation state, velocity, exposure-qualified fairness, privacy/opt-out eligibility, pagination/backfill and resource budgets—are not complete and verified in primary.
- The existing route requires complete moderation state and falls back to chronological on missing or invalid aggregates; the primary project does not yet have all supporting signal tables.
- Do not enable `tsrg_live_v1`, snapshot flags or an experimental ranking mode. A passing arithmetic test is not evidence of production ranking quality or fairness.

## 5. Feature flags

- Both primary and staging have **27** `server_feature_flags` rows; every flag is false.
- This includes `shared_stories_v1`, `brain_collaboration_v1`, `brain_snapshot_cas_v1`, `tsrg_live_v1`, `tsrg_snapshot_v1`, `experimental_tsrg_feed`, shared posts/comments/communities/messaging, weighted votes, following feed and moderation flags.
- Source-owned `CONTENT_RELEASE_GATES` also remain false for Stories, RHC and TSRG candidate snapshots; config defaults are false.
- This is intentional fail-closed containment. No flag was enabled by the database migrations.
- Do not bulk-enable flags because tables now exist. Each feature still requires its own route, privacy, account-isolation, recovery and real-browser acceptance evidence.

## 6. Supabase security

### Critical browser-role grant exposure contained

The existing migration `20261214080000_api_only_public_schema_access_reassertion.sql` was applied to both projects:
- Staging: `20261215121625`
- Primary: `20261215121903`

Post-migration read-only verification on both projects:
- `anon` table grants: 0
- `authenticated` table grants: 0
- `anon` and `authenticated` public function EXECUTE grants: 0
- `anon` and `authenticated` public sequence grants: 0
- All public tables/partitioned tables have RLS enabled.
- Service-role access is preserved for the API.
- Default table privileges for objects created by `postgres` no longer grant browser-role privileges.
- Current Supabase critical-issue query returns zero critical findings on each project.

### Remaining security findings

- Default privileges owned by `supabase_admin` still include `anon` and `authenticated` table privileges. The current SQL session is `postgres`, not a superuser and not a member of `supabase_admin`; it cannot modify that role's default ACL. An operator with the correct owner/admin authority must remove those defaults and verify them.
- Primary still reports leaked-password protection disabled. The organization is on the Free plan; the Supabase Auth setting is not available through the current tool and must not be claimed enabled. See [Supabase password security](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).
- The primary advisor still reports 9 multiple-permissive-policy performance warnings, including Brain nodes, community membership, experts, milestones and personality tests. These are warnings, not critical findings; review policy overlap carefully before changing semantics.
- Service-role APIs bypass RLS. Every route must continue to perform explicit identity, owner, visibility and feature-gate checks. Zero browser grants do not prove every API route is authorized.

## 7. Supabase schema reconciliation

### Current catalog comparison

Read-only comparison after the above migrations reported:
- Public tables/partitioned tables: primary 52, staging 68.
- Public columns: primary 449, staging 559.
- Column definitions present only on primary: 35.
- Column definitions present only on staging: 145.
- Shared column definitions with different type/nullability/default: 8.
- Indexes: primary 168, staging 177 (62 primary-only, 71 staging-only, 2 changed).
- Constraints: primary 207, staging 287 (20 primary-only, 100 staging-only, 4 changed).
- RLS policies: primary 80, staging 50 (45 primary-only, 15 staging-only, 15 changed).
- Triggers: primary 34, staging 18 (23 primary-only, 7 staging-only).
- Functions in public/private schemas: primary 60, staging 72 (23 primary-only, 35 staging-only, 6 changed).

Notable incompatible shared column definitions remain:
- `habits.completion_log`: primary jsonb vs staging text[].
- `habits.author_id`: nullable in primary, not-null in staging.
- `skills.reviewer_id`: uuid in primary, text in staging.
- `user_follows.follower_id`: text in primary, uuid in staging.
- Additional differences exist in `community_members.role` default, habits author defaults and skills defaults.

The migration ledgers also differ materially: primary has 37 recorded migrations; staging has 83. The primary has received only the narrow access, RHC/CAS, Stories and profile-media changes recorded above—not a blind replay of the staging history.

### Decision

Do **not** copy staging schema wholesale or apply the remaining migration directory by filename order. Create a per-object source-of-truth map, resolve identity and type compatibility, inspect dependencies and writers, prepare forward-only migration and rollback/forward-fix plans, and validate on an isolated database before any further live schema changes.

## Work deliberately not performed

- No production deployment or Netlify setting/environment variable change.
- No live feature-flag activation.
- No real user data export, deletion, re-identification or data migration.
- No real Storage media upload/deletion.
- No real user accounts used in synthetic RHC/Stories tests; their transactions were rolled back.
- No attempt to make primary and staging identical through destructive or speculative DDL.

## Next release gates

1. Finish server-side privacy design and implementation: public/private profile model, follow requests/approval, all profile/discovery/feed/search/Brain surfaces, complete cloud export, full erasure workflow and retention evidence.
2. Deploy and verify the Express API with Supabase service-role credentials and shared Redis on a verified HTTPS host; add the cleanup scheduler and test `/api/healthz` and `/api/ready`.
3. Run real synthetic two-account browser acceptance for RHC and Stories media paths without enabling the public feature until signoff.
4. Finish TSRG data provenance, complete signal sources, fairness/privacy eligibility, snapshot schema and candidate ranking integration; shadow-test quality/fairness before any pilot.
5. Resolve `supabase_admin` default privileges with an authorized owner/admin session and address the plan-dependent Auth setting.
6. Reconcile the primary/staging schema object-by-object.
7. Change the GitHub repository default branch from `arena/7af7488e-brain-drain-redit` to `main` in Settings → Branches.
8. Configure the existing `mindspool` Netlify site only after the API origin, environment values, CORS allowlist, branch tracking and deployment plan are verified.

**Release status: not production-ready.** The access-grant incident is contained and the RHC/Stories database foundations pass synthetic SQL tests, but account privacy, real feature acceptance, TSRG, privileged default ACLs, schema reconciliation and live infrastructure still need work.


---

## Verified live-state update — 15 December 2026, after PR #92

This section supersedes earlier status statements above where later evidence is available. Earlier dated sections remain as a history of what was true at their preparation time. This update is a release ledger, not production approval.

### Repository and CI

- Current `main` commit at this refresh: `de2cfaa2ecd2102eb56b2402ebdc5916d65df568` (PR #95 merged). The latest post-merge CI run `49575257920` has passed lint/typecheck/tests/audit/build, both PostgreSQL concurrency suites, isolated backup/restore, and Docker smoke; Chromium/Firefox/WebKit E2E was still running at the time of this refresh. Staging deployment was not part of this run.
- Merged changes since the earlier baseline include PR #84 (local Brain branch editor), #88 (server-backed discoverability preference), #90 (primary RLS policy-overlap cleanup), #91 (database kill switch for TSRG snapshot transport), #92 (database kill switch for moderation decisions), and #94 (dedicated database kill switch for binary comment votes).
- PR #94 passed its exact-head CI matrix: lint, typecheck, unit/integration tests, dependency audit, production build, Docker smoke test, PostgreSQL TSRG concurrency, PostgreSQL binary-comment-vote concurrency, encrypted backup/isolated-restore acceptance, and Chromium/Firefox/WebKit E2E all passed. `main` commit `8a3476e` passed its post-merge technical CI matrix. Its **Deploy + Verify Staging** job was skipped. PR #95 subsequently merged as a test-only discoverability regression fix; its exact-head CI matrix passed. The new `main` head is `de2cfaa2ecd2102eb56b2402ebdc5916d65df568`; post-merge run `49575257920` had quality and both PostgreSQL concurrency jobs passing while browser E2E, Docker smoke, and isolated backup/restore were still running at this update. The backup/restore job validates an isolated CI database; it is not a backup or restore of the connected primary project.
- PR #89 was closed as a duplicate of merged PR #90; its same-version migration must not be applied independently.
- The GitHub repository default branch is still `arena/7af7488e-brain-drain-redit`. `main` is the intended integration branch but has not been made the repository default. Change it in GitHub Settings → General → Default branch; this connector did not perform that repository-settings change.

### Security and database policy state

- The primary migration `20261215140000_consolidate_primary_rls_policy_overlaps_v1.sql` was applied successfully and is recorded in the primary migration ledger as version `20261215143459`. Post-application catalog checks show one policy per expected operation on `brain_nodes`, `experts`, `community_members`, `milestones`, and `personality_tests`.
- The primary Supabase issue check reports one warning: **Leaked Password Protection Disabled**. It also reports info-level linter groups: 17 RLS-enabled tables without policies, 22 unindexed foreign keys, and 101 unused indexes. Staging has no warning or critical findings in the current issue check, but does report info-level groups: 49 RLS-enabled tables without policies, 24 unindexed foreign keys, and 62 unused indexes. These low-severity findings require per-object review; do not add broad policies or drop indexes automatically. Direct catalog checks confirm zero `anon`/`authenticated` table grants and zero browser-role sequence-usage grants on public objects in both projects. The detailed grant query found no browser EXECUTE grants in the `public` schema; the remaining grants it returned are limited to named helpers in the non-exposed `private` schema.
- Current organization plan: Free. Supabase documentation states leaked-password protection is available on Pro and above: [Password security](https://supabase.com/docs/guides/auth/password-security). The connected tools do not expose a project Auth-settings write operation, and the current plan does not include this control. Do not claim it is enabled.
- The `supabase_admin` default ACL still contains internal defaults for browser roles, but a current catalog audit found no public tables/views/sequences/functions owned by `supabase_admin`, and no such object is browser-accessible. The extensions are located in `extensions`, `pg_catalog`, and `vault`, not `public`. The internal default ACL remains a platform-level limitation, not a currently identified public-object exposure.
- Browser-role grants remain revoked from public application tables; service-role access remains. Every API route still requires explicit identity, owner, audience and release checks because the API uses service-role access and bypasses RLS.

### Account privacy

- PR #88 added `profiles.is_discoverable` and the authenticated profile API contract. Public username search and the profile-suggestion query now filter to accounts whose owner has `is_discoverable = true`. The Settings control is server-backed for permanent accounts.
- **Scope is deliberately narrow:** it excludes an opted-out account from public people search and profile suggestions only. It does not make the profile private, hide already-public posts or Brains, remove existing followers, change Circle membership, protect direct profile URLs, or implement follow requests.
- The existing Settings export is still a selected local IndexedDB export, not a complete cloud account export. There is no verified all-service account erasure lifecycle for Auth identity, posts/comments, Brains, Stories media, messages, Circles, logs, analytics, backups and retention. Do not advertise complete account export or complete account deletion.

### Stories and Real Human Coordination

- Synthetic SQL acceptance for Stories passed on primary and staging in rollback-only transactions: registered upload publication, viewer view, non-owner delete denial, owner delete, outbox enqueue and cleanup lease claim. Synthetic RHC acceptance also passed on both databases: owner grant, branch and commit creation, non-owner merge denial, owner-only merge and revocation.
- Synthetic fixture transactions were rolled back. These checks do not substitute for real independent Supabase Auth sessions, browser flows, real image/video/PDF Storage uploads, signed-URL access, object deletion, or a deployed cleanup worker.
- Stories, RHC and messaging remain disabled by source/config/database gates. No real-session two-account acceptance or production API host/scheduler has been verified.

### Feed, TSRG and weighted votes

- Both primary and staging currently have 27 server feature-flag rows; all 27 are disabled on each project. Source-owned release gates for shared posts, comments, Circles, Stories, messaging, following, weighted votes, moderation, RHC, feed-interest tracking and TSRG also remain off.
- PR #91 added the database-owned `tsrg_snapshot_v1` check to the persisted snapshot transport route; PR #92 added the database-owned `moderation_v1` check to moderation decisions. Both changes preserve the source/config kill switches. The snapshot endpoint is chronological candidate transport, not a completed TSRG ranker.
- The primary project does not have `posts.visibility`, `private.can_view_post_v1`, `weighted_vote_revisions`, `weighted_vote_operations`, `user_blocks`, `post_moderation_state`, or `tsrg_feed_snapshots`. The post-only authorized weighted-vote migration therefore fails its prerequisite contract on primary and must not be applied by bypassing the preflight.
- The private-by-default/TSRG foundation migration is applied in staging but remains unapplied on primary. It would change existing primary posts to private/pending moderation and introduces blocks, moderation and snapshot structures. Primary currently contains 16 posts. Do not apply this migration until the existing-post impact, writer inventory, recovery path, retention and forward-fix plan have been reviewed and approved.
- TSRG ranking still lacks a production-accepted global ranking pipeline with trusted expertise evidence, authoritative moderation/eligibility signals, velocity, exposure-qualified fairness, opt-out enforcement across all surfaces, complete provenance, cursor backfill and bounded resource budgets. Do not enable live TSRG or snapshot flags.

### Primary/staging schema and recovery

- The projects are not schema-identical. The latest catalog comparison found 52 public tables and 451 public columns on primary, versus 73 public tables and 601 public columns on staging, with additional differences in types, constraints, indexes, policies, triggers and functions. Identity-related differences include `user_follows` ID types and `skills.reviewer_id`; `habits.completion_log` is jsonb on primary and text[] on staging.
- The migration ledgers remain materially different. Do not replay staging migrations wholesale or make destructive schema changes merely to align counts. Reconcile each object, dependent writers and data semantics before further production DDL.
- Supabase's branch inventory still reports the primary project's linked development branch `main` as `MIGRATIONS_FAILED`, while the primary project itself reports `ACTIVE_HEALTHY`. The migration ledger records the direct migration applications described above, but the branch status has not been reconciled. No branch reset or rebase was attempted because those operations can discard untracked branch changes.
- No downloadable primary database/Auth/Storage backup and no primary restore drill were established in this work. Supabase's current documentation notes that database backups are not available for download on the Free plan: [Production checklist](https://supabase.com/docs/guides/deployment/going-into-prod). A successful isolated CI backup/restore job does not prove recoverability of the connected primary project.

### Hosting and operational readiness

- The connected Netlify account currently returns the `mindspool` site, which has SSO required for all deploys, no deployment history and no site-scoped environment variables. Team-level environment variables are also empty. The previously recorded `brain-drain-redit` site ID now returns 404 and no replacement site with that name was found.
- No production HTTPS Express API origin or shared Redis endpoint has been verified. The Express API is a separate Node service; a successful static Vite build does not deploy or validate it.
- A bounded GitHub Actions schedule exists at `.github/workflows/stories-cleanup.yml` on both `main` and the current default branch; the file is identical on both refs. It only calls the worker when the corresponding `STORY_CLEANUP_STAGING_ENABLED` or `STORY_CLEANUP_PRODUCTION_ENABLED` repository variable is `true`, and requires an HTTPS API base URL plus a cleanup secret. The effective repository variables/secrets, reachable API host and successful worker execution were not verified, so scheduled cleanup is not accepted as operational.
- No Netlify deploy, Netlify environment-variable mutation, Supabase feature-flag activation, or production release was performed.

### Outstanding release gates

1. Make `main` the repository default branch in GitHub Settings.
2. Reconcile primary/staging schema and migration history without bulk replay; resolve recovery/restore strategy for the Free-plan primary project before high-impact migrations.
3. Complete primary's private-by-default/block/moderation schema foundation only after its impact on existing posts and all legacy writers has been reviewed and approved; then apply the dependent weighted-vote migration and validate real authorization.
4. Finish the full private-profile/follow-request model, private content authorization across API/search/cache/Brain/Story surfaces, complete cloud export, and full account deletion/retention lifecycle.
5. Run real independent-account RHC and Stories media browser acceptance; deploy the Express API, configure the private Storage cleanup scheduler, and verify the actual Storage upload/sign/read/delete lifecycle.
6. Finish TSRG signal provenance, expertise calibration, moderation, eligibility, fairness, global pagination and performance testing before any live ranking flag is enabled.
7. Configure a verified HTTPS API host, Redis, required Supabase/Netlify environment variables and observability; run a staging deploy and readiness smoke tests before production deployment.
8. Resolve the primary Auth leaked-password warning through an eligible plan/settings path, or explicitly accept and document it as a launch risk.

**Release status: not production-ready.** The merged code and green CI improve the source baseline, but the remaining database, account-privacy, operational, and live-user acceptance gates above are real blockers.