# Changelog

## [Unreleased]

### Mutual matching — production-readiness hardening (shipped dark) — 2026-12-18

- Mounted `/api/matches` on the **auth-tier rate limiter** in `api-server/src/app.ts` (default 20 req/min/IP) — every matches route verifies a Supabase access token and the write routes hit PostgREST, exactly the budget the auth tier exists for; abuse now gets cheap 429s before any database work instead of consuming the public-read allowance.
- Handshake outcomes are now structured-logged server-side (`outcome`, `initiator`, `counterpart` — pseudonymous UUIDs only): the `confirmed` case is precisely where `trust_score` moved, and blocked attempts are visible for audit without any trust value ever leaving the database.
- Added `lib/mutual-match-migration-sequence.test.ts` — the disposable production-apply rehearsal: the three mutual-match migrations applied in their exact order from a pristine fixture, schema checked after each step (so a dependency gap surfaces at the step that introduced it), a working bilateral handshake on the assembled schema (initiate → confirm → trust 0.55), and an idempotent full-trio re-run that must not flip the flag.
- Added `tests/e2e/mutual-match.spec.ts` (runs in CI where browsers exist): HomeFeed renders no Daily Top Mutual Matches module in default builds (gates-off), and `GET /api/matches/daily` + `POST /api/matches/handshake` both answer `404 FEATURE_DISABLED` with `no-store` before any auth work — pinning the fail-closed dark contract against the production server.
- `.env.example` now documents `SUPABASE_MUTUAL_MATCH_ENABLED=false` + `VITE_ENABLE_MUTUAL_MATCH=false` with the sync note, and `MUTUAL_MATCH_ENABLEMENT_RUNBOOK_2026-12-18.md` captures the full four-gate model, ordered migration apply + SQL verification, staged enablement sequence, instant no-schema rollback, and an explicit verified-here vs. owner-window split. All four gates remain closed.

### Mutual matching — Phase 3: Confirm Mutual Help handshake + Daily Top Matches module — 2026-12-18

- Added source-only migration `20261218140000_mutual_match_handshakes_v1.sql`: the `mutual_handshakes` table with one row per unordered account pair (`user_low_id < user_high_id`, PK), four safety CHECKs (pair order, initiator membership, status vocabulary, `confirmed ⇔ confirmed_at`), a reverse-side index, hard preflights on `profiles.trust_score` + `user_blocks`, and fail-closed privileges — RLS enabled with zero policies, all browser-role grants revoked, service-role only. The service-role-only `mutual_handshake_v1(p_caller, p_other)` RPC performs the bilateral handshake: bilateral block guard first (returns `blocked`, no writes), then a row-locked confirm path that is the only place trust moves — `pending → confirmed` bumps `trust_score` by a fixed `+0.05` on both sides capped at `LEAST(…, 1.0)`, exactly once per pair regardless of click ordering (two-pass loop settles simultaneous clicks); initiating, repeat-initiating and re-confirming never move trust. Outcomes: `initiated` / `already_pending` / `confirmed` / `already_confirmed` / `blocked`. Unapplied pending the owner's migration window.
- New `POST /api/matches/handshake` behind the full house gate chain (404 shippable-config first, auth, mapped identity, `mutual_match_v1`, no-store): validates a single UUID (`400 INVALID_HANDSHAKE`, self-handshake refused), pre-checks both profiles (`409 PROFILE_REQUIRED` / `404 MATCH_NOT_FOUND`), and maps RPC outcomes to `200 {status: initiated|confirmed|already_confirmed}` or `403 HANDSHAKE_BLOCKED`; unknown outcomes and Supabase failures → 502. `trust_score` is never serialized on any route.
- `GET /api/matches/daily` now attaches a `handshake` field to every ranked item (`none` | `pending_mine` | `pending_theirs` | `confirmed`) via a bidirectional pair read — deliberately fail-soft: a handshake read failure logs and degrades rows to `none` (the Confirm button still works) instead of failing the ranking the user came for. The route's `Cache-Control: no-store` keeps this per-user state out of intermediate caches.
- Client ship-dark gating: `lib/env.ts` gains `features.mutualMatch` (`VITE_ENABLE_MUTUAL_MATCH`, default off); `hooks/use-matches.ts` provides `useDailyMatches` (query parked with zero fetches whenever the API, flag, or signed-in non-guest owner gate is off; a server 404 resolves to `[]` so upstream gate drift also renders dark) and `useConfirmMutualHelp` (POSTs the pair, validates the server outcome, invalidates the daily list so pressed state comes back authoritative).
- HomeFeed gained the **Daily Top Mutual Matches Nearby** module (`feed/DailyTopMatches.tsx`, mounted directly after DailyChallenges with no wrapper chrome): per match it shows avatar, display name, `@username`, two-way badge, percentage score, distance, up to three server-authored match reasons, matched-tag chips, and the bilateral **Confirm Mutual Help** control — `none`/`pending_theirs` → confirm button (the other side's click settles the pair), `pending_mine` → disabled "Request sent", `confirmed` → check badge; errors surface as destructive toasts. Per the locked Phase 3 decision the module renders **nothing at all** when any mutual-match gate is off or the ranked list is empty — no teaser, no empty-state copy.
- Tests: PGlite handshake-migration suite (10 tests: all four CHECKs, RLS-on/zero-policies/no-browser-grants, service-role-only RPC, initiate → confirm-once trust bumps with cap at 1.0, bilateral block refusal, self-handshake rejection, idempotent re-run with no flag seed); `matches.http.test.ts` extended to 36 tests (handshake gate chain incl. 404/401/503, 400/409/404, 403 blocked, initiated/pending/confirmed mappings, 502 paths, daily `handshake` field per state, fail-soft degradation, no trust serialization); `hooks/use-matches.test.tsx` (11 tests: every gate parks the query without a fetch, 404 → dark `[]`, payload/error mapping, POST contract, invalidation, guest/gate-off mutation refusal); `feed/daily-top-matches.test.tsx` (9 tests: strict hidden rendering for undefined/empty lists, card content and distance formatting, all four handshake states, click wiring, destructive toast); HomeFeed placement pin for the mount and the no-wrapper rule.

### Mutual matching — Phase 2: deterministic matching engine + API routes — 2026-12-18

- Added the pure-TypeScript matching engine in `lib/mutual-match/` (zero AI cost, no network): `score.ts` implements the master formula `MatchScore = 0.45·MutualUtility + 0.25·ProximityScore + 0.15·OCEAN_And_Style + 0.10·ChronotypeOverlap + 0.05·TrustScore` with bidirectional offer/need overlap (2× both-directions bonus, capped at 1), BFI-10 normalization (1–5 → 0–1, emotional stability = inverted neuroticism, out-of-range rows → neutral), C/A similarity-weighted + E complementarity OCEAN compatibility, cosine chronotype overlap, H3 res-8 proximity decay and an EigenTrust-style clamped trust component; `communication.ts` is the stylometric vector (avg sentence length, question ratio, expressiveness, lexical diversity — 4 floats in [0,1], texts under 5 words → null) with the spec'd EMA α = 0.2 and inverse-Euclidean similarity; `proximity.ts` wraps h3-js (cells from lat/lng, grid distance that degrades to null instead of throwing across hemispheres, res-6/res-8 one-ring expansion, neighbourhood-scale distance); `activity.ts` handles the 24-bucket histogram (non-mutating increments, 10 000 cap, unusable stored values → neutral null).
- Added source-only migration `20261218130000_mutual_match_signals_v1.sql`: additive `comm_vector real[]` / `hourly_activity integer[24]` / `h3_res8` / `h3_res6` / `trust_score numeric(3,2)` columns with shape+range CHECKs, partial H3 indexes, the default-off `mutual_match_v1` server flag (preserved on conflict), the service-role-only atomic `bump_hourly_activity(uuid, smallint)` RPC, and the service-role-only `mutual_match_candidates_v1` candidate-pool RPC (indexed offer/need overlap either direction ∨ res-6/res-8 ring membership ∨ full discoverable set when the caller has no signals, with bilateral `user_blocks` exclusion enforced in SQL and a hard migration preflight on `user_blocks`). No browser-role grants; unapplied pending the owner's migration window.
- New API routes (`api-server/src/routes/matches.ts`), all behind the full house chain — source gate `CONTENT_RELEASE_GATES.mutualMatch` + `SUPABASE_MUTUAL_MATCH_ENABLED` env flag + `requireServerFeature("mutual_match_v1")` + auth + mapped identity, `Cache-Control: no-store`: `GET /api/matches/daily?limit=1–25` (default 10) returns the deterministic top-N ranked list with score, breakdown, matched tags, rounded distance and explain-match reasons — raw comm vectors, H3 cells, histograms and trust never serialize; the candidate RPC failing fails closed with 503. `POST /api/matches/geo` converts a one-time browser geolocation opt-in to H3 res-6/res-8 cells only (raw coordinates are never stored or echoed; invalid input → 400, missing profile → 409). `POST /api/matches/activity` bumps one chronotype bucket for a bounded local hour 0–23 (missing profile → 409).
- Stylometry write path: `api-server/src/lib/stylometry.ts` records the EMA on bio, post and comment writes (gated on the source + env flags, skipped for idempotent replays and unchanged bios, failures swallowed so a user's write never breaks), with `normalizeCommVector` coercing stored vectors defensively.
- Tests: four engine suites (61 tests pinning weights, bonus caps, neutral fallbacks, determinism), PGlite signals-migration suite (17 tests: defaults, CHECKs, indexes, flag seed + preservation, idempotency, both RPCs incl. bilateral block exclusion and grants), `matches.http.test.ts` (23 tests: full gate chain, ranking with reasons, privacy (no raw signals), determinism, fail-closed RPC, geo/activity contracts), `stylometry.test.ts` (10 tests), stylometry hook coverage in the posts/comments/me HTTP suites, and updated pinned counts (`content-release-gates`, `config.release-gates`, migration-chain flag total 27 → 28).

### Mutual matching — Phase 1: Offers & Needs profile fields — 2026-12-18

- Added the source-only migration `20261218120000_mutual_match_profile_fields_v1.sql`: three additive `text[]` columns on `profiles` (`offers_tags`, `needs_tags`, `accessibility_tags`, all defaulting to `'{}'`) with GIN indexes for index-backed overlap prefiltering. No column grants are added for browser roles — the tags stay readable/writable only through the authenticated API server, and the migration remains unapplied pending the owner's reviewed migration window (AGENTS.md §2).
- New `lib/match-tags.ts` holds the single normalization both sides compare against: NFKC → trim → lowercase → whitespace to `_` → drop non letter/digit/`_`/`-` → cap at 40 chars, list capped at 30 with dedupe. The client normalizes in `buildProfilePatch` and the API normalizes again before the row write, so a hand-crafted PATCH can never store a form the matcher would read differently from the editor.
- `PATCH /api/me/profile` accepts `offersTags`, `needsTags` and `accessibilityTags` (bounded arrays; clearing to `[]` is a legitimate save), selects and returns them on `GET /api/me/profile`, and initializes them for new profiles.
- Edit Profile gained an **Offers & Needs** accordion section with three chip inputs (What I can offer, What I need, Accessibility & trust preferences): Enter/comma adds a custom normalized chip, backspace on an empty input removes the last chip, curated suggestions autocomplete without constraining custom tags, and a 30-tag cap disables the input at the limit.
- Tests: `lib/match-tags.test.ts` (normalization, dedupe, caps, untrusted payloads, suggestion vocabulary already normalized), `lib/mutual-match-profile-fields.migration.test.ts` (additive defaults, API write path, GIN indexes, zero browser-role column privileges, idempotent re-run), extended `profile-patch` contract + `ProfilePatchSchema` bounds tests, and Edit Profile render/interaction coverage for the new section (normalized chip on save, suggestion pick, duplicate refusal, list independence).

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
