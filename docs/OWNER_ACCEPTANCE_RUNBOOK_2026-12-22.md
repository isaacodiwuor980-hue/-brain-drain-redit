# Owner-controlled production acceptance runbook

**Updated:** 22 December 2026  
**Scope:** owner-only connected-project and GitHub settings. These steps are deliberately separate from repository changes. Do not paste secrets into chat or commit them.

## 1. Staging-only two-account Auth/API smoke

The repository now exposes:

```bash
npm run test:supabase:staging-auth-smoke
```

Required environment variables:

- `STAGING_SUPABASE_URL` — must be exactly `https://gscuwaoyipuujkbvdefr.supabase.co`.
- `STAGING_SUPABASE_PUBLISHABLE_KEY` — staging publishable key.
- `STAGING_SUPABASE_SERVICE_ROLE_KEY` — staging service-role key; keep server-side.
- `STAGING_API_BASE_URL` — the separate HTTPS origin for the staging API.

PowerShell example (set real values locally; never commit them):

```powershell
$env:STAGING_SUPABASE_URL = "https://gscuwaoyipuujkbvdefr.supabase.co"
$env:STAGING_SUPABASE_PUBLISHABLE_KEY = "<staging-publishable-key>"
$env:STAGING_SUPABASE_SERVICE_ROLE_KEY = "<staging-service-role-key>"
$env:STAGING_API_BASE_URL = "https://<staging-api-origin>"
npm run test:supabase:staging-auth-smoke
```

The script is hard-bound to the staging project and refuses a primary URL. It creates two disposable users, signs both in with real Supabase-issued JWTs, checks profile ownership and cross-account override rejection, verifies direct PostgREST reads are denied for 28 sensitive public tables, verifies direct listing of the private Stories bucket is denied, revokes sessions, and deletes the two users/profiles. It fails if cleanup fails.

Do not run it until the staging API origin is reachable and the environment values are confirmed to belong to staging.

## 2. Default ACL hardening

Proposal: `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql`.

- First obtain and verify a current backup.
- Use a database-owner session that can alter default privileges for `supabase_admin`.
- Review the proposal and run it only in the approved maintenance window.
- It revokes the global default PUBLIC function execution grant and removes anon/authenticated defaults for tables, sequences and functions in `public`, `graphql_public` and `graphql`.
- It does not change existing object grants or feature flags.
- Re-run the catalog postflight query and verify zero browser-role/PUBLIC default entries remain.

The connected integration role does not have owner-level authority to perform this change. Do not weaken the proposal to make it pass under a less-privileged role.

## 3. Primary follow-graph reconciliation

Proposal: `supabase/proposals/0034_uuid_native_follow_graph_primary_reconciliation.sql`.

- Primary currently has an empty text-key `public.user_follows`; staging already has the UUID-native contract.
- The proposal preserves the empty legacy table in `private`, creates the UUID-native table and service-role RPC, and keeps the follow feature flag disabled.
- It aborts if legacy rows or dependent objects are present.
- PGlite tests cover the empty primary schema, a non-empty table that must remain untouched, and the already-UUID staging schema.

This proposal is not an active migration. Do not apply it until the migration ledger is reconciled, the primary-derived restore passes, and the owner approves the operation.

## 4. Migration provenance

Run:

```bash
npm run audit:migration-provenance
```

The command compares the dated primary/staging ledger snapshots with active migrations and the reference-only primary archive. The snapshots are dated 22 December 2026; refresh them before any migration operation.

Do not run `supabase db push`, mark migrations applied, or replay staging history into primary based on this report alone. Resolve the name/version drift and verify actual schema effects first.

## 5. Auth hardening

In the Supabase Dashboard for the primary project:

1. Open Authentication settings.
2. Locate leaked/breached-password protection under password security.
3. Enable it and save.
4. Verify the setting is enabled after reloading.
5. Review redirect URLs, email confirmation, session policy and rate limits.

Repeat the review for staging. The current primary setting is disabled.

## 6. Backup and restore

The current `scripts/backup-supabase.sh` creates an encrypted PostgreSQL custom-format dump using:

- `SUPABASE_DB_URL`
- `BACKUP_AGE_RECIPIENT`

It validates that `pg_restore` can read the archive. It is not a complete recovery package: Storage object bytes, Edge Functions, project settings, secrets and project-level Auth configuration require separate export and restore verification. Confirm which Auth schema records are present in the archive listing.

A primary-derived recovery acceptance must restore into an isolated destination and verify database rows, Auth login, Storage object hashes, RLS, RPCs, feature flags and the migration ledger. The current CI backup/restore test uses disposable PostgreSQL and does not satisfy this requirement.

## 7. Story cleanup scheduling

The scheduled workflow is present on the default branch. Verify the repository Actions variables/secrets referenced by `.github/workflows/stories-cleanup.yml`:

- staging cleanup enable flag;
- staging API base URL;
- cleanup secret (at least the length required by the API);
- production cleanup enable flag remains false until separately approved.

The workflow must run against staging first. Confirm the run history and the cleanup endpoint's result; the existence of the YAML file does not prove the schedule or secret is active.

## 8. GitHub release controls

In repository Settings, create a ruleset for `main`:

- require pull requests;
- require current Lint/Typecheck/Test/Audit/Build checks and all PostgreSQL/E2E/Docker checks;
- require conversation resolution;
- dismiss stale approvals after new commits;
- block force pushes and branch deletion;
- require review for database/security-sensitive changes where available.

Do not merge the Arena branch until the final exact commit has all required checks green and the connected-project gates above have evidence.

## 9. Deployment remains deferred

Netlify and production API configuration are intentionally untouched. Do not set production feature flags, deploy the API, or promote staging settings as part of this runbook. Deployment requires a separate explicit release authorization after the source, database, security and recovery gates pass.
