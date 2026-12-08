# Release verification — 8 December 2026

## Decision

**Repository CI is green. The application is not approved for production release yet.** The selected Supabase staging database has been inspected read-only and its missing Story-media cleanup RPC migration has been applied there only. Real account isolation, primary-project reconciliation, backup/restore, deployment and feature acceptance remain open.

This is the current release-status source of truth. Older audit documents remain for traceability; do not follow old Firebase identity/mapping instructions as active architecture.

## Repository and CI state

- Actual GitHub default branch: `arena/7af7488e-brain-drain-redit` (not `main`).
- Default-branch head before this documentation update: `fe00b7d2e5f4b6f05dd52fd287daba1109e9c9fb`.
- PRs #18, #19, #20, #21, #22, #24 and #27 are merged into the actual default branch, covering Supabase Auth-only integration, release verification, Settings/Circles discovery, Story cleanup, Circle-first navigation and the General compatibility classification.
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

- Merged PRs: #18, #19, #20, #21, #22, #24 and #27. PRs #23, #25, #26 and #28 were closed as stale, conflicted or superseded; their required release evidence or code changes are preserved in merged commits or this consolidated release record.
- Older Firebase social/weighted-voting/Stories/comment branches are divergent and conflict with the Supabase Auth-only architecture. Do not merge them wholesale.
- `main` is not the default branch and has diverged substantially. Do not merge it wholesale.
- Keep topic metadata and historical identity SQL until the primary environment has been reconciled.

## Safe completion order

1. Complete two-account Supabase Auth and API isolation tests in staging.
2. Reconcile the primary database once it is available; compare its migration ledger and object definitions with the repository and staging.
3. Verify database + Storage backup coverage and rehearse an isolated restore.
4. Confirm deployment origins, secrets, Redis, monitoring, readiness and rollback.
5. Test and enable one gated feature at a time. Keep TSRG disabled pending independent ranking, safety and fairness evaluation.

**Scope of work recorded here:** PRs #19, #20, #21, #22, #24 and #27 merged; Circle-first UI and composer migration complete with shared-Circle delivery still paused; migrations 0065 and 0066 applied to isolated staging only; no primary migration, account deletion, feature activation or production deployment was performed.
