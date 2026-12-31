# Supabase live recheck — 29 December 2026

**Scope:** read-only verification of the Brain Drain Primary Supabase project. Staging is no longer part of the Brain Drain delivery plan at the user's direction; its separate deletion is not exposed by the connected Supabase integration.

## Primary project

- Project: `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`)
- Status: `ACTIVE_HEALTHY`
- Database: PostgreSQL 17.12
- Migration ledger: 80 records; latest recorded entries include `20261228111211` (`mutual_match_candidates_v2`) and `20261228111229` (`handshake_trust_limits_v1`).
- Public tables: 84; RLS enabled on all 84.
- Supabase Security Advisor reports `auth_leaked_password_protection` as a warning: leaked-password/HIBP protection is disabled.
- Server feature flags: 28 total; 27 disabled and `mutual_match_v1` enabled.

### RLS/no-policy interpretation

The live advisor lists 53 RLS-enabled tables without policies. A separate catalog query confirmed zero direct table grants to either `anon` or `authenticated` in the public schema. It also confirmed that each of the 53 no-policy tables denies SELECT, INSERT, UPDATE and DELETE to both browser roles. These tables are deny-by-default through the Data API. Do not add blanket policies merely to silence the advisor; any future policy must be based on a documented user-facing access requirement and tested with separate accounts.

### Feature interlock

The live database has `server_feature_flags.mutual_match_v1 = true`, while the repository release gate and Cloudflare setting are documented as false. This remains a production release blocker. No flag was changed during this recheck. Keep the feature unavailable until the owner-approved reconciliation has been applied and independently verified against the exact release candidate.

### ACL proposal 0033

The connected SQL executor is `postgres`; `pg_has_role(current_user, 'supabase_admin', 'member')` returned false. The repository proposal `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql` explicitly requires a role able to alter default privileges for `supabase_admin` and must be run only after a verified backup in an approved maintenance window. It was not applied. Do not weaken its preflight or attempt partial application through the less-privileged connector.

### Development branch

Supabase lists development branch `ab279bd1-fc88-4332-97f4-763ae6b7a314` (`main`) as `MIGRATIONS_FAILED`. The available branch listing does not expose the underlying migration failure detail. No reset, rebase, migration repair, or data-discard operation was attempted. Obtain the exact failure output and reconcile it against the 80-record Primary ledger and the repository provenance report before proposing a recovery action.

## Staging scope decision

The user has directed that `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`) is not wanted and may be deleted. Staging provisioning and signed-JWT acceptance are therefore removed from the delivery plan. The connected Supabase integration exposes project listing, inspection, pause and restore actions, but no project-deletion action. No deletion or substitute pause was performed. An authorized project owner must delete this exact Staging project through the Supabase Dashboard. Do not delete or modify Primary (`reemwkxwtchqsjjmtjuh`).

## Owner-controlled tasks still required

1. Enable leaked-password/HIBP protection in Auth and verify the resulting Auth configuration.
2. Configure custom SMTP through the secure Supabase Dashboard or Management API path. Do not share SMTP credentials in chat, issues, or source control. Recheck the actual saved SMTP state after configuration; the current Supabase integration does not expose an Auth-config read/write action in this session.
3. Apply proposal 0033 from an authorized `supabase_admin`/database-owner session after a verified backup; then rerun catalog postconditions.
4. Diagnose and recover the failed Primary development branch without resetting or discarding data.
5. Reconcile the live `mutual_match_v1` flag with the repository and Cloudflare release interlocks without exposing the feature.
6. Complete a Primary-derived encrypted PostgreSQL + Auth + Storage backup/restore rehearsal.
7. Verify live Cloudflare Worker/Static Assets, bindings, secrets, DNS, TLS, health, auth, API, rate limits, logs, alerts and rollback.
8. Configure and verify GitHub `main` branch protection/ruleset and required Actions variables/secrets.
9. Complete keyboard, screen-reader, contrast, responsive and physical-device accessibility acceptance.
10. Record owner sign-off, rollback target, backup timestamp and release candidate SHA before production release.

## Automated evidence — 29 December 2026

- PR #159 integration head `89af5c5f56238929317e6805b80abf190b0c1704`: exact-head CI run `52486189744` passed all 8 jobs, including Chromium/Firefox/WebKit E2E and Docker build/runtime smoke.
- PR #165 documentation head `a6328eabd10ee8821d0eb527b7e73b29b1905a46`: run `52497743595` has passed lint, typecheck, unit/integration tests, RPC contract audit, migration provenance audit, dependency security audit, production build, bundle budget, Netlify artifacts/functions, Cloudflare Worker dry-run/local smoke, mutual-match handshake, UUID follow counter, TSRG snapshot concurrency, binary comment vote, and encrypted PostgreSQL backup/isolated restore.
- Browser E2E (Chromium + Firefox + WebKit) was still running at the time of this report update. Docker is skipped by this push-branch workflow condition; the separate PR #159 exact-head run passed Docker build/runtime smoke.
- PR #159 remains open and unmerged; PR #165 remains documentation-only and draft.
- CI's disposable PostgreSQL backup/restore is not a Primary-derived PostgreSQL + Auth + Storage restore. CI cannot certify live Supabase, Cloudflare or physical-device acceptance.

## Change and release safety

This recheck changed no database rows, schema, migration ledger, RLS policy, ACL, Auth setting, feature flag, secret, Cloudflare setting, deployment, or Primary user data. No staging project deletion was performed because the connected integration has no project-delete action. Do not merge or deploy until the remaining gates have direct evidence and the owner explicitly approves release.
