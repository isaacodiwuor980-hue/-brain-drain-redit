# Historical release verification snapshot — 8 December 2026

> This document records the state at the time it was written. It is not the current release-status source of truth. For the current branch, CI and release blockers, see [PROGRESS.md](PROGRESS.md) and [README.md](README.md). Do not use the historical branch heads, PR numbers or staging observations below as current deployment instructions.

## Decision

**Repository CI is green. The application is not approved for production release yet.** The selected Supabase staging database has been inspected read-only and its missing Story-media cleanup RPC migration has been applied there only. Real account isolation, primary-project reconciliation, backup/restore, deployment and feature acceptance remain open.

This is the current release-status source of truth. Older audit documents remain for traceability; do not follow old Firebase identity/mapping instructions as active architecture.

## Repository and CI state

- Actual GitHub default branch: `arena/7af7488e-brain-drain-redit` (not `main`).
- Current default-branch head after PR #33 merge: `da505f5bf37dda0227daac86b21aea8580b25233`.
- PRs #18, #19, #20, #21, #22, #24, #27, #30, #31, #32 and #33 are merged into the actual default branch. PR #30 adds staging-only Supabase ownership smoke coverage; PR #31 closes shared feed reads; PR #32 records release blockers; PR #33 applies the MindSpool public-facing identity.
- PR #19 CI run [47841470698](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/47841470698): lint, typecheck, unit/integration tests, dependency audit, production build, Chromium/Firefox/WebKit E2E and Docker build/runtime smoke all passed. Deployment was skipped.
- PR #20 CI run [47842690950](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/47842690950): lint, typecheck, unit/integration tests, dependency audit, production build, Chromium/Firefox/WebKit E2E and Docker build/runtime smoke all passed. Deployment was skipped.
- PR #22 exact-head CI run [48018655357](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48018655357) passed lint, typecheck, tests, dependency audit, production build, Docker smoke and Chromium/Firefox/WebKit E2E; staging deployment was skipped. PR #27 exact-head CI run [48022495087](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48022495087) passed the same gates; staging deployment was skipped.
- Post-merge default-branch CI for head `fe00b7d2e5f4b6f05dd52fd287daba1109e9c9fb` (run [48023294041](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48023294041)) passed lint, typecheck, unit/integration tests, dependency audit, production build, Docker smoke and Chromium/Firefox/WebKit E2E. Deployment was skipped.

## Active architecture and feature decisions

- Supabase Auth is the sole active authentication provider. The browser uses Supabase sessions (email/password and Google OAuth with PKCE). The API verifies Supabase access tokens and uses the verified Supabase UUID as canonical ownership ID.
- The active identity helper validates and returns that Supabase UUID; it does not query `user_identity_map`.
- Firebase SDK/auth is not in the active app request path. Historical Firebase SQL and identity objects remain in the database for compatibility traceability; do not drop them until the primary database and ownership inventory are verified.
- Stories, nested comments and weighted reactions have code foundations with server-owned APIs, idempotency/versioning and tests. Their live shared-feature flags remain off.
- The weighted reaction tiers remain Mouth 0, Lunch 1/3, House 2/3 and Life 1. They are not a truth verdict or a calibrated trust score.
- Circles are the interest/discovery destination. The static Popular Topics sidebar has been replaced by an Explore Circles shortcut. Find Friends now opens Settings. Phone/Gmail matching remains paused. Topic rows/IDs remain internal post-classification and foreign-key metadata; they were not deleted.
- Live TSRG remains hard-disabled by `TSRG_LIVE_RELEASE_APPROVED = false` in `api-server/src/routes/feed.ts`. Environment/database flags cannot override this source interlock. No automatic points, stakes, refunds or truth rewards are enabled.
- Shared feed reads are now separately hard-disabled by `SHARED_POST_FEED_READ_RELEASE_APPROVED = false` in `api-server/src/routes/feed.ts`. Both For You and Following return `FEATURE_DISABLED` before any post query, even when deployment and database flags are set true in a test. The client hides cached feed content when the cloud read fails; it does not turn that content into a fallback result.
- Staging schema inspection confirmed `public.posts` has no persisted audience/visibility column, no block-list table exists, and `post_flag_state` is a TSRG dampening table rather than a complete moderation/visibility policy. The feed query uses the server-held service role, so RLS does not filter these reads. No safe chronological fallback can be served until the visibility, blocks, moderation and two-account access rules are implemented and verified.

## Supabase staging audit — 7 December 2026

**Audited project:** `BRAIN-DRAIN-STAGING`, project ref `gscuwaoyipuujkbvdefr`, region `eu-west-1`, status `ACTIVE_HEALTHY`.

### Verified schema and grants

- The public schema contains 58 tables. Key Auth-owned records use UUID foreign keys to `auth.users`; `profiles.id`, `posts.user_id`, `comments.user_id`, `stories.user_id`, `reactions.user_id`, and the weighted-vote owner columns use the Supabase UUID model.
- The inspected public tables have RLS enabled. `anon` and `authenticated` have no public-schema USAGE and no direct public-table grants; `service_role` has the server grants. This is an API-only access design. The Supabase advisor reports 33 RLS-enabled tables without policies; in this project those are not browser-accessible through the public schema grants. Keep this grant boundary intact.
- The public view `posts_with_counts` has `security_invoker=true` and only service-role grants.
- The schema grants inspected show public-schema USAGE is false for `anon` and `authenticated`; the application uses the server API rather than direct browser table access.
- The `profile-media` bucket is public-read, capped at 2 MiB and limited to JPEG/PNG/WebP. Authenticated upload/update/delete policies constrain object paths to the caller's Supabase UUID folder.
- The `stories-media` bucket is private, capped at 10 MiB, and allows JPEG/PNG/WebP/GIF/MP4/WebM/PDF. The server uses signed URLs and service-role Storage calls; no direct browser Storage policy is present for this bucket.
- All 19 server feature flags inspected are false, including `shared_posts_v1`, `shared_comments_v1`, `shared_stories_v1`, `following_feed_v1`, `weighted_votes_v2` and `tsrg_live_v1`.
- `public.user_identity_map` exists for historical compatibility and contains zero rows. `public.provision_firebase_identity(text)` remains as a historical SECURITY DEFINER function; its EXECUTE privilege is service-role only. The active API does not call it.
- Staging preflight counted zero Auth users, Stories, story upload-registry entries, cleanup jobs and Storage objects. Real signup/OAuth and two-account authorization tests have therefore not yet been performed.

### Migration 0065 applied to staging only

- Repository source migration: `supabase/migrations/0065_queue_unpublished_story_media_deletes.sql`.
- It was absent from the staging migration ledger at preflight. Its schema prerequisites were present, the target RPC was absent, and the staging project had no Auth users, Stories, upload records, cleanup jobs or Storage objects.
- The additive function was applied to `BRAIN-DRAIN-STAGING` only. The staging migration ledger now records version `20261207144120`, name `queue_unpublished_story_media_deletes`.
- Post-apply verification confirmed the RPC exists, is SECURITY DEFINER with search path `pg_catalog, public`, and has EXECUTE privileges `anon=false`, `authenticated=false`, `service_role=true`.
- This migration queues owner-scoped unpublished media for the existing cleanup outbox. It does not delete Storage objects synchronously. The feature remains disabled because `shared_stories_v1` is false.
- The repository migration numbering and live ledger names are not a guaranteed one-to-one sequence. Compare migration contents and live definitions; never replay the repository migration set wholesale.

#### Migration 0066 — general legacy post classification

- Source migration: `supabase/migrations/0066_seed_general_legacy_topic_classification.sql`, merged in PR #24 at commit `e4500da280866d59b7116b415aef0537ebdd8b66`.
- The staging migration ledger records version `20261208082805`, name `seed_general_legacy_topic_classification`.
- A read-only check confirmed exactly one `topics.id='general'` row, a `posts.topic_id NOT NULL` column and the retained `posts.topic_id REFERENCES topics(id)` foreign key.
- Migration 0066 is an additive `INSERT ... ON CONFLICT DO NOTHING`; it does not alter existing topic rows, labels or post relationships.
- The staging migration had already been applied before PR #24 merged. It was not replayed. The primary project was not changed.
- The migration-chain integration test now asserts both the catch-all row and the foreign-key presence on a fresh local test database.

## Scheduled Story cleanup workflow

- The repository workflow `.github/workflows/stories-cleanup.yml` is enabled in GitHub Actions.
- It declares an hourly schedule at minute 17 (GitHub cron/UTC). Scheduled staging execution is conditional on the repository variable `STORY_CLEANUP_STAGING_ENABLED` being exactly `true`.
- Manual dispatch accepts `staging`, `production` or `both`. Production dispatch is additionally gated by `STORY_CLEANUP_PRODUCTION_ENABLED`.
- The staging job requires `STORY_CLEANUP_STAGING_BASE_URL` and secret `STORY_CLEANUP_STAGING_SECRET`; production has corresponding production variables/secrets. The workflow sends the secret in `x-story-cleanup-secret`, runs at most 10 bounded batches, and fails if Storage cleanup reports failures.
- The staging Supabase project has no deployed Edge Functions, and `pg_cron` is available but not installed. The repository's GitHub Actions workflow is the intended external scheduler.
- The latest observed scheduled invocation on 8 December 2026 (run `47979272764`) completed with both cleanup jobs **skipped**. There are still zero successful cleanup executions and no manual `workflow_dispatch` run. The connected repository tool cannot read secret/variable values, so staging enablement and the base URL/secret remain unverified. The workflow definition being enabled does not prove that cleanup has executed.
- Before Stories is enabled, verify the staging variables/secrets and obtain one successful staging cleanup run. Keep production cleanup disabled until the primary deployment and its URL/secret are independently verified.

## Primary Supabase project

The separate primary project `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`) was not modified. On 8 December the Supabase project lookup returned `ACTIVE_HEALTHY`, but database migration/table/SQL requests timed out and the issues endpoint reported the project as hibernated. Its actual migration ledger and schema therefore remain unverified. Do not infer them from staging; no primary database migration or write was performed.

## Remaining release blockers

### P0 — shared content read privacy

- The feed route's previous chronological path read all `public.posts` rows through the service-role API without an audience/visibility filter, block filter or moderation eligibility filter. The posts schema has no visibility column, and the staging schema contains no user-blocks table.
- A fail-closed source interlock `SHARED_POST_FEED_READ_RELEASE_APPROVED = false` now blocks both For You and Following reads before database access. Environment and database feature flags cannot override it. The chronological fallback remains unavailable until content policy is enforced in the same server-side query or an equivalent reviewed database primitive.
- Before approving this gate, design and verify: post audience/visibility ownership, blocked-user exclusion in both directions, deletion/moderation tombstones, author/profile visibility, private brain/media attachment authorization, stable keyset paging after filtering, and two-account tests proving no blocked/private/removed post can be read via For You, Following, Search, comments, reactions or direct links.
- Staging's `shared_posts_v1` and `following_feed_v1` database flags are false. No post rows currently exist in staging. No production or primary-project writes were made.

### P0 — identity and authorization evidence

Create two disposable accounts in the already approved staging project and run the real signup/email-confirmation, Google OAuth/PKCE, login, refresh, logout, password recovery, cross-tab switching and API account-isolation tests. Verify A cannot read/mutate/delete B's private records and vice versa. Verify recent-auth requirements for sensitive writes. There are currently zero Auth users in staging, so this gate is open.

### P0 — primary schema reconciliation

The staging schema and grants have been inspected; the primary project's database state has not. Before any primary migration, inspect its actual migration ledger, tables/columns, constraints, RLS, grants, functions, triggers, Storage buckets/policies and object counts. Never assume staging and primary match.

### P0 — backup and restore

Database backup status, Storage object coverage and successful isolated restore rehearsal are not verified. A database dump alone does not cover Storage bytes, Auth configuration, Edge Functions, secrets or deployment settings. Do not run the repository backup script against primary or restore over it as a test.

### P1 — deployment and operations

CI staging deployment was skipped. Verify frontend and API hosts, API origin, custom domains, CORS, production secrets, shared Redis, readiness checks, monitoring, incident response and rollback in a controlled environment. No production deployment is recorded.

### P1 — feature acceptance

Keep shared posts, shared comments, Stories, Following and weighted votes disabled until each is tested through the deployed API and browser with two accounts, current database grants and real Storage. Validate idempotency/retry, ownership/visibility, upload cleanup races, pagination, rate limits, privacy/export/deletion and abuse controls.

### P1 — TSRG evaluation

Keep live TSRG disabled. Its current baseline is experimental and does not yet prove globally stable ranking across cursor pages, calibrated factuality, Sybil/brigade resistance, trusted provenance, credible-minority handling or safe moderation. Do not display its score as truth confidence.

## Circle-first UI migration — 8 December 2026

- PR #22, merged at `897c2024a9e467efaab02939dc13fd519ed75c6e`, replaces the standalone Topics UI with Circles across the main navigation, Library, Search, command palette, Home feed, post cards, onboarding copy and all composer modes.
- Legacy `/topics` and `/topics/:id` links redirect to Circles. The retired Topic pages and Saved Topics component were removed.
- New post, question, note and answer composers select a Circle. Circle attribution replaces visible `#Topic` badges.
- PR #27 (merged at `fe00b7d2e5f4b6f05dd52fd287daba1109e9c9fb`) removes old sample IDs `t1`, `t2` and `t3` from the answer-to-composer path. All new post types use the neutral `general` legacy classification; existing posts and topic relationships are unchanged.
- Existing topic tables, APIs, post `topic_id` values and historical relationships remain intact as compatibility metadata. New content uses the neutral `general` legacy classification rather than being incorrectly assigned to the first former topic.
- The composer explicitly tells users that Circle delivery is paused and the selected Circle is currently only a local label. Shared-Circle feature flags remain off; no cross-account delivery is claimed or enabled.
- Pre-merge PR CI run [48018655357](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48018655357) passed lint, typecheck, unit/integration tests, dependency audit, production build, Docker smoke and Chromium/Firefox/WebKit E2E. Staging deployment was skipped.
- The post-merge default-branch CI run [48019495764](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48019495764) passed lint, typecheck, unit/integration tests, dependency audit, production build, Docker smoke and Chromium/Firefox/WebKit E2E. Deployment was skipped.

## Merge and branch disposition

- Merged PRs: #18, #19, #20, #21, #22, #24, #27, #30, #31, #32 and #33. PRs #23, #25, #26 and #28 were closed as stale, conflicted or superseded; their required release evidence or code changes are preserved in merged commits or this consolidated release record.
- Older Firebase social/weighted-voting/Stories/comment branches are divergent and conflict with the Supabase Auth-only architecture. Do not merge them wholesale.
- `main` is not the default branch and has diverged substantially. Do not merge it wholesale.
- Keep topic metadata and historical identity SQL until the primary environment has been reconciled.

## Safe completion order

1. Complete two-account Supabase Auth and API isolation tests in staging.
2. Reconcile the primary database once it is available; compare its migration ledger and object definitions with the repository and staging.
3. Verify database + Storage backup coverage and rehearse an isolated restore.
4. Confirm deployment origins, secrets, Redis, monitoring, readiness and rollback.
5. Test and enable one gated feature at a time. Keep TSRG disabled pending independent ranking, safety and fairness evaluation.

**Scope of work recorded here:** PRs #19, #20, #21, #22, #24, #27, #30, #31, #32 and #33 merged; Circle-first UI and composer migration complete with shared-Circle delivery still paused; shared feed reads hard-disabled pending privacy enforcement; migrations 0065 and 0066 applied to isolated staging only; no primary migration, account deletion, feature activation or production deployment was performed.


## Follow-up verification — 8 December 2026

### PR #31 — fail-closed shared-feed reads

- PR #31 was merged into the actual default branch on 8 December 2026 at merge commit `17041c53a2945f0203887592778654b89d503cdd`.
- Its exact-head workflow [48035271985](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48035271985) passed lint, TypeScript typecheck, unit/integration tests, dependency security audit, production build, Docker build/runtime smoke and Chromium/Firefox/WebKit browser E2E. Staging deployment was skipped.
- The route-level release interlock is in `api-server/src/routes/feed.ts`: both For You and Following return a non-cacheable `FEATURE_DISABLED` response before any service-role post/graph/reaction query. Environment and database flags cannot override the source interlock.
- Updated HTTP regression tests verify that the closed gate does not read posts, follows, linked brains, vote/repost rows or moderation aggregates; malformed query/cursor input remains rejected before the gate.
- Client feed failure and offline paths return no shared feed posts rather than rendering stale cached shared content. Local drafts remain device-local and are not converted to shared feed data.
- The post-merge default-branch workflow for `17041c53a2945f0203887592778654b89d503cdd` (run [48036150089](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48036150089)) passed lint, typecheck, unit/integration tests, dependency audit, production build/artifact upload, Docker build/runtime smoke and Chromium/Firefox/WebKit E2E. Staging deployment was skipped.

### Additional P0 content authorization findings

- **Comments:** `api-server/src/routes/comments.ts` checks the `shared_comments_v1` deployment/database gates, then the GET thread path looks up a post by ID and reads comments using the service-role client. It does not enforce the future post audience/visibility, block, or moderation rules on that parent post. The comment lifecycle SQL functions also check post existence/ownership, not whether a caller is allowed to view that post. Keep `shared_comments_v1` off until parent-post visibility and block/moderation authorization are enforced atomically for reads and writes, with two-account tests.
- **Stories:** `api-server/src/routes/stories.ts` filters Story reads to public, unexpired rows and rechecks attached Brain publicity, but does not apply blocked-author or a complete moderation eligibility filter. Keep `shared_stories_v1` off until those controls and real media-cleanup execution are verified. The staging cleanup workflow had no successful execution at the last audit; required secrets/variables could not be independently inspected.
- **Weighted reactions:** `api-server/src/routes/vote-state-v2.ts` requires a valid Supabase Auth identity, recent authentication for writes, server feature flags, and uses revisioned idempotent RPCs. The database RPC verifies that a target row exists, but does not itself prove the caller is permitted to view that post/comment under the pending visibility/block/moderation policy. Keep `weighted_votes_v2` off until target visibility is enforced in the same transaction and cross-account tests prove a user cannot vote on a private, blocked, removed or moderated target.
- These are gated release blockers, not evidence that the currently inspected staging project exposed those features: all inspected shared-content, Following, and weighted-vote feature flags remain false. Do not enable them by turning on only the environment or database flag.
- Do not enable shared posts, comments, Stories, Following, weighted reactions or live TSRG merely because CI is green. CI validates repository behavior under synthetic tests; it does not replace live Supabase schema/account/Storage/deployment acceptance.

### Branch consolidation review

- The active default branch remains `arena/7af7488e-brain-drain-redit`; `main` is not the repository default.
- `work/supabase-auth-only-2026-12-07` and `work/supabase-backend-release-fixes-2026-12-04` are behind the active default with no unique commits to merge.
- `work/supabase-auth-voting-tsrg` is heavily diverged from the active default (100 commits ahead reported and 794 behind; compare response capped at 100 commits) and includes legacy Firebase-era changes. Do not merge it wholesale. Its Supabase Auth migration and current weighted-reaction code have already been integrated through later reviewed PRs.
- `main` is also heavily diverged (10 commits ahead and 1,392 behind in the compare result) and must not be merged wholesale into the active default.
- PR #1 remains open against stale `main` and only adds a workflow that calls `./gradlew assembleDebug`. The active default contains no Gradle wrapper, Android project, Android manifest or Capacitor Android project; this PR does not currently produce an APK and is not merge-ready.
- Preserve closed/old branches for traceability. No branch deletion or wholesale merge was performed.

### Current release disposition

- PR #31 is merged, but no staging or production deployment was performed.
- No primary Supabase database migration, destructive schema operation, Auth-user deletion, feature activation or production data change was performed.
- Production readiness remains blocked by real two-account staging authorization evidence, safe parent/author visibility and block/moderation authorization across every shared-content endpoint, primary-project schema reconciliation, backup/restore rehearsal, successful Story-media cleanup execution, and deployment/operations verification.


### Further source-level interlocks and staging verification — 8 December 2026

- The follow-up hardening branch adds non-overridable source-owned release gates for shared comments, Stories, and weighted votes. The gates default to false and execute before any service-role query or RPC. Even if the environment and database feature flags are both changed to true, these API surfaces continue to return non-cacheable `FEATURE_DISABLED` responses.
- The Story cleanup worker `POST /internal/stories/cleanup` deliberately remains outside the shared-Story release gate. It still requires its separate high-entropy scheduler secret, allowing expiry/orphan-media maintenance to operate while Story publication and reads remain disabled.
- The new HTTP regression test simulates deployment/database flags enabled and verifies reads, writes, uploads and deletion requests remain disabled without calling the Supabase service-role client. Existing focused behavior tests mock the source gate open only within their test process to continue exercising the underlying RPC contracts.
- Staging project `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) is queryable. Its migration ledger's newest observed entry is `20261208082805 seed_general_legacy_topic_classification`.
- A read-only staging count query returned zero Auth users, profiles, posts, comments, Stories, Story upload-registry rows, pending Story-media cleanup jobs, and legacy Firebase-to-Supabase identity-map rows. Therefore the live two-account Auth/ownership acceptance test still cannot be claimed complete.
- All 19 inspected shared-content, Following, weighted-vote and TSRG feature flags are false. Direct public-schema usage and direct SELECT grants on posts/comments/Stories are false for both `anon` and `authenticated`; the `service_role` retains SELECT privileges, which is why API-side authorization and fail-closed release gates remain essential.
- Supabase's staging critical-issue query returned no critical findings. Its informational linter results include 33 RLS-enabled tables with no policies, three unindexed foreign keys and 46 unused-index advisories. The no-policy findings must be reviewed in the context of the API-only grants; they do not replace route-level security tests. Unused-index advisories on an empty staging dataset are not sufficient grounds for dropping indexes.
- The primary project is listed as `ACTIVE_HEALTHY` by the project inventory, but primary migration/table queries still time out and the issue checks report the project as hibernated/unavailable. Primary schema and migration ownership therefore remain unverified; do not apply/replay migrations or remove legacy identity objects until the primary database can be inspected.


### PR #33 — MindSpool public identity

- PR #33 merged into the active default branch on 8 December 2026 at `da505f5bf37dda0227daac86b21aea8580b25233`.
- Exact-head CI run [48037341337](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/48037341337) passed lint, typecheck, unit/integration tests, dependency audit, production build, Docker build/runtime smoke and Chromium/Firefox/WebKit E2E. Staging deployment was skipped.
- The change updates public app naming, Home/sign-in copy, SEO/PWA metadata, README and legal notices. The Terms of Service now correctly describes Supabase Auth as the active provider.
- Internal `brains` table/domain identifiers, API paths, UUID ownership, and local-storage contracts were intentionally preserved; no database rename or migration was performed.



### PR #35 — social-surface interlocks and personal erasure exceptions

- The PR #35 hardening patch extends the non-overridable source-owned release gates to shared post creation, shared messaging, shared Circles, Following, legacy topic discovery/follow, and shared Habit publication/discovery, in addition to the comments, Stories, and weighted-vote gates from PR #34.
- Source approvals remain `false`. Enabling only an environment variable or database feature flag cannot activate these routes. Public Habit lists/search and published-Habit detail are blocked until the shared-Habit gate is approved; private Habit detail is looked up with both the Habit ID and the verified mapped owner UUID.
- Private owner data access and user-requested relationship/content erasure remain available: read a user's private Habit list/detail, delete their private Habit, delete their own comment, delete their own Story, queue deletion of their own unpublished Story media, leave a Circle (subject to the existing steward-transfer rule), and unfollow an account. Each path retains Supabase authentication/mapped identity and an owner-scoped service-only RPC; it does not reopen shared discovery, feeds, publication, joins, follows, messages or votes.
- The Story cleanup worker remains separately guarded by its high-entropy scheduler secret and is not disabled by the shared-Story gate.
- There is no owner-delete API route for shared Posts or Messages in the current API surface. Treat these as unresolved data-erasure/product gaps: do not enable those shared features until atomic owner deletion, notification/media cleanup and retention behavior are designed and tested.
- The dedicated HTTP release-gate suite simulates environment and database flags enabled and verifies ordinary shared reads/writes return no-store `FEATURE_DISABLED` responses before database access. Separate owner-erasure tests verify only the approved owner-scoped removal RPCs run.
- None of the source gates is approved for activation by this PR. Staging still has zero Auth users and no real two-account authorization run, so synthetic CI is not evidence of real-user isolation.

