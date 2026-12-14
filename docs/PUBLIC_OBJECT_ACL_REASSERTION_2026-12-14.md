# Public object ACL reassertion — 14 December 2026

## Status

**Source migration and rollback rehearsal only. Not applied to primary or staging. Not production approval.**

The browser uses Supabase Auth. Application-data access is implemented through the same-origin API and a server-only Supabase service-role client. A repository search did not find browser-side Supabase table queries, RPCs, or Realtime channel subscriptions.

## Critical Supabase compatibility rule

Keep USAGE on the public schema granted to PUBLIC. Supabase documents that the Data API roles and Auth, Storage, Realtime and other services depend on this grant. Restrict access to individual tables, sequences and functions instead. Revoking schema USAGE globally can break PostgREST and Supabase-managed services. See Supabase's [custom-role privilege guidance](https://supabase.com/kb/troubleshooting/custom-role-inherits-privileges-that-were-not-explicitly-granted-ddaa1c) and [Postgres Changes requirements](https://supabase.com/docs/guides/realtime/postgres-changes).

The migration therefore:
- Preserves public-schema USAGE for Supabase connections.
- Revokes existing PUBLIC/anon/authenticated table, sequence and function grants.
- Removes any explicit column-level ACLs remaining after table-level revocation.
- Sets future table/sequence defaults for objects created by postgres.
- Revokes PostgreSQL's global default PUBLIC EXECUTE for future functions created by postgres. Schema-local defaults alone cannot subtract a global default grant.
- Requires each new API RPC to explicitly grant EXECUTE to service_role in the migration that creates it.
- Leaves Auth, Storage and Realtime schemas unchanged and does not change application rows.

## Live catalog observations

Read-only inspection on the connected projects found:
- Primary: 38 public base tables; browser roles had effective table privileges across 29 tables and EXECUTE on 6 public functions.
- Staging: 58 public base tables; direct browser table privileges were already absent at the time of inspection.
- Both projects have different schemas and migration ledgers. Their migration histories must not be replayed wholesale against one another.
- The 2,080 rows visible through information_schema.column_privileges on primary did not correspond to explicit per-column ACLs in the pg_attribute.attacl catalog query; table-level grants can appear as column privileges in information_schema. The migration retains an idempotent column revoke loop and its test creates explicit column-only grants to verify cleanup.
- PostgreSQL sessions are executing as postgres, not a superuser and not a member of supabase_admin.

## Rollback-only connected rehearsal

The exact migration was executed inside explicit transactions and rolled back on both connected projects. The rehearsal created only synthetic probe objects, all rolled back.

| Postcondition | Primary | Staging |
|---|---:|---:|
| anon/authenticated public-schema USAGE | Preserved | Preserved |
| anon/authenticated effective table privileges | 0 | 0 |
| anon/authenticated column privilege rows | 0 | 0 |
| anon/authenticated sequence privileges | 0 | 0 |
| anon/authenticated public function EXECUTE | 0 | 0 |
| service_role existing SELECT access | 38/38 | 49/49 |
| service_role existing INSERT/UPDATE/DELETE access | 37/37 | 45/45 |
| service_role existing public function EXECUTE | 26/26 | 40/40 |
| service_role existing ACLs | Preserved | Preserved |
| service_role access on postgres-created probe table/sequence | Yes | Yes |
| Auth / Storage / Realtime schema USAGE | Unchanged | Unchanged |

Future public functions created by postgres no longer inherit PUBLIC EXECUTE. They do not automatically grant EXECUTE to service_role; each API RPC needs an explicit per-function GRANT. This is intentional least privilege.

The current primary's six browser-executable public functions were `db_diagnostics()`, `feed_page(integer, integer, text)`, `search_content(text, integer)`, `habits_fts_sync()`, `skills_fts_sync()`, and `touch_updated_at()`. The staging project had two (`skills_fts_update()` and `touch_updated_at()`). Catalog inspection confirmed the trigger helpers are attached to existing triggers. Repository search found no active call sites for the three RPC-style primary helpers. Supabase internal roles lose inherited EXECUTE on these custom application functions; no internal-role function dependency was found in the repo, and their Auth/Storage/Realtime schema grants remain intact. A connected rollback rehearsal confirmed a trigger still fires after the invoker loses direct EXECUTE, consistent with PostgreSQL's trigger execution model.

## Known residual: supabase_admin default ACLs

The live catalog has default ACL entries owned by both postgres and supabase_admin. On both projects, supabase_admin's default ACLs explicitly grant anon/authenticated/service_role broad table and sequence privileges and function EXECUTE in public, graphql and graphql_public. New objects created under supabase_admin can therefore regain browser-role access even after this migration has removed access from existing public objects. The global function-default change for the postgres owner does not alter these explicit supabase_admin-owned ACLs.

PostgreSQL permits ALTER DEFAULT PRIVILEGES only for the current role or roles of which it is a member. The connected SQL runner is postgres, is not a superuser, and is not a member of supabase_admin. supabase_admin is a separate superuser role and a member of pg_database_owner; that membership does not grant postgres the right to alter its default privileges.

Consequently this migration hardens existing public objects and future postgres-created objects, but it does **not** prove that future public objects created under supabase_admin will inherit safe privileges. This must be addressed through an authorized supabase_admin administrative path, or public-object creation must be constrained to the reviewed postgres migration path and verified by a release-time ownership/ACL check. The related graphql/graphql_public default ACLs require a separate exposure review; this public-schema migration does not change them. Do not claim the default-ACL risk is fully closed.

## Remaining release gates

- Exact-head GitHub CI must pass, including lint, typecheck, the full unit/integration suite, dependency audit, production build, Docker/runtime, browser E2E and the configured backup/restore checks.
- A real encrypted backup of the connected primary, including Auth and Storage scope, must be restored into an isolated PostgreSQL 17 environment. Disposable PostgreSQL CI is not equivalent.
- Signed-JWT/PostgREST tests using separate anon, account A and account B sessions must verify direct table/RPC denial, Auth callback behavior, application API access through service_role, account switching and owner isolation.
- Realtime is intentionally not part of the browser application contract at this head. The migration revokes direct anon/authenticated table SELECT, which means Postgres Changes subscriptions to those tables will not work. Reconsider only if a reviewed feature explicitly adds such a client.
- Review every server RPC required by the API and confirm service_role has an explicit grant; verify privileged functions are not exposed to anon/authenticated.
- Reconcile the primary/staging migration ledgers and the primary Supabase database branch's MIGRATIONS_FAILED status before any connected migration.
- Primary leaked-password protection is still disabled in the Supabase Auth Dashboard and requires a separate operator change.
- Keep shared feed, live TSRG, weighted post voting, binary comment voting, shared Stories, shared Circles and Brain collaboration source gates disabled until their respective schema, authorization, recovery and end-to-end acceptance criteria pass.

**Release decision: NOT PRODUCTION-READY.** This change is a bounded access-control repair, not completion of the application launch gates.
