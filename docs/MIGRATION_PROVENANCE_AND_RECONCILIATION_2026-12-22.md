# Migration Provenance & Primary Reconciliation (W3)

**Status:** Verified offline via deterministic provenance audit (`37/37` Primary, `83/83` Staging, `0` unresolved) and PGlite live-Primary upgrade rehearsal (`lib/primary-schema-reconciliation.migration.test.ts`).  
**Connected DB rule (`AGENTS.md` §2):** No live Supabase project was mutated; `0035_primary_schema_reconciliation_d1_d11_v1.sql` remains under `supabase/proposals/` until an isolated Primary backup restore passes and the owner opens a maintenance window.

---

## 1. Complete Migration Provenance Map (`npm run audit:migration-provenance`)

Running `scripts/migration-provenance-audit.mjs` against `docs/audit-artifacts/supabase-primary-migrations-2026-12-22.json` and `docs/audit-artifacts/supabase-staging-migrations-2026-12-22.json` accounts for **100% of all ledger rows (`0` unresolved)**:

| Project | Total Ledger Rows | Exact Active Match | Name-Match (Timestamp Drift) | Archived (`supabase/primary-history/`) | Double-Timestamp Active (`YYYYMMDDHHMMSS_NNNN_slug`) | Sequence-Renumbered Alias | Retired Legacy Record | Unresolved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Primary (`reemwkxwtchqsjjmtjuh`)** | **37** | 7 | 17 | 12 | 0 | 0 | 1 (`20261125232116_identity_map_storage`) | **0** |
| **Staging (`gscuwaoyipuujkbvdefr`)** | **83** | 0 | 22 | 0 | 59 | 2 (`0046->0047`, `0048->0051`) | 0 | **0** |

### Why Primary Supabase Branch `main` Shows `MIGRATIONS_FAILED`
`supabase/migrations/` uses `0001..0066` clean-install sequence prefixes, while Primary bootstrapped on `20261105*` (`supabase/primary-history/`) and later pushed timestamped migrations (`20261213*`..`20261215*`). Neither connected ledger should be hand-edited or reset until the owner-approved cutover window.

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

## 3. Verified Primary Upgrade Sequence (Rehearsed in PGlite)

Executed and verified in `lib/primary-schema-reconciliation.migration.test.ts` on a live-Primary baseline (`16` posts, `1` deleted comment, `6` reactions, `1` private Circle with `1` `'owner'` member, `0` `user_follows`, `7` `private.*` policies, `27/27` disabled feature flags, plus synthetic non-empty `habits.completion_log` JSONB row verification):

1. **Isolated backup & restore gate (W6):** Run `scripts/backup-supabase-bundle.mjs` and verify on an isolated restore via `scripts/verify-supabase-restore.mjs`.
2. **Pre-reconcile Primary (`0035`):** Apply `supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql` (`D5`, `D6`, `D7`, `D10`, `D11`).
3. **Apply missing canonical repository migrations (in order):**
   - `0041` -> `0042` -> `0043` -> `0047` -> `0051` -> `0054` -> `0057` -> `0058` -> `0059` -> `0060` -> `0061` -> `0062` -> `0063` -> `0064` -> `0066`
   - `20261213133000` -> `20261213170000` -> `20261213190100` -> `20261214110000` -> `20261214113300` -> `20261214124000` -> `20261215120000` -> `20261216150000` -> `20261217090000` -> `20261218120000` -> `20261218130000` -> `20261218140000` -> `20261218150000` -> `20261221140000` -> `20261221150000` -> `20261222120000` -> `20261222180000` -> `20261222190000` (check `npm run audit:migration-provenance` for the full Primary/Staging pending file inventory across all `98` active migrations)
4. **Post-upgrade hardening & verification proposals:**
   - Apply `supabase/proposals/central_content_authorization_v1.sql`, `supabase/proposals/0032_brain_collaboration_fk_indexes_v1.sql`, `supabase/proposals/0049_post_20261222_fk_indexes_v1.sql`, and `supabase/proposals/0050_community_members_insert_policy_hardening_v1.sql` (then verify `0035` replay idempotency).
   - In an owner `supabase_admin` maintenance session (cannot run via `postgres` connector role), apply `supabase/proposals/0033_supabase_admin_default_acl_hardening.sql`.
5. **Do NOT apply prematurely:**
   - Never apply `0023`/`0026` (retired Firebase identity map).
   - Keep `0029`, `0030`, `0031` unapplied until their individual product gates are cleared (`AGENTS.md`).
   - Keep all `server_feature_flags` rows (`enabled = false`) untouched until two-account staging acceptance passes (`scripts/acceptance-two-account.ts`).

---

## 4. Verified Staging Upgrade Sequence (`gscuwaoyipuujkbvdefr`)

Staging previously held `0001..0066` + `20261213121431`..`20261215135240` (`83` ledger entries in `docs/audit-artifacts/supabase-staging-migrations-2026-12-22.json`) and has since been upgraded on **25 December 2026** across all `15` pending active migrations plus `0032`, `central_content_authorization_v1`, `0049`, and `0050` (`102` total ledger records in `docs/audit-artifacts/supabase-staging-migrations-2026-12-25.json`, `0` unresolved / `0` missing active migrations):
- Sequence applied: `20261213133000` -> `20261214110000` -> `20261214113300` -> `20261215140000` -> `20261216150000` -> `20261217090000` -> `20261218120000` -> `20261218130000` -> `20261218140000` -> `20261218150000` -> `20261221140000` -> `20261221150000` -> `20261222120000` -> `20261222180000` -> `20261222190000`, followed by `0032`, `central_content_authorization_v1`, `0049`, and `0050` (`0033` remains pending an owner `supabase_admin` session; all `28` `server_feature_flags` including `mutual_match_v1` remain `false`).
