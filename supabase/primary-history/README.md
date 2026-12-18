# Primary migration source archive

**Reference-only archive. Do not run these files as migrations.**

These eight SQL files are exact source statements recovered from the connected primary project's
`supabase_migrations.schema_migrations.statements` records on 16 December 2026. Their original
versions and names are retained in each filename.

They are stored outside `supabase/migrations/` intentionally. They are not a proposed replay,
baseline, repair command, or substitute for comparing the primary and staging schemas. The
primary project has a separate, divergent migration ledger from staging, and the canonical
repository currently contains later files with overlapping names and different timestamps.
Copying these files into the executable migration directory or marking versions as applied
without a complete object-by-object comparison could cause duplicate or destructive changes on
a fresh branch.

Before using this archive to repair migration history:

1. Compare each archived statement against its historical schema effect and the current
   primary catalog.
2. Establish a primary-derived database, Auth, and Storage backup and verify an isolated restore.
3. Reconcile primary and staging migration ledgers independently.
4. Design one reproducible migration strategy for fresh environments and Supabase development
   branches.
5. Test the strategy on an isolated copy before any connected database change.

No connected database, migration ledger, feature flag, or deployment was changed when this
archive was created.
