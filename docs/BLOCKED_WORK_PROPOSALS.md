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
| L. Cross-device saved posts    | `supabase/proposals/0031_saved_posts_v1.sql`               | `api-server/src/routes/saved-posts.ts`  | `saved-posts.http.test.ts` (8) + `saved-posts.migration.test.ts` (7, PGlite replay)   | applying the table + enabling the `saved_posts_v1` server flag; the client still shows the device-local list |
| P. Moderation self-service     | `supabase/proposals/0029_owner_post_removal_v1.sql`        | `api-server/src/routes/post-removal.ts` | `post-removal.http.test.ts` (9) + `post-removal.migration.test.ts` (8, PGlite replay) | the frozen `postModerationOperations` gate (route returns `FEATURE_DISABLED`)                                |
| G, H, I, J, K, M, N, O         | not yet written                                            | —                                       | —                                                                                     | as described below                                                                                           |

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


## Q. Brain collaboration foreign-key indexes (staging performance finding)

**Observed 2026-12-21:** Supabase's staging performance advisor reports 24 unindexed foreign keys: 22 across Brain collaboration tables and `brain_sync_state`, plus `post_moderation_state.decided_by` and `tsrg_domain_evidence_events.verified_by`. A read-only catalog query confirmed the exact child columns and that no valid leading-column index currently covers them. Existing PK/unique indexes were excluded where they already cover the FK column.

**Proposal (written):** `supabase/proposals/0032_brain_collaboration_fk_indexes_v1.sql` adds all 24 currently observed missing B-tree indexes. It skips absent tables/columns and any FK column already covered by a valid leading-column index, so it is safe to replay against the reviewed schema. It does not alter data, constraints, RLS or grants.

**Acceptance test (written):** `lib/brain-collaboration-fk-indexes.migration.test.ts` applies the proposal twice to a synthetic schema and asserts that exactly 24 indexes exist. The proposal is not applied to staging or primary until the schema-reconciliation and backup/restore gates are approved.


### Staging security-advisor interpretation (2026-12-21)

The same staging advisor snapshot reports 17 `rls_enabled_no_policy` findings at INFO level. A read-only catalog/grant query confirmed that none of those 17 tables grants privileges to `anon` or `authenticated`. The tables are either service-role-only or have no service-role table grants and are intended to be accessed through narrowly granted SECURITY DEFINER RPCs. Do not add blanket RLS policies: that would widen access and defeat the API-only model. Preserve the current no-browser-grants posture and verify RPC EXECUTE grants as part of the connected acceptance pass.

The only staging security WARNING is `auth_leaked_password_protection`: compromised-password protection is disabled. This is an Auth Dashboard setting, and the connected Supabase tools expose no supported in-chat action to change it. It remains a manual security task before release; enable it in Supabase Auth settings and verify signup/password-update behavior.
