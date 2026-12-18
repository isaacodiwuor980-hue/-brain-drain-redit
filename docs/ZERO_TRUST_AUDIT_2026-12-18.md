# Zero-trust audit — 18 December 2026

**Repository:** `isaacodiwuor980-hue/-brain-drain-redit`
**Branch audited:** `arena/a54b5754-brain-drain-redit` (HEAD `789801a`, clean tree)
**Audit type:** read-only, full-codebase, zero-trust (source only — no live database calls this pass).
**No product code was modified, no file deleted, no migration applied, no flag flipped.**

**Severity scale:** the request asked for CRITICAL / HIGH / MEDIUM / LOW. **No CRITICAL
finding was identified** — there is no authentication bypass, no unauthenticated data read of
private rows, no RCE, and no unguarded HTML sink reachable in the default build. Every finding
is graded below HIGH, and the security findings are MEDIUM/LOW because their routes are either
gated or hold only public catalogue data.

This document is the deliverable for the requested three phases:

1. Engineering essay + feature-by-feature flow map — §1–§3.
2. Simulated QA / stress / attack findings ranked CRITICAL / HIGH / MEDIUM / LOW, each with retention / stability / speed impact — §4–§6.
3. Research-backed A/B upgrade experiments + prioritized roadmap — §7–§9.

Nothing in this document authorises a change. §10 lists the confirmation questions
that must be answered before any destructive edit is made.

---

## 0.1 Implementation status — P0 + P1 + P2 done (18 December 2026)

After the user confirmed the §10 questions, the agreed **P0 hardening (F3–F8)**,
**P1 product completeness (F1, F2, F9)** and **P2 hygiene/truthfulness (F10–F13)**
were implemented on `arena/a54b5754-brain-drain-redit`, plus one new finding found
while wiring them. Every change is covered by new tests. **Phase 2 closed F10, F11,
F12 and F13 in full** (see the second table below). Verification at this commit:
`npm run test` (vitest) **363 files / 1827 tests pass** (was 353 / 1776 at the
start of the audit), `npm run lint` and `npx tsc -p tsconfig.json --noEmit` clean,
`npm run build` clean, `npm run security:audit` 0 vulnerabilities. No release gate
was flipped and no shared surface was enabled.

| # | Status | What changed |
|---|--------|--------------|
| F1 | **RESOLVED** | `lib/local-search.ts` — read-only, `localOwnerId === ownerId` reader for the active account's Brains (shared visibility filter, cloud stubs and preview samples dropped) and posts. `pages/SearchPage.tsx` now populates both arrays from it (per-owner tagged so a late read never shows for a new account); the shared-search banner stays. `hooks/use-database.ts` shares `lib/local-brain-visibility.ts`. Tests: `lib/local-search.test.ts`, updated `pages/search-cache-privacy.test.ts`. |
| F2 | **RESOLVED** | `hooks/use-my-posts.ts` — module store (`useSyncExternalStore`, one owner-scoped read per account, like `useSavedPosts`) plus owner-verified delete. New **Posts** tab on `pages/ProfilePage.tsx` lists the active account's on-device posts with delete + confirm. Registered deliberately in the Phase 0 writer guard (`posts` += `hooks/use-my-posts.ts` with a written reason). Tests: `hooks/use-my-posts.test.tsx`. |
| F3 | **RESOLVED (corrected 18 Dec)** | `api-server/src/lib/validators.ts` `escapePostgRESTLikePattern` (escapes SQL LIKE `\`, `%`, `_` and PostgREST's `*`→`%` alias) applied to `expertise` on `/api/experts`. The first fix (`quotePostgRESTFilterValue`, wrapping in `"…"`) was a **regression**: PostgREST does not unquote simple-operator operands (issue #1943), so it matched literal quotes. Tests: `validators.test.ts`, `postgrest-filter-escaping.http.test.ts`. |
| F4 | **RESOLVED (corrected 18 Dec)** | `q` uses **`plfts`** plain-text FTS with the raw term (plainto_tsquery treats `&`/`|` as plain words); `domain`/`make`/`model`/`part` use `cleanPostgRESTEqualityValue` (trim + control-strip, no quoting); `q` on `/api/v1/habits/search` is `plfts` raw. Tests: `postgrest-filter-escaping.http.test.ts`, `habits.identity.http.test.ts`. |
| F5 | **RESOLVED** | `warnIfRateLimitStoreMissing()` in `api-server/src/lib/rate-limit.ts`: one structured `console.warn` at boot in production when neither an injected store nor `REDIS_URL` is present, naming `REDIS_URL` and the fail-closed 503 behaviour. **Warn-only, never throws** (dev and the Worker boot unchanged). Called from `server.ts` and the Netlify adapter (`netlify/functions/api.mts`). `/api/ready` already reported `checks.redis`. Test: `rate-limit.startup-warning.test.ts`; `netlify-function.test.ts` asserts the call. |
| F6 | **RESOLVED** | `refreshLocalData(ownerId)` in `lib/data-maintenance.ts` now delegates to `idb.clearOwnedLocalData(ownerId)` — owner-scoped, never device-wide. `pages/SettingsPage.tsx` passes the active owner, refuses without one, reports the count, and the dialog copy now says other accounts/unowned legacy rows are kept. The Phase 0 guard rail was updated to pin this stronger rule (no app module may call `idb.clearAll`). Tests: `lib/data-maintenance.test.ts`, `tests/settings-refresh-owner-scope.test.tsx`. |
| F7 | **RESOLVED** | `auth/AuthContext.tsx` reads the QueryClient via `useContext(QueryClientContext)` (no throw when mounted bare) and calls `queryClient.clear()` on sign-out (guest and Supabase) and whenever the auth listener reports a different account. Tests: `auth/AuthContext.query-cache.test.tsx` (sign-out, account switch, and no-provider mount). |
| F8 | **RESOLVED** | `api-server/src/routes/me.ts`: `websiteLinks`/`socialLinks` now require `^https?://` (a `javascript:`/`data:`/`ftp:` link is rejected). `pages/ProfilePage.tsx` renders both lists through `lib/safe-href.ts` `safeHref()` (defense in depth: a pre-existing bad row becomes plain text, never a live `href`). Also aligned the client `cleanUrls` cap with the schema (website 10 / social 20) so a valid edit cannot 400 the whole save. Tests: `me.patch-schema.test.ts`, `lib/safe-href.test.ts`, `lib/profile-patch.test.ts`. |
| F9 | **RESOLVED** | The dead `const [posts] = useState<Post[]>([])` is gone; `SearchPage` derives `brains`/`posts` from the owner-scoped reader state. |
| F13 | **RESOLVED (Phase 2)** | Dead code deleted: `lib/recommendations.ts`, `lib/recommendations.test.ts`, `hooks/use-recommendations.ts`, `lib/hive-mind.ts`, `lib/hive-maintenance-disabled.test.ts`. `countSourceLinks` — the one genuinely used helper — moved to a new pure `lib/source-links.ts` (`hooks/use-comments.ts` is its only importer); `FeedMode` moved to `lib/types.ts`; `lib/cold-start-content.ts` reduced to the two banner helpers it still exports. `lib/confetti.ts` is now unreferenced and was deliberately kept. The Phase 0 writer guard was re-registered (`hive-mind` dropped from the `comments` / `notifications` / `posts` writers, `reputation` moved to `NEVER_WRITTEN_STORES`, new test pinning the retirement). Stale smoke assertions updated (`feature-smoke-test.ts`); the two unreferenced duplicate scripts `feature-smoke-test.outer.ts` / `backend-stress.outer.mjs` were deleted. |
| F10 | **RESOLVED (Phase 2)** | `lib/message-identity.ts` (new): `MAX_MESSAGE_CONTENT_LENGTH = 5000`, `exceedsMessageContentLimit`, `selfSenderId`, `localParticipantIds`, `otherParticipantId`, `participantInitials`, `isOwnMessage`. `pages/MessagesPage.tsx` takes the owner id from `useAuth` — no `"me"` literal remains anywhere in `pages/` or `hooks/use-messages.ts` — refuses an oversize body with a toast and `maxLength`, and the attach button now refuses with an explicit toast instead of embedding a base64 data URL in `content`. Tests: `lib/message-identity.test.ts`. |
| F11 | **RESOLVED (Phase 2)** | `ReportBugModal.tsx` now says "Save on this device" and states the report **has not been sent to support** (the earlier copy implied egress). `api-server/src/routes/client-errors.ts` comment corrected to match the 403 stub. Test rail: `lib/hygiene.test.ts`. |
| F12 | **RESOLVED (Phase 2)** | `window.open` in `RuntimeEngine.tsx` and `runtime/BrainChatRuntime.tsx` now passes `"noopener,noreferrer"`; 8 icon-only `Button` sites got aria-labels (`PostCard.tsx` ×3, `ProfilePage.tsx` ×4, `StoriesBar.tsx` ×1); the 4 uncleaned post-action timers now go through a new `hooks/use-timeout.ts` (`useTimeout`, clears on unmount); **zero index keys remain** (all 51 `key={i|idx|index}` sites replaced — `MissionsPage.tsx` milestone drafts and `EditProfileModal.tsx` repeatable rows now carry stable editor ids); `scripts/supabase-probe.ts` `any` removed (0 `any` left in app source); both consent pages rewritten as real HTML documents (`public/privacy-policy.html`, `public/terms-of-service.html` — dark/light, TOC, retention table, honest "not legal advice" footer) keeping the URLs the readiness probes check. Test rail: `lib/hygiene.test.ts` (noopener, no index keys, icon-button names, timer hook, consent HTML). |

**Registry counts:** retiring `lib/hive-mind.ts` moved the writer guard from 29 written / 21 never-written / 11 multi-writer to **28 written / 22 never-written / 9 multi-writer** stores (`lib/hive-mind.ts` dropped from the `comments` / `notifications` / `posts` writers; `reputation` moved to never-written).

**Note:** the `§4 LOW` ledger rows (F9–F13) are the pre-fix snapshot. F9–F13 are all resolved as of the Phase 2 pass above; the row text is kept so the original counts stay auditable.

**New finding F14 (MEDIUM, fixed in the same pass):** `BrainDrawer.tsx` `ConnectionsTab`
listed **every** Brain in the browser in its "link a Brain" picker and tag-based
"related" suggestions (`idb.getAll("brains")`, unfiltered), and `lib/related.ts`
`getRelatedBrains`/`getRelatedPosts` read the whole store with no owner filter — so on a
shared browser another account's Brain titles/content could surface inside a Brain's
Connections tab. Fixed: both helpers now take an `ownerId` and filter through the shared
`isOwnedLocalBrain` / `localOwnerId === ownerId` rule, and `ConnectionsTab` passes the
active owner (tagged per-owner so a stale read never shows for a new account).
Test: `lib/related.test.ts`. This finding was **not** in the original §4 list because it
was uncovered while implementing F1/F2; it is recorded here so the report stays accurate.

---

## 0. Executive summary in one screen

**The single most important fact: the default build is deliberately content-frozen.**
Nearly every finding below is not a broken control — it is a working control whose
*product surface* has been switched off on purpose pending review. Grading those as
"bugs" would be wrong, so this audit ranks every finding against one explicit
baseline:

> **Baseline:** "the app works as a private, local-only, single-device tool; the
> social layer is dark by design."

Against that baseline the codebase is **unusually well defended** and unusually
honest: there is a single XSS sink behind a real sanitizer, no client `eval`, a
source-owned non-overridable release interlock layer (15 flags, all `false`), a
fail-closed production rate limiter, magic-byte media validation, and empty states
that say "not connected" instead of fabricating data.

But there are still **real defects that survive the baseline**, and two of them are
high-severity even as a local tool:

| # | Severity | Class | Finding | Where |
|---|----------|-------|---------|-------|
| F1 | **HIGH** | Product | **Search is a dead end inside the local-only app.** `SearchPage`'s `brains` and `posts` arrays are initialised empty and *never populated*: `setPosts` is called **0 times**, `setBrains` is only ever called to *delete* a row. Brains tab and Posts tab are always empty; the page still renders `Brains (0)` / `Posts (0)` and counts them into `totalResults`. A local-only user has no working search for their own content. | `pages/SearchPage.tsx:52-53`, `:119`, `:134-155`, `:242`, `:403` |
| F2 | **HIGH** | Product | **A post you compose can never be seen again.** `addPost` writes IDB then, because `sharedPosts` is gated off, returns `{status:"saved-locally", reason:"shared-posts-disabled"}`. The feed (`useSocial`) is built **only** from server pages and never reads IDB `posts`; there is no "my posts"/drafts list anywhere. The composer saves silently into a store with no reader in the default build. | `hooks/use-social.ts:170-205`, `hooks/use-social.ts:141-163`, `lib/post-publication.ts` |
| F3 | **MEDIUM** | Security | **PostgREST filter injection via unescaped `ilike` on `/experts`.** `` filters.expertise = `ilike.${req.query.expertise}` `` — length-capped at 100 but otherwise raw. PostgREST filter syntax is not escaped; commas/parens/dots can alter the query. Contrast `discover.ts:314` which *does* escape. | `api-server/src/routes/experts.ts:238` |
| F4 | **MEDIUM** | Security | **`fts.${q}` interpolates raw user text into a PostgREST filter** on public `GET /api/v1/search/skills` (q ≤ 500, no character allowlist). Same injection class as F3 on an unauthenticated route. | `api-server/src/routes/search.ts:79` |
| F5 | **MEDIUM** | Ops | **Shared rate-limit store is wired only for Cloudflare Workers.** `configureSharedRateLimitStore(createWorkerRateLimitStore(...))` exists only in `worker/index.ts:104`. The Node/Netlify paths rely on `REDIS_URL` and otherwise take `createUnavailableLimiter()` in production → every `/api/*` request returns **503** unless Redis is configured. This is documented and intentional, but it is a deployment footgun worth an explicit readiness check. | `api-server/src/lib/rate-limit.ts:255-280`, `worker/index.ts:104`, `netlify/functions/api.mts:88` |
| F6 | **MEDIUM** | Data retention | **`refreshLocalData()` is device-wide, not owner-scoped.** It clears 18 object stores for *all* accounts on the browser (`idb.clearAll`), gated by a weak phrase prompt (`im admin`). `clearOwnedLocalData(ownerId)` (which is owner-scoped) is the safe alternative. | `lib/data-maintenance.ts:35`, `pages/SettingsPage.tsx:122-140` |
| F7 | **MEDIUM** | Data retention | **No React Query cache purge on sign-out / account switch.** QueryClient `gcTime` is 30 min; non-owner-scoped keys (`["topics"]`, `["analytics_events"]`, `["discover"]`, `["user-search"]`) can outlive an account change within the same tab. Most keys *are* owner-scoped (good), but sign-out does not `queryClient.clear()`. | `hooks/use-topics.ts:31`, `hooks/use-recommendations.ts`, `auth/AuthContext.tsx:393-410` |
| F8 | **MEDIUM** | Security | **Profile `socialLinks` accepts any URL scheme server-side and is rendered raw into `href`.** `ProfilePatchSchema` uses `z.string().url()` for `websiteLinks`/`socialLinks` (`me.ts:63-64`), and zod `url()` accepts `javascript:`/`data:`/`ftp:` (verified: `z.string().url().safeParse('javascript:alert(1)')` → `true`). `ProfilePage.tsx:568` renders social links as `<a href={link} target="_blank" rel="noopener noreferrer">` with **no scheme check** (website links at `:582` at least prefix non-`http` values with `https://`). The client `buildProfilePatch` filters to `^https?://` (`profile-patch.ts:92,98-105`), but that is not an authority: a direct API call (or a pre-existing row) can store a `javascript:` URL that renders as a live link. | `api-server/src/routes/me.ts:63-64`, `pages/ProfilePage.tsx:568`, `lib/profile-patch.ts:92` |
| F9 | **LOW** | Product | `SearchPage` `const [posts] = useState<Post[]>([])` — a `useState` whose setter was deliberately removed; `matchingPosts` is always `[]`. A source-grep test asserts the store is *not* loaded (containment), so this is containment working as designed — the finding is that the *product* has no replacement. | `pages/SearchPage.tsx:53`, `search-cache-privacy.test.ts` |
| F10 | **LOW** | UX honesty | `MessagesPage` hardcodes `senderId:"me"` / `participantIds:["me",…]`; DM "image" is a 1 MB base64 data URL in `content` while the shared server caps content at 5 000 chars. Only reachable in local mode; attachment button toasts "not available yet" for shared. | `pages/MessagesPage.tsx`, `lib/api/messages.ts` |
| F11 | **LOW** | Ops | `POST /api/client-errors` is a 403 stub (reports never shipped). `ReportBugModal` stores bug reports in `localStorage` only and says so. Honest, but there is no support egress. | `api-server/src/routes/client-errors.ts`, `ReportBugModal.tsx` |
| F12 | **LOW** | Hygiene | 45 `console.log`, 34 `key={i}`, 7 unlabeled icon buttons, 3 uncleaned `setTimeout`s, `window.open` without `noopener` (`RuntimeEngine.tsx:438`, `runtime/BrainChatRuntime.tsx:391`), consent HTML stubs 4.2/5.1 KB. | see §4 LOW |
| F13 | **LOW** | Dead code | `lib/recommendations.ts` is imported only for a `type` (`HomeFeed.tsx:16`); `hooks/use-recommendations.ts` (`useAnalyticsEvents`) has no callers; `lib/hive-mind.ts` legacy helpers are hard-disabled and never invoked (`legacyMaintenanceAvailable()` returns `false`). | see §4 LOW |
| F14 | **MEDIUM** | Privacy | **Cross-account Brain exposure in Connections.** `BrainDrawer.tsx` `ConnectionsTab` filtered only `b.id !== brain.id` over an unfiltered `idb.getAll<Brain>("brains")`, and `lib/related.ts` `getRelatedBrains`/`getRelatedPosts` read the whole store with **no owner filter** — so on a shared browser another account's Brain titles (and tag "related" suggestions/posts) surfaced inside a Brain's Connections tab. **Found during the F1/F2 implementation, fixed in the same pass** (see §0.1). | `BrainDrawer.tsx:1421-1428`, `lib/related.ts:22,46` |

**Not a bug (verified working as designed — do not "fix" blindly):**

- All 15 `CONTENT_RELEASE_GATES` are `false` and **non-overridable** by env or DB flag.
- `/api/feed` returns `404 FEATURE_DISABLED` for both tabs; `/feed/following-v2` is a hard 503.
- `/mentors/*` — the earlier worry about `/mentors/me/mentee` and `/mentors/me/mentor`
  lacking `requireAuth` is **resolved: `router.use("/mentors", …, requireAuth, requireMappedIdentity)`
  covers them** (`mentors.ts:163-170`). Mutations additionally pass `requireMentorshipMutations`.
- `skills.ts` PUT/DELETE call `verifiedOwner(auth.uid)` → `lookupMappedIdentity` and reject on
  mismatch; GETs are `optionalAuth` by design.
- `use-boards`, `use-saved-posts`, `use-messages` shared path, `lib/supabase-storage.ts`
  (2 MB + JPEG/PNG/WebP magic-byte check + post-upload uid re-verify) are all correctly owner-scoped.
- Rate-limit tiers, listener cleanup, `api-client.ts`, `auth-token.ts`, `supabase-auth.ts`,
  AuthContext generation guards, `reactToPostMutation` rollback tagging, `buildQuery`,
  analytics consent + flush, `/brains` `is_public` re-verification, `partitionDueActions`,
  `ReportBugModal` try/catch scope, `use-missions` owner scoping — all verified sound.

---

## 1. Engineering essay — what this codebase is, and how it got here

**MindSpool is a local-first knowledge tool with a social layer that is built but
deliberately switched off.** The architecture is shaped by one governing decision:
*never let an unverified visibility/ownership path touch shared content.* Almost every
unusual thing in the repo is a consequence of that rule.

**The release-interlock layer is the spine.** `api-server/src/lib/content-release-gates.ts`
is a frozen object of 15 booleans, every one `false`, with the comment that env
variables and DB flags **cannot override** them. That is why the same feature can appear
"implemented" (routes, schemas, UI, tests all present) yet return `404 FEATURE_DISABLED`
at runtime. The client mirrors this with `env.features.*` all defaulting `false`
(`lib/env.ts:60-80`), and `.env.example` matches. The database has a third layer
(`server_feature_flags`, 27 rows all false on both projects per the 2026-12-17 audit).
Three independent layers, all open by default only in the *approval* sense and all
closed in the *runtime* sense. This is unusually disciplined.

**The consequence is a "dark by design" product.** The For-You feed 404s, the Following
feed 503s, the vote route 503s, recommendations fail closed, `/api/events` 403s,
shared messaging needs three flags, and the post-creation path degrades gracefully:
`addPost` writes to IndexedDB and then returns an explicit outcome
(`saved-locally` / `needs-review` / `published`) with a `reason` — never pretending a
held draft was published. That *honesty* is the codebase's strongest trait: outcomes,
toasts, empty states and settings all say exactly what is and isn't happening
("not connected", "not enabled yet", "stored locally, not sent").

**Where it hurts is the seam between "local-first personal tool" and "content-frozen
social app."** The team closed the read paths (feed, search, related) to avoid serving
unverified content — correctly. But they did not add a *local* replacement, so a
local-only user's own content becomes invisible: search reads nothing (F1), the
composer saves into a store the feed never reads (F2). This is the central product
tension the roadmap must resolve, and it is a *product-completeness* gap, not a
security hole.

**Security posture is strong.** One `dangerouslySetInnerHTML` sink
(`feed/PostCard.tsx:499`) goes through `sanitizeHtml`. No client `eval`/`new Function`.
A real CSP (`script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors`)
asserted by e2e. Magic-byte media validation with a 2 MB cap. Production rate limiting
fails closed (503) rather than silently going per-instance. The residual security
findings are narrow (F3/F4: two unescaped PostgREST filter interpolations on
catalogue/search routes) and belong to the "shared catalogue" surface, which is
themselves dark by default — so their blast radius is capped until those flags turn on.

**Operational posture has two sharp edges.** (a) The production rate limiter depends on
`REDIS_URL`; without it the API refuses traffic by design (F5) — correct but easy to
trip when deploying. (b) Device-wide local-data reset (F6) and missing query-cache
purge on sign-out (F7) are retention risks that matter the moment a browser is shared.

**Test investment is real:** 353 test files / 1 776 tests pass; 33 333 test LOC against
64 430 product LOC; e2e asserts exact CSP directives. The weakness is that ~29 test
files are *source-grep* assertions (e.g. `search-cache-privacy.test.ts` forbids
`idb.getAll<Brain>("brains")` in `SearchPage`), which lock in the containment but can
go stale against refactors — one smoke test already asserts against code that no
longer exists.

---

## 2. Topology at a glance (verified)

- **Client:** React 19 + wouter (13 lazy pages, `BrainDrawer` eager), TanStack Query v5
  (staleTime 5 min, gcTime 30 min, no refetchOnWindowFocus, retry 1).
- **Local store:** IndexedDB `brainBuilder` v22, **50 object stores** (29 written,
  21 never-written, 11 multi-writer). Only `lib/brain-sync-local-experiment.ts` opens
  raw `indexedDB`; only `lib/local-analytics-control.ts` uses a raw readwrite tx;
  bulk clears only in `data-maintenance.ts` and `SettingsPage`.
- **API:** Express (`api-server/src/app.ts`), 32 route modules, 3 rate-limit tiers
  (read/auth/media), `/api` no-store, production rate limiter fail-closed.
  Served by `server.ts` (`0.0.0.0:PORT`, CSP), Netlify function (`NODE_ENV=production`,
  `TRUST_PROXY=false`), and a Cloudflare Worker (`worker/index.ts`, the only place the
  shared rate-limit store is wired).
- **Identity:** Supabase auth UUID is canonical (`uid` → lowercased `mappedUserId`),
  mirrored into `user.id` so hook keys (`user.uid ?? user.id`) match. No secondary map.
- **Routes:** `/`, `/search`, `/missions`, `/personality-test`, `/onboarding`,
  `/community`, `/saved`, `/messages`, `/notifications`, `/profile`, `/library`,
  `/topics(/:id)`→`/community`, `/settings`, fallback `NotFound`.

---

## 3. Feature-by-feature flow map (Click → handler → state → API/IDB → render)

Legend: ✅ works · ⛔ deliberately closed (fails closed with honest copy) · 🟡 degraded/partial.

| Feature | Flow (condensed) | Status |
|---|---|---|
| **Sign in / sign up** | `AuthContext` bootstrap → restore guest or Supabase session → `loadSupabaseProfile` → apply `pending-signup` once per email → `setUser`/`setProfile`. Generation guard prevents stale apply. | ✅ |
| **For-You feed** | `HomeFeed`→`useSocial("foryou")`→`useInfiniteQuery(["posts",…])`→`GET /api/feed` → **404 `FEATURE_DISABLED`** → `feedFailed` ref set → empty state. Never reads IDB `posts`. | ⛔ (empty by design) |
| **Following feed** | `useSocial("following")`→`GET /api/feed?mode=following` / `/feed/following-v2` → **503**. `follow` mutation gated on `env.features.followingFeed` (false). | ⛔ |
| **Create post** | `PostCreator`→`handleCreatePost`→`addPost`: `idb.putStrict("posts")` → gate check → `holdPostForReview()` (queue) → `{status:"saved-locally", reason:"shared-posts-disabled"}` → toast. Post never appears in feed or search. | 🟡 saves invisibly (F2) |
| **React / vote (binary)** | `PostCard`→`reactToPostMutation`: optimistic toggle, `idb.putStrict`, then `POST /api/posts/:id/react` (503 when enabled) → `queueOfflineAction`. Rollback only on local IDB failure (tagged `shouldRollback`). | 🟡 local toggle persisted; server dark |
| **Weighted vote** | `useWeightedPostVote`→`enabled` requires `weightedPostVotingAvailable()` (always false) → never queries. | ⛔ |
| **Search** | `SearchPage`: `matchingCircles` (live) + `matchingBrains` (array never filled) + `matchingPosts` (always `[]`) + `useUserSearch` (gated) → renders counts incl. zeros. `POST /api/v1/search` returns `results: []` placeholder. Banner says brain/post search "temporarily unavailable". | ⛔ + F1 (dead) |
| **Brains (local)** | `useDatabase`→`queryFn` reads IDB `brains`, owner-filtered, `isVisibleLocalBrain`, merges cloud via `mergeCloudWithLocal`; save via `idb.saveBrainWithNodes`. | ✅ |
| **Brain share (cloud)** | `BrainDrawer.saveOwnerBrainSnapshot`: requires owner, `loadBrainData` owner check, default branch, rejects attachments, CAS via `saveBrainSnapshot` (revision check), then persists cloud revision locally. `POST /brains` legacy route is a hard 503. | ✅ (fail-closed CAS) |
| **Messages** | Local mode: IDB conversations/messages, `senderId:"me"`. Shared mode requires `sharedMessaging`+session uid===owner + server flags; attachments refused for shared. | 🟡 local works; F10 |
| **Communities / Circles** | `useCommunities`: shared path gated (`CONTENT_RELEASE_GATES.sharedCircles=false` → `setDisabledForAccount` → local `loadLocal`), local CRUD owner-checked; join/leave local-only (`privacy` rules honored). Create via `CreateCircleDialog`. Connections/leaderboard panels say "not connected". | 🟡 local Circles work |
| **Profile** | `ProfilePage`: self edits via `EditProfileModal`→`buildProfilePatch`→`PATCH /api/me/profile`; other `?userId=` → "Public profile lookup is not enabled yet". `handleAction` toasts "needs a backend user system". | ✅ self; ⛔ other |
| **Settings / privacy** | `SettingsPage`: appearance, discoverability (needs server `isDiscoverable`), local analytics toggle/clear, refresh-local-data (F6). | 🟡 |
| **Saved / boards** | `useSavedPosts` module store (one load per account, `useSyncExternalStore`); `useBoards` owner-filtered IDB; `SavedPage` boards. `handleCreateCollection` guarded by `creating`. | ✅ |
| **Missions / habits / check-ins / leaderboard** | `useMissions` owner-scoped IDB; `MissionsPage` has `isLoading`+empty; leaderboard gated. | 🟡 local |
| **Notifications** | `useNotifications` owner-filtered IDB; only writer is hard-disabled hive-mind, so store is effectively empty in prod; `markAsRead` unawaited in `NotificationsPage.tsx:36`. Page says "stored on this device only". | 🟡 empty by design |
| **Offline sync** | `use-offline-sync` partitions due vs waiting, respects backoff; `requiresManualSyncReview()` always `true` → nothing auto-replays; `SyncAttentionNotice` says "recovery tool is not yet available". Queue cap 50. | ⛔ write-only by design |
| **Analytics** | Consent epoch + content-type guard; local `analytics_events`; `getVisibleAnalyticsEvents` returns `[]` unless enabled. `useAnalyticsEvents` has no callers. | ✅ consent-safe; dead hook |
| **Bug report / client errors** | `ReportBugModal` writes `brain_builder_bug_reports` to localStorage (try/catch sound); `POST /api/client-errors` 403 stub. | 🟡 local only (F11) |
| **Auth profile image** | `lib/supabase-storage.ts`: ≤2 MB, JPEG/PNG/WebP + magic bytes, `POST /api/me/profile-image/:kind`, re-verify uid unchanged. | ✅ |

---

## 4. Findings — ranked, with retention / stability / speed impact

Impact is annotated as **R**etention (data/product), **S**tability, **Sp**eed.

### HIGH

**F1 — Search cannot find the user's own content (local-only dead end).** R ● ● ● / S ● / Sp —
`SearchPage` initialises `brains`/`posts` empty (`:52-53`); `setPosts` is called 0 times and
`setBrains` only removes a deleted brain (`:119`). Brains and Posts tabs always render empty
while header counts read `Brains (0)` / `Posts (0)`. Even a wholly local user cannot search
their own brains or posts. *Not a privacy bug* — a source-grep test
(`search-cache-privacy.test.ts`) forbids loading the stores, so containment holds; the issue is
there is no local replacement search path. **Fix:** add a local-owner-scoped search reader
(`idb.getAllStrict` filtered by `localOwnerId`, matching the `useDatabase`/`useSavedPosts`
owner discipline) behind the existing "temporarily unavailable" copy, or make the copy explicit
that search covers Circles/people only.

**F2 — Composed posts are saved into a store the UI never reads.** R ● ● ● / S — / Sp —
`addPost` (`use-social.ts:166-268`) always `idb.putStrict("posts", ownedPost)` first, then in the
default build returns `saved-locally / shared-posts-disabled`. `useSocial`'s `posts` memo
(`:141-163`) is built **only** from `query.data.pages` and never from IDB, and there is no
drafts/"my posts" surface. Result: the composer appears to succeed, the toast is honest, but the
content is unreachable except by raw IDB. **Fix:** add a local "Your posts (on this device)"
list reading owner-scoped IDB `posts` (reuse the `useSavedPosts` module-store pattern so it's
one read per account, not one per card).

### MEDIUM

**F3 — PostgREST `ilike` filter injection on `/api/experts`.** R — / S ● / Sp —
`experts.ts:238` `` filters.expertise = `ilike.${req.query.expertise}` `` (len ≤ 100, no escape).
PostgREST filter grammar is structural and URLSearchParams only percent-encodes; commas/parens
survive as logic. Compare the correct pattern in `discover.ts:314`
(`query.replace(/[.*+?^$()|[\]\\]/g, "\\$&")`) and `skills.ts:156` (strict slug regex).
**Fix:** escape or slug-validate `expertise`, add a test like the existing `discover` one.
Note `/api/experts` is mounted (`routes/index.ts:69`) and `optionalAuth`, so reachable
unauthenticated (data is public-only rows, so impact is query integrity / error surface, not
exfiltration of private rows).

**F4 — Raw `fts.${q}` interpolation on public `GET /api/v1/search/skills`.** R — / S ● / Sp —
`search.ts:79` interpolates `q` (≤ 500 chars, no allowlist) into a PostgREST filter. Same class
as F3 on an unauthenticated route. **Fix:** parameterize/escape per PostgREST fts syntax and
reject control/structural characters; add a unit test on the query builder.

**F8 — Stored-URL scheme injection in profile social links (renders as live `href`).**
R ● / S ● / Sp —
`ProfilePatchSchema` types `websiteLinks`/`socialLinks` as `z.array(z.string().url().max(2000))`
(`me.ts:63-64`). Zod's `.url()` accepts `javascript:alert(1)`, `data:text/html,…` and `ftp://x`
(verified by running zod). `ProfilePage.tsx:568` renders social links with **no scheme check**:
`<a href={link} target="_blank" rel="noopener noreferrer">`. Website links (`:582`) escape by
accident (it prefixes any value that does not start with `http` with `https://`), but `javascript:` and `data:`
*start with* neither `http` so they get prefixed → safe; **social links have no such guard and
are directly exploitable.** The client `cleanUrls` filter (`profile-patch.ts:98-105`) only
restricts what the *UI* sends; a direct PATCH (or a row written before that filter) persists the
value. **Fix:** add `refine(v => /^https?:\/\//i.test(v))` to both array element schemas
server-side (mirroring `avatarUrl`/`coverUrl`'s `startsWith("https://")` pattern), and add a
render-time guard in `ProfilePage` (`safeHref` helper) as defense in depth. This is the same
class as the client/server divergence that the previous revision (blueprint §4.1, "two keys for
one decision") was about — the server must be the authority.

**F5 — Production rate limiter depends on `REDIS_URL`; shared store only wired in the Worker.**
R — / S ● ● / Sp ●
`rate-limit.ts:255-280`: if `sharedRateLimitStore` is null (always in Node/Netlify) and
`!config.redis.url`, `createRateLimiter` returns `createUnavailableLimiter()` in production →
**503 on every `/api/*`** (health bypasses). `configureSharedRateLimitStore` is called only in
`worker/index.ts:104`. Documented in `NETLIFY_DEPLOYMENT.md:68` as intentional, and
`/api/ready` reports not-ready. **Fix (ops, not code):** add a startup assertion/log that names
`REDIS_URL` as the missing dependency, and a deployment checklist test that fails if the Node
entrypoint runs in production without a store/Redis.

**F6 — `refreshLocalData()` clears all accounts' local data device-wide with a weak phrase
gate.** R ● ● / S ● / Sp — `data-maintenance.ts:35` `idb.clearAll(REFRESHABLE_STORES)` wipes
18 stores for *every* owner on the browser; gate is the phrase `im admin` (not a security
control). `clearOwnedLocalData(ownerId)` exists and is the correct owner-scoped primitive.
**Fix:** route the "refresh" action through `clearOwnedLocalData(activeOwnerId)` (or at minimum
confirm the active account and warn that other accounts on this browser are affected).

**F7 — No `queryClient.clear()` on sign-out / account switch.** R ● ● / S ● / Sp —
`AuthContext.logOut` (`:393-410`) signs out but does not clear the React Query cache
(`gcTime` 30 min). Owner-scoped keys (`["posts", ownerId, …]`, `["brains", ownerId]`, etc.)
are protected by the key, but non-owner keys — `["topics"]` (public, fine), `["analytics_events"]`
(dead), `["discover"]`, `["user-search", q]` (gated) — can survive a same-tab account switch.
**Fix:** call `queryClient.clear()` (or remove all non-shared keys) in `logOut` and on
`applySession` account change; already partially mitigated by `AuthContext` resetting `profile`.

### LOW

- **F9** `SearchPage` `useState<Post[]>([])` with no setter — dead state kept for the
  containment test. Remove the state once F1 is decided, keep the test's *intent*.
- **F10** `MessagesPage` `senderId:"me"` / base64 image in `content`; shared server caps content
  at 5 000 chars, so an "image" DM would not survive shared mode. Blocked for shared already
  (toast). Local-only.
- **F11** `/api/client-errors` 403 stub + localStorage-only bug reports — no support egress.
- **F12** Hygiene ledger: 45 `console.log`; 34 `key={i}`; 7 unlabeled icon buttons
  (`ProfilePage.tsx:343,362,396,399`; `PostCard.tsx:379,848,875`); 3 uncleaned post-success
  `setTimeout`s; `window.open` without `noopener` (`RuntimeEngine.tsx:438`,
  `runtime/BrainChatRuntime.tsx:391`); consent HTML stubs 4 213 / 5 115 bytes; 4 `any`, 0 TODO.
- **F13** Dead code: `lib/recommendations.ts` (only a `type` import in `HomeFeed.tsx:16`);
  `hooks/use-recommendations.ts` `useAnalyticsEvents` (no callers); `lib/hive-mind.ts` legacy
  helpers hard-disabled (`legacyMaintenanceAvailable()` → `false`, never invoked);
  `COLD_START_POSTS` unused in prod; one smoke test asserts against removed code
  (`feature-smoke-test.ts:113`).

---

## 5. Simulated QA — stress, attack and edge scenarios (results)

Each scenario states the expected invariant and the observed behaviour from source.

| Scenario | Expected | Observed | Verdict |
|---|---|---|---|
| Paste `<img onerror>` in a post, comment, message, bio | No script execution | Single sanitized HTML sink (`PostCard.tsx:499`) via `sanitizeHtml`; everything else rendered as text nodes | ✅ PASS |
| `javascript:` / `data:` in social/website URL | Rejected or neutralised | zod `url()` accepts `javascript:`/`data:`/`ftp:`; server schema does not restrict scheme; `ProfilePage.tsx:568` renders social links as raw `href={link}`. Website links are prefixed with `https://` when not starting with `http`, so they are safe; avatar/cover enforce `https://`. Social links are **not** guarded. | ❌ F8 |
| Oversized upload (>2 MB) | Rejected | `lib/supabase-storage.ts` 2 MB cap + magic-byte check | ✅ PASS |
| Spoof `Content-Type: image/png` on HTML | Rejected | Magic bytes checked, not just header | ✅ PASS |
| Account switch in same tab | No prior account's data shown | Owner-scoped keys and `localOwnerId` filters on every local reader checked; `useBoards`/`useSavedPosts`/`useMessages` all guard | ✅ PASS |
| Sign out then back in as another account | No cached leakage | F7: query cache not cleared; non-owner keys could persist; owner-scoped keys safe | ⚠️ F7 |
| Forged `X-Forwarded-For` on Netlify | Untrusted | `TRUST_PROXY=false`, IP from `context.ip`, rejects non-IP | ✅ PASS |
| Rate-limit flood | 429 after budget | Tiers enforced; production fails closed 503 without Redis | ✅ (with F5 caveat) |
| Community/leaderboard with no backend | Honest empty, no fake data | "not connected"/"unavailable" copy verified | ✅ PASS |
| `?userId=` for another user on Profile | No data or honest refusal | "Public profile lookup is not enabled yet" | ✅ PASS |
| Offline then online | No silent replay of uncertain writes | `requiresManualSyncReview()` always true; `SyncAttentionNotice` admits no recovery tool | ✅ (by design) |
| Double-click "Create collection" | One mutation | Button `disabled={creating}` | ✅ PASS |
| Duplicate submit on create post / message | Not duplicated | Guarded; `addPost` returns explicit outcome | ✅ PASS |
| `clearOwnedLocalData(ownerId)` vs other accounts | Only owner's rows removed | Owner filter on 26 stores; excludes `profile`/`settings` | ✅ PASS |
| `refreshLocalData()` vs other accounts | Should be owner-scoped | Clears 18 stores device-wide (F6) | ❌ F6 |
| Brain share with attachments | Refused | Explicit error before upload | ✅ PASS |
| Brain CAS conflict | No overwrite | revision compare before `saveBrainSnapshot` | ✅ PASS |
| `expertise` query with `,` `(` `)` | Escaped | Not escaped (F3) | ❌ F3 |
| `q` in skill search with `&`,`|`,`(`,`)` | Escaped | Not escaped (F4) | ❌ F4 |

---

## 6. Security summary (attack surface)

- **XSS:** one `dangerouslySetInnerHTML` sink, sanitized; CSP `script-src 'self'`;
  no `eval`/`new Function`; `referrerPolicy="no-referrer"` on story images. Strong.
- **Injection:** two unescaped PostgREST filter interpolations (F3, F4) — the only two found
  in a full sweep of every `eq/ilike/fts` interpolation; all others use validated slugs, UUIDs
  or mapped IDs. `buildQuery` uses `URLSearchParams` (percent-encodes, does not sanitize
  PostgREST grammar) so escaping must happen at the call site.
- **AuthZ:** `/mentors` guarded at router level (resolved); `skills` PUT/DELETE map identity;
  `posts` mutations require auth + mapped identity; legacy `/posts` and `/brains` writers are
  hard 503. `tsrg/status` and `/discover/search-users` are intentionally unauthenticated
  read-only public data (verify `is_discoverable`/ `status=published` filters remain — they do).
- **Secrets:** `RUNTIME_ENV_KEYS` for Netlify; no service-role key in `VITE_*` (verified in docs
  and `.env.example`). Story cleanup requires ≥32-byte secret with `timingSafeEqual`.
- **Headers:** API `no-store`; `Cache-Control: no-store` set on 5xx; CSP on `server.ts`.

---

## 7. Research-backed A/B upgrade experiments

Each experiment names a **baseline (A)**, a **change (B)**, a falsifiable **hypothesis**, and
**metrics**. "Research-backed" means grounded in a known, testable principle — not speculation.

### E1 — Local search over owner-scoped content (addresses F1)
- **Principle:** users must be able to retrieve their own writes (recall over recall-precision).
- **A:** `SearchPage` brains/posts empty; banner says search unavailable.
- **B:** add an owner-scoped `idb.getAllStrict<Brain/Post>` reader with the same
  `localOwnerId` filter used by `useDatabase`/`useSavedPosts`, wired into `matchingBrains`/
  `matchingPosts`; keep the containment test updated to assert *owner-filtered* access.
- **Hypothesis:** local-only users can find their own brains/posts; zero cross-owner rows ever
  appear in results.
- **Metrics:** "search result found" rate for self-created content (target ≥ 95%);
  zero cross-owner leakage (must be 0); p50 search latency from IDB.

### E2 — "Your posts (on this device)" surface (addresses F2)
- **Principle:** a save that is not observable is indistinguishable from data loss.
- **A:** compose → saved-locally toast → post unreachable.
- **B:** module-store reader (like `useSavedPosts`) listing owner-scoped IDB `posts`, surfaced
  under Profile or a "Drafts" tab.
- **Hypothesis:** users see and can manage posts they created while the shared feed is gated.
- **Metrics:** % of `saved-locally` outcomes later viewed; count of orphaned local posts (→ 0);
  no N-reads-per-card regression (reads per screen constant w.r.t. list length).

### E3 — Escape PostgREST filters at the call site (F3/F4)
- **Principle:** defense-in-depth on the query builder boundary.
- **A:** raw `ilike.${x}` / `fts.${q}`.
- **B:** a single `escapePostgrestValue()` helper used everywhere, plus a unit test per call site
  mirroring `discover.ts`.
- **Hypothesis:** structural characters in input never alter the filter AST; malformed queries
  return 400, not 502.
- **Metrics:** injection-shaped queries returning 4xx (100%); zero 502 from filter parsing.

### E4 — Owner-scoped reset + cache purge on account change (F6/F7)
- **Principle:** least-surprise data lifecycle; PII/retention hygiene.
- **A:** device-wide clear + no cache purge.
- **B:** `refreshLocalData` → `clearOwnedLocalData(activeOwner)`; `logOut` → `queryClient.clear()`.
- **Hypothesis:** switching accounts never exposes the previous account's cached or cleared data.
- **Metrics:** cross-account visible-rows = 0 in a two-account browser test; cache keys after
  logout = 0.

### E5 — Startup dependency assertion (F5)
- **Principle:** fail-closed should *announce* its cause.
- **A:** production without `REDIS_URL` → silent 503 storm.
- **B:** log a single structured error at boot naming `REDIS_URL`; `/api/ready` already not-ready.
- **Hypothesis:** operators identify the misconfiguration immediately rather than through 503s.
- **Metrics:** time-to-diagnosis from a deployment log.

---

## 8. Prioritized roadmap

| Phase | Items | Rationale |
|---|---|---|
| **P0 — now, low-risk, no gate changes** | F3, F4 (escape filters); F8 (scheme-validate profile URLs + `safeHref` render guard); F7 (`queryClient.clear()` on logout/switch); F6 (owner-scoped reset); F5 (startup assertion + readiness test) | Pure hardening; no shared surface enabled; small diffs; tests exist to mirror. |
| **P1 — product completeness, local-only** | F1 (local search), F2 ("your posts on this device"), remove dead `useState` in `SearchPage`, delete dead `recommendations.ts`/`useAnalyticsEvents` | Restores the local-tool loop without touching any release gate. |
| **P2 — hygiene** | F12 ledger (unlabeled icon buttons for a11y, `noopener`, `key={i}`, `console.log`, uncleaned timers), update stale smoke test, grow consent HTML | Cheap, visible quality; accessibility compliance. |
| **P3 — gated, only after review** | Any activation of `CONTENT_RELEASE_GATES` (shared posts/comments/votes/circles/etc.), `REDIS_URL` provisioning for a runtime, `client-errors` ingestion | Requires two-account acceptance at the gate level; out of scope for this branch. |

---

## 9. What this audit did NOT verify (honest gaps)

- No live Supabase/Redis was contacted this pass; DB-side `server_feature_flags` and schema
  state are taken from the 2026-12-17 audit and the SQL/migrations in-repo.
- **F8's** *exploitability in the wild* was not measured against a deployment: the defect is
  confirmed in code (server schema accepts arbitrary schemes; `ProfilePage.tsx:568` renders
  raw `href`), but the practical risk depends on whether `/api/me/profile` is reachable by
  untrusted writers in the target deployment (owner-only edit path today).
- e2e (`test:e2e`) was not run in this read-only pass; unit suite/gates are from the prior
  commit `789801a` (353 files / 1 776 tests, eslint 0, typecheck 0, build 0, 0 vulns).
- No performance profiling was run; speed notes are structural (hook fan-out, query keys).

---

## 10. Confirmation required before any edit

This pass made **no product-code changes**. Before I touch product code I need a decision on:

1. **Scope:** fix only P0 hardening (F3–F8), or also P1 product completeness (F1/F2)?
2. **Search (F1):** restore a *local owner-scoped* search, or keep search intentionally
   unavailable and only make the copy explicit? (This is a product decision about the
   "local-only personal tool" baseline.)
3. **"Your posts" (F2):** add an on-device drafts list, or leave composed posts held until the
   shared feed is approved?
4. **Reset (F6):** switch `refreshLocalData` to owner-scoped `clearOwnedLocalData` (my
   recommendation), or keep device-wide with a stronger confirmation?
5. **URL scheme guard (F8):** should I restrict `websiteLinks`/`socialLinks` to `https://`
   server-side (mirroring `avatarUrl`/`coverUrl`) plus a render-time `safeHref` guard? I
   recommend yes as part of P0.

Answer these and I'll implement the agreed phases with tests, run the full gate suite
(vitest, eslint, typecheck, build, `security:audit`), and report back before any PR.
