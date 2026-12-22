# MindSpool — Supabase schema and migration provenance survey

**Captured:** 22 December 2026  
**Scope:** read-only inspection of the connected primary and staging Supabase projects, the current Arena source tree and GitHub validation history. No database migration, policy, feature flag, Auth setting or deployment was changed.

## 1. Project inventory

| Metric | Primary | Staging |
|---|---:|---:|
| Migration ledger records | 37 | 83 |
| Public tables | 52 | 73 |
| Public functions | 58 | 77 |
| SECURITY DEFINER functions | 50 | 70 |
| Auth users | 2 | 0 |
| Server feature flags | 27 | 27 |
| Enabled server feature flags | 0 | 0 |
| Direct anon/authenticated grants on public tables | 0 | 0 |

Both projects are ACTIVE_HEALTHY on PostgreSQL 17.12. The inactive legacy project is outside this survey and remains untouched.

## 2. Migration provenance — do not run a blind database push

The active repository migration directory contains **92 SQL files**. The primary-history directory now contains **12 exact, reference-only SQL archives** recovered from the primary migration ledger.

| Classification | Primary | Staging |
|---|---:|---:|
| Exact active filename/version match | 7 | 0 |
| Active source name/version drift | 17 | 22 |
| Exact primary-history archive match | 12 | 0 |
| Ledger records without a current active/archive match | 1 | 61 |
| Active source files not represented by ledger version or name | 69 | 71 |

The primary's remaining unmatched historical record is intentionally not copied into the active source archive because it belongs to a retired identity-mapping path. The 12 archived files are outside `supabase/migrations/` and must never be replayed as active migrations.

**Conclusion:** the current migration directory is not a proven common migration chain for both connected projects. The source file `0028_uuid_native_follow_graph.sql` and the timestamped follow-count migration do not safely transform the primary's existing text-based follow table. A fresh database push or bulk migration repair is unsafe until the historical ledger is mapped and the primary upgrade path is tested.

## 3. High-impact schema and RPC differences

| Capability | Primary | Staging | Finding |
|---|---:|---:|---|
| TSRG functions | 0 | 5 | Primary cannot run the complete persistent snapshot pipeline. |
| Weighted-vote/reaction functions | 1 legacy notification function | 4 | Weighted-vote RPC contract is not reconciled to primary. |
| Circle/community functions | 4 | 7 | Staging has additional membership/settings RPCs; both lack the new admin-governance RPC set. |
| Brain-collaboration functions | 20 | 20 | All 20 inspected function bodies have matching hashes; real two-account authorization acceptance is still required. |
| Story functions inspected | 9 | 9 | Eight match; one cleanup function body differs. |

The Circle admin governance migration and API idempotency changes have now been ported into the Arena branch. The migration remains unapplied to both connected projects.

## 4. Follow graph mismatch

Primary has an empty `public.user_follows` table with text `follower_id` and text `followee_id`. The table is RLS-enabled, owned by postgres, has no dependent foreign keys, triggers, views or functions, and has no direct browser grants. The separate legacy `public.follows` table is also empty.

Staging has the UUID-native `follower_id` / `following_id` contract. The timestamped follow-count migration explicitly requires the UUID-native table and will fail against the primary's current text schema. The older UUID migration uses `CREATE TABLE IF NOT EXISTS`, which does not convert an existing text table.

Proposal `supabase/proposals/0034_uuid_native_follow_graph_primary_reconciliation.sql` and its PGlite test are now in Arena. The proposal:
- aborts if the primary text table contains rows or has unexpected dependencies;
- preserves the empty legacy table in the private schema for audit;
- creates the UUID-native table and service-role-only RPC;
- leaves the follow feature flag disabled;
- tests the empty primary text schema, non-empty fail-closed behavior and already-UUID staging schema.

Do not apply it until the migration ledger is reconciled and a primary-derived restore has passed.

## 5. Default ACL and direct-access security

The catalog shows no direct anon/authenticated grants on existing public tables. However, explicit browser-role default ACL entries exist for future objects created by `supabase_admin` in each of `public`, `graphql_public` and `graphql`: **24 entries per schema, 72 per project**. PostgreSQL's effective global function default also grants EXECUTE to PUBLIC for new functions.

Proposal `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql` now:
- revokes global default PUBLIC function execution;
- removes anon/authenticated table, sequence and function defaults in all three schemas;
- checks preconditions and fails closed if the executing role cannot alter `supabase_admin` defaults;
- verifies no browser-role or PUBLIC default ACL entries remain.

The proposal and PGlite tests are source-only. The connected SQL role used by the integration does not have the required owner-level capability; the correction requires an owner-controlled database session. No live ACL was changed.

Staging's `community_members` INSERT policy only checks that `auth.uid() = user_id`; it does not independently enforce Circle privacy, screening or ban state. Current direct table grants are zero, so this is not presently a browser-access path, but the policy must be reconciled before any direct client grants are introduced. Keep membership writes on the server-authorized RPC path.

## 6. Stories media — server-mediated access is intentional

Both projects have a private `stories-media` bucket with a 10 MiB object limit. Primary has zero Storage object policies; staging has four profile-media owner policies. Zero direct Stories Storage policies is intentional in the current design: the Stories API uses server-side service-role operations, an upload registry, owner-scoped object paths and short-lived signed URLs. Do not add broad browser Storage policies.

The nine Story RPCs are present in both projects. The only body mismatch found is `queue_unpublished_story_media_delete_v1`: primary uses a literal-dot extension separator while staging's deployed definition permits any single character there. A forward migration, `20261222120000_story_media_path_regex_hardening_v1.sql`, now uses the explicit `[.]` separator and preserves service-role-only execution. It has not been applied.

Stories still require real signed-JWT two-account acceptance, production cleanup scheduling/secret verification and confirmation that the shared Stories release gate remains off until all schema checks pass. Circle-scoped Stories access is not implemented by the global Stories API.

## 7. Circle parity

The existing Circle page/admin components and core API are retained. The current source now includes:
- idempotent Circle admin assignment/owner-transfer RPCs and request-key propagation;
- replay tests for capability-payload mismatches and durable owner-bootstrap receipts;
- a proposal for 24 missing foreign-key indexes observed in the staging schema.

The following user-facing capabilities remain incomplete or unavailable: full member lifecycle (remove/ban/unban and invitation flows), Circle-scoped reports and moderation queues, events/RSVPs, photo albums/media, files/pins, scheduled posts, activity/audit views, in-Circle search and Circle chat. Every exposed control must be backed by server authorization and persistence before the Circle release gate can open.

## 8. Auth, recovery and runtime

- Primary leaked-password protection is disabled and needs an owner-controlled Auth setting change.
- Staging has no Auth users; the two-account acceptance harness needs two disposable staging identities.
- The repository's encrypted PostgreSQL backup/isolated restore CI test passed, but this is not a primary-derived Supabase restore. `scripts/backup-supabase.sh` is PostgreSQL-only; it does not include Storage object bytes, Edge Functions, project settings or secrets. A full recovery drill must include database/Auth records, Storage object bytes and digests, and project-level Auth settings.
- A staging-only two-account harness is available as `npm run test:supabase:staging-auth-smoke`. It creates and removes two disposable Auth users, verifies API ownership, denies direct PostgREST reads across 28 sensitive public tables, and denies direct listing of the private Stories bucket. It has not yet been run because staging API environment/credentials are not verified.
- The current source CI has passed lint, typecheck, unit/integration, audit, build, PostgreSQL concurrency, browser E2E and synthetic backup/restore on the validated commit. Docker passed on a PR validation commit, but not yet on the latest exact Arena head.
- Netlify has not been configured or deployed. Production Redis, CORS and API environment acceptance remain outstanding.

## 9. Safe next sequence

1. Finish exact-head CI for the current Arena commit.
2. Complete the primary/staging migration provenance map and create a tested primary follow-graph reconciliation proposal.
3. Apply default ACL correction only in an owner-authorized maintenance session after a verified backup.
4. Reconcile the Story cleanup function and Circle/TSRG/weighted-vote schema contracts on an isolated primary-derived copy.
5. Provision two disposable staging users and run signed-JWT/PostgREST/Storage/feature-specific acceptance.
6. Complete remaining Circle features and runtime configuration.
7. Only after all gates pass, protect `main`, merge the validated Arena integration and proceed to a separately authorized deployment phase.
