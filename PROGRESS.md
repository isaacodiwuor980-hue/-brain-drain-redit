# MindSpool Engineering Progress

This checklist records verified repository work and remaining acceptance gates. A checked item means the change is present and its stated verification was completed; it does not imply that a separate connected-service or deployment gate has passed.

## Brain persistence save isolation — local hardening

- [x] Deep, detached Brain/Node snapshots now cover nested mutable fields and transaction preparation; guarded single, batch, and branch saves use the same freeze policy, and confirmed cloud saves update only the ownership-checked revision cursor.
  - Focused regression suite: **8 files / 73 tests passed**. Full unit suite: **555 files / 2,985 tests passed**.
  - `npm run lint` (including TypeScript), `npm run security:audit` (**0 vulnerabilities**), `npm run build`, and `npm run budget` passed.
  - Chromium E2E was attempted: **2 request-only tests passed**; **12 browser tests could not launch** because the sandbox lacks the Playwright Chromium executable. No connected Supabase/Vercel writes, migrations, feature activation, deployment, or production acceptance were performed.

## Branch QA & Remediation Follow-up — `arena/6d15e837-brain-drain-redit` (25 December 2026)

Fast-forwarded `arena/6d15e837-brain-drain-redit` onto `origin/main` (`5413857`, PR #157, CI `51848673551`), preserving `main`'s fixes and triple-gated `CONTENT_RELEASE_GATES` / `CIRCLE_RELEASE_GATES` invariants.

- [x] **Dark-gated Mutual Matching Phases 1–3 + explicit opt-in consent (`supabase/migrations/20261218{12,13,14,15}0000_mutual_match_*.sql`, `api-server/src/routes/matches.ts`, `api-server/src/lib/stylometry.ts`, `lib/mutual-match/*`, `hooks/use-matches.ts`, `feed/DailyTopMatches.tsx`, `profile/{TagInput,EditProfileModal}.tsx`, `pages/{HomeFeed,SettingsPage}.tsx`, `worker/index.ts`, `wrangler.jsonc`, `netlify/functions/api.mts`, `scripts/test/mutual-match-handshake-postgres.ts`, `tests/e2e/mutual-match.spec.ts`)**:
  - Integrated PR #147's Mutual Matching stack behind all four default-off gates (`CONTENT_RELEASE_GATES.mutualMatch=false`, `SUPABASE_MUTUAL_MATCH_ENABLED=false`, DB `mutual_match_v1=false`, `VITE_ENABLE_MUTUAL_MATCH=false`) while preserving `main`'s `20261218150000_mutual_match_explicit_opt_in_v1.sql` consent requirement (`mutual_match_opt_in`, `set_mutual_match_opt_in_v1`, `403 MATCHING_CONSENT_REQUIRED`), `me.ts` `isSafeHttpUrl` check, and `SettingsPage.tsx` opt-in controls.
  - Updated `api-server/src/lib/stylometry.test.ts` (`11/11`), `api-server/src/routes/matches.http.test.ts` (`37/37` incl. `403 MATCHING_CONSENT_REQUIRED`), `lib/mutual-match-handshakes.migration.test.ts` (`15/15`), `lib/mutual-match-migration-sequence.test.ts` (`6/6` steps `1→2→3→4`), `scripts/migration-provenance-audit.test.ts` (`3/3` for `98` active migrations), `scripts/test/mutual-match-handshake-postgres.ts` (PG 17 CI check updated for `20261218150000` + `set_mutual_match_opt_in_v1`), and `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-22.md`.
- [x] **Ported `localOnly` link/share guard, finished `safeStorage` migration, and completed gated Circle parity controls (`feed/PostCard.tsx`, `auth/AuthContext.tsx`, `hooks/use-mission-reminders.ts`, `RuntimeEngine.tsx`, `lib/{cold-start-content,hive-mind}.ts`, `hooks/use-circle-parity.ts`, `community/CircleParityPanels.tsx`)**:
  - Restored `if (post.localOnly)` fail-closed link-copy and native-share guards in `feed/PostCard.tsx` (`feed/post-share-safety.test.ts`).
  - Migrated remaining browser storage reads/writes in `auth/AuthContext.tsx`, `hooks/use-mission-reminders.ts`, `RuntimeEngine.tsx`, `lib/cold-start-content.ts`, and `lib/hive-mind.ts` onto `safeStorage`.
  - Wired remaining `lib/api/circle-parity.ts` mutations (`registerMedia`, `submitReport`, `issueEnforcement`, `revokeEnforcement`, `submitEnforcementAppeal`, `resolveEnforcementAppeal`, `saveAdminAssistRule`, `joinChannel`, `postChannelMessage`) into `hooks/use-circle-parity.ts` and exposed gated Admin Assist save, member enforcement/revocation/appeal, and sub-channel join/post UI in `community/CircleParityPanels.tsx` (`community/CircleParityPanels.test.tsx`).

- [x] **Cross-PR security, resilience & Circle UI re-entrancy hardening (`api-server/src/lib/{supabase,rate-limit,latency-metrics,tsrg-snapshot-store}.ts`, `api-server/src/routes/feed-snapshots.ts`, `lib/{sanitize-html,brain-validator,branch-merge,comment-tree,offline-sync,post-votes,safe-href,source-links,room-logic}.ts`, `scripts/prepare-cloudflare-assets.mjs`, `community/{CircleParityPanels,CircleOverflowMenu}.tsx`, `pages/CirclePage.tsx`)**:
  - Added fail-closed `appendRequiredMatchParams` guards refusing unfiltered PostgREST `UPDATE`/`DELETE`/`DELETE-NOT-IN` mutations plus backslash+quote escaping in `deleteNotIn` (`supabase.update-matching.test.ts`).
  - Added `MAX_IN_MEMORY_BUCKETS` (`50_000`) pruning/eviction in `createInMemoryLimiter` (`rate-limit.test.ts`), module-level `LONG_HEX_SEGMENT_RE` normalization in `routeLabel` (`latency-metrics.test.ts`), and `afterPosition`/expired-snapshot enforcement in `tsrg-snapshot-store.ts` and `feed-snapshots.ts` while retaining `.strict()` response schemas (`tsrg-snapshot-store.test.ts`, `feed-snapshots.http.test.ts`).
  - Converted `sanitizeHtml` and `validateBrain` traversal from recursive to iterative so deep HTML/Brain graphs cannot overflow the JS stack, added `cite`/backslash/control-char hardening in `safeUrl` (`sanitize-html.test.ts`, `brain-validator.test.ts`), hardened `branch-merge`, `comment-tree`, `offline-sync`, `post-votes`, `safe-href`, `source-links`, and `room-logic` (`branch-merge.test.ts`, `comment-tree.test.ts`, `offline-sync.test.ts`, `post-votes.test.ts`, `safe-href.test.ts`, `source-links.test.ts`, `room-logic.test.ts`).
  - Added `assertSafeAssetTree` and `lstat(distDir)` symlink/private-file validation to `scripts/prepare-cloudflare-assets.mjs` while keeping `CSP_FRAME_ANCESTORS` and SPA `no-store` headers (`tests/cloudflare-assets.test.ts`), and added in-flight busy/`aria-busy` guards to `CircleParityPanels`, `CircleOverflowMenu`, and `CirclePage` role/stewardship actions (`CircleParityPanels.test.tsx`, `circle-overflow-menu.test.tsx`). Verified full `npm run lint`, `npm run typecheck`, `npm run build`, `npm run budget`, `npm run security:audit`, `npm run audit:migration-provenance`, `npm run audit:rpc-contract`, and `npm test` (`540/540` test files, `2,766/2,766` tests).
- [x] **Follow-up security & lifecycle completeness fixes (`supabase/proposals/{0041,0045,0048}*.sql`, `api-server/src/routes/{live-rooms,account-lifecycle}.ts`)**:
  - Bound all three `0045` live-room RPCs (`join_circle_live_room_v1`, `set_live_room_recording_consent_v1`, `start_circle_live_room_recording_v1`) to `:id` (`p_community_id`) and active unended rooms (`ended_at IS NULL`), replaced `host_user_id <> p_actor_id` with `IS DISTINCT FROM` (closing a `NULL` host privilege bypass after `ON DELETE SET NULL`), and wired `p_community_id: circleId.data` in `live-rooms.ts` + PGlite/HTTP tests (`live-rooms.http.test.ts`, `blocked-proposals-i-o.migration.test.ts`).
  - Added active Circle membership check on `0041` `set_post_field_audience_v1(..., 'circle_members', ...)` and bilateral `user_blocks` revocation inside `can_view_post_field_v1`.
  - Expanded `0048` (`export_own_account_v1` / `erase_own_account_v1`) and `account-lifecycle.ts` (`purgeOwnedStorageObjects`) to clean up deterministic `profile-media` `{ownerId}/profile/{avatar,cover}` objects, `story_media_upload_registry` keys, `story_views`, `personality_progress`, Circle preferences/memberships/live-room participants, mentorships, phone verifications, XP events, Brain grants/branches/sync state, and catch Storage/Auth network throws into deterministic `503 ACCOUNT_ERASURE_INCOMPLETE` (`account-lifecycle.{migration,http}.test.ts`).
- [x] **Response cache safety, rate-limit hardening & centralized post-access/mod guards (`api-server/src/app.ts`, `api-server/src/middleware/auth.ts`, `api-server/src/routes/personality.ts`, `api-server/src/routes/saved-posts.ts`, `api-server/src/routes/post-removal.ts`)**: Applied `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, and `Vary: Authorization, Cookie` before body parsing and across JSON error/auth responses (`app.cache-safety.http.test.ts` 11/11); widened `authLimiter` onto `/api/me/blocks`, `/api/me/export`, `/api/saved-posts`, `/api/moderation`, and `DELETE /api/me`; cleared `Vary: Authorization` leakage on `/api/personality/questions`; enforced triple-gate + `requireMappedIdentity` + `authorizePostAccess` on `/api/saved-posts` (`saved-posts.http.test.ts` 10/10); and enforced `config.features.postModerationEnabled` + `requireMappedIdentity` on `POST /api/posts/:id/remove` (`post-removal.http.test.ts` 9/9).
- [x] **`AUTHZ-04` Bilateral user blocks contract (`supabase/proposals/0047_user_blocks_api_v1.sql`, `api-server/src/routes/blocks.ts`, `lib/api/blocks.ts`, `scripts/acceptance-two-account.ts`)**: Added proposal SQL (`list_user_blocks_v1`, `set_user_block_v1`, `user_blocks_v1` flag seeded `false`), triple-gated Express router (`GET/POST /api/me/blocks`, `DELETE /api/me/blocks/:userId`, returning outbound blocks only and excluding inbound blocker IDs), fail-closed client adapter (`lib/api/blocks.ts`), PGlite migration tests (`blocks.migration.test.ts` 3/3), HTTP tests (`blocks.http.test.ts` 3/3), and extended `AUTHZ-04` in `scripts/acceptance-two-account.ts`.
- [x] **Account export & idempotent erasure (`W5`, `supabase/proposals/0048_account_export_and_erasure_v1.sql`, `api-server/src/routes/account-lifecycle.ts`)**: Added `export_own_account_v1` (owner-scoped rows + outbound blocks only, excluding inbound blocks), idempotent `erase_own_account_v1` + `account_erasure_receipts_v1`, and triple-gated Express routes `GET /api/me/export` and `DELETE /api/me` (`requireRecentAuthentication`, explicit `"DELETE MY ACCOUNT"` phrase + UUID `requestId`, Storage bucket prefix cleanup + Supabase Auth admin delete failing closed with `503 ACCOUNT_ERASURE_INCOMPLETE`), verified by `account-lifecycle.migration.test.ts` (2/2) and `account-lifecycle.http.test.ts` (3/3).
- [x] **Proposal SQL bugfix & triple-gated active-proposal Express endpoints (`supabase/proposals/0041_per_field_post_audience_v1.sql`, `api-server/src/routes/post-field-audience.ts`, `api-server/src/routes/circle-notifications.ts`, `api-server/src/routes/live-rooms.ts`, `api-server/src/routes/index.ts`)**: Fixed `0041` (`user_follows.followed_id` -> canonical `following_id`, verified in `blocked-proposals-i-o.migration.test.ts` 7/7); added triple-gated Express routes & HTTP unit tests for `0041` (`PUT /api/posts/:id/field-audience`), `0043` (`PUT /api/communities/:id/notifications/preferences` using `requireSharedCircles`), and `0045` (`join`/`recording-consent`/`recording/start` with `requireRecentAuthentication`); kept `0042` (SMS OTP provider pending), `0044` (disabled leaderboard), and duplicate `0046` (served by `brain-collaboration.ts`) inert and synchronized all env flags across `config.ts`, `content-release-gates.ts`, `worker/index.ts`, `wrangler.jsonc`, `netlify/functions/api.mts`, `.env.example`, and `index.release-gates*.http.test.ts` (`false`-locked).
- [x] **TSRG P1 modules & pre-registered cold-start suite (`lib/tsrg/{exposure-fairness-v1,rising-velocity-v1,snapshot-feed-adapter}.ts`, `lib/tsrg/cold-start-comparison.test.ts`)**: Implemented deduplicated rendered-impression fairness accounting honoring tracking opt-outs (`exposure-fairness-v1.test.ts` 3/3), bounded unique-actor rising velocity defeating single-author bursts (`rising-velocity-v1.test.ts` 2/2), fail-closed `SnapshotFeedPagePayload` -> `CloudPost` hydration stripping unsafe URLs & internal bucket metadata (`snapshot-feed-adapter.test.ts` 1/1), and the pre-registered cold-start `wilsonAdjustedShare` vs `lowerBound` symmetry comparison (`cold-start-comparison.test.ts` 2/2).
- [x] **Static API-to-SQL RPC contract gate (`scripts/verify-api-rpc-contract.mjs`, `scripts/verify-api-rpc-contract.test.ts`, `docs/SCHEMA_RPC_CONTRACT_MATRIX_2026-12-22.md`, `package.json`, `.github/workflows/ci.yml`)**: Wired `npm run audit:rpc-contract` into package scripts, Vitest, and CI `quality` job.
- [x] **TSRG & shared feed pre-ranking central authorization + personalization opt-out (`api-server/src/routes/feed.ts`, `api-server/src/routes/feed.tsrg-page.contract.test.ts`, `api-server/src/routes/feed.authorization.contract.test.ts`)**: Replaced raw `posts` reads in live `fetchTsrgFeedPage` and `fetchAuthorizedForYouPage` (`offset = 0` / cursor) with central PostgreSQL `get_tsrg_feed_candidates_v1` (`private.can_view_post_v1`: visibility, active/non-banned/non-anon standing, `post_moderation_state`, active Circle membership, bidirectional `user_blocks`) strictly BEFORE `post_flag_state`/`reactions`/ranking; added `feed_personalization_preferences` opt-out enforcement before reading `topic_followers` (and `offset > 0` cursor guard on `fetchTsrgFeedPage`); hardened `fetchAuthorizedFollowingPage` and `offset > 0` `fetchAuthorizedForYouPage` with `visibility` filters, `filterBlockedAuthorRows`, `post_moderation_state = 'visible'`, and `authorizePostAccess` for Circle posts, keeping unmounted `followingV2HandlerForTests` contract-compatible and all default-off release interlocks strictly `false`.
- [x] **Cloudflare Worker / Netlify runtime env parity, OWASP `CANONICAL_ORIGIN`, and `_headers` SPA no-store caching (`worker/index.ts`, `wrangler.jsonc`, `netlify/functions/api.mts`, `scripts/prepare-cloudflare-assets.mjs`, `worker/index.test.ts`, `tests/cloudflare-assets.test.ts`)**: Added `CIRCLE_INVITATION_TOKEN_SECRET`, `CANONICAL_ORIGIN`, `SENTRY_DSN`/`SENTRY_RELEASE`, and all 5 `SUPABASE_SHARED_CIRCLE_*_ENABLED` keys to `WORKER_ENV_KEYS`, `netlify/functions/api.mts`, and `wrangler.jsonc` (`"false"` / `"https://mindspool.app"`), hardened Worker SSR `/sitemap.xml`, `/llms.txt`, and `/data-quality` against Host-header poisoning via `safeRequestOrigin` + `CANONICAL_ORIGIN`, and added `Cache-Control: no-cache, no-store, must-revalidate` under `/*` (overridden to `immutable` for `/assets/*`) so Cloudflare SPA fallback routes never cache stale HTML.
- [x] **Two-account acceptance strict-schema alignment (`scripts/acceptance-two-account.ts`, `tests/acceptance-suite-fail-loud.test.ts`)**: Updated `createPost` (`id`, `topicId`, `content`, `audience`, `circleId`, `postType`) and `AUTHZ-06` comment creation (`id`, `parentId: null`, `content`) to match `CreatePostSchema.strict()` and `CreateCommentSchema.strict()`, with drift assertions pinned in `tests/acceptance-suite-fail-loud.test.ts`.
- [x] **Expert Interview file intake & Refine replay UI (`lib/expert/interview-flow.ts`, `ExpertInterviewSidebar.tsx`, `lib/expert/interview-flow.test.ts`, `ExpertInterviewSidebar.test.tsx`)**: Wired `ingestExpertTranscriptFile` (`addTranscriptFile` supporting `.txt`/`.md`/`.markdown`/`.json` via `data-testid="input-transcript-file"`), sequential `appendParsedSnippets` ID deduplication, monotonic `replaySeqRef`, and Refine-mode replay-case validation (`data-testid="replay-validation-panel"`), keeping `lib/expert/boundary.test.ts` passing (`ALLOWED_IMPORTERS = ["ExpertInterviewSidebar.tsx", "Dashboard.tsx"]`).
- [x] **Local Session Room honesty & multi-participant recording consent (`runtime/RealtimeSessionView.tsx`, `runtime/realtime-session-view.interaction.test.tsx`)**: Replaced the `"Live Broadcast"` badge with `"Local Session Room (no realtime server)"`, gated multi-participant (`participants.length > 1`) local `MediaRecorder` capture behind `data-testid="record-consent-banner"` (`role="alertdialog"`, `confirm-record-consent`, `cancel-record-consent`) plus `sendChat` announcement, and verified consent block, cancel, confirm, and chat notice via interaction tests.
- [x] **Browser E2E Settings persistence & Saved/Search coverage (`tests/e2e/routes.spec.ts`)**: Added Playwright assertions for `/settings` `#a11y-reduce-motion` reload persistence (`<html data-reduce-motion="on">`) and read-only `#developer` diagnostics (`"Local-only offline build"`, `"All frozen (false)"`), `/saved` tabs (`Saved items`, `Collections`), and `/search?q=` URL query sync.
- [x] **Live read-only Supabase & GitHub re-verification (25 December 2026)**: Re-verified Primary (`reemwkxwtchqsjjmtjuh`, Postgres `17.12.0.002`, `ACTIVE_HEALTHY`, all 8 health services healthy, `37` migrations matching audit ledger, `27` `server_feature_flags` `0` enabled, `2` `auth.users`, `0` `storage.objects`, `0` direct browser table grants, `mailer_autoconfirm: true`, `password_hibp_enabled: false`, `site_url: "http://localhost:3000"`, dev branch `ab279bd1-fc88-4332-97f4-763ae6b7a314` `MIGRATIONS_FAILED`) and Staging (`gscuwaoyipuujkbvdefr`, Postgres `17.12.0.002`, `ACTIVE_HEALTHY`, all 8 health services healthy, `83` migrations matching audit ledger, `27` `server_feature_flags` `0` enabled, `0` `auth.users`, `0` `storage.objects`, `0` direct browser table grants, `mailer_autoconfirm: false`, `password_hibp_enabled: false`, `site_url: "http://localhost:3000"`). Re-verified GitHub `default_branch: "main"`, `public: true`, `main` `protected: false`.
- [x] **Two-account acceptance harness & central release-gate override hardening (`scripts/acceptance-two-account.ts`, `tests/acceptance-suite-fail-loud.test.ts`, `api-server/src/routes/index.release-gates-override.http.test.ts`)**: Repaired `AUTHZ-03` to hit the real mounted `POST /api/moderation/posts/:postId/decision` route (instead of non-existent `/approve`), aligned `AUTHZ-02`/`AUTHZ-07` with `/api/feed` and `POST /api/posts/:id/remove`, stopped passing `""` to `isFeatureDisabled(...)` across `AUTHZ-03`/`04`/`06`/`09` so closed interlocks report `BLOCKED` instead of false `FAIL`, expanded `AUTHZ-05`/`08`/`09` across Circle parity routes, `/api/brains/shared`, and `/api/saved-posts`, added a route-path drift test in `tests/acceptance-suite-fail-loud.test.ts`, and expanded `index.release-gates-override.http.test.ts` across `POST /posts/:id/remove` and all 18 Circle parity endpoints (`0` DB calls when env + DB flags are mocked `true`).
- [x] **Merged PR #155 follow-up baseline (`main`):** Preserved three-way local Brain branch compare & merge (`lib/brain-branch-merge.ts`, `BranchManagerSidebar.tsx`), read-only `DiagnosticsCard` (`ui/diagnostics-card.tsx`), practice scenario edit/delete & day-boundary persistence (`lib/practice-scenario.ts`, `feed/DailyChallengesSection.tsx`), and local import-race / final-ownership hardening (`ImportModal.tsx`, `NodeEditor.tsx`, `pages/LibraryPage.tsx`, `runtime/BrainChatRuntime.tsx`).

## Latest verified historical checkpoint — 18 December 2026

This section supersedes earlier dated status statements below where branch, database, or hosting state has since changed. Historical entries remain for traceability.

### Repository and CI

- [x] GitHub default branch and integration target are both `main`; current merge commit is `9aa260fa16d0592a36c4b699f664b4681df82337`.
- [x] Merge PR #117, `fix: make local messaging reliable`, into `main`. It refreshes local IndexedDB-backed message history after writes, preserves stable IDs for uncertain retries, prevents duplicate in-flight sends/conversation creation, enforces the message length contract, disables unsupported base64 photo attachments, and safely renders legacy data-URI messages.
- [x] Exact PR-head CI run [50280261178](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50280261178) passed quality/lint/typecheck/tests/audit/build, PostgreSQL 17 TSRG snapshot concurrency, PostgreSQL 17 binary comment-vote concurrency, encrypted disposable PostgreSQL backup/restore, Docker runtime smoke and Chromium/Firefox/WebKit E2E.
- [x] Post-merge `main` CI run [50281292375](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/50281292375) passed all six jobs: quality/build, browser E2E, Docker runtime, PostgreSQL 17 TSRG snapshot concurrency, PostgreSQL 17 comment-vote concurrency and encrypted disposable backup/restore.
- [ ] Protect `main` with required status checks; the branch is currently not protected.

### Connected Supabase state — read-only verification

- [x] Primary `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`) and staging `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) both report `ACTIVE_HEALTHY`.
- [x] Primary and staging Supabase projects both report `ACTIVE_HEALTHY`. The primary project's separate Supabase development branch `main` still reports `MIGRATIONS_FAILED`; a non-destructive rebase attempt did not clear the status. No reset was attempted because Supabase warns it can discard untracked schema/data.
- [x] Primary has 37 recorded migrations; staging has 83. They remain materially divergent and staging must not be copied wholesale into primary.
- [x] Compare repository migration filenames with both live ledgers. Several logical migrations are recorded under different versions: for example, the source Brain snapshot/collaboration migration is `20261213130000`, while primary records `20261215123049` and staging `20261215122521`; the API-only access reassertion source is `20261214080000`, while primary records `20261215121903` and staging `20261215121625`; the private TSRG snapshot source is `20261213170000`, while staging records `20261215134827`; and the post-only weighted-vote source `20261215120000` is recorded on staging as `20261215135240` but is absent from primary. Matching migration names do not prove byte-for-byte SQL equivalence. Do not replay, rename, mark applied or repair migration history by guessing.
- [x] Primary lacks `posts.visibility`, `posts.community_id`, `reactions.tier`, `reactions.reaction_tier_source`, `post_flag_state`, `post_moderation_state`, `user_blocks`, TSRG snapshot/evidence tables, `tiered_post_votes`, and `community_members.membership_status`. Staging contains these newer structures, but this does not establish migration safety or feature readiness.
- [x] Both projects have 27 server feature-flag rows and zero enabled values. Source-owned release gates for shared posts, comments, messaging, Stories, Circles, Following, weighted votes, Brain snapshot/collaboration and TSRG remain false.
- [x] Read-only privilege check: zero direct `anon`/`authenticated` public table-grant rows and zero public tables without RLS on either project.
- [ ] Resolve `supabase_admin` default-ACL ownership: its public-table defaults still grant `anon` and `authenticated`. The current SQL session is non-superuser `postgres` and is not a member of `supabase_admin`; an authorized owner/operator must remove and verify these defaults.
- [ ] Enable leaked-password protection in the primary Supabase Auth settings and re-run the security advisor. The connected toolset has no Auth configuration setter.
- [ ] Complete a primary-derived encrypted recovery rehearsal covering database, Auth configuration/users and Storage bytes. The CI backup/restore job is disposable PostgreSQL only.
- [ ] Complete real signed-JWT two-account authorization tests. Staging currently has zero Auth users; do not use the two existing primary Auth accounts as test fixtures.

### Stories, Circles and Real Human Coordination

- [x] Both projects have a private `stories-media` bucket capped at 10 MiB with the reviewed media MIME allowlist; both have a public `profile-media` bucket capped at 2 MiB.
- [x] Aggregate-only verification found zero Story rows, zero Story media objects, zero upload-registry entries, zero cleanup jobs and zero Brain collaboration grants on both projects.
- [ ] Exercise a real Storage upload, signed read, owner-only delete, expiry cleanup and two-account object-isolation path in staging after test identities and API runtime are available.
- [ ] Verify real owner/expert Supabase Auth sessions for Brain library grants, scoped reads, commit/review/merge, revocation and stale-head conflict recovery before enabling collaboration.
- [ ] Reconcile Circle membership and visibility schemas before discovery, joining or Circle feed reads are enabled.

### TSRG and voting

- [x] Preserve the source-level fail-closed shared-feed and live-TSRG interlocks; no server flag can override them.
- [x] Keep post commitment tiers distinct from binary comment votes; the same-side/cross-side comment-cohort prototype remains offline-only.
- [ ] Resolve the weighted-agreement cold-start discontinuity only through a controlled, consistently parameterized offline comparison and independently reviewed outcome labels. Do not choose an uncalibrated prior or alter live weights by guesswork.
- [ ] Complete provenance-backed domain outcomes, exposure-qualified fairness, measured velocity, eligibility, cursor/page adapter and privacy/opt-out inputs before wiring the 70/15/10/5 allocator to HomeFeed.
- [ ] Reconcile primary schema and run real viewer-bound snapshot authorization/revocation tests before any TSRG source gate or flag is enabled.

### Netlify and production operations

- [x] The existing Netlify `mindspool` site is present; the latest inspection found zero deploys, zero site variables and zero team variables. SSO is required for all deploy contexts.
- [x] CI validates the Netlify static artifact and bundles the Express API Function, but this is not a live deploy or live readiness test.
- [ ] Configure reviewed browser variables and server-only `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, and other required Function secrets in Netlify. Do not put privileged secrets in `VITE_` variables or GitHub source.
- [ ] Verify the shared Redis endpoint, Function `/api/healthz` and `/api/ready`, authentication, rate limiting, same-origin routing, SSO preview access, monitoring and rollback on a deploy preview. Production deployment remains deferred.

**Release decision:** repository CI and the local messaging repair are verified; MindSpool is not production-ready. Keep shared feed, live TSRG, weighted voting, shared Stories, Circles and Brain collaboration disabled until their individual schema, authorization, storage, recovery and real-browser acceptance gates pass.

## Repository and workflow baseline

- [x] Historical early-audit baseline: GitHub initially reported an Arena branch as the repository default. On 18 December 2026 `main` became the GitHub default and integration target; the connected GitHub tooling could merge code but could not edit repository settings. Do not merge the legacy Firebase/Mind runtime back into the active product.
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

- [x] PR #47 adds the deterministic 70/15/10/5 TSRG allocation primitive and unit tests; exact-head lint/typecheck/tests/audit/build, Docker smoke and browser E2E passed. The allocator is a pure primitive and is not yet wired to the live feed.
- [x] PR #48 fixes privacy opt-out behavior when the optional personalization schema is absent; exact-head lint/typecheck/tests/audit/build, Docker smoke and browser E2E passed.
- [x] PR #46 hardens the primary/staging Supabase security surface and records schema reconciliation; exact-head quality, Docker and browser E2E checks passed. Supabase Preview was skipped.
- [x] PR #49 adds legacy-schema-compatible Circle ownership transfer and membership exit; exact-head quality, Docker and browser E2E checks passed. Supabase Preview was skipped.
- [x] PR #39's voting/TSRG work is included in PR #52: post-only weighted-vote API contract, separately gated binary comment-vote API and disabled UI, PostgreSQL 17 concurrency test, SQL proposals, offline comment-cohort aggregation and offline human-contribution scoring. PR #39 exact-head lint/typecheck/tests/audit/build, Docker smoke, browser E2E and PostgreSQL 17 concurrency checks passed; staging deployment was skipped. None of the proposal SQL has been applied to connected databases.
- [x] PR #51's owner-controlled Brain collaboration v1 is included in PR #52: per-Brain grants, scoped access, revocation, durable branches/commits/change requests, review and owner-only merge. PR #51 exact-head quality, Docker and browser E2E checks passed; staging deployment was skipped. Its migration was tested in rollback transactions only and has not been applied to connected databases.
- [x] PR #52 merged the Supabase-first application tree, PR #39 voting/TSRG work, PR #46/#49 remediations and PR #51 Brain collaboration into `main` as `48cb58b02103be9601d271ef246f3e28c4df8572`. Exact-head PR CI run #3509 passed quality, browser E2E, PostgreSQL voting concurrency, encrypted disposable PostgreSQL backup/restore and Docker smoke. Supabase Preview/staging deployment was skipped; connected-service gates remain separate.
- [x] Verified `main` at merge commit `48cb58b02103be9601d271ef246f3e28c4df8572`. The GitHub repository default-branch setting still points to `arena/7af7488e-brain-drain-redit`; the connected GitHub tool cannot change repository settings.


## Deep TSRG v2 follow-up (merged PR #54)

- [x] Add a forward-only migration proposal that defaults existing and new posts to `private`, requires Circle association consistency, creates two-way block edges, and seeds all posts as pending moderation. Not applied to either connected Supabase project.
- [x] Add one private `can_view_post_v1` authorization predicate shared by the service-role candidate RPC and every snapshot-page read. It checks author/viewer Auth standing, audience, current Circle membership, two-way blocks and moderation state before ranking/serving.
- [x] Add atomic, idempotent snapshot creation and bounded page reads that re-check current access; revocations are skipped without revealing IDs or counts. Add HMAC cursors bound to viewer, snapshot, position and expiry.
- [x] Add whole-snapshot 70/15/10/5 quota allocation, deterministic underfill redistribution and duplicate suppression; no unsupported Rising/Fairness exposure signals are fabricated.
- [x] Add append-only, source-versioned domain evidence events and a private derived view. Brier calibration is null until 20 resolved predictions; verified, contested, debunked and honest-error outcomes remain separate. These metrics do not yet affect ranking.
- [x] Add pure and PostgreSQL migration-chain tests for private defaults, authorization, snapshot replay/revocation, evidence calibration, least-privilege grants and RLS. Exact-head PR CI run #3679 passed all 308 test files, lint (zero errors, one warning), TypeScript, zero-vulnerability audit, production build, Netlify artifact upload, Docker runtime smoke, encrypted disposable PostgreSQL backup/restore, Chromium/Firefox/WebKit E2E and PostgreSQL 17 voting concurrency.
- [x] Add explicit Private/Public/Circle composer selection, private default for legacy/offline posts, Circle association validation and a service-role-only idempotent post writer. New posts remain pending moderation; live publishing is not enabled.
- [ ] Integrate the snapshot store into the `/feed` request path and build measured Top/Rising/Fairness/Discovery candidate pools before enabling the feed.
- [x] Run synthetic two-account SQL authorization acceptance in rollback transactions on both connected Supabase projects: private/public/Circle, pending moderation, guest access, Circle membership revocation in an existing snapshot, both block directions, banned/deleted accounts, candidate filtering and snapshot revalidation all passed. No users/schema/migration rows were retained.
- [ ] Run real signed-JWT/PostgREST two-account acceptance; apply the migration only after primary/staging ledger reconciliation and a real connected primary backup/isolated restore.
- [x] Add a source-gated moderator decision API and append-only audit RPC proposal with recent-auth, verified-admin allow-list, server-derived actor UUID, idempotency and PostgreSQL tests (PR #71). Live moderator UI/role provisioning, connected migration, operational acceptance and two-account verification remain open; all new-post visibility gates stay closed.
- [x] Add bounded snapshot cleanup/retention through an indexed, service-role-only cleanup RPC and opportunistic post-insert trigger (PR #56; migration is not applied).
- [x] Add adversarial PostgreSQL 17 snapshot create/read, viewer-isolation, permission-revocation and cleanup-concurrency tests (PR #67); extend them with moderation decision/audit and idempotency-lookup cases (PR #71 and PR #74). The live connected projects remain unmodified.
- [ ] Build independent exposure telemetry before claiming the 10% Fairness pool is functional; build a measured velocity source before claiming Rising is functional.
- [ ] Keep shared feed, live TSRG, audience selection, Circle publishing and reputation-based ranking disabled until all connected-service and deployment gates pass.

## Connected Supabase work verified on 13 December 2026

- [x] Applied the six forward-only primary security remediation migrations to primary and staging: revoke legacy SECURITY DEFINER execution, move policy helpers to the private schema, move `pg_trgm` to extensions, restrict direct content-table access, disable the obsolete identity provisioner, and create default-off server feature flags.
- [x] Applied Circle membership-exit compatibility to primary and staging. Primary uses legacy owner/admin/moderator/member roles; staging preserves its existing steward/contributor implementation. Synthetic transfer/leave tests ran inside transactions and rolled back. RPC execution is service-role-only.
- [x] Revoked stale anon/authenticated DML grants on primary `app_admins` (RLS had no policies); preserved existing service-role access and verified effective privileges. The same migration is idempotent on staging, where the table is absent.
- [x] Optimized 31 primary RLS policies by wrapping direct stable `auth.uid()` calls in scalar subqueries; exact migration was first rehearsed in a rollback transaction. Direct-call count is now zero on primary and staging.
- [x] Added leading-column indexes for missing foreign keys on both schema variants. The migration checks for an existing valid leading-column index before creating one; advisor now reports zero unindexed foreign keys on both projects.
- [x] Confirmed 26 server feature flags are present and disabled. Source-owned gates remain non-overridable.
- [x] Security advisor returned zero critical findings after remediation. Performance advisor now reports zero warnings on staging; primary retains 9 multiple-permissive-policy warnings requiring semantic consolidation review. Unused indexes are not removed without representative workload evidence. Leaked-password protection remains a Dashboard-level Auth setting requiring owner action.
- [x] Add source-only snapshot-page authorization for current audience, bilateral blocks, Circle membership and moderation state, plus a gated moderator decision/audit API (PRs #67, #71 and #74). [ ] Apply only after reconciliation and prove the controls across every legacy content route with real two-account Supabase Auth/PostgREST tests; source/CI checks are not live authorization proof.

## Connected Supabase and authorization — release blockers

- [x] Re-establish supported primary-project database access on 13 December after earlier catalog timeouts. Primary and staging table inventories, migration records, function privileges and security findings were inspected. Continue the full ordered migration/function/policy reconciliation below; do not infer staging parity from table names alone.
- [x] Read-only staging inventory: 58 public tables and 65 applied migration names, all matching repository migration names after stripping numeric prefixes. Migration ledger version/order still differs and requires ordered reconciliation; primary was separately inspected on 13 December and is not schema-equivalent to staging.
- [x] Read-only primary/staging security inventory: the legacy primary schema and newer staging schema differ. Content visibility, post-to-Circle association, bilateral blocks and moderation authorization are not yet complete. Service-role access bypasses RLS; all shared content routes remain source-gated until a centralized authorization boundary is implemented.
- [x] Read-only staging voting inventory: weighted vote read/write RPCs are `SECURITY DEFINER`, fixed search path and service-role-only, but accept both `post` and `comment` targets. Binary comment vote RPCs are absent. PR #39 supplies a post-only weighted proposal and separate binary comment-vote proposal; neither has been deployed.
- [ ] Reconcile primary and staging table definitions, constraints, indexes, triggers, RLS policies, effective grants, RPC bodies, function owners/search paths and every privileged writer against repository source. The 15 Dec catalog comparison now records 4 primary-only tables, 24 staging-only tables and 14 shared tables with column/type drift; it does not yet compare every policy/index/function/grant definition.
- [ ] Establish an encrypted primary backup and restore it into an isolated PostgreSQL 17 environment. Verify representative data, migration history, grants, functions and rollback/recovery procedures.
- [ ] Design and implement one centralized content-authorization boundary for service-role routes and privileged RPCs. It must enforce visibility/audience, Circle membership, bilateral blocks, account restrictions, moderation/deletion state and parent visibility before reads, writes, ranking and idempotency receipt replay.
- [x] Add source-only proposals for post audience/visibility, bilateral blocks, moderation state and an append-only moderation decision log, tested in disposable PostgreSQL 17 (PRs #67 and #71). [ ] Verify the final post-to-Circle association and report/decision data structures against the reconciled canonical schema, then apply only through a separately approved forward migration.
- [ ] Reconcile deployed weighted-reaction RPCs to the reviewed post-only contract. Preserve historical records; weighted commitments must reject comment targets.
- [ ] Apply the binary comment-vote schema/RPC only after reviewed migration sequencing, backup/restore and real connected acceptance tests.
- [ ] Run independent two-account Supabase Auth/PostgREST tests for ownership, private/public/Circle access, bilateral blocks, moderation, comments, votes, retries, revocation and account switching.
- [ ] Decide durable operation-receipt retention and deletion semantics; verify idempotency behavior after content/account deletion.
- [ ] Complete real backup recovery, staging migration, post-migration schema/grant inspection, rollback drill and owner-approved staging deployment before any production promotion.

## TSRG and feed behavior — release blockers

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
- [x] Implement the source-gated Brain collaboration API and branch/commit/proposal/merge authorization path with mocked/isolated tests. [ ] Complete connected owner-to-expert two-account acceptance for grants, revocation, read/comment/contribute/review scopes, isolated branches, stale-head conflicts, proposals and owner-only merge.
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
- [x] Update README, PROGRESS, feed progress and schema-reconciliation release notes from exact-head CI plus current read-only connected-service evidence (15 December 2026). Continue to keep the production status explicitly NOT PRODUCTION-READY until live gates pass.

## Release decision

**Current status: not production-ready.** Repository CI can validate code and disposable infrastructure, but it does not prove the connected primary Supabase schema, service-role authorization, real two-account access, backup/restore or live deployment. Shared feed, shared Stories, live TSRG, weighted voting and collaborative cloud writes remain gated until their specific acceptance criteria pass.


## PR #54 merge and current release state — 13 December 2026

- [x] Squash-merge PR #54 into `main` as `03296dde1738b08276d107b892b8ab00ac0d8071`. The private-by-default audience migration, shared authorization predicate, audience-aware idempotent writer, moderation-pending state, snapshot RPCs/cursor adapter, append-only evidence ledger and tests are now in the mainline repository.
- [x] Exact-head CI run #3679 passed all five job groups: 308 test files; lint with zero errors and one warning; TypeScript; dependency audit with zero vulnerabilities; production build and Netlify-safe artifact; Docker build/runtime smoke; encrypted PostgreSQL 16 disposable backup/restore; Chromium/Firefox/WebKit E2E; PostgreSQL 17 binary-comment-vote concurrency.
- [x] Rehearse the complete PR #54 migration in explicit rollback transactions on primary and staging. Both schema variants accepted the migration. Synthetic two-account database acceptance passed in both projects for audience isolation, current Circle membership, stale-snapshot revocation, bilateral blocks, pending moderation, guest restrictions, banned/deleted accounts and candidate filtering. Follow-up checks confirmed no retained test users, new tables or migration ledger entry.
- [x] Close PR #39, #50 and #53 as superseded, not merged. PR #53's core voting code is already present in main; its divergent Arena history was not merged.
- [ ] Do not apply the PR #54 migration yet. Primary/staging migration histories and Stories/Circle schema remain divergent; a real connected primary backup/restore and signed-JWT/PostgREST acceptance are still required.
- [ ] Keep all shared-content, live TSRG, weighted-vote, binary-comment-vote, shared Stories and Brain collaboration flags disabled. Both connected projects still report these flags false; the PR #54 migration is absent from both migration ledgers.
- [ ] Wire persistent snapshots into the live `/feed` route only after measured candidate pools and authorization tests are complete. The current 70/15/10/5 allocator is a pure primitive; Rising/Fairness/Discovery are not yet measured live pools.
- [x] Implement the source-gated moderator decision endpoint, append-only audit RPC proposal and disposable PostgreSQL idempotency/concurrency tests (PR #71). [ ] Complete moderator UI/role provisioning, exposure telemetry, connected Stories Storage acceptance and Brain collaboration schema migration only after live schema/recovery checks.
- [ ] GitHub still reports `arena/7af7488e-brain-drain-redit` as repository default. All current integration PRs target `main`; changing the repository default branch remains a GitHub Settings action unavailable through the connected repository tools.


## PR #55 merge — TSRG signal semantics

- [x] Squash-merge PR #55 into `main` as `5838fb752dda36395e8c657b3a0e400eea5f9964`.
- [x] Rename the live-v1 weighted-agreement output from the misleading `quality` label to `supportSignal`; keep the numeric ranking formula unchanged and assert the neutral no-vote baseline.
- [x] Document that weighted agreement is support/stance only, not evidence quality, domain expertise or truth confidence. The feed route consumes ranked IDs only; the internal support signal is not returned as a client-facing quality claim.
- [x] Exact-head CI run #3689 passed lint, TypeScript, tests, zero-vulnerability audit, production build, Netlify-safe artifact, encrypted disposable backup/restore, PostgreSQL 17 voting concurrency, Docker runtime smoke and Chromium/Firefox/WebKit E2E.


## PR #56 snapshot retention follow-up — merged 14 December 2026

- [x] Add forward-only migration `20261213190100_tsrg_snapshot_retention_v1.sql` after PR #54's snapshot schema.
- [x] Add an indexed expiry scan, `FOR UPDATE SKIP LOCKED`, bounded manual cleanup (1–5,000 rows), service-role-only execute grant, and opportunistic cleanup of up to 100 expired snapshots on each new snapshot insert.
- [x] Add migration-chain tests for trigger cleanup, cascading snapshot-item deletion, and privilege/batch bounds.
- [x] Execute PR #54 and PR #56 migrations together inside explicit rollback transactions on both connected Supabase projects; both schema variants accepted the SQL. No persistent changes retained.
- [x] Merge PR #56 as `43b02d503e3a184d4a15e4a3bf486876793cec27` after exact-head lint, typecheck, tests, audit, build, browser E2E, Docker runtime, PostgreSQL 17 concurrency and encrypted disposable PostgreSQL restore acceptance passed. Staging deployment was skipped. The migration remains unapplied to both connected projects and no feed flag was enabled.


## 14 December 2026 — continuation and release checkpoint

- [x] Merge PR #57 as `9839f48bde6f013af65d8072b2a1aeb536f7c466`: repaired the mirrored proof-agent shell URL extraction and errexit counters; scheduled local Story cleanup from all local owners (including signed-out/inactive-account records); and removed misleading active people-discovery promises from Settings. Exact PR CI passed lint, typecheck, tests, audit, production build, Docker, browser E2E, PostgreSQL 17 concurrency and encrypted disposable restore.
- [x] Merge PR #58 as `c3a3e259a4cfa8fc8468eb50939d0ca2f770ae75`: aligned install metadata, Brain import errors, runtime and Brain Chat result-sharing text, sample conversation, Settings appearance labels and local export filename to MindSpool. Exact-head PR CI passed lint, typecheck, tests, dependency audit, production build, Docker runtime, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency and encrypted disposable restore. Staging deployment was skipped.
- [x] Re-read connected Supabase ledgers and catalogs on 14 December: primary remains 38 public tables / 23 migration records; staging remains 58 public tables / 75 migration records. All 26 named server feature flags are false in both projects.
- [x] Refresh primary/staging advisors on 14 December: primary has one Auth security warning (leaked-password protection disabled), three informational RLS-enabled/no-policy notices and nine multiple-permissive-policy performance warnings; no health findings. Staging has 34 informational RLS-enabled/no-policy notices and no performance or health findings. The RLS notices are not treated as public exposure without checking grants; privileged service-role paths still require route/RPC authorization.
- [x] Confirm source-only migrations `20261213170000_private_by_default_tsrg_snapshots_v1.sql` and `20261213190100_tsrg_snapshot_retention_v1.sql` exist in the repository and are absent from both connected migration ledgers. Their SQL was tested in rollback transactions and disposable CI, not persisted to either project.
- [ ] Reconcile primary/staging schema differences before applying any structural migration. Primary `user_follows` IDs are text while staging uses UUID; comments/community structures and tables differ. Do not replay the numbered repository chain blindly.
- [ ] Complete an actual encrypted backup and isolated restore of primary including Supabase Auth configuration/users and Storage object bytes. Disposable PostgreSQL CI restore is not this acceptance.
- [ ] Complete signed-JWT/PostgREST two-account HTTP tests for audience/visibility, Circle membership and revocation, both block directions, moderation decisions, comments, votes, Brain grants/revocation, account switching and idempotent retries.
- [ ] Build the moderator UI, provision authorized moderator roles, apply the reviewed audit migration after schema/recovery reconciliation, and complete real two-account operational-audit acceptance before pending-moderation posts can become visible. The source API and disposable SQL tests are implemented, but the route remains hard-disabled.
- [x] Add a separate disabled chronological snapshot transport with persisted storage, signed viewer-bound cursor, idempotent retry recovery and read-time authorization checks (PR #74). [ ] Integrate it into the standard `/api/feed` and HomeFeed path, then implement measured Top/Rising/Fairness/Discovery pools, stable pagination, exposure-qualified fairness, privacy/opt-out, provenance and performance budgets. Do not present the one-bucket transport as the live 70/15/10/5 ranker.
- [ ] Verify a separate Express API host with server-side Supabase service-role credentials and shared Redis, HTTPS origin and `/api/ready`. Netlify project state is verified: new `mindspool` site exists but is unpublished with no site-level variables/deploy history; the older `brain-drain-redit` project has a failed build record. The Express API origin remains unverified; deployment is deliberately deferred.
- [ ] Enable Supabase leaked-password protection in the project Auth dashboard and rerun the security advisor. The connected Supabase toolset does not expose the Auth-security setting update.
- [ ] Resolve the Supabase database branch `main` status `MIGRATIONS_FAILED` through a reviewed operator workflow; do not reset/rebase/merge it as a shortcut.
- [ ] Switch GitHub repository default branch from `arena/7af7488e-brain-drain-redit` to the user-designated `main` in repository Settings. Current PRs target `main`, but the GitHub setting is still separate from the integration convention.

**Release decision on 14 December 2026: NOT PRODUCTION-READY.** Repository CI is strong, but the external data, authorization, recovery, moderation and deployment acceptance gates above remain open. Shared feed, Following, weighted votes, binary comment votes, live TSRG, shared Stories/Circles and Brain collaboration must stay disabled.

## 14 December 2026 — public-schema ACL hardening follow-up (PR #60)

- [x] Add forward-only source migration 20261214080000_api_only_public_schema_access_reassertion.sql. It preserves USAGE on public for Supabase/PostgREST, removes existing PUBLIC/anon/authenticated relation/sequence/function access and explicit column ACLs (including views), and sets default ACLs for objects created by postgres.
- [x] Revoke PostgreSQL's global default PUBLIC EXECUTE for new functions created by postgres. This is global to that owner's new functions, not schema-local; every future public API RPC must explicitly grant service_role in its creating migration.
- [x] Add PGlite tests for existing and future tables, sequences, functions, table/view column grants, PostgREST authenticator and Realtime schema visibility, and pre-existing trigger execution after direct EXECUTE revocation.
- [x] Run the exact migration with synthetic table/view/sequence/function probes inside explicit rollback transactions on primary and staging. Browser effective public table/column/sequence/function access was zero in both rehearsals; public schema/Auth/Storage/Realtime usage remained available; the existing service-role grants and server-function execute counts were unchanged. All probes and migration effects were rolled back.
- [x] Inspect inherited function-execution grants: primary had six custom functions inheriting PUBLIC EXECUTE and staging had two; trigger helpers were verified attached to existing triggers. Three RPC-style primary helpers have no references in the active repository. The active runtime uses the verified Supabase Auth UUID as canonical identity; no secondary identity lookup is performed.
- [x] Record the supabase_admin default-ACL limitation and exact connected rehearsal results in docs/PUBLIC_OBJECT_ACL_REASSERTION_2026-12-14.md.
- [x] Complete exact-head PR #60 CI run #3790: lint, TypeScript, full unit/integration tests, zero-vulnerability dependency audit, production build, Netlify-safe artifact, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency, Docker runtime smoke and encrypted disposable PostgreSQL backup/restore all passed. Staging deploy was skipped; merge commit 1a95767023d269224828a9f8f531092c0dc7b787.
- [ ] Obtain an authorized supabase_admin path or enforce/review a postgres-only public-object creation rule with ownership/ACL release checks. The connected session is postgres, not a member of supabase_admin; its default ACLs cannot be changed by this migration.
- [ ] Reconcile primary/staging migration ledgers and the primary Supabase database branch's MIGRATIONS_FAILED status; verify an actual encrypted primary backup + isolated restore including Auth and Storage; complete real signed-JWT/PostgREST two-account acceptance before applying the migration.
- [ ] Keep shared feed, live TSRG, voting, shared Stories/Circles and Brain collaboration source gates disabled. PR #60 is a bounded ACL repair, not production release approval.

## 14 December 2026 — retired identity bridge cleanup proposal (PR #61 merged)

- [x] Confirm through aggregate-only reads that the legacy identity map contains zero rows on primary and staging; no account values were read.
- [x] Confirm the public provisioner function is already absent on both projects; the private provisioner remains only on staging.
- [x] Inspect catalog dependencies; no external view or foreign-key dependency was found. The remaining dependency entries are the table's own constraints/default/type/storage objects.
- [x] Add a forward-only cleanup migration with an ACCESS EXCLUSIVE table lock before the zero-row check, exact function signatures, and DROP TABLE RESTRICT. A non-empty table aborts the full transaction.
- [x] Add PGlite coverage for zero-row cleanup, non-empty abort/rollback, external-view dependency failure, idempotency and lock-before-count ordering.
- [x] Rehearse the exact migration on primary and staging inside explicit transactions. The in-transaction checks observed the table and both provisioner locations absent; both transactions were rolled back, and no durable objects were removed.
- [x] Rebase PR #61 onto the PR #60 merge commit, repair its two migration-chain test expectations, and pass exact-head PR CI run #3816: lint, TypeScript, full unit/integration tests, dependency audit, production build, Netlify artifact, Chromium/Firefox/WebKit E2E, PostgreSQL 17 concurrency, Docker runtime smoke and encrypted disposable PostgreSQL backup/restore all passed. Staging deploy was skipped.
- [x] Squash-merge PR #61 into `main` as `679389442c7b200826adb5686a8ff949f909e09f`.
- [ ] Keep migration `20261214110000_retire_legacy_identity_bridge.sql` unapplied until a real encrypted primary backup is restored into an isolated target, primary/staging migration ledgers are independently reconciled, and external writers are ruled out. The connected read-only preflight was refreshed after rebase: both projects still have zero rows; public provisioner absent in both; private provisioner exists only in staging; no external relation dependencies. Rollback rehearsals did not persist schema changes.


## 14 December 2026 — Netlify/GitHub live-state verification

- [x] Create the Netlify project `mindspool` (site ID `c590f10a-8c9f-474a-aac3-8552b9220a8a`) in the connected team; retain team SSO protection.
- [x] Merge PR #64 adding `.netlify/` to `.gitignore` as `6908833e32890e4b56d262db18427dfd6434c7f7`; exact-head CI run #3835 passed.
- [x] Verify current Netlify project state: no published deploy, zero site environment variables and no deployment history.
- [x] Verify the Netlify helper only returns a CLI command for execution in the owner's checkout; it does not perform a remote deployment.
- [ ] Connect/verify the repository's Git-based Netlify build configuration and set reviewed public build variables only after a real Express API origin is available.
- [ ] Deploy the Express API to a verified Node host with server-only Supabase service-role credentials and shared Redis; verify HTTPS `/api/healthz` and `/api/ready`.
- [ ] Run remote signed-JWT two-account API acceptance before enabling any shared cloud features.
- [ ] Switch the GitHub repository default branch from `arena/7af7488e-brain-drain-redit` to `main` in repository Settings; current connected GitHub tools cannot perform this repository-settings write.
- [ ] Resolve primary Supabase development branch `MIGRATIONS_FAILED` using the actual failure detail; historical log query returned no retained postgres log rows for the branch creation window, so do not reset/rebase/merge without the failure evidence.
- [ ] Complete real primary backup/isolated restore (including Auth and Storage object bytes), reconcile primary/staging ledgers independently, and close the `supabase_admin` default-ACL gap before applying the pending ACL and identity-cleanup migrations.
- [ ] Enable leaked-password protection in Supabase Auth settings and re-run security checks.
- [ ] Keep the 26 server feature flags off until live authorization, migration and deployment acceptance is complete.

**Release decision remains NOT PRODUCTION-READY.** The connected Netlify project exists but has not received a deploy; repository CI success does not substitute for API hosting, Redis readiness, live Supabase acceptance or recovery proof.


## 14 December 2026 — clarified connected deployment status

- [x] Verify PR #62's main-branch CI eligibility change and PR #63's staging signed-JWT acceptance gate are present in the integration history. Main run #3831 passed its configured code, browser, PostgreSQL concurrency, Docker and disposable database backup/restore jobs; the staging job was skipped.
- [x] Verify PR #64 merged at `6908833e32890e4b56d262db18427dfd6434c7f7`; exact main run #3835 passed the configured checks. The Netlify artifact used placeholder values and was not published.
- [x] Distinguish the two Netlify projects: new `mindspool` has no deploys or site environment variables; older `brain-drain-redit` has the failed production build on the Arena branch at commit `4a96ff11488b1368939a6622938b4720bd2d24ee`.
- [x] Verify the failed legacy site's error is a generic build exit code 2. Its site variable list is empty and the repository helper requires a valid HTTPS API origin for cloud mode; full Netlify console log is unavailable, so retain the precise root cause as unconfirmed.
- [ ] Keep deployment explicitly deferred. Do not change Netlify project settings, add guessed frontend API origins, publish the static placeholder artifact, or deploy the API as part of this source/database remediation phase.
- [x] Complete the source-only moderator decision/audit workflow proposal and separate persisted-candidate snapshot transport without enabling any cloud feature flags or applying connected migrations. [ ] Continue standard feed/client integration and offline Story, Circle and Brain acceptance without opening cloud gates.

## 14 December 2026 — Stories, release ledger and TSRG snapshot acceptance

- [x] Merge PR #65 (verified deployment and release blockers) and PR #66 (stable hidden Story list during account switch).
- [x] Add a Stories regression test proving repeated intermediate account-switch renders reuse one stable empty list while the next owner's local read is pending. This prevents unnecessary effect/timer churn and does not change Story ownership or visibility.
- [x] Add PR #67's PostgreSQL 17 snapshot SQL acceptance harness and merge at `f45aa29219f77f1b38589e77ae234f2fbb0a1522`.
- [x] Verify the exact snapshot migration and retention migration in a fresh disposable PostgreSQL 17 database. Tested concurrent idempotent snapshot creation/retry, conflicting request-ID reuse, viewer isolation, stable pagination, current authorization rechecks after blocks/moderation/audience/Circle membership revocation, bounded concurrent cleanup/cascade, RLS and service-role grants.
- [x] Exact PR run #3861 passed quality/lint/typecheck/tests/audit/build, Netlify-safe artifact preparation, Chromium/Firefox/WebKit E2E, Docker runtime smoke, PostgreSQL 17 binary comment-vote concurrency, PostgreSQL 17 TSRG snapshot concurrency and encrypted disposable PostgreSQL backup/restore. Staging deployment was skipped by design.
- [x] Confirm the new snapshot test is required by the staging/release job's CI dependency list.
- [x] Complete the post-merge `main` technical checks for `f45aa29219f77f1b38589e77ae234f2fbb0a1522`; the transient Playwright apt-source failure was isolated to runner setup and the rerun passed browser E2E. PR #70 subsequently fixes that runner issue for future workflows.
- [x] Add the separate hard-disabled `POST /api/feed/snapshots/candidates-v1` transport, viewer-bound cursor, idempotent retry lookup and same-key race recovery (PR #74); PostgreSQL 17 SQL and HTTP tests pass. [ ] Integrate it into the regular `GET /api/feed` / HomeFeed contract only after measured candidate pools and connected authorization gates are complete.
- [ ] Do not treat the 70/15/10/5 allocator primitive as a complete feed. Trusted rising velocity, exposure-qualified fairness, discovery eligibility, privacy opt-out, candidate source provenance, moderation evidence and load budgets remain missing. Do not fabricate those signals.
- [ ] Do not apply the snapshot/audience migration `20261213170000_private_by_default_tsrg_snapshots_v1.sql`, retention migration `20261213190100_tsrg_snapshot_retention_v1.sql`, moderation migration `20261214113300_post_moderation_decisions_v1.sql` or idempotency lookup migration `20261214124000_tsrg_snapshot_request_lookup_v1.sql` to primary or staging yet. Their ledgers/schemas differ and the primary migration branch remains failed; use object-by-object reconciliation and a primary-derived isolated recovery plan first.
- [ ] Deployment remains deferred. No Netlify settings, environment variables, API/Redis infrastructure, connected Supabase schema, data, feature flags or production deployment were changed in this work.

**Verified boundary:** repository tests prove the source and SQL contracts in disposable CI environments. They do not prove that the connected Supabase projects have the same schema, that live policies behave correctly, that Auth users can pass the real two-account acceptance, or that production backup/Storage recovery is complete.


## 14 December 2026 — moderation, signed cursor and concurrency regression

- [x] Merge PR #69 at `066495207a8d3505284f42ecc65f59e7fe41c1ec`: server-only HMAC-signed TSRG snapshot cursor. The token binds to the authenticated Supabase user through a keyed one-way viewer binding (not the raw Auth UUID), snapshot UUID, page position and expiry. It rejects tampering, alternate Base64URL spellings, cross-account use, expiry violations, malformed payloads and weak secrets.
- [x] Merge PR #70: remove only the unreachable Microsoft Ubuntu 24.04 production apt source from the temporary GitHub Actions runner before Playwright installs dependencies. Browser tests remain mandatory; no app dependency or production image is changed.
- [x] Merge PR #71 at `fdd1bc5f480e23f1cd224f3268bbc9d2635cf726`: add `POST /api/moderation/posts/:postId/decision`, verified-admin allow-list and recent-auth checks, server-owned actor identity, strict request validation, no-store responses, a source-owned hard-off gate and `SUPABASE_POST_MODERATION_ENABLED=false` by default.
- [x] Add source-only proposal `supabase/migrations/20261214113300_post_moderation_decisions_v1.sql`: atomic moderator decision RPC, per-post row locking, request idempotency, conflict rejection and restricted audit-table grants. Moderator Auth erasure sets the audit actor reference to null while retaining the decision.
- [x] Add HTTP tests for source/runtime release gates, recent authentication, verified moderator email allow-list, strict request fields, actor binding to the Auth UUID, idempotent retries and safe error mapping.
- [x] Extend the isolated PostgreSQL 17 contract harness to test concurrent moderator decisions, exactly one original write with other calls replaying, conflict rejection, invalid input, missing post, inactive moderator, audit-table least privilege and Auth account erasure.
- [x] Merge PR #72 at `f1dadd10d50368adb2e9f8e5066132a3748bdef0`: make the concurrent moderation assertion independent of Promise completion order. The old mainline push run exposed the test's order assumption; the corrected assertion counts exactly one original write and eleven replays.
- [x] PR #71's exact-head PR CI passed quality/build, Chromium/Firefox/WebKit E2E, Docker runtime, both PostgreSQL contract jobs and encrypted disposable backup/restore. PR #72's push and PR workflows also passed their applicable quality, browser, PostgreSQL and restore checks; PR CI Docker smoke passed.
- [x] Complete post-merge `main` CI for `f1dadd10d50368adb2e9f8e5066132a3748bdef0`; quality, browser E2E, Docker, PostgreSQL concurrency and disposable restore checks passed.

**Important release boundary:** the moderation endpoint is not active. `CONTENT_RELEASE_GATES.postModerationOperations` is source-owned `false`, the runtime flag defaults to `false`, and the SQL migration has not been applied to either connected Supabase project. There is no moderator dashboard or live role provisioning. The HMAC cursor utility is not yet consumed by the feed route.

**Verified Supabase state at this update:** primary project migration ledger remains 23 records through `20261213133157 index_missing_fk_columns`; staging remains 75 through `20261213133201 index_missing_fk_columns`. Primary development branch still reports `MIGRATIONS_FAILED`. No SQL, data or feature flag was changed in either project.


## 15 December 2026 — PR #74 merged; release remains blocked

- [x] Merge PR #74 at `af84b978a74bc78319031f84469df2c362ef6ae1`.
- [x] Add the separate `POST /api/feed/snapshots/candidates-v1` endpoint. It creates bounded viewer-owned chronological candidate snapshots, reads each page through the RPC that rechecks current authorization, and issues a signed continuation cursor.
- [x] Add idempotency recovery: look up `(verified Supabase viewer UUID, Idempotency-Key)` before candidate retrieval; after a same-key race, re-read and return the winning committed snapshot. Add service-role-only lookup RPC migration `20261214124000_tsrg_snapshot_request_lookup_v1.sql`.
- [x] Put the endpoint under the auth-tier rate limiter before authentication, and set private no-store plus `Vary: Authorization` before Auth. Add route tests, duplicate-candidate tests, existing-snapshot retry tests, same-key race tests and a 21-request limiter test.
- [x] Exact PR CI run #3939 passed quality/lint/typecheck/tests/audit/build, PostgreSQL 17 TSRG snapshot/moderation concurrency, PostgreSQL 17 comment-vote concurrency, encrypted disposable backup/restore, Chromium/Firefox/WebKit E2E and Docker runtime smoke. Staging deployment was skipped.
- [x] Complete post-merge `main` CI run #3940 for `af84b978a74bc78319031f84469df2c362ef6ae1`: quality/build, Chromium/Firefox/WebKit E2E, Docker runtime, PostgreSQL 17 comment-vote concurrency, PostgreSQL 17 TSRG snapshot/moderation concurrency and encrypted disposable backup/restore all passed. The staging deploy/verify job was skipped as intended.
- [x] Add the separate hard-disabled persisted chronological snapshot transport, viewer-bound cursor and idempotent retry recovery (PR #74). [ ] Integrate it into the standard `GET /api/feed` / `useSocial` / HomeFeed only after adding a response adapter for vote aggregates, author/projection data, privacy and pagination; the snapshot endpoint is not a drop-in replacement.
- [ ] Finish the trusted 70/15/10/5 ranking input pipeline: Top evidence/quality eligibility, Rising velocity, exposure-qualified Fairness, Discovery eligibility, privacy opt-out, provenance, page composition/backfill and load budgets. The current endpoint explicitly uses one chronological transport bucket; it is not the finished ranker.
- [ ] Keep source-owned `tsrgCandidateSnapshots=false` and runtime `SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED=false`. Keep the server-only cursor secret unconfigured until a reviewed deployment. No browser client calls the endpoint yet.
- [ ] Continue to keep shared posts/comments, weighted voting, moderation decisions, shared Stories, Circles and Brain collaboration disabled until actual connected-schema and two-account authorization gates pass. No new migration from PR #74 has been applied to primary or staging.

### Connected service and deployment status — 15 December 2026

- Primary Supabase: `ACTIVE_HEALTHY`, 23 migrations through `20261213133157 index_missing_fk_columns`; default development branch `main` still reports `MIGRATIONS_FAILED`.
- Staging Supabase: `ACTIVE_HEALTHY`, 75 migrations through `20261213133201 index_missing_fk_columns`; no development branches.
- Primary security/performance advisor: leaked-password protection remains disabled and nine multiple-permissive-policy warnings remain. Staging currently reports no warning findings.
- A fresh read-only catalog query confirms 38 public base tables on primary versus 58 on staging. A fresh query of `server_feature_flags` confirms 26 rows and zero enabled flags in each project. No user/content rows, tokens, keys or Storage objects were read; no database, Auth, policy or flag setting was changed.
- GitHub still reports `arena/7af7488e-brain-drain-redit` as the repository default branch. `main` is the integration branch; the current GitHub connection cannot edit the repository default-branch setting.
- Deployment remains deferred. Netlify settings and projects were not changed; the new `mindspool` site remains unpublished. The Express API origin and shared Redis service are still unverified.

**Release boundary:** PR #74 adds tested source transport and database SQL, not live database compatibility. The new lookup migration, snapshot/retention migration and moderation migration remain unapplied to connected Supabase. Disposable PostgreSQL CI and encrypted fixture restore do not constitute a primary-derived DB/Auth/Storage recovery drill or real two-account PostgREST acceptance.

## 15 December 2026 — final full catalog and hosting re-check

- [x] Compare public table/column definitions, indexes, constraints, RLS policies, triggers, public function signatures/definition fingerprints, RLS state, direct table/column grants and default ACLs for primary vs staging.
- [x] Confirm all public base tables have RLS enabled in both projects (38/38 and 58/58), but zero have FORCE RLS; primary has direct anon/authenticated SELECT privileges on 29 public tables while staging has none.
- [x] Record exact drift counts: indexes 135/156 (62 primary-only, 83 staging-only, 2 changed); constraints 119/220 (20, 121, 4); policies 80/50 (45, 15, 15); triggers 27/15 (17, 5, 1); public functions 26/47 (21, 42, 5).
- [x] Confirm primary's postgres-owned default ACLs grant browser roles privileges on future public tables and sequences, while staging's postgres defaults grant only service_role. Supabase_admin-owned public defaults still grant browser roles in both projects and cannot be modified by the current postgres session.
- [ ] Inventory and contract-test each direct browser table/column reader/writer, server service-role writer, SECURITY DEFINER function, view and trigger before an ACL revoke.
- [ ] Resolve the supabase_admin default-ACL ownership gap through an authorized owner role or an independently reviewed DDL/grant guard.
- [ ] Complete primary-derived isolated recovery including Auth settings/users and Storage object bytes; synthetic CI database restore is not a substitute.
- [ ] Complete real signed-JWT/PostgREST two-account acceptance across public/private content, blocks, Circles, moderation, Stories media, comments/votes, Brain grants/revocation and account deletion.
- [ ] Apply only separate, reviewed forward migrations after staging rehearsal and exact post-migration catalog/advisor rechecks; promote to primary only after primary-specific rollback readiness.
- [x] Verify Netlify project inventory: mindspool exists but has zero deploys and zero site variables; team SSO login is required for all project deploys. The legacy brain-drain-redit site has one failed production build and no successful current deploy.
- [ ] Deploy the static MindSpool frontend only after a real Express API HTTPS origin and shared Redis are available; configure only reviewed public frontend variables. Keep service-role and Redis secrets on the API host.
- [ ] Do not publish a local-only build as production and do not point cloud-enabled frontend code at a placeholder/non-routable API origin.
- [ ] Change GitHub default branch from arena/7af7488e-brain-drain-redit to main in repository settings; the connected GitHub write tools do not expose this repository property.
- [ ] Enable leaked-password protection through Supabase Auth project settings and re-run security advisor; the connected Supabase toolset has no Auth-config setter.

## 15 December 2026 — weighted-vote database boundary hardening (source-only)

- [x] Trace the mounted weighted-vote route: the active API uses Supabase Auth UUIDs directly; the legacy subject-string RPCs are not called and are conditionally revoked by the v2/reassertion migrations.
- [x] Add source-only migration `20261215120000_post_only_authorized_weighted_votes_v1.sql`: both UUID-native weighted-vote RPCs reject comment targets and call `private.can_view_post_v1` before returning/writing a caller vote.
- [x] Add post-only `NOT VALID` checks to weighted vote revision/operation tables so legacy comment receipts remain stored while new weighted-comment operations are rejected.
- [x] Extend PGlite tests for privacy, Circle membership, bilateral blocks, moderation status, post-only SQL enforcement and preservation of historical comment receipts.
- [x] Merge PR #80 at c6a7122815da7ffcef3b6d1b9c250c73d132d5c3. Exact-head CI run #3992 passed lint, TypeScript, unit/integration tests, dependency audit, production build, Netlify-safe artifact preparation, PostgreSQL 17 snapshot/moderation concurrency, PostgreSQL 17 comment-vote concurrency, Docker runtime smoke, encrypted disposable restore, and 12 Chromium/Firefox/WebKit browser tests. Staging deploy was skipped.
- [ ] Keep the weighted-vote route and client disabled and keep migration 20261215120000_post_only_authorized_weighted_votes_v1.sql unapplied until primary/staging schema reconciliation, primary-derived backup/restore, real two-account signed-JWT/PostgREST and concurrent block/membership/moderation-writer tests pass.
## 15 December 2026 — weighted-vote SQL hardening merged

- [x] Merge PR #80 (c6a7122815da7ffcef3b6d1b9c250c73d132d5c3) on current main.
- [x] Add the source-only migration 20261215120000_post_only_authorized_weighted_votes_v1.sql: both UUID-native weighted vote RPCs reject comment targets, call private.can_view_post_v1 before returning/writing a caller vote, and enforce post-only constraints on new vote revision/operation rows without deleting legacy comment receipts.
- [x] Extend PGlite tests for public/private/Circle membership, bilateral blocks, hidden/pending moderation, comment target refusal and historic receipt preservation.
- [x] Exact-head PR CI #3992 passed quality/build, both PostgreSQL 17 contracts, Docker smoke, encrypted disposable restore and all 12 Chromium/Firefox/WebKit E2E tests; staging deploy skipped.
- [ ] Keep the migration unapplied until primary/staging schema, ACLs and legacy data are reconciled, a primary-derived DB/Auth/Storage restore is verified, and real two-account tests plus concurrent block/membership/moderation-writer locking tests pass.

## 15 December 2026 — active Supabase-only fixture and roadmap cleanup

- [x] Replace legacy bearer-token labels with Supabase session fixtures in active client/API tests.
- [x] Replace external-subject test values with canonical UUID fixtures in current Supabase Auth route tests.
- [x] Remove the Firestore-only invalid-source label from comment API tests; it now uses an explicit unsupported legacy source.
- [x] Correct the current P0 and production-readiness roadmap statements to distinguish Supabase-only runtime from older identity snapshots.
- [x] Extend the Supabase-only provider boundary test to check active API/client fixtures for reintroduced legacy provider labels.
- [ ] Preserve old migration files and dated audit snapshots; retirement of historical identity tables/functions still requires catalog, external-writer and backup/restore review.

## 18 December 2026 — authorization/data-path audit, release-gate tests & centralized content authorization

- [x] Complete read-only live authorization/data-path inspection and document all Express routes, middleware identity/recent-auth chains, catalog grants/RLS/`SECURITY DEFINER`/default ACLs/Auth config, and the two-account test-to-gap matrix in `docs/AUTHORIZATION_DATA_PATH_AUDIT_2026-12-18.md`.
- [x] Verify centrally via `api-server/src/routes/index.release-gates.http.test.ts` and `api-server/src/routes/index.release-gates-override.http.test.ts` that all source-gated shared surfaces (`CONTENT_RELEASE_GATES` + `BINARY_COMMENT_VOTE_RELEASE_APPROVED`) fail closed with zero DB calls even when runtime and DB flags are simulated `true`.
- [x] Harden route validation/URL/search/CSV/media/XSS guards (`brains.ts`, `validators.ts`, `communities.ts`, `discover.ts`, `experts.ts`, `me.ts`, `moderation.ts`, `posts.ts`, `profile-media.ts`, `search.ts`, `skills.ts`, `stories.ts`, `data-quality-page.ts`, `sanitize-html.ts`, `server.ts`, `worker/index.ts`), migrate `vite.config.ts` to Vite 8/Rolldown `codeSplitting.groups`, enable `strict: true` in `tsconfig.base.json`, and harden client strict IndexedDB writes, modal/accessibility flows, and owner scoping (`tests/fixes-regression.test.tsx` + route/unit tests).
- [x] Implement the centralized server-side content-authorization contract (`api-server/src/lib/content-authorization.ts` + `content-authorization.test.ts`), wire it fail-closed across shared comment reads/writes/binary votes (`api-server/src/routes/comments.ts`, `comments.http.test.ts`) and Story bilateral-block filtering prior to private media signing (`api-server/src/routes/stories.ts`, `stories.authorization.http.test.ts`), author the unapplied SQL authorization proposal (`supabase/proposals/central_content_authorization_v1.sql`) verified end-to-end against the full migration chain in PGlite (`lib/tsrg/central-content-authorization.integration.test.ts`), and document the 11-delta primary-vs-staging forward reconciliation plan in `docs/PRIMARY_SCHEMA_RECONCILIATION_PLAN_2026-12-18.md`.
- [ ] Keep all 27 `server_feature_flags` rows false, keep `CONTENT_RELEASE_GATES` and `BINARY_COMMENT_VOTE_RELEASE_APPROVED` false, keep `lib/tsrg/live-v1.ts` weights unchanged, and leave all live database schemas/Auth/Storage/Netlify/Vercel deployments untouched.
- [ ] Complete primary backup + isolated restore (DB + Auth + Storage), resolve `MIGRATIONS_FAILED` on primary `main`, restrict `private` schema `USAGE`/`EXECUTE` grants from `authenticated` after migrating the 7 legacy `authenticated` RLS policies on `communities`/`community_members`/`reports`, close `supabase_admin` default-ACL browser grants, enable Auth leaked-password protection, reconcile drifted tables (`posts`, `comments`, `reactions`, `communities`, `community_members`, `user_follows`, `habits`, `user_blocks`, `post_moderation_state`, weighted-vote & TSRG snapshot contracts, approved binary comment votes + `central_content_authorization_v1`), and execute real two-account signed-JWT/PostgREST acceptance tests (`AUTHZ-01`..`AUTHZ-10`).
- [ ] Resolve Playwright browser binary availability and Vercel connector permissions (`vercel:list_projects` returned `Access denied`), and verify live production Express + shared Redis readiness before any deployment.

**Release decision on 18 December 2026: NOT PRODUCTION-READY.** All verified local gates pass in the working tree; external Supabase schema reconciliation, backup/restore, two-account live authorization tests, Playwright browser E2E, and hosting/Redis deployment remain open.

## Circle administration platform — execution started (2026-12-21)

- [x] Record the complete implementation sequence, architecture invariants, requirement-to-system map, security model and definition of done in `docs/CIRCLE_ADMIN_PLATFORM_EXECUTION_PLAN.md`.
- [x] Keep `arena/10f21561-brain-drain-redit` as the implementation source of truth; extend the existing Circle page/admin workspace/hooks/API/migrations rather than building a replacement.
- [x] Add `supabase/migrations/20261221140000_circle_settings_rpc_v1.sql` for the existing `PATCH /api/communities/:id/settings` RPC. The migration adds the missing `communities.updated_at` prerequisite, validates the existing curated two-tag taxonomy, serializes settings writes and rechecks active-steward authorization in the database.
- [x] Add `api-server/src/routes/circle-settings.migration.test.ts` using disposable PGlite to test the migration's intended allow/deny cases and function grants.
- [ ] Execute the new PGlite migration test and full CI on the exact Arena head. GitHub returned no push workflow run for the new commits; source has not been locally executed in this session.
- [ ] Complete the separate four-tier admin role schema, capability RPCs, verified badge eligibility, API integration and UI wiring.
- [ ] Complete Circle-scoped moderation/reporting, enforcement, alerts, scheduled posts, audit and insights.
- [ ] Complete settings/media/rules, Guides/Units/files/pins, in-Circle search, topic chat, welcome/vetting, badges, marketplace and event registration.
- [ ] Run full regression, two-account security, staging migration/backup/restore and release acceptance. All shared Circle gates remain default-off; no connected database migration, feature activation or deployment has been performed.


## 21 December 2026 — connected schema and CI follow-up

- [x] Updated Circle governance PR #141 exact-head CI passed on `f4776dbea979699fce27d15668ecf14bb58abe4a`: push run `50816912445` and pull-request run `50816923771`; both completed successfully, including the six-job pull-request workflow.
- [x] Updated Arena README and schema reconciliation documents. Latest Arena documentation/catalog head is `e782443e7a4891a854b66cc5a0abb69d88f4de54`; its push workflow `50823804692` is pending.
- [x] Read-only verbose catalog comparison found Project A has 52 public tables and Project B has 73; 25 tables are only in B, 4 only in A, and 15 shared tables have column/type/default/check/comment differences. Detailed inventory and migration-safe sequence are in `docs/SCHEMA_RECONCILIATION_2026-12-21.md`.
- [x] Record material incompatible contracts: `habits.completion_log` is JSONB in A and text[] in B; `skills.reviewer_id` is UUID in A and text in B; `user_follows` uses different ID types and column names; `community_members` role models and `posts`/`reactions` visibility/target contracts differ.
- [ ] Complete catalog-level comparison of all RPCs, function definitions/owners/search_path/execute grants, RLS policies, triggers, indexes, enums/domains, and Storage policies. Table metadata alone is not complete schema acceptance.
- [x] Synchronize PR #141 with current Arena head using two-parent merge commit `ad5a009460fb1a86bc8e970324dfe05cdd796f92`; GitHub now reports it clean/mergeable and 0 commits behind Arena. Exact-head CI run `50824024708` is in progress; PR remains draft pending connected-service acceptance.
- [ ] Resolve PR #121's stale integration base: GitHub reports it dirty/non-mergeable, with 3 commits ahead and 70 behind Arena, across 118 changed files. Do not force-merge or force-update its branch; port/rebase only after conflict-aware source review and exact-head CI.
- [x] Compare PR #121's 118 changed paths with the 74 Arena commits since its base: 17 paths overlap, including Circle admin, post rendering/composer, AppShell, profile/settings and feature-smoke files. It requires deliberate conflict-aware porting; do not overwrite current Arena implementations.
- [ ] Keep PR #141 draft until primary/staging schema reconciliation, Auth security, primary-derived database/Auth/Storage restore, and signed-JWT two-account acceptance are complete.


## 21 December 2026 — RPC and policy contract comparison

- [x] Compare focused Circle/TSRG/Stories/weighted-vote RPC signatures across both connected projects: 13 matching-name functions in Project A and 22 in Project B; 2 Project-A-only functions, 11 Project-B-only functions, and 3 shared signatures with body-hash differences. Two shared functions also have differing configured search paths.
- [x] Verify the proposed Circle Owner/admin governance RPCs are absent from both connected projects; the source migration remains unapplied. Project B alone has `approve_community_member_v1`, SECURITY DEFINER with service_role execute and an `auth`-inclusive search path; Project A has no matching RPC.
- [x] Compare focused RLS policies on communities, community_members, posts, comments, stories, story_views, reactions and profiles: Project A has 14 and Project B has 8. Project B's `users can join communities` policy checks only the authenticated user's own ID and does not check Circle privacy or eligibility; keep direct browser grants closed.
- [x] Record function, RLS, Storage and live Circle RPC findings in `docs/SCHEMA_RECONCILIATION_2026-12-21.md`. No connected database or Storage policy was modified.
- [ ] Finish full RPC/function-body/ACL and policy-expression inventory across all public objects; the focused subset is not a complete catalog diff.
- [ ] Complete the verified Top Poster qualification pipeline and Circle moderation/report queues, scheduled publication, media/files, events, activity history and the other unimplemented Facebook Groups parity surfaces.
- [ ] Exact-head CI for the Circle governance idempotency edge-case fixes is running on PR branch head `40308f46c6416a520f80735d5ed9609486bb70df` (push `50824656110`, pull request `50824641175`). Do not treat prior green runs as validation of this newer head.


## 22 December 2026 — Follow counter consistency and validation

- [x] Port the UUID-native follow counter synchronization migration from the reviewed PR #121 source into the active Arena branch as `supabase/migrations/20261217090000_user_follows_count_sync_v1.sql`. It backfills profile counters, maintains both endpoints after follow-edge insert/delete, serializes per-profile recounts with deterministic advisory-lock ordering, and revokes direct browser execution of its SECURITY DEFINER trigger function.
- [x] Port its PGlite migration regression suite as `lib/user-follow-count-sync.migration.test.ts`, covering backfill, follow/unfollow idempotency, missing profile rows, function ACLs, feature-flag preservation, replay safety and deterministic locking.
- [ ] Exact-head CI for the new Arena commits `5e19e8ca709843718c4cd07115d2efd90f0f2417` and `7ed2c15081f8cf5626504b31ccb7dd1006f4cf45` is queued as run `51005606838`; do not mark this port validated until the run completes successfully.
- [ ] This migration is repository work only. Do not apply it to either connected Supabase project until the primary/staging schema mismatch is reconciled; the primary's observed follow table contract is not yet proven compatible with the UUID-native `public.user_follows` dependency.
- [x] Latest Arena CI before this port passed on `6c2421f96f657294fe0425b7869da70e006d7c55`; latest Circle governance PR #141 exact-head CI passed on `447beb2c943ed3d7caaf86d0c5c0d6dd66ea6f0d` for lint/typecheck/tests/audit/build, browser E2E, PostgreSQL TSRG and vote concurrency, encrypted backup/restore, and Docker runtime smoke.


## 22 December 2026 — People discovery and follow safety

- [x] Ported the follow/unfollow gate correction: positive follows remain disabled when the Following feature gate is closed, but unfollow (relationship erasure) remains available through the server-authoritative endpoint.
- [x] Added a cancellable 300 ms debounce and explicit 3-character minimum to People search; requests use the configured API base URL, disable retries, validate response shape, and surface outages as errors instead of false empty results.
- [x] Added regression tests for follow/unfollow gate behavior, debouncing, API base URL resolution, minimum length, malformed responses, and search outages.
- [x] Made the People tab reachable in Search, included discoverable people in the unified search count/results, surfaced People search failures separately from empty results, and wired the Follow action to the gated server mutation.
- [ ] Exact-head validation of the new Arena work is still required. An earlier CI run (51005606838) was cancelled while additional commits were landing; rerun validation against the final branch head before accepting these changes.


## 22 December 2026 — PR #121 reconciliation into the Arena line

- [x] Reconciled the stale PR #121 branch (`arena/a54b5754-brain-drain-redit`, 3 commits ahead / 154 behind) onto the CI-green Arena head `68419f0` with a two-parent merge commit. Resolved all 34 conflicts by taking the Arena implementation as the base (`git read-tree` to the Arena tree) rather than replaying stale files; the earlier line's superseded copies (invented Discover rail, old shared-access copy, pre-debounce people search) are intentionally discarded.
- [x] Ported the remaining PR #121 follower-discovery improvements that the Arena line still lacked on top of that base:
  - `pages/SearchPage.tsx`: `?tab=people|brains|circles|posts|skills` deep-link support (`routeTab`/`tabDraft`/`activeSearchTab`/`selectTab`) so the Discover rail's "Find people" and the Profile follow action land on the People tab.
  - `pages/ProfilePage.tsx`: real `followerCount`/`followingCount` from the synced profile (guests get an honest note instead of a fabricated 0), and the Follow / Following / Followers actions route to reachable `/search?tab=people` instead of the dead-end "needs a backend user system" toast.
  - `api-server/src/routes/discover.follow-safety.http.test.ts`: wildcard-escaping pin, `PEOPLE_SEARCH_UNAVAILABLE` 503 pin, short/oversized query 400 pin and a projection pin proving no personal fields leak from people search.
  - `pages/search-people-tab.test.tsx`: `/search?tab=people` deep-link case; restored `pages/profile-follower-counts.test.ts`.
- [x] Gates on the reconciled tree: `npx vitest run --config vitest.config.ts` **390 files / 1970 tests passed**; `npx eslint .` 0 errors (1 pre-existing BrainDrawer `set-state-in-effect` warning); `npx tsc -p tsconfig.json --noEmit` clean; `npm run build` green. No release gate, shared surface, DB flag or connected Supabase project was changed; no migration was applied.
- [ ] Remaining external gates are unchanged: apply the pending migrations (incl. `20261217090000_user_follows_count_sync_v1.sql`) only after primary/staging schema reconciliation and backup/restore, real signed-JWT two-account acceptance, and connected staging/primary verification.


## 22 December 2026 — people discovery entry points (continuation after PR #121 reconciliation)

- [x] Gave the Discover rail a real "Find people" entry: the new `Find people` card in `layout/DiscoverRail.tsx` links to `/search?tab=people` and states that following stays paused until its release gates open. Pinned in `layout/discover-rail.render.test.tsx` (new case asserting the `/search?tab=people` navigation).
- [x] Made `/search?tab=people` useful before typing: with no query the People deep link now renders a "Find people" prompt explaining the 3-character minimum and the paused follow gates, instead of only "Recent Searches". Pinned in `pages/search-people-tab.test.tsx`.
- [x] Restored `/search` and `/search?tab=people` to the Playwright core-route list in `tests/e2e/routes.spec.ts` (the route renders a heading in its empty state). Not executed locally — needs the live Playwright stack.
- [x] Gates on this continuation: `npx vitest run --config vitest.config.ts` **390 files / 1972 tests passed**; `npx eslint .` 0 errors (1 pre-existing BrainDrawer warning); `npx tsc -p tsconfig.json --noEmit` clean; `npm run build` green. No gate, shared surface, DB flag or connected Supabase project changed.


## 22 December 2026 — fix the localOnly typecheck break on the Arena base

- [x] Fixed the typecheck failure introduced by the Arena base commits `e0c18a7`/`85b7e8a`: `feed/PostCard.tsx` guarded share handlers and menu items with `post.localOnly === true`, but the `Post` type never declared `localOnly`, so `npm run typecheck` (and the PR #143 CI Typecheck job, and the base's own push run `51014322626`) failed with TS2339.
- [x] Added `localOnly?: boolean` to `Post` (`lib/types.ts`) and stamped it honestly: `useSocial.addPost` writes a new draft as `localOnly: true` (so the PostCard share guards actually block device-only records) and clears it to `false` only after `createPostApi` confirms publication. A failed send keeps the marker. Pinned in `hooks/use-social-post-owner.test.tsx` (2 new cases; existing exact-payload pins updated to include `localOnly: true`).
- [x] Merged the updated Arena head (`85b7e8a`) into `arena/a54b5754-brain-drain-redit`; PR #143 remains the open PR against `arena/10f21561-brain-drain-redit`.
- [x] Gates: `npx vitest run --config vitest.config.ts` **393 files / 1990 tests passed**; `npx eslint .` 0 errors (1 pre-existing BrainDrawer warning); `npx tsc -p tsconfig.json --noEmit` clean; `npm run build` green. No release gate, shared surface, DB flag or connected Supabase project changed.


## 22 December 2026 (continued) — base advance, localOnly merge, broken base proposal SQL

- [x] Merged two further Arena-base advances into `arena/a54b5754-brain-drain-redit` (`85b7e8a` → `7dda55f` → `79713d0`).
- [x] Base `7e2ca30` independently added `Post.localOnly?: boolean`; resolved the one-line conflict in `lib/types.ts` keeping a single combined doc comment. My `useSocial.addPost` stamping (`localOnly: true` on draft write, cleared to `false` only after `createPostApi` confirms) and its pins remain intact.
- [x] Base `e0c18a7`/`85b7e8a`/`7e2ca30` typecheck break: my PR #143 commit `0a4778d` already restored it; the base has now caught up.
- [x] Base commit `fb7346a` ("security: revoke inherited PUBLIC function execution defaults") introduced an invalid delimiter `DO $` (single dollar) in `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql`, breaking `lib/supabase-default-acl.migration.test.ts` (`syntax error at or near "$"`) on the base's own CI. Fixed to `DO $$` in the merged branch; test now 2/2 pass. (Proposal file only — never applied to any connected project.)
- [x] Gates on the merged head: full vitest 394 files / 1992 tests (1990 pass, 2 pre-existing skips), eslint 0 errors, tsc clean, build green. No release gate, shared surface, DB flag or connected Supabase project changed.

## 2026-12-18 — merge of `main` into the Arena line (reconciliation, no gate flips)

- [x] Merged `origin/main` into the Arena branch and resolved every conflict by hand; no `--ours`/`--theirs` blanket choices. Main-only features were ported onto the Arena implementations: strict message identity (`selfSenderId`/`localParticipantIds` now require an active owner), owner-scoped post/message stores, the E3 local composer draft (`feed/composer-draft.ts`, resume banner, honest close copy, draft cleared only after a confirmed publish), `lib/post-publication.ts` submission idempotency and publication notices, in-flight profile-image upload guards, guest cold-start/`continueAsGuest(duringBootstrap)` bootstrapping, strict `safeHref`, Brain collaboration/workspace panels and the CSP/version/static-fallback server helpers.
- [x] Kept Arena-only work intact: `ProfilePatchSchema` + `lib/profile-patch`, note backgrounds and saved posts, the People-discovery entry points and follow safety rails, Circle administration, Settings/Profile source-rail honesty panels, and the `feature-smoke-test` `BASE_URL`/skip reporting.
- [x] Removed dead or fabricated Profile affordances flagged by `pages/profile-placeholder-controls.test.ts`: the hard-coded "Building things" status default and the non-functional Share Profile modal/QR dialog. The preview-only Set Status editor remains.
- [x] `lib/cold-start-content.ts` stays on the Arena version so no starter-post constant can return; `lib/message-identity.ts` combines main's owner requirement with the Arena helper surface, and `pages/MessagesPage.tsx` keeps main's reliability guards (stable retry ids, in-flight send lock, legacy data-URI scrubbing) while using the shared identity/limit helpers.
- [x] No release gate changed: `CONTENT_RELEASE_GATES.following` and `.legacyTopicDiscovery` remain `false`, `VITE_ENABLE_FOLLOWING_FEED` stays off, `/feed/following-v2` and `/api/discover/following` still fail closed, and all 27 server feature flags remain disabled.
- [x] Verification for the merge commit (run locally in the sandbox): `npx tsc -p tsconfig.json --noEmit` clean; `npx eslint .` 0 errors (5 pre-existing `react-hooks/set-state-in-effect` warnings from main's `BrainDrawer.tsx`/`BrainWorkspacePanels.tsx`); `npx vitest run --config vitest.config.ts` **449 files / 2266 tests passed** (pre-merge Arena baseline was 396 files / 2006 tests, so the merge adds main's suites with no failures); `npm run build` succeeded (client bundle + `dist/server.cjs`).
- [x] Merged into `main` via PR #145 (merge commit `67faee0`). Post-merge `main` CI run [51071528330](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/actions/runs/51071528330) passed all seven jobs: quality/build, PostgreSQL 17 UUID follow-counter concurrency, PostgreSQL 17 TSRG snapshot concurrency, PostgreSQL 17 binary comment-vote concurrency, encrypted disposable backup/restore, Docker runtime smoke, and Chromium/Firefox/WebKit browser E2E.
- [x] Three browser-E2E regressions surfaced only in CI and were fixed before the merge: the `Device only` badge on `post.localOnly` cards was restored, the profile Mentions/Favorites headings use main's wording (with the preview-only Set Status trigger gated to signed-in accounts), and the inline `<style>` in `ui/connection-loader.tsx` moved to `index.css` (it was the exact report-only CSP style violation). The report-only policy also no longer emits `frame-ancestors`, which browsers ignore with a console error in a report-only header.
- [x] `npm run test:e2e` was never run locally (it needs a live stack: Postgres + Redis + the built server). The browser suite ran in CI and passed.

## 22 December 2026 (continued) — Arena advancing base consolidated into the integration branch

- [x] Merged the 52 further Arena-base commits (PR #144 "audited member lifecycle and moderation" and its follow-ups) into `arena/a54b5754-brain-drain-redit` at `0a2a386`. The merge was clean (no conflicts).
- [x] The incoming slice adds the Circle member lifecycle: request decline, member removal, timed/permanent bans with stable expiry payloads, unban, join-time ban enforcement, capability-checked ban/audit reads, idempotent mutations, the `CircleMemberList` UI, moderation controls and history in the Circle admin workspace, plus the `20261222180000_circle_member_lifecycle_v1.sql` and `20261222190000_circle_moderation_read_v1.sql` proposals (repository-only; not applied to any connected project).
- [x] No release gate, source flag, DB feature flag or connected Supabase project changed; `CONTENT_RELEASE_GATES` following/legacyTopicDiscovery stay `false` and all 27 server flags stay disabled.
- [x] Verification on the merged head (`0a2a386`): `npx tsc -p tsconfig.json --noEmit` clean; `npx eslint .` 0 errors (6 pre-existing `react-hooks/set-state-in-effect` warnings in `BrainDrawer.tsx`, `BrainWorkspacePanels.tsx` and the base's new `CircleRootAdmin.tsx`); `npx vitest run --config vitest.config.ts` **451 files / 2291 tests passed** (up from 449/2266); `npm run build` green.
- [ ] Remaining PR work not integrated here (owned by other Arena branches that need their own review): PR #146 Circle invitations, PR #147 mutual matching, and the older draft PRs #141/#140/#139/#137/#136.

## 22 December 2026 (continued) — salvage of PR #140 hardening after PR #148/#149 merged

- [x] Merged the docs correction as PR #149 → `main` `62a8120`; post-merge `main` CI run 51085188869 passed all seven jobs (quality/build, PostgreSQL 17 follow-counter/TSRG/comment-vote concurrency, encrypted backup/restore, Docker smoke, Chromium/Firefox/WebKit E2E).
- [x] Triage of the five older open PRs found exactly three repo-side gaps that were genuinely absent from `main`; they were ported here rather than merging the stale branches:
  - `lib/local-post-prefs.ts` (+`lib/local-post-prefs.test.ts`) — defensive parsing of the `brainDrain_hiddenPosts` / `brainDrain_reportedPosts` localStorage arrays (malformed JSON, non-array, mixed types, 500-id cap, dedupe, blocked-storage write failure) through `lib/safe-storage.ts`. `feed/PostCard.tsx` and `pages/HomeFeed.tsx` previously did a raw `JSON.parse(...) as string[]` cast; they now use the helpers, and HomeFeed refreshes hidden ids on the same-tab custom event plus cross-tab `storage` events.
  - `scripts/prepare-cloudflare-assets.mjs` — `.assetsignore` now also excludes `*.ts`, `*.tsx`, `.env*`, `.dev.vars*`, `wrangler.*` (previously only `server.cjs`, `server.cjs.map`, `*.cjs`, `*.map`), and `CSP_FRAME_ANCESTORS` is parsed/validated with wildcard and non-HTTPS rejection, defaulting to `'self'` — matching the existing `api-server/src/lib/config.ts` rule set.
  - `tests/cloudflare-assets.test.ts` — new regression coverage for the above (there was no test for this script in `main`).
- [x] Verification in the sandbox: `npx tsc -p tsconfig.json --noEmit` clean; `npx eslint .` 0 errors (6 pre-existing `react-hooks/set-state-in-effect` warnings); `npx vitest run` **453 files / 2296 tests passed** (was 451 / 2291); `npm run build` green.
- [x] No release gate, source flag, DB feature flag, migration or connected project changed; no deployment; no secrets.

## 22 December 2026 (continued) — Supabase error-body parsing consolidated (salvage of PR #140, part 2)

- [x] Merged the local-post-prefs + Cloudflare asset guard port as PR #150 → `main` `a93cb74`; post-merge `main` CI run 51091278959 passed all seven jobs.
- [x] Added `parseSupabaseErrorBody` to `api-server/src/lib/http-errors.ts` (+ `api-server/src/lib/http-errors.test.ts`) and replaced the twelve duplicated inline `JSON.parse(error.body)` code/message extractors in `brain-collaboration.ts`, `brain-sync-experiment.ts`, `brains.ts`, `comments.ts`, `communities.ts`, `discover.ts`, `mentors.ts`, `messages.ts`, `stories.ts` and `vote-state-v2.ts`. Behavior is unchanged or strictly safer: the helper accepts both string JSON and pre-parsed plain-object bodies, returns `{ code: "", message: "" }` for malformed/non-object/array/non-Supabase errors, and never echoes the raw upstream body. `stories.ts` keeps its `null`-on-missing-code contract.
- [x] Verification in the sandbox: `npx tsc -p tsconfig.json --noEmit` clean; `npx eslint .` 0 errors (6 pre-existing `react-hooks/set-state-in-effect` warnings); `npx vitest run` **454 files / 2299 tests passed**; `npm run build` green.
- [x] Deliberately not ported from PR #140: the `feed/post-creator-config.ts` / `runtime/realtime-session-config.ts` extraction (pure refactor, no behavior gap), the 30k-user/HTTP simulation and benchmark scripts (not run in CI), and the 19 December status docs (`OWNER_EXECUTION_RUNBOOK`, `PAIN_POINTS_AND_PLAN`, `SCHEMA_RPC_CONTRACT_MATRIX`) which the 22 December survey and runbook supersede. No gate, flag, migration or connected project changed.

## 22 December 2026 (continued) — triage recorded on the five superseded PRs

- [x] Posted evidence-backed triage notes on the five stale open PRs (#141, #140, #139, #137, #136) against `main` at `5d59d25`, marking each superseded and identifying the three gaps that were ported (#150, #151). Each was left open for the owner to close — closing or merging is the author's decision.
- [x] Final state: `main` = `5d59d25` (PR #151), post-merge `main` CI run 51109679809 green on all seven jobs; `arena/a54b5754-brain-drain-redit` is identical to `main` (0 ahead / 0 behind), pushed, no open PR from this branch.
- [x] Release state unchanged throughout: NOT PRODUCTION-READY, `CONTENT_RELEASE_GATES.following` / `.legacyTopicDiscovery` false, `VITE_ENABLE_FOLLOWING_FEED` false, `/feed/following-v2` 503, all 27 server DB flags false in both projects, no migration applied to primary or staging, no deployment, no secrets. Owner-gated work (leaked-password protection, default-ACL correction, connected migrations, signed-JWT two-account acceptance, primary-derived backup/restore, branch protection, Cloudflare/Netlify secrets) remains blocked and is recorded as blocked.

## 22 December 2026 (continued) — final state

- [x] Merged the docs catch-up as PR #152 → `main` `37c29cd`; post-merge `main` CI run 51113947271 passed all seven jobs. README now states the last exact-verified baseline and that any later `main` merge carries its own post-merge run, so the note no longer goes stale after every documentation merge.
- [ ] Two open PRs remain from other Arena sessions and are not touched here: #146 `work/circle-invitations-v1` (Circle invitation lifecycle; its latest head `9433439` is currently failing Lint+Typecheck+Test+Audit+Build, so it is mid-edit) and #147 `arena/02300caf-brain-drain-redit` (mutual match; 7 of 8 jobs pass, `PostgreSQL 17 Mutual Match Two-Account Handshake Acceptance` fails).
- [ ] The five superseded PRs (#141, #140, #139, #137, #136) each carry a triage note; closing them is the owner's call.

## 22 December 2026 (continued) — closing state of the integration

- [x] `main` is now `6effabf` (PR #153). Post-merge `main` CI run 51117530157 is green on all seven jobs. The README baseline note is self-limiting from here on, so no further docs PR is needed merely because `main` advances.
- [x] Merged docs PRs on this line since the integration: #149 (`62a8120`, run 51085188869), #152 (`37c29cd`, run 51113947271), #153 (`6effabf`, run 51117530157). Code PRs: #150 (`a93cb74`, run 51091278959), #151 (`5d59d25`, run 51109679809). All seven jobs passed on each post-merge run.
- [ ] Still open, owned by other Arena sessions: #146 `work/circle-invitations-v1` (head `9433439`, currently failing Lint+Typecheck+Test+Audit+Build — mid-edit) and #147 `arena/02300caf-brain-drain-redit` (head `83f7f07`, 7 of 8 jobs pass, `PostgreSQL 17 Mutual Match Two-Account Handshake Acceptance` fails). Not touched here.
- [ ] Owner-gated work remains blocked and must not be faked: Supabase Auth leaked-password protection, `supabase_admin` default-ACL correction, connected primary/staging migrations and ledger drift, signed-JWT two-account acceptance, primary-derived DB+Auth+Storage backup/restore, GitHub `main` branch protection, and Cloudflare/Netlify secrets and deployment.

## 23 December 2026 — authorization audit + remaining codebase remediation (`arena/6d15e837-brain-drain-redit`)

- [x] Consolidated `origin/main` (`946bbb1`) into the active hardening workspace (`arena/6d15e837-brain-drain-redit`), preserving both lines' fixes (`content-authorization.ts`, `central_content_authorization_v1.sql`, `AUTHORIZATION_DATA_PATH_AUDIT_2026-12-18.md`, `PRIMARY_SCHEMA_RECONCILIATION_PLAN_2026-12-18.md`, `tests/fixes-regression.test.tsx`, `AuthContext.tsx` `guestIdRef` race guard, `BrainDrawer.tsx` settings/state fixes, `lib/csp.ts`, `lib/build-version.ts`, `feed/CommentThread.tsx` M-3 busy guard) with zero conflict markers.
- [x] **Finding M-1 & E5 (`community/CircleRootAdmin.tsx`, `community/CircleMemberList.tsx`, `community/circle-admin.interaction.test.tsx`):** Added synchronous re-entrancy ref + reactive in-flight `busyAction` lock (`disabled`, `aria-busy`, honest `"…"` pending labels) across every Circle admin and member mutation, plus explicit `window.confirm` guards on irreversible Circle Owner and stewardship transfers.
- [x] **Cloudflare Workers Free DO cleanup bound (`worker/rate-limit-counter.ts`, `worker/rate-limit-counter.test.ts`):** Bounded per-`/consume` cleanup and added shared-store call-count tests.
- [x] **Worker L-1 logging parity & Supabase error-body consolidation (`api-server/src/lib/request-logging.ts`, `api-server/src/app.ts`):** Unified fail-closed `503` warning logs and `parseSupabaseErrorBody`.
- [x] **Eliminated `react-hooks/set-state-in-effect` warnings & added Cloudflare DO benchmark (`lib/practice-scenario.ts`, `hooks/use-daily-challenges.ts`, `feed/DailyChallengesSection.tsx`, `scripts/cloudflare-capacity-benchmark.ts`, `docs/CLOUDFLARE_RUNTIME.md`):** Reconciled with `origin/main` PR #155 follow-up fixes while retaining zero lint warnings and default-off release interlocks.

## 2026-12-17 — profile initialization concurrency fix

- [x] Replaced the first-login profile `merge-duplicates` upsert with a plain insert and duplicate-readback. A concurrent first-login request can no longer overwrite an existing name, bio, or personal details with initialization defaults.
- [x] Added a focused HTTP regression in `api-server/src/routes/me.http.test.ts`; it failed against the old upsert by reproducing that overwrite and passes with the fix.
- [x] Verification: focused profile/auth selection **6 files / 50 tests passed**; full suite **557 files / 3,052 tests passed**; lint, typecheck, build, security audit, and RPC contract audit passed. No migration, connected data mutation, deployment, or release-gate change was made.
- [ ] Keep the dark-gated mutual-match schema compatibility review separate until the live schema and consent/tag-write behavior are reconciled; no schema or feature flag was changed here.
