# Connected Supabase Schema Reconciliation — 21 December 2026

## Status

**BLOCKED — no migration is approved for application.** This document records a read-only catalog comparison of the two connected PostgreSQL 17.12 projects:

- `BRAIN DRAIN REDIT` / `reemwkxwtchqsjjmtjuh` (called **Project A** below)
- `BRAIN-DRAIN-STAGING` / `gscuwaoyipuujkbvdefr` (called **Project B** below)

The comparison used the Supabase `list_tables` catalog output for the `public` schema with verbose column metadata. It did not read application row contents, modify either project, apply migrations, or enable flags.

## High-level difference

| Catalog measure | Project A | Project B |
|---|---:|---:|
| Public tables | 52 | 73 |
| Public Auth users | 2 | 0 |
| Applied migration-ledger records | 37 | 83 |
| Server feature flags | 27 (0 enabled) | 27 (0 enabled) |

- 25 public tables appear only in Project B.
- 4 public tables appear only in Project A.
- 15 shared tables have column/type/default/check/comment differences.
- The migration-ledger count difference is not a safe migration plan. It must not be treated as a queue to apply 46 migrations.

## Tables present only in Project B

`otp_requests`, `personality_results`, `user_tag_authority`, `user_cluster`, `post_velocity_hourly`, `covote_edge`, `ring_identity`, `post_flag_state`, `post_accuracy_label`, `user_cohort_fingerprint`, `daily_stake_budget`, `tsrg_jobs`, `topic_authority_grants`, `tiered_post_votes`, `personality_progress`, `weighted_vote_revisions`, `weighted_vote_operations`, `post_creation_receipts`, `mentorship_operations`, `onboarding_operations`, `user_blocks`, `post_moderation_state`, `tsrg_domain_evidence_events`, `tsrg_feed_snapshots`, and `tsrg_feed_snapshot_items`.

## Tables present only in Project A

`app_admins`, `reports`, `follows`, and `personality_tests`.

## Shared-table incompatibilities requiring explicit migration design

- **profiles:** Project A has `search_vector`, `is_expert`, and `expert_id`; Project B instead has `salt`, `phone_hash`, and `email_hash`.
- **posts:** Project A has `updated_at`, `search_vector`, and `title`; Project B has `visibility` and `community_id`.
- **comments:** Project A has `updated_at`, `source_links`, and `is_deleted`; Project B has `edited_at`, `deleted_at`, and `is_pinned`.
- **reactions:** Project B adds `tier` and `reaction_tier_source`; the allowed `target_type` values differ. Project A allows post/comment/check-in/brain; Project B allows only post/comment.
- **communities:** Project A has `is_private`; Project B has `privacy`, `category`, `language`, `location`, `allow_mature`, `cover_image`, `charter_mission`, `charter_scope`, and `is_active`. The `tags` check also differs.
- **community_members:** Project A has the legacy role set owner/admin/moderator/member; Project B uses a contributor default and a separate `membership_status` column. Do not conflate Circle membership roles with the planned admin capability model.
- **skills:** `reviewer_id` is UUID in Project A and text in Project B; Project B has an `embedding` column. `fts` generation, `author_id` constraints and `version` defaults differ.
- **habits:** Project A has `fts`; Project B has several validation checks. Most importantly, `completion_log` is JSONB in Project A but text[] in Project B. This is a hard type incompatibility, not a cosmetic drift.
- **user_follows:** Project A uses text `follower_id` and `followee_id`; Project B uses UUID `follower_id` and `following_id`. This affects identity and relationship semantics.
- **brains:** Project A has `search_vector` and `tags` not present in Project B.
- **brain_nodes:** Project A has `updated_at` not present in Project B.
- **topics:** Project A has `search_vector` not present in Project B.
- **onboarding** and **mentors:** Project B has a `revision` field not present in Project A.
- **experts:** credential JSONB comment metadata differs; review the actual constraint/consumer contract before any normalization.

## Required reconciliation sequence

1. Freeze connected writes and keep all shared-content/TSRG/weighted-vote flags off.
2. Export and checksum a primary-derived backup of database, Auth users/configuration, and Storage object bytes; restore into an isolated disposable project and verify row counts, object hashes, constraints, RLS, grants, and RPC behavior.
3. Identify the authoritative project and the canonical schema from the current Arena branch and migration history. Do not infer authority from project labels or migration counts.
4. Build a table-by-table, column-by-column migration map for the 25/4 table asymmetry and 15 shared-table differences. Explicitly design conversions for `habits.completion_log`, `skills.reviewer_id`, `user_follows`, `community_members`, `posts`, and `reactions`; preserve IDs, ownership, privacy, and audit history.
5. Inventory every public RPC signature, function body fingerprint, SECURITY DEFINER/search_path setting, owner, execute grant, trigger, index, sequence, enum/domain, bucket, and Storage policy on both projects. The table-list comparison alone is not a complete schema diff.
6. Reconcile migration-ledger entries to repository migration files by semantics and resulting catalog state. Do not replay historical migrations or bulk-apply missing timestamps.
7. Apply the reviewed forward-only migration plan to an isolated clone first; test rollback/recovery, data preservation, concurrent writers, RLS, and signed-JWT two-account access.
8. Only after acceptance, schedule the same reviewed migration on the intended staging/primary sequence with a verified backup and explicit release owner.

## Explicitly prohibited while this gate is open

- Do not bulk-apply migrations to either connected project.
- Do not convert columns in place without a lossless backfill and compatibility window.
- Do not delete or rename either project's identity, follow, community, or moderation data based on table names alone.
- Do not enable any feature flag or expose a new RPC to browser roles.
- Do not treat CI/PGlite success as proof of live PostgREST, Auth, Storage, or production data safety.

## Acceptance evidence still missing

- Complete catalog export including functions, grants, policies, triggers, indexes, types, and Storage.
- Primary-derived isolated backup/restore covering database, Auth, and Storage bytes.
- Approved canonical schema and deterministic migration mapping for every difference above.
- Real signed-JWT/PostgREST two-account tests on an isolated restored environment.
- Auth leaked-password protection enabled and rechecked by the project security advisor.
- API host, Redis, CORS, and live feature-gate acceptance.

**Release remains NOT PRODUCTION-READY.** This catalog comparison found material incompatibilities that must be resolved before production migration or feature activation.


## Additional catalog and Storage differences

A second read-only SQL catalog pass returned these counts:

| Catalog measure | Project A | Project B |
|---|---:|---:|
| Public functions | 58 | 77 |
| Public policies | 87 | 50 |
| Public non-internal triggers | 27 | 17 |
| Public indexes | 169 | 197 |
| Public enum/domain types | 0 | 0 |
| Storage policies | 0 | 4 |

Both projects expose the same two bucket definitions in the catalog: public `profile-media` (2 MiB, JPEG/PNG/WebP) and private `stories-media` (10 MiB, JPEG/PNG/WebP/GIF/MP4/WebM/PDF). However, Project A returned no Storage policies, while Project B returned four `authenticated` profile-media object policies (SELECT/INSERT/UPDATE/DELETE). The private Stories bucket has no listed client Storage policy in either project. This is not proof of an access defect by itself: the API may mediate writes through service-role credentials. The API implementation and live signed-JWT upload/download/delete paths must be verified before changing policy. Do not add broad `storage.objects` policies.

The counts are inventory signals, not quality scores. Policy count alone does not establish safer authorization; compare each policy expression, target roles, grants, function owner, and the API's service-role boundary. Function count alone does not establish RPC parity; compare exact identity arguments, return types, function body hashes, `SECURITY DEFINER`, fixed `search_path`, ownership and execute ACLs. Trigger/index count differences must be mapped to their owning table and migration intent before any DDL.


## High-risk policy-expression differences found in the focused RLS comparison

The focused policy inventory for `communities`, `community_members`, `posts`, `comments`, `stories`, `story_views`, `reactions`, and `profiles` returned 14 policies in Project A and 8 in Project B. Several Project B self-service policies target the `public` role rather than `authenticated`.

Most importantly, Project B's `community_members` INSERT policy named `users can join communities` checks only that `auth.uid() = user_id`. It does not check Circle privacy, active status, screening, ban/suspension state, or invite eligibility. Project A's corresponding `users can join public communities` policy also checks that the target community has `is_private = false` (or that the actor is an admin). If direct table grants are later added to Project B, the current insert policy is insufficient for private/restricted Circle membership. Keep direct browser table grants closed and route membership changes through the authenticated server/RPC authorization path until this is corrected.

Other differences include Project A having owner-update policies for comments and community-admin policies for community/member management that are absent or differently expressed in Project B; Project B's posts/comments/profile self-service policies use the `public` role and some lack matching `WITH CHECK` clauses. Policy names are not proof of equivalent behavior: compare each expression and the table grants together.

The separate read-only grant query found no direct grants to `anon` or `authenticated` on the inspected public tables in either project. That reduces current direct PostgREST exposure but does not make the policy drift acceptable. Any future grant change must be preceded by corrected policies and two-account signed-JWT tests. Do not copy Project A or B policies wholesale; reconcile them against the current server-mediated access model and least-privilege grants.


## Focused Circle / TSRG RPC fingerprint differences

A read-only comparison of public function signatures matching Circle/community, Stories, TSRG, weighted-vote, post-moderation, and post-visibility names found:

- Project A: 13 matching functions.
- Project B: 22 matching functions.
- Present only in Project A: `handle_new_community()`, `sync_community_member_count()`.
- Present only in Project B: `approve_community_member_v1`, `create_community_v1`, `join_community_v1`, `set_community_member_role_v1`, `update_community_charter_v1`, the TSRG snapshot/candidate/page/cleanup functions, and `seed_post_moderation_state_v1` (full signatures are in the live catalog and must be inventoried before migration).
- Three shared signatures have different function-body hashes: `leave_community_v1`, `queue_unpublished_story_media_delete_v1`, and `transfer_community_stewardship_v1`. The first and third also differ in configured `search_path`; Project B includes `auth` while Project A does not.

These differences mean the two projects do not expose the same Circle/TSRG RPC contract. Do not assume that a frontend/API RPC call verified against one project exists or behaves identically on the other. Compare full definitions, ownership, execute grants, and explicit schema qualification. In particular, remove unnecessary schemas from SECURITY DEFINER search paths only through reviewed function replacements and regression tests; this report does not declare the current functions exploitable.

The focused RLS comparison for eight key tables found 14 policies in Project A and 8 in Project B. Project B's `community_members` INSERT policy `users can join communities` checks only `auth.uid() = user_id`, unlike Project A's policy that also checks public Circle status or admin authority. Project B's self-service policies target `public` in several cases; Project A uses `authenticated`. The independent grant query found no direct `anon` or `authenticated` table grants in either project at the time of inspection. Keep those grants closed until policy expressions are corrected and real two-account acceptance passes.


## Current live Circle governance RPC presence

A narrower exact-name catalog query found no `bootstrap_community_owner_v1`, `set_community_admin_assignment_v1`, `transfer_community_owner_v1`, `list_community_admin_assignments_v1`, or `update_community_admin_v1` function in either connected project. The proposed `20261221150000_circle_admin_governance_v1.sql` migration therefore remains unapplied to both projects, as intended.

Project B alone has `approve_community_member_v1(p_community_id text, p_actor_id uuid, p_member_id uuid)`; it is SECURITY DEFINER, owned by `postgres`, and its observed execute ACL is `postgres` plus `service_role`. Its configured search path includes `auth`. Project A has no matching approval RPC. The source API must not assume the same RPC contract is live in both projects until migration reconciliation and acceptance are complete.


## Re-check — 22 December 2026

This update is a read-only follow-up; it does not supersede the detailed catalog findings above.

- Both connected projects now report `ACTIVE_HEALTHY`: primary `reemwkxwtchqsjjmtjuh` and staging `gscuwaoyipuujkbvdefr`. The earlier primary paused/inactive condition is no longer current.
- Primary migration ledger currently reports 37 entries; staging reports 83. The histories remain materially divergent. This is not permission to replay or bulk-apply migrations.
- Current Supabase project issue checks completed for security, performance and health. Staging returned no issues at warning severity or higher. Primary returned one security warning: **Leaked Password Protection Disabled** (`auth_leaked_password_protection`). No other warning-or-higher issues were returned by this check.
- The latest exact Arena-head GitHub CI run `51007736896` completed with conclusion `success` at commit `68419f0263ef91e6bf160be339d8339e61efa7f4`. Lint, typecheck, unit/integration tests, dependency audit, production build, PostgreSQL follow-counter concurrency, PostgreSQL binary comment-vote concurrency, PostgreSQL TSRG snapshot concurrency, encrypted backup/isolated restore, and Chromium/Firefox/WebKit browser E2E jobs all passed. The Docker build/runtime smoke job was skipped in this run and is not counted as passed.
- The successful CI backup/restore job is a disposable PostgreSQL test fixture. It does **not** satisfy the missing primary-derived backup and isolated restore of the connected project's database, Auth configuration/users, and Storage object bytes.
- The Circle governance migration remains source-only and unapplied. No connected migration, feature-flag change, Auth setting change, or deployment was performed during this re-check.

### Updated gate interpretation

The primary project is reachable again, so the remaining connected-service investigation can proceed without treating it as paused. However, the primary/staging migration histories, schema/RPC/RLS differences, absent Circle governance RPCs, missing Stories Storage policy evidence, and lack of real signed-JWT two-account acceptance remain release blockers. The primary leaked-password warning also remains open and requires an authorized Auth Dashboard setting change followed by a fresh security check. Keep all shared-content, Circle, and live TSRG feature flags disabled until the migration and authorization gates are independently accepted.
