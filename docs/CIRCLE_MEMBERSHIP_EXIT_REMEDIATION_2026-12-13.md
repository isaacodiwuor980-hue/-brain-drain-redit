# Circle membership exit compatibility — 13 December 2026

## Applied migration

`20261213124411_legacy_circle_membership_exit_v1.sql` was applied to primary; staging recorded the same migration name as `20261213124406`.

Primary had the older schema:
- `community_members.role` values: owner, admin, moderator, member.
- No `membership_status` column.
- `communities.created_by` identifies the original owner.
- `community_member_count_sync` trigger recalculates `member_count` after membership insert/delete.

Staging already had `leave_community_v1` and `transfer_community_stewardship_v1` using steward/contributor roles and `membership_status`. The migration preserves those existing function bodies and only normalizes grants. On primary, it creates compatible implementations for the legacy schema.

## Function behavior on primary

- `leave_community_v1`: returns `not_found`, `not_member`, `steward_transfer_required`, or `left`. Owners must transfer ownership before leaving. Non-owner memberships are deleted; the existing trigger updates the member count.
- `transfer_community_stewardship_v1`: only the current owner can transfer to another existing member. The previous owner becomes admin, the target becomes owner, and `communities.created_by` is updated. The community row and both membership rows are locked in a stable order.
- Both functions are SECURITY DEFINER and executable only by `service_role`. The API route authenticates the caller and passes the verified Supabase UUID; the browser never receives the service-role key.

## Route behavior

- Circle discovery, creation, joining, member listing and other management routes remain disabled by source and database gates.
- Leaving remains available while those gates are off.
- Ownership transfer also remains available while those gates are off, because an owner must be able to transfer before leaving.
- Both exit routes require Supabase authentication and mapped Supabase identity, and return `Cache-Control: no-store`.

## Validation

- The exact migration SQL and primary legacy function behavior were exercised inside a transaction on primary. Synthetic users and a synthetic Circle were created, ownership was transferred, the former owner left, the remaining owner was prevented from leaving without another transfer, and the transaction was rolled back.
- Staging's existing steward/contributor implementation was exercised in a separate transaction with synthetic users and a Circle, then rolled back.
- Catalog checks on both projects confirmed anon/authenticated cannot execute either function and service_role can.
- No real user rows were changed.

This compatibility layer does not enable Circle discovery or joining, add post-to-Circle associations, or reconcile the broader primary schema gap.
