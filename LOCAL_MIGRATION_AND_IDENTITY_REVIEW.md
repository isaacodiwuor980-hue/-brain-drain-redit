# Current architecture update — December 7, 2026

The Firebase Auth architecture described in the historical review below has been superseded by `work/supabase-auth-only-2026-12-07`.

- Supabase Auth is now the intended sole provider for signup, sessions, OAuth, email/password and recovery.
- API access tokens are verified with Supabase Auth. Verified Supabase UUIDs are the canonical application IDs.
- Active application requests no longer use Firebase subjects, query `user_identity_map` or provision Firebase-linked Supabase shadow accounts.
- Historical identity-map tables, provisioning functions and migrations remain for audit. Do not drop or alter them in production without read-only catalog, migration-ledger, row-count, grant and backup/restore verification.
- Staging previously had zero Auth users, identity-map rows and profiles. Production introspection timed out; production account/schema state remains unknown.
- Shared feature gates remain off pending real two-account Supabase Auth integration tests.
- A new source-only migration `0065_queue_unpublished_story_media_deletes.sql` protects published Story attachments from the direct media-delete endpoint. It is **not applied** to staging or production; its SQL has only synthetic PGlite coverage so far. Staging's last inspected ledger ended at `0064`. Apply only after a fresh schema/ledger/grant review and verified backup/restore; production remains uninspected.

See `SUPABASE_AUTH_ONLY_MIGRATION.md` for the active design, provider setup and release gates. The sections below are historical audit evidence and not current migration instructions.

---

# Release branch update — 5 December 2026

> **Current, verified status.** This section supersedes conflicting historical claims below. Older addenda remain for traceability; use this section and the dated 2026-12-05 audit notes for the current staging state.

## Current Supabase state

### Staging — `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`)

The project reports `ACTIVE_HEALTHY` on PostgreSQL 17.12 in `eu-west-1`. Its live migration ledger was read directly and extends through `20261205093255`. The important later records are:

| Ledger version | Recorded migration name | Repository equivalent / status |
| --- | --- | --- |
| `20261205091013` | `0046_story_media_cleanup_outbox` | Branch `0046_story_media_cleanup_outbox.sql`; applied |
| `20261205091040` | `0046_expert_application_uniqueness` | Branch `0047_expert_application_uniqueness.sql`; applied; the partial unique index exists on `public.experts(user_id)` for active application statuses |
| `20261205092016` | `0048_story_owner_delete_cleanup_outbox` | Branch `0048_story_owner_delete_cleanup_outbox.sql`; applied |
| `20261205092152` | `0049_fix_story_owner_delete_media_path_regex` | Branch `0049_fix_story_owner_delete_media_path_regex.sql`; applied |
| `20261205093255` | `0048_auth_profile_username_collision_fallback` | The live `public.handle_new_user()` definition matches branch `0051_auth_profile_username_collision_fallback.sql`; already present under this earlier ledger name |
| `20261205100844` | `0052_story_upload_registry_and_cleanup_leases` | Branch `0052_story_upload_registry_and_cleanup_leases.sql`; applied and verified |
| `20261205100849` | `0053_atomic_story_publication_consumes_uploads` | Branch `0053_atomic_story_publication_consumes_uploads.sql`; applied and rollback-smoke-tested |

Supabase's 14-digit `version` value is the migration identity; the four-digit prefix within a recorded migration `name` is only part of that name. Earlier migrations in staging have repeated name prefixes because repository files were renumbered after application. Do not reapply an equivalent migration solely because its branch filename now has a different four-digit prefix.

The staging `handle_new_user()` trigger function was inspected directly. It is `SECURITY DEFINER`, owned by `postgres`, uses `search_path = pg_catalog, public`, and its execute ACL is limited to `postgres` and `service_role`. Its definition matches the current branch's collision-safe username fallback. The expert-application partial unique index also exists. These are **already present in staging**.

### Story migrations applied and verified on staging

The two remaining forward migrations have now been applied successfully to the staging project:

| Ledger version | Migration name | Result |
| --- | --- | --- |
| `20261205100844` | `0052_story_upload_registry_and_cleanup_leases` | Applied; upload registry, orphan discovery and claim-token lease columns/functions are present |
| `20261205100849` | `0053_atomic_story_publication_consumes_uploads` | Applied; atomic Story-publication RPC is present |

The upload registry, `claim_token` / `claimed_until` columns and `create_shared_story_with_registered_uploads_v1(...)` RPC were all confirmed after application. The five cleanup/publication RPCs are executable by `service_role` only; `anon` and `authenticated` cannot execute them or read the upload registry.

A rollback-only staging smoke test exercised first publish, idempotent replay, orphan discovery, job claiming, successful lease completion, retryable lease failure, and the case where orphan cleanup wins before publication. Every assertion passed. The surrounding transaction was rolled back; a follow-up query confirmed zero synthetic users, Stories, upload-registry rows or cleanup jobs remained.

The branch migration `0051_auth_profile_username_collision_fallback.sql` is already present in staging under ledger name `0048_auth_profile_username_collision_fallback`; its function body and service-role-only ACL were verified earlier. Production's migration ledger and function definition remain unknown; do not assume production parity or apply these changes there without a successful read-only inspection.

### Scheduled Story cleanup automation

The branch now includes `.github/workflows/stories-cleanup.yml`. It runs hourly at minute 17 on the default branch, and also supports manual `workflow_dispatch` for staging, production or both. The workflow:

- Calls only the authenticated `POST /api/internal/stories/cleanup` endpoint over HTTPS.
- Uses separate staging/production base-URL variables and secrets.
- Prevents overlapping runs per environment.
- Processes at most 10 batches per run and fails visibly on HTTP errors, malformed responses, remaining work or Storage failures.
- Has no GitHub token permissions and is disabled by default.

It is **not operational yet**: the branch is not the default branch, and I cannot verify or set repository variables/secrets through the connected GitHub permissions. After merge, configure the following repository variables and secrets:

| Environment | Required repository variables | Required repository secret |
| --- | --- | --- |
| Staging | `STORY_CLEANUP_STAGING_BASE_URL`, `STORY_CLEANUP_STAGING_ENABLED=true` | `STORY_CLEANUP_STAGING_SECRET` |
| Production | `STORY_CLEANUP_PRODUCTION_BASE_URL`, `STORY_CLEANUP_PRODUCTION_ENABLED=true` | `STORY_CLEANUP_PRODUCTION_SECRET` |

Each base URL must be the HTTPS origin of the matching deployed API. Each secret must exactly match that API's `STORY_CLEANUP_SECRET` and contain at least 32 random bytes; the API returns 503 for missing or shorter secrets. Generate unique secrets per environment. Leave production disabled until its migration ledger, API deployment and Storage permissions are verified.

### Staging security and feature-gate audit

- All **18** rows in `public.server_feature_flags` are disabled; the query returned no enabled flags.
- The public-table privilege audit found **zero** direct table privileges for `anon` or `authenticated`; `service_role` had 338 table privilege entries.
- No public-schema `SECURITY DEFINER` function was executable by `anon` or `authenticated`.
- Supabase Advisor checks after migrations 0052/0053 completed with **zero critical and zero warning findings**. Informational findings remain: 30 RLS-enabled tables with no policies, two unindexed foreign keys (`communities.created_by` and `habits.reviewer_id`), and 77 unused-index notices. The no-policy findings are not evidence of browser exposure by themselves because browser roles have no direct public-table grants. Review these alongside API authorization; do not drop unused indexes based only on low-traffic staging usage.
- `public.habits` exists with RLS enabled. The identity map and key user-owned feature tables had no real user rows at inspection time; this is not a substitute for two-account authorization tests.
- The two forward DDL migrations 0052/0053 were applied to staging. The functional smoke test used a transaction and rolled back; a follow-up count confirmed no synthetic users, Stories, registry rows or cleanup jobs remained. No feature flags, Storage objects or production data were changed.

### Production — `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`)

Project metadata reports `ACTIVE_HEALTHY` on PostgreSQL 17.11, but the production database data plane remains **unverified**. Migration listing and read-only SQL requests timed out; Advisor checks reported unavailable/hibernated. No production SQL, migration, feature flag or data changes were made. Do not infer production parity from project metadata alone.

## Implemented on the current release branch

- **Identity foundation:** Firebase remains the authentication provider. API handlers resolve the verified Firebase subject to a separate Supabase UUID. The restricted provisioning RPC was inspected and exercised in a rollback-only staging transaction: two distinct synthetic shadow Auth users mapped to distinct subjects; retry returned the existing mapping; conflicting pre-existing mappings and duplicate shadow candidates were rejected. The staging identity map is still empty after rollback, so real Firebase token/account provisioning has not been proven with two Firebase accounts. Auth-created profile usernames now use a 120-bit UUID-derived fallback capped at 32 characters.
- **Stories:** feature-gated server endpoints already exist; the current branch now has a client API and hook integration for shared reads, uploads, creation and view tracking. Uploads validate media signatures and use the private `stories-media` bucket. The UI defaults to local mode while the feature flag is false.
- **Messages:** feature-gated API/client integration supports text-only direct conversations. Creation is limited to existing follower relationships; history and writes re-check server-side membership; message IDs support idempotent replay. Unread counts, delivery receipts, group invitations, blocking/muting/reporting, attachments and realtime delivery are not complete.
- **Habits:** staging now has a private account-owned schema, service-only save/delete RPCs, and an owner-scoped list API. The client syncs private records offline-first when enabled. Rollback-only DB tests cover valid/invalid date values, private create/update and cross-owner delete denial. Public review/publishing has no real moderation workflow and remains disabled.
- **Onboarding:** a versioned server state machine uses expected revisions and strict transitions; NULL-safe JSON checks reject missing profile/interests fields. Profile display name and bio are written to `profiles` atomically with step completion. Rollback-only staging SQL tests cover valid steps, invalid payloads, revision preservation and profile commit. The client restores saved profile/interests scratch and reconciles an uncertain response before allowing another write.
- **Circles:** staging now has creator/steward ownership, public/restricted join behavior, pending requests, approval, leave, role assignment, stewardship transfer and charter RPCs. The API returns public usernames rather than exposing Supabase UUIDs. Rollback-only staging DB tests cover join modes, approval, role assignment, stewardship transfer, charter update, unauthorized operations and member counts. The current hook and steward UI call these endpoints when enabled. Private-circle invitation flow and pagination remain incomplete.
- **Posts:** shared post publishing is now separately gated by `SUPABASE_SHARED_POSTS_ENABLED` and `shared_posts_v1`, both false. The create route uses mapped Firebase identity, ignores the client timestamp, fingerprints the normalized payload on the server, and calls a server-only idempotent RPC. Receipts and delete tombstones prevent duplicate IDs, conflicting retries and resurrection of deleted posts; migration 0040 serializes concurrent retries. Media and Brain attachments are rejected while their secure upload/authorization paths are not enabled. The composer keeps drafts local when the release gate is off.
- **TSRG:** weighted agreement uses Mouth=0, Lunch=1/3, House=2/3, Life=1. The live feed ranker is a bounded candidate-window heuristic, not an independent truth oracle or a proven Sybil/brigading-resistant global ranker. It does not provide globally stable ranked pagination.
- **Story retention/publication:** `POST /api/internal/stories/cleanup` requires the server-only `STORY_CLEANUP_SECRET` header `x-story-cleanup-secret`. Staging has migrations 0046, 0048 and 0049 for expiry and owner-delete cleanup; Auth fallback code from branch 0051 is already present under staging ledger name 0048. Migrations 0052 and 0053 are now applied and verified on staging. The endpoint queues expired Stories and old unattached uploads, leases bounded work, and completes/fails jobs using matching claim tokens. A rollback-only live smoke test passed publish/replay, orphan queue, lease completion/failure and cleanup-wins behavior. The scheduled workflow is implemented but remains disabled until its per-environment URLs, 32-byte-minimum secrets and enable variables are configured after merge; automated expiry/orphan retention is therefore not operational yet. Production remains unverified.

## Additional rollback-only staging verification

The following database checks were executed directly against staging using synthetic rows inside explicit transactions that were rolled back:

- Identity provisioning: two Auth shadow users mapped to two distinct Firebase subjects; retry returned the same mapping; a conflicting pre-existing mapping and duplicate candidate were rejected.
- Onboarding: valid profile/interests transitions succeeded; missing display name or interests arrays were rejected without revision changes; public profile fields were updated atomically.
- Habits: valid ISO completion dates passed; malformed dates failed; private owner update/delete worked and cross-owner deletion was denied.
- Circles: public join, restricted join request, steward/curator approval, role assignment, stewardship transfer, charter update and leave restrictions behaved as expected.
- Weighted votes: revisions, two-step direction/tier selection, removal, idempotent retry and user isolation worked.
- Comments: create/replay idempotency, conflicting-ID rejection, cross-post reply rejection, owner-only edit/delete/restore, post-author pinning and comment-count updates worked.
- Story cleanup: expired Story deletion and durable media enqueue succeeded; future Stories remained; malformed stored paths were preserved; failed Storage jobs received retry backoff and could be completed.

Post-test checks found **zero** persisted staging Auth users, profiles, identity mappings, posts, comments, reactions, habits, Stories or cleanup jobs. These are database-level integration checks, not two real Firebase browser sessions.

## Release gates that must remain off

All shared feature gates remain disabled in staging. This includes Stories, messaging, Habits, Circles, shared posts/comments, weighted votes, following feed and live TSRG. The identity-provisioning environment gate also defaults to false. Do not enable these features until deployed integration tests use two independent Firebase-authenticated accounts and verify their Supabase mappings, ownership boundaries and end-to-end behavior.

The GitHub browser suite runs local application mode and does not prove live Firebase/Supabase integration. Always check the current PR head's CI result rather than relying on an earlier passing commit.

## Remaining blockers before production

1. **Real Firebase/Supabase identity lifecycle:** test first-login provisioning and recovery with two real Firebase test accounts; verify profile bootstrap, mapping uniqueness, shadow-user recovery, and cross-account data isolation. Keep provisioning disabled until complete.
2. **Production database validation:** inspect the production migration ledger, function definitions/ACLs, schema, grants, RLS, Storage bucket settings, backups/PITR and restore procedure. The production data plane was unavailable during this audit.
3. **Posts/comments/weighted votes:** the API, UI hooks and idempotent server writes exist behind disabled gates; legacy direct reactions remain unavailable. Complete two-account HTTP/E2E, concurrency, cross-device reconciliation and live ACL tests before activation.
4. **Feed/TSRG:** ranking currently scores a bounded chronological candidate window, not globally materialized ranked pages. Define stable cursor semantics and test aggregation completeness, brigading, identity rings, moderation, blocking/muting, cold starts and load. Do not describe the score as a truth detector.
5. **Messaging:** limited text-only direct messaging is implemented behind a gate and requires an existing follow relationship. Complete unread/read state, delivery receipts, group invitations, block/mute/report controls, pagination, realtime/transport and export/deletion before calling it a complete messaging system.
6. **Stories retention:** staging now contains migrations 0046, 0048, 0049, 0052 and 0053, with 0051's Auth username fallback already represented under its earlier ledger name. Live rollback-only smoke tests passed. Verify production independently, configure the external scheduler, and test deployed Storage failure/retry and cross-device publication.
7. **Circles:** core membership and steward operations exist; private invitations, full member pagination and all role-transfer edge cases still need work and two-account tests.
8. **Habits moderation:** private storage/sync exists, but a trusted reviewer-assignment and audit workflow does not. Do not allow review/publication transitions without server-authorized reviewers.
9. **Account lifecycle:** implement and test export, account deletion/deactivation, retention, and erasure across Firebase Auth, Supabase rows, Storage, logs, analytics, caches and backups.
10. **Operations:** verify deployed secrets/environment, proxy-aware rate limiting, cross-instance Redis, observability/alerts, scheduler monitoring, backups, restore, rollback and incident procedures.

**Release decision:** PR #18 remains a draft. Do not mark ready, merge, deploy or enable feature gates until the current full CI is green and live identity, production database and operational controls are evidenced.

---

# Local migration and identity review

This is a preliminary static review, not proof of live schema, grants, policy correctness or route authorization. No staging or production was accessed. Historical reports about prior SQL execution conflict; actual migration history is unknown. An authorized operator must verify it before any execution. Do not treat existing migrations as safely unapplied or rewrite potentially applied files; use independently reviewed forward fixes. The following migrations exist:

| Migration | Principal objects / dependencies | RLS status in repository |
| --- | --- | --- |
| 0001 | pgcrypto; auth.users/auth.uid; profiles, topics, topic_followers, brains, brain_nodes, posts, comments, reactions, missions, milestones, xp_events, reputation, communities, community_members, check_ins, conversations, conversation_participants, messages, notifications, pathways, analytics_events, user_topic_affinity, post_scores, brain_scores, mission_scores; indexes/triggers/functions | RLS enabled on each listed table, policies vary by table; public profile and reaction reads are intentional in SQL but must be reviewed against privacy requirements. Grants and policy behavior unverified in real Supabase. |
| 0002 | optional pgvector; skills, FTS function/trigger/index; optional embedding/index/match_skills | skills RLS not enabled here; potential exposure depends on grants; blocker. |
| 0003 | 0001 profiles: salt/contact hashes and partial indexes | profiles inherits 0001 RLS; public row reads could expose hashes depending on column grants; blocker. |
| 0004 | auth and 0001 brains/topics; otp_requests, onboarding, personality_results, experts, mentors, recall_events, indexes, touch trigger and policies | RLS enabled on each of the six tables; policy/grant behavior requires real Supabase. |
| 0005 | 0001 brains/nodes and auth; save_brain_atomic RPC | no new table; function execute grants require independent review. |
| 0006 | 0001 reactions, posts, auth; tier column; user_tag_authority, user_cluster, post_velocity_hourly, covote_edge, ring_identity, post_flag_state, post_accuracy_label, user_cohort_fingerprint, daily_stake_budget, tsrg_jobs | RLS enabled for all ten new tables; no client policies, client grants revoked in migration; service role bypasses RLS. |
| 0007 | 0001/0006; user_identity_map, server_feature_flags, reaction marker and toggle RPC | RLS enabled on both new tables, no client policies and client grants revoked; service role bypasses RLS. |
| 0008 | 0007 mapping and 0001/0006 reactions; atomic setter | no new table; function grants require real role review. |
| 0009 | 0001/0006 reactions; preview RPC | no new table; function grants require real role review; not wired. |
| 0010 | 0001 posts; tags column | posts retains existing 0001 RLS/policies; inspect actual column privileges. |
| 0011 | 0001 topics/posts, auth, 0007 mapping; topic_authority_grants, tiered_post_votes, setter | RLS enabled on both; no client policies, client grants revoked; service role bypasses RLS. |

0002 and 0004 were edited locally to fix nested quoting and a non-immutable index predicate; 0002 attempts pgvector installation but skips the semantic blocks when extension files/privileges are missing. A local PGlite fixture with stub auth and no pgvector applies 0001–0011 in order and re-applies 0005–0011, not 0001–0004 (0001 has unconditional policy creation). The vector-enabled path and true Supabase extensions are untested. SQL filtering by time must occur in application queries, not via the removed predicate.

## Historical preliminary route identity inventory — superseded

The table below was an earlier static snapshot and is retained only as change history. It is **not the current implementation status**. Use the dated 2026-12-04 staging verification addendum and the 2026-12-05 continuation addendum below for current route and feature-gate status. Trusted Firebase-to-Supabase identity provisioning, mapped ownership guards, the Skills ownership migration and the Habits schema were added after the original snapshot. Firebase UIDs remain opaque subjects and must never be treated as Supabase UUIDs.

| Route area | Current repository implementation | Remaining verification |
| --- | --- | --- |
| Identity / profile / protected Brains | Server-side mapping resolver; optional first-login provisioning; Supabase profile bootstrap; protected writes use mapped UUIDs | Real Firebase-token first-login/recovery and two-account ownership tests; provisioning gate remains false |
| Posts / comments | Post creation and comment lifecycle routes use mapped identity and server RPCs; legacy direct reaction route stays unavailable | Real-account create/edit/delete/retry tests and feature-gate verification |
| Weighted post/comment voting | Versioned own-state API and UI hooks use mapped identity, revision checks, operation IDs and separate remove/select operations | Live grants/RLS, recent-auth policy, concurrency and cross-device/account-switch tests; gates remain false |
| Public / personalized feed, following, topic discovery | Public reads remain anonymous-capable; personalized/follow paths resolve mapped UUIDs | Live API integration, pagination and following/TSRG verification |
| Skills / Experts / Mentors / Recall / Onboarding / Personality | Protected paths use trusted mapping or mapped-identity middleware | Live per-role authorization and partial-provisioning/ownership recovery tests |
| Habits | Migration 0037 defines a server-only private table and private save/delete RPCs; private route paths use mapped identity | Confirm deployed schema/functions; moderation/reviewer workflow is not implemented |
| Circles | Migration 0038 defines server-owned circle/membership workflows; routes use mapped identity | Private invitations, member pagination and multi-account edge cases |
| Stories | Feature-gated API uses mapped identity; local client still uses IndexedDB rather than shared API | Client integration, pending cleanup migrations, scheduler and real cross-device media tests |
| Messaging / account lifecycle / analytics | Messaging UI remains local-only; other user-data sinks have not completed end-to-end lifecycle verification | Cloud messaging, export/deletion/retention and full analytics/log privacy controls |

The 0011 expertise-grant setter remains unwired as a live authority signal. No user should be assigned authority based only on self-declared tags. Neither email nor a UUID-shaped Firebase subject establishes a valid Supabase identity mapping.

## Session A per-route inventory (dated historical static inspection)

The following table captured an earlier point in the identity work. It is retained to show the original route-by-route findings; it is superseded by the 2026-12-04 staging verification and 2026-12-05 continuation addenda. The present branch maps the main protected write/read paths before using Supabase-owned UUIDs. The resolver does not derive an ID from email or from the Firebase UID's shape. `requireMappedIdentity` returns 403 for a valid but unmapped caller (or 503 when the identity service is unavailable); `me.ts` intentionally uses 401 for an unmapped caller.

| Route file | Current branch state | Remaining verification |
| --- | --- | --- |
| `brains.ts` | Protected delete uses mapped UUID and recent authentication; public/private reads resolve mapping as needed | Live two-account ownership tests; create remains disabled |
| `me.ts` | Profile endpoints use the identity resolver; profile bootstrap uses mapped Supabase UUID | Align unmapped status semantics; verify real first-login provisioning |
| `topics.ts`, `discover.ts` | Follow/discovery paths use mapped UUID; public catalogue remains public | Live follow/visibility tests; following flag remains off |
| `personality.ts`, `onboarding.ts`, `recall.ts` | Protected paths use mapped identity | Live ownership and account-recovery tests |
| `posts.ts` | Post creation uses mapped identity and idempotent server RPC; legacy `/posts/:id/react` returns 503 | Shared-post flag off; legacy reactions stay unavailable |
| `comments.ts` | Comment writes use mapped identity and server RPCs; optional read returns only caller's own vote state | Shared-comment flag off; lifecycle and real multi-user UI integration remain to test |
| `vote-state-v2.ts` | Versioned post/comment vote API uses mapped identity, own-state RPCs, revisions and idempotency keys; POST writes require verified Firebase auth_time within 300 seconds | Weighted vote env/DB/client gates off; live token freshness, grants, visibility and cross-device behavior require verification |
| `feed.ts` | Anonymous public reads remain available; personalized/following paths resolve mapped identity | Following/TSRG flags off; candidate-window ranking and pagination remain limited |
| `experts.ts`, `mentors.ts` | Protected application and participant paths use mapped identity | Real two-account authorization and reviewer/admin workflow validation |
| `skills.ts` | Private ownership resolves mapped UUID; repository migration 0014 adds author ownership | Publishing/reviewer claims remain gated pending verified moderation |
| `habits.ts` | Private reads/writes use mapped UUID and service-only RPCs; migration 0037 defines the private table | Confirm deployed schema/ACL parity; no reviewer workflow, so publication remains unavailable |
| `communities.ts` | Circle routes use mapped UUID and server-owned membership RPCs; migration 0038 stores roles/status | Private invite flow and complete member pagination are not implemented |
| `stories.ts` | Feature-gated upload/list/create/view/delete endpoints use mapped identity | Client still stores Stories locally; pending migrations and scheduled cleanup remain |
| `events.ts`, `client-errors.ts`, `recommendations.ts`, `data-api.ts` | Separate public/analytics/logging surfaces | Consent, retention, private-data boundaries and erasure need a separate audit |

Tables for notifications and messages exist in older schema history, but there is no full mounted cloud messaging/invitation experience. The Messages UI remains local-only. `server.ts` also serves sitemap, llms, data-quality and frontend routes, not all of which are user-owned data APIs.

Migration 0011's expertise-grant scoring change remains unwired as a live authority signal. It is not a claim of factual truth or verified expertise. Existing snapshots need a defined revocation/topic-change policy before any aggregate is enabled.

## Current identity and schema position

Trusted identity provisioning is implemented in `api-server/src/lib/identity-provisioning.ts` and `api-server/src/middleware/identity-map.ts`, backed by the service-only `provision_firebase_identity(text)` RPC from migration 0026. It creates a non-interactive Supabase Auth shadow user with a synthetic non-deliverable email and protected server-side `app_metadata`, then binds only the exact verified Firebase subject. The middleware first checks an existing mapping and provisions only when `SUPABASE_IDENTITY_PROVISIONING_ENABLED=true`. That setting defaults to **false**. Unit tests cover initial creation, recovery from an uncertain duplicate-create response, malformed subjects and fail-closed errors. This is implementation evidence, not live Firebase identity validation.

The protected API routes listed above use mapped Supabase UUIDs, but two real Firebase accounts have not yet completed a deployed end-to-end first-login, recovery, profile bootstrap and cross-account ownership test. Do not enable identity provisioning or shared features merely because mocked unit tests pass. Never link accounts by email, client-supplied UUID or UUID-shaped Firebase UID.

Migration 0014 defines Skills ownership. Migration 0037 defines the server-only private Habits table and save/delete RPCs; the earlier staging schema inspection that found no Habits table predated this repository migration. Verify the current staging schema and function ACLs before treating Habits as deployed. Migration 0038 defines server-owned Circle membership and role workflows. Existing staging migration records are documented in the dated addenda below; production parity remains unverified. Treat applied migration history as immutable and use new forward migrations for repairs.

## User-provided historical reconstruction (not a current schema snapshot)

The user supplied a handoff from an earlier workspace based on worklog and a reportedly November 2026 OpenAPI export. It reports that initial-schema and search SQL were pasted into a Supabase SQL editor, that skills and habits existed with manually changed schemas, and that `user_follows` was absent at the time of the export. This is stronger historical evidence of prior application than the previous assumption, but the original export was not provided here and it does not establish today's state, data ownership, privileges, migration version metadata, or whether any project is disposable. Manual SQL does not necessarily appear in `supabase_migrations.schema_migrations`.

The original handoff contradicted itself about owner types; the user subsequently supplied the other agent's correction. That agent reports that its historical November 5 OpenAPI export shows `skills` and `habits` owner and reviewer columns as UUID and `updated_at` as timestamptz. The export itself was not supplied here, so this is a **reported historical observation**, not independently verified or current database evidence; OpenAPI alone does not establish foreign keys or RLS. Repository migration 0002 has no `skills.author_id` and defines `reviewer_id` as TEXT, and habits has no migration. TypeScript `string` does not establish the database type. Do not presume current types or Firebase-subject semantics. The historical no-users probe is time-limited and does not authorize reset or deletion.

Local Git comparison to base `ef324da` confirms 0001 is unchanged, while 0002 and 0004 were edited on this branch. A previous user instruction said 0001/0002 might be restored if live tables exist; do not assume the repository base exactly matches the SQL actually pasted, or silently restore/replace an applied migration. Until the operator supplies reviewed schema and migration history, treat 0001/0002 as potentially applied/immutable and reconcile through an explicit forward-migration plan. 0004 and later application status is likewise unknown. An identity map is defined in local migration 0007, but the current branch contains no provisioner that creates corresponding auth.users and mappings; it cannot alone fix missing FK targets. The requested identity enforcement mode is also not implemented. `LIVE_SCHEMA_SNAPSHOT.md` remains absent. No database was accessed or changed here.


## 2026-12-04 staging verification addendum

This dated addendum supersedes the earlier statements above that no Supabase environment had been accessed and that the current migration history was unknown. A read-only inspection was performed against the connected **BRAIN-DRAIN-STAGING** project `gscuwaoyipuujkbvdefr`. No production database changes were made.

### Staging migration history and data state

The live `supabase_migrations.schema_migrations` ledger confirms that migrations `0019` through `0028` are recorded as applied. After this inspection, the following forward migrations were applied to staging and committed in this branch:

| Migration | Staging version | Change | Verification |
| --- | --- | --- | --- |
| `0029_revoke_browser_grants_from_server_tables` | `20261204144611` | Revokes all `PUBLIC`, `anon` and `authenticated` table privileges from `analytics_events`, `brain_scores`, `mission_scores`, `post_scores` and `user_topic_affinity`. | Verified browser SELECT/INSERT privileges are false; existing `service_role` SELECT/INSERT privileges remain true. |
| `0030_server_only_conversation_membership` | `20261204144724` | Removes participant self-join, fixes recursive membership SELECT, and requires current conversation membership for message INSERT. | Verified policies, function owner/ACL, and participant INSERT privileges in PostgreSQL. |

The security helper `public.is_current_user_conversation_participant(text)` is `SECURITY DEFINER`, owned by `postgres`, pinned to `search_path = pg_catalog, public`, and has row security disabled only inside the helper. Its function ACL grants execution to `authenticated` and `service_role`, not `anon` or `PUBLIC`. The participant read policy applies only to `authenticated`; the message insertion policy requires both `auth.uid() = sender_id` and a current membership check. The service role remains able to create memberships for a future trusted invite API.

Before migration 0030, staging had zero rows in `conversations`, `conversation_participants` and `messages`; therefore no user messages were modified. The product's current `MessagesPage` and `use-messages` implementation is local IndexedDB only, explicitly states that messages are not delivered or synced, and has no mounted cloud messaging route. This database hardening does not implement cloud messaging or invitations.

All public tables returned by the staging schema inspection had RLS enabled. The live staging feature flags for weighted votes, shared comments, live TSRG and following were all disabled at inspection time and remain disabled. The staging `profiles`, `posts`, `comments`, `reactions`, `user_identity_map`, `user_follows`, weighted vote tables and conversation tables had no user content to exercise multi-user flows. The public topic catalogue contained seed rows. Staging is consequently useful for schema/policy verification but does not provide real account data for end-to-end release validation.

### Identity and route status from current branch

Static inspection of this release branch confirms mapped Supabase UUID ownership across the main protected API paths:

- `posts.ts` uses mapped identity for idempotent post creation; legacy direct `/posts/:id/react` writes return 503.
- `comments.ts`, `topics.ts`, `discover.ts`, `experts.ts`, `onboarding.ts`, `mentors.ts`, `recall.ts`, `brains.ts` and `vote-state-v2.ts` use trusted identity mapping or mapped-identity middleware for protected access.
- `skills.ts` resolves mapped ownership; migration 0014 defines the author column. Public publishing/reviewer claims remain unavailable until reviewer authority is implemented.
- `habits.ts` uses mapped identity and private RPCs; staging confirms the Habits table exists with RLS enabled.
- `communities.ts` uses mapped identity and server-owned membership RPCs; private invitations and full pagination remain incomplete.
- `stories.ts` and `messages.ts` are mounted, feature-gated APIs with matching client hooks. Stories support shared list/upload/create/view calls when enabled. Messaging supports text-only direct conversations when enabled.
- Public feed reads remain anonymous-capable. Personalized/following feed and live TSRG require explicit deployment and database gates.

Trusted first-login provisioning is implemented in `api-server/src/lib/identity-provisioning.ts` and `api-server/src/middleware/identity-map.ts`, backed by migration 0026's service-only `provision_firebase_identity(text)` RPC. It creates a restricted Supabase Auth shadow user for the exact verified Firebase subject. Provisioning only runs when `SUPABASE_IDENTITY_PROVISIONING_ENABLED=true`, which defaults to false. Unit tests cover initial creation, recovery from an uncertain duplicate-create response, malformed subjects and fail-closed errors. Staging still has no real Firebase identity-map entries, and there is no deployed two-account proof of first-login, partial-provision recovery, profile bootstrap and cross-account ownership isolation.

### Remaining release blockers

1. **Real identity provisioning and ownership.** Verify real Firebase ID-token validation, shadow-user creation/recovery, profile bootstrap, mapping uniqueness and two-account ownership boundaries in the deployed API. Keep provisioning disabled until that test passes.
2. **Posts, comments and weighted votes.** Post creation and comment lifecycle routes use mapped identity and server RPCs. The versioned weighted-vote API and post/comment UI hooks use revisions, idempotency operation IDs and remove-then-select semantics. Uncertain vote writes now trigger an authoritative state refresh rather than an automatic write retry. Legacy direct reaction routes remain unavailable. Keep all shared-post/comment/vote gates off until real-account create/edit/delete/restore, concurrency, cross-device, target-visibility and live ACL tests pass. Weighted-vote POST routes now enforce a five-minute recent-auth requirement using signature-verified Firebase auth_time; stale, missing and future auth_time values are rejected before mapping or database writes. GET own-state reads do not require a recent sign-in. HTTP tests cover these cases; real Firebase-token and session-refresh verification remains required.
3. **TSRG semantics and pagination.** Scale: Mouth 0.00, Lunch 0.33, House 0.67, Life 1.00. Live ranking scores one bounded chronological candidate page; it does not produce globally stable ranked pages. It is a heuristic, not a truth detector or proven anti-Sybil/brigading defence. Keep it off pending cursor semantics, aggregation completeness, load, abuse, identity-ring, moderation and multi-account tests.
4. **Stories rollout and retention.** Client integration is present: `useStories` calls shared list/create/view APIs when enabled, and media attachments are validated, decoded and uploaded through the API. When disabled, it deliberately falls back to local IndexedDB and shows device-only messaging. Staging already has migrations 0048/0049, and the Auth fallback function in branch 0051 is already present under ledger name `0048_auth_profile_username_collision_fallback`. Branch migrations 0052 and 0053 have now been applied to staging and verified with a rollback-only live smoke test. Verify production separately before any production migration, configure the new gated GitHub Actions cleanup workflow with the staging URL/secret/enable variable, then run deployed upload/publish/delete/retry/cross-device tests. Keep `shared_stories_v1=false` until complete.
5. **Messaging rollout.** A gated client/API path exists for text-only direct messages. Creation requires an existing follow relationship; history and sends require conversation membership; message IDs support idempotent replay. The client uses the API when enabled and local storage when disabled. Limitations include a 200-conversation cap, latest-100 message history without cursor pagination, five-second polling, unread count fixed at zero, and no group invitations, read/delivery receipts, blocking/muting/reporting, attachments or voice notes. Complete two-account tests and those product controls before positioning this as full messaging.
6. **Circles.** Public/restricted create/join/leave, member approval, role assignment and stewardship transfer are present. Private invitations, full member pagination and steward/curator edge cases remain incomplete. Keep its feature gate off.
7. **Habits moderation.** Private storage and save/delete RPCs are present in staging. Trusted reviewer assignment and audit trails are not. Do not allow `in_review` or `published` transitions until server-authorized review exists.
8. **Account lifecycle and privacy.** Export, deletion, retention and erasure across Firebase Auth, Supabase profiles/posts/media/reactions/comments, analytics, logs, caches and backups remain incomplete or unverified.
9. **Production parity and recovery.** Production metadata reports active, but the database ledger, SQL and Advisor requests timed out or returned hibernated/unavailable. Verify migration history, schema, grants, RLS, bucket rules, function ACLs and backup/PITR restore before rollout.
10. **Operational readiness.** Verify server secrets, environment variables, proxy/IP rate limits, cross-instance Redis, monitoring/alerts, scheduler reliability, restore/rollback procedures and incident response.
11. **Latest release verification.** Commit `0b2994e` passed all three required GitHub Actions jobs. The current head `7293618374cfd237006c64b90cbbc921d9c1c245` adds five-minute recent-auth enforcement to weighted vote writes and a 32-byte minimum Story cleanup secret; its CI run was pending when this note was updated. Recheck the current PR run before considering the latest changes validated. The deploy/verify-staging job is skipped by workflow configuration. Browser E2E runs isolated local-only mode and does not validate live Firebase/Supabase behavior. All staging feature gates remain off.

This is an evidence-based status note, not production approval. No feature flags were enabled, no production data was changed, and no user data was deleted.

### Additional DB perimeter fixes (0031 and 0032)

A second staging review of public table grants found that the legacy public-profile SELECT grant also exposed columns that should never be part of a public profile projection: `salt`, `phone_hash`, `email_hash`, `personal_details` and `family`. The application API selected only public display fields, but the database grant was broader than the API contract.

The following migrations were applied to **BRAIN-DRAIN-STAGING** and committed in this branch:

| Migration | Staging version | Change | Verification |
| --- | --- | --- | --- |
| `0031_restrict_public_profile_columns` | `20261204145221` | Replaces blanket profile grants with an explicit public display-column allowlist. | Sensitive column privileges were false for `anon` and `authenticated`; approved public display columns stayed readable; service-role access stayed intact. |
| `0032_api_only_public_schema_access` | `20261204145444` | Revokes `public` schema usage and all table/sequence privileges from browser roles; establishes matching default privileges for future objects created by the migration owner. Grants schema usage to `service_role`. | `anon_public_usage=false`, `authenticated_public_usage=false`, `service_public_usage=true`; service-role reads of profiles and writes to posts, mentors and recall events were confirmed. |

The active browser data client is `lib/api-client.ts`, which calls the same-origin application API. Static code search found no browser use of `supabase.from(...)`; `api-server/src/lib/supabase.ts` is the application component that talks directly to PostgREST with the server-only service-role key. Consequently, direct browser access to the public schema is not part of the intended application contract. Migration 0031 is defense-in-depth for approved profile projections if a future migration re-introduces schema access; migration 0032 enforces the API-only boundary now.

The staging profile table had no user records during this audit; the finding is a grant/policy exposure, not evidence that populated user hashes or private attributes were actually read. Service-role grants and selected API paths were verified after 0032, but this is not a substitute for a deployed API integration smoke test.

The staging migration ledger now contains the applied sequence through `0035_optimize_message_membership_rls_initplan`. Forward migrations 0029–0035 are mirrored under `supabase/migrations/` in this release branch. None has been applied to production.


### Conversation guard exposure cleanup (0033)

The Supabase security advisor initially reported one warning because the RLS membership predicate was a `SECURITY DEFINER` function located in the exposed `public` schema. The authenticated database role needed EXECUTE for policy evaluation, but this left an unnecessary RPC-shaped surface in the exposed schema even though 0032 had already revoked browser schema usage.

Migration `0033_move_conversation_guard_to_private_schema` was applied to staging as version `20261204145827`. It moves the helper to `private.is_current_user_conversation_participant(text)`, moves both membership policies to that helper, and drops the old public function. Verified results:

- `anon` has no USAGE on `private` and cannot execute the helper.
- `authenticated` and `service_role` have the narrowly required private-schema USAGE; authenticated EXECUTE is used by the RLS policy only.
- The public helper is absent and the private helper exists.
- The conversation participant SELECT and message INSERT policies now reference the private helper.
- The exposed-schema advisor no longer reports `authenticated_security_definer_function_executable`. Remaining staging security-advisor notices are INFO-level `rls_enabled_no_policy` findings for intentionally server-only tables with no client policies; they are not access warnings because browser roles have no `public` schema USAGE.

Migrations 0029–0035 are present in this branch. The current reference SQL and integration fixture were updated to match the private-schema policy. The PGlite regression fixture still requires its latest CI run to complete before the change is considered verified in the repository. Production remains untouched and unverified.


### Stories schema foundation and migration numbering repair (0034)

The repository already contained an unapplied `0029_shared_stories_and_private_media.sql`, while migrations 0029–0033 had been applied to staging under the release-hardening sequence. The original Stories migration also contained a malformed regular-expression string in `mark_story_view_v1`, which would prevent the SQL from parsing. To avoid duplicate migration numbering, the pending file was moved to `0034_shared_stories_and_private_media.sql` and the Story ID check was corrected to `^[A-Za-z0-9_-]{1,120}$`.

Migration `0034_shared_stories_and_private_media` was then applied to staging as version `20261204150205`. Verified results:

- `public.stories` and `public.story_views` exist with RLS enabled.
- `anon` and `authenticated` have no direct SELECT privileges; `service_role` has the table privileges required by a future API.
- The `stories-media` bucket exists and is private, with a 10 MB limit and an explicit MIME allowlist.
- `shared_stories_v1` is present and remains `false`.
- `mark_story_view_v1(text,uuid)` is `SECURITY DEFINER`, owned by `postgres`, and executable only by `service_role` among application roles.

This is database groundwork only. There is no complete server-side Stories create/list/delete/upload API, no cross-device client integration, no expiry cleanup job, and no migration of local IndexedDB Stories. Do not enable the flag or advertise shared Stories until the full service, authorization, media lifecycle, cleanup and E2E tests are complete.


### Stories API and client integration status correction

The release branch contains and mounts `api-server/src/routes/stories.ts`, and the client integration is already wired. When `env.apiEnabled && env.features.sharedStories` is enabled, `useStories` loads shared Stories, `createSharedStory` validates and uploads media bytes through `POST /api/stories/media`, submits Story metadata and records views through the API. When the gate is off, the hook deliberately uses local IndexedDB and the UI states that attachments are stored on that device. Both the server environment gate and database flag are disabled in staging.

The upload route validates file signatures for JPEG, PNG, WebP, GIF, MP4, WebM and PDF rather than trusting the caller's MIME header. `stories-media-validation.test.ts` covers valid signatures, MIME spoofing and truncated payloads.

Staging has already applied `0048_story_owner_delete_cleanup_outbox` and `0049_fix_story_owner_delete_media_path_regex`. The branch Auth username fallback file `0051_auth_profile_username_collision_fallback.sql` matches the live trigger definition but is already represented in the staging ledger as `0048_auth_profile_username_collision_fallback`; its live function ACL is restricted to postgres/service_role. Only `0052_story_upload_registry_and_cleanup_leases.sql` and `0053_atomic_story_publication_consumes_uploads.sql` remain absent from staging. Direct read-only queries confirmed the upload registry, lease columns and atomic publish RPC are absent.

Migration 0053 makes Story publication and registry consumption one transaction, serializing it against the orphan-upload sweeper. The migration-chain tests cover publish/replay and the cleanup-wins race. Cleanup HTTP tests cover scheduler-secret validation, both enqueue paths, lease completion/failure and invalid paths. The GitHub Actions scheduler is implemented but disabled until per-environment URLs/secrets/enable variables are configured after merge. It is not operational yet. Verify production's ledger/function definitions before any production migration; keep `shared_stories_v1=false` until scheduler operation and deployed cross-device tests are complete.

### Message RLS init-plan optimization (0035)

The Supabase performance advisor reported that the message INSERT policy evaluated `auth.uid()` and the current-membership helper for each candidate row. Migration `0035_optimize_message_membership_rls_initplan` was applied to staging as version `20261204151050` and committed in this branch. Its policy uses scalar subqueries around both functions so PostgreSQL can evaluate them as statement init plans. A repeat performance-advisor scan no longer reported `auth_rls_initplan`; only unused-index INFO notices remained. Those index notices are not actionable on a staging database with near-zero application traffic and should be revisited against real production query telemetry rather than dropping potentially useful indexes prematurely.

Commit 4b978aa later completed the full repository CI suite, including migration-chain tests, browser E2E and Docker smoke. A subsequent weighted-vote recovery change is on commit 47f1a41; its core checks passed while browser E2E and Docker verification were still running at the time of this handoff update.


### Migration-chain repair after CI replay

The first clean migration-chain run exposed a second defect in the original Stories migration beyond the missing regular-expression terminator: a duplicated tail fragment of `mark_story_view_v1` had remained after the final GRANT statement. Staging had been initialized from the corrected one-off SQL statement, so only a fresh full repository replay detected this. The duplicate trailing SQL was removed from `0034_shared_stories_and_private_media.sql`. The repository migration now has one complete function body and one final GRANT statement. The full CI run on 4b978aa passed clean-database and additive-reapply migration-chain tests; the later weighted-vote recovery patch on 47f1a41 is being revalidated separately.

 
## 2026-12-05 continuation — messages, profile media and data disclosures

- Added migration `0054_atomic_idempotent_conversation_messages.sql`. It creates a service-role-only transaction that locks the conversation, rechecks sender membership, inserts by stable message ID and accepts a retry only when conversation, sender and immutable content match. Retries do not rewrite the latest-message preview timestamp. The API route no longer performs separate read/insert/update calls. PGlite migration-chain and mocked HTTP tests cover expected behavior; a staging rollback-only SQL smoke test also passed for create, replay, payload conflict, non-member rejection, preview timestamp and function grants. Test data was rolled back and separately confirmed absent. This is not a substitute for independent concurrent Postgres sessions or real Firebase account tests.
- Added migration `0055_profile_media_bucket.sql` to create the public 2 MB JPEG/PNG/WebP profile image bucket when absent and fail migration if an existing bucket drifts from the application contract. Applied to staging; read-only verification confirmed the bucket is public with the expected 2 MB limit and MIME allowlist. Public access is intentional for profile display images; do not store private documents in this bucket.
- Profile image upload now sets Storage object cache metadata to `no-cache` because avatar and cover uploads overwrite a stable per-user object path. This forces caches to revalidate rather than serving an earlier image for the previous one-hour max-age.
- Corrected stale Firestore descriptions in profile/settings/offline-sync comments, README architecture, and environment guidance. The active signed-in profile path is Supabase API; Firebase supplies authentication tokens. Legacy Firestore adapter/rules are retained pending a complete reference and deployment inventory; they are not used by the current profile path.
- Rewrote privacy and terms drafts to remove unsupported claims of universal 30-day deletion, complete cloud account export/deletion, Firestore application-data sync and legal-compliance certification. The notices now describe local export/clear limits and require verified operator contact and legal review before public use.
- Current release gates remain: real two-account Firebase/Supabase provisioning and ownership tests; production database schema/grants/RLS and backup/restore verification; deployed Redis and scheduler configuration; real cross-device feature tests; and global TSRG ranking/pagination. No production migration, deployment or feature activation was performed.


## 2026-12-05 continuation — superseding source-migration and writer status

This document contains historical migration inventories and prior environment-specific observations. Its original migration rows are retained as history; they must not be read as proof of the connected project's current schema or grants. The release branch has accumulated additional source migrations, but the new migrations below have **not** been applied to the connected/live Supabase project during this continuation.

| Release-branch migration | Current source purpose | Staging status at 2026-12-06 |
| --- | --- | --- |
| `0058_atomic_mentorship_lifecycle.sql` | Adds participant/state-authorized versioned mentorship create/transition RPCs, operation receipts, uniqueness for one open mentee/expert request, and revokes direct mutation of mentorship rows from service_role. | Not in staging ledger; source-only. |
| `0059_idempotent_onboarding_operations.sql` | Adds `onboarding_operations` receipts and `advance_onboarding_v2`; commits profile fields, onboarding step/revision and replay receipt in one transaction. Revokes service_role EXECUTE on the older no-receipt `advance_onboarding_v1`. | Not in staging ledger; old `advance_onboarding_v1` remains service-role executable there. |
| `0060_atomic_conversation_history_authorization.sql` | Adds membership-locked keyset history reads and reasserts service-only message-create RPC grants. | Not in staging ledger; new history RPC absent. |
| `0061_revoke_legacy_brain_snapshot_writer.sql` | Conditionally revokes all execution grants on legacy `save_brain_atomic(uuid,jsonb,jsonb)`, preserving the function and Brain/node rows. | Not in staging ledger; old Brain writer remains service-role executable there. |
| `0062_atomic_conversation_list_and_dm_creation.sql` | Adds participant-locked conversation list and deterministic pair-serialized DM creation; revokes direct service-role access to conversation/message tables. Fails closed unless follow IDs are UUID. | Not in staging ledger; follow IDs are UUID in staging, but the RPCs are absent and direct service-role table grants remain. |
| `0063_reassert_weighted_vote_legacy_revocations.sql` | Forward-only repair for databases that already applied the earlier 0024: revokes legacy preview/toggle/setter functions and direct `tiered_post_votes` privileges without deleting vote rows. | Not in staging ledger; preview RPC and direct tiered-vote service-role grants remain. |
| `0064_revoke_direct_onboarding_writes.sql` | Revokes table- and column-level direct access to `onboarding` from PUBLIC, anon, authenticated and service_role; re-grants service_role SELECT only so all writes go through `start_onboarding_v1` / `advance_onboarding_v2`. | Not in staging ledger; service_role still has direct onboarding DML until this forward migration is applied. |


The weighted-vote migration `0024_versioned_two_step_weighted_reactions.sql` was further hardened in the working branch. It conditionally revokes legacy `preview_reaction_state(uuid,text,text)`, older reaction setters/togglers, and direct grants on `tiered_post_votes`; the current PGlite fixture seeds those legacy grants and verifies their removal. The versioned private own-state and remove-then-select RPCs remain behind false-by-default deployment and DB gates. This migration has not been applied live.

The current TSRG feed route has a source-level false release constant in addition to false-by-default environment/database flags. Its status endpoint returns false, and current HTTP tests assert the route returns chronological order without querying vote aggregates/moderation/topic preference data. It is not a validated truth-ranking or anti-Sybil system.

Read-only staging catalog metadata, effective role grants, migration history and Supabase advisor results were inspected on 2026-12-06; no user rows, secrets or live application behavior were inspected. The application database project's metadata requests timed out. `supabase/rehearsals/authorization_audit_readonly.sql` remains available for a separate catalog inventory. A real release still requires approved isolated Supabase testing with distinct identities/roles, independent concurrent sessions, migration-chain application, backup and isolated restore, and reconciliation of all historical external writers/functions/triggers/jobs.


## 2026-12-06 — read-only Supabase staging reconciliation

This addendum supersedes earlier statements that no staging catalog was inspected. The separate project `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) was inspected using migration metadata, table/column metadata, read-only catalog SQL and Supabase advisors. No user rows, secrets, auth credentials or storage objects were read. No DDL, DML, migration, deployment or feature-flag change was performed.

### Staging migration ledger

The staging ledger includes the repository migration chain through the Story/Message foundation: 0024 weighted reactions, 0028 UUID-native follow graph, 0041–0043 onboarding, 0054 idempotent messages, 0055 profile media, 0056 Story/Brain visibility atomicity and 0057 message history keyset index (the latter two are recorded under descriptive names without numeric prefixes). It does **not** contain release-branch migrations 0058–0063.

The live staging `public.user_follows.follower_id` and `following_id` columns are both UUID, matching migration 0028 and the precondition in 0062. This removes the specific text-vs-UUID blocker for staging only; it does not establish the production project's schema.

### Effective staging privileges and legacy writers

Read-only catalog checks established:

- The audited server-owned tables have RLS enabled. `anon` and `authenticated` have no direct SELECT/INSERT/UPDATE privileges on the sampled tables. The service role retains broad table privileges on `brains`, `brain_nodes`, `conversations`, `messages`, `mentors`, `experts` and other server-owned objects, consistent with the API-only model but requiring every server path to enforce identity/ownership.
- `save_brain_atomic(uuid,jsonb,jsonb)` is still executable by `service_role`; migration 0061 has not been applied.
- `advance_onboarding_v1(uuid,bigint,text,jsonb)` is still executable by `service_role`; migration 0059 has not been applied.
- `preview_reaction_state(uuid,text,text)` is still executable by `service_role`, and `tiered_post_votes` still grants service-role SELECT/INSERT/UPDATE. `toggle_weighted_reaction` exists but is not executable by service_role. This is an applied-migration immutability issue: migration 0024 is already recorded in staging, so later edits to the source 0024 file do not re-run there.
- The new mentorship lifecycle RPCs, receipt-backed onboarding RPC, membership-locked history/list RPCs and deterministic DM creation RPC are absent from staging. The current shared feature flags returned by the catalog are all false, including weighted voting and TSRG-related flags.

### Forward migration required for weighted vote cutover

Added `0063_reassert_weighted_vote_legacy_revocations.sql` after observing the stale staging grants. It conditionally revokes all execution privileges on known legacy preview/toggle/setter functions and all privileges on `tiered_post_votes` from PUBLIC, anon, authenticated and service_role, while preserving the table and all legacy rows. Added `api-server/src/routes/weighted-vote-upgrade-revocation.migration.test.ts`, which seeds a staging-like old function/table privilege state, applies 0063 in disposable PGlite, verifies the old paths are no longer executable/writable and verifies the legacy row remains intact.

Do not apply 0058–0063 until the staging backup/restore checkpoint, complete migration ordering, current object definitions and a rollback plan are independently reviewed. After any approved application, re-query effective grants/functions and verify the expected rows and feature gates before testing with isolated accounts. Do not enable weighted voting or TSRG as part of migration application.

### Supabase advisor observations

The staging security advisor reports 31 INFO-level `rls_enabled_no_policy` findings. These include server-only tables with RLS enabled and no client policies; the sampled browser roles have no direct table privileges, so this notice is not by itself evidence of public access. Still review table grants and service-role routes as a single authorization boundary. The performance advisor reports two unindexed foreign keys (`communities.created_by`, `habits.reviewer_id`) and 47 unused indexes. The unused-index findings are not actionable on low-traffic staging without production query telemetry. Health advisor returned no findings.

The connected application database project's migration-list and table-metadata calls timed out. Its migration ledger, effective grants, policies, function definitions and current data state therefore remain **unverified**. No production conclusion may be inferred from staging.


### Additional staging policy and trigger inventory

The sampled staging policies include owner-scoped profile updates; public-read/owner-write posts and comments; public-or-owner Brain reads with author-only Brain writes; participant-scoped conversation/message reads; and self-scoped onboarding reads/updates. The `conversation_participants` read policy uses `private.is_current_user_conversation_participant(text)`. Although some policies are declared for `public`, the sampled `anon` and `authenticated` roles have no direct table privileges on the inspected server-owned tables, and the API-only schema boundary remains the intended path.

The sampled non-internal triggers on the core tables are:
- `comments_count_sync` -> `update_post_comment_count()` (SECURITY DEFINER)
- `posts_tombstone_creation_receipt` -> `tombstone_deleted_post_v1()` (SECURITY DEFINER)
- timestamp-maintenance triggers on profiles, brains, experts, mentors and onboarding (SECURITY INVOKER)

No trigger was found on `reactions` or `tiered_post_votes` in this sampled inventory. This is not a complete inventory of every schema, extension, scheduled job, Edge Function or external service. The comment-count and tombstone trigger definitions still require code-level review before production sign-off.


### Application follow-graph incompatibility — historical evidence

The historical `LIVE_SCHEMA_SNAPSHOT.md` records the application database's `user_follows` as TEXT `follower_id` / `followee_id`, alongside a separate UUID `follows` table. This differs from staging, where `user_follows` has UUID `follower_id` / `following_id`. The current application database is hibernated and its present catalog could not be refreshed. Migration 0062 checks for UUID `follower_id` and `following_id` and aborts if either is missing or not UUID; therefore it must be expected to stop against the historical application schema. Do not cast Firebase subjects, rename columns, merge the two graphs or infer row correspondence. Resolve ownership, semantics, foreign keys, triggers and the source of truth with a separately reviewed forward migration before enabling follow writes or DM creation.


## 2026-12-06 — onboarding table privilege follow-up

The staging catalog's `public.onboarding` table still grants service_role SELECT, INSERT, UPDATE and DELETE, with per-column privileges on the onboarding state fields. The current API route reads through service_role SELECT and writes only through `start_onboarding_v1` and `advance_onboarding_v2` SECURITY DEFINER RPCs. A stale route or worker with direct table grants could bypass the expected-revision and operation-receipt protocol.

Added `0064_revoke_direct_onboarding_writes.sql`: it revokes all table and column privileges from PUBLIC, anon, authenticated and service_role, then grants SELECT to service_role only. The two server RPCs remain executable by service_role; their SECURITY DEFINER owner retains table write access. Added `api-server/src/routes/onboarding-write-revocation.migration.test.ts`, which seeds table-level and column-level grants, proves direct INSERT/UPDATE/DELETE fail under service_role, proves the RPCs still write successfully, and verifies the service-role read privilege remains.

Migration 0064 is source-only and has not been applied to staging or production. The exact-head PGlite test passed on `e89711d56a9ff69f1f10bfe0989e87b3e89b7d94`; do not apply it until the full staging migration set and recovery checkpoint are approved.

## 2026-12-07 — read-only staging re-verification and exact-head release gate

A second read-only verification was performed against `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) on 2026-12-07. Only aggregate row counts and catalog metadata/privileges were queried; no individual user rows, credentials, tokens, Storage objects or secrets were read. No schema, data, migration ledger, deployment or feature flag was changed.

### Verified staging baseline

- The project control plane reports `ACTIVE_HEALTHY`. The migration ledger contains 56 entries; its latest version is `20261205120600` (`message_history_keyset_index`). Release migrations `0058`–`0064` are absent.
- Aggregate counts are zero for `auth.users`, `profiles`, `user_identity_map`, posts, comments, conversations, messages, stories and communities. This staging project currently has no test identities or app data with which to exercise cross-account behavior.
- All 18 rows in `server_feature_flags` remain disabled (zero enabled flags).
- Effective sampled browser grants remain absent on the server-owned public tables. The `private` schema has no `USAGE` for `anon`; `authenticated` has `USAGE` and `EXECUTE` on `private.is_current_user_conversation_participant(text)`, as required by the existing conversation membership RLS policies. No grant change was made.

### Remaining pre-migration grants

The staging catalog still confirms the exact legacy privileges addressed by the unreleased migrations:

- `save_brain_atomic(uuid,jsonb,jsonb)` remains executable by `service_role` (migration 0061 not applied).
- `advance_onboarding_v1(uuid,bigint,text,jsonb)` remains executable by `service_role`, and `onboarding` retains direct service-role DML (0059 and 0064 not applied).
- `preview_reaction_state(uuid,text,text)` remains executable by `service_role`; `tiered_post_votes` retains service-role SELECT/INSERT/UPDATE/DELETE (0063 not applied).
- `conversations`, `conversation_participants` and `messages` still have direct service-role table privileges (0062 not applied).

The current release-branch API paths were checked against those proposed revocations: the messaging router uses the RPCs for conversation listing, deterministic DM creation, message history and message sending; the onboarding router uses service-role SELECT plus the start/advance RPCs; the mounted legacy post-reaction endpoint returns 503, while its old direct-write implementation is test-only and unmounted. This source review is not a substitute for post-migration integration tests against the actual deployed service.

### Advisor findings

- Security advisor: 31 INFO-level `rls_enabled_no_policy` findings. These include server-only tables intended to be reached through the API; sampled anon/authenticated direct table privileges are absent. Do not add broad client policies just to silence this notice. Review each table together with its grants and server writer paths. Remediation reference: https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy
- Performance advisor: two unindexed foreign keys, `communities.created_by` and `habits.reviewer_id`. These are low-severity performance improvements, not evidence of an authorization defect. Remediation reference: https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys
- The advisor reports 47 unused indexes. Do not drop them without representative production query telemetry.

### Production access and CI status

- The production project's control-plane descriptor reports `ACTIVE_HEALTHY`, but database migration-list and SQL catalog requests time out; a Supabase advisor request also returned a hibernation response. Its current migration ledger, grants, policies, triggers, follow-graph schema and recovery state remain unverified. Do not infer production compatibility from staging.
- Exact-head GitHub Actions run `47684192246` for commit `e1e0cd4975b245aa21b9909008852ccc2529485c` passed `Lint + Typecheck + Test + Audit + Build`, `Docker Build + Runtime Smoke Test`, and `Browser E2E (Chromium + Firefox + WebKit)`. `Deploy + Verify Staging` was skipped; this was not a live staging test or deployment.
- The PR remains draft and unmerged. Identity provisioning and live TSRG remain hard-disabled. Because staging has no Auth users or identity mappings, the required two-account and concurrent authorization tests have not been run.

No migration should be applied and no feature gate should be enabled until an approved staging backup/restore checkpoint, ordered migration review, isolated test identities, two-account/concurrent authorization tests, and post-migration grant verification are complete. Production remains unverified and is not approved for rollout.

## 2026-12-07 — fail-closed account-linking UX

Added a stable `IDENTITY_MAPPING_REQUIRED` response code to the shared mapped-identity middleware while preserving route-specific HTTP status behavior (401 for `/api/me` and 403 for the default protected-route middleware). Updated middleware and affected HTTP route tests to assert the machine-readable code.

The authenticated app shell now recognizes that code from the profile endpoint and displays a persistent accessible notice that Firebase sign-in succeeded but no verified Supabase data identity is linked. It states that dependent shared features remain unavailable, that no self-service linking/recovery flow is yet available, and that the app does not guess ownership or match by email. The notice clears on a successful mapped profile load, account switch or sign-out. It does not create mappings or weaken the server authorization checks.

A mocked AuthContext regression covers the notice and its removal when a different mapped account signs in. This is source/test coverage pending exact-head CI; it does not replace a real Firebase/Supabase two-account test. Staging still has zero Auth users and identity mappings, and secure account-linking/provisioning remains disabled. The release remains blocked.


## 2026-12-07 — staged migration application and post-apply verification

The seven forward-only release migrations `0058`–`0064` were reviewed and applied sequentially to `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) only.

Read-only preflight confirmed:
- `public.user_follows.follower_id` and `following_id` are both UUID, satisfying migration 0062's explicit guard.
- The mentors/experts, onboarding, conversations, conversation participants and messages relations/columns required by the migrations exist.
- There are no duplicate open mentor/mentee/expert pairs that would prevent migration 0058's partial unique index.
- The staging identity map has zero rows.

Post-apply SQL verification confirmed all seven migration ledger entries exist; the receipt tables are empty; the new server-only RPCs have `service_role` EXECUTE; the legacy Brain writer, onboarding-v1 writer and weighted-vote preview are no longer executable by `service_role`; direct service-role access to conversation/message tables and direct onboarding writes are revoked; onboarding SELECT remains available to the API; and direct service-role SELECT on the legacy tiered-vote table is revoked. The staging feature-flag table now has 19 entries, all disabled.

This is a meaningful staging schema/grant verification. It is **not** a real two-Firebase-account test, a concurrent HTTP/PostgREST test, or proof that the production project has the same schema. Do not merge this state into production through an unreviewed dashboard change or infer production compatibility.

## 2026-12-07 — production project plan and recovery constraints

The connected Supabase organization reports the Free plan. Supabase's current documentation states that daily automatic backups are for Pro, Team and Enterprise projects; Free projects should create regular off-site logical exports with `supabase db dump`. Storage object bytes are not included in database backups. PITR is a paid add-on for eligible paid plans/compute. Consequently, no automatic downloadable production backup or PITR guarantee is assumed here.

A production backup drill must export roles/schema/data, encrypt and retain the files off-site, back up Storage objects separately, preserve migration history/configuration, restore into a separate isolated project, and verify data counts, constraints, RLS, grants, triggers, functions and application behavior. This drill has **not** been performed. Production SQL/catalog requests timed out on 2026-12-07; production ledger/grants/follow graph remain unknown. No production migration or restore was attempted.

## 2026-12-07 — identity provisioning remains fail-closed

Source review confirms the middleware's `IDENTITY_PROVISIONING_RELEASE_APPROVED` constant remains false. The identity-provisioning implementation only links a server-created Supabase Auth shadow row with protected `app_metadata`; it does not match by email or cast Firebase UIDs to UUIDs. Staging has zero Firebase/Auth users and zero identity mappings. Without real Firebase accounts, a genuine two-account sign-up, switch, isolation and recovery test cannot be represented by synthetic SQL rows. Keep the gate false until those tests and the recovery process are independently approved.
