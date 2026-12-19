# Blocked work — proposals, not changes

These items cannot be completed inside the current project rules:

- `content-release-gates.ts` is frozen — no feature gate may be flipped.
- No DDL is applied to the primary database; `supabase/proposals/*` stays proposal-only.
- Nothing may claim a capability the deployment cannot enforce.

Each entry below states the exact change that would unblock it and the test that would prove it.
Until then the UI keeps saying the surface is unavailable, with the reason.

Companion document: `docs/REMAINING_WORK_PLAN.md` (inventory and decisions).

## F. Topics → Circles in storage

**Why blocked:** dropping `posts.topicId` / `topics` rows is a primary-database migration with a
rollback path that has not been rehearsed.

**Proposal:** a `supabase/proposals/` migration that (1) backfills `community_id` for every post
whose `topic_id` maps to a Circle, (2) keeps `topic_id` as a generated/internal column for one
release, (3) drops it only after a read-only audit shows no consumer. Client-side today: navigation,
search, composer and post attribution already use Circles; `topicId: "general"` remains internal
metadata only.

**Acceptance test:** a PGlite replay of the proposal over a fixture set (posts with legacy topic ids,
nulls and orphan ids) asserting every post ends with a valid Circle or an explicit "no Circle", and a
boolean `restore()` that returns the pre-migration snapshot byte-for-byte.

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

**Proposal:** `saved_posts(owner, post_id, saved_at)` with RLS, plus a merge rule (server wins on
conflict, device list uploads once).

**Acceptance test:** save on device A, sign in on device B, item appears; unsave on B removes it on A
after sync; another account never sees the row.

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

**Proposal:** an owner-scoped delete/hide endpoint with an audit entry, separate from moderator powers.

**Acceptance test:** an author can remove their own post and its comments disappear from every read
path; attempting the same on another account's post returns 403 and writes an audit row.
