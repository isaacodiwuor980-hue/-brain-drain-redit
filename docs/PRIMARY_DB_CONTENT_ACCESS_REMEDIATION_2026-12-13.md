# Direct content-table access remediation — 13 December 2026

## Applied changes

Migration `20261213122237_restrict_direct_content_table_access.sql` was applied to both primary and staging.

| Project | Applied version | Name |
|---|---:|---|
| Primary `reemwkxwtchqsjjmtjuh` | 20261213122237 | restrict_direct_content_table_access |
| Staging `gscuwaoyipuujkbvdefr` | 20261213122232 | restrict_direct_content_table_access |

The browser's application-data client uses the same-origin API server. The browser's Supabase client is limited to the Auth HTTP API and uses the publishable key; it does not query public database tables. The API server uses its server-only service-role key. Therefore direct browser PostgREST access to the selected content tables is not part of the current application contract.

The migration:
- removed the globally readable SELECT policies from `profiles`, `posts`, `comments`, `reactions`, `communities` and `community_members`;
- revoked all direct table privileges from `PUBLIC`, `anon` and `authenticated` on those six tables;
- explicitly preserved all table privileges for `service_role`;
- left RLS enabled.

The profile table contained `personal_details` and `family` JSONB columns. Its previous global SELECT policy made those fields available through direct PostgREST selection. The new grant boundary blocks that direct access.

## Verification on primary

Catalog checks after migration confirmed for all six tables:

| Table | anon SELECT | authenticated SELECT | service_role SELECT | broad SELECT policy |
|---|---:|---:|---:|---:|
| profiles | false | false | true | false |
| posts | false | false | true | false |
| comments | false | false | true | false |
| reactions | false | false | true | false |
| communities | false | false | true | false |
| community_members | false | false | true | false |

Supabase security advisor completed. The only remaining warning category is Auth leaked-password protection disabled.

## Related Supabase Auth-only hardening

A separate migration, `20261213122553_disable_legacy_firebase_identity_provisioner.sql`, moved staging's legacy Firebase identity provisioner into `private` and revoked all runtime execution grants. Primary did not contain the provisioner. The `user_identity_map` table remains for audit/history but has no privileges for anon, authenticated or service_role in either project. Active identity is the verified Supabase Auth UUID.

## Application implications

- The API server's service-role reads/writes remain available. They still require explicit route-level identity, ownership, audience, block, membership and moderation authorization because service_role bypasses RLS.
- Direct PostgREST queries from anon/authenticated roles to these six tables are intentionally denied.
- Shared feed, comments, reactions, profile discovery and Circle reads must use reviewed API routes.
- Do not restore browser table grants as a workaround for a broken route. Fix the API contract and its authorization tests instead.

## Release boundary

This does not provide the missing post visibility, Circle association, bilateral blocks, moderation state or shared Story schema. It does not make the current service-role feed safe. Keep shared content and live TSRG release gates off until the schema, API authorization, stable snapshots and connected two-account acceptance tests are complete.
