# Primary Supabase security remediation — 13 December 2026

## Scope

This is a verified record of six forward-only, privilege/schema-location and fail-closed feature-control migrations applied to both connected Supabase projects:

- Primary: `BRAIN DRAIN REDIT` (`reemwkxwtchqsjjmtjuh`)
- Staging: `BRAIN-DRAIN-STAGING` (`gscuwaoyipuujkbvdefr`)

No application data rows were selected or changed. No user content, credentials, tokens or storage objects were read. The migrations change function execution privileges, move policy helpers and the legacy Firebase provisioner into a non-public schema, pin one trigger helper's search path, move the pg_trgm extension, restrict direct content-table access, and disable the legacy identity-map runtime path. Existing trigram indexes were preserved.

## Applied migration ledger entries

| Project | Version | Name |
|---|---:|---|
| Primary | 20261213121445 | revoke_legacy_security_definer_execute |
| Primary | 20261213121553 | move_policy_helpers_to_private_schema |
| Primary | 20261213121710 | move_pg_trgm_to_extensions |
| Primary | 20261213122237 | restrict_direct_content_table_access |
| Primary | 20261213122553 | disable_legacy_firebase_identity_provisioner |
| Primary | 20261213123459 | create_server_feature_flags_default_off |
| Staging | 20261213121431 | revoke_legacy_security_definer_execute |
| Staging | 20261213121546 | move_policy_helpers_to_private_schema |
| Staging | 20261213121705 | move_pg_trgm_to_extensions |
| Staging | 20261213122232 | restrict_direct_content_table_access |
| Staging | 20261213122548 | disable_legacy_firebase_identity_provisioner |
| Staging | 20261213123503 | create_server_feature_flags_default_off |

Repository counterparts use the exact primary ledger versions: `20261213121445_revoke_legacy_security_definer_execute.sql`, `20261213121553_move_policy_helpers_to_private_schema.sql`, `20261213121710_move_pg_trgm_to_extensions.sql`, `20261213122237_restrict_direct_content_table_access.sql`, and `20261213122553_disable_legacy_firebase_identity_provisioner.sql`, and `20261213123459_create_server_feature_flags_default_off.sql`. Staging has same-name entries with slightly different generated timestamps; do not repair or rewrite either live ledger by hand.

## Verified primary results

### Legacy SECURITY DEFINER execution

- Before remediation, 19 public-schema SECURITY DEFINER functions were executable by `anon` and `authenticated`.
- The first migration revoked `EXECUTE` from `PUBLIC`, `anon` and `authenticated` for the identified legacy function set.
- The two functions required by existing authenticated RLS policies, `is_community_admin(text)` and `is_moderator()`, were moved to schema `private` with `ALTER FUNCTION ... SET SCHEMA`. This preserves their function OIDs and the dependent policies.
- `authenticated` has USAGE on `private` and EXECUTE on these two helpers. `anon` has neither.
- Catalog verification confirmed that all seven dependent community/report policies now reference `private.is_community_admin` or `private.is_moderator`.
- The other 17 legacy functions have no anonymous or authenticated EXECUTE privilege. Trigger functions remain attached to their existing triggers.

### Search path and extension

- `public.touch_updated_at()` now has `search_path=pg_catalog`.
- `pg_trgm` is now installed in `extensions`, not `public`.
- Five existing trigram indexes remain present after the extension move.
- A targeted catalog search found no application-defined function, view or materialized view referencing `similarity`, `word_similarity` or `show_trgm`.

### Default-off server feature flags

- Primary lacked `public.server_feature_flags`; the migration added the same minimal registry to primary and normalized staging.
- 26 known flags were inserted with `enabled=false`; existing values are preserved on conflict.
- RLS is enabled. Only `service_role` can SELECT; anon/authenticated and service-role writes are revoked. This is a kill-switch registry, not a release approval.
- Source-owned gates remain the final non-overridable interlock. No feature was enabled.

### Supabase Auth-only identity path

- The active API verifies Supabase Auth bearer tokens and uses the verified Supabase UUID directly; `api-server/src/middleware/identity-map.ts` no longer looks up or provisions a Firebase subject.
- `package.json` has no Firebase runtime dependency.
- Staging's legacy `provision_firebase_identity(text)` SECURITY DEFINER function was moved into `private` and EXECUTE was revoked from PUBLIC, anon, authenticated and service_role. Primary did not contain that function.
- The legacy `user_identity_map` table remains only for historical/audit compatibility. All privileges were revoked from PUBLIC, anon, authenticated and service_role in both projects. The table was not dropped and no historical rows were inspected.

### Supabase security advisor

After these changes, the primary project's security advisor no longer reports exposed SECURITY DEFINER functions or an extension installed in `public`. One warning remains:

- Leaked-password protection is disabled in Supabase Auth. This is an Auth project setting, not a SQL schema setting, and the connected Supabase toolset does not expose an Auth-config update action. Enable it in the Supabase Dashboard under Authentication > Security and rerun the advisor.

## Important release blockers not addressed by these migrations

These security changes do not authorize shared feed or live TSRG. The primary database still has an older schema than staging and the repository migration chain:

- Primary has 37 public tables; staging has 58.
- Primary is missing 25 staging tables, including `server_feature_flags`, `stories`, `story_media_upload_registry`, `story_media_cleanup_jobs`, `weighted_vote_revisions`, `weighted_vote_operations`, `tiered_post_votes`, and several TSRG/mentorship operation tables.
- Primary has four legacy tables absent from staging: `app_admins`, `reports`, `follows`, and `personality_tests`.
- Primary `posts` has no audience/visibility or Circle association column; `comments` has no audience scope.
- No bilateral block model or moderation-action state table was found in primary.
- Primary `reactions.target_type` still permits `post`, `comment`, `check_in` and `brain`; it is not the weighted post-only model.
- Shared feed, Following, shared Circles, shared Stories, shared comments, weighted voting, binary comment voting, live TSRG and Brain collaboration remain disabled by source-owned gates.

Do not apply the repository migration chain blindly to primary. The primary's recorded migration history is timestamped and does not correspond one-to-one with the repository's 0001–0066 files. Before a structural migration, reconcile actual table definitions, constraints, function bodies, triggers, policies, grants and all writers; verify an encrypted backup and isolated restore; then test the exact forward migration against a disposable clone of primary.

## Validation boundaries

- All six migrations executed successfully on primary and staging.
- Primary catalog checks confirmed the intended grants, policy references, search-path setting, extension schema and existing trigram index count.
- Supabase security advisor completed after the changes.
- This is not a full application deployment, backup/restore rehearsal, two-account end-to-end authorization test, or release approval.
