# Brain Drain — Full Repository Production Audit

**Audit date:** 2 December 2026  
**Audited branch:** `codex/production-readiness-2026-12-02`  
**Audited code base:** default branch `arena/7af7488e-brain-drain-redit` at `65c892f262953db328d21b3d8975d0e06bbacfe3`, plus the CI workflow change at `b442e6fc1589e1e681f0ff326d11a47385283490`  
**Audit type:** source-level repository, architecture, security, data, feature, test, CI and merge-readiness review  
**Decision:** **NOT PRODUCTION READY. NOT READY FOR DIRECT MERGE TO `main`.**

This report is a release-readiness assessment, not a certification. It separates source-confirmed behavior from historical database observations and controls that still need isolated, authorized verification.

---

## 1. Executive decision

Brain Drain has a substantial amount of application code, test coverage, safety scaffolding and prototype work. Several important risks have already been contained by making routes fail closed rather than allowing uncertain writes. Those controls are useful, but the result is not yet a complete multi-user production application.

The principal blockers are:

1. Firebase and Supabase use different identity domains. The application does not yet have a complete, trusted, deployed account-provisioning and identity-mapping lifecycle.
2. The repository's migration files and historical live-schema records do not agree. Observations of the follow tables and other objects have changed across snapshots, and current effective permissions have not been independently re-verified.
3. The API uses a Supabase service-role client. That role bypasses RLS, so correctness depends on every route's own server-side ownership and visibility checks. A route-level pause does not secure direct database access, older clients, privileged functions or other writers.
4. Account-scoped data recovery is incomplete. Local IndexedDB and React Query data are not consistently account-bound; some features are local-only, and offline actions are deliberately held rather than replayed.
5. Core user-facing features—including reactions, Following, cloud brain saves, publication and some Circle functions—are unavailable or only partially implemented.
6. Backup and restore are not verified. The repository's legacy backup script is explicitly unsafe as a production recovery procedure.
7. Automated browser, real Firebase/Supabase, RLS, multi-device, mobile and restore tests have not been demonstrated for the current audited commit.
8. The branch intended for review is not a direct child of `main`. The current default branch is already 10 commits ahead of the common ancestor with `main`, and the existing PR #3 is marked non-mergeable. Five important files have documented two-sided changes that require a deliberate three-way reconciliation.

**Recommendation:** Keep production rollout and direct merge to `main` blocked. Use this report to close the P0 and P1 items, reconcile the branch history, and obtain fresh test evidence before approving a merge.

## 2. Scope and evidence standard

### Reviewed

- Repository metadata, current working branch, recent commit history, branch topology and pull-request metadata.
- Package scripts, dependencies, TypeScript and Vitest configuration, CI workflow, Dockerfile, environment template and server startup.
- React route structure, authentication context, query/cache setup and major product modules.
- Express API mounting, authentication middleware, Firebase token verification, Supabase service-role client, rate limiting, health checks and selected route handlers.
- Local IndexedDB and offline queue behavior.
- Firestore rules.
- Supabase migration inventory, reviewed SQL files, proposal files, schema/identity/recovery documentation and feature-readiness notes.
- Home feed, Circles/Community, comments, Stories, Brains/Library, Search, Missions, Messages, Notifications, Profile and Settings at source level.
- The known PR #3 merge conflict report and the actual patches for the five files identified as changed on both sides.

### Evidence labels used

- **Source confirmed:** visible in the audited source code or configuration.
- **Documented historical observation:** recorded in the repository's earlier schema/test documents; not assumed to be the current live state.
- **Implemented, not integrated:** code or a test exists but is not mounted, used in the real product flow, or wired to the required services.
- **Partially implemented / local-only:** works within one browser/device or with synthetic data, but not as a production multi-user service.
- **Paused / fail-closed:** the route or user action intentionally rejects or returns an unavailable state.
- **Unverified:** requires an approved isolated service, real browser, deployment or recovery environment.

### What was not done

No production database rows, user content, passwords, API keys or secret values were read. No live SQL, migration, data repair, account mapping, backup/export, restore, deletion, feature-flag activation or deployment was performed. No database state was changed.

A fresh local test run was not performed in this audit. The GitHub connector provided source access, but not an executable local checkout and the ability to run the repository's complete test/build/browser suite. Historical test results in repository documents are not treated as current test evidence. The connected GitHub commit-status lookup returned no status entries for the audit branch commit at the time checked.

This is therefore a broad source audit with a clear list of external verification gates. It does not claim that every function, every database object or every live permission has been runtime-tested.

## 3. Architecture and operational overview

| Layer | Observed implementation | Audit result |
|---|---|---|
| Web client | React 19, TypeScript, Vite 8, Wouter, TanStack Query | Implemented; browser journeys not freshly tested |
| Local storage | IndexedDB with many stores; localStorage for some queues/preferences | Works as a device store, but account isolation and recovery are incomplete |
| Authentication | Firebase Auth; custom server-side Firebase RS256 token verification | Token verification code exists; provider-to-database identity lifecycle incomplete |
| API | Express 5, Zod validation, pino logging, rate limiting | Implemented; many product endpoints remain paused or partial |
| Database | Supabase Postgres/PostgREST via server-side service-role key | Privileged API architecture; all route authorization and actual RLS require review |
| Secondary provider | Firebase/Firestore for selected profile/session data and rules | Rules exist; emulator and deployed-rule verification not evidenced |
| Ranking | TSRG utilities, simulations and scoring experiments | Offline/prototype work; live feed remains chronological |
| Operations | Docker, GitHub Actions, optional Sentry/Redis, runbook | Deployment scaffolding exists; recovery, monitoring and production drill not verified |

### Important architecture consequence

The application is not currently a fully synchronized offline-first cloud product. Some data is saved locally, some reads use server APIs, and some server operations are available only for mapped identities. The offline queue preserves work for review instead of replaying uncertain writes. The UI must consistently distinguish:

- Saved only on this device.
- Submitted to the server and confirmed.
- Submitted but outcome uncertain.
- Not submitted and held for review.
- Temporarily unavailable.

A green build or a successful local IndexedDB operation must never be presented as a cloud backup or multi-device save.

---

## 4. Critical findings — P0

P0 means a merge/release blocker that can create material security, data-loss, account-integrity or operational risk.

### P0-01 — Firebase-to-Supabase identity provisioning is incomplete

**Evidence:** `api-server/src/lib/firebase-auth.ts`, `api-server/src/middleware/identity-map.ts`, `api-server/src/routes/posts.ts`, `api-server/src/routes/brains.ts`, `api-server/src/routes/discover.ts`, `IDENTITY_PROVISIONING_DESIGN.md`, `LOCAL_MIGRATION_AND_IDENTITY_REVIEW.md`.

Firebase token verification returns the Firebase subject (`sub`). Supabase-owned records use UUIDs linked to `auth.users`. Those identifiers are not interchangeable. The mapping middleware looks up `user_identity_map`, but the repository's identity provisioning design explicitly says provisioning is not implemented and warns against linking users by email, display name, UUID shape or client-supplied values.

Some protected routes now require mapped identity, while other paths still query Supabase using the Firebase subject. For example, the discover handlers query topic-follow/profile data using `req.auth.uid`; the mounted follow writer is paused. A route can therefore fail, return misleading empty results or behave inconsistently across users.

The identity middleware also depends on the mapping table and matching deployed schema. A source implementation of the lookup does not prove the table exists, is populated correctly, has unique constraints, or is protected against privileged misuse.

**Required before merge/release:**
- Complete a trusted new-account provisioning state machine with idempotency, uniqueness, concurrency control, recovery and account deletion.
- Keep legacy/existing accounts unlinked until ownership proof and recovery are explicitly established.
- Inventory every route and every database writer/reader; use the mapped UUID consistently for UUID-owned records.
- Test two synthetic accounts, unmapped users, duplicate provisioning, stale tokens, account deletion, provider outages and concurrent requests.
- Verify actual table, constraints, grants, function privileges and live mapping coverage using approved metadata only.

**Do not** create mappings by matching emails or by assuming a Firebase subject that looks like a UUID is a Supabase UUID.

### P0-02 — Live database state and repository migration history are not reconciled

**Evidence:** `LIVE_SCHEMA_SNAPSHOT.md`, `LOCAL_MIGRATION_AND_IDENTITY_REVIEW.md`, `supabase/migrations/`, `supabase/live-reviewed/`, `supabase/proposals/`.

The repository contains migrations `0001`–`0011`, live-reviewed SQL files and proposals `0012`–`0027`. Historical metadata records a different set of timestamped migration versions. The schema snapshot also documents differing observations of `user_follows`—absent in one query, present in another—with text identifiers, while `follows` uses UUID identifiers. These records do not establish that the two tables contain equivalent records or have interchangeable semantics.

The snapshot also records changing observations of `posts.tags`, identity/feature tables and RPC availability. Later notes describe some live-reviewed SQL as applied, while other portions still report missing objects. The documents themselves therefore require reconciliation against a fresh, authorized current catalog and exact migration history.

The local migration review documents PGlite failures in earlier SQL:
- `0002_search.sql`: nested dollar-quote parse failure in the described isolated fixture.
- `0004_community_rebuild.sql`: rejection of a time-dependent partial-index predicate.

Those results are local test observations, not evidence of current live migration state.

**Required before merge/release:**
- Produce a reviewed object-by-object comparison of deployed tables, columns, constraints, policies, grants, functions, triggers and recorded migration history.
- Identify which exact migration SQL was applied manually, through the CLI or by another deployment process.
- Prepare forward-only, versioned schema changes and safe recovery steps from the verified state.
- Test on an approved isolated database with synthetic fixtures, including failure midway, retries and concurrent writers.

**Do not** replay, edit-and-reapply, or blindly execute `0001`–`0027` against the real project.

### P0-03 — RLS cannot be treated as the only security boundary

**Evidence:** `api-server/src/lib/supabase.ts`, `api-server/src/routes/*`, `LIVE_SCHEMA_SNAPSHOT.md`, `supabase/migrations/0001_initial_schema.sql`.

The Express API uses the Supabase service-role key. That key bypasses Row Level Security. The API must therefore enforce every ownership, membership, visibility and publication rule itself, for every read and write. A correctly written policy does not protect a service-role route that omits a predicate or validates ownership only before a separate write.

Historical schema notes record public read policies for posts and profiles and describe sensitive profile fields and follow data. They also record RLS enabled but not forced on selected tables and broad table grants. These observations are important warnings, not a fresh certification of present effective access.

**Required before merge/release:**
- Audit every service-role route, RPC, trigger, edge function, admin task and direct browser client.
- Review effective grants, column privileges, RLS expressions, function ownership, `SECURITY DEFINER` functions and fixed search paths.
- Test anonymous, owner, other-user, blocked, deleted, unmapped and privileged-role access.
- Verify private brains, private skill drafts, private profile fields, unpublished content, comments and attached resources through every read path—not only the primary UI.
- Redact personal data from logs, errors, analytics and exports.

### P0-04 — Local data and client query caches are not comprehensively account-isolated

**Evidence:** `lib/db.ts`, `App.tsx`, `auth/AuthContext.tsx`, `hooks/use-database.ts`, `hooks/use-messages.ts`, `hooks/use-comments.ts`, `hooks/use-communities.ts`, `hooks/use-notifications.ts`.

The local database has shared stores for brains, nodes, posts, comments, messages, conversations, communities, missions, notifications, reputation and other data. Several hooks query those stores without a verified account partition. The React Query prefetch and several query keys are global rather than keyed by a verified user/session generation.

The authentication context has protections against some stale asynchronous profile updates, but that does not establish that every IndexedDB record, queued action, query cache, notification, conversation and in-flight request is isolated across logout, login, account switching, shared devices or multiple tabs.

This is a potential cross-account data exposure and incorrect ownership risk, especially on a shared device.

**Required before merge/release:**
- Define an account-scoped local data model and a safe migration from legacy unscoped device records.
- Bind each cached record and pending action to a verified owner/session generation.
- Prevent in-flight requests and cached query data from populating a new account after a switch.
- Add explicit review/export flows for legacy data whose owner cannot be proven.
- Test login/logout/account switching, guest-to-user transitions, two tabs, storage quota/corruption and offline reconnect with synthetic users.
- Preserve ambiguous legacy records for recovery; do not clear them as a shortcut.

### P0-05 — Backup and restore are not proven

**Evidence:** `BACKUP_AND_RESTORE_REVIEW.md`, `RECOVERY_VERIFICATION_PROPOSAL.md`, `scripts/backup-supabase.sh`, `RUNBOOK.md`.

The repository records that recovery is not verified. A dashboard backup listing does not prove completeness, freshness, retention or restorability. Database backups alone do not cover all Storage objects, Auth configuration, Firestore data, deployment configuration or secrets.

The legacy backup script is explicitly marked unsafe/unverified. It passes the database connection URL as a process argument, writes sensitive dumps locally, excludes ownership/privileges and automatically removes older archives. Its restore notes target a database URL directly and have not been validated as a safe recovery process.

**Required before merge/release:**
- Verify the current backup entitlement, timestamp, retention and access controls privately.
- Inventory database, Storage, Firebase Auth/Firestore, configuration and external data sinks.
- Conduct an approved restore drill to a separate isolated destination with a defined cost and cleanup plan.
- Record RPO/RTO, restore evidence, retention and account-erasure consequences.
- Replace or retire the unsafe backup script only after a reviewed replacement and recovery drill exist.

No live backup, export or restore has been performed in this audit.

### P0-06 — The working branch cannot be merged directly into main safely

**Evidence:** GitHub branch comparison, PR #3 and PR #8 metadata, `LAUNCH_REMEDIATION_EXECUTION_PLAN.md`.

At audit time:
- `main` and `arena/7af7488e-brain-drain-redit` were diverged.
- The Arena/default branch was 208 commits ahead and 10 commits behind `main`; common ancestor was `6eae43ceb1052cca092b8f92132cf2da0e96aab9`.
- PR #3 (`arena` → `main`) was open, draft and marked non-mergeable.
- The audit branch is based on the Arena branch, not directly on `main`.

The existing reconciliation plan identifies five files changed on both sides:
- `feed/PostCard.tsx`
- `feed/PostCreator.tsx`
- `lib/db.ts`
- `lib/types.ts`
- `pages/CommunityPage.tsx`

The changes must be reconciled as a behavior-level three-way merge. Choosing one entire side risks losing functionality or reintroducing unsafe data/vote behavior.

**Required before merge:**
- Bring the 10 commits currently missing from the working branch into a reviewed reconciliation plan.
- Preserve both histories and review every conflict hunk and all dependent types, stores, routes and tests.
- Run regressions for the preserved community/room behavior, local data durability, privacy gates and user-visible flows.
- Recheck the exact PR head/base SHAs, all checks and mergeability immediately before the owner merges.

**Do not merge PR #3 or PR #8 as a substitute for this full reconciliation.**

---

## 5. High-priority application and feature findings — P1

P1 means the core product cannot be considered functionally complete or safely rolled out until the issue is resolved or the feature is clearly excluded from the release.

### P1-01 — Reactions, vote-state and repost functions are intentionally disabled

**Evidence:** `lib/vote-availability.ts`, `api-server/src/routes/posts.ts`, `api-server/src/routes/vote-state-v2.ts`, `api-server/src/routes/feed.ts`, `VOTE_PATH_AUDIT.md`.

The client voting availability helper always returns false. The mounted legacy reaction route and vote-state-v2 route return 503. Comment voting is also blocked. Feed responses do not expose up/down totals or individual reaction state. The offline queue holds reaction actions for review.

This is safer than activating incomplete privileged writers, but it means the voting/reaction feature is not currently operational. The database uniqueness rule described in the schema snapshot is per reaction type and does not, by itself, prevent one user from having both upvote and downvote records for one target.

**Required:** implement one atomic, idempotent desired-state reaction lifecycle; verify all direct/legacy writers and effective grants; test concurrency, retries, state reads, comment/post reactions, account switches, privacy and historic vote preservation. Do not enable a client-side feature flag alone.

### P1-02 — Following and follow graph are unavailable

**Evidence:** `api-server/src/routes/feed.ts`, `api-server/src/routes/discover.ts`, `LIVE_SCHEMA_SNAPSHOT.md`.

The Following feed returns 503 while identity and graph compatibility are being verified. The mounted follow write endpoint also returns 503. The historical code used `user_follows` and text Firebase subjects, while the schema notes describe both `follows` (UUID) and `user_follows` (text) with unresolved provenance and policy differences.

**Required:** choose and document the authoritative relationship model, reconcile table ownership and data without blind copying, map user identities, enforce follower-only mutations, implement pagination and test mutual visibility/blocking/privacy before enabling.

### P1-03 — Cloud Brain saves and synchronization are paused

**Evidence:** `api-server/src/routes/brains.ts`, `hooks/use-database.ts`, `lib/db.ts`, `BRAIN_SYNC_EXPERIMENT.md`.

The mounted cloud brain save endpoint returns 503. The user-facing save path commits the brain and nodes to IndexedDB and explicitly reports that it is saved only on the device and is not backed up to the cloud. Local atomic writes, deletion and hydration helpers improve device-level durability, but the advanced cloud synchronization experiment is not mounted and is not connected to the actual UI.

**Required:** finish verified identity binding, schema/RPC compatibility, versioned writes, conflict/uncertain-outcome recovery, delete semantics, multi-device behavior and export/restore. Until then, the UI must continue to distinguish local saves from cloud-confirmed saves.

### P1-04 — Circles are primarily local state, not a multi-user service

**Evidence:** `hooks/use-communities.ts`, `pages/CommunityPage.tsx`, `api-server/src/routes/index.ts`.

Join, leave, request-to-join and local member-count updates are written to IndexedDB. The initial Circle list includes hard-coded sample Circles and member counts. Role changes and charter editing are paused. The Room library is disabled. There is no mounted, complete Circle membership/moderation API in the router.

**Required:** implement server-owned Circles, memberships, requests/approvals, roles, rules, flairs, moderation, reporting, help lifecycle and audience checks. Migrate existing topic/community references additively; do not delete topic records or reinterpret IDs without a reviewed mapping.

### P1-05 — Comments are device-local

**Evidence:** `hooks/use-comments.ts`, `feed/CommentThread.tsx`, `api-server/src/routes/index.ts`.

The comment hook reads/writes IndexedDB and builds a nested tree locally. No comments API route is mounted. Consequently, comments and replies are not a shared multi-user thread, and local counters may drift from server post counts. Vote/House/Mouth comment controls are paused.

**Required:** implement authenticated, audience-aware comment CRUD, nested reply validation, moderation/reporting, delete/edit rules, server-authoritative counts, pagination and privacy-safe cache invalidation.

### P1-06 — Messages are local-only and sample conversations are seeded

**Evidence:** `hooks/use-messages.ts`, `pages/MessagesPage.tsx`, `api-server/src/routes/index.ts`.

Conversations and messages are stored in IndexedDB. The hook seeds sample conversations/messages when the store is empty. No messaging API is mounted. These are demo/local interactions, not secure cross-user delivery.

**Required:** remove sample-seed behavior from production paths, preserve actual user-created local records, and implement server-owned conversations, participant authorization, message delivery, unread state, attachment storage, abuse controls and account deletion before presenting messages as delivered to another user.

### P1-07 — Notifications are local-only and can show seeded examples

**Evidence:** `hooks/use-notifications.ts`, `pages/NotificationsPage.tsx`, `api-server/src/routes/index.ts`.

The hook stores notifications in IndexedDB and seeds example notifications if the store is empty. No server notifications route or delivery worker is mounted. This can create the appearance of real activity when the entries are sample data.

**Required:** prevent demo notifications from appearing as genuine user activity; implement server-owned event-to-notification delivery, recipient authorization, read state, retention and cross-device synchronization.

### P1-08 — Missions, habits, points and leaderboards are not authoritative shared services

**Evidence:** `hooks/use-missions.ts`, `hooks/use-habits.ts`, `hooks/use-reputation.ts`, `pages/MissionsPage.tsx`, `hooks/use-leaderboard.ts`.

Missions and habits are mostly stored locally, and the initial mission hook inserts sample missions. Reputation reads legacy local values but rejects new point and streak changes. This prevents false claims of authoritative points, but profile/progression screens may still display historic local values. Coordination/help requests are local stubs rather than shared Circle Help requests. A leaderboard implementation must not be mistaken for authoritative multi-user scoring without server-side provenance and anti-abuse enforcement.

**Required:** decide which learning features are genuinely device-local versus collaborative; remove mock/demo outputs from production views; build a server-owned points ledger and evidence trail only after its identity, deletion, correction and abuse model is reviewed.

### P1-09 — Stories are 24-hour local records, not synchronized media stories

**Evidence:** `hooks/use-stories.ts`, `feed/StoriesBar.tsx`, `lib/story-attachments.ts`.

Stories are stored in IndexedDB and locally filtered by `expiresAt`. File and image attachments are read into browser data URLs or external links. There is no mounted server story or media-upload route. Expiry and visibility therefore do not have a server-authoritative multi-device lifecycle.

**Required:** preserve local stories, but implement access-controlled media storage, upload validation, server-issued creation time/expiry, deletion, reporting, size limits, content scanning and client cache cleanup before advertising synchronized Stories.

### P1-10 — Public/private audiences are not fully supported

**Evidence:** `api-server/src/routes/posts.ts`, `feed/PostCreator.tsx`, `hooks/use-social.ts`.

The create-post schema currently accepts only an explicit public audience. The client holds posts with media, community/room fields, detailed brain/deposit fields or non-default edit policies for review rather than publishing them. This avoids silently stripping audience semantics and making private data public, but means many composer pathways are unavailable.

**Required:** implement explicit server-enforced public, Circle/member-only and private visibility, including all embedded brains, media, comments, search, notifications, exports, caches and legacy clients. Never turn an unsupported private audience into a public post.

### P1-11 — Analytics and client error ingestion are intentionally disabled

**Evidence:** `api-server/src/routes/events.ts`, `api-server/src/routes/client-errors.ts`, `lib/analytics.ts`, `VOTE_PATH_AUDIT.md`.

The mounted analytics route rejects every event batch with 403; client error ingestion is disabled. This stops new unsafe event ingestion but also disables non-vote analytics and normal error reporting. Existing historical events in browser storage, files, databases, logs or backups are not proven erased.

**Required:** implement event allowlisting, consent, data minimization, owner binding, retention, deletion, safe observability and idempotent client acknowledgement. Distinguish a disabled telemetry feature from a successful no-op.

### P1-12 — Brain sharing, library publication and private/public search are incomplete

**Evidence:** `api-server/src/routes/brains.ts`, `api-server/src/routes/skills.ts`, `pages/LibraryPage.tsx`, `pages/PublicBrainLibrary.tsx`, `BrainDrawer.tsx`.

Publication is paused. Cloud brain writes are paused. Private/public projections and ownership checks need verified RPC/schema compatibility. Some library and branch-management UI elements have historically been toast-only or local-only; a UI confirmation is not a completed server operation.

**Required:** define public projections, private ownership, contributor rights, sharing revocation, unpublish/delete, search visibility, media/source-link review and cache invalidation. Test the actual server/DB permission boundary rather than a disabled UI control.

---

## 6. Product area inventory

This inventory records the current delivery state rather than a proposed feature design.

| Product area | Current state | Production implication |
|---|---|---|
| Home feed | Chronological API feed with local UI composition; Following unavailable | Basic public feed path exists; ranking/personalization is not live |
| Stories | Local IndexedDB, local expiry and browser attachments | No multi-device or server media lifecycle |
| Post composer | Basic public post endpoint; complex/private/room fields held for review | Partial publishing capability |
| Reactions | UI and API gates disabled | Not operational |
| Comments | Nested local IndexedDB tree | Not multi-user |
| Circles / Community | Local membership and demo seed data; role/library actions paused | Not a collaborative community service |
| Discover / user search | Some public profile search and topic overlap API code | Follow and some identity paths unavailable/inconsistent |
| Brains | Local edit/save; cloud save API paused; sync experiment not mounted | Device-local only until cloud integration is completed |
| Library | Local views plus paused public publication | Not a reliable public/private cloud library |
| Skills | Public read/private owner logic; publishing paused; schema must be reconciled | Partial |
| Messages | Local conversations/messages and seeded examples | Not real delivery |
| Notifications | Local records and seeded examples | Not cross-device or server authoritative |
| Missions / Habits | Local persistence and sample missions | Personal device feature, not shared |
| Reputation / Points | Historical local read; new points/streak mutations rejected | Not authoritative |
| Personality test | Scoring and API route exist; mapped identity and DB checks required | Integration unverified |
| Experts / Mentors | Directory/application/credential review routes exist | Not the Circle-specific automated expertise engine |
| Search | Some user and topic paths; other results unavailable/empty or partial | Not a full index across product entities |
| Settings / connections | Local settings and opt-in contact-related modules | Account-wide privacy/consent and account-scoped storage need verification |
| TSRG | Offline experiments, simulations and synthetic tests | Not live ranking or validated expertise |
| Offline sync | Queued work preserved for review; automatic replay held | Not full offline write synchronization |
| Admin/moderation | Some local or paused controls | Not a production moderation/control plane |

### Product integrity rule

No hard-coded demo person, sample conversation, notification, Circle, member count, mission or leaderboard entry should be presented as a real user's activity or a real community metric. Sample fixtures should be confined to explicit demo/test environments and visibly labelled.

---

## 7. Security, privacy and infrastructure findings — P1/P2

### SEC-01 — Firestore profile field exposure requires a strict field policy (P1)

**Evidence:** `firestore.rules`.

The `/users/{userId}` rule permits any signed-in user to read the document. The create/update validator checks selected field types and sizes but is not a comprehensive field allowlist or field-level privacy model. If documents contain more than public profile fields, a broad document read can expose them.

**Required:** separate public profile projections from private account data, enforce only the necessary public fields, validate immutable identity fields and test with synthetic accounts in the Firebase emulator before deployment.

### SEC-02 — Content Security Policy and framing policy are too permissive for a final production configuration (P2)

**Evidence:** `server.ts`, `api-server/src/app.ts`.

The server emits `X-Frame-Options: ALLOWALL`, which is not a valid modern restrictive X-Frame-Options policy. The CSP `frame-ancestors` allows wildcard preview subdomains and localhost, and `style-src` allows inline styles. CSP should be separated by environment and reduced to known production origins. The preview iframe exception should not silently become the production policy.

HSTS is emitted by the server with `includeSubDomains`; confirm the canonical HTTPS domain and all subdomain readiness before production use.

### SEC-03 — Rate limiting has a weaker per-instance fallback (P2)

**Evidence:** `api-server/src/lib/rate-limit.ts`, `api-server/src/lib/config.ts`.

The runtime can use Redis, but it falls back to per-instance in-memory rate limiting if Redis is unavailable or unconfigured. That weakens aggregate limits across multiple instances. The retained non-atomic Redis helper is documented as unsuitable for runtime use; verify the actual runtime factory and concurrent Redis behavior.

**Required:** test distributed limits, failure mode, proxy-hop configuration and abuse controls under multi-instance load. Decide whether the service should fail closed or accept a documented reduced limit during Redis outage.

### SEC-04 — Health/readiness checks cover only a small subset of dependencies (P2)

**Evidence:** `api-server/src/routes/health.ts`.

Liveness reports process state and whether Supabase is configured. Readiness checks a simple `topics` read where Supabase is configured. This does not verify Firebase token verification, identity mapping, the RPCs required by protected operations, Storage, Redis, notification delivery or the complete database schema.

**Required:** create dependency-specific checks without exposing secrets or personal data, and distinguish local-only mode from cloud production readiness.

### SEC-05 — Deployment hook success can be misreported (P2)

**Evidence:** `.github/workflows/ci.yml`.

The staging deployment step invokes `curl -X POST` without `--fail` or an explicit HTTP status assertion. Curl can exit successfully after receiving an HTTP error status. The step may therefore report success even when the deploy hook responds with an error.

**Required:** validate HTTP status, deployment identity and final health/readiness after deployment. Deployment must require an explicit environment approval and a known rollback procedure.

### SEC-06 — Third-party Actions are referenced by mutable version tags (P2)

**Evidence:** `.github/workflows/ci.yml`.

GitHub Actions are referenced by version tags rather than pinned full commit SHAs. For a production supply-chain baseline, review and pin each external action to a verified commit SHA and maintain a controlled update process.

### SEC-07 — Privacy-safe deletion and retention are not end-to-end proven (P1)

**Evidence:** `ANALYTICS_ERASURE_DESIGN.md`, `LEGACY_ANALYTICS_PURGE_PROPOSAL.md`, `BACKUP_AND_RESTORE_REVIEW.md`, `lib/analytics.ts`, `api-server/src/routes/events.ts`.

The client event endpoint is disabled, but that does not erase historical records or cover all caches, exports, backup archives, local storage, logs and privileged writers. Account erasure needs to define retained legal/audit records, backups, local device data, provider Auth records and any external sinks.

---

## 8. Testing and release engineering

### Test infrastructure observations

- Vitest is configured for a Node environment and excludes `tests/e2e/**`.
- The repository includes `tests/e2e/feed.spec.ts`, which imports `@playwright/test` and expects browser binaries for Chromium, Firefox and WebKit plus mobile emulation.
- `package.json` declares `playwright-core`, but the inspected dependency list does not declare `@playwright/test`. The E2E suite therefore needs its own correctly declared test-runner dependency and CI job; do not assume the single Playwright spec currently runs.
- The CI quality job runs ESLint, TypeScript, Vitest, npm audit and build. It does not run the Playwright E2E suite, Firebase emulator tests, Supabase RLS tests or backup/restore tests.
- Historical test documents report 420/422 passing tests at earlier checkpoints, with PGlite and mocked HTTP tests. These are historical evidence only; no fresh run was executed for this audit branch.
- The current branch commit's connected GitHub status response had no status entries at the time checked.

### CI change made during this audit

Commit `b442e6fc1589e1e681f0ff326d11a47385283490` changes `.github/workflows/ci.yml` to:
- Run the quality workflow on pushed branches, not only `main`.
- Declare `contents: read` as the workflow's repository permission.
- Make high/critical npm audit findings block CI rather than being ignored.

The audit did not receive a fresh successful CI result for this commit. The current historical moderate advisories mentioned in earlier audit notes are not cleared by a high-severity threshold. Run the current dependency audit and triage every finding before declaring dependency security acceptable.

### Required release test matrix

| Test class | Required evidence |
|---|---|
| Static quality | `npm ci`, ESLint, TypeScript, formatting check, Vitest, production build |
| Dependency security | Current full npm audit and reviewed remediation/exception records |
| API contract | Authenticated and unauthenticated endpoint tests, input validation, status/error semantics |
| Account isolation | Two or more synthetic accounts, account switching, stale token, guest/user and cross-tab tests |
| Database | Isolated Supabase schema, RLS, grants, functions, triggers, concurrency and rollback |
| Firebase | Emulator auth/rules, ownership, revocation, provisioning and deletion |
| Browser E2E | Chromium, Firefox, WebKit; desktop and mobile viewport/touch tests |
| Product journeys | Create/read/edit/delete post, Circle membership, comments, messages, notifications, Story, Brain, sharing, search |
| Offline/reconnect | Durable queue, uncertainty, retry, idempotency, owner binding and conflict resolution |
| Accessibility | Keyboard navigation, focus management, labels, screen readers, contrast and reduced motion |
| Performance | Realistic API/database workload, p95/p99 latency, memory, DB pool limits and multi-instance behavior |
| Recovery | Backup verification and isolated restore drill, RPO/RTO and runbook evidence |
| Deployment | Approved staging deployment, health/readiness, monitoring, incident response and tested rollback |

---

## 9. Merge handoff — what must be true before the owner merges

The current PR layout is a material part of readiness. The working branch created for this audit is a child of `arena/7af7488e-brain-drain-redit`, not a direct child of `main`. PR #8 is a one-file CI/audit-support PR against the Arena branch; it does not integrate the 209-commit working line into main. PR #3 is the large Arena-to-main draft and is marked non-mergeable.

Before merging to `main`:

1. Re-fetch the current main, Arena and audit branch heads. Do not use the SHAs in this report as permanent references; rebase/merge decisions must use current SHAs.
2. Reconcile the ten commits that main has which are not in the Arena-based branch. Preserve both histories.
3. Reconcile the five overlapping files listed in P0-06 using full three-way behavior review, not whole-file replacement.
4. Audit all dependent changes—not just conflict markers—including API contracts, types, IndexedDB schema, migrations, security gates and tests.
5. Run the full static, unit, browser, integration, database and recovery test matrix in approved environments.
6. Require all CI checks for the exact final head SHA and confirm no skipped check is being treated as passed.
7. Obtain independent review of identity, RLS/service-role paths, data recovery and migrations.
8. Confirm the target branch, review PR base/head SHAs, mergeability, release workflow side effects and deployment approval.
9. Merge only after all blocking findings have been closed or explicitly accepted with a documented release scope and risk owner.

A green test suite is not evidence that the live schema matches the code, that identity ownership is correct, or that backup restoration works.

---

## 10. Finding register and priority order

| ID | Priority | Area | Status | Merge/release gate |
|---|---|---|---|---|
| P0-01 | P0 | Firebase/Supabase identity lifecycle | Incomplete / not live-verified | Yes |
| P0-02 | P0 | Schema and migration reconciliation | Unresolved historical drift | Yes |
| P0-03 | P0 | Service-role authorization and effective RLS | Incomplete verification | Yes |
| P0-04 | P0 | Local/cache account isolation | Incomplete | Yes |
| P0-05 | P0 | Backup/restore proof | Not verified | Yes |
| P0-06 | P0 | Main branch divergence and conflict reconciliation | Not resolved | Yes |
| P1-01 | P1 | Reactions/voting/repost | Paused | Yes if in release scope |
| P1-02 | P1 | Following graph | Paused/incompatible | Yes if in release scope |
| P1-03 | P1 | Brain cloud save/sync | Paused/local-only | Yes if in release scope |
| P1-04 | P1 | Circles membership/moderation | Local/partial | Yes if collaborative Circles are in scope |
| P1-05 | P1 | Comments | Local-only | Yes if collaborative comments are in scope |
| P1-06 | P1 | Messaging | Local-only/demo seed | Yes if messaging is in scope |
| P1-07 | P1 | Notifications | Local-only/demo seed | Yes if server notifications are in scope |
| P1-08 | P1 | Missions/habits/points | Local or non-authoritative | Scope-dependent |
| P1-09 | P1 | Stories/media | Local-only | Yes if synchronized Stories are in scope |
| P1-10 | P1 | Audience/privacy model | Public-only post API | Yes |
| P1-11 | P1 | Analytics/error ingestion and deletion | Disabled / incomplete | Yes for telemetry compliance |
| P1-12 | P1 | Library/publication/sharing | Paused/partial | Yes if public library is in scope |
| SEC-01 | P1 | Firestore profile read boundary | Needs field-level policy | Yes |
| SEC-07 | P1 | Retention and erasure | Incomplete | Yes |
| SEC-02 | P2 | CSP and framing headers | Hardening required | Before public production |
| SEC-03 | P2 | Distributed rate limiting | Degraded fallback | Before multi-instance rollout |
| SEC-04 | P2 | Health/readiness coverage | Incomplete | Before production rollout |
| SEC-05 | P2 | Deployment result verification | Incomplete | Before CI auto-deploy |
| SEC-06 | P2 | GitHub Action pinning | Hardening required | Recommended before release |

---

## 11. Audit conclusion

The repository has meaningful engineering work already completed, including stricter local writes, safer failure behavior, privacy gating and synthetic regression tests. Those improvements should be preserved.

However, the current product state remains a mix of server-backed public feed behavior, local-first personal features, prototype engines and deliberately paused multi-user workflows. The most important blockers are identity provisioning, account isolation, actual database authorization, schema/migration reconciliation, recovery proof and branch reconciliation.

**Current decision:**
- **Production:** No-go.
- **Direct merge to `main`:** No-go until the branch divergence and five-file reconciliation are resolved and verified.
- **Audit branch:** Suitable for continued review and remediation; not a release candidate.
- **Production data:** No rows, user content, secrets, database writes or deployment were accessed or changed during this audit.

The audit should be updated against fresh code, current database metadata and exact CI evidence after each remediation batch. A finding is closed only when the fix, regression test and relevant integration evidence are recorded—not merely when code has been added.


## 2026-12-03 remediation update — PR #14

The earlier SEC-03/SEC-04 observations above are historical audit findings. PR #14 now:
- Uses separate read/write/auth Redis namespaces and atomic Lua-based counters.
- Fails closed in production if shared Redis is missing or unavailable; in-memory fallback is development-only.
- Uses a shared Redis client with bounded initial connection and transient reconnect behavior.
- Keeps liveness/readiness endpoints outside the rate limiter and makes `/api/ready` verify Redis.
- Passed CI with Redis-backed Docker smoke and Chromium/Firefox/WebKit E2E.

This closes the code-level rate-limit fallback and basic Redis readiness gaps, not production provisioning or operational validation. A production Redis provider/secret, multi-instance load and outage-recovery drill, and actual deployment checks are still required. The readiness endpoint still does not prove every token-verification, RPC, Storage or notification path.
