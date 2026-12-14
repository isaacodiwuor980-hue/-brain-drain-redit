# Retired identity bridge cleanup — 14 December 2026

## Source-only status

Migration 20261214110000_retire_legacy_identity_bridge.sql is a forward-only cleanup proposal. It has not been applied to primary or staging. No connected data or schema was changed.

The active API verifies Supabase Auth sessions and uses the verified Supabase UUID as the canonical application identity. The active identity middleware validates UUID format and does not query a secondary mapping table.

## Read-only connected preflight

Catalog checks and rollback-only rehearsal on primary and staging found:
- public.user_identity_map exists in both projects.
- The aggregate row count is zero in both projects.
- The public provisioner function is absent in both projects.
- The private-schema provisioner exists only in staging.
- No external table/view dependency was discovered; catalog dependencies were limited to the table's own constraints, default, row type and storage objects.
- The exact migration ran successfully inside an explicit transaction on both projects; the in-transaction check observed the table and both function locations dropped. Both transactions were rolled back, leaving the original schema in place.
- Both project schemas and migration histories differ. Primary has 23 migration records and staging 75 at the time of this check.

No mapping values or user account rows were read.

## Migration safety

The proposed migration:
1. Acquires ACCESS EXCLUSIVE on the mapping table before checking its row count, preventing a concurrent insert from racing between the check and the drop.
2. Aborts when any mapping row is present.
3. Drops only the exact, retired function signatures.
4. Uses DROP TABLE RESTRICT rather than CASCADE.
5. Runs in one transaction, so an unexpected dependency or failed precondition rolls back all preceding DDL.

Synthetic PGlite tests cover the empty-table path, non-empty abort/rollback, external-view dependency rejection, idempotency and lock-before-count ordering.

## Release gates

- Run exact-head CI and review the migration against the target project's exact current catalog.
- Complete an encrypted primary backup and isolated restore before applying any DDL.
- Reconcile the primary and staging migration ledgers independently. Do not replay one project's migration history on the other.
- Verify that no external writer, scheduled job or administrator still depends on the retired mapping.
- Obtain an approved migration window and preserve the rollback/recovery plan.

**Decision:** safe to retain as a reviewed source proposal, not authorized for connected application. The migration must remain unapplied until backup, writer inventory and migration-ledger gates are complete.
