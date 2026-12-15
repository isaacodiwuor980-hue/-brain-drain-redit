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

The migration ledgers also differ materially: primary has 34 recorded migrations; staging has 77. The primary has received only the narrow access, RHC/CAS, Stories and profile-media changes recorded above—not a blind replay of the staging history.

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
