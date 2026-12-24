# Blocked work — proposals, not changes

These items cannot be _enabled_ inside the current project rules:

- `content-release-gates.ts` is frozen — no feature gate may be flipped.
- No DDL is applied to the primary database; `supabase/proposals/*` stays proposal-only.
- Nothing may claim a capability the deployment cannot enforce.

Each entry below states the exact change that would unblock it and the test that would prove it.
Until then the UI keeps saying the surface is unavailable, with the reason.

Companion document: `docs/REMAINING_WORK_PLAN.md` (inventory and decisions).

## Status summary (2026-12-17, third pass)

| Item                           | Proposal SQL                                                | Server code                                                                                                  | Tests                                                                                                         | Still blocked by                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| F. Topics → Circles in storage | `supabase/proposals/0030_topics_to_circles_storage_v1.sql`  | — (data only)                                                                                                | `topics-to-circles.migration.test.ts` (7, PGlite replay incl. rollback)                                       | applying the migration: phase 2 (dropping `topic_id`) needs a rehearsed restore                                                                   |
| L. Cross-device saved posts    | `supabase/proposals/0031_saved_posts_v1.sql`                | `api-server/src/routes/saved-posts.ts`                                                                       | `saved-posts.http.test.ts` (8) + `saved-posts.migration.test.ts` (7, PGlite replay)                           | applying the table + enabling the `saved_posts_v1` server flag; the client still shows the device-local list                                      |
| P. Moderation self-service     | `supabase/proposals/0029_owner_post_removal_v1.sql`         | `api-server/src/routes/post-removal.ts`                                                                      | `post-removal.http.test.ts` (9) + `post-removal.migration.test.ts` (8, PGlite replay)                         | the frozen `postModerationOperations` gate (route returns `FEATURE_DISABLED`)                                                                     |
| M. XP + leaderboard            | `supabase/proposals/0033_xp_ledger_and_leaderboard_v1.sql`  | `api-server/src/routes/xp.ts`                                                                                | `xp.http.test.ts` (10) + `xp.migration.test.ts` (8, PGlite replay)                                            | applying the ledger + enabling the `xp_ledger_v1` / `xp_leaderboard_v1` server flags                                                              |
| J. Phone verification          | `supabase/proposals/0034_phone_verification_v1.sql`         | `api-server/src/routes/phone-verification.ts`, `src/lib/sms.ts`                                              | `phone-verification.http.test.ts` (12) + `.migration.test.ts` (9, PGlite replay)                              | an SMS provider (`SMS_PROVIDER_URL`/`SMS_PROVIDER_TOKEN`) and `PHONE_HASH_SECRET`; until then the route answers 503 `SMS_PROVIDER_NOT_CONFIGURED` |
| I. Per-field audience          | `supabase/proposals/0035_profile_field_visibility_v1.sql`   | `api-server/src/routes/profile-fields.ts`                                                                    | `profile-fields.http.test.ts` (9) + `.migration.test.ts` (7, PGlite replay)                                   | a public profile API plus applying the visibility table; only `public`/`only_me` are offered because no friends graph exists                      |
| K. Circle notifications        | `supabase/proposals/0036_circle_notification_outbox_v1.sql` | `api-server/src/routes/circle-notifications.ts`, `src/lib/email.ts`, `src/lib/circle-notification-worker.ts` | `circle-notifications.http.test.ts` (5) + `.migration.test.ts` (8) + `circle-notification-worker.test.ts` (6) | an email provider (`EMAIL_PROVIDER_URL`/`EMAIL_PROVIDER_TOKEN`); the list reports `delivery: "unavailable"` and the worker claims nothing         |
| G/H. Shared Circles            | `supabase/proposals/0037_shared_circle_membership_v1.sql`   | — (gate-frozen; no route)                                                                                    | `shared-circles.migration.test.ts` (8, PGlite replay)                                                         | the frozen `sharedCircles` gate; membership, roles, charter and settings rules are written and proven on a disposable DB                          |
| N, O                           | not written                                                 | —                                                                                                            | —                                                                                                             | as described below — both need infrastructure or product decisions this deployment does not have                                                  |

Everything in the table is written, reviewed by tests, and inert until the owner approves: no gate was
flipped, no DDL was applied and `supabase/proposals/*` remains proposal-only. Every route in the table is
behind a server feature flag that is off, so each one currently answers `404 FEATURE_DISABLED` — or
`503` where the missing piece is a provider rather than a migration.

Two items in this document are still proposals only, and the reason is not effort:

- **N (live room)** needs a realtime SFU or provider SDK plus media and recording-consent handling. There
  is no such service in this deployment, and a UI that looks like a live room without one would be the
  exact kind of fiction this pass removed.
- **O (brain branch merge)** needs a product decision about merge semantics (last-writer-wins, node-level
  three-way merge, or author review) before storage can be specified. Writing the table first would lock
  in an answer nobody has chosen.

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
member cannot re-request; the owner cannot be demoted or demoted by a moderator.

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
`public` and `only_me`.

**Proposal (written):** `supabase/proposals/0035_profile_field_visibility_v1.sql` —
`profile_field_visibility_v1(owner_id, field, audience)` for the ten profile fields the client already
tracks, `set_profile_field_visibility_v1`, and `list_profile_field_visibility_v1(p_owner, p_viewer)`,
which omits `only_me` rows for anyone but the owner (the field is absent, not blanked, so a reader
cannot tell "hidden" from "empty").

**Server code (written):** `api-server/src/routes/profile-fields.ts` — `GET /api/profiles/:id/fields`
and `PATCH /api/profiles/me/fields/:field`, viewer/owner taken only from the verified uid, behind the
`profile_field_visibility_v1` server flag. Unknown fields and audiences are rejected rather than coerced.

**Acceptance test (written):** `profile-fields.http.test.ts` (9) asserts the viewer is never taken from
the query string and unknown audiences are refused; `profile-fields.migration.test.ts` (7) asserts a
second account cannot read an `only_me` field, an anonymous reader sees only `public`, updates do not
duplicate rows, and owners stay isolated.

**Still needs:** a public profile API and the applied table. A `friends` audience needs the graph from G.

## J. Phone verification

**Why blocked:** no SMS provider is integrated, and a "verified" badge without one is a lie.

**Proposal (written):** `supabase/proposals/0034_phone_verification_v1.sql` — requests store only
HMAC digests, codes are single-use, expire in ten minutes, lock after five wrong guesses, and only the
newest request is usable; `verified_phones_v1` keeps one number per owner.

**Server code (written):** `api-server/src/lib/sms.ts` (normalisation, HMAC digests, six-digit codes and
a provider adapter that returns null when unconfigured) and
`api-server/src/routes/phone-verification.ts` (`POST /api/phone/verification/request`,
`POST /api/phone/verification/confirm`). With no provider the request endpoint answers
`503 SMS_PROVIDER_NOT_CONFIGURED` **before** creating a row, so no orphan code is ever issued; the code
never appears in a response.

**Acceptance test (written):** `phone-verification.http.test.ts` (12) and
`phone-verification.migration.test.ts` (9): correct code verifies, replay cannot verify again, wrong codes
lock the request, expired codes fail, owner isolation, and no client grants.

**Still needs:** `SMS_PROVIDER_URL` + `SMS_PROVIDER_TOKEN` + `PHONE_HASH_SECRET` in the deployment, and the
applied tables.

## K. Circle notification delivery

**Why blocked:** no push or email transport exists, so anything that claimed to "send" would be lying.

**Proposal (written):** `supabase/proposals/0036_circle_notification_outbox_v1.sql` — an outbox with a
per-owner dedupe key, `claim_circle_notifications_v1` using `FOR UPDATE SKIP LOCKED`, and
`complete_circle_notification_v1` with exponential backoff and a five-attempt ceiling that records the
last error instead of dropping it.

**Server code (written):** `api-server/src/lib/email.ts` (provider adapter, null when unconfigured),
`api-server/src/lib/circle-notification-worker.ts` (`deliverCircleNotifications`, which claims nothing
without a transport and never counts an unrecorded outcome as sent) and
`api-server/src/routes/circle-notifications.ts` (`GET /api/notifications/circle`, which reports
`delivery: "unavailable"` and the reason while the provider is missing).

**Acceptance test (written):** `circle-notifications.http.test.ts` (5), `.migration.test.ts` (8 — dedupe,
single winner per claim, backoff, five-attempt failure, reader list hides failed rows) and
`circle-notification-worker.test.ts` (6).

**Still needs:** `EMAIL_PROVIDER_URL` + `EMAIL_PROVIDER_TOKEN`, the applied outbox, and a scheduled
invocation of the worker; per-Circle preferences moving from device storage is a follow-on once delivery
is real.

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

**Proposal (written):** `supabase/proposals/0033_xp_ledger_and_leaderboard_v1.sql` — an append-only
`xp_ledger_v1`, server-owned amounts in `xp_action_values_v1`, `award_xp_v1` (unique
`(owner_id, idempotency_key)`, replay returns `replayed: true`), and `leaderboard_v1(window, limit)` with
a deterministic tie-break (`score DESC, first_award_at ASC, owner_id ASC`).

**Server code (written):** `api-server/src/routes/xp.ts` — `POST /api/xp/events` (zod `.strict()`, so any
client `amount` is a 400) and `GET /api/xp/leaderboard?window=daily|weekly|all_time`, behind the
`xp_ledger_v1` / `xp_leaderboard_v1` server flags.

**Acceptance test (written):** `xp.http.test.ts` (10) proves a client-supplied amount cannot be
accepted, flag-off is 404, and malformed ranking rows are dropped; `xp.migration.test.ts` (8) proves
replay cannot double-award, the ranking equals the ledger sum, ties break deterministically, windowing
drops old awards, and no client grants exist.

## N. Full-screen live room

**Why blocked:** requires a realtime service, media permissions, recording consent and access
control. Existing rooms are local-only.

**Proposal:** WebRTC SFU or a provider SDK, a presence channel keyed by Circle, and a consent gate
before any recording.

**Acceptance test:** two accounts join and see each other; a non-member is rejected at the channel;
recording cannot start without every participant's consent flag.

## O. Brain branches: atomic fork and review/merge

**Why blocked (the server half):** fork storage is local and does not establish author authority over a
shared Brain, and a multi-account merge needs server-side conflict detection plus a decision about what
merge means across accounts (last-writer-wins, node-level three-way, or author review). Specifying that
storage before the decision would encode an answer nobody has chosen.

**Delivered (the device-local half):** atomic fork already existed; fork, compare and merge now exist
together:

- `lib/brain-branch-merge.ts` — a three-way merge over node graphs. Fork lineage (`forked_from_node_id`)
  maps branch nodes to the nodes they came from, edges are normalised through that lineage so an
  untouched fork fingerprints identically to its origin, and the fork's baseline fingerprints decide who
  changed what. A node both sides changed is a conflict; so is an id collision, an answer pointing at a
  node that is not in the result, or a starting question that does not survive. Deletions are not merged:
  a node missing from a branch cannot be told apart from one main gained after the fork, so main-only
  nodes are always kept.
- `lib/db.ts` — `forkLocalBrainBranch` now records `baseline_node_fingerprints`, and
  `mergeLocalBrainBranch` performs read, merge and write in **one IndexedDB transaction**: any conflict
  leaves the store byte-for-byte unchanged. Nodes the branch added are copied under fresh ids so one node
  id never belongs to two branches. `compareLocalBrainBranches` is the read-only review.
- `BranchManagerSidebar` — the previously disabled “Compare” and “Merge (owner review required)” items are
  now one real “Review & merge into main” flow: the dialog shows what would change, merges on request, and
  lists every conflict with the statement that nothing was written.

**Acceptance test (written):** `lib/brain-branch-merge.test.ts` (17) covers fast-forward, edits, additions,
dual edits, missing baselines, edge remapping, dangling edges, lost roots, id collisions, explicit
strategy validation and squash/rebase behavior;
`lib/db.brain-branch-merge.test.ts` (9) asserts on the stored rows after each case, including that a
conflict writes nothing, that a fork records its baseline, and that strategy conflicts roll back content,
source cleanup and PR recording together.

**Still blocked:** merging branches across accounts, and any review/approval by someone who is not the
Brain's owner. Both need the shared-Brain authority model from items G/H and a merge policy decision.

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
