# Migration Provenance & Primary Reconciliation (W3)

**Status:** Verified and executed across both connected environments under explicit user authorization (`2026-12-25` Staging -> `102` migrations; `2026-12-26` Primary -> `78` migrations), with `0` unresolved provenance rows (`scripts/migration-provenance-audit.mjs`) and full PGlite rehearsal (`lib/primary-schema-reconciliation.migration.test.ts`). All `28` `server_feature_flags` rows remain strictly `false` on both databases.

---

## 1. Complete Migration Provenance Map (`npm run audit:migration-provenance`)

Running `scripts/migration-provenance-audit.mjs` against `docs/audit-artifacts/supabase-primary-migrations-2026-12-22.json` and `docs/audit-artifacts/supabase-staging-migrations-2026-12-22.json` captures the pre-upgrade baseline (`37/37` Primary, `83/83` Staging, `0` unresolved); post-upgrade snapshots `docs/audit-artifacts/supabase-primary-migrations-2026-12-26.json` (`78/78` resolved, `0` unresolved) and `docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json` (`102/102` resolved, `0` unresolved, `0` missing active files) are pinned in `scripts/migration-provenance-audit.test.ts`:

| Project Snapshot | Total Ledger Rows | Exact Active Match | Name-Match (Timestamp Drift) | Archived (`supabase/primary-history/`) | Ledger-Only (`YYYYMMDDHHMMSS_NNNN_slug` / Proposals / Aliases) | Unresolved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Primary pre-upgrade (`2026-12-22`)** | **37** | 7 | 17 | 12 | 1 (`20261125232116_identity_map_storage`) | **0** |
| **Primary post-upgrade (`2026-12-26`)** | **78** | 7 | 17 | 12 | 42 (`0035`, `35` active prefixed, `5` proposals, `1` retired) | **0** |
| **Staging pre-upgrade (`2026-12-22`)** | **83** | 0 | 22 | 0 | 61 (`59` double-timestamp, `2` aliases) | **0** |
| **Staging post-upgrade (`2026-12-25`)** | **102** | 0 | 36 | 0 | 66 (`59` double-timestamp, `2` aliases, `5` proposals) | **0** |

### Why Primary Supabase Branch `main` (`ab279bd1-fc88-4332-97f4-763ae6b7a314`) Shows `MIGRATIONS_FAILED`
`supabase/migrations/` uses `0001..0066` clean-install sequence prefixes, while Primary bootstrapped on `20261105*` (`supabase/primary-history/`) and later pushed timestamped migrations (`20261213*`..`20261215*`, plus the `20261226*` reconciliation wave). The separate Supabase dev branch `ab279bd1-fc88-4332-97f4-763ae6b7a314` remains `MIGRATIONS_FAILED` and requires an authorized owner branch inspection/reset workflow after direct-TCP bundle backup.

---

## 2. Live Primary Divergences & Hidden Trigger/Constraint Traps Discovered Read-Only (`reemwkxwtchqsjjmtjuh`)

Read-only catalog inspection of Primary (`reemwkxwtchqsjjmtjuh`) surfaced **5 critical live blockers** that would break naive execution of `0037`, `0038`, `20261213133000`, `20261213170000`, or `20261215120000`:

1. **`D10` (`private.*` RLS policy dependency blocker):** Seven `{authenticated}` RLS policies on `public.communities`, `public.community_members`, and `public.reports` still invoke `private.is_community_admin(text)` / `private.is_moderator()`, preventing `REVOKE USAGE ON SCHEMA private FROM authenticated`.
2. **`D5` (`communities` / `community_members` trigger & constraint trap):**
   - Primary has legacy trigger `on_community_created` calling `public.handle_new_community()`, which unconditionally inserts/updates `community_members.role = 'owner'` after `INSERT` on `communities` — colliding directly with `create_community_v1()` (`'steward'`).
   - Primary has `community_members_role_check CHECK (role IN ('owner', 'admin', 'moderator', 'member'))` (with 1 live `'owner'` row!), which crashes if `'member'` is updated to `'contributor'` without first migrating roles and updating the constraint.
   - Primary's `sync_community_member_count()` counts all rows in `community_members`, including `'pending'` join requests.
3. **`D6` (`user_follows` text schema + legacy policies):** Primary has empty `text` `(follower_id, followee_id)` with 3 `{authenticated}` RLS policies referencing `followee_id`.
4. **`D7` (`habits.completion_log` JSONB + nullable `author_id`):** Primary has `completion_log jsonb DEFAULT '[]'::jsonb` and `author_id uuid` nullable with `ON DELETE SET NULL`. `0035` fails closed if any `author_id` is NULL and transforms `completion_log` in-place via `IMMUTABLE STRICT` `private.jsonb_array_to_text_array_v1(jsonb)` (using `WITH ORDINALITY` and all privileges revoked from `PUBLIC`/`anon`/`authenticated`/`service_role`) to comply with PostgreSQL's restriction on subqueries in column transform expressions while preserving existing entries.
5. **`D11` (Duplicate `auth.users` trigger + `handle_new_user()` `search_path`):** Primary fires **both** `handle_new_user` and `on_auth_user_created` triggers on `auth.users INSERT`, calling `handle_new_user()` without UUID collision fallback.

---

## 3. Verified Primary Upgrade Sequence (Rehearsed in PGlite & Executed Live on 26 December 2026)

Rehearsed end-to-end in `lib/primary-schema-reconciliation.migration.test.ts` and executed on Primary (`reemwkxwtchqsjjmtjuh`) under explicit owner authorization (`78` total migrations in `docs/audit-artifacts/supabase-primary-migrations-2026-12-26.json`, `0` unresolved, `100%` legacy data preserved):

1. **Pre-reconcile Primary (`0035`):** Applied `supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql` (`D5`, `D6`, `D7`, `D10`, `D11`; normalized `demo-circle` to `privacy: 'public'`, `member_count: 1`, `community_members` to `'steward'`/`'active'`).
2. **Apply missing canonical repository migrations (`35` files, in order):**
   - `0039` -> `0040` -> `0041` -> `0042` -> `0043` -> `0047` -> `0051` -> `0054` -> `0057` -> `0058` -> `0059` -> `0060` -> `0061` -> `0062` -> `0063` -> `0064` -> `0066`
   - `20261213133000` -> `20261213170000` -> `20261213190100` -> `20261214110000` -> `20261214113300` -> `20261214124000` -> `20261215120000` -> `20261216150000` -> `20261217090000` -> `20261218120000` -> `20261218130000` -> `20261218140000` -> `20261218150000` -> `20261221140000` -> `20261221150000` -> `20261222120000` -> `20261222180000` -> `20261222190000`
3. **Post-upgrade hardening & verification proposals (`5` proposals):**
   - Applied `supabase/proposals/central_content_authorization_v1.sql`, `supabase/proposals/0032_brain_collaboration_fk_indexes_v1.sql`, `supabase/proposals/0049_post_20261222_fk_indexes_v1.sql`, `supabase/proposals/0050_community_members_insert_policy_hardening_v1.sql`, and `supabase/proposals/0051_primary_post_reconciliation_fk_indexes_v1.sql` (`4` post-upgrade FK indexes for `mentorship_operations`, `tiered_post_votes`, and `topic_authority_grants`, bringing Primary to `0` unindexed FKs).
   - Still pending owner maintenance session: `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql` (cannot run via `postgres` connector role), Auth HIBP + SMTP, direct-TCP `backup:supabase:bundle` + isolated `verify:supabase:restore`, and dev branch `ab279bd1` sync.
4. **Do NOT apply prematurely:**
   - Never apply `0023`/`0026` (retired Firebase identity map; table retired cleanly by `20261214110000`).
   - Keep `0029`, `0030`, `0031` unapplied until their individual product gates are cleared (`AGENTS.md`).
   - Keep all `28` `server_feature_flags` rows (`enabled = false`) strictly disabled until two-account staging acceptance passes (`scripts/acceptance-two-account.ts`).

---

## 4. Verified Staging Upgrade Sequence (`gscuwaoyipuujkbvdefr`)

Staging previously held `0001..0066` + `20261213121431`..`20261215135240` (`83` ledger entries in `docs/audit-artifacts/supabase-staging-migrations-2026-12-22.json`) and has since been upgraded on **25 December 2026** across all `15` pending active migrations plus `0032`, `central_content_authorization_v1`, `0049`, and `0050` (`102` total ledger records in `docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json`, `0` unresolved / `0` missing active migrations):
- Sequence applied: `20261213133000` -> `20261214110000` -> `20261214113300` -> `20261215140000` -> `20261216150000` -> `20261217090000` -> `20261218120000` -> `20261218130000` -> `20261218140000` -> `20261218150000` -> `20261221140000` -> `20261221150000` -> `20261222120000` -> `20261222180000` -> `20261222190000`, followed by `0032`, `central_content_authorization_v1`, `0049`, and `0050` (`0033` remains pending an owner `supabase_admin` session; all `28` `server_feature_flags` including `mutual_match_v1` remain `false`).


## 5. Read-only Primary ledger refresh — 29 December 2026

A read-only Supabase migration-ledger query on 29 December 2026 returned **80 Primary entries**, ending at `20261228111229_handshake_trust_limits_v1`. The dated export is `docs/audit-artifacts/supabase-primary-migrations-2026-12-29.json`; the default offline provenance audit now uses this newer Primary export and the last successfully captured Staging export from 25 December 2026.

The two Primary ledger entries added after the 26 December snapshot are:

- `20261228111211_mutual_match_candidates_v2`
- `20261228111229_handshake_trust_limits_v1`

The repository had no matching SQL filenames. A read-only catalog inspection recovered the current `public.mutual_match_candidates_v2` and updated `public.mutual_handshake_v1` definitions. Their behavior is now represented by same-version migration files and covered by the PGlite migration acceptance suite. This is a **catalog-derived source reconstruction**, not recovery of the original SQL bytes; the Supabase migration ledger stores version/name, not a source checksum. The reconciliation closes the filename/ledger gap but does not establish byte-for-byte provenance of the original operator-applied SQL.

Catalog checks on Primary confirmed that `mutual_handshakes` has RLS enabled, no browser-role table grants, and no policies; the mutual-match candidate and handshake RPCs are executable by `service_role` (and the database owner), not `anon` or `authenticated`. The current `mutual_handshake_v1` definition checks bilateral opt-in/discoverability, blocks, a 30-day account-age threshold, and a maximum of two trust-increasing confirmations per account in a rolling seven-day window.

The Staging live migration-ledger read timed out during this refresh. Its 25 December export remains the last verified snapshot (**102 entries**); it must not be described as a 29 December live verification. No Supabase migration, Auth setting, feature flag, project branch, or production deployment was changed during this refresh.
