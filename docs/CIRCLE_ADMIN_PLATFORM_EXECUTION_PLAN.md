# Circle Administration & Community Platform — Implementation Plan

**Working branch:** `arena/10f21561-brain-drain-redit`  
**Status:** execution plan; source changes must be independently tested before any feature is called ready.  
**Scope:** implement the approved Circle administration and community-platform PRD by extending the existing MindSpool Circle system.

## 1. Non-negotiable architecture

1. Treat the existing Arena branch as the source of truth. Extend `CirclePage`, `CircleRootAdmin`, `CircleMemberList`, `use-communities`, `lib/api/communities`, `api-server/src/routes/communities.ts`, and the established Supabase migration chain. Do not replace them with a parallel implementation.
2. Keep the current Circle membership roles (`steward`, `curator`, `contributor`, `observer`) distinct from the administrative roles (`owner`, `co_owner`, `admin`, `moderator`). Stewardship transfer remains its own operation. A one-time bootstrap from the current steward to Owner requires an explicit, auditable bootstrap operation; it must not silently reinterpret existing role values.
3. All authorization is server/database enforced. Client permission helpers are presentation only. Every privileged mutation must be atomic and append an audit event in the same transaction.
4. Use the existing Supabase service/API pattern and fail closed. No browser-supplied actor IDs or permission flags are trusted; actor identity comes from the authenticated, mapped session.
5. Feature flags remain off by default. Source presence does not mean production availability. Do not apply migrations to connected Supabase projects, enable flags, deploy, or change Netlify without explicit release authorization.
6. Preserve existing Stories, Q&A, voice notes, messaging, 50-member sub-circles, Circle membership and stewardship, TSRG/feed, Brain collaboration and privacy protections. No public leaderboard; no Explore > Topics tab.
7. No paid dependencies or infrastructure. Avoid introducing external AI services for routine moderation or ranking.

## 2. Delivery sequence and acceptance gates

### Phase 0 — Source and environment baseline
- Record exact Arena head SHA and enumerate all Circle-related source, routes, SQL, feature gates, tests, and prior proposals.
- Map every PRD requirement to current code and classify it: implemented and wired; implemented but gated; partial; absent; blocked by external service; or not yet verified.
- Inspect migrations for table/column/function prerequisites and migration ordering. Compare proposal SQL with actual migration-chain definitions; never infer connected database state from repository files.
- Establish baseline commands from package manifests and CI workflows. Run the same tests locally/CI when a working checkout is available.
- Exit: traceability matrix and risk register reviewed; no implementation based on assumed missing features.

### Phase 1 — Governance and role authorization
- Add a separate administrative assignment model keyed by Circle + Auth user, with one active assignment per person/Circle and constrained role values.
- Add capability grants for membership approval, role assignment, and content moderation. Defaults are least privilege and are resolved server-side.
- Define immutable hierarchy rules: Owner is protected from removal/demotion by lower roles; Co-Owner may manage Admins/Moderators but not Owner or Co-Owner; Admin appointments require a verified qualifying badge; Moderator authority is limited to granted capabilities.
- Define ownership bootstrap explicitly from the existing steward, idempotently and with audit evidence. Do not automatically grant all existing stewards Owner.
- Implement transactional RPCs for bootstrap, assign, revoke, update capabilities and list effective admin assignments. Lock Circle and assignment rows; reject self-escalation, cross-Circle IDs, inactive/pending members, duplicate active assignments and privilege escalation.
- Add two-account and role-matrix tests for every allow/deny edge.
- Exit: server-side policy cannot be bypassed by direct REST/client calls; every mutation and failed authorization is safely observable without leaking private data.

### Phase 2 — Member management and onboarding
- Extend existing member directory and approval flow with current, pending, invited, muted/suspended, and banned states.
- Preserve existing membership statuses and migration compatibility; model enforcement separately from membership status rather than overloading `active/pending`.
- Add search, pagination, filters, profile/contribution summaries, moderation history and trusted-member exemptions with explicit scope and expiry.
- Add screening questions, rule agreement, join questionnaire scoring and existing bot-vetting integration. Do not auto-reject on unverified heuristics.
- Add warning, mute, timed suspension, unmute, ban, unban and appeal/review state with reason codes and audit history.
- Exit: lifecycle transitions are atomic, idempotent, reversible where policy allows, and tested against non-member, pending, moderator, admin, co-owner and owner actors.

### Phase 3 — Content moderation and Admin Assist
- Reuse the existing post moderation decision service where appropriate, but do not confuse global-admin post moderation with Circle-scoped Moderator permissions.
- Add Circle-scoped pending-post and reported-content queues with full parent/thread context, report aggregation, pagination, safe bulk operations and author enforcement actions.
- Build policy evaluation as explainable, versioned rules. Heuristics in the PRD (account age, length, blocked domains/keywords, reshares, profile completeness, photo counts, approval history, group-friend counts) must be individually configurable, measurable and initially review-only. They must not silently auto-ban or create discriminatory false positives.
- Store decision reason, policy version, actor/automation identity, prior/new state, request ID, timestamps and review outcome. Support idempotent retries and conflict-safe state transitions.
- Alerts: rate-limited comment/post velocity, configured keyword rules, repeat offenses and queue thresholds. Avoid noisy or privacy-invasive content surveillance.
- Exit: no moderation path can be reached without Circle-scoped authorization; false-positive review and rollback are tested; automation defaults to manual review until validated.

### Phase 4 — Scheduling, audit and insights
- Add scheduled publication only after the existing post creation/media pipeline can safely support delayed publish and cancellation. Use a durable queue/claim lease, idempotent publish, timezone-aware schedule and retry/dead-letter states; do not rely on in-process timers.
- Build an append-only, searchable audit trail for human and automated administrative actions. Restrict audit visibility to authorized roles and redact secrets/private payloads.
- Build dashboard metrics from authoritative records: queue backlog, moderation outcomes, false-positive/reversal rates, active contributors, growth, post/comment velocity over 7/28/90 days and system health. Clearly distinguish unavailable data from zero.
- Exit: retries cannot double-publish; audit is transactionally complete; metric definitions are documented and reproducible.

### Phase 5 — Circle settings and community content
- Extend existing settings editor with name cooldown, description, cover media/crop safe area, public/private and visible/hidden discovery, posting permissions, anonymous and reshare toggles, and dynamic content tabs.
- Preserve existing privacy behavior: invite-only is not enabled until invitations and private-resource access checks are fully implemented.
- Implement ordered Circle rules with author and version history; rules cited by moderation actions and shown in violation popovers.
- Add Guides/Units, featured pins and Files using existing storage, media and Brain-library patterns, with membership-scoped authorization and lifecycle cleanup.
- Exit: hidden/private resources are inaccessible by direct ID to unauthorized users; feature toggles preserve content/state; uploads and deletes are owner-scoped and cleanup-safe.

### Phase 6 — Search, chat, events and badges
- Extend in-Circle search with author/date/media filters and lightweight hashtags without adding Explore > Topics. Reuse the current search stack only where its data scope is appropriate; the existing skill search endpoint is not a Circle content search implementation.
- Extend existing messaging only after verifying conversation participant limits, Circle association, realtime delivery, unread state, attachment policy and voice-note pipeline. Topic chats must be Circle-scoped; preserve existing Q&A and 50-member sub-circles.
- Audit the current event implementation beyond the disabled analytics `/events` ingestion route. Reuse existing Events UI/data only if real persistence, privacy and registration flows exist. Add paid/ticketed registration only with a safe payment provider and compliance decision; never simulate payment.
- Add noncompetitive Rising Contributor, Visual Storyteller and Group Expert badges using evidence-based criteria. No public leaderboard and no admin-granted expertise badge. Badge eligibility for Admin appointment must be verified server-side from trusted badge records.
- Exit: realtime and cross-account authorization tests pass; badge awards are deterministic and explainable; paid flows are not marked ready without real payment integration.

### Phase 7 — UI integration, accessibility and regression
- Integrate controls into the current Circle administration workspace and Circle page, keeping information architecture compact and avoiding duplicate navigation.
- Show controls only when server-returned capabilities allow them; still enforce every operation server-side.
- Add loading, empty, stale, retry, permission-denied and unavailable states. Never show placeholder controls that imply a backend is operational.
- Test keyboard access, focus, responsive layouts, screen readers, long names, large member sets, timezone changes, pagination, concurrent moderation and network retries.
- Run all relevant existing Circle, messaging, search, media, privacy, migration and API tests plus full repository CI.
- Exit: no regression in existing features; typecheck, lint, unit/integration, build and browser E2E pass on exact head.

### Phase 8 — Controlled release readiness
- Verify migration status and schema drift on isolated staging; run backup and restore including Auth and Storage; test with at least two real test accounts.
- Verify Supabase RLS, service-role isolation, Auth settings, secrets, API hosting, Redis/queues if required, storage policies, CORS, rate limits, observability and rollback plan.
- Keep feature flags off until all gates pass. Enable only in staged cohorts after explicit approval. Production rollout and Netlify deployment are separate user-authorized tasks.
- Exit: release checklist has evidence links, owners, rollback steps and no unresolved critical/high security blockers.

## 3. Requirement-to-system map

| PRD area | Existing integration points to extend | New work that must be proven |
|---|---|---|
| Members and join review | `CircleRootAdmin`, `CircleMemberList`, community routes/hooks, existing membership RPCs | enforcement states, invites, screening, search/pagination, audit |
| Four admin roles | existing Circle admin UI and server routes | independent role table, capability grants, secure RPCs, badge verification |
| Moderation queues | existing global post moderation and Circle member approval | Circle-scoped queues/reports, context, bulk actions, escalation |
| Admin Assist | existing moderation decision patterns | explainable policy engine, safe thresholds, review/appeal |
| Alerts/scheduling | existing notifications, post pipeline, background job patterns | durable alert rules, scheduler, idempotent publisher |
| Insights/audit | existing activity/notification data only where authoritative | append-only audit and defined metrics |
| Settings | current settings/charter/tag routes and RPCs | cooldown, cover media, discovery and posting controls, tabs/rules |
| Guides/files/pins | current Circle library and Supabase storage patterns | durable Guide/Unit/file model, authorization and cleanup |
| Search | existing search route/page | Circle-specific query, filters and hashtags |
| Group chat | existing authenticated messages/conversations and voice notes | Circle/topic binding, realtime, 50-member policy verification |
| Welcome and vetting | current join/approval/bot-vetting patterns | welcome automation, quiz scoring, rule citation |
| Badges | existing badges surface and trusted evidence | three noncompetitive badge definitions and trusted verification |
| Marketplace/events | existing feed/event-related modules | real listing lifecycle, event registration, payment provider for paid features |

## 4. Security and data invariants

- Use UUID Auth identities consistently for actor/member IDs and text Circle IDs as defined by current schema.
- No user-supplied `actor_id`, role, badge eligibility or capability value is authoritative.
- Role mutations and audit insertion occur in one database transaction under row locks.
- Unique constraints prevent duplicate active assignments; all state changes carry idempotency keys.
- Enforce private/hidden Circle membership and resource visibility in server/database queries, not only UI.
- RLS and grants are explicitly reviewed for every new table and RPC. SECURITY DEFINER functions pin `search_path`, validate all inputs and have narrowly scoped EXECUTE grants.
- Retain privacy erasure and ownership transfer semantics; audit actor references must be safely anonymized where deletion requires it.
- Do not claim a migration is deployed from a committed SQL file. Do not enable flags on source-only evidence.

## 5. Known source facts at planning time

- The Arena branch already contains Circle discovery, creation, membership, approval, existing membership roles, stewardship transfer, charter/settings UI, a substantial admin workspace, and API tests.
- `api-server/src/routes/communities.ts` calls `update_community_admin_v1`; the historical definition was in a proposal rather than the migration chain. A forward migration was added to Arena, but it still requires SQL validation and migration-chain testing.
- The shared Circle server feature flag is inserted disabled by migration 0038. Source code does not establish connected database state.
- Global post moderation exists but is not Circle-role moderation.
- Generic authenticated messaging exists, but its conversation-summary validator currently caps participant arrays at 20 and the route is built around direct conversations; it does not establish Circle topic chats, realtime group chat or the required 50-member sub-circle transport.
- `api-server/src/routes/events.ts` rejects analytics event ingestion. The Circle page explicitly says no Circle event records exist; no dedicated Circle event route or page appeared in the Arena tree scan.
- `useCheckins` and `useRoomLibrary` are local IndexedDB flows; the latter is explicitly disabled because account, audience and role binding are unverified. They are not shared Circle persistence.
- Circle page's Files tab is explanatory-only; it states there is no Circle file store. Its unavailable feature registry also lists Events, Photos and Activity log as unsupported.
- The current `/v1/search/skills` route searches published skills, not Circle posts or files. It must not be reused as if it already provides in-Circle search.
- Existing Circle admin UI explicitly identifies reported-content queues, alerts and scheduled posts as unavailable. These must be connected to real services before controls are represented as functional.
- The existing message route validates conversation participants with a maximum of 20; do not silently raise this limit on direct messages to satisfy the distinct 50-member Circle sub-circle requirement. Build and authorize Circle-bound group conversations separately.

## 6. Definition of done

A requirement is complete only when all are true:
1. UI is integrated into the existing application.
2. API contract and validation exist.
3. Supabase schema/RPC and grants/RLS exist where persistence or authorization requires them.
4. Server-side authorization is verified for both allowed and denied actors.
5. Unit, integration and relevant browser tests pass.
6. Loading/error/empty/permission states are implemented.
7. Privacy, audit, idempotency, pagination and concurrency behavior are tested where relevant.
8. Migration has been tested against an isolated database and has a rollback/forward-repair strategy.
9. Runtime flag/deployment state is separately verified before enabling.
10. Existing Circle, messaging, media, Q&A, sub-circle and feed regressions are absent.

No feature is considered “ready working” solely because a UI, helper, proposal SQL or un-applied migration exists.


## 2026-12-22 implementation status — member lifecycle slice

PR [#144](https://github.com/isaacodiwuor980-hue/-brain-drain-redit/pull/144) implementing the first server-authoritative member moderation slice was merged into the existing Arena branch at `2d927f044b48d56a667e2ea3628981875f3a6a84`. Exact-head CI run `51058855565` passed all configured jobs, including unit/integration tests, Cloudflare dry-run/local smoke, browser E2E, PostgreSQL concurrency, encrypted PostgreSQL backup/restore and Docker build/runtime smoke. The code is integrated into Arena but **not deployed, not applied to connected Supabase projects, and not production-released**.

Included in that source slice:
- Decline pending membership requests.
- Remove members with a controlled reason code.
- Apply bounded timed or permanent Circle bans; the join RPC checks bans atomically and returns a generic denial.
- Revoke bans.
- Expose a capability-checked active-ban roster and bounded moderation audit.
- Keep moderation tables server-only, mutations idempotent, and admin assignments/stewardship protected.
- Add admin workspace controls and UI/API/PGlite tests.
- Enforce the role boundary: curator membership grants request review only, not member removal, bans, unbans or moderation-audit access. Stewardship or an active admin assignment with content-moderation capability is required for those actions.
- Index the moderation tables' user, actor and target foreign keys and the active-ban roster order.

Still outstanding before production release of Circle parity:
- Proposal-only SQL migrations (`0036`–`0040`), Express routes (`communities.ts`, `circle-{moderation,content,platform}.ts`), and client API/hooks/fail-closed UI panels (`lib/api/circle-parity.ts`, `hooks/use-circle-parity.ts`, `community/CircleParityPanels.tsx`, `community/CircleEventsPanel.tsx`, `community/CircleRootAdmin.tsx`, `pages/CirclePage.tsx`) are implemented behind frozen default-off gates (`CIRCLE_RELEASE_GATES`).
- Remaining owner/infrastructure gates before flipping flags: reconciling primary migration provenance (`0035`), applying approved proposals to isolated staging/primary, running real two-account signed-JWT acceptance (`scripts/acceptance-two-account.ts`), verifying paid provider compliance before any paid event ticketing, and authorizing Cloudflare deployment.

The new migration files are source proposals only. Do not apply them to primary or staging until migration provenance is reconciled, a primary-derived DB/Auth/Storage backup is verified, isolated restore passes, and two-account signed-JWT tests pass. Shared Circle feature gates remain off.

Deployment target remains Cloudflare Workers + Static Assets with Supabase as the only application backend. Netlify is not the deployment target. Cloudflare Free-plan capacity and Durable Object rate-limit accounting are separate release gates; do not deploy or cut over until those are measured.
