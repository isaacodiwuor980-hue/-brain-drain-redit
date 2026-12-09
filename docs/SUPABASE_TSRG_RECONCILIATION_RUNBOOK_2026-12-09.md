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

The CI workflow now runs `scripts/test/comment-binary-votes-postgres.ts` in a disposable PostgreSQL 17 service, using independent pooled connections (not one PGlite connection). On the current branch head this job passed:
- 24 concurrent identical operations from the same account/comment: one state transition, remaining calls replay the exact receipt.
- A retry of an already completed operation after later state changes replays the old result without changing current state.
- Two competing requests using the same expected revision: exactly one wins and the stale request receives SQLSTATE `40001`.
- Author position is captured once at comment creation; voter position is captured on vote mutation and does not change when their parent-post reaction changes later.
- Self-votes and forged/non-service JWT claims are rejected.
- Service-role direct reads of all four vote/snapshot tables are denied despite `BYPASSRLS`; RLS is enabled and function grants are checked.

This establishes that the checked-in SQL proposal behaves under real PostgreSQL transaction/lock semantics in a clean disposable database. The following checks still require the actual Supabase PostgREST/service environment after a reviewed migration is applied to isolated staging:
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
