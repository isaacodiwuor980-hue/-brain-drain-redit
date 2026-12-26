# Connected Supabase RLS-No-Policy Classification & Circle Contract Verification

**Method:** Read-only PostgreSQL catalog queries (`pg_class`, `pg_policy`, `pg_policies`, `pg_proc`, `information_schema.role_table_grants`) plus `get_auth_config`, `get_project_health`, and `list_branches` against connected projects `reemwkxwtchqsjjmtjuh` (Primary) and `gscuwaoyipuujkbvdefr` (Staging). Zero application rows, secrets, schema objects, policies, ACLs, Auth settings, or feature flags were modified.

**Companion documents:**
- `docs/PRODUCTION_READINESS_SURVEY_AND_EXECUTION_PLAN_2026-12-22.md` (§8 Items 1–2, §9, §10)
- `docs/AUTHORIZATION_DATA_PATH_AUDIT_2026-12-18.md`
- `docs/PRIMARY_SCHEMA_RECONCILIATION_PLAN_2026-12-18.md`

---

## 1. Whole-Schema Direct Browser Privilege Verification

Query executed on both connected databases:

```sql
SELECT table_name, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated');
```

- **Primary (`reemwkxwtchqsjjmtjuh`, 52 public tables):** `row_count = 0` (`PUBLIC`, `anon`, and `authenticated` hold zero direct table grants on every `public` table, including tables with RLS policies).
- **Staging (`gscuwaoyipuujkbvdefr`, 73 public tables):** `row_count = 0` (`PUBLIC`, `anon`, and `authenticated` hold zero direct table grants on every `public` table).

### Function Execution Privileges (`public` and `private`)

- **Primary:** `0` functions in `public` are executable by `anon` or `authenticated`. Two legacy `SECURITY DEFINER` helpers in `private` (`private.is_community_admin`, `private.is_moderator`) remain executable by `authenticated` because 7 legacy RLS policies on `communities`, `community_members`, and `reports` reference them (`D10` in `docs/PRIMARY_SCHEMA_RECONCILIATION_PLAN_2026-12-18.md`).
- **Staging:** `0` functions in `public` are executable by `anon` or `authenticated`. `private.is_current_user_conversation_participant` retains an underlying `EXECUTE` grant to `authenticated`, while `USAGE` on schema `private` is already revoked from `authenticated`.

---

## 2. Classification of Primary's 17 RLS-Enabled Zero-Policy Tables (`reemwkxwtchqsjjmtjuh`)

All 17 tables have `rls_enabled = true`, `force_rls = false`, and `browser_grants = NONE` (`PUBLIC`/`anon`/`authenticated`). None should receive blanket permissive browser policies.

| Table | `service_role` Grants | Classification | Mediated Access Path & Policy Rule |
|---|---|---|---|
| `app_admins` | Full (`SELECT..TRUNCATE`) | `SERVER_ONLY_INTENTIONAL` | Checked server-side by `api-server/src/routes/moderation.ts` / `experts.ts`; must never be browser-readable. |
| `server_feature_flags` | `SELECT` | `SERVER_ONLY_INTENTIONAL` | Read by `api-server/src/middleware/server-feature-flag.ts`; server-only runtime interlock. |
| `user_identity_map` | `NONE` (via `postgres` / `SECURITY DEFINER`) | `SERVER_ONLY_INTENTIONAL` | Internal Auth UUID mapping; must never be exposed via PostgREST. |
| `brain_sync_state` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `api-server/src/routes/brains.ts` + `read_brain_sync_state_v1` / `save_brain_snapshot_v1` (`service_role` RPCs). |
| `brain_sync_receipts` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Idempotency receipt table for Brain snapshot CAS; internal only. |
| `brain_collaboration_grants` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `api-server/src/routes/brain-collaboration.ts` + collaboration RPCs. |
| `brain_collaboration_branches` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `brain-collaboration.ts` + branch/merge RPCs. |
| `brain_collaboration_commits` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `brain-collaboration.ts` + commit RPCs. |
| `brain_collaboration_change_requests` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `brain-collaboration.ts` + review/merge RPCs. |
| `brain_collaboration_review_comments` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `brain-collaboration.ts`; author/grant verified server-side. |
| `brain_collaboration_events` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Append-only audit log for Brain collaboration; internal/server-mediated. |
| `brain_collaboration_git_receipts` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Idempotency receipt ledger for collaboration Git actions; internal only. |
| `brain_collaboration_operation_receipts` | `NONE` | `SERVER_ONLY_INTENTIONAL` | Idempotency receipt ledger for grant/access mutations; internal only. |
| `stories` | `SELECT, INSERT, UPDATE, DELETE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `api-server/src/routes/stories.ts` (`CONTENT_RELEASE_GATES.sharedStories = false`; bilateral block filter + signed `stories-media` URLs). |
| `story_views` | `SELECT, INSERT, UPDATE, DELETE` | `SERVER_ONLY_INTENTIONAL` | Mediated by `stories.ts` RPCs; no direct PostgREST access. |
| `story_media_upload_registry` | `SELECT, INSERT, UPDATE, DELETE` | `SERVER_ONLY_INTENTIONAL` | Tracks pre-publish Storage uploads and orphan leases; strictly server-only. |
| `story_media_cleanup_jobs` | `SELECT, INSERT, UPDATE, DELETE` | `SERVER_ONLY_INTENTIONAL` | Outbox consumed by `POST /api/internal/stories/cleanup` (`STORY_CLEANUP_SECRET`); strictly server-only. |

---

## 3. Classification of Staging's 49 RLS-Enabled Zero-Policy Tables (`gscuwaoyipuujkbvdefr`)

All 49 staging tables report `rls_enabled = true`, `force_rls = false`, and `browser_grants = NONE`.

### 3.1 Server-Only Infrastructure, Idempotency Receipts & Telemetry (`29` tables — `SERVER_ONLY_INTENTIONAL`)
- **Identity & Flags (`2`):** `server_feature_flags` (`service_role: SELECT`), `user_identity_map` (`NONE`).
- **Brain Sync & Collaboration (`10`):** `brain_sync_state`, `brain_sync_receipts`, `brain_collaboration_grants`, `brain_collaboration_branches`, `brain_collaboration_commits`, `brain_collaboration_change_requests`, `brain_collaboration_review_comments`, `brain_collaboration_events`, `brain_collaboration_git_receipts`, `brain_collaboration_operation_receipts` (all `NONE`, RPC-mediated).
- **Stories Media & Cleanup (`4`):** `stories`, `story_views`, `story_media_upload_registry`, `story_media_cleanup_jobs` (`service_role: SELECT/INSERT/UPDATE/DELETE`).
- **Operation Receipt Ledgers (`4`):** `mentorship_operations` (`NONE`), `onboarding_operations` (`NONE`), `post_creation_receipts` (`service_role: SELECT/INSERT/UPDATE/DELETE`), `weighted_vote_operations` (`NONE`).
- **Moderation, Safety & TSRG Internal State (`9`):** `post_flag_state`, `post_moderation_state`, `post_accuracy_label`, `user_blocks`, `tsrg_jobs`, `tsrg_domain_evidence_events` (`service_role: SELECT, INSERT`), `tsrg_feed_snapshots`, `tsrg_feed_snapshot_items`, `topic_authority_grants` (all server-only; never expose blocks, moderation flags, or voter evidence directly to browsers).

### 3.2 TSRG / Anti-Collusion / Scoring Projections (`16` tables — `SERVER_ONLY_INTENTIONAL`)
Never expose raw scoring vectors, cohort fingerprints, stake budgets, or collusion graphs to browser roles (`AGENTS.md` §3):
- `analytics_events`, `brain_scores`, `covote_edge`, `daily_stake_budget`, `mission_scores`, `personality_progress`, `post_scores`, `post_velocity_hourly`, `reactions`, `ring_identity`, `tiered_post_votes`, `user_cluster`, `user_cohort_fingerprint`, `user_tag_authority`, `user_topic_affinity`, `weighted_vote_revisions`.
- Note: `reactions`, `tiered_post_votes`, and `weighted_vote_revisions` must stay server-only via `vote-state-v2.ts` / `set_weighted_reaction_two_step` so voter identities and raw stake curves never leak over PostgREST.

### 3.3 Domain Content Tables Staying Server-Mediated (`4` tables — `STAYS_SERVER_MEDIATED_DO_NOT_ADD_BLANKET_POLICIES`)
| Table | `service_role` Grants | Current Application Path | Classification & Rule |
|---|---|---|---|
| `communities` | Full | `api-server/src/routes/communities.ts` + `create_community_v1` / `update_community_charter_v1` / `join_community_v1` (gated `sharedCircles = false`) | Keep server-mediated. Do **not** add permissive browser SELECT policies until private/hidden Circle visibility semantics are proven with signed-JWT tests. |
| `habits` | Full | `api-server/src/routes/habits.ts` (`GET /v1/habits/mine` owner filter; `delete_private_habit_v1`; `sharedHabits = false`) | Keep server-mediated. Private habits require strict `author_id` scoping; public/shared habit reads stay gated off. |
| `skills` | Full | `api-server/src/routes/skills.ts` (`published`-only checks on `GET /v1/skills/:id`, `POST /skills` paused `503`) | Keep server-mediated so `private` and `in_review` skills cannot be enumerated directly. |
| `user_follows` | `SELECT` | `api-server/src/routes/discover.ts` + `set_user_follow_v1` (`following = false`; unfollow allowed) | Keep server-mediated so bilateral blocks, `is_discoverable`, and UUID-native counters stay atomic and un-bypassable. |

---

## 4. Circle Primary vs Staging Policy & RPC Reconciliation Against `api-server/src/routes/communities.ts`

Live `pg_policies` and `pg_proc` comparison (`%communit%`):

| Dimension | Primary (`reemwkxwtchqsjjmtjuh`) | Staging (`gscuwaoyipuujkbvdefr`) | Application Impact (`communities.ts`) |
|---|---|---|---|
| RLS policies (`communities`) | 3 policies (`authenticated users can create communities`, `community admins can update their community`, `community owners can delete their community` calling `private.is_community_admin`) | 0 policies (server-mediated) | Safe today because `browser_grants = NONE` on both DBs; before enabling `sharedCircles`, primary's 3 policies + `private.is_community_admin` must be retired (`D10`) so `private` schema grants can be revoked cleanly. |
| RLS policies (`community_members`) | 3 policies (`community admins can manage members`, `rls_v2_community_members_delete_admin_or_self`, `users can join public communities` checking `c.is_private = false`) | 2 policies (`users can join communities` checking only `auth.uid() = user_id`, `users can leave communities`) | Staging's `users can join communities` INSERT policy does **not** enforce Circle `privacy`, screening, or ban state; keep `browser_grants = NONE` and route all joins exclusively through `join_community_v1` (`service_role`). |
| `public.*communit*` RPCs (`service_role`-only) | 4: `handle_new_community`, `sync_community_member_count`, `leave_community_v1`, `transfer_community_stewardship_v1` | 7: `create_community_v1`, `join_community_v1`, `approve_community_member_v1`, `set_community_member_role_v1`, `update_community_charter_v1`, `leave_community_v1`, `transfer_community_stewardship_v1` | Primary lacks `create_community_v1`, `join_community_v1`, `approve_community_member_v1`, `set_community_member_role_v1`, `update_community_charter_v1` and `communities.privacy` / `community_members.membership_status` (`D5`), AND neither DB has the newer `20261221*`/`20261222*` admin governance & ban lifecycle RPCs yet. Keep `CONTENT_RELEASE_GATES.sharedCircles = false` until reconciled. |

---

## 5. Auth & Development-Branch Baseline (Read-Only Recheck)

- **Staging Auth (`gscuwaoyipuujkbvdefr` `get_auth_config`):** `password_hibp_enabled = false`, `mailer_autoconfirm = false`, `site_url = "http://localhost:3000"`, `uri_allow_list = ""`, `external_email_enabled = true`, `external_anonymous_users_enabled = false`. Enable leaked-password protection and production `site_url`/`uri_allow_list` via owner action alongside Primary.
- **Primary Supabase `main` development branch (`list_branches` / `get_branch`):** Branch ID `ab279bd1-fc88-4332-97f4-763ae6b7a314` (`is_default: true`, `region: eu-west-1`, `created_at: 2026-11-22T09:57:18.756048+00:00`) still reports `status: "MIGRATIONS_FAILED"` while `preview_project_status` and parent `reemwkxwtchqsjjmtjuh` (`get_project_health`: all 8 services healthy) report `ACTIVE_HEALTHY`. Branch reset remains prohibited without an audited primary-derived backup.

---

## 6. Post-`2026-12-25` Upgrade Verification (`102` Migrations, `83` Staging Tables, `0049`/`0050`)

After applying all `15` pending repository migrations (`20261213133000`–`20261222190000`) plus `0032`, `central_content_authorization_v1`, `0049`, and `0050` on Staging (`gscuwaoyipuujkbvdefr`) and updating Auth redirect settings on both connected projects (`2026-12-25`–`2026-12-26` read-only recheck):

- **Staging Whole-Schema Catalog (`gscuwaoyipuujkbvdefr`, `102` migrations):** `83` `public` tables (`59` RLS-enabled with `0` policies, `24` RLS-enabled with policies, `0` un-RLS'd tables, `0` `PUBLIC`/`anon`/`authenticated` table or column grants, `0` unindexed FKs, `0` functions missing pinned `search_path`, `28/28` `server_feature_flags` `enabled = false`, `0` edge functions).
- **10 New Staging RLS-Enabled Zero-Policy Tables (`SERVER_ONLY_INTENTIONAL`, `browser_grants = NONE`):**
  - **Binary Comment Votes (`3`, `NONE`):** `comment_votes`, `comment_vote_operations`, `comment_vote_revisions` — mediated exclusively by `api-server/src/routes/comments.ts` + `set_comment_vote_v1` while `BINARY_COMMENT_VOTE_RELEASE_APPROVED` remains `false`.
  - **Moderation Decisions (`1`, `NONE`):** `post_moderation_decisions` — mediated exclusively by `api-server/src/routes/moderation.ts` + moderation decision RPCs while `postModerationOperations` remains `false`.
  - **Circle Admin Governance & Member Moderation (`5`, `service_role: SELECT` / `INSERT, SELECT, UPDATE`):** `community_admin_assignments`, `community_admin_audit`, `community_admin_qualifications`, `community_member_bans`, `community_member_moderation_audit` — mediated exclusively by `api-server/src/routes/communities.ts` + `20261221150000`/`20261222180000` governance RPCs while `sharedCircles` remains `false`.
  - **Mutual Match Handshakes (`1`, `service_role: ALL`):** `mutual_handshakes` — mediated exclusively by `api-server/src/routes/matches.ts` + `mutual_handshake_v1` while `mutualMatch` remains `false`.
- **`0050` `community_members` INSERT Policy & `private` Function Privilege Boundary:** Staging policy `public.community_members:users can join communities` now routes through `private.can_self_join_public_community_v1` (enforcing active, public `communities.privacy = 'public'`, unbanned membership status, and `auth.uid() = user_id`), verified live via rolled-back `ROLE authenticated` rejection (`42501`). Schema `private` `USAGE` stays revoked from `PUBLIC`/`anon`/`authenticated`; `authenticated` `EXECUTE` is restricted solely to `{private.can_self_join_public_community_v1, private.is_current_user_conversation_participant}` (`scripts/verify-supabase-restore.mjs`).
- **Updated Connected Auth Posture (both projects):** `site_url = "https://mindspool.app"`, `uri_allow_list = "https://mindspool.app/**"`, `mailer_autoconfirm = false`, `password_hibp_enabled = false` (owner Dashboard toggle still required), custom `smtp_host = null` (owner SMTP setup still required).

---

## 7. Post-`2026-12-26` Primary Reconciliation & Upgrade Verification (`reemwkxwtchqsjjmtjuh`, `78` Migrations, `84` Public Tables)

Under explicit owner authorization (`upgrade_brain_drain_redit`), Primary (`reemwkxwtchqsjjmtjuh`) was reconciled via `0035_primary_schema_reconciliation_d1_d11_v1` and upgraded across all `35` missing canonical repository migrations + `central_content_authorization_v1` + `0032` + `0049` + `0050` + `0051_primary_post_reconciliation_fk_indexes_v1` (`78` recorded migrations in `docs/audit-artifacts/supabase-primary-migrations-2026-12-26.json`, `0` unresolved):

- **Primary Whole-Schema Catalog (`reemwkxwtchqsjjmtjuh`):** `84` `public` base tables (`52` RLS-enabled `SERVER_ONLY_INTENTIONAL` no-policy tables incl. Primary-only `app_admins` + all `41` newly reconciled server/moderation/vote/Circle/TSRG/Mutual-Match tables, `32` RLS-enabled with policies incl. Primary-only legacy `follows` + `0050`-hardened `community_members`, `0` tables without RLS, `0` `PUBLIC`/`anon`/`authenticated` table or column grants, `0` unindexed FKs, `0` functions missing pinned `search_path`, `0` duplicate indexes, `0` overlapping permissive policies, `28/28` `server_feature_flags` `enabled = false`, `weighted_post_vote_release_approved() = false`, `binary_comment_vote_release_approved() = false`).
- **Schema `private` Boundary:** `private` and `tsrg_private` `USAGE` are revoked from `PUBLIC`/`anon`/`authenticated`; `authenticated` `EXECUTE` is restricted solely to `private.can_self_join_public_community_v1(text, uuid)` (`legacy` `private.is_community_admin` and `private.is_moderator` revoked from browser roles after migrating the 7 legacy policies).
- **100% Application Data Preservation:** `auth.users: 2`, `profiles: 2` (`mutual_match_opt_in = false`), `posts: 16` (`visibility = 'private'`, `post_moderation_state = 'pending'`), `comments: 1`, `reactions: 6`, `communities: 1` (`demo-circle`, `privacy = 'public'`, `member_count = 1`), `community_members: 1` (`steward`/`active`), `conversations: 1`, `brains: 2`, `brain_nodes: 10`, `analytics_events: 7355`, `topics: 7` (`'general'` seeded). Primary dev branch `ab279bd1-fc88-4332-97f4-763ae6b7a314` remains `MIGRATIONS_FAILED` and `0033` `supabase_admin` default ACL hardening remains owner-gated.
