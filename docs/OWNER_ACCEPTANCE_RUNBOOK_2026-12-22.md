# Owner-controlled production acceptance runbook

**Updated:** 26 December 2026  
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

## 3. Primary follow-graph reconciliation (Completed 26 December 2026 via `0035`)

- **Completed:** standalone proposal `supabase/proposals/0034_uuid_native_follow_graph_primary_reconciliation.sql` was superseded by `supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql` (`D6`), which ran under owner authorization on Primary (`reemwkxwtchqsjjmtjuh`) alongside `20261217090000_user_follows_count_sync_v1.sql`.
- Primary now carries the UUID-native `public.user_follows` contract (`follower_id` / `following_id`, `0` rows, `0` browser grants, RLS enabled), matching Staging.
- Keep `0034` as historical audit reference only; **do not re-apply** `0034` against the already-reconciled Primary database.

## 4. Migration provenance & Primary D1..D11 reconciliation

Run:

```bash
npm run audit:migration-provenance
```

`npm run audit:migration-provenance` now compares the post-upgrade Primary (`docs/audit-artifacts/supabase-primary-migrations-2026-12-29.json`, `80` ledger records) and Staging (`docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json`, `102` ledger records) snapshots against active migrations (`100`, including the Mutual Match migrations `20261218120000`..`20261218150000` plus `20261228111211` and `20261228111229`), `supabase/primary-history/` (`12`), and mapped `supabase/proposals/` (`0032`, `0035`, `central_content_authorization_v1`, `0049`, `0050`, `0051`). Both environments resolve with `0` unresolved records (`80/80` Primary with only `39` squashed/superseded baseline files unrecorded individually; `102/102` Staging with `2` post-2026-12-25 active migrations `2026122811*` pending Staging wake). The historical pre-upgrade `2026-12-22` snapshots (`37`/`83`) remain pinned in `scripts/migration-provenance-audit.test.ts` for regression coverage. Note: repo source/deployment gates keep `CONTENT_RELEASE_GATES.mutualMatch = false` and `wrangler.jsonc` `SUPABASE_MUTUAL_MATCH_ENABLED = "false"`, whereas live Primary (`reemwkxwtchqsjjmtjuh`) currently records `mutual_match_v1 = true` with all other `27/28` `server_feature_flags` `false`.

Do not run `supabase db push` or mark migrations applied blindly; continue verifying any future schema changes via reviewed forward migrations and isolated restores first.

## 5. Auth hardening

Already completed via connected Supabase Auth API on both Primary and Staging: `site_url = "https://mindspool.app"`, `uri_allow_list = "https://mindspool.app/**"`, and `mailer_autoconfirm = false`.

Remaining owner-controlled Dashboard actions for both Primary and Staging:

1. Open Authentication settings in the Supabase Dashboard.
2. Locate leaked/breached-password protection (`password_hibp_enabled`, currently `false`) under password security, enable it (upgrade plan if required), and save.
3. Configure custom SMTP (`smtp_host`, currently `null`) so Auth delivery does not rely on default rate-limited project email.
4. Reload and confirm `password_hibp_enabled`, custom SMTP, session policy, and Auth rate limits remain applied on both Primary and Staging.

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

Do not merge PR `#159` (`arena/6d15e837-brain-drain-redit`) into `main` until the final exact commit has all required checks green and the remaining connected-project owner gates above have evidence.

## 9. Deployment remains deferred

Netlify and production API configuration are intentionally untouched. Do not set production feature flags, deploy the API, or promote staging settings as part of this runbook. Deployment requires a separate explicit release authorization after the source, database, security and recovery gates pass.
