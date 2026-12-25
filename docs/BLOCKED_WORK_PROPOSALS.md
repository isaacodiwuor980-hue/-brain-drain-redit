# Blocked work — proposals, not changes

These items cannot be _enabled_ inside the current project rules:

- `content-release-gates.ts` is frozen — no feature gate may be flipped.
- No DDL is applied to the primary database; `supabase/proposals/*` stays proposal-only.
- Nothing may claim a capability the deployment cannot enforce.

Each entry below states the exact change that would unblock it and the test that would prove it.
Until then the UI keeps saying the surface is unavailable, with the reason.

Companion document: `docs/REMAINING_WORK_PLAN.md` (inventory and decisions).

## Status summary (consolidated across branch passes)

| Item                           | Proposal SQL                                                               | Server code                                                                                                  | Tests                                                                                                         | Still blocked by                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| F. Topics → Circles in storage | `supabase/proposals/0030_topics_to_circles_storage_v1.sql`                 | — (data only)                                                                                                | `topics-to-circles.migration.test.ts` (7, PGlite replay incl. rollback)                                       | applying the migration: phase 2 (dropping `topic_id`) needs a rehearsed restore                                                                   |
| L. Cross-device saved posts    | `supabase/proposals/0031_saved_posts_v1.sql`                               | `api-server/src/routes/saved-posts.ts` (hardened with `requireMappedIdentity` + `authorizePostAccess`)       | `saved-posts.http.test.ts` (10) + `saved-posts.migration.test.ts` (7, PGlite replay)                          | applying the table + enabling `savedPosts`/`saved_posts_v1` gate; client still shows device-local list                                            |
| P. Moderation self-service     | `supabase/proposals/0029_owner_post_removal_v1.sql`                        | `api-server/src/routes/post-removal.ts`                                                                      | `post-removal.http.test.ts` (9) + `post-removal.migration.test.ts` (8, PGlite replay)                        | the frozen `postModerationOperations` gate (route returns `FEATURE_DISABLED`)                                                                     |
| M. XP + leaderboard            | `supabase/proposals/0033_xp_ledger_and_leaderboard_v1.sql` / `0044_*`      | `api-server/src/routes/xp.ts`                                                                                | `xp.http.test.ts` (10) + `xp.migration.test.ts` (8) + `blocked-proposals-i-o.migration.test.ts`               | applying the ledger + enabling `xpLedger`/`xpLeaderboard` server flags (public leaderboard remains policy-disabled)                                |
| J. Phone verification          | `supabase/proposals/0034_phone_verification_v1.sql` / `0042_*`             | `api-server/src/routes/phone-verification.ts`, `src/lib/sms.ts`                                              | `phone-verification.http.test.ts` (12) + `.migration.test.ts` (9) + `blocked-proposals-i-o.migration.test.ts` | an SMS provider (`SMS_PROVIDER_URL`/`SMS_PROVIDER_TOKEN`) and `PHONE_HASH_SECRET`; until then the route answers 503 `SMS_PROVIDER_NOT_CONFIGURED` |
| I. Per-field audience          | `supabase/proposals/0035_profile_field_visibility_v1.sql` / `0041_*`       | `api-server/src/routes/profile-fields.ts`, `api-server/src/routes/post-field-audience.ts`                    | `profile-fields.*` + `post-field-audience.http.test.ts` + `blocked-proposals-i-o.migration.test.ts`           | applying migrations + opening frozen `sharedPosts`/`profileFieldVisibility` gates                                                                 |
| K. Circle notifications        | `supabase/proposals/0036_circle_notification_outbox_v1.sql` / `0043_*`     | `api-server/src/routes/circle-notifications.ts`, `src/lib/email.ts`, `src/lib/circle-notification-worker.ts` | `circle-notifications.http.test.ts` + `.migration.test.ts` + `circle-notification-worker.test.ts`            | an email provider (`EMAIL_PROVIDER_URL`/`EMAIL_PROVIDER_TOKEN`) + `sharedCircles`/`circleNotifications` gates                                     |
| G/H. Shared Circles            | `supabase/proposals/0037_shared_circle_membership_v1.sql` + `0036`–`0040`  | `communities.ts`, `circle-*.ts`                                                                              | `shared-circles.migration.test.ts` (8) + `circle-*.migration.test.ts` + `circle-parity.*.test.ts`             | provenance reconciliation, backup/restore, two-account E2E, and explicit gate release (`sharedCircles`)                                           |
| N. Full-screen live room       | `supabase/proposals/0045_live_room_presence_consent_v1.sql`                | `api-server/src/routes/live-rooms.ts`                                                                        | `blocked-proposals-i-o.migration.test.ts` (7) + `live-rooms.http.test.ts` (2)                                 | WebRTC SFU + presence/recording provider integration + `sharedCircles`/`liveRooms` gates                                                          |
| O. Brain branches merge/CAS    | `supabase/proposals/0046_brain_branches_cas_merge_v1.sql`                  | `api-server/src/routes/brain-collaboration.ts` (`/brains/:id/branches`)                                      | `lib/brain-branch-merge.test.ts` + `lib/db.brain-branch-merge.test.ts` + `blocked-proposals-i-o.migration.test.ts` | device-local 3-way merge delivered; server cross-account merge requires applying `0046` + opening `brainCollaboration` gate                        |
| Q. Bilateral user blocks       | `supabase/proposals/0047_user_blocks_api_v1.sql`                           | `api-server/src/routes/blocks.ts`, `lib/api/blocks.ts`                                                       | `blocks.http.test.ts` (3) + `blocks.migration.test.ts` (3) + `lib/api/blocks.test.ts` (1)                     | applying migration + opening frozen `userBlocks` gate                                                                                             |
| R. Account export & erasure    | `supabase/proposals/0048_account_export_and_erasure_v1.sql`                | `api-server/src/routes/account-lifecycle.ts`                                                                 | `account-lifecycle.http.test.ts` (3) + `account-lifecycle.migration.test.ts` (2)                              | applying migration + opening frozen `accountLifecycle` gate                                                                                       |

Everything in the table is written, reviewed by tests, and inert until the owner approves: no gate was
flipped, no DDL was applied and `supabase/proposals/*` remains proposal-only. Every gated route remains
disabled by default behind `CONTENT_RELEASE_GATES` / `CIRCLE_RELEASE_GATES` and server feature flags.

## F. Topics → Circles in storage

**Why blocked:** dropping `posts.topicId` / `topics` rows is a primary-database migration with a
rollback path that has not been rehearsed.

**Proposal (written):** `supabase/proposals/0030_topics_to_circles_storage_v1.sql` adds
`posts.community_id` (nullable, FK to `communities`, `ON DELETE SET NULL`), backfills only rows whose
reviewed `topic_circle_map_v1` entry points at a Circle that exists, writes every still-unattributed
topic with its post count into `topic_circle_unmapped_v1` (nothing is silently dropped), and ships
`restore_topic_storage_v1()` for phase 1. It deliberately does not drop `topic_id`; phase 2 must wait
for a rehearsed restore.

**Acceptance test (written):** `api-server/src/routes/topics-to-circles.migration.test.ts` replays it
on PGlite and asserts mapped-only attribution, the unmapped report, idempotent re-runs, refusal to use
a Circle that does not exist, a complete rollback that keeps the data, and that the rollback refuses
to run once `topic_id` is gone.

## G. Shared Circles: join, roles, charter, review queue

**Proposal (written):** `supabase/proposals/0037_shared_circle_membership_v1.sql` — `circle_members_v1`
(one owner per Circle, `pending|active|removed|rejected`), `circle_charters_v1`, `circle_settings_v1`,
plus `create_shared_circle_v1`, `request_circle_join_v1`, `decide_circle_join_v1`, `set_circle_role_v1`
and `circle_overview_v1`. Joining is a request a moderator decides; requests are idempotent; a removed
member cannot re-request; the owner cannot be demoted by a moderator.

**Acceptance test (written):** `shared-circles.migration.test.ts` — 8 tests on a PGlite replay: single
owner, pending → approved, non-moderator denied, owner-only role changes, invite-only refusal, unknown
Circle → `P0002`, and no client grants.

**Why blocked:** `sharedCircles` is hard-frozen; the membership table (`public.community_members`) is
server-owned and no write path is enabled.

**Proposal:** turn on the gate plus the already-written endpoints, then add a join-request review
queue (new table + RLS), a charter field, and a role-transition audit trail.

**Acceptance test:** two-account integration test (Express + PGlite) proving: join request → steward
approve → member can post/see content → role change is audited → removal revokes read access on the
next request.

## H. Circle settings on a shared Circle

**Proposal (written):** the same file as G — `update_circle_charter_v1` and `update_circle_settings_v1`
restricted to active owners and moderators, with charter length limits and a closed set for
`join_policy` / `post_policy`.

**Acceptance test (written):** covered by `shared-circles.migration.test.ts` (`restricts charter and
settings edits to owners and moderators`, `honours the invite-only policy`).

**Why blocked:** the PATCH endpoint and client exist and are tested (`communities.settings.http.test.ts`)
but the shared gate is frozen, so writes are local-only.

**Proposal:** flip the gate for the settings endpoint only, after G lands.

**Acceptance test:** PATCH from a steward succeeds and is visible to a second account; PATCH from a
non-steward returns 403; the local-only notice disappears only when the server confirms the write.

## I. Per-field audience enforcement

**Why blocked:** there is no followers/friends graph with an authoritative membership list, so a
`friends` audience would be decoration. The two audiences the product can enforce truthfully are
`public` and `only_me` (plus `circle_members` behind `0041` and `sharedPosts`).

**Proposal (written):** `supabase/proposals/0035_profile_field_visibility_v1.sql` (`profile_field_visibility_v1`)
and `supabase/proposals/0041_per_field_post_audience_v1.sql` (`can_view_post_field_v1` with active Circle
membership + bilateral user-block enforcement).

**Server code (written):** `api-server/src/routes/profile-fields.ts` (`GET /api/profiles/:id/fields`,
`PATCH /api/profiles/me/fields/:field`) and `api-server/src/routes/post-field-audience.ts` (`PUT /api/posts/:id/field-audience`),
viewer/owner taken only from the verified uid, behind frozen flags (`profileFieldVisibility` / `sharedPosts`).

**Acceptance test (written):** `profile-fields.http.test.ts` (9) + `profile-fields.migration.test.ts` (7)
+ `post-field-audience.http.test.ts` (2) + `blocked-proposals-i-o.migration.test.ts` (7).

**Still needs:** applying the tables and opening the frozen gates. A `friends` audience needs the graph from G.

## J. Phone verification

**Why blocked:** no SMS provider is integrated, and a "verified" badge without one is a lie.

**Proposal (written):** `supabase/proposals/0034_phone_verification_v1.sql` and
`supabase/proposals/0042_phone_verification_v1.sql` — requests store only HMAC digests, codes are
single-use, expire in ten minutes, lock after five wrong guesses, and only the newest request is usable;
`verified_phones_v1` keeps one number per owner.

**Server code (written):** `api-server/src/lib/sms.ts` and
`api-server/src/routes/phone-verification.ts` (`POST /api/phone/verification/request`,
`POST /api/phone/verification/confirm`). With no provider the request endpoint answers
`503 SMS_PROVIDER_NOT_CONFIGURED` **before** creating a row.

**Acceptance test (written):** `phone-verification.http.test.ts` (12),
`phone-verification.migration.test.ts` (9), and `blocked-proposals-i-o.migration.test.ts` (7).

**Still needs:** `SMS_PROVIDER_URL` + `SMS_PROVIDER_TOKEN` + `PHONE_HASH_SECRET` in the deployment, and the
applied tables.

## K. Circle notification delivery

**Why blocked:** no push or email transport exists, so anything that claimed to "send" would be lying.

**Proposal (written):** `supabase/proposals/0036_circle_notification_outbox_v1.sql` +
`supabase/proposals/0043_circle_notification_outbox_v1.sql`.

**Server code (written):** `api-server/src/lib/email.ts`,
`api-server/src/lib/circle-notification-worker.ts`, and
`api-server/src/routes/circle-notifications.ts` (`GET /api/notifications/circle`,
`PUT /api/communities/:id/notifications/preferences`).

**Acceptance test (written):** `circle-notifications.http.test.ts`, `.migration.test.ts`,
`circle-notification-worker.test.ts` (6), and `blocked-proposals-i-o.migration.test.ts` (7).

**Still needs:** `EMAIL_PROVIDER_URL` + `EMAIL_PROVIDER_TOKEN`, the applied outbox, opening the gates, and
a scheduled invocation of the worker.

## L. Cross-device saved posts

**Why blocked:** saves are device-local; no bookmark table or column exists on the primary.

**Proposal (written):** `supabase/proposals/0031_saved_posts_v1.sql` — `saved_posts_v1(owner_id,
post_id, saved_at)` with RLS and all grants revoked, plus `set_saved_post_v1` / `list_saved_posts_v1`
as SECURITY DEFINER functions so the REST surface cannot reach the table even with a service key.

**Server code (written):** `api-server/src/routes/saved-posts.ts` — `GET /api/saved-posts` and
`POST /api/saved-posts/:postId`, owner taken only from the verified session, behind the
`saved_posts_v1` server feature flag.

**Acceptance test (written):** `saved-posts.http.test.ts` (flag closed, client-supplied owner ignored,
malformed rows dropped, unconfirmed write refused) and `saved-posts.migration.test.ts` (owner
isolation, idempotent save/unsave, ordering, hard limit, cascade on post delete, no client grants).

## M. Server-authoritative points, streaks, badges, leaderboards

**Why blocked:** today the client computes XP locally and no service can rank real people. The
fabricated seed that used to fill this space was deleted (see `CHANGELOG`).

**Proposal (written):** `supabase/proposals/0033_xp_ledger_and_leaderboard_v1.sql` and
`supabase/proposals/0044_server_xp_streaks_leaderboard_v1.sql`.

**Server code (written):** `api-server/src/routes/xp.ts` — `POST /api/xp/events` and
`GET /api/xp/leaderboard?window=daily|weekly|all_time`, behind the `xpLedger` / `xp_ledger_v1` /
`xp_leaderboard_v1` flags.

**Acceptance test (written):** `xp.http.test.ts` (10), `xp.migration.test.ts` (8), and
`blocked-proposals-i-o.migration.test.ts`.

## N. Full-screen live room

**Why blocked:** requires a realtime service, media permissions, recording consent and access
control. Existing rooms are local-only (`"Local Session Room (no realtime server)"`).

**Proposal (written):** `supabase/proposals/0045_live_room_presence_consent_v1.sql` and
`api-server/src/routes/live-rooms.ts` (community-bound live-room join, recording consent, and
recent-auth recording start), still requiring a WebRTC SFU/provider SDK and active `sharedCircles` /
`liveRooms` gates before live operation.

**Acceptance test (written):** `blocked-proposals-i-o.migration.test.ts` (7) and
`live-rooms.http.test.ts` (2).

## O. Brain branches: atomic fork and review/merge

**Why blocked (the server half):** merging branches across accounts and multi-account review require
server-side conflict detection and active `brainCollaboration` release approval (`0046` proposal SQL).

**Delivered (the device-local half):** atomic fork, compare and merge now exist together (`lib/brain-branch-merge.ts`,
`idb.forkLocalBrainBranch`, `idb.mergeLocalBrainBranch`, `idb.compareLocalBrainBranches`, and
"Review & merge into main" in `BranchManagerSidebar`).

**Proposal & server contract (written):** `supabase/proposals/0046_brain_branches_cas_merge_v1.sql` and
`api-server/src/routes/brain-collaboration.ts` behind frozen `brainCollaboration`.

**Acceptance test (written):** `lib/brain-branch-merge.test.ts`, `lib/db.brain-branch-merge.test.ts`, and
`blocked-proposals-i-o.migration.test.ts`.

**Still blocked:** merging branches across accounts, and any review/approval by someone who is not the
Brain's owner, until `0046` is applied and `brainCollaboration` is released.

## P. Moderation self-service ("Manage your content")

**Why blocked:** removal/hide operations are gate-frozen moderation actions.

**Proposal (written):** `supabase/proposals/0029_owner_post_removal_v1.sql` — `post_self_removals`
audit table (separate from moderator decisions) and `remove_own_post_v1`, which locks the post, checks
`posts.user_id = author`, refuses to act on an already-removed post, and is idempotent per
(author, request id).

**Server code (written):** `api-server/src/routes/post-removal.ts` — `POST /api/posts/:id/remove`,
behind the frozen `postModerationOperations` gate (currently `FEATURE_DISABLED`), mapping ownership
failures to a flat 403 so ownership cannot be probed.

**Acceptance test (written):** `post-removal.http.test.ts` (closed by default, validation, replay →
200, unconfirmed write → 503) and `post-removal.migration.test.ts` (author-only, deleted accounts
refused, idempotent replay, already-removed → 23514, cascade, no client grants).
