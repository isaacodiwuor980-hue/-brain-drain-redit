# Supabase TSRG migration reconciliation runbook — 9 December 2026

**Read-only until every gate in this document passes. No migration is authorized by this runbook.** The primary Supabase project is BRAIN DRAIN REDIT (`reemwkxwtchqsjjmtjuh`); the linked staging project is BRAIN-DRAIN-STAGING (`gscuwaoyipuujkbvdefr`).

## 1. Verified starting point

- Primary project metadata returns `ACTIVE_HEALTHY`, but its migration ledger and schema/catalog reads timed out repeatedly. Its live schema is unknown.
- Staging project metadata returns `ACTIVE_HEALTHY`; its migration ledger and table metadata are readable.
- The last staging ledger entry observed on 9 December 2026 is version `20261208082805`, name `seed_general_legacy_topic_classification`. Do not infer a filename number such as 0067 from this timestamp. The repo has timestamped/renamed history and duplicate legacy numeric labels.
- Staging `public.comments` has no author-position snapshot column/table and no binary comment-vote table.
- Staging `public.weighted_vote_revisions`, `public.weighted_vote_operations` and weighted reaction RPCs still allow both `post` and `comment` targets.
- A fresh read-only function-body query on 9 December 2026 confirmed that live staging `get_weighted_reaction_state` and `set_weighted_reaction_two_step` are SECURITY DEFINER, pin `search_path=pg_catalog, public`, and grant EXECUTE to `service_role` only. Both still branch on `('post','comment')`. The live staging setter lacks the caller-scoped `pg_advisory_xact_lock` present in the checked-in migration source; its operation receipt lookup follows the target revision lock. Treat this as confirmed staging/source drift and resolve it through a reviewed forward correction, not by replacing the old migration or editing live functions ad hoc.
- Staging `public.reactions` has a tier default and `reaction_tier_source`; legacy defaults are not explicit user tier choices.
- The staging `public.user_identity_map` table still exists with Firebase-subject and Supabase-UUID columns (the inspected table had no rows). The current runtime `identity-map.ts` treats a verified Supabase Auth UUID as canonical and no longer performs a Firebase subject lookup. This is a legacy schema artifact to inventory separately; do not drop it as part of TSRG work until every old writer, client and job has been checked.
- Repository proposals `supabase/proposals/0067_post_only_weighted_reaction_rpc.sql` and `supabase/proposals/comment_binary_votes_v1.sql` have not been applied.

Do not treat staging's ledger or schema as evidence of primary state. Recheck both projects independently at the start of every migration window.

## 2. Read-only inventory — run independently on primary and staging

### Migration ledger

```sql
select version, name
from supabase_migrations.schema_migrations
order by version;
```

Record the full ordered list, not only `max(version)`. Compare names and versions with Git history; identify missing, renamed, duplicated or out-of-order local migration files. Never repair the history table by hand as a shortcut.

### Relevant table definitions and constraints

```sql
select table_name, column_name, data_type, udt_name, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name in (
    'posts', 'comments', 'reactions',
    'weighted_vote_revisions', 'weighted_vote_operations',
    'tiered_post_votes'
  )
order by table_name, ordinal_position;

select c.relname as table_name, con.conname, con.contype,
       pg_get_constraintdef(con.oid) as definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'posts', 'comments', 'reactions',
    'weighted_vote_revisions', 'weighted_vote_operations',
    'tiered_post_votes'
  )
order by c.relname, con.conname;
```

### RLS, policies and grants

```sql
select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'posts', 'comments', 'reactions',
    'weighted_vote_revisions', 'weighted_vote_operations',
    'tiered_post_votes'
  )
order by c.relname;

select schemaname, tablename, policyname, permissive, roles,
       cmd, qual, with_check
from pg_policies
where schemaname in ('public', 'tsrg_private')
order by schemaname, tablename, policyname;

select grantee, table_schema, table_name, privilege_type
from information_schema.role_table_grants
where table_schema in ('public', 'tsrg_private')
  and table_name in (
    'comments', 'reactions', 'weighted_vote_revisions',
    'weighted_vote_operations', 'comment_votes',
    'comment_vote_revisions', 'comment_author_position_snapshots',
    'comment_vote_operations'
  )
order by table_schema, table_name, grantee, privilege_type;
```

### Function source, privileges and trigger paths

```sql
select n.nspname as schema_name, p.proname,
       pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer,
       p.proconfig as function_config,
       pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.proname in (
  'get_weighted_reaction_state',
  'set_weighted_reaction_two_step',
  'create_post_comment_idempotent',
  'get_own_binary_comment_vote',
  'set_binary_comment_vote',
  'capture_parent_post_position',
  'assert_service_role_request'
)
order by n.nspname, p.proname;

select n.nspname as schema_name, p.proname,
       pg_get_function_identity_arguments(p.oid) as arguments,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.proname in (
  'get_weighted_reaction_state',
  'set_weighted_reaction_two_step',
  'get_own_binary_comment_vote',
  'set_binary_comment_vote'
)
order by n.nspname, p.proname;

select event_object_table, trigger_name, action_timing,
       event_manipulation, action_statement
from information_schema.triggers
where trigger_schema = 'public'
  and event_object_table in ('comments', 'reactions',
                             'weighted_vote_revisions',
                             'weighted_vote_operations')
order by event_object_table, trigger_name;
```

Review every actual function body against the checked-in migration source. Specifically inspect the operation-ID advisory lock in the weighted post-vote writer, target-type validation, operation receipt lookup order, revision lock order, trigger ownership and function execution grants. A matching function name does not prove matching code.

### Historical data inventory — counts and classifications only

Before designing constraints or changing writer paths, run counts for:
- reaction rows grouped by `target_type`, `reaction_type`, `reaction_tier_source` and tier;
- weighted revision and operation rows grouped by `target_type`;
- comments grouped by active/tombstoned state;
- any existing rows representing weighted comment votes.

Do not export comment bodies, voter names or raw position histories into this report. Any legacy weighted comment rows must be preserved and explicitly excluded/quarantined from the new binary reception scorer; do not silently convert or delete them.

## 3. Application writer inventory

On the exact branch head, search all source and SQL for:
- inserts, updates or deletes to `public.reactions`;
- every call to `set_weighted_reaction_two_step` and `get_weighted_reaction_state`;
- direct writes to `weighted_vote_revisions` and `weighted_vote_operations`;
- comment creation outside `create_post_comment_idempotent`;
- any route or worker that invokes Supabase with a service-role credential.

Record route, caller, authenticated identity source, operation ID, lock order, visibility/block/moderation checks and error mapping for every writer. Do not assume that RLS protects a service-role call; service_role bypasses RLS.

## 4. Backup and restore gates

Before applying even an additive migration:
1. Confirm the current project's backup availability and recovery point in the Supabase dashboard/plan. Do not infer backup existence from project health.
2. Create a separate encrypted logical backup of schema and relevant data, store it outside Git and outside client-visible app storage.
3. Verify storage-object backup/recovery separately; database backups do not contain the actual objects stored in Supabase Storage.
4. Restore the backup into an isolated disposable Postgres 17 environment and verify the migration ledger, constraints, function definitions, grants, triggers and representative counts.
5. Record who owns rollback, what constitutes a stop, and how to restore staging without restoring over primary.
6. Do not restore a backup over the primary as a test.

No backup/restore test was completed in this work session.

## 5. Migration sequence after reconciliation

Only after both project histories and actual function definitions are known:

1. Create a new migration through the installed Supabase CLI workflow; use a timestamp/name based on the actual ledger, not an assumed `0067` ordinal. Keep all existing migration files and ledger entries intact.
2. First narrow the weighted-vote SQL RPCs and associated read path to posts only. Preserve existing historical rows; do not delete comment-target rows. Add database-level target restrictions only after determining how legacy comment rows are represented and how constraints can be introduced without destroying them.
3. Add the separate binary comment tables and private snapshot/trigger/RPC helpers from the proposal. Existing comments receive NULL/unknown author snapshots; do not infer old positions from current reactions.
4. Add no comment tier, no comment weight, and no public snapshot/voter aggregate read.
5. Verify function owner, fixed search_path, grants, JWT role boundary, schema USAGE and direct table privileges after the migration.
6. Apply on an isolated database restored from a verified backup. Run migration tests, real independent-session concurrency tests and direct API/SQL denial tests.
7. Apply to staging only after an explicit reviewed migration plan, then re-query the entire schema and history and verify rollback/restore behavior.
8. Re-run the same read-only comparison on primary. Promote to primary only after its current history and live definitions independently match the reviewed source and the owner approves that migration window.

Never edit old migration 0024 in place, fake entries in `supabase_migrations.schema_migrations`, or reset/merge a Supabase branch as a substitute for inventory.

## 6. Automated PostgreSQL CI coverage and remaining connected-project acceptance

The CI workflow runs `scripts/test/comment-binary-votes-postgres.ts` in a disposable PostgreSQL 17 service, using independent pooled connections (not one PGlite connection). The first run on the amended branch failed because the harness expected snapshot capture while the SQL proposal's default-false release interlock correctly skipped the trigger. The harness was corrected to assert the shipped default is false and only then override the interlock inside the disposable database. The latest verification is GitHub Actions PR run #2722 (run ID `48289787620`) for commit `98afc4dd6851bd670cc04a35fb7c183302b6c819`. Its lint, typecheck, unit/integration test (including the client-runtime TSRG import-boundary test), dependency audit, production build, browser E2E (Chromium, Firefox and WebKit), and PostgreSQL 17 independent-connection concurrency jobs all completed successfully. Docker Build + Runtime Smoke and Deploy + Verify Staging were skipped; neither is counted as a pass. This validates the checked-in source and disposable test environment only, not connected Supabase/PostgREST authorization or primary schema state.

The harness exercises:
- 24 concurrent identical operations from the same account/comment: one state transition, remaining calls replay the exact receipt.
- A retry of an already completed operation after later state changes replays the old result without changing current state.
- Two competing requests using the same expected revision: exactly one wins and the stale request receives SQLSTATE `40001`.
- Author position is captured once at comment creation; voter position is captured on vote mutation and does not change when their parent-post reaction changes later.
- Self-votes and forged/non-service JWT claims are rejected.
- Service-role direct reads of all four vote/snapshot tables are denied despite `BYPASSRLS`; RLS is enabled and function grants are checked.

When this job passes, it establishes that the checked-in SQL proposal behaves under real PostgreSQL transaction/lock semantics in a clean disposable database. It does not establish real Supabase/PostgREST authorization. The following checks still require the actual Supabase PostgREST/service environment after a reviewed migration is applied to isolated staging:
- Verify the actual service-role JWT claims satisfy the SQL role guard through PostgREST.
- Verify function owner, grants, schema USAGE and all four table grants on the connected project.
- Verify audience visibility, blocks, moderation, ownership and two-account HTTP isolation through the service-role API.
- Verify migration backup/restore, existing-data compatibility and rollback on the exact staging schema.
- Repeat the independent-session concurrency suite against the post-migration staging database, not only the source SQL.

A successful PGlite test alone is not evidence of multi-session locking; the added PostgreSQL 17 CI job addresses that source-level limitation but not connected-project isolation.

## 7. Rollout stop conditions

Keep shared comments, shared feed and live TSRG source interlocks hard-off until all of these are independently evidenced:
- Primary and staging history/function/schema reconciliation passes.
- Backup/restore rehearsal is complete.
- Post-only weighted votes are enforced at HTTP and SQL layers.
- Binary comment vote and immutable snapshots pass real PostgreSQL concurrency/retry tests.
- The API derives identity from verified Supabase Auth and does not trust client user IDs or snapshots.
- Two-account visibility, audience restrictions, blocks and moderation are tested on real service-role paths.
- Opt-out is enforced server-side; cohort snapshots have reviewed retention/deletion and small-cell privacy handling.
- Offline usefulness/resolution evaluation passes a separate, pre-registered decision gate.

If any catalog read times out, function definition differs, direct writer is unaccounted for, backup cannot be restored, or account isolation fails, stop. Do not enable a feature or apply a migration as a workaround.

**Current status:** read-only staging inventory exists; primary migration/catalog inventory and backup/restore verification are blocked. No SQL is approved for application.

## 8. Connected staging reinspection — 2026-12-09

This section records a new read-only inspection through the linked Supabase project tools. It does not change schema, data, flags, or migrations.

### Project and migration ledger

- Staging project **BRAIN-DRAIN-STAGING** is ACTIVE_HEALTHY, PostgreSQL 17.12.0.002, region eu-west-1.
- supabase_migrations.schema_migrations contains **65** entries. First version: 20261203110555; latest version: 20261208082805.
- The migration listing includes repeated human-readable migration prefixes/names (including 0046 and 0048) and several descriptive names without the usual numeric prefix. This is an inventory observation, not proof of a broken ledger; reconcile the checked-in migration files against the exact version/name pairs before generating any new migration.
- The primary project **BRAIN DRAIN REDIT** reports ACTIVE_HEALTHY, PostgreSQL 17.11.0.003, but its migration listing and catalog/table queries timed out. Its schema and migration history remain unverified.

### Staging schema facts

- posts, comments, and reactions exist. Their current row counts are all zero. community_members is also empty.
- posts has no visibility or community/circle association column. comments has only the existing parent-post/thread fields, author/content/timestamps, deletion timestamp and pin state; it has no author-position snapshot.
- communities has a privacy field, and community_members has membership_status, but there is no post-to-community relationship in the inspected posts schema.
- RLS SELECT policies on both communities and community_members are also currently readable by everyone. A private value in communities.privacy does not by itself restrict community metadata or membership reads; these tables cannot be treated as a verified private-audience authorization primitive.
- No user-block, block, moderation, or report table was found by the read-only table-name search. post_flag_state exists for TSRG flag/ring damping; it is not a moderation decision or block relation.
- No binary comment-vote, comment-vote revision/operation, or comment-author-position snapshot tables exist.
- RLS is enabled on posts/comments/reactions, but current SELECT policies on both posts and comments are explicitly readable by everyone. Those policies do not implement per-post audience, Circle membership, block, or moderation authorization.
- The reactions target-type check still allows both post and comment; tiers remain stored on reaction rows with mouth as the default and legacy_default as the tier-source default.

### Live function and grant facts

- Live get_weighted_reaction_state and set_weighted_reaction_two_step are SECURITY DEFINER, owned by postgres, fixed to search_path=pg_catalog, public, and executable by service_role; anon and authenticated do not have EXECUTE.
- Both live weighted-vote functions still accept target_type IN ('post','comment'). The setter definition contains no operation-ID advisory lock.
- Live create_post_comment_idempotent is also SECURITY DEFINER, owned by postgres, fixed-search-path, and service-role-only.
- These function facts confirm the existing staging contract mismatch. They do not establish the primary project's function definitions or grants.

### Consequence for the proposal

The current staging schema cannot support a trustworthy visibility authorization check for comment voting: there is no post audience/circle relation, no blocks table, and no moderation-decision table. The existence of private communities alone does not establish which posts belong to them. Do not add guessed columns or infer membership from topic IDs.

The API-side and proposal-SQL default-false comment-vote interlocks added on the feature branch are therefore necessary. The SQL proposal remains unapplied. While its database interlock is false, its comment trigger intentionally leaves author-position snapshots absent so ordinary comment creation does not collect stance data prematurely.

### Verification after this reinspection

- Code commit inspected for this reinspection: 2631b5d521016e83c5e48ad63eca0963e67e390e. This documentation entry was committed separately afterward.
- GitHub Actions PR run #2684 for that code commit was in progress. Lint and typecheck passed; unit/integration tests were still running at the time of this note. Do not attribute the earlier green run to this newer code commit.
- No Supabase migration, SQL write, feature-flag change, deployment, or primary-project data operation was performed in this inspection.


## 9. Primary-project access retry — 2026-12-09

A new read-only retry was performed after `get_project` again reported the primary project ACTIVE_HEALTHY (PostgreSQL 17.11.0.003, region eu-west-1). The following calls still failed with connection timeouts:

- `list_tables` for `public` and `auth`, verbose column/constraint inventory.
- `list_migrations` for the primary migration ledger.
- A direct read-only `information_schema.tables` query limited to `public` and `auth`.

This confirms the blocker is not explained by a paused/inactive project status. It does not reveal whether the underlying cause is connectivity, connection saturation, or another database/tool-path issue. The primary schema and migration history remain UNVERIFIED. No SQL mutation, migration, flag update, or data change was attempted. Do not substitute the staging schema for primary or author a primary migration against assumptions.


## 10. Exact staging migration filename reconciliation and advisor snapshot — 2026-12-09

A second read-only comparison was performed against the exact feature-branch head `fa46b2370e16f10264da4ed28b5e2175f892c16f`:

- The checked-in `supabase/migrations/` directory contains **65 SQL files**.
- The staging `supabase_migrations.schema_migrations` ledger contains **65 entries**.
- Normalizing each repository filename by removing its leading numeric prefix and comparing the remaining migration name to the ledger's `name` produced **65 one-to-one matches, zero repository-only files, and zero ledger-only entries**.
- Six entries have different human-readable prefixes between file and ledger: repository `0047_expert_application_uniqueness` vs ledger `0046_expert_application_uniqueness`; `0051_auth_profile_username_collision_fallback` vs `0048_auth_profile_username_collision_fallback`; `0056_story_brain_visibility_atomicity` vs `story_brain_visibility_atomicity`; `0057_message_history_keyset_index` vs `message_history_keyset_index`; `0065_queue_unpublished_story_media_deletes` vs `queue_unpublished_story_media_deletes`; and `0066_seed_general_legacy_topic_classification` vs `seed_general_legacy_topic_classification`.
- This proves a normalized name-level 65/65 match for the staging ledger at the time of inspection. It does **not** prove SQL contents/checksums are identical to the files, prove the primary ledger, or authorize renaming old files or editing migration history. Preserve these existing names and create future migrations from the actual ledger after primary reconciliation.

Supabase advisor snapshot for staging:
- `get_issues(type=all, severity=warning)` returned no warning/critical findings and all three check categories (security, performance, health) reported complete.
- `get_issues(type=all, severity=info)` reported 33 informational `rls_enabled_no_policy` findings, 3 unindexed foreign keys and 46 unused indexes. The affected tables include server-side TSRG-related tables such as `post_flag_state`, `post_scores`, `post_velocity_hourly`, `reactions`, `ring_identity`, and `server_feature_flags`. RLS-enabled tables with no policy are not automatically exposed to clients; review grants and service-role writers individually. Do not add broad policies merely to silence the advisor.
- The primary `get_issues` request returned all checks unavailable because the tool reported the project as hibernated; subsequent primary migration listing again timed out. Project metadata alone still reports ACTIVE_HEALTHY. Primary security/performance/health advisor state is therefore unavailable, not clean.

No database writes, migrations, data changes, gate changes or deployments were performed.

## 11. Current source and CI reinspection — 2026-12-09

This reinspection was performed against PR #39 head `f482de30bf7696dd93ff9c64688fdff59ae93388`. It was read-only against both Supabase projects.

### Exact-head CI

GitHub Actions CI run **#2732** (run ID `48292767690`) completed with conclusion **success** for the exact head above:

- Lint, TypeScript typecheck, unit/integration tests, dependency security audit, production build, and build-artifact publication passed.
- Browser end-to-end tests passed across Chromium, Firefox and WebKit.
- PostgreSQL 17 independent-connection binary comment-vote concurrency suite passed.
- Docker image build and runtime smoke test passed.
- **Deploy + Verify Staging was skipped**, not passed. No connected staging deployment verification is claimed.

The CI result validates the checked-in source and disposable test services only. It does not validate the primary database, connected PostgREST authorization, live Supabase function grants, or feature-gate activation.

### Confirmed staging details

- The `stories-media` Storage bucket exists, is private, allows JPEG, PNG, WebP, GIF, MP4, WebM and PDF, and has a 10 MiB object limit. `stories`, `story_media_upload_registry` and `story_media_cleanup_jobs` exist in the inspected staging schema.
- The app's `StoriesBar` composer accepts image/video/document attachments and previews them. With `sharedStories` disabled, `useStories` writes the account's Stories to IndexedDB, so these Stories are device-local and do not sync to other accounts/devices. The server upload/list/publish routes exist, but `CONTENT_RELEASE_GATES.sharedStories` is source-owned false. Do not represent shared Stories as released.
- People discovery and optional phone/Gmail matching are located in Settings, not the Home feed. Phone and Gmail matching are explicitly described in the UI as paused pending a secure cross-account matching service.
- Legacy `/topics` and `/topics/:id` routes redirect to `/community`; the UI exposes Explore Circles. Topic IDs remain internal post metadata for existing classification/ranking dependencies and should not be deleted as a cleanup shortcut.
- No active Real Human Coordination tab/route was found in the inspected app routes/navigation; the phrase remains only in backlog documentation. Do not remove unrelated Pathways or Circle functionality under that label.

### Weighted-vote source drift

A fresh staging function-definition query confirmed `public.get_weighted_reaction_state` and `public.set_weighted_reaction_two_step` are `SECURITY DEFINER`, use `search_path=pg_catalog, public`, and still accept both `post` and `comment` targets. The live setter does not contain the operation-ID advisory lock present in the reviewed repository proposal `supabase/proposals/0067_post_only_weighted_reaction_rpc.sql`. That proposal narrows the RPCs to original posts and adds the operation lock, while preserving historical rows. It remains proposal-only; no migration was applied.

### Authorization and release decision

The current staging policies still contain `SELECT USING (true)` for posts and comments, and also for communities and community_members. The inspected schema still has no post-to-Circle relationship, user-block relation or moderation/report decision table. Because the feed and vote APIs use service-role access, public/owner RLS policies on browser-facing tables do not authorize those service-role reads/writes. The source-owned shared-content and TSRG interlocks must remain disabled until a centralized authorization primitive and two-account connected tests exist.

The primary project continues to report ACTIVE_HEALTHY metadata, but its table/catalog and migration-ledger reads still time out. Its schema and applied migration history remain UNVERIFIED. No migration, SQL write, data edit, storage change, flag change, deploy, or merge was performed in this reinspection.
