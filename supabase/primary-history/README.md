# Primary migration source archive

**Reference-only archive. Do not run these files as migrations.**

This directory now contains twelve exact SQL statement archives recovered from the connected
primary project's `supabase_migrations.schema_migrations.statements` records on 16 and
22 December 2026. Their original versions and names are retained in each filename.

Four additional historical statements were recovered on 22 December 2026:
- `personality_tests_enable_rls`
- `revoke_public_browser_truncate`
- `user_follows_follower_write_policy`
- `brain_detail_snapshot`

One historical identity-mapping record was intentionally not copied into this archive because
that retired path must not be reintroduced into the current Supabase-only architecture. Its
ledger record remains visible in the dated provenance snapshot.

These files are stored outside `supabase/migrations/` intentionally. They are not a proposed
replay, baseline, repair command, or substitute for comparing primary and staging schemas.
The primary project has a separate, divergent migration ledger from staging, and the canonical
repository contains later files with overlapping names and different timestamps.

Before using this archive to repair migration history:

1. Compare each archived statement against its historical schema effect and the current
   primary catalog.
2. Establish a primary-derived database, Auth and Storage backup and verify an isolated restore.
3. Reconcile primary and staging migration ledgers independently.
4. Design one reproducible migration strategy for fresh environments and Supabase development
   branches.
5. Test the strategy on an isolated copy before any connected database change.

No connected database, migration ledger, feature flag, or deployment was changed when this
archive was extended.
