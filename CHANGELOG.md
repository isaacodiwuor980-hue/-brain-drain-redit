# Changelog

## [Unreleased]

### Deep UI inspection & bug fixes across Navigation, Circles, Settings, and Comments — 2026-12-28

- **Navigation & Mobile Drawer (`layout/AppShell.tsx`, `layout/MobileNavDrawer.tsx`):** Skipped false dirty-navigation prompts when clicking the exact active route, added `type="button"` to the floating scroll-to-top control, and prevented `MobileNavDrawer` close focus-restoration from yanking focus away when `UnsavedChangesDialog` opens.
- **Circles & Circle Creation (`pages/{CommunityPage,CirclePage}.tsx`, `community/CreateCircleDialog.tsx`, `lib/safe-href.ts`):** Preserved `#invite=` tokens in `CircleView` state across `window.history.replaceState` URL scrubbing so invitation previews and `acceptInvitation` remain active across re-renders; deduplicated `<TabsTrigger value="connections">` inside `CommunityPage`; converted Circle `CreateCircleDialog` privacy cards into keyboard-accessible `role="radio"` buttons inside `role="radiogroup"`; added `type="button"` / `aria-label` / `aria-pressed`, Enter-to-submit `<form>` wrappers, and double-submit guards on check-in forms; isolated disabled `MembershipButton` clicks on Circle cards; and validated cover image URLs with `safeCssImageUrl` before CSS `url(...)` interpolation.
- **Settings (`pages/SettingsPage.tsx`):** Initialized `activeSection` to `"account"`, added `Diagnostics` (`#developer`) to desktop sidebar navigation without duplicating the `Developer & Diagnostics` accordion button label, cleared `window.__isAppDirty` prior to `window.location.reload()` in `handleRefreshData`, normalized saved `displayName` consistently to prevent re-dirty flicker, labeled the `Push Notifications` switch (`aria-label`), and added a collapsed helper summary on `#advanced`.
- **Comments & Thread Modal (`feed/{CommentThread,CommentThreadModal,PostCard}.tsx`):** Extracted `CommentNode` to module scope so typing in inline replies/edits preserves DOM identity and cursor focus across keystrokes; fixed depth-3 auto-collapsed subtree `aria-expanded` / chevron / single-click toggle consistency; added `aria-label` + `aria-expanded` on inline Reply buttons; forwarded `postAuthorId={post.userId}` from `PostCard` and removed `CommentThreadModal`'s `"me"` default; and wrapped clickable `mediaUrls` attachments in accessible `<button>` triggers (`tests/{comment-and-circle-ui-regression,settings-and-shell-regression}.test.tsx`, `lib/safe-href.test.ts`).

### Upstream `PR #163` sync, HomeFeed/CommandPalette accessibility, and script/analytics stream cleanup — 2026-12-28

- **Production HTML rebuild sync (`PR #163`, `lib/production-index.ts`, `server.ts`, `tests/production-index.test.ts`):** Merged `origin/main` (`c738ed2`) to read `dist/index.html` per request with CSP nonces and fail honestly (`503`) during rebuild windows instead of caching boot-time HTML snapshots.
- **Accessibility & transport/stream cleanup (`pages/HomeFeed.tsx`, `ui/command-palette.tsx`, `lib/analytics.ts`, `server.ts`, `scripts/{acceptance-two-account,feature-smoke-test,cloudflare-capacity-benchmark}.ts`, `scripts/{supabase-staging-auth-smoke,backend-stress}.mjs`):** Converted HomeFeed's create-post trigger to a single `<button type="button">` without nested interactive elements, routed CommandPalette backdrop click and dialog-level `Escape` through `close()`, and added request timeouts + unread `response.body?.cancel()` cleanup in `flushAnalyticsEvents`, Express boot warmup, and verification scripts (`lib/analytics.privacy.test.ts`, `tests/transport-and-a11y-regression.test.tsx`).

### Cloudflare Worker parity, transport/stream timeouts, Share & client state fixes, and accessibility cleanup — 2026-12-27

- **Cloudflare Worker edge parity (`wrangler.jsonc`, `worker/index.ts`, `docs/CLOUDFLARE_RUNTIME.md`):** Switched `assets.not_found_handling` to `"none"` so unmatched paths route through the Worker; added `HEAD` support on `/sitemap.xml`, `/llms.txt`, and `/data-quality`; returned fail-closed `404` `no-store` for missing `/assets/*` and case-variant bundle paths (`/SERVER.CJS`); and rendered SPA HTML fallback with per-request CSP nonces + CSPRO.
- **Transport timeout & stream cleanup (`lib/fetch-timeout.ts`, `hooks/use-{matches,discover,skills,habits}.ts`, `api-server/src/routes/{health,stories}.ts`, `api-server/src/lib/{supabase-auth,analytics-store,config}.ts`, `scripts/play-store-readiness.mjs`):** Wired `AbortController` `signal` into `/api/ready`'s `supabase.get("topics", ...)` 2s probe, added unread `response.body?.cancel?.()` cleanup across server Auth/analytics/Storage and readiness fetch helpers, introduced `fetchWithTimeout` (`10s` upper bound) for direct `fetch()` calls in feature hooks, and evaluated `getAdminEmails()` dynamically per call.
- **Client state, native Share `AbortError`, and keyboard accessibility (`hooks/use-social.tsx`, `pages/{HomeFeed,SearchPage,PersonalityTestPage}.tsx`, `RuntimeEngine.tsx`, `runtime/BrainChatRuntime.tsx`, `library/PathwaysTab.tsx`, `ImportModal.tsx`, `feed/{PostCard,PostCreator}.tsx`):** Isolated `useSocial` `feedFailed` state and loading spinners, removed hardcoded default search suggestions, prevented duplicate final test submissions and preserved clean Retake state in `PersonalityTestPage`, ignored `AbortError` when cancelling native `navigator.share` instead of opening the Twitter/X fallback, and converted remaining clickable `<div>` wrappers (`PathwaysTab`, `ImportModal`, `PostCard` Attached Brain, `PostCreator` question cards) to semantic `<button>` / `<label htmlFor>` controls with regression tests (`tests/{fixes-regression,transport-and-a11y-regression}.test.tsx`).

### Cloudflare asset caching & private-artifact 404 parity, UI keyboard accessibility, and doc alignment — 2026-12-27

- **Cloudflare Workers `_headers` & private build artifact parity (`scripts/prepare-cloudflare-assets.mjs`, `worker/index.ts`, `wrangler.jsonc`):** Added `! Cache-Control` before `Cache-Control: public, max-age=31536000, immutable` in generated Cloudflare `_headers` so `/assets/*` hashed bundles no longer inherit `no-cache, no-store, must-revalidate` from `/*`, and routed `/server.cjs`, `/server.cjs.map`, `/*.map`, and `/assets/*.map` through `worker/index.ts` (`isPrivateBuildArtifact`) to return `404` `no-store` without putting real assets in `run_worker_first` (`tests/cloudflare-assets.test.ts`, `worker/index.test.ts`).
- **UI keyboard & semantic control accessibility (`P1-12`):** Replaced non-keyboard clickable `<div>`/`<span>` rows and removed invalid `<Link><Button>` nested interactive controls across `pages/{NotificationsPage,SearchPage,CommunityPage,MissionsPage,LibraryPage,not-found,ProfilePage}.tsx`, `layout/AppShell.tsx`, `BrainDrawer.tsx`, `profile/ProfileNote.tsx`, and `feed/{StoriesBar,PostCard,PostCreator}.tsx`.
- **Tooling & docs:** Added `.prettierignore`, updated `DECISIONS_NEEDED.md` §2 from Netlify to Cloudflare Workers + Static Assets, and documented active audit/Cloudflare/backup/smoke scripts in `README.md`.

### Settings → Advanced has a Diagnostics panel that reports only what it can prove — 2026-12-17

- **New `Diagnostics` card** (`ui/diagnostics-card.tsx`, `lib/diagnostics.ts`, `lib/device-diagnostics.ts`) inside Settings → Advanced: the build tag the page was actually served with (`<meta name="build-version">`), storage use where the browser exposes `navigator.storage.estimate()`, and per-store counts of this account's local Brains, posts, brain nodes and practice scenarios.
- **Limits are part of the report.** A browser without a storage estimate says so; a blocked IndexedDB says the counts could not be read; a signed-out visitor is told to sign in before counts can be attributed. No value is defaulted to zero, and "Copy report" produces the same plain text, including the limitations.
- **Nothing is uploaded**, and there are no switches: the panel reports state instead of offering fake developer toggles.

### Local Brain branches can be reviewed and merged, with conflicts that stop the write — 2026-12-17

- **The branch manager's disabled “Compare” and “Merge (owner review required)” items are now a real review-and-merge flow.** A device-local branch can be compared with main and merged into it, and the dialog states plainly that this is local only: nothing is uploaded and nobody else's copy changes.
- **The merge is a three-way merge, not a last-writer guess.** Forks now record `baseline_node_fingerprints`; a node the branch edited takes the branch's version, a node only main changed stays as it is, and a node **both** sides changed is a conflict. So are an id collision, an answer edge pointing at a node that is not in the result, and a starting question that does not survive. Any conflict means the merge writes nothing, and the dialog lists each one.
- **Fork lineage is normalised before comparing.** A fork rewires every answer to the copied node's id, so a raw comparison would call every forked question "changed". Fingerprints map edges back through `forked_from_node_id`, which is what makes "untouched" detectable at all.
- **Older forks are handled honestly:** a branch with no recorded baseline cannot prove which side edited a node, so its differences are reported for review instead of being overwritten.
- **Storage stays consistent:** the merge runs read → merge → write in one IndexedDB transaction, and nodes the branch added are copied onto main under fresh ids so one node id never belongs to two branches. Deletions are not merged, and the UI says why: a node missing from a branch is indistinguishable from one main gained after the fork.

### Practice scenarios survive the day boundary, and can be edited or deleted — 2026-12-17

- **Bug: a scenario you wrote disappeared at the next UTC midnight.** Every stored challenge was filtered by `dateString === today`, so a written scenario was invisible the next day (and its own presence was the only thing suppressing the daily set). Written scenarios are now kept until you delete them, while daily seeds still rotate; rows saved before the `origin` field existed are recognised by their description. `selectVisibleChallenges` in `lib/practice-scenario.ts` is the single place that decides, and the hook test pins both directions.
- **Scenarios can be reopened for editing.** `toPracticeDraft` rebuilds an editable draft from a saved scenario (preserving which answer is correct and each explanation), the editor opens prefilled from the card's **Edit** button, and saving rewrites the same row — same id, same creation time, same day — instead of creating a lookalike. A scenario the editor cannot represent (three answers, no recorded correct answer, more than ten questions) is refused with the reason instead of being silently reshaped.
- **Scenarios can be deleted** from the device, behind a confirmation, with the ownership check re-run before the delete so a stale id cannot remove another account's row.
- **The two standing lint warnings are gone**, and they were real: `BrainDrawer`'s connections tab and Circle moderation both set state synchronously inside an effect. The connections tab now tags loaded rows with the owner/tag key they were read for, so switching account shows an empty list rather than briefly the previous account's brains; the moderation panel clears after the commit. `npm run lint` now reports zero problems (previously 0 errors, 2 warnings, and both were cascading-render warnings).
- **A formatter-sensitive guard was made whitespace-tolerant** (`hooks/points-ui-pause.test.ts`) instead of editing the prose back into a shape prettier had already re-wrapped.

### The rest of the gated list: written, tested, still off — 2026-12-17

Five more blocked items now exist as real server code and proposals, each proven on a disposable
database and each inert until its flag or gate is opened. No gate was flipped and no DDL was applied.

- **XP and leaderboards are server-authoritative, and off.** Proposal `0033_xp_ledger_and_leaderboard_v1.sql` (append-only ledger, amounts owned by the server, unique `(owner_id, idempotency_key)`, ranking computed by `leaderboard_v1` with a deterministic tie-break) and `POST /api/xp/events` + `GET /api/xp/leaderboard` behind the `xp_ledger_v1` / `xp_leaderboard_v1` flags. A client that sends an `amount` gets a 400 — the schema is `.strict()`. 18 tests.
- **Phone verification exists, with an honest wall where the provider should be.** Proposal `0034_phone_verification_v1.sql` stores only HMAC digests; codes are single-use, expire in ten minutes and lock after five wrong guesses. `api-server/src/lib/sms.ts` has no fallback transport, so with no provider configured the request endpoint answers `503 SMS_PROVIDER_NOT_CONFIGURED` and creates nothing. 21 tests, and no test ever sees the code in a response body.
- **Per-field profile audience is enforced by the server.** Proposal `0035_profile_field_visibility_v1.sql` plus `GET /api/profiles/:id/fields` and `PATCH /api/profiles/me/fields/:field`: `only_me` fields are absent for other readers (not blanked), the viewer is always the verified uid, and only `public`/`only_me` are offered because there is still no friends graph to promise anything else. 16 tests.
- **Circle notifications have a durable outbox and a worker that refuses to lie.** Proposal `0036_circle_notification_outbox_v1.sql` (dedupe key per owner, `FOR UPDATE SKIP LOCKED` claims, exponential backoff, five-attempt ceiling with the last error kept), `src/lib/circle-notification-worker.ts` and `GET /api/notifications/circle`. With no email provider the worker claims nothing and the list reports `delivery: "unavailable"` with the reason. 19 tests.
- **Shared Circles (join, roles, charter, settings) now have storage and rules behind the frozen gate.** Proposal `0037_shared_circle_membership_v1.sql`: one owner per Circle, joining is a request a moderator decides, repeated requests are idempotent, removed members cannot walk back in, only the owner changes roles, and only owners/moderators edit the charter or settings. 8 tests on a disposable database.
- Still proposals only, for reasons that are not effort: **live rooms** need a realtime service and recording consent, and **brain-branch merge** needs a decision on merge semantics first. `docs/BLOCKED_WORK_PROPOSALS.md` says so in the same words.

### Mutual matching — two-account PostgreSQL acceptance runner — 2026-12-18

- Added `scripts/test/mutual-match-handshake-postgres.ts` (`npm run test:postgres:mutual-match-handshake`): the missing "real signed-JWT/PostgREST two-account acceptance" prep item, following the established `PG_TEST_URL` dedicated-database contract (refuses any database that is not brand-new and empty, builds roles/auth/profiles/user_blocks itself, applies all three mutual-match migrations in order on **real PostgreSQL 17** — not just PGlite), then asserts: initiate → other-side confirm moves trust `+0.05` each side exactly once with `confirmed_at` set; repeat clicks never bump; **concurrent** confirm vs. re-click resolves to exactly `{confirmed, already_confirmed}` with both trusts at 0.55 (row-lock exactly-once proof against a real lock scheduler); bilateral blocks write nothing; the 1.0 cap holds; self-handshakes raise; browser roles hold zero grants on `mutual_handshakes`/tag columns, RLS on with zero policies, RPC service-role only, `mutual_match_v1` still default-off.
- Wired a new CI job **PostgreSQL 17 Mutual Match Two-Account Handshake Acceptance** (`.github/workflows/ci.yml`, `postgres:17-alpine` service) mirroring the follow-counts job, so the acceptance executes on every push/PR — this closes the runner gap for the standing two-account item; the live signed-JWT/Supabase-Auth portion still runs only in the owner's staging window (runbook §2).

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
### Gated work taken as far as the rules allow — 2026-12-17

- **Owner content removal is implemented server-side, and stays off.** `POST /api/posts/:id/remove` plus proposal `0029_owner_post_removal_v1.sql`: an author can remove their own post, ownership failures are a flat 403 (no ownership probing), repeats are idempotent per request id, an already-removed post is a 409, and every removal writes its own audit row. It sits behind the frozen release gate, so the surface still answers `FEATURE_DISABLED`. 17 tests.
- **Cross-device saved posts are implemented server-side.** Proposal `0031_saved_posts_v1.sql` (owner-scoped table, all grants revoked, SECURITY DEFINER reads/writes) and `GET/POST /api/saved-posts` behind the `saved_posts_v1` server flag. The device keeps its local list until the flag and the table exist. 15 tests.
- **The Topics → Circles storage migration is written and replayed.** Proposal `0030_topics_to_circles_storage_v1.sql` adds `posts.community_id`, backfills only reviewed mappings that point at a Circle that exists, reports every still-unattributed topic instead of dropping it, and ships a phase-1 rollback that refuses to run after phase 2. 7 tests on a disposable PGlite database, including the rollback.
- No gate was flipped, no DDL was applied to any real database, and `supabase/proposals/*` remains proposal-only — the proposals and routes are inert until the owner approves them.

### Remaining work completed — display preferences, note surfaces, scenario editor — 2026-12-17

- **Settings → Appearance now has real accessibility controls.** Reduce motion, larger text (112.5% root) and higher contrast are stored on this device (`lib/display-preferences.ts`), applied to `<html>` before the first paint, and each one changes rendering through the rules added to `index.css`. Storage failures are reported instead of pretending the choice was saved. Seven unit tests plus four render tests drive the actual controls.
- **Notes can be given a readable background.** A note's author picks Default, Parchment, Sage or Dusk in the composer; the choice is stored on the post as `noteBackground` and rendered by `PostCard`, with unknown or legacy values falling back to the default surface (`lib/note-backgrounds.ts`). Covered by unit tests and a render test of the card.
- **The practice-scenario editor writes whole sets, not single questions.** Up to ten questions per scenario, two answers each, an optional "why" for every answer, and per-field validation with messages on the exact input that is wrong (`lib/practice-scenario.ts`). The copy keeps the truth: local only, not shared, not moderated, no XP. Six unit tests and four interaction tests drive the form.
- **Publishing persistence is now asserted end to end:** media URLs, note attachments, the note background, event and deposit fields survive a write/read through the same IndexedDB repository the app uses, and re-saving a post updates rather than duplicates it (`lib/post-persistence.test.ts`).
- **Two brittle source guards were made format-independent** (whitespace-collapsed comparison) instead of reverting the formatter's output.
- Blocked items (shared Circles, per-field audience, phone verification, notification delivery, cross-device saves, server-authoritative XP, live rooms, branch merging, moderation self-service) are each written up with the change and acceptance test they need in `docs/BLOCKED_WORK_PROPOSALS.md`. No gate was flipped and no schema change was applied.

### Fabricated data removed from the rail, composer and leaderboard — 2026-12-17

- **The desktop Discover rail no longer invents people.** "Suggested Networks" listed three brains by fake authors (`@alice_dev`, `@bob_builder`, `@physics_fan`) and "Active Contributors" listed three invented people with a made-up presence ("Sarah Connor — online"). Both are gone. The rail is now `layout/DiscoverRail.tsx`, and its second card lists the signed-in account's own newest Brains (`hooks/use-device-brains.ts`, owner-scoped, samples and cloud stubs excluded) or states that this device has none yet. Four render tests cover real rows, the empty case, navigation and the palette shortcut.
- **The Answer composer only offers questions that exist.** It merged in a hard-coded bank of five questions attributed to invented experts, each with invented Circles and answer counts, so "write an answer" meant answering nobody. The picker now lists only real question posts from the feed and states "No questions to answer yet" when there are none.
- **No fabricated leaderboard.** `hooks/use-leaderboard.ts` persisted a table of invented users — ranks, scores, badges and a "You" row with a fabricated XP total — into IndexedDB in development. Both it and its only consumer, `profile/LeaderboardModal.tsx`, were dead code and are deleted; Profile and Community already state that leaderboards are paused until a server-authoritative service exists.
- **No invented starter posts.** `lib/cold-start-content.ts` still exported twelve "cold start" posts with invented authors, upvotes and comment counts long after auto-seeding was removed. Only the first-run banner helpers remain.
- **Dead modules deleted:** `hooks/use-topics.ts`, `hooks/use-recommendations.ts`, `profile/ContributionHeatmap.tsx`, `profile/ProfileJourneyChart.tsx`, `lib/api/topics.ts`. With the last consumer gone, the unused `recharts` dependency was removed too (53 packages, no code referenced it).
- Guarded by `pages/fabricated-content-guards.test.ts` (the invented names cannot come back) and `layout/discover-rail.render.test.tsx`.

### Deep debugging pass — 2026-12-17

- **Circles destination opened on the wrong panel.** `/community` defaulted to the "People discovery is not connected" tab, so tapping Circles in the nav showed an unavailable screen instead of the Circles. It now opens on the Circles tab, and `pages/community-page.render.test.tsx` covers the page behaviourally for the first time.
- **Circle state no longer leaks between Circles.** The Circle page keys its view on the id: moving from one Circle to another resets the tab, drafts, member list and error state (previously Circle A's member rows could appear on Circle B).
- **The Circle tab strip is a real tablist:** `role="tablist"`, `aria-controls`, roving `tabindex`, a labelled `tabpanel`, and Arrow/Home/End keyboard movement. A check-in can no longer be written twice by a double tap (`aria-busy`, guarded handler), and the Circle menu re-reads its stored notification level when the Circle changes.
- **A new Circle no longer contradicts itself:** the creator's display name is recorded at creation through `lib/circle-membership.ts`, so "1 member" and the People list agree; the count stays honest when no display name is known.
- **Removed fabricated profile content:** the Mentions tab rendered invented mentions and the Favourites tab rendered an invented brain with a fabricated star count, node count, "1 Favorite" counter and a toast-only Unstar button. Both now state what is missing, Favourites points to the one real save model (Saved), and the Activity tab's decorative search/filter (which filtered nothing) is gone.
- **Repaired the project smoke suite** (`scripts/feature-smoke-test.ts`): five stale checks re-pointed at the code that owns each behaviour, `BASE_URL` support added, production-only header checks reported as explicit skips on a dev server, and the duplicate `.outer.ts` variant deleted. It now reports **38/38 against the dev server and 38/38 against a production build**.
- Removed the unreferenced `lib/confetti.ts`.
- Verified: `npm run lint` + typecheck clean, `npm test` 358 files / 1782 tests, `npm run build` clean, `npm audit` 0 vulnerabilities, preview and production servers serving every route with scoped security headers.

### The Circle is now a group page, not a modal — 2026-12-17

- `/circles/:id` is a real route with the reference group layout: cover banner, overlapping Circle avatar, name, and `privacy · members · you are <role>`, then a tab strip of **Discussion · People · About · Files**.
- **Discussion** carries the check-in composer (members, not Observers), the Circle's check-in history using the same `PostCard` as the feed, the paused-Library notice and the relay-unavailable card — each with its device-only caveat where it applies.
- **People** uses `CircleMemberList` on shared Circles (role groups, steward-only role controls). On a device-only Circle it lists the stored member names and says roles are not recorded, rather than inventing a role per person.
- **About** shows charter, description, the privacy explanation in words, tags and a definition list built from stored values only, followed by the four named gaps (Files, Events, Photos, Activity log) with a reason each. The **Files** tab exists only to state that gap.
- The right rail holds the About summary, a member preview with a real `+N more`, and the Circle menu. The Circles list navigates to the page, old `?circle=<id>` links forward to it, and the admin sheet's copy-link now writes `/circles/<id>`, so every address agrees.
- Extracted `community/MembershipButton.tsx` and `hooks/use-circle-data.ts` so the list and the page share one membership button and one check-in/Library source instead of two copies.
- Tests: `lib/circle-page.test.ts` (tab order, Files gap copy, people de-duplication, about rows), `pages/circle-page-structure.test.ts` (route-not-modal, header grammar, shared member list, honesty rules), `pages/circle-page.render.test.tsx` (header, tab switching, device-only People, Files and About panels) and an updated `pages/circle-group-surface.test.ts`. Suite: 355 files / 1764 tests.

### Group cards, Circle menu and a device-local notification preference — 2026-12-17

- Circle cards on the Spaces page now use the reference group-card order: cover strip, overlapping Circle avatar, name, then `privacy · member count · Joined/Pending`, with the mission and tags below. Circles without a cover get a MindSpool gradient rather than a borrowed or blank image.
- New **Circle menu** (`community/CircleOverflowMenu.tsx`) on the Circle sheet: Copy link, notification levels, Leave Circle for members, and two rows that name why they cannot run (Manage your content, Unfollow or pause).
- Copied links are real: they point at `/community?circle=<id>`, and the Spaces page now opens that Circle from the query string, so a shared address lands on the Circle instead of the list.
- New `lib/circle-notifications.ts` stores the per-Circle level (**All activity / Highlights / Muted**) in `localStorage` and the panel states the scope verbatim: "Saved on this device only. Push and email delivery are not connected, so nothing is sent." A write that storage refuses now surfaces as "Preference not saved" instead of a false success toast.
- Fixed invalid markup in **Your Circles**: a `role="button"` span was nested inside a button, so the leave action duplicated the open action for screen readers and keyboard users. It is now a name button plus a separate `aria-label="Leave <Circle>"` button, both routed through one `handleLeaveCircle`.
- Tests: `lib/circle-notifications.test.ts` (levels, normalisation, per-Circle isolation, corrupt storage, refused write), `community/circle-overflow-menu.test.tsx` (collapsed start, real actions, unavailable reasons, non-member hides Leave, refused write reported), and `pages/circle-group-surface.test.ts` (deep link, single leave path, no nested controls, card grammar). Suite: 352 files / 1741 tests.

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
