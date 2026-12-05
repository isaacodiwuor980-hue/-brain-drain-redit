# Release branch update — 5 December 2026

> **Current, verified status.** This section supersedes conflicting "not inspected/no migrations applied" statements in the historical preliminary review below. Earlier sections remain for traceability and describe the state at the time they were written; do not use them as the current staging snapshot.

## Current Supabase state

The staging project `gscuwaoyipuujkbvdefr` was inspected directly. Its migration ledger contains the release migrations **0029–0038**:

| Migration | Applied staging version | Purpose |
| --- | --- | --- |
| 0029 | `20261204144611` | Revoke browser grants from server-owned scoring/analytics tables |
| 0030 | `20261204144724` | Fix conversation participant self-join, membership checks and recursive RLS |
| 0031 | `20261204145221` | Restrict profile reads to approved public columns |
| 0032 | `20261204145444` | Make public-schema access API-only |
| 0033 | `20261204145827` | Move the conversation SECURITY DEFINER helper to the private schema |
| 0034 | `20261204150205` | Create server-only Stories tables and private media bucket |
| 0035 | `20261204151050` | Optimize message-membership RLS init-plan evaluation |
| 0036 | `20261205073232` | Seed the shared-messaging release gate disabled |
| 0037 | `20261205073931` | Create private habits storage and service-only persistence RPCs |
| 0038 | `20261205074334` | Add Circle metadata, membership workflow and server-only RPCs |
| 0039 | `20261205080213` | Add durable, server-timestamped public post creation receipts and deletion tombstones |
| 0040 | `20261205080442` | Serialize concurrent post-create retries per post ID with a transaction-scoped advisory lock |
| 0041 | `20261205081318` | Add revision-checked onboarding state transitions and idempotent start |
| 0042 | `20261205084556` | Reject missing or malformed onboarding JSON using NULL-safe validation |
| 0043 | `20261205085045` | Commit onboarding display name and bio to profiles in the same transaction |
| 0044 | `20261205090344` | Generate collision-resistant fallback profile usernames on Auth user creation |
| 0045 | `20261205090501` | Preserve 120 bits of UUID entropy in generated usernames within 32 characters |
| 0046 | `20261205091013` | Atomically delete expired Stories while enqueueing a durable media cleanup outbox |
| 0047 | `20261205091040` | Enforce one active expert application per user (staging ledger name remains `0046_expert_application_uniqueness`; repository prefix was advanced to keep the migration sequence unique) |

## Pending forward migrations on PR #18 — not applied to staging or production

The following SQL files are present on the release branch after the observed staging ledger through 0047. They were **not executed** during this continuation and must be reviewed against the live migration ledger before any apply:

| Branch migration | Purpose |
| --- | --- |
| `0048_story_owner_delete_cleanup_outbox.sql` | Route owner-initiated Story deletion through the durable media cleanup outbox; validates all owner-scoped media paths before deleting metadata. |
| `0049_fix_story_owner_delete_media_path_regex.sql` | Corrects the owner-delete media path regular expression. |
| `0051_auth_profile_username_collision_fallback.sql` | Prevents a duplicate user-supplied username from aborting Firebase-linked Supabase Auth profile creation; falls back to a UUID-derived username. |
| `0052_story_upload_registry_and_cleanup_leases.sql` | Registers uploads before Storage writes, discovers abandoned/unattached uploads after the configured age, and leases cleanup jobs using claim tokens. |
| `0053_atomic_story_publication_consumes_uploads.sql` | Publishes Story metadata and consumes every referenced upload registry row in one transaction, serializing against the orphan sweeper. |

There is intentionally no branch migration numbered `0050`: two un-applied files had collided on that version and were separated into unique versions. The current branch sequence is unique and numerically ordered. **Do not mark these five migrations as staging-applied merely because CI passes.**


The staging `server_feature_flags` query returned all relevant flags disabled: `shared_stories_v1`, `shared_messaging_v1`, `shared_habits_v1`, `shared_communities_v1`, `shared_posts_v1`, `shared_comments_v1`, `weighted_votes_v2`, `following_feed_v1`, `tsrg_live_v1`, and the TS(R)G phase flags.

The staging privilege check returned **false** for `anon` and `authenticated` table SELECT on `stories`, `messages`, `habits`, `communities`, and `community_members`; it returned **true** for `service_role`. The browser client must continue to use the same-origin API, not direct Supabase table access.

No production SQL or flags were changed. Production project metadata reports healthy, but a reliable production migration-ledger/privilege inspection was not completed. Do not apply or merge migrations to production based only on the project metadata response.

## Implemented on the current release branch

- **Identity foundation:** Firebase remains the authentication provider. API handlers resolve the verified Firebase subject to a separate Supabase UUID. The restricted provisioning RPC was inspected and exercised in a rollback-only staging transaction: two distinct synthetic shadow Auth users mapped to distinct subjects; retry returned the existing mapping; conflicting pre-existing mappings and duplicate shadow candidates were rejected. The staging identity map is still empty after rollback, so real Firebase token/account provisioning has not been proven with two Firebase accounts. Auth-created profile usernames now use a 120-bit UUID-derived fallback capped at 32 characters.
- **Stories:** feature-gated server endpoints already exist; the current branch now has a client API and hook integration for shared reads, uploads, creation and view tracking. Uploads validate media signatures and use the private `stories-media` bucket. The UI defaults to local mode while the feature flag is false.
- **Messages:** feature-gated API/client integration supports text-only direct conversations. Creation is limited to existing follower relationships; history and writes re-check server-side membership; message IDs support idempotent replay. Unread counts, delivery receipts, group invitations, blocking/muting/reporting, attachments and realtime delivery are not complete.
- **Habits:** staging now has a private account-owned schema, service-only save/delete RPCs, and an owner-scoped list API. The client syncs private records offline-first when enabled. Rollback-only DB tests cover valid/invalid date values, private create/update and cross-owner delete denial. Public review/publishing has no real moderation workflow and remains disabled.
- **Onboarding:** a versioned server state machine uses expected revisions and strict transitions; NULL-safe JSON checks reject missing profile/interests fields. Profile display name and bio are written to `profiles` atomically with step completion. Rollback-only staging SQL tests cover valid steps, invalid payloads, revision preservation and profile commit. The client restores saved profile/interests scratch and reconciles an uncertain response before allowing another write.
- **Circles:** staging now has creator/steward ownership, public/restricted join behavior, pending requests, approval, leave, role assignment, stewardship transfer and charter RPCs. The API returns public usernames rather than exposing Supabase UUIDs. Rollback-only staging DB tests cover join modes, approval, role assignment, stewardship transfer, charter update, unauthorized operations and member counts. The current hook and steward UI call these endpoints when enabled. Private-circle invitation flow and pagination remain incomplete.
- **Posts:** shared post publishing is now separately gated by `SUPABASE_SHARED_POSTS_ENABLED` and `shared_posts_v1`, both false. The create route uses mapped Firebase identity, ignores the client timestamp, fingerprints the normalized payload on the server, and calls a server-only idempotent RPC. Receipts and delete tombstones prevent duplicate IDs, conflicting retries and resurrection of deleted posts; migration 0040 serializes concurrent retries. Media and Brain attachments are rejected while their secure upload/authorization paths are not enabled. The composer keeps drafts local when the release gate is off.
- **TSRG:** weighted agreement uses Mouth=0, Lunch=1/3, House=2/3, Life=1. The live feed ranker is a bounded candidate-window heuristic, not an independent truth oracle or a proven Sybil/brigading-resistant global ranker. It does not provide globally stable ranked pagination.
- **Story retention/publication:** `POST /api/internal/stories/cleanup` requires the server-only `STORY_CLEANUP_SECRET` header `x-story-cleanup-secret`. Applied migration 0046 atomically deletes expired Story metadata and enqueues media paths into a service-only outbox. Pending migrations 0048/0049 add the same outbox protection to owner deletion; 0052 adds upload registration, orphan discovery and claim-token cleanup leases; 0053 makes Story publication and registry consumption atomic, serializing it against the orphan sweeper. The endpoint enqueues expired Stories and old unattached uploads, claims bounded work with a lease, and completes/fails jobs using the matching claim token. Storage failure receives exponential backoff. The HTTP suite covers authorization, both enqueue paths, lease completion/failure and invalid paths; migration-chain tests cover publish/replay and the cleanup-wins race. These newer migrations have not been applied to staging or production. No external scheduler is configured, so automated retention is not operationally complete.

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

All remote features above remain disabled until staging integration tests run using two real, separate Firebase-authenticated accounts and verify their Supabase identity mappings, ownership boundaries, and end-to-end behavior. Do not infer deployment readiness from unit tests or mocked route tests.

The current CI run must be checked against the latest PR head; previous passing results do not attest to later commits. The CI browser suite currently builds a local-only app and therefore does not verify the remote Supabase features.

## Remaining blockers before production

1. **Firebase/Supabase identity lifecycle:** provision and recover two real Firebase test identities, verify mapping uniqueness, shadow-user repair and fail-closed behavior. Test account deletion and identity-map cleanup.
2. **Production database validation:** inspect the actual production migration ledger, grants, RLS, bucket configuration, backups/PITR and restore procedure through an approved read-only/controlled process before rollout. Production is unchanged.
3. **Posts/comments/votes:** post creation now has mapped ownership, durable receipts, server timestamps and concurrent retry serialization. Comment lifecycle and weighted-vote RPCs have passed rollback-only staging transaction tests, but real two-account HTTP/API tests and complete production-path integration remain outstanding. These flags remain false.
4. **Feed/TSRG:** implement global aggregate/materialization or a carefully bounded product contract for ranking, stable cursors, anti-abuse controls, cohort/ring handling, moderation inputs and freshness. Test adversarial bursts, duplicate identities, cold starts and pagination. Do not claim current heuristic proves factual truth.
5. **Messaging safety and lifecycle:** implement block/mute/report consent controls, invitations or group rules, per-recipient unread/read state, realtime/polling limits and message retention/export/delete. Current API is text-only and direct messages require an existing follow relationship.
6. **Stories retention:** review and apply pending migrations 0048/0049/0051/0052/0053 in the correct environment after confirming its ledger; configure an external scheduler to call the cleanup endpoint; and exercise upload/publish/delete races plus partial Storage/DB failures through deployed HTTP integration. The base 0046 outbox was rollback-only staging-tested; the new owner-delete, upload registry, lease and atomic-publication migrations have not been applied to staging or production.
7. **Circles:** implement private invitation flow, complete member pagination, pending-request and steward-transfer edge cases, and run multi-account authorization tests. The current private-circle creation path is intentionally rejected.
8. **Habits moderation:** build a real reviewer assignment/audit flow before enabling `in_review` or publishing. Personal completion logs and private habits are supported separately; no client-supplied reviewer identity may be trusted.
9. **Account lifecycle:** implement user export, delete/deactivation, retention, storage cleanup, consent and audit trails consistently across Supabase tables, Storage and Firebase Auth.
10. **Operational readiness:** verify secrets, production rate limits, cross-instance Redis behavior, monitoring/alerts, backup restore, rollback steps, and external scheduler configuration.

**Release decision:** PR #18 remains a draft. Do not mark ready, merge, deploy, or turn on feature gates until the latest full CI passes and the above identity/integration/production controls are evidenced. The live CI E2E suite currently exercises local-only mode, not the remote features described above.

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
| `vote-state-v2.ts` | Versioned post/comment vote API uses mapped identity, own-state RPCs, revisions and idempotency keys | Weighted vote env/DB/client gates off; actual grants, visibility and recent-auth policy require review |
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

Static inspection of this release branch confirms mapped Supabase UUID ownership on the main protected API paths:

- `posts.ts` uses mapped identity for idempotent post creation; the legacy direct reaction route returns 503.
- `comments.ts`, `topics.ts`, `discover.ts`, `experts.ts`, `onboarding.ts`, `mentors.ts`, `recall.ts`, `brains.ts`, and `vote-state-v2.ts` use the trusted mapping resolver or mapped-identity guard for protected reads/writes.
- `skills.ts` resolves mapped UUID ownership; migration 0014 defines the author column. Publishing/reviewer claims remain unavailable until reviewer authority is verified.
- `habits.ts` uses mapped identity and private service-only RPCs; migration 0037 defines the server-only table. Verify live schema/ACL parity before enabling its feature.
- `communities.ts` uses mapped identity and server-owned membership RPCs; private-circle invitation remains unimplemented.
- `stories.ts` uses mapped identity on feature-gated writes and has upload/list/create/view/delete routes. The client still stores Stories locally and does not consume the shared APIs.
- Public feed reads remain anonymous-capable. Personalized/following feed and live TSRG require explicit deployment and database gates.

The identity resolver can create a protected Supabase Auth shadow user on first verified Firebase login, but only when `SUPABASE_IDENTITY_PROVISIONING_ENABLED=true`; it defaults to false. Unit tests cover its main branches. The staging inspection recorded zero identity-map rows at that point. There is still no completed deployed test with two independent Firebase accounts, including partial-provision recovery, profile bootstrap and proof that one account cannot access another's Supabase-owned rows.

### Remaining release blockers

1. **Real identity provisioning and account ownership.** Configure the Firebase Admin/API environment safely, verify real Firebase ID-token validation, first-login shadow-user creation, duplicate-create recovery, profile bootstrap, mapping uniqueness and two-account ownership boundaries. Keep the provisioning flag false until this test passes.
2. **Posts, comments and weighted votes.** Post creation and comment lifecycle endpoints use mapped identity and server RPCs. The versioned weighted-vote API and post/comment UI hooks are implemented, with revision checks, idempotency IDs and remove-then-select semantics. The legacy direct reaction route remains unavailable. All shared-post/comment/vote gates remain off pending real-account tests of create/edit/delete/restore, concurrent writes, cross-device reconciliation, visibility/target authorization and live database ACLs. The v2 weighted-vote route currently does not enforce a five-minute recent-auth check; decide and implement an explicit session-freshness policy before activation.
3. **TSRG semantics and pagination.** The scale is Mouth 0.00, Lunch 0.33, House 0.67, Life 1.00. The live server ranker scores one bounded chronological candidate page, not a globally materialized feed; its cursor remains chronological. It is a ranking heuristic, not a truth detector or proven anti-Sybil system. Do not enable until stable page semantics, aggregate completeness, load behavior, brigading, identity rings, block/mute/moderation and independent-user tests pass.
4. **Stories client and retention.** The server APIs exist, but `hooks/use-stories.ts` and `StoriesBar.tsx` still use IndexedDB and local data URLs, so shared/cross-device Stories are not delivered. Pending forward migrations 0048/0049/0051/0052/0053 add owner-delete cleanup, regex repair, Auth username fallback, upload registry/claim-token leases and atomic publish-vs-orphan-sweep serialization. These five migrations are pending and must be reconciled against the live migration ledger before apply. Configure and test an external cleanup scheduler and deployed Storage failure/retry behavior. Keep the shared-Stories gate off.
5. **Cloud messaging.** Message UI remains local-only. Conversation membership/message RLS groundwork is hardened in staging, but no cloud conversation/create/invite/send/list API or cross-device UI exists. Do not advertise delivered messages.
6. **Circles.** Core public/restricted create/join/leave/member-approval/role-transfer RPCs and routes exist. Private invitation flows, member pagination beyond the current bounded page and full steward/curator edge-case tests remain incomplete. Keep the Circle gate off.
7. **Habits moderation.** Private habit storage and private save/delete RPCs are defined by migration 0037. A trusted reviewer assignment/audit workflow is not implemented. Do not allow `in_review` or `published` transitions until server-authorized reviewer assignment and audit trails exist.
8. **Account lifecycle and privacy.** Export, deletion, retention and erasure across Firebase Auth, Supabase profiles/posts/media/reactions/comments, analytics, logs, caches and backups remain unimplemented or unverified.
9. **Production parity and recovery.** The production project `reemwkxwtchqsjjmtjuh` could not be inspected because prior SQL/advisor requests timed out or reported it hibernated. Verify the production migration ledger, schema, grants, RLS, bucket rules and function ACLs; complete backup/PITR and restore rehearsal before any production rollout.
10. **Operational readiness.** Verify server secrets, deployed environment variables, proxy/IP rate limits, cross-instance Redis behavior, logs/metrics/alerts, scheduler reliability, restore/rollback procedures and incident response.
11. **Latest release verification.** Commit `4b978aa` passed the complete CI suite (lint/typecheck/tests/audit/build, Chromium/Firefox/WebKit E2E and Docker smoke). The current head `47f1a41` has passed the core lint/typecheck/test/audit/build job; its browser E2E and Docker jobs are still running at the time of this note. Recheck the latest PR run before considering the branch validated. Staging feature gates remain off.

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


### Stories API integration status correction and media validation

The release branch contains and mounts `api-server/src/routes/stories.ts`, with feature-gated media upload/delete, list, create, view tracking and owner-only deletion. Protected writes use the mapped Supabase UUID. The upload endpoint validates file signatures for JPEG, PNG, WebP, GIF, MP4, WebM and PDF rather than trusting the caller's `Content-Type`; `stories-media-validation.test.ts` covers valid signatures, spoofed MIME and truncated payloads.

The remaining client gap is unchanged: `hooks/use-stories.ts` still reads/writes IndexedDB only, and `feed/StoriesBar.tsx` stores attachments as local data URLs and presents Stories as device-only. It does not yet upload media through the API or merge shared Stories from other users. The server environment flag and database flag remain off.

The release branch now includes pending forward migrations 0048, 0049, 0051, 0052 and 0053. They add owner-delete cleanup outbox handling, the corrected owner-path regex, Auth-profile username collision fallback, upload registry/orphan cleanup leases, and an atomic Story-publication RPC that consumes registered uploads in the same transaction. Migration 0053 serializes publication against the orphan sweeper so cleanup cannot queue media for a Story that is being committed. Cleanup HTTP tests cover scheduler-secret validation, enqueue/claim/complete/fail claim-token behavior and invalid paths; migration-chain tests cover version uniqueness, media-path constraints, atomic publication/replay and the cleanup-wins race.

These five forward migrations are **not recorded as staging-applied in the handoff ledger** and have not been applied to production. Verify the live migration ledger before applying them; never infer application from branch presence or CI. No external scheduler is configured, so automated expiry/orphan retention is not operationally complete. Keep `shared_stories_v1=false` until client/API integration, migration application, scheduler operation, signed-URL/storage failure handling and real cross-device tests are complete.

### Message RLS init-plan optimization (0035)

The Supabase performance advisor reported that the message INSERT policy evaluated `auth.uid()` and the current-membership helper for each candidate row. Migration `0035_optimize_message_membership_rls_initplan` was applied to staging as version `20261204151050` and committed in this branch. Its policy uses scalar subqueries around both functions so PostgreSQL can evaluate them as statement init plans. A repeat performance-advisor scan no longer reported `auth_rls_initplan`; only unused-index INFO notices remained. Those index notices are not actionable on a staging database with near-zero application traffic and should be revisited against real production query telemetry rather than dropping potentially useful indexes prematurely.

Commit 4b978aa later completed the full repository CI suite, including migration-chain tests, browser E2E and Docker smoke. A subsequent weighted-vote recovery change is on commit 47f1a41; its core checks passed while browser E2E and Docker verification were still running at the time of this handoff update.


### Migration-chain repair after CI replay

The first clean migration-chain run exposed a second defect in the original Stories migration beyond the missing regular-expression terminator: a duplicated tail fragment of `mark_story_view_v1` had remained after the final GRANT statement. Staging had been initialized from the corrected one-off SQL statement, so only a fresh full repository replay detected this. The duplicate trailing SQL was removed from `0034_shared_stories_and_private_media.sql`. The repository migration now has one complete function body and one final GRANT statement. The full CI run on 4b978aa passed clean-database and additive-reapply migration-chain tests; the later weighted-vote recovery patch on 47f1a41 is being revalidated separately.
