# Changelog

## [Unreleased]

### Zero-trust audit remediation: P2 truthfulness + hygiene — 2026-12-18

Closes F10–F13 from `docs/ZERO_TRUST_AUDIT_2026-12-18.md` §0.1. Still no release gate flipped,
no shared surface enabled, no migration or deployment change.

- **F10 — message identity and attachments.** New `lib/message-identity.ts` owns the identity and
  size rules (`MAX_MESSAGE_CONTENT_LENGTH` 5000, `exceedsMessageContentLimit`, `selfSenderId`,
  `localParticipantIds`, `otherParticipantId`, `participantInitials`, `isOwnMessage`).
  `pages/MessagesPage.tsx` now takes the owner id from `useAuth` — no hardcoded `"me"` sender or
  participant remains — caps the body at the shared server limit (with a toast and `maxLength`), and
  the photo button refuses with a toast instead of stuffing a base64 data URL into `content`.
- **F11 — bug report honesty.** `ReportBugModal.tsx` labels the action **Save on this device** and
  says the report **has not been sent to support** (there is no upload endpoint). Comment in
  `api-server/src/routes/client-errors.ts` matches the 403 stub.
- **F12 — hygiene ledger.** `window.open` passes `"noopener,noreferrer"` (`RuntimeEngine.tsx`,
  `runtime/BrainChatRuntime.tsx`); 8 icon-only `Button`s gained aria-labels (`PostCard.tsx` ×3,
  `ProfilePage.tsx` ×4, `StoriesBar.tsx` ×1); the 4 uncleaned post-success timers now use a new
  `hooks/use-timeout.ts` (`useTimeout`, cancels on unmount); **every index React key is gone**
  (51 sites — `MissionsPage.tsx` milestone drafts and `EditProfileModal.tsx` repeatable rows carry
  stable editor ids instead of array positions); `scripts/supabase-probe.ts` has no `any`; both
  consent pages (`public/privacy-policy.html`, `public/terms-of-service.html`) are real HTML
  documents (dark/light, TOC, retention table, honest "not legal advice" footer) at the URLs the
  readiness checks expect.
- **F13 — dead code removed.** Deleted `lib/recommendations.ts` (+test),
  `hooks/use-recommendations.ts`, `lib/hive-mind.ts` (+its disabled-maintenance test). The one live
  helper, `countSourceLinks`, moved to a pure `lib/source-links.ts` with `hooks/use-comments.ts` as
  its only importer; `FeedMode` moved to `lib/types.ts`; `lib/cold-start-content.ts` is now just the
  banner helpers. `lib/confetti.ts` is unreferenced and kept. The Phase 0 writer guard was
  re-registered accordingly (hive-mind writers dropped, `reputation` moved to never-written; now
  **28 written / 22 never-written / 9 multi-writer** stores) and pins the retirement.
  Stale smoke-test assertions in `scripts/feature-smoke-test.ts` were rewritten, and the two
  unreferenced duplicate scripts `scripts/feature-smoke-test.outer.ts` and
  `scripts/backend-stress.outer.mjs` (tracked, referenced by no workflow, package script or doc)
  were deleted so they cannot drift from the real ones.
- Tests: new `lib/message-identity.test.ts` and `lib/hygiene.test.ts` (noopener, no index keys,
  icon-button names, timer hook, consent HTML, bug-report copy); updated writer guard,
  `hooks/use-comments-owner-scope.test.tsx` mock, `lib/related.test.ts` callers. Full suite:
  **363 files / 1827 tests**, eslint/typecheck/build clean, `security:audit` 0 vulnerabilities.

### Zero-trust audit remediation: P0 hardening + P1 local search/posts — 2026-12-18

All items from `docs/ZERO_TRUST_AUDIT_2026-12-18.md` §0.1, implemented after the user
confirmed the §10 questions. No release gate was flipped and no shared surface was enabled.

- **F3/F4 — PostgREST filter injection.** New `quotePostgRESTFilterValue()` in `api-server/src/lib/validators.ts` quotes a user-supplied operand per the PostgREST URL grammar (per the docs, reserved characters must be wrapped in double quotes; embedded `"`/`\` are backslash-escaped). Applied to `expertise` on `/api/experts`, to the `q` term (now **`plfts`** plain-text FTS, not `fts` `to_tsquery`, so operators are not parsed) and the `domain`/`make`/`model`/`part` rule filters on `/api/v1/search/skills`, and to the same-class `q` on `/api/v1/habits/search`.
- **F8 — stored-URL scheme injection.** `ProfilePatchSchema` now requires `^https?://` for `websiteLinks`/`socialLinks` (zod `.url()` alone accepted `javascript:`/`data:`/`ftp:`), and `pages/ProfilePage.tsx` renders both lists via the new `lib/safe-href.ts` `safeHref()` so a pre-existing bad row is plain text, never a live `href`. Also aligned the client `cleanUrls` cap with the schema (website 10 / social 20) so a valid edit cannot 400 the whole profile save.
- **F7 — query cache on account change.** `auth/AuthContext.tsx` reads the client via `useContext(QueryClientContext)` (no throw when mounted without a provider) and calls `queryClient.clear()` on sign-out and on any listener-reported account change.
- **F6 — owner-scoped reset.** `refreshLocalData(ownerId)` now delegates to `idb.clearOwnedLocalData(ownerId)`; `pages/SettingsPage.tsx` passes the active owner, refuses without one, reports the count, and the dialog copy states that other accounts/unowned legacy rows are preserved. The Phase 0 writer guard is updated to pin the stronger rule (no app module may call device-wide `idb.clearAll`).
- **F5 — fail-closed visibility.** `warnIfRateLimitStoreMissing()` logs one structured warning at boot in production when neither an injected store nor `REDIS_URL` is present (naming `REDIS_URL` and the 503 behaviour). Warn-only, never throws — dev and the Cloudflare Worker boot unchanged. Called from `server.ts` and the Netlify adapter.
- **F1/F9 — local search.** New read-only, owner-filtered `lib/local-search.ts` populates the active account's own Brains and posts in `pages/SearchPage.tsx` (the shared-search banner stays; the dead `useState` is removed). `hooks/use-database.ts` shares the visibility filter via `lib/local-brain-visibility.ts`.
- **F2 — your on-device posts.** New `hooks/use-my-posts.ts` module store + owner-verified delete, surfaced as a **Posts** tab on `pages/ProfilePage.tsx`. Registered in the Phase 0 writer guard (`posts` += `hooks/use-my-posts.ts`, with a written reason).
- **F14 — cross-account Brain exposure (found during the pass).** `BrainDrawer.tsx` `ConnectionsTab` and `lib/related.ts` listed/suggested every Brain and post on the browser with no owner filter. Both now filter through the shared `localOwnerId === ownerId` rule and take the active owner.
- Tests added: `validators.test.ts`, `postgrest-filter-escaping.http.test.ts`, `safe-href.test.ts`, `AuthContext.query-cache.test.tsx`, `data-maintenance.test.ts`, `settings-refresh-owner-scope.test.tsx`, `rate-limit.startup-warning.test.ts`, `local-search.test.ts`, `use-my-posts.test.tsx`, `related.test.ts`; new cases in `me.patch-schema.test.ts`, `habits.identity.http.test.ts`, `profile-patch.test.ts`, `netlify-function.test.ts`; updated `search-cache-privacy.test.ts` and the writer guard. Full suite: **363 files / 1823 tests**, lint/typecheck/build clean, `security:audit` 0 vulnerabilities.

### Deep revision: audience parity, sanitizer, owner-scoped clear, saved-posts race — 2026-12-18

- Fixed a user-visible parity defect: the sign-up wizard stored the gender audience under `personalDetails.genderVisibility`, the one key the Edit-profile accordion and Profile page never read (`audienceFor` reads `personalDetails.visibility.gender`). A new account that chose **Only me** therefore saw **Public** immediately afterwards. Sign-up now writes `visibility.gender`, `audienceFor` falls back to the legacy key so existing accounts keep their choice, and the next profile save migrates the value and drops the duplicate (blueprint §4.1's defect class, again).
- Hardened `buildProfilePatch` against the strict API schema. It previously promised nested filtering but let an extra key inside a `work`/`education` row, an audience outside `public|only_me`, or a 45-character gender reach `PATCH /api/me/profile` — rejecting the *whole* profile save. Rows now carry exact schema keys, `visibility` is a closed vocabulary, scalars are capped to the schema limits, and a test asserts the editor-shaped input always produces a schema-valid patch.
- One bio limit everywhere: `PROFILE_BIO_MAX` (250) is now shared by the editor field, `validateProfileDraft` and `ProfilePatchSchema` (was 250 / 250 / 1000), and an over-long bio is capped rather than 400-ing the patch.
- "Clear local browser data" now also removes the active account's `branches` (only with their owned parent Brain), `skills` (new `localOwnerId`, stamped from the source Brain; legacy ownerless rows kept), `realtime_sessions` (`hostUserId`) and `library_entries` (`curatedBy`). Other accounts' rows, orphan branches and legacy rows are preserved and pinned by tests.
- Fixed the saved-posts module store race: a load in flight (started by the mount effect) could overwrite an optimistic save or removal made while its IndexedDB read was pending, making the bookmark vanish until remount. A store revision now invalidates stale reads; both race cases fail without the fix.
- The deferred sign-up stash is now cleared only after the profile PATCH is confirmed (it used to be dropped before the request, losing the wizard's birthday/gender/phone on a network failure). A retry fills missing fields only, so it can never revert a name or value the user has since edited.
- The Edit-profile Family field now renders the parents and children inputs it advertised (it only rendered spouse and siblings).
- Corrected the Phase 0 store counts in this file, `PROGRESS.md` and the blueprint to the guard's actual registry: 29 written, 21 never written, 11 multi-writer.
- Tests: `lib/pending-signup.test.ts` (+6), `lib/profile-patch.test.ts` (+6), `lib/db.brain-transaction.test.ts` (+1), `hooks/use-saved-posts.test.ts` (+2), `auth/AuthContext.race.test.tsx` (+1), `api-server/src/routes/me.patch-schema.test.ts` (+1). Full suite: 353 files / 1776 tests, eslint/typecheck/build clean, `security:audit` 0 vulnerabilities. Audit recorded in `docs/DEEP_REVISION_2026-12-18.md`.

### Phase 0 safety rails: IndexedDB writer guard + typed badge authority — 2026-12-18

- Added `lib/idb-single-writer.guard.test.ts`, the blueprint §0/§8 Phase 0 source rail. It derives the entire IndexedDB write surface from `lib/db.ts` — 25 readwrite methods with their kind (store argument, composite helper, bulk clear) and all 50 declared stores — then AST-parses every application module, resolves store arguments through local constants, imported constants and object literals, and requires the result to equal a reviewed registry: 29 written stores, 21 declared-but-never-written stores, no unresolved call, and a written reason for each of the 11 stores that legitimately have several writer modules. Composite helpers (`saveBrainWithNodes`, `deleteLocalBrainBranch`, `saveMissionWithMilestones`, …) and the raw `readwrite` transactions in `lib/local-analytics-control.ts` are folded into the same writer map, so the rail covers more than `idb.*`. The file also pins that only the unwired `lib/brain-sync-local-experiment.ts` opens a second database, that bulk clears are reachable only from `lib/data-maintenance.ts` (AdminGateDialog; `profile`/`settings` excluded) and `pages/SettingsPage.tsx`, and that `lib/hive-mind.ts`'s legacy writers stay hard-disabled with `countSourceLinks` as its only live import. A throwaway second writer was confirmed to fail the rail before removal.
- Root-cause fix found while inventorying: `idb.clearOwnedLocalData` promised to delete "records explicitly owned by this account" but predated the parity-owned stores and skipped `saved_posts`, `boards`, `pins`, `pathways`, `daily_challenges` and `user_challenge_attempts` — so "Clear local browser data" silently left saved posts and collections behind. It now clears those rows by their explicit owner field, keeps other accounts' rows and unowned legacy rows, and is covered by a new case in `lib/db.brain-transaction.test.ts`.
- Blueprint §4.4 badge authority is now a type-level constraint, not prose. New `lib/badge-authority.ts` declares `BadgeAuthority` (`readonly authority: false`, `readonly adminAssignable: false`), the frozen `BADGE_AUTHORITY` value, and the shared copy constants the Circle surfaces render; `VerificationBadge` and `AchievementBadge` gained the literal `authority: false`. Compile-time anchors (`StaysFalse<T>`) make a widened `boolean` a `tsc` error (verified with `TS2344` when temporarily widened). `circleAdminTabs` attaches `badgeAuthority` to the Badges tab only, the panel renders from that derivation (`data-badge-authority="false"`), and `lib/badge-authority.test.ts` pins the values, the tab scoping, the role schema's closed enum, the member-list role options and that `lib/room-logic.ts` and the Circle role API never read a badge. Forged role strings (`"top voice"`, `"admin"`) grant nothing.
- `docs/FB_PARITY_BLUEPRINT.md`: §4.4 marked RESOLVED, §8 Phase 0 and Phase 1 marked implemented, header status updated to Phases 0–7.
- Tests: `lib/idb-single-writer.guard.test.ts` (10 tests), `lib/badge-authority.test.ts` (10 tests), `lib/db.brain-transaction.test.ts` (+1 case) and one new assertion in `community/circle-admin.interaction.test.tsx`. Full suite: 353 files / 1758 tests, `npx eslint .` clean, `npm run typecheck` clean, `npm run build` clean, `npm run security:audit` 0 vulnerabilities.

### Group-style Circle page + labelled member directory — 2026-12-17

- The Circle sheet now opens on a group-style header: a cover strip, a large Circle avatar, the name, and one line of privacy · member count · your membership state. Member presence is drawn from the Circle's own `memberNames` (with a real `+N` for the remainder of `memberCount`) — no placeholder faces.
- Role labels moved into one vocabulary, `lib/circle-admin.ts`: **Steward** (Admin: settings, roles, approvals), **Curator** (Can approve join requests), **Contributor** (Can post and check in), **Observer** (Read-only member). The Circle page and the admin sheet both read from it, so the same member is never called two things.
- The admin sheet's tabs are now `Circle info`, **Admin tools**, **Members**, `Circle settings`, `Tags`, `Badges`, `Add features`. The old Roles and Review-queue tabs were replaced: role management belongs on the member list, review counts belong on the dashboard.
- **Admin tools** shows real counters only: **Join requests** (pending rows in the member directory) and **Members** with its steward/curator split, both derived from the fetched directory — and shown as `—` with a reason when the shared Circles gate is closed. Reported content, moderation alerts, potential spam and scheduled posts are listed with a plain reason and never a number, because none of them are measured server-side.
- **Members** lists active members grouped Stewards → Curators → Contributors → Observers, each row labelled with an initials avatar, display name, `@username`, a role chip and its capability line. Pending requests stay in their own section, so an unapproved person never appears as a member.
- Stewards can change a member's role from the row itself (`role="combobox"` selects with an `aria-label` naming the handle) and can promote a member to steward through the transfer action; curators and members never see those controls. Both actions route through the existing `promoteToCurator` / `makeObserver` / `transferStewardship` hooks rather than writing local state.
- When the shared-Circles gate is closed, the Members tab says so ("Shared Circles are disabled in this build") instead of rendering an empty list.
- Tests: `lib/circle-admin.test.ts` covers the label vocabulary, grouping order, pending exclusion, counters and every unavailable reason; `community/circle-member-list.render.test.tsx` (new) pins the rendered labels and conditional controls; `circle-admin.render.test.tsx` and `circle-admin.interaction.test.tsx` cover the new tab set, the labelled list, the dashboard counters and a role change performed through the row's select.

### Circle settings backend + end-to-end integration — 2026-12-17

- Added the gated `PATCH /api/communities/:id/settings` endpoint (behind `requireSharedCircles`, `requireAuth`, `requireMappedIdentity`). It accepts `name`, `description`, curated `tags` (max 2) and `privacy` (`public | restricted`), rejects unknown or forged fields, and returns the mapped Circle so the client can confirm the change landed.
- The curated tag taxonomy now lives in one place (`lib/circle-admin.ts`) and is imported by the API, so creation and editing cannot drift apart. `POST /api/communities` enforces the same taxonomy and cap; a Circle can no longer be created with free-text tags its own editor would drop.
- Invite-only privacy is refused on every path — client helper, hook and endpoint — because there is no verified invitation workflow to back it. The Circle settings panel offers **Public** and **Approval required** with plain-language explanations and saves through `updateCirclePrivacy`, which writes to IndexedDB locally and to the gated endpoint for shared Circles.
- Shared-Circle details, tags and privacy no longer throw "not implemented": `hooks/use-communities.ts` routes them to `updateSharedCommunitySettings`, and the client rejects a 200 that does not echo the requested change. The RPC they call (`update_community_admin_v1`) stays proposal-only in `supabase/proposals/circle_admin_v1.sql` — unapplied, and unreachable while the gate is closed.
- Tests: `communities.settings.http.test.ts` (gate refusal, validation, 403, success mapping, 503), `lib/api/communities-settings.test.ts` (PATCH shape + confirmation), plus updated admin, taxonomy and interaction tests.

### Parity verification pass — 2026-12-17

- Closed the last two defects from the comparison: `Community.privacy` is now the single source of truth for visibility (`getRoomVisibility` derives the label from it and only reads a stored `visibility` when no privacy value exists), and the profile **Set Status** dialog no longer offers controls that save nothing — its expiration, visibility and Busy Mode inputs are disabled with a written reason and the action is labelled **Preview Status**.
- Circle creation now uses the same curated 2-tag taxonomy as the Circle admin sheet. Previously a new Circle could be created with free-text tags that its own editor would have silently dropped on the next save.
- About now shows an **Only me** chip on location, birthday, gender and relationship — the same treatment the phone row already had — so the audience the accordion writes is visible where it is read.
- Removed `isVisibleToViewers`: this app only ever renders the owner's own profile, so the helper implied a viewer-enforcement guarantee that does not exist.
- Verified end to end: `npm run typecheck`, `npm run lint`, `npm test` (346 files / 1693 tests), `npm run build`, and the preview host serving `/`, `/login`, `/saved`, `/profile`, `/community` with 200 while a non-allowlisted `Host` still gets 403.
- `docs/FB_PARITY_BLUEPRINT.md` now carries the final status plus a §10 list of known gaps and where the UI states each one.

### Circles admin restructure + gated backend prep — 2026-12-17

- Rebuilt the Circle admin sheet around the reference group IA: **Circle info** (privacy explained in plain language, description, charter, tags, members row, copy-link, plus explicitly unavailable activity log / cover photo / Circle status rows), **Circle settings** (basic info, charter, membership, manage discussion), **Roles**, **Review queue**, **Tags**, **Badges** and **Add features**.
- Added `lib/circle-admin.ts` so tab availability lives in one tested place: stewards get every tab, curators get the ones they can act on and a written reason where they cannot, plain members never see settings or tags, and non-members see info only. Tabs are locked with a reason rather than shown as dead controls.
- New local mutations `updateCircleDetails` (name + description) and `updateCircleTags` (curated taxonomy, max 2) in `hooks/use-communities.ts`. Both refuse on shared Circles instead of pretending to persist, because no server endpoint exists.
- Recorded the three missing server capabilities — details update, tags update, and a properly authored `community_rules` table — in `supabase/proposals/circle_admin_v1.sql`, marked PROPOSAL ONLY and never applied.
- Badges stay `authority: false`: the panel states that badges come from missions and contributions, that stewards cannot mint, grant or revoke them, and that no member badge count is fabricated.
- Add features lists Events, Files, Learning units and Polls as named gaps with reasons instead of inert switches; the review queue shows real pending requests when the member directory is reachable and says why it is empty otherwise.
- Tests: `lib/circle-admin.test.ts` (tabs per role, privacy copy, tag cap, review split), render and interaction tests for the sheet, and source guards that the server-gap copy cannot silently disappear. Suite green.

### Edit-profile accordion + profile write hardening — 2026-12-17

- Rebuilt the Edit profile dialog as a single upload-style accordion (Intro, Category, Personal details, Contact info, Work, Education, Hobbies, Interests, Travel, Communities, Badges) matching the reference flow's information architecture in MindSpool's own styling.
- Added `lib/profile-patch.ts`, the one sanitiser between any caller and `PATCH /api/me/profile`: it strips local-only fields (`id`, follower counts, `bookmarkedPostIds`), drops empty strings and non-HTTPS URLs, clamps list lengths and empties, and refuses to send an empty patch. `AuthContext.updateProfileData` now routes every write through it, so the strict server schema can no longer 400 a save.
- `ProfilePatchSchema` grew the accordion's fields — `work`, `education`, `hobbies`, `places`, `interests`, per-field `visibility` and `family.relationship` — all inside the existing `personal_details`/`family` jsonb. No migration, no new columns. Unknown keys still fail.
- Per-field audiences are limited to `public` and `only me`: MindSpool has no friends graph, so a "friends" audience would be a promise the app cannot keep. The constraint is enforced on this app's own surfaces, not by a server-side visibility engine — stated plainly rather than overclaimed.
- The old tabs advertised two things that were purely cosmetic (a timezone `<Select>` with no handler and "Open to Work"/"Hire Me" switches with no state). Both were removed instead of being made to look persisted.
- Profile **About**: now shows work, education, hobbies (including pets and instruments), interests, places travelled, contact info (phone marked "Only me"), relationship status and the gender audience badge.
- Draft validation runs before the save request, so an empty display name or a malformed link becomes a field-level message instead of a silent failure. `onSave` is awaited and failures surface as an error toast — no false success.
- Tests: `lib/profile-patch.test.ts` (key-for-key parity with the server schema), two new `me.patch-schema.test.ts` cases, plus render and interaction tests for the accordion. Suite is 341 files / 1650 tests.

### Saved screen + bookmark persistence fix — 2026-12-17

- Added `/saved`: **Saved items** and **Collections** tabs, an All-types filter, and Today / Past Week / Past Month / Earlier grouping with per-row overflow (add to collection, copy link, remove). Reachable from the desktop sidebar and the mobile More sheet.
- Fixed a real defect: the bookmark button used to PATCH the entire profile document, which the strict `/api/me/profile` schema rejects, so signed-in saves always failed and were never returned by the server. Saves now live in a dedicated `saved_posts` IndexedDB store (DB v22) through one store module (`hooks/use-saved-posts.ts`), shared by every `PostCard` and the Saved page.
- Legacy `profile.bookmarkedPostIds` values are imported exactly once per account, including ids whose post is no longer cached (shown as "Not available on this device" rather than dropped). A per-account marker prevents removed saves from reappearing.
- Collections reuse the existing `Board`/`Pin` model; `useBoards` gained an on-demand `loadPins(boardId)` reader. The unused `bookmark_collections` store and `BookmarkCollection`/`BookmarkItem` types are marked deprecated instead of deleted (deleting an IndexedDB store forces a destructive upgrade).
- Copy is honest about scope: saves are device-local because there is no bookmark column server-side and shared-post surfaces remain gate-closed.
- Version-pinned test assertions (`DB_VERSION = 19`, `... toBe(21)`) were made version-agnostic so additive stores stop breaking them.

### Auth startup rebuild + account-creation wizard — 2026-12-17

- Replaced the single-card sign-in screen with a responsive startup screen following the reference flow's information architecture (language row, product mark, one primary action, outlined secondary action, guest escape hatch, legal footer) in MindSpool's own palette. No Meta branding is used anywhere.
- Added `auth/SignupWizard.tsx`: name → birthday → gender + audience → credentials → consent, one decision per screen, with a progress bar, per-field validation and an explicit "Log in" escape hatch.
- The wizard hands off to the existing `OnboardingFlow`; it does not duplicate interests, personality or experts.
- Birthday, gender audience and an optional phone number are persisted into the existing `personal_details` jsonb through `PATCH /api/me/profile` — no migration, no schema drift. `ProfilePatchSchema` now accepts `genderVisibility` (`public | only_me`) and `phone`.
- Added `lib/signup-validation.ts` (email/password/name/birthday/minimum-age/phone rules) and `lib/pending-signup.ts`, which carries wizard answers across Supabase email confirmation and only re-applies them for the matching address.
- Sign-in errors are now inline and field-scoped instead of toast-only.
- Development host allowlist: `*.e2b.app` preview hosts are accepted through `server.allowedHosts` (with `ALLOWED_DEV_HOSTS` for extras). `allowedHosts: true` is still rejected — the security test continues to assert hostname validation stays on.

### Supabase Auth-only consolidation — 2026-12-07

- Supabase Auth is the sole active authentication provider for signup, sign-in, OAuth, session refresh and recovery. API bearer tokens are verified against Supabase Auth; verified Supabase UUIDs are the canonical application identities.
- Removed Firebase Auth, Firestore and Firebase Storage runtime modules and Firebase project configuration from the active branch. Historical migration files and audit reports remain for traceability and must not be treated as live provider dependencies.
- Kept shared posts, comments, voting, Stories, messaging and TSRG behind default-off deployment/database gates pending real two-account staging, recovery and authorization verification.
- Added bounded keyset pagination for comment threads and a client “Load older comments” action.
- Added a server-side weighted-vote gate that also requires the matching shared-post or shared-comment feature state.
- Corrected weighted agreement evidence-mass arithmetic so an additional independent agreeing position cannot reduce the agreement lower-bound heuristic.
- Hardened Story media deletion: only unpublished registered uploads may be queued for the durable cleanup worker; published Story attachments cannot be deleted through the upload cleanup endpoint.

All notable changes to MindSpool are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added — Production readiness (this iteration)

- **Graceful shutdown** — SIGTERM/SIGINT handler drains in-flight requests (10s timeout) before exit; uncaughtException/unhandledRejection handlers log + exit for clean restart.
- **`/api/ready` readiness probe** — checks Supabase connectivity (2s timeout) and returns 503 if not ready. Distinct from `/api/healthz` liveness probe.
- **Maintenance mode** — `MAINTENANCE_MODE=true` env var returns 503 on all routes except `/api/healthz`.
- **Expanded `.env.example`** — every env var documented with safe defaults.
- **Dockerfile** — multi-stage build (node:22-alpine), non-root user, tini PID 1, healthcheck. Image ~180MB.
- **`.dockerignore`** — excludes node_modules, dist, .git, logs, backups from build context.
- **`docker-compose.yml`** — single-service compose with resource limits, restart policy, log rotation.
- **GitHub Actions CI** — install → typecheck → test → audit → build → Docker build → smoke test → deploy-to-staging. Cancel-in-progress on same branch.
- **k6 load test** — smoke/load/stress/spike stages with custom metrics (feed latency, health latency, error rate).
- **Supabase backup script** — `pg_dump` to timestamped gzip file, 30-backup retention.
- **Supabase seed data** — 6 default topics (AI Safety, Health, Finance, Career, Relationships, Creativity).
- **README.md, DEPLOYMENT.md, RUNBOOK.md** — full operational documentation.
- **Service worker v4** — bumped cache version to purge stale dev-mode caches that broke browser preview.
- **`/notifications` empty state** — illustrated CTA (BellOff icon + "Browse the feed" button) replacing bare "No notifications found."

### Fixed

- **CRITICAL: `server.ts` hardcoded `PORT=3000`** — now reads `process.env.PORT` with 3000 fallback. Previously broke PaaS deploys (Render/Railway/Fly inject PORT).
- **CRITICAL: Build failed — `recharts` missing from `package.json`** — `ProfileJourneyChart.tsx` dynamic-imports recharts but it wasn't installed. Added `recharts@^2.15.0` to dependencies.
- **HIGH: IDB write durability** — `idb.put()`/`delete()`/`clear()` resolved on `request.onsuccess` (fires on queue, not commit) instead of `tx.oncomplete`. Caused silent data loss on transaction abort. Fixed all 3 methods.
- **HIGH: Service worker offline fallback returned `null`** — `.catch(() => cached)` referenced a null `cached` variable when no cache existed. Now falls back to cached index.html or a 503 Response.
- **HIGH: `X-Frame-Options: DENY` blocked iframe preview** — changed to `SAMEORIGIN` + added `frame-ancestors 'self'` to CSP. App now loads in iframe-based preview environments.
- **MED: Notification analytics blocked cache invalidation** — `await trackEvent` inside mutationFn caused the entire mutation to reject on analytics failure, leaving notifications stuck "unread" in UI. Analytics is now fire-and-forget.
- **MED: StoriesBar interval recreation** — `progress` in effect deps caused ~100 interval teardown/recreate cycles per 5s story. Fixed with ref-mirror + visibilitychange listener.
- **MED: StoriesBar markAsViewed loop** — IDB write fired every time `groupedStories` re-derived. Fixed with session-scoped Set.
- **MED: Post-vote optimistic UI** — added `onMutate` for instant cache update; `onError` only rolls back on local failures (POST_NOT_FOUND, IDB_WRITE_FAILED), not transient network errors.
- **MED: BrainChatRuntime session resume** — closing the dialog mid-run discarded progress. Now persists to sessionStorage; reopen resumes where you left off.

### Security

- **CSP + X-Frame-Options** tuned for preview environments while maintaining clickjacking protection.
- **npm audit fix** reduced vulnerabilities from 7 to 6 (remaining are firebase-internal @grpc/grpc-js, require firebase major upgrade — documented as known risk).
- **No secrets in code** — only public Firebase client config (safe by design; security via Firestore Rules). `.gitignore` excludes `.env*`.

## [0.1.0] — Pre-release

### Initial features

- Local-first PWA with IndexedDB (17 stores, DB v17)
- Decision-brain editor with node graph (question → outcome tree)
- Social feed with posts, comments, reactions (upvote/downvote/repost)
- 4-river comment system (Facts, Experience, Debate, Breakthrough)
- Hive-Mind maintenance (14-day pruning, 30-day fossilization)
- Provenance chain (SHA-256 signed edit history)
- Confidence scoring (0-100 transparent formula)
- Dispute resolution workflow
- Stories bar (24h expiring notes)
- Missions + milestones + XP + streaks
- Personality test
- Community circles with check-ins
- Pathways (scenario-based learning)
- Firebase Auth (Google popup + guest mode)
- Optional Supabase cloud sync
- SSR routes for SEO (/verify/:userId, /brain/:brainId, /verify/record/:recordId)
- Service worker (offline shell + cache-first assets)
- 223 unit tests (14 test files)
