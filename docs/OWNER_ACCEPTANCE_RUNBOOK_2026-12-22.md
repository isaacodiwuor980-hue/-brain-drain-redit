# Owner-controlled production acceptance runbook

**Updated:** 25 December 2026  
**Scope:** owner-only connected-project and GitHub settings. These steps are deliberately separate from repository changes. Do not paste secrets into chat or commit them.

## Status update (26 December 2026)

Completed on connected projects while keeping all `28` `server_feature_flags` strictly `false`:

- **Primary (`reemwkxwtchqsjjmtjuh`, `2` users):** under explicit owner authorization (`upgrade_brain_drain_redit`), reconciled `D5`/`D6`/`D7`/`D10`/`D11` via `0035_primary_schema_reconciliation_d1_d11_v1` and applied all `35` missing canonical repository migrations + `central_content_authorization_v1` + `0032` + `0049` + `0050` + `0051_primary_post_reconciliation_fk_indexes_v1` (`78` total migrations in `docs/audit-artifacts/supabase-primary-migrations-2026-12-26.json`, `0` unresolved). Verified live: `84` public tables (`100%` RLS enabled, `0` browser table/column grants), `0` unindexed FKs, `0` functions missing pinned `search_path`, `0` mutable views (`security_invoker=true`), `28/28` `server_feature_flags` `enabled = false`, both database vote release interlocks `false`, `100%` legacy data preserved (`2` users, `16` posts, `1` comment, `6` reactions, `1` Circle, `1` conversation, `2` brains, `10` brain_nodes, `7,355` analytics_events), and rolled-back (`ROLLBACK`) PostgreSQL 17 functional/authorization/Mutual Match checks passing (`0` retained test rows).
- **Staging (`gscuwaoyipuujkbvdefr`, `0` users):** upgraded across all `15` pending repository migrations + `0032` + `central_content_authorization_v1` + `0049` (closing all `12` remaining unindexed FKs -> `0` unindexed FKs) + `0050` (hardening `community_members` INSERT policy while preserving `0` browser grants), raising Staging to `102` migrations (`docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json`, `0` unresolved / `0` missing active migrations). Verified live via rolled-back (`ROLLBACK`) two-account/governance/interlock SQL checks.
- **Primary (`reemwkxwtchqsjjmtjuh`) & Staging Auth URLs:** set `site_url: "https://mindspool.app"`, `uri_allow_list: "https://mindspool.app/**"`, and `mailer_autoconfirm: false` on both projects (`password_hibp_enabled` and `smtp_host` remain owner-controlled).

The remaining items below still require owner credentials, Dashboard permissions, or an explicit deployment window.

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

The script is hard-bound to the staging project and refuses a primary URL. It creates two disposable users, signs both in with real Supabase-issued JWTs, checks profile ownership and cross-account override rejection, verifies direct PostgREST reads are denied for 38 sensitive public tables, verifies direct listing of the private Stories bucket is denied, revokes sessions, and deletes the two users/profiles. It fails if cleanup fails.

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

## 4. Migration provenance & Primary D1..D11 reconciliation

Run:

```bash
npm run audit:migration-provenance
```

The command compares the dated primary/staging ledger snapshots (`37`/`83`) with active migrations (`98`, including the 4 dark-gated Mutual Match migrations `20261218120000`..`20261218150000`) and `supabase/primary-history/` (`12`), resolving all `37/37` Primary and `83/83` Staging records (`0` unresolved) while flagging pending files per environment (`74` missing on Primary, `15` missing on Staging). See `docs/MIGRATION_PROVENANCE_AND_RECONCILIATION_2026-12-22.md` for the full Primary/Staging upgrade order and `supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql` for the PGlite-rehearsed D1..D11 pre-upgrade reconciliation proposal (replacing standalone `0034` when upgrading Primary cleanly across `D5`, `D6`, `D7`, `D10`, and `D11`). The snapshots are dated 22 December 2026; refresh them before any migration operation. Also apply `MUTUAL_MATCH_ENABLEMENT_RUNBOOK_2026-12-18.md` verification SQL after upgrading `20261218120000`..`20261218150000`, keeping `mutual_match_v1` `enabled = false`.

Do not run `supabase db push`, mark migrations applied, or replay staging history into primary based on this report alone. Resolve the name/version drift and verify actual schema effects on an isolated restore first.

## 5. Auth hardening

In the Supabase Dashboard for the primary project:

1. Open Authentication settings.
2. Locate leaked/breached-password protection under password security.
3. Enable it and save.
4. Verify the setting is enabled after reloading.
5. Review redirect URLs, email confirmation, session policy and rate limits.

Repeat the review for staging. The current primary setting is disabled.

## 6. Backup and restore

The repository provides two layers:

1. `scripts/backup-supabase.sh` — encrypted PostgreSQL-only logical backup (`SUPABASE_DB_URL` + `BACKUP_AGE_RECIPIENT`), validating `pg_restore --list`.
2. `npm run backup:supabase:bundle` (`scripts/backup-supabase-bundle.mjs`) + `npm run verify:supabase:restore` (`scripts/verify-supabase-restore.mjs`) — full W6 encrypted bundle orchestrator & isolated restore verifier:
   - creates an encrypted `.dump.age` PostgreSQL archive;
   - recursively exports all Storage objects (`stories-media`, `profile-media`) into an `age`-encrypted `storage-objects.tar.age` with per-object SHA-256 digests (`0` plaintext objects left on disk);
   - captures a secret-stripped non-sensitive Auth posture snapshot (`auth-config.json`);
   - verifies an isolated restore target (refusing Primary `reemwkxwtchqsjjmtjuh`) for `auth.users`, `stories-media` privacy, `0` browser/PUBLIC table or function privileges, RLS enabled on every `public` table, `0` enabled feature flags, and byte-for-byte Storage object SHA-256 parity.

A primary-derived recovery acceptance must still execute against a real isolated Supabase project/restore destination with owner credentials. The current CI backup/restore test uses disposable PostgreSQL and does not satisfy this live acceptance gate.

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
