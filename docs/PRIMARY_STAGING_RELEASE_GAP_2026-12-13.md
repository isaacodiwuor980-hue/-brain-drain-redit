# Primary/staging release-gap inventory — 13 December 2026

## Scope

Read-only catalog query against the connected primary and staging Supabase projects. This records table columns and the presence of selected objects only. It is not a complete schema, RLS, grant, index, trigger, function-owner, Storage-policy or backup/restore audit. No database rows or schema objects were changed by this inventory.

## Verified differences

| Area | Primary | Staging |
|---|---|---|
| `posts` | Has `brain_id`, content, topic, media, timestamps and counts; no audience/visibility or Circle association column | Same relevant gap: no audience/visibility or Circle association column |
| `comments` | Has `is_deleted`; no `edited_at`, `deleted_at` or `is_pinned` | Has `edited_at`, `deleted_at` and `is_pinned` |
| `communities` | Legacy columns including `is_private`; no `privacy`, `is_active`, charter or language fields | Newer fields include `privacy`, `is_active`, `charter_scope`, `charter_mission`, `category`, `language` and `location` |
| `community_members` | `community_id`, `user_id`, `role`, `joined_at`; no `membership_status` | Includes `membership_status` |
| `stories` | Table not present in the inspected public schema | Present with `visibility`, `attachments`, `brain_id`, `expires_at` and owner fields |
| `reactions` | No `tier` or `reaction_tier_source` columns | Includes both columns |
| `post_flag_state` | Missing | Present |
| `tiered_post_votes` | Missing | Present |
| `tiered_comment_votes` | Missing | Missing |
| `server_feature_flags` | Present | Present |

## Missing selected authorization/data structures

The following selected objects were absent from both inspected public schemas:

- `user_blocks` / `post_blocks`
- `content_reports` and `moderation_actions`
- `post_visibility`
- `post_circles` / `circle_posts`
- `feed_personalization_preferences` and `feed_interest_topics`
- `tiered_comment_votes`

The inventory does not prove that equivalent functionality exists under another object name or schema; a complete catalog and route-writer audit remains required.

## Security and performance advisor follow-up

- Both projects reported no critical security findings at the time of the check.
- Primary has one Auth warning: leaked-password protection is disabled. This is an Auth Dashboard setting; the connected Supabase tools do not expose a supported in-chat control for it.
- Primary initially reported 31 RLS initialization-plan warnings, 9 multiple-permissive-policy warnings and 3 unindexed foreign keys. Forward-only migrations `optimize_auth_rls_initplans` and `index_missing_fk_columns` were applied to both projects. Re-query confirms zero direct `auth.uid()` RLS expressions and zero unindexed foreign-key warnings on both projects.
- Primary now reports 9 multiple-permissive-policy warnings and 88 unused indexes. Staging reports zero performance warnings and 44 unused indexes. Multiple permissive policies need semantic consolidation review; unused indexes should not be dropped based on zero-traffic/test-only statistics.
- Primary's `app_admins` table had RLS enabled but no policies while stale DML grants remained for anon and authenticated. Migration `revoke_app_admins_browser_grants` was applied to both projects (a no-op on staging because the table is absent). Follow-up privilege verification on primary confirms anon/authenticated DML is false and service_role retains its existing access.

## Release consequences

1. **Shared feed and TSRG remain disabled.** A service-role feed read bypasses RLS. Neither database has the required audience/visibility, Circle association, bilateral-block and moderation model. The source-owned shared-feed and TSRG release gates must remain false.
2. **Shared Stories remain disabled.** Staging has a Story schema and media workflow; primary does not have the Story table in the inspected public schema. Do not promote shared Story writes or media reads until ordered migration, Storage bucket/policies, signed URL, expiry, deletion and owner-isolation checks pass on an isolated restore and staging.
3. **Circles remain disabled for discovery/joining.** Primary and staging have incompatible membership/role schemas. The 13 December exit compatibility migration addresses only owner transfer/leave and does not reconcile the full Circle feature.
4. **Weighted voting is not production-ready.** Staging has a tiered post-vote table; primary does not. Neither has a binary comment-vote table in the inspected schema. Do not enable comment vote or infer historical default tiers as explicit user stakes.
5. **Real Human Coordination remains gated.** Brain snapshot-CAS and Git-style collaboration proposals need the reconciled primary schema, isolated restore, real two-account owner/expert authorization, revocation, stale-head conflict, and recovery acceptance. Private attachments remain excluded pending a signed private-media path.

## Next required sequence

1. Capture and verify an encrypted primary backup; restore into an isolated PostgreSQL 17 environment.
2. Compare the complete ordered migration ledger and every table, constraint, index, trigger, RLS policy, effective grant, function body/owner/search path and Storage policy against the repository.
3. Reconcile primary and staging using forward-only migrations; do not blindly replay staging-only migrations into primary.
4. Implement centralized authorization for every service-role content read/write and receipt replay.
5. Add audience/visibility, Circle association, block and moderation structures with migration, concurrency and two-account tests.
6. Rehearse rollback and restore; only then run owner-approved staging deployment and acceptance tests.
7. Enable one feature at a time, with source, deployment and database gates all explicitly approved.

**Release status: not production-ready.** The inventory confirms why current feature gates are necessary; it does not authorize enabling them.
