# MindSpool Phase 1 audit — findings

**Date:** 2026-12-17 (UTC)
**Branch:** `arena/10f21561-brain-drain-redit`
**Scope:** Static Phase 1 audit of the current checkout, with focused existing Vitest coverage.
**Status:** Audit artifact only. No application source, database, cloud service, or deployment configuration was changed. Phase 6 was not started.

## Evidence labels

- **VERIFIED:** seen in the cited code, a passing test, or a runtime response. A code-verified finding does not automatically prove a live exploit.
- **SIMULATED:** a persona or usage hypothesis, not a real user review or test result. No SIMULATED persona feedback is included in Phase 1.
- **UNKNOWN:** requires a real browser, two accounts, live Auth/Supabase/Redis, device/network profiling, or a production deployment.

All P1-01 through P1-17 below are **VERIFIED as code findings**. Their real-user impact is **UNKNOWN** unless a specific runtime result is stated. The earlier phrase “source-verified” in the table is retained only as explanatory text.

## Executive result

No live cross-account disclosure was confirmed in this audit. The most important code-confirmed risks are unscoped legacy/local reads in Saved, Brain-run, realtime, Skills, and social reaction cache paths. These need owner/visibility policy and regression tests before they are treated as safe. The Library/create flow is unreachable behind its current fallback gate, and the first-run onboarding paths have additional completion defects.

Shared comments, stories, habits, and several other shared-content surfaces have source-owned release interlocks set to `false` in `api-server/src/lib/content-release-gates.ts`. Dormant future-enablement issues are labeled separately from currently reachable code.

The request’s product metadata placeholders (`[NAME]`, `[ONE SENTENCE]`, target users/country, platform, repository, competitors, and main goal) were not supplied. This report uses the repository’s MindSpool/Web identity only; it does not invent a target country, competitor set, business goal, or user reviews.

## Prioritized findings

| ID | Priority / confidence | Finding | Verification limit |
|---|---|---|---|
| P1-01 | High — source-verified functional gap | `/library` always renders `PublicBrainLibrary`; the full Library/create/open workflow is unreachable. | Static route reachability; no browser reproduction. |
| P1-02 | High — source-verified privacy-sensitive gap | Saved collections and legacy bookmark migration read cached posts by ID without an owner/visibility predicate. | Two-account browser reproduction not run. |
| P1-03 | High — source-verified privacy-sensitive gap | PostCard and BrainChatRuntime read Brains/nodes by ID without owner authorization; resume state is keyed only by Brain ID. | Actual cross-account exposure not reproduced. |
| P1-04 | High — source-verified privacy-sensitive gap | Skills reads all local skills and raw Brain/node records without active-owner checks. | Publication is disabled; cloud disclosure not established. |
| P1-05 | Medium-high — source-verified, reachability constrained | RealtimeSessionView reads a session Brain/nodes by ID without checking Brain ownership. | Current banner is DEV-only and creates sessions with an empty Brain ID. |
| P1-06 | Medium — source-verified data-isolation gap | Recent searches use a browser-wide, non-account key and remain after logout; parsed storage is not shape-validated. | Real two-account exposure and malformed-storage crash not reproduced. |
| P1-07 | Release blocker if enabled — dormant | The comment list route does not establish parent-post visibility before reading comments. | `sharedComments` is currently gated off; no active leak claimed. |
| P1-08 | Hardening — source-verified defense-in-depth gap | Public Expert and Story list handlers rely on upstream filters without revalidating returned rows. | No upstream filter violation or disclosure was demonstrated. |
| P1-09 | Medium — source-verified privacy configuration risk | Local analytics defaults on for missing legacy settings, is browser-wide, and retains raw search data locally. | `/api/events` returns `403`; no active cloud ingestion leak established. |
| P1-10 | Low/UX — source-verified | Error recovery can claim a home redirect without performing one, and its bug-modal flag is read only on mount. | Browser reproduction not run. |
| P1-11 | Low/UX — source-verified | Several onboarding Back callbacks are no-ops; Personality uses full-page navigation. | Browser flow not exercised. |
| P1-12 | Medium/UX — source-verified | Clickable `div` rows/cards and nested Button/anchor markup lack consistent keyboard semantics. | Browser accessibility impact not measured. |
| P1-13 | Operational — source-verified fail-closed behavior | With no production shared rate-limit store, non-health `/api` requests can stop at `503` before the JSON `404` handler. | No live production unknown-route retest. |
| P1-14 | Medium/UX — source-verified navigation gaps | CreateMenu bypasses the unsaved-changes gate, and DiscoverRail omits Brain IDs from deep links. | Browser navigation flow not exercised. |
| P1-15 | High — source-verified local mutation gap | Social reactions read, toggle, and write cached posts by ID without an owner/visibility check; cache updates also span post queries. | Server-side vote authorization and real cross-account impact not established. |
| P1-16 | High — VERIFIED onboarding flow defect | The first-run tour’s normal Get started/Skip path does not create a guest session, and the sample flag is consumed only by the unreachable Dashboard. | Code flow verified; browser reproduction not run. |
| P1-17 | High — VERIFIED onboarding completion defect | OnboardingFlow never sets/handles its `done` phase; an already-completed flow can remain on the loading spinner, and completion has no route callback. | Code flow verified; live server state not exercised. |

## Detailed findings and evidence

### P1-01 — Library/create flow is unreachable

- `pages/LibraryPage.tsx:362-366` defines `libraryVisibilityVerified()` as `return false`, then returns `PublicBrainLibrary` instead of `LibraryContent`.
- `Dashboard.tsx` contains consumers for `?create=brain`, `?brainId=`, and the sample flag, but those consumers are not reached through the current `/library` fallback.
- `CreateMenu.tsx:91` sends New Brain to `/library?create=brain`; command-palette/open actions have the same intended destination. The current fallback therefore does not open the intended workflow.
- **Required follow-up:** either restore the full Library behind a verified visibility/owner policy or update every create/open entry point and its deep links together. Do not simply enable the full Library without checking public/owner scoping.

### P1-02 — Saved collection and migration reads are not owner-scoped

- `pages/SavedPage.tsx:111` loads all cached posts with `idb.getAllStrict<Post>("posts")`; `boardPosts` is then joined to collection pins by post ID and rendered at lines 375-390 without checking `post.localOwnerId` or current visibility.
- `hooks/use-saved-posts.ts:81-104` migrates legacy bookmark IDs by looking up every cached post and calling `createSavedPost(ownerId, post, ...)`; it does not first establish that the cached post belongs to, or is visible to, that owner.
- The saved-row store itself is owner-scoped (`loadOwned` filters `ownerId`), but that control does not protect the cached-post snapshots used during migration or collection rendering.
- **Required follow-up:** define the intended policy for private drafts versus public cached posts, add owner/visibility checks at both read seams, and add a two-account regression test with a foreign cached post.

### P1-03 — Brain-run raw reads and resume isolation

- `feed/PostCard.tsx:389-405` handles `handleRunBrain` with `idb.get<Brain>("brains", post.brainId)` and opens `BrainChatRuntime` without checking the active account or `brain.localOwnerId`.
- `runtime/BrainChatRuntime.tsx:37-82` reads nodes with `idb.getAllByIndex("nodes", "brain_id", brain.id)` without an owner check. Its resume key is `brainRunResume:${brain.id}` and contains no owner ID.
- This differs from the owner/branch checks in `lib/load-brain-data.ts` and `RuntimeEngine.tsx`, and from the ownership validation in `library/ShareModal.tsx` / `lib/prepare-brain-share.ts`.
- **Required follow-up:** route Brain runs through the owner-checked loader or add an explicit authorization check before both Brain and node reads; include the owner in resume state and test account switching.

### P1-04 — Skills local records and extraction reads

- `hooks/use-skills.ts:90-100` uses the unscoped query key `["skills"]` and `idb.getAll<SkillEntry>("skills")`.
- `hooks/use-skills.ts:112-129` reads a Brain and all of its nodes by caller-supplied Brain ID without an active-owner check.
- `skillPublishingAvailable()` returns `false`, and `approveAndPublish` fails closed. Thus this finding concerns local extraction/cache isolation, not a demonstrated cloud publication bypass.
- **Required follow-up:** namespace local Skills by owner, use an owner-checked Brain loader for extraction, and add foreign-record tests before enabling any publishing path.

### P1-05 — Realtime Brain read is a related raw-read seam

- `runtime/RealtimeSessionView.tsx:138-143` reads a Brain by `session.brainId` and then reads its nodes by Brain ID without a Brain ownership check.
- `hooks/use-realtime-session.ts` and `hooks/use-active-sessions.ts` do check session host ownership, which is a positive control, but it does not authorize the referenced Brain.
- `feed/LiveSessionBanner.tsx` returns outside DEV and creates sessions with `brainId: ""`; only legacy or nonempty-Brain paths need this review. No current production reachability was established.
- **Required follow-up:** authorize the referenced Brain independently of session membership, or omit it unless the same owner can read it.

### P1-06 — Recent-search storage crosses account boundaries

- `pages/SearchPage.tsx:48-52` reads `brain-builder-recent-searches` from `safeStorage` (localStorage) and parses it as `string[]` without validating the parsed shape.
- Writes occur at lines 127, 138, and 145. Logout in `auth/AuthContext.tsx:402-419` clears the guest key and React Query cache, but does not remove this key.
- Consequently, the same browser origin can retain and redisplay one account's search terms to another account. A valid JSON value of the wrong shape can also cause misrendering or a `.map` failure; syntax errors alone are caught.
- **Required follow-up:** scope recents by owner (or clear them on account transitions), validate an array of bounded strings, and add a two-account/logout test.

### P1-07 — Comment parent visibility must be fixed before release

- `api-server/src/routes/comments.ts:236-337` checks the parent post only for existence (`select: "id,user_id"`), then queries comments by `post_id`.
- The route does not itself establish that the parent post is public, owned by the viewer, or otherwise visible; it also maps comments with `isConfidential: false`.
- `requireSharedComments` currently stops the route when the source gate, environment gate, or database flag is not enabled. `CONTENT_RELEASE_GATES.sharedComments` is `false`.
- **Required follow-up:** before enabling shared comments, enforce parent visibility/ownership/membership/block policy in the route or a database function, and add a private-parent two-account test. The private-by-default migration remains proposal-only; live schema state is unknown.

### P1-08 — Public list projection hardening

- `api-server/src/routes/experts.ts:228-263` requests `is_public=eq.true` and `credential_status=eq.verified`, but maps every returned row without rechecking those predicates. The service-role client in `api-server/src/lib/supabase.ts:110-128` simply returns the upstream JSON.
- `api-server/src/routes/stories.ts:523-612` similarly requests public, unexpired Stories but does not revalidate `visibility` or `expires_at` on returned rows. It does positively recheck Brain IDs for current public visibility before returning `brainId`.
- Habits, Skills, search, and Brains contain additional post-read filtering/checks in the inspected paths, so Experts/Stories are inconsistent hardening candidates rather than proof of a current leak.
- **Required follow-up:** filter/validate rows after the privileged read and add mocked upstream rows that deliberately violate the requested predicates.

### P1-09 — Analytics retention and consent scope

- Outbound backend sanitization in `lib/analytics.ts` replaces `query` with `queryLength`, drops `search` and `referrer`, and uses only `window.location.pathname` for the backend route. Query strings are therefore stripped from the outbound backend route.
- Local event creation retains the original payload (including raw `query`) and `route` as `pathname + search`; local analytics events are stored in IndexedDB while the browser-wide control is enabled. `lib/local-analytics-control.ts:9-20` defaults missing legacy settings to enabled, and the control is not account-scoped.
- `api-server/src/routes/events.ts` returns `403` for ingestion. No active cloud leak was established, but existing local telemetry is not erased by that gate.
- **Required follow-up:** make the consent/retention scope explicit, avoid raw search values in local event routes/payloads where possible, and test clearing/privacy changes across accounts.

### P1-10 — Error recovery state and messaging

- `App.tsx:113-145` writes `brain_builder_open_bug_modal` after a second route error within 15 seconds, but does not actually navigate home despite the toast saying “Returning to home feed.”
- `GlobalBugModalManager` at `App.tsx:247-279` reads that flag only in its mount effect. A flag written while the manager is already mounted may not open until a later mount.
- **Required follow-up:** make recovery navigation and modal signaling explicit, and test the second-error path in a browser.

### P1-11 — Onboarding navigation

- `onboarding/OnboardingFlow.tsx:285,293,303` has empty Back callbacks for Interests, Personality, and Experts steps.
- The Personality step uses an `<a href="/personality-test">` full-page navigation at line 477; the personality test itself is server-backed through `personalityApi`.
- **Required follow-up:** implement deliberate previous-step behavior or remove/disable the misleading Back controls.

### P1-12 — Accessibility semantics

- Circle cards/rows in `pages/CommunityPage.tsx`, `pages/CirclePage.tsx`, notification rows in `pages/NotificationsPage.tsx`, and Search result cards use clickable `div` elements without consistent button/link keyboard semantics.
- Desktop `layout/AppShell.tsx` and Library links contain Button elements inside anchors. These are markup/semantics concerns, not proof of a browser-specific failure.
- **Required follow-up:** use native links/buttons or complete keyboard, focus, and accessible-name patterns; run an accessibility/browser pass.

### P1-13 — Rate-limit fallback versus unknown routes

- `api-server/src/app.ts:325` mounts the general read limiter before the router; the JSON API `404` handler is at lines 374-379.
- `api-server/src/lib/rate-limit.ts:83-99,296-361` selects a fail-closed production limiter when no shared store is configured. It returns `503` for non-health requests and bypasses only health/readiness probes.
- Therefore, an unconfigured production instance can return `503 Rate limiting service temporarily unavailable` for `/api/not-a-route` instead of reaching the documented JSON `404`. With a working limiter, the unknown route reaches the `404` handler.
- This is expected fail-closed behavior, not evidence of a routing bypass. Production readiness and the exact live response remain unverified.

### P1-14 — Navigation gate and deep-link consistency

- `CreateMenu.tsx:52-55` dispatches its event and calls `setLocation(href)` directly. It does not call the `AppShell.requestNavigation` gate at `layout/AppShell.tsx:131-151`, so the unsaved-changes confirmation can be bypassed on `/settings` or `/library`.
- `layout/DiscoverRail.tsx:103,122` navigates Brain titles only to `/library`, without a `brainId`. The current public fallback cannot open those device-local titles, and the full Library deep-link consumer is unreachable under P1-01.
- **Required follow-up:** route programmatic navigation through the same gate and preserve the intended Brain ID when opening a device-owned Brain.

### P1-15 — Social reaction cache mutations are not owner-scoped

- `hooks/use-social.ts:276-385` reads a cached post with `idb.get<Post>("posts", postId)` at line 319, toggles it, and writes it back with `idb.putStrict` without checking `post.localOwnerId` or current visibility.
- The same mutation reads the post again after a server response and writes server counts at lines 374-379. Its optimistic update iterates all cached `["posts"]` queries and changes matching post IDs at lines 292-313.
- A server reaction to a legitimately public post may be intended; this finding is about local cached-record mutation/isolation, not a claim that the server authorized a private vote. No cross-account server result was reproduced.
- **Required follow-up:** apply an explicit public-versus-private cached-post policy before optimistic and persistent mutation, scope query updates to the active owner, and add a foreign-post reaction test.

### P1-16 — First-run tour completion and sample handoff

- **VERIFIED:** `auth/AuthContext.tsx:490-500` shows `OnboardingTour` when `showOnboarding` is true. Its `onFinish` is only `finishOnboarding`; it does not call `continueAsGuest`. Therefore the tour’s normal Continue/Get started path, and its Skip intro path, return to `SignInScreen` when no user exists.
- **VERIFIED:** the tour says “No account required to explore,” but only its separate `onTrySample` callback creates a guest. `AuthContext.tsx:493-497` sets `brain-drain-open-sample` and calls `continueAsGuest`; it does not navigate to the Library.
- **VERIFIED:** the sample flag is consumed only by `Dashboard.tsx:43-52`. `LibraryPage.tsx:362-366` never mounts that Dashboard because `libraryVisibilityVerified()` is false, and `PublicBrainLibrary` does not read the flag. HomeFeed’s Explore samples action sets the same flag and navigates to `/library`, so the intended sample handoff is stranded.
- **Impact:** the first-run “Get started” and “Try a sample brain” expectations are not met by the current code path. This is a code-flow finding, not a claim about a particular browser or account state.
- **Required follow-up:** make the tour’s primary action explicitly create a guest or navigate to a working sample experience, and connect the sample/create deep links to a reachable owner-checked Library view.

### P1-17 — Server-backed onboarding has no completed-state UI

- **VERIFIED:** `onboarding/OnboardingFlow.tsx` defines `Phase` as including `"done"`, but the only phase setters are `loading`, `step`, and `submitting`; there is no `setPhase("done")`.
- **VERIFIED:** when the loaded server state has `currentStep === "done"`, the mount effect calls optional `onComplete?.()` and returns without setting a phase. `App.tsx:313-315` renders `<OnboardingFlow />` without an `onComplete` callback, so the initial loading spinner can remain indefinitely.
- **VERIFIED:** after advancing to `done`, the same optional callback/return path leaves `phase` as `submitting`; the render body has step bodies only for profile, interests, personality, and experts, with no done body. The route also has no in-app navigation caller found in the inspected source.
- **Impact:** a returning completed user or a user finishing the final step can be stuck on a spinner or an empty stepper. Live Supabase state was not exercised.
- **Required follow-up:** handle `done` explicitly, provide a completion destination/callback in the route, and add tests for both initial-done and final-advance states.

### Additional deep-link note

`pages/NotificationsPage.tsx:35-58` checks only whether a cached post exists before opening `/?postId=...`; on an IndexedDB read error it falls through to the deep link. HomeFeed still renders from its verified feed result set, so no disclosure was established, but the guard is not a fail-closed visibility check.

## Screen and user-flow inventory

**Evidence scope:** route declarations, entry points, and intended tasks below are **VERIFIED** from the current source. A `200` response from the dev server verifies only the SPA shell. Actual rendered interaction, visual layout, and device-specific behavior are **UNKNOWN** because no browser executable was available.

| Route / screen | Entry and primary tasks | Gate or known issue | Evidence |
|---|---|---|---|
| First-run auth gate (no route) | `AuthProvider` loading → OnboardingTour when no onboarded flag → sign-in, signup, password recovery, or guest | P1-16: normal tour completion does not create a guest | **VERIFIED code; UNKNOWN browser** |
| `/onboarding` | Server-backed profile → interests → personality → experts → done | P1-17: completed state is not rendered; no in-app caller was found | **VERIFIED code; UNKNOWN live flow** |
| `/` — HomeFeed | For You/Following feed, post/question/answer composer, quick decision, Stories, Circles, sample reasoning | Shared feed/following gates; Library create/sample handoff is blocked by P1-01/P1-16 | **VERIFIED code; shell HTTP 200** |
| `/search` | Search local owner-scoped Brains/posts, Circles and people; recent searches; run/inspect/export/delete local Brains | Skill search paused; recent-search storage is P1-06 | **VERIFIED code + focused tests; UNKNOWN browser** |
| `/library` | Current screen is PublicBrainLibrary: page through public Brains and open public detail | Full LibraryContent tabs (My Brain, Local, Published, Modules, Circles, Shared, Imported, Pathways, Timeline) and Dashboard are unreachable | **VERIFIED code; shell HTTP 200** |
| `/community` | Search/list Circles, join/leave, check in, create Circle, open Circle/admin tools | Shared Circle features are gated; clickable-card accessibility concern P1-12 | **VERIFIED code + render tests; UNKNOWN browser** |
| `/circles/:id` | Circle discussion, People, About, Files; check-in, posting, membership and stewardship actions | Device-only versus shared mode; member/admin APIs can be unavailable | **VERIFIED code + render tests; UNKNOWN browser** |
| `/missions` | Systems, Daily Actions, Accountability, Progression; create/edit/complete missions, milestones, notes and habits | Local/device accountability; selected mission is component state, not a nested URL | **VERIFIED code; UNKNOWN browser** |
| `/saved` | Saved items, type filters, collections/boards, remove/copy/create collection | Cached-post owner/visibility gaps P1-02 | **VERIFIED code + render tests; two-account impact UNKNOWN** |
| `/messages` | Local Conversations or shared Messages, conversation list/chat, text send, conversation deep link | Text-only shared messages; Brain attachment opens the broken Library deep link | **VERIFIED code; UNKNOWN browser** |
| `/notifications` | Notification list, mark read/mark all, post or Library deep links | Existence-only/fail-open deep-link guard noted above | **VERIFIED code; UNKNOWN browser** |
| `/profile` | Self profile, edit profile, avatar/cover upload, status preview, activity, missions and posts | Public lookup for another `userId` is intentionally unavailable | **VERIFIED code; UNKNOWN browser** |
| `/settings` | Account/discoverability, local activity consent/clear, account data refresh, sign out | Browser storage and account-state failure handling | **VERIFIED code + focused tests; UNKNOWN browser** |
| `/personality-test` | Big Five questions, submit, saved scores/profile | Server-backed personality API; onboarding links here with full-page navigation | **VERIFIED code; UNKNOWN live API** |
| `/topics`, `/topics/:id` | Legacy topic URLs redirect to `/community` | Redirect is client-side; HTTP shell alone does not verify redirect execution | **VERIFIED code; UNKNOWN browser** |
| Catch-all | `NotFound` screen for unknown client routes | Dev server returns the SPA shell with HTTP 200; client rendering was not browser-tested | **VERIFIED code; UNKNOWN browser** |
| `/data-quality`, `/sitemap.xml`, `/llms.txt` | Express server pages/feeds rather than React screens | README architecture mentions removed SSR routes and a service worker; treat documentation as stale until reconciled | **VERIFIED code/docs mismatch** |

### Cross-screen flows

| Flow | Path through the app | Phase 1 result |
|---|---|---|
| First visit | AuthProvider → OnboardingTour → Get started/Skip → SignInScreen; Try a sample → guest session + sample flag | **VERIFIED defect:** normal completion returns to sign-in; sample flag has no reachable Dashboard consumer (P1-16). |
| Create a post | CreateMenu → `/?compose=1` and/or `bd:open-composer` → PostCreator → local draft; shared publishing remains gated | **VERIFIED code path; browser interaction UNKNOWN.** |
| Create a Brain | CreateMenu/HomeFeed → `/library?create=brain` + `bd:open-brain-wizard` → Dashboard wizard | **VERIFIED broken handoff:** Library fallback prevents Dashboard from mounting (P1-01). |
| Open a Brain | Search, DiscoverRail, Messages, command palette → `/library?brainId=...` → Dashboard drawer | **VERIFIED broken handoff:** PublicBrainLibrary ignores the parameter and Dashboard is unreachable (P1-01/P1-14). |
| Run a local Brain | HomeFeed/Search/PostCard → raw local Brain/node read → BrainChatRuntime | **VERIFIED raw-read seam:** owner authorization is absent (P1-03). |
| Search | SearchPage → owner-scoped local reader for Brains/posts; people API; public skill search | **VERIFIED positive local reader + P1-06 recents issue; live people/skill services UNKNOWN.** |
| Join/open a Circle | CommunityPage → `/circles/:id` → CircleView discussion/People/About/Files | **VERIFIED route and tabs; membership and browser behavior UNKNOWN.** |
| Save a post | PostCard → owner-scoped saved-row store → SavedPage items/collections | **VERIFIED saved-row control, but cached snapshot reads are P1-02.** |
| Message a user | MessagesPage → local/shared conversation → optional Brain attachment → Library deep link | **VERIFIED text flow; Brain handoff is broken by P1-01.** |
| Complete onboarding | `/onboarding` → profile → interests → personality → experts → done | **VERIFIED completion defect:** no done UI/callback (P1-17). |
| Open a notification | NotificationsPage → cached post existence check → `/?postId=...` or `/library` | **VERIFIED guard limitation; visibility impact UNKNOWN.** |

## Positive controls observed

These are targeted controls, not blanket approvals of the surrounding surfaces:

- `requireAuth` distinguishes missing/invalid tokens (`401`), upstream verification failures (`502`), and configuration failures (`500`). `optionalAuth` logs upstream/configuration failures but proceeds anonymously after verification failures; route-specific authorization remains separate.
- Habits private detail requires a mapped owner; Skills PUT/DELETE perform owner checks even where the route does not declare `requireMappedIdentity`; public Skill reads are published-only.
- Skill search requests `status=eq.published`, filters returned rows again, omits unverified source Brain IDs, and returns `503` rather than a false empty result on storage failure.
- Brain detail uses public/owner predicates and owner-only attachments; `loadBrainData` and `RuntimeEngine` enforce owner/branch checks.
- The server-side Supabase client uses the service-role key without exposing it to the browser, an `8s` default timeout, `URLSearchParams` query construction, and ID-returning owner-scoped update/delete helpers. These controls do not replace route-level visibility checks.
- `use-messages`, `use-notifications`, `use-boards`, `use-missions`, `use-device-brains`, and `use-my-posts` contain owner scoping in the inspected paths.
- `ShareModal` uses `preparePortableBrainShare`, which validates Brain/node ownership and blocks attachments. Realtime session hooks check session host ownership.
- `PublicBrainLibrary` revalidates `isPublic` and hides results offline. `use-social.ts` hides unverified cached feed results on failure/offline.

## Phase 1 category coverage

- **Crashes / recovery:** `App.tsx` has a global route error boundary and a recoverable fallback. No runtime crash was reproduced in this environment. P1-06 (malformed recent-search shape) and P1-17 (onboarding completion) are code-level failure risks; browser crash impact is **UNKNOWN**.
- **Slow points / performance:** no device or network trace was available. Bundle sizes are recorded above, but a slow point is **UNKNOWN**, not asserted. Lazy route boundaries are present; actual first-load and interaction timing need a browser profile.
- **Security / privacy:** P1-02 through P1-09 and P1-15 document code-level owner/visibility and retention risks. No live cross-account disclosure was confirmed. API release gates and the positive controls below limit several shared surfaces.
- **Accessibility:** P1-12 records clickable `div` and nested Button/anchor concerns. `MobileNavDrawer` has Escape handling, focus containment, scroll locking, and focus restoration in source; these were not browser/accessibility-tree tested.
- **Missing error handling:** `PublicBrainLibrary`, Settings, Messages, and several page roots have explicit loading/error states. The global route boundary is present. Notifications’ fail-open deep-link guard and onboarding’s missing done state are specific exceptions; other missing handling is **UNKNOWN** without interaction tests.

## Test and validation evidence

### Latest Phase 1 runtime and screen checks

- The existing development server was running on `0.0.0.0:3000`. SPA shell requests for `/`, `/library`, `/search`, `/missions`, `/onboarding`, `/community`, `/circles/example`, `/saved`, `/messages`, `/notifications`, `/profile`, `/settings`, `/topics`, and an unknown client route returned HTTP `200`. A request with `Host: preview.e2b.app` also returned `200`; this checks the preview host allowlist, not visual rendering.
- `/api/healthz` returned `200` with `{"status":"ok"}`. `/api/ready` returned `200` with `auth`, `supabase`, and `redis` marked `skipped` in this development environment. `/api/not-a-route` returned JSON `404` with `API_ROUTE_NOT_FOUND`.
- No browser executable was found in the checked PATH/cache. Visual browser E2E, real clicks, responsive layout, accessibility tree, and device/network performance were **not run**.
- Focused screen/auth/navigation suite: **30 files / 119 tests passed**. Log: `/tmp/mindspool-phase1-screen-tests.log`.
- `npm run lint` (ESLint plus TypeScript typecheck) exited `0`. Log: `/tmp/mindspool-phase1-current-lint.log`.
- `npm run build` exited `0`; Vite reported `built in 1.64s`. Log: `/tmp/mindspool-phase1-current-build.log`.
- Largest generated browser assets included `react-vendor` **219.64 kB**, `index` **147.02 kB**, `radix-shell` **113.26 kB**, `proxy` **109.71 kB**, and `BrainDrawer` **89.94 kB** (raw bytes as reported by the build). These are measurements, not proof of user-perceived slowness. Device, network, and runtime performance remain **UNKNOWN**.

### Current continuation runs

1. Focused API/privacy run: **6 files / 41 tests passed**
   Log: `/tmp/mindspool-phase1-focused-api2.log`
   Included Skills ownership, search privacy, Stories Brain visibility/create, and feed privacy tests.
2. Account/cache/owner run: **11 files / 63 tests passed**
   Log: `/tmp/mindspool-phase1-account-cache.log`
   Included app cache safety, rate limiting, Search cache privacy, profile/comment/social owner scope, auth token account switching, post owner safety, and Skills outage/migration tests.
3. Earlier focused run in this Phase 1: **14 files / 101 tests passed**
   Log: `/tmp/mindspool-phase1-focused.log`
   Included Brain loading, account-safety boards, saved posts, Library/SavedPage rendering, auth logging, and Brains/comments/Experts/Habits/Communities HTTP tests.

Focused runs cited above total **31 files / 205 tests passed** across this Phase 1 continuation. These are selected existing tests, not a new full-suite rerun.

### Earlier Phase 1 checks (not rerun during the latest inspection)

- Full Vitest suite: **417 files / 2,177 tests passed in 414.31 s**; log `/tmp/mindspool-phase1-vitest.log`.
- `npm run lint`: exit `0`.
- `npm run build`: exit `0`; log `/tmp/mindspool-phase1-build.log`.
- `npm run security:audit`: **0 vulnerabilities**.
- Feature smoke test: **38 PASS / 0 FAIL**, with development skips and an honest `503` skill-search result. This is not full validation.
- Playwright E2E tests were listed but not executed. Prior Chromium installation failed with network `ECONNRESET`; no usable system Chromium was found.

## Still unverified / next validation steps

- Real two-account browser reproduction for Saved migration/collections, BrainChatRuntime, RealtimeSessionView, Search recents, and error recovery.
- Live Auth, Supabase, Redis/shared limiter, production readiness, and cloud analytics behavior.
- Browser Playwright execution when a browser is available; do not repeat the same failed Chromium download without a new approach.
- Live database schema/state for the private-by-default comment migration and feature flags.

## Recommended Phase 1 follow-up order

1. Add owner/visibility-aware local readers and mutation guards, with two-account regression tests, for Saved, Brain runs, Realtime, Skills, and social reaction cache writes.
2. Scope or clear recent searches and define analytics retention/consent across account transitions.
3. Reconcile Library/create entry points and route all navigation through the unsaved-changes gate.
4. Keep shared comments/Stories/Habits gated until parent visibility, post-read projection, moderation, and two-account acceptance tests pass.
5. Configure and verify the production shared rate-limit store, then test unknown routes and readiness behavior.
