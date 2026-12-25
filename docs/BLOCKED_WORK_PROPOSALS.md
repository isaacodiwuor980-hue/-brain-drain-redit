# Blocked work — proposals, not changes

These items cannot be _enabled_ inside the current project rules:

- `content-release-gates.ts` is frozen — no feature gate may be flipped.
- No DDL is applied to the primary database; `supabase/proposals/*` stays proposal-only.
- Nothing may claim a capability the deployment cannot enforce.

Each entry below states the exact change that would unblock it and the test that would prove it.
Until then the UI keeps saying the surface is unavailable, with the reason.

Companion document: `docs/REMAINING_WORK_PLAN.md` (inventory and decisions).

## Status summary (2026-12-17, second pass)

| Item                           | Proposal SQL                                               | Server code                             | Tests                                                                                 | Still blocked by                                                                                             |
| ------------------------------ | ---------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| F. Topics → Circles in storage | `supabase/proposals/0030_topics_to_circles_storage_v1.sql` | — (data only)                           | `topics-to-circles.migration.test.ts` (7, PGlite replay incl. rollback)               | applying the migration: phase 2 (dropping `topic_id`) needs a rehearsed restore                              |
| I. Per-field audience enforcement | `supabase/proposals/0041_per_field_post_audience_v1.sql` (`following_id` fixed) | `api-server/src/routes/post-field-audience.ts` (`PUT /api/posts/:id/field-audience`) | `blocked-proposals-i-o.migration.test.ts` (7) + `post-field-audience.http.test.ts` (2) | applying migration + opening frozen `sharedPosts` gate |
| J. Phone verification | `supabase/proposals/0042_phone_verification_v1.sql` | — (provider adapter pending; `phoneVerification: false`) | `lib/proposals/blocked-proposals-i-o.migration.test.ts` (PGlite replay) | integrating SMS provider + server OTP delivery |
| K. Circle notification delivery | `supabase/proposals/0043_circle_notification_outbox_v1.sql` | `api-server/src/routes/circle-notifications.ts` (`PUT /api/communities/:id/notifications/preferences`) | `blocked-proposals-i-o.migration.test.ts` (7) + `circle-notifications.http.test.ts` (2) | push/email transport integration + outbox worker + `sharedCircles`/`circleNotifications` gates |
| L. Cross-device saved posts    | `supabase/proposals/0031_saved_posts_v1.sql`               | `api-server/src/routes/saved-posts.ts` (hardened with `requireMappedIdentity` + `authorizePostAccess`) | `saved-posts.http.test.ts` (10) + `saved-posts.migration.test.ts` (7, PGlite replay)   | applying the table + enabling `savedPosts` gate; client still shows device-local list |
| M. Server XP & leaderboard | `supabase/proposals/0044_server_xp_streaks_leaderboard_v1.sql` | — (XP RPC contract only) | `lib/proposals/blocked-proposals-i-o.migration.test.ts` (PGlite replay) | release decision (public leaderboard remains policy-disabled) |
| N. Full-screen live room | `supabase/proposals/0045_live_room_presence_consent_v1.sql` | `api-server/src/routes/live-rooms.ts` (join, consent, recent-auth recording start) | `blocked-proposals-i-o.migration.test.ts` (7) + `live-rooms.http.test.ts` (2) | WebRTC SFU + presence/recording provider integration + `sharedCircles`/`liveRooms` gates |
| O. Brain branches merge/CAS | `supabase/proposals/0046_brain_branches_cas_merge_v1.sql` | `api-server/src/routes/brain-collaboration.ts` (`/brains/:id/branches`) | `lib/proposals/blocked-proposals-i-o.migration.test.ts` (PGlite replay) | applying migration + opening `brainCollaboration` gate |
| P. Moderation self-service     | `supabase/proposals/0029_owner_post_removal_v1.sql`        | `api-server/src/routes/post-removal.ts` | `post-removal.http.test.ts` (9) + `post-removal.migration.test.ts` (8, PGlite replay) | the frozen `postModerationOperations` gate (route returns `FEATURE_DISABLED`)                                |
| Q. Bilateral user blocks       | `supabase/proposals/0047_user_blocks_api_v1.sql`           | `api-server/src/routes/blocks.ts`, `lib/api/blocks.ts` | `blocks.http.test.ts` (3) + `blocks.migration.test.ts` (3) + `lib/api/blocks.test.ts` (1) | applying migration + opening frozen `userBlocks` gate                                                        |
| R. Account export & erasure    | `supabase/proposals/0048_account_export_and_erasure_v1.sql` | `api-server/src/routes/account-lifecycle.ts` | `account-lifecycle.http.test.ts` (3) + `account-lifecycle.migration.test.ts` (2) | applying migration + opening frozen `accountLifecycle` gate                                                  |
| G, H                           | extended via `0036`–`0040` Circle parity proposals         | `communities.ts`, `circle-*.ts`         | `circle-*.migration.test.ts`, `circle-parity.*.test.ts`                               | provenance reconciliation, backup/restore, two-account E2E, and explicit gate release                        |

Everything in the table is written, reviewed by tests, and inert until the owner approves: no gate was
flipped, no DDL was applied and `supabase/proposals/*` remains proposal-only.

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

**Why blocked:** `sharedCircles` is hard-frozen; the membership table (`public.community_members`) is
server-owned and no write path is enabled.

**Proposal:** turn on the gate plus the already-written endpoints, then add a join-request review
queue (new table + RLS), a charter field, and a role-transition audit trail.

**Acceptance test:** two-account integration test (Express + PGlite) proving: join request → steward
approve → member can post/see content → role change is audited → removal revokes read access on the
next request.

## H. Circle settings on a shared Circle

**Why blocked:** the PATCH endpoint and client exist and are tested (`communities.settings.http.test.ts`)
but the shared gate is frozen, so writes are local-only.

**Proposal:** flip the gate for the settings endpoint only, after G lands.

**Acceptance test:** PATCH from a steward succeeds and is visible to a second account; PATCH from a
non-steward returns 403; the local-only notice disappears only when the server confirms the write.

## I. Per-field audience enforcement

**Why blocked:** there is no followers/friends graph with server-enforced visibility, so any per-field
audience choice would be decoration.

**Proposal:** server-side `post_audience` with RLS predicates, plus a relationship table populated by
the existing follow RPC.

**Acceptance test:** for every audience value, a second account either can or cannot fetch the record
through the API — asserted from the API, not the UI.

## J. Phone verification

**Why blocked:** no SMS provider is integrated, and a "verified" badge without one is a lie.

**Proposal:** provider adapter + OTP table with attempt limits; number stored unverified until the
provider confirms.

**Acceptance test:** correct code verifies and is single-use; wrong code exhausts attempts and locks;
expired code fails; the profile only shows "verified" after a provider-confirmed success.

## K. Circle notification delivery

**Why blocked:** no push or email transport exists.

**Proposal:** outbox table + a worker that drains it to the chosen transport, with per-Circle
preferences moving from device-local storage to the account.

**Acceptance test:** a check-in by member B produces exactly one delivered notification for member A
with A's stored level, and none for a muted Circle.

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

**Proposal:** `xp_events` becomes append-only server-side with an idempotency key per action, and a
`leaderboard` view ranks by summed XP. The client renders only what the view returns.

**Acceptance test:** replaying the same action twice cannot double-award; a tampered client payload
cannot raise a score; the ranking equals a SQL recomputation for the same window.

## N. Full-screen live room

**Why blocked:** requires a realtime service, media permissions, recording consent and access
control. Existing rooms are local-only.

**Proposal:** WebRTC SFU or a provider SDK, a presence channel keyed by Circle, and a consent gate
before any recording.

**Acceptance test:** two accounts join and see each other; a non-member is rejected at the channel;
recording cannot start without every participant's consent flag.

## O. Brain branches: atomic fork and review/merge

**Why blocked:** fork storage is local and does not establish author authority; merge needs
server-side conflict detection.

**Proposal:** server-side branch rows with a CAS revision (the pattern already proven by
`brain_sync_*` in `supabase/proposals/`), plus a merge endpoint returning per-node conflicts.

**Acceptance test:** concurrent edits from two accounts produce a deterministic conflict list; a merge
from a non-author is rejected; the resulting graph has no orphan or duplicated root.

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
