# Primary schema reconciliation — 13 December 2026

## Scope and method

This is a catalog-only comparison of the connected primary and staging Supabase projects. It reads table names, column names, migration metadata, function names, policies, grants and security-advisor findings. No user rows, post/comment bodies, passwords, API keys or storage object contents were read. No content rows were changed.

- Primary: `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`)
- Staging: `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`)

Both projects currently report `ACTIVE_HEALTHY`. Primary SQL access recovered on 13 December after earlier connection timeouts.

## Table inventory

| Project | Public tables |
|---|---:|
| Primary | 38 |
| Staging | 58 |

### Present in primary but absent in staging

- `app_admins`
- `reports`
- `follows`
- `personality_tests`

### Present in staging but absent in primary

- `otp_requests`
- `personality_results`
- `user_tag_authority`
- `user_cluster`
- `post_velocity_hourly`
- `covote_edge`
- `ring_identity`
- `post_flag_state`
- `post_accuracy_label`
- `user_cohort_fingerprint`
- `daily_stake_budget`
- `tsrg_jobs`
- `topic_authority_grants`
- `tiered_post_votes`
- `personality_progress`
- `weighted_vote_revisions`
- `weighted_vote_operations`
- `stories`
- `story_views`
- `post_creation_receipts`
- `story_media_cleanup_jobs`
- `story_media_upload_registry`
- `mentorship_operations`
- `onboarding_operations`

The two projects are not interchangeable. Do not treat staging's 75-record migration history as proof that primary has the same schema.

## Primary content schema observations

- `server_feature_flags` is now present on primary. It contains 26 known flags, all false, with service-role SELECT only. The table does not activate any feature; source-owned release gates remain false.

- `posts` has no audience/visibility column and no Circle/community association. It contains legacy `topic_id`, tags, post type, media, Brain link and counters.
- `comments` has no audience-scope column; it stores post/parent IDs, author, content, source links and deletion state.
- `reactions` contains `target_type`, `target_id`, `user_id` and `reaction_type`; it has no weighted tier or tier-source columns. Its target check permits `post`, `comment`, `check_in` and `brain`.
- `communities` and `community_members` exist, but there is no verified post-to-Circle relation.
- No bilateral user-block table or moderation-action state table was found.
- The primary has no `stories` table or Story upload/cleanup registry tables. Story UI code therefore cannot be treated as a live shared Story backend on this project.
- The active runtime uses Supabase Auth UUIDs directly. The legacy `provision_firebase_identity(text)` function was moved out of `public` and all EXECUTE grants were revoked in both projects. The legacy `user_identity_map` table was retained for audit/history but has no direct privileges for anon, authenticated or service_role.
- The previous globally readable SELECT policies on profiles, posts, comments, reactions, communities and community_members were removed. Direct table privileges for PUBLIC, anon and authenticated were revoked; service_role access remains. The API server uses a service-role client, which bypasses RLS, so source-owned route authorization interlocks remain necessary.

## API RPC compatibility check

The current default-branch API route inventory was compared against public-schema function names on primary. Of the checked RPCs, only `read_brain_detail_v2(text, uuid)` was present. The checked route contracts also include the following names that were not present in primary at the time of inspection:

- Posts/comments: `create_public_post_idempotent_v1`, `create_post_comment_idempotent`, `edit_post_comment`, `delete_post_comment`, `restore_post_comment`, `toggle_post_comment_pin`
- Onboarding: `start_onboarding_v1`, `advance_onboarding_v2`
- Circles: `create_community_v1`, `join_community_v1`, `leave_community_v1`, `approve_community_member_v1`, `set_community_member_role_v1`, `transfer_community_stewardship_v1`, `update_community_charter_v1`
- Stories: `queue_unpublished_story_media_delete_v1`, `fail_story_media_cleanup_job_v1`, `complete_story_media_cleanup_job_v1`, `mark_story_view_v1`, `delete_story_with_media_cleanup_v1`
- Messaging: `list_conversations_for_member_v1`, `create_direct_conversation_v1`, `read_conversation_messages_v1`
- Mentorship/habits: `create_mentorship_request_v1`, `transition_mentorship_v1`, `save_private_habit_v1`, `delete_private_habit_v1`
- Votes/following/feed privacy: `get_weighted_reaction_state`, `set_weighted_reaction_two_step`, `set_user_follow_v1`, `feed_set_personalization`, `feed_clear_interests`

This is a catalog name check, not proof that every route is mounted or that an identically named private-schema function is absent. It does prove that primary does not currently provide the public RPC contract expected by the checked route code. Keep any dependent feature disabled until the exact route, schema, function body, grants and connected tests are reconciled.

## Supabase branch metadata

The primary project's Supabase branch listing reports a default branch named `main` with status `MIGRATIONS_FAILED`, while the project itself reports `ACTIVE_HEALTHY` and the Supabase health issue check returned no findings. Staging is a standalone project with no development branches. This status discrepancy is unresolved; do not run branch reset, rebase or merge operations, or infer a clean migration state from the project health status alone. The GitHub default branch is treated as the canonical `main` for repository work; this Supabase branch status is a separate deployment concern.

## Migration history

A fresh read of `supabase_migrations.schema_migrations` on 13 December 2026 found **23 records on primary** and **75 on staging**.

Primary's records are:
- `20261105081821` through `20261105082142`: eight early security/integrity/RPC/performance remediation records.
- `20261125230547` through `20261125232907`: five identity, RLS and Brain-detail records.
- `20261213121445` through `20261213133157`: ten security-remediation records from the current integration.

Staging contains the numbered application chain from `0001_initial_schema` through the later `0064` series, several additional story/mentorship/onboarding migrations, and its own timestamped copies of the December 13 security remediations. The logical security migrations have different generated timestamps between projects. Staging also has application tables such as Stories and `post_creation_receipts` that primary lacks.

This is not a simple count mismatch. The two ledgers have different baselines and different applied schema objects. The repository's `20261213170000_private_by_default_tsrg_snapshots_v1.sql` migration was merged to `main` in PR #54 (squash commit `03296dde1738b08276d107b892b8ab00ac0d8071`), but it has not been applied to either connected project. The complete migration was executed inside explicit rollback transactions on both projects; both schema variants accepted it, and post-rollback checks confirmed no new tables or migration-ledger entry remained.

Never replay all migration files against primary as a shortcut. Never edit `supabase_migrations.schema_migrations` by hand to make histories appear aligned. Build a forward-only migration plan from the actual live catalog, each project's exact applied versions, and the exact migration source.

## TSRG and release impact

The primary schema cannot currently support the intended live TSRG pipeline:

- no persisted post audience/visibility or Circle association;
- no bilateral blocks or moderation decision state;
- no online weighted-vote revision/operation tables;
- no post-only weighted-vote RPC contract;
- no exposure-qualified fairness tables or feed snapshot service;
- no stable snapshot pagination or connected two-account acceptance evidence.

The 70/15/10/5 allocator remains offline-only. The live feed remains disabled. The Wilson-style weighted agreement output remains an internal ranking heuristic, not a factual-confidence or truth score.

## Required next steps

1. CI now verifies an encrypted PostgreSQL dump/decrypt/restore round-trip against a disposable PostgreSQL 16 service. A real backup and isolated restore of the connected Supabase primary, including Storage/Auth recovery, remain unverified.
2. Reconcile all existing primary objects against the repository and staging: columns, constraints, indexes, policies, grants, functions, triggers, storage buckets and identity writers.
3. Build and rehearse a forward-only migration set for the missing schema and RPC contracts. Preserve legacy rows and old identity artifacts until every writer and dependency is accounted for.
4. PR #54 is merged to `main` and adds a private-by-default audience proposal, audience-aware idempotent post writer, shared authorization predicate, candidate RPC, persistent snapshot RPCs, signed cursor adapter and domain evidence ledger. Exact-head CI run #3679 passed all 308 test files, lint, typecheck, zero-vulnerability dependency audit, production build, Docker runtime smoke, encrypted disposable backup/restore, Chromium/Firefox/WebKit E2E and PostgreSQL 17 voting concurrency. The migration remains unapplied.
5. Integrate the snapshot adapter into the feed request path and build measured Rising/Fairness/Discovery pools. The 70/15/10/5 allocator alone does not prove those pools are operational.
6. Add connected two-account tests for private/public/Circle visibility, bilateral blocks, moderation, Stories storage, comments, vote concurrency, account switching and revocation.
7. Complete the authorized moderation decision workflow and retention cleanup before public/Circle posts can become visible.
8. Only then consider enabling one feature gate at a time.

## Current release decision

Keep shared feed, Following, live TSRG, weighted votes, binary comment votes, shared Stories, shared Circles and Brain collaboration disabled. The security remediations in `PRIMARY_DB_SECURITY_REMEDIATION_2026-12-13.md` reduce the primary security-advisor warnings, but they do not close the structural or recovery blockers listed here.


## Post-merge connected rollback acceptance — 13 December 2026

The merged PR #54 migration was run with synthetic two-account fixtures inside explicit transactions on both connected projects, then rolled back. The tests passed for private owner-only access, public visibility, Circle member access and membership revocation after snapshot creation, pending moderation, guest restrictions, both block directions, banned/deleted author and viewer rejection, candidate filtering and snapshot read-time revalidation. The primary project's auth-user creation trigger required the synthetic fixture to include its email metadata; the final fixture passed. Follow-up checks confirmed zero retained synthetic Auth users, no audience/block/moderation/snapshot/evidence tables and no 20261213170000 migration ledger record. This is database-level SQL acceptance, not a signed-JWT/PostgREST HTTP test or backup/restore of the actual Supabase primary.


## 14 December 2026 — connected catalog and feature-flag re-check

A fresh read-only query on 14 December 2026 reconfirmed the primary/staging divergence:

| Check | Primary | Staging |
|---|---:|---:|
| Public tables | 38 | 58 |
| Applied migration records | 23 | 75 |
| Named server release flags | 26 | 26 |
| Named server flags enabled | 0 | 0 |

The primary migration tail remains `20261213133157_index_missing_fk_columns`; staging's tail includes the same logical security-remediation migrations with different generated timestamps, ending `20261213133201_index_missing_fk_columns`. Neither connected migration ledger contains `20261213170000_private_by_default_tsrg_snapshots_v1` or `20261213190100_tsrg_snapshot_retention_v1`.

The primary has no persisted TSRG snapshot tables or snapshot RPCs; staging has operational TSRG signal tables but likewise does not yet have the new private-audience/snapshot schema. The new migration and its retention follow-up are source-only. All 26 server feature flags are false in both projects.

Advisor re-check on 14 December: primary reports one Auth warning (leaked-password protection disabled), three informational RLS-enabled/no-policy notices and nine multiple-permissive-policy performance warnings; health advisor is clear. Staging reports 34 informational RLS-enabled/no-policy notices, no performance warnings and no health findings. RLS-enabled tables without policies deny ordinary RLS roles, but grant inspection remains necessary for tables accessed through the privileged service-role API. The primary Supabase branch metadata continues to report the `main` branch as `MIGRATIONS_FAILED`; do not reset or merge that database branch to bypass the failure.

The schema mismatch is still material. Primary has 38 tables versus staging's 58; several staging-only vote/TSRG/Story operations remain absent from primary. Primary uses TEXT identifiers on `user_follows`, while staging uses UUID. Comments and Circle/community columns differ. These facts reinforce that neither project's migration ledger can be replayed wholesale against the other.

PR #56 added bounded service-role snapshot retention in merge commit `43b02d503e3a184d4a15e4a3bf486876793cec27`. Its unit/migration-chain tests, PostgreSQL concurrency, Docker, browser and encrypted disposable PostgreSQL restore CI passed. That CI restore is not an actual primary backup/restore; the migration was not applied to primary or staging.

**Release status remains NOT READY.** No live flag was enabled, no production/staging migration was applied by this checkpoint, and no data rows were changed during this read-only re-check. Complete the forward-only migration design, actual primary/Auth/Storage backup and restore, PostgREST JWT two-account acceptance, moderator decision workflow, live snapshot integration and real deployment verification before enabling any shared or TSRG feature.

## 14 December 2026 — post-PR #60 live ACL verification

This addendum supersedes the 13 December grant summary above for the current live catalog. It records read-only catalog results after PR #60 was merged into the repository but before its SQL migration was applied to either connected project.

| Live catalog check | Primary | Staging |
|---|---:|---:|
| Public base tables | 38 | 58 |
| Applied migration records | 23 | 75 |
| Public base tables with effective anon SELECT | 29 | 0 |
| Public base tables with effective authenticated SELECT | 29 | 0 |
| Public views with effective anon/authenticated SELECT | 1 | 0 |
| Named server feature flags | 26 | 26 |
| Named server feature flags enabled | 0 | 0 |

On primary, each of the 29 browser-readable base tables is owned by postgres and has explicit object ACL entries granting the anon and authenticated roles broad table privileges. RLS is enabled on all 29 base tables. The only public view is `posts_with_counts`; it also has browser SELECT grants, but its `security_invoker=true` option is set, so the view evaluates underlying table permissions and RLS as the invoking role rather than bypassing them as the owner.

RLS policy inspection confirms that a direct table grant does not by itself imply that all rows are readable. For example, `posts` has no SELECT policy and `profiles` has no SELECT policy in this catalog snapshot; both therefore deny ordinary RLS-based SELECT despite the object ACL. Other tables intentionally permit public reads under scoped policies, such as public topics, public pathways, public score summaries, published skills/habits, public brains and public check-ins. Private data policies remain owner/member-scoped. No table rows or content were queried for this addendum.

The primary ACL migration `20261214080000_api_only_public_schema_access_reassertion` is present in source on main but absent from both connected migration ledgers. Therefore the primary grants above are still live. The staging catalog returned no public relation with effective anon/authenticated SELECT in the same check. Do not confuse the rollback-only rehearsal of the migration with a durable connected change.

The current browser application data client is the same-origin API client; repository search found no browser `supabase.from(...)` table queries or Supabase Realtime channel subscriptions. The API uses a server-only service-role Supabase client. The ACL migration is intended to keep that server route while removing direct browser table access; it preserves public-schema USAGE for PostgREST/Supabase services. Signed-JWT/PostgREST compatibility still requires real account-based acceptance before applying the migration.

The primary branch still reports `MIGRATIONS_FAILED`; primary and staging migration histories remain different. The primary Auth advisor still reports leaked-password protection disabled, and nine multiple-permissive-policy performance warnings remain. Staging's Auth/security/performance/health warning result was clear in the latest advisor query.

**Current decision:** PR #60 and PR #61 are merged source changes only. Neither the ACL reassertion nor the identity-bridge cleanup migration has been applied to primary or staging. Do not apply either until an actual encrypted primary/Auth/Storage backup has been restored in isolation, the default-ACL ownership residual is addressed, and the independent migration-ledger and signed-JWT authorization gates pass.


## 15 December 2026 — read-only release status re-check

The connected project check returned the distinct migration baselines:

| Live check | Primary | Staging |
|---|---:|---:|
| Project status | `ACTIVE_HEALTHY` | `ACTIVE_HEALTHY` |
| Public tables (last catalog inventory) | 38 | 58 |
| Applied migration records | 23 | 75 |
| Latest migration version | `20261213133157` | `20261213133201` |
| Development branches | default `main`, `MIGRATIONS_FAILED` | none |
| Server feature flags | 26 total, 0 enabled | 26 total, 0 enabled |

Primary's current security/performance advisor returns a leaked-password-protection warning and nine multiple-permissive-policy warnings. Staging currently returns no warning findings. Leaked-password protection remains disabled on primary. A fresh read-only query confirms 26 server-feature-flag rows and zero enabled flags in each project.

After this catalog review, source-only changes added `20261214113300_post_moderation_decisions_v1.sql` and `20261214124000_tsrg_snapshot_request_lookup_v1.sql`. Together with `20261213170000_private_by_default_tsrg_snapshots_v1.sql` and `20261213190100_tsrg_snapshot_retention_v1.sql`, these migrations are still unapplied to both connected projects. Their SQL is exercised only in disposable PostgreSQL 17 CI; no connected project was changed.

The primary schema inventory has not been re-run against the newly added moderation/audit and lookup functions. Staging's 75 migration records and additional tables do not make it schema-equivalent to primary. The default primary development branch still reports `MIGRATIONS_FAILED`; do not reset, rebase or merge it as a shortcut.

No Auth users, content rows, tokens, service secrets or Storage objects were queried in this re-check. No SQL, Auth setting, policy, project setting, migration ledger or feature flag was changed. A project-specific forward-only reconciliation and a primary-derived database + Auth + Storage isolated restore remain prerequisites to any connected migration.


## 15 December 2026 — verbose public catalog delta (read-only)

A fresh verbose `list_tables` comparison was run against both connected projects. It inspected table metadata, column definitions, primary keys and foreign-key constraints; it did not select application rows.

| Object-set result | Primary | Staging |
|---|---:|---:|
| Public base tables | 38 | 58 |
| Table names shared | 34 | 34 |
| Tables present only in this project | 4 primary-only | 24 staging-only |
| Shared tables with column/type drift | - | 14 |

**Primary-only tables:** `app_admins`, `follows`, `personality_tests`, `reports`.

**Staging-only tables:** `covote_edge`, `daily_stake_budget`, `mentorship_operations`, `onboarding_operations`, `otp_requests`, `personality_progress`, `personality_results`, `post_accuracy_label`, `post_creation_receipts`, `post_flag_state`, `post_velocity_hourly`, `ring_identity`, `stories`, `story_media_cleanup_jobs`, `story_media_upload_registry`, `story_views`, `tiered_post_votes`, `topic_authority_grants`, `tsrg_jobs`, `user_cluster`, `user_cohort_fingerprint`, `user_tag_authority`, `weighted_vote_operations`, `weighted_vote_revisions`.

**Shared-table column/type differences:**

| Table | Primary shape | Staging shape |
|---|---|---|
| `brain_nodes` | has `updated_at` | lacks `updated_at` |
| `brains` | lacks `search_vector`, `tags` | has `search_vector`, `tags` |
| `comments` | has `deleted_at`, `edited_at`, `is_pinned` | has `is_deleted`, `source_links`, `updated_at` |
| `communities` | has `allow_mature`, `category`, charter fields, `cover_image`, `is_active`, `language`, `location`, `privacy` | has `is_private`; lacks the listed primary fields |
| `community_members` | has `membership_status` | lacks `membership_status` |
| `habits` | `completion_log jsonb`, has `fts` | `completion_log ARRAY`, lacks `fts` |
| `mentors`, `onboarding` | have `revision` | lack `revision` |
| `posts` | lacks `search_vector`, `title`, `updated_at` | has those fields |
| `profiles` | has `cover_url`, `email_hash`, `phone_hash`, `salt` | has `expert_id`, `is_expert`, `search_vector` |
| `reactions` | has `reaction_tier_source`, `tier` | lacks those fields |
| `skills` | has `embedding`, `reviewer_id uuid` | lacks `embedding`, `reviewer_id text` |
| `topics` | lacks `search_vector` | has `search_vector` |
| `user_follows` | `follower_id text`, `following_id` | `follower_id uuid`, `followee_id` |

This inventory means a generic "run all repository migrations" strategy is unsafe. In particular, column additions alone will not reconcile changed semantics such as comments deletion/edit/pin fields, community privacy/activation and membership status, `habits.completion_log` JSONB-versus-array, `skills.reviewer_id` UUID-versus-text, or the follower/followee naming and type. These need explicit source/consumer mapping, data-preserving conversion plans, index/constraint/grant/RLS review and rollback design, not automatic casts or destructive renames.

**Next reconciliation method:** define a canonical desired schema per feature; map every primary/staging object to that schema; inventory existing rows without exporting their contents; prove conversion/backfill on a disposable clone; verify all foreign keys, constraints, indexes, policies, triggers, function signatures and effective role grants; then write separately reviewed forward migrations for each target. Do not apply a combined migration to either connected project until a primary-derived database + Auth + Storage recovery is successfully restored in isolation and real two-account signed-JWT/PostgREST acceptance passes.

The query was read-only. No row contents, credentials, Auth identities, Storage objects or service secrets were retrieved; no migration, policy, table, flag or data was changed.

## 15 December 2026 — full object/ACL comparison

This is a read-only comparison of the live primary and staging catalogs. Fingerprints cover definitions rather than row data. No application rows, user records, tokens or secrets were queried.

### Indexes, constraints, policies, triggers and routines

| Catalog object | Primary | Staging | Primary only | Staging only | Same-name definition changes |
|---|---:|---:|---:|---:|---:|
| Indexes | 135 | 156 | 62 | 83 | 2 |
| Constraints | 119 | 220 | 20 | 121 | 4 |
| RLS policies | 80 | 50 | 45 | 15 | 15 |
| User triggers | 27 | 15 | 17 | 5 | 1 |
| Public functions | 26 | 47 | 21 | 42 | 5 |

Representative differences:
- Indexes: primary includes legacy follows, app_admins, and additional brain/profile/post indexes; staging has Story, Following, vote, and feed-velocity-specific indexes. The skills_source_brain_idx and user_follows_pkey definitions differ.
- Constraints: staging adds many Story, weighted-vote, moderator, onboarding and community constraints. Shared definitions differ for habits_author_id_fkey, reactions_target_type_check, skills_author_id_fkey and user_follows_pkey.
- Policies: examples only on primary include community administration/join, comment editing and the primary analytics insert policy. Staging-only examples include separate Brain-node write policies, Stories/mentorship reads, and onboarding policies. Several same-named Brain, comments, messages, posts and notifications policies differ in expressions.
- Triggers: primary has additional community/member-count, follows notification/count, comments notification/timestamp, habits FTS and profile/post update triggers. Staging adds Expert/Mentor/Onboarding timestamps, Story/post receipt cleanup and skills FTS. The comments-count trigger differs.
- Functions: staging has 47 public functions vs 26 on primary. Many staging-only functions implement Stories media cleanup, weighted votes, onboarding, mentorship, idempotent comments/messages/posts, and moderation/feed operations. Five common signatures differ in body/security/search-path/ACL fingerprint, including handle_new_user, leave_community_v1, touch_updated_at, transfer_community_stewardship_v1 and update_post_comment_count.

### Row-level security and direct grants

RLS is enabled on all public base tables in both projects (38/38 primary, 58/58 staging); FORCE ROW LEVEL SECURITY is enabled on zero tables in both. RLS being enabled is not the same as access being revoked.

| Direct public-schema privilege inventory | Primary | Staging |
|---|---:|---:|
| Tables with direct anon/authenticated SELECT privilege | 29 | 0 |
| role_table_grants rows for anon | 181 | 0 |
| role_table_grants rows for authenticated | 181 | 0 |
| role_table_grants rows for service_role | 260 | 307 |
| column_privileges rows for anon | 1,040 | 0 |
| column_privileges rows for authenticated | 1,040 | 0 |
| column_privileges rows for service_role | 1,299 | 1,522 |

The table-grant rows are role/privilege/table combinations; multiple privilege rows may refer to the same table. Primary's anon and authenticated roles each hold SELECT plus additional table privileges on 30 public relations (including a TRUNCATE grant on one relation). Staging has no direct anon or authenticated public-table/column grants in the current catalog. Both still have RLS enabled, so effective row visibility also depends on policy expressions; a grant alone does not prove that every row is readable.

### Default privileges

The postgres owner's default privileges in public differ:
- Primary: future public tables (r) and sequences (S) default to broad grants for anon, authenticated and service_role.
- Staging: future public tables and sequences default to service_role only.
- Public function default execute grants (f) remain granted to anon, authenticated and service_role for the postgres owner in both projects.
- The supabase_admin-owned defaults for public tables, sequences and functions still grant to browser roles in both catalogs. The connected session is not a member of supabase_admin, so the current SQL session cannot alter those defaults directly.

These differences confirm the prior ACL migration cannot be considered applied or complete merely because it exists in Git. A change to default ACLs and existing grants can break direct browser readers/writers; revoking them without a complete consumer inventory and test plan is not a safe quick fix. Conversely, RLS alone does not make the broad grants equivalent to the staging configuration.

### Remediation order

1. Inventory every browser direct-table/column reader and writer, every server service-role writer, every SECURITY DEFINER function, view and trigger; map its intended access contract. The application server's service role bypasses RLS, so also map its explicit content authorization.
2. Reconcile data types and semantics for the 14 drifting shared tables and the primary-only/staging-only tables. Do not rename follows/user_follows, cast habits.completion_log, or rename comment/community columns without data-preserving mappings and per-feature acceptance.
3. Resolve the supabase_admin default-ACL path with an authorized owner role or a reviewed post-creation grant guard. A postgres-only migration must not pretend it changed defaults owned by supabase_admin.
4. Validate each proposed ACL/RLS/policy/trigger/function change against a primary-derived isolated restore with production-like auth configuration and storage bytes. Run signed-JWT two-account tests for anonymous, own, other-user, private, blocked, Circle and moderator paths.
5. Apply separate forward-only migrations to staging only after the staging rehearsal is approved; rerun the full catalog fingerprint and advisor checks. Promote to primary only after the actual primary recovery and rollback gates pass.

No migration, ACL, RLS policy, trigger, function, data or project setting was changed by this comparison.


### Current primary public-role policies and advisor findings

The current primary advisor reports:
- One security warning: leaked-password protection is disabled.
- Nine performance warnings for multiple permissive policies. Affected tables include brain_nodes, community_members, experts, milestones and personality_tests, with policy/action details returned by the live advisor. Staging currently reports no warning findings.

A catalog query of public/anon SELECT policies found the following public-read candidates:
- Policies with unconditional USING true: brain_scores, check_ins, follows, pathways, post_scores, topic_followers and topics.
- Other public-role SELECT policies apply content/ownership predicates on brain_nodes, brains, conversations, conversation_participants, habits, milestones, missions, reputation, skills and xp_events.

The unconditional policies may be intentional for public aggregate/discovery objects, but each table's contents, business purpose, and client/server readers must be reviewed before changing them. The presence of a policy is not proof of actual row exposure if another layer restricts access; the direct Data API grants and effective role behavior still need signed-JWT/anonymous HTTP tests. Do not expose table rows in this reconciliation document.

The primary RLS advisor findings are not equivalent to a confirmed vulnerability: multiple permissive policies are currently reported as performance warnings, while the leaked-password protection finding is a security warning. These should be tracked and remediated separately, with before/after policy behavior tests so a policy consolidation does not silently broaden or remove access.
