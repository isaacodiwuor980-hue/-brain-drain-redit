# Supabase primary/staging schema drift audit — 17 December 2026

## Scope and safety

This is a read-only metadata comparison of the connected primary project (`reemwkxwtchqsjjmtjuh`) and staging project (`gscuwaoyipuujkbvdefr`), plus a comparison of recorded migration versions with migration files on `main`.

Inspected metadata included public relation names, columns, data types, defaults/nullability, constraints, indexes, RLS state and policies, role table grants, non-internal triggers, public/private function signatures, function security/search-path settings and source hashes, extensions, migration ledgers, and server feature-flag rows. No user content, post bodies, comment bodies, credentials, or private row values were queried.

**No SQL write, schema mutation, migration application/repair, data mutation, feature-flag change, API source-gate change, environment-variable change, or deployment was performed.**

## Executive finding

Primary and staging are materially divergent databases, not two copies of one migration state. Staging is not a safe schema template to copy wholesale into primary.

The Supabase table inventory returned **52 public tables on primary and 73 on staging**. A broader catalog comparison that also counted views/other public relation types returned 53 and 74 relations respectively. Across the relation catalog:

- 49 relation names are shared.
- 4 relations exist only on primary: `app_admins`, `follows`, `personality_tests`, and `reports`.
- 25 relations exist only on staging: `covote_edge`, `daily_stake_budget`, `mentorship_operations`, `onboarding_operations`, `otp_requests`, `personality_progress`, `personality_results`, `post_accuracy_label`, `post_creation_receipts`, `post_flag_state`, `post_moderation_state`, `post_velocity_hourly`, `ring_identity`, `tiered_post_votes`, `topic_authority_grants`, `tsrg_domain_evidence_events`, `tsrg_feed_snapshot_items`, `tsrg_feed_snapshots`, `tsrg_jobs`, `user_blocks`, `user_cluster`, `user_cohort_fingerprint`, `user_tag_authority`, `weighted_vote_operations`, and `weighted_vote_revisions`.
- **31 of the 49 shared relations differ** in at least one of their columns, constraints, indexes, RLS policies, triggers, or grants. Index differences were present on 27 shared relations; policies differed on 26; triggers differed on 13; grants differed on 6. RLS enabled/force flags themselves did not differ for the shared relations in this comparison, but matching RLS flags do not imply matching authorization.

## High-impact application differences

| Object | Primary | Staging | Consequence |
|---|---|---|---|
| `posts` | No `visibility` or `community_id`; includes `title` and `search_vector` | Has `visibility` and `community_id`; does not have the same column set | Audience/Circle-aware post RPCs and feed predicates cannot be assumed to work on primary. |
| `reactions` | No `tier` or `reaction_tier_source` | Both columns and tier/provenance constraints exist | The current weighted reaction read/write contract is incompatible with primary. |
| `communities` | Legacy `is_private` model and older columns | `privacy`, `is_active`, charter, language, location and other newer columns | Community API assumptions and authorization predicates differ. |
| `community_members` | No `membership_status`; includes legacy role check and membership-count trigger | Has `membership_status`; different policies/indexes and no matching trigger | Membership lifecycle and authorization semantics are not interchangeable. |
| `comments` | `updated_at`, `source_links`, `is_deleted` | `edited_at`, `deleted_at`, `is_pinned` | Comment edit/delete/pin paths may address columns not present in primary. |
| `user_follows` | `follower_id` and text `followee_id`; no matching UUID foreign keys | UUID `follower_id` and UUID `following_id`, with auth foreign keys | The Following feed source expects the staging-style `following_id` contract; primary's same-named table is incompatible. |
| Moderation/block/snapshot/evidence objects | `post_flag_state`, `post_moderation_state`, `user_blocks`, TSRG snapshot tables, and evidence events absent | Present | Required feed privacy and TSRG structures are not available on primary. |
| Vote operation receipts | `weighted_vote_revisions` and `weighted_vote_operations` absent | Present with post-only constraints | The idempotent weighted-vote RPC path cannot be assumed to exist on primary. |

Additional differences span `brain_nodes`, `brains`, `habits`, `mentors`, `onboarding`, `profiles`, `skills`, `topics`, and many application tables' policies, indexes and triggers.

## Function and extension drift

The public/private catalog contained **60 functions on primary and 81 on staging**. There were 37 common signatures, 23 primary-only functions, and 44 staging-only functions. Six shared function definitions or security/search-path configurations differed:

- `public.handle_new_user()`
- `public.leave_community_v1(...)`
- `public.queue_unpublished_story_media_delete_v1(...)`
- `public.touch_updated_at()`
- `public.transfer_community_stewardship_v1(...)`
- `public.update_post_comment_count()`

Among important staging-only functions are `private.can_view_post_v1`, `public.get_tsrg_feed_candidates_v1`, `public.create_tsrg_feed_snapshot_v1`, `public.find_tsrg_feed_snapshot_v1`, `public.read_tsrg_feed_snapshot_page_v1`, `public.cleanup_expired_tsrg_feed_snapshots_v1`, and the newer weighted-reaction RPCs. Their existence in staging does not establish that they are ready or authorized for primary.

Extensions differ too: primary has `pg_trgm` (1.6), while staging has `vector` (0.8.2); staging does not list `pg_trgm`. `supabase_vault` is 0.3.1 on primary and 0.3.2 on staging. This can affect dependent indexes and functions.

## Migration ledger versus repository files

The live ledgers are different in both size and history:

- Primary: **37 recorded migrations**, latest `20261215143459 consolidate_primary_rls_policy_overlaps_v1`.
- Staging: **83 recorded migrations**, latest `20261215135240 post_only_authorized_weighted_votes_v1`.

Several logical migration names in staging do not have the same version as the current migration filename on `main`:

| Current repository file | Staging ledger entry |
|---|---|
| `20261213170000_private_by_default_tsrg_snapshots_v1.sql` | `20261215134827 private_by_default_tsrg_snapshots_v1` |
| `20261214124000_tsrg_snapshot_request_lookup_v1.sql` | `20261215134838 tsrg_snapshot_request_lookup_v1` |
| `20261215120000_post_only_authorized_weighted_votes_v1.sql` | `20261215135240 post_only_authorized_weighted_votes_v1` |

The ledger exposes version and name, not the exact SQL bytes historically executed. Matching names with different versions do not prove the applied SQL is byte-for-byte equal to the current repository file. Supabase CLI can treat the current file versions as unapplied. Do not replay, rename, repair or mark migrations applied until the actual SQL/object provenance has been reconciled.

The PR #106 migration `20261216150000_tsrg_default_coordination_state.sql` is recorded on **neither** project. It creates `post_flag_state`, its service-role-only access, an insert trigger and an idempotent backfill. It does **not** supply the missing audience, block, moderation, snapshot, evidence, weighted-vote, or community-member schema.

The larger private-by-default foundation migration includes a data behavior change: it sets existing `posts.visibility` values to `private` and seeds existing posts as `pending` moderation. That is not a neutral schema catch-up and needs a separately reviewed impact plan, including current post authorship, legacy writers, moderation decisions, restore/forward-fix path, and client/API rollout order.

## Feature gates

The `server_feature_flags` table structure is present on both projects. A direct read-only query found **27 flag rows on each project and every value is false**. Keep them false. The shared-post feed and live-TSRG source-level release interlocks also remain false in the application source reviewed for this audit.

## Decision and required next work

**No migration is approved by this audit. No migration should be applied to either project solely to make table counts or names match.** Do not copy staging schema wholesale, manually alter the dashboard, repair migration history by guessing, or enable source/database gates.

The next task is a separate authorization/data-path audit. It must trace every relevant Express route and service-role query/RPC to its actor identity and ownership checks; inspect table/column grants, RLS expressions, function owners, `SECURITY DEFINER`, fixed `search_path`, EXECUTE ACLs and triggers; and map each expected private/public/Circle/block/moderation access outcome to an executable test. The migration plan must follow those invariants, not precede them.

Only after that audit should a primary-compatible forward migration set be designed and rehearsed against an isolated primary restore. Staging remains a reference environment, not the source of truth for primary.
