# MindSpool Live Schema & RPC Contract Matrix (2026-12-19)

Read-only inventory captured on **2026-12-19** with **zero database mutations, zero migrations applied, and zero feature flags enabled**.

| Property | Primary (`reemwkxwtchqsjjmtjuh`) | Staging (`gscuwaoyipuujkbvdefr`) |
| --- | --- | --- |
| Project status | `ACTIVE_HEALTHY` | `ACTIVE_HEALTHY` |
| Postgres version | `17.12.0.002` | `17.12.0.002` |
| Recorded migrations | **37** | **83** |
| Public base tables | **52** | **73** |
| Public tables without RLS | **0** | **0** |
| Direct `anon`/`authenticated` public table grants | **0** | **0** |
| Public functions (`SECURITY DEFINER`) | **58** (**50**) | **77** (**70**) |
| Public functions executable by `anon`/`authenticated` | **0** / **0** | **0** / **0** |
| Server feature flags (enabled / total) | **0 / 27** | **0 / 27** |
| Auth users | **2** | **0** |
| `supabase_admin` default ACLs (`public` `S`/`f`/`r`) | Still grants `anon`/`authenticated` | Still grants `anon`/`authenticated` |
| `postgres` default ACLs (`public` `S`/`f`/`r`) | Clean (`postgres` + `service_role` only) | Clean (`postgres` + `service_role` only) |
| Primary dev branch `main` | `MIGRATIONS_FAILED` | n/a |
| Primary Auth `password_hibp_enabled` | `false` | `false` |
| Primary Auth `site_url` / `mailer_autoconfirm` | `http://localhost:3000` / `true` | `http://localhost:3000` / `false` (`smtp_host: null`, `2/hr` cap) |

## API Route RPC Coverage (`api-server/src/routes/*.ts`)

**56** unique `supabase.rpc(...)` bindings across the API server:

- **25** present in **BOTH** primary and staging
- **25** present in **STAGING ONLY**
- **1** present in **PRIMARY ONLY**
- **5** present in **NEITHER** (proposal-only)

### Missing from Primary (`25` staging-only RPCs)

| RPC | Route file | Feature area |
| --- | --- | --- |
| `create_tsrg_feed_snapshot_v1` | `feed-snapshots.ts` | TSRG snapshots |
| `find_tsrg_feed_snapshot_v1` | `feed-snapshots.ts` | TSRG snapshots |
| `get_tsrg_feed_candidates_v1` | `feed-snapshots.ts` | TSRG snapshots |
| `read_tsrg_feed_snapshot_page_v1` | `feed-snapshots.ts` | TSRG snapshots |
| `get_weighted_reaction_state` | `vote-state-v2.ts` | Weighted post commitments |
| `set_weighted_reaction_two_step` | `vote-state-v2.ts` | Weighted post commitments |
| `approve_community_member_v1` | `communities.ts` | Circles |
| `create_community_v1` | `communities.ts` | Circles |
| `join_community_v1` | `communities.ts` | Circles |
| `set_community_member_role_v1` | `communities.ts` | Circles |
| `update_community_charter_v1` | `communities.ts` | Circles |
| `delete_post_comment` | `comments.ts` | Shared comments |
| `edit_post_comment` | `comments.ts` | Shared comments |
| `restore_post_comment` | `comments.ts` | Shared comments |
| `toggle_post_comment_pin` | `comments.ts` | Shared comments |
| `create_direct_conversation_v1` | `messages.ts` | Shared messaging |
| `list_conversations_for_member_v1` | `messages.ts` | Shared messaging |
| `read_conversation_messages_v1` | `messages.ts` | Shared messaging |
| `delete_private_habit_v1` | `habits.ts` | Private habits |
| `save_private_habit_v1` | `habits.ts` | Private habits |
| `create_mentorship_request_v1` | `mentors.ts` | Mentorship |
| `transition_mentorship_v1` | `mentors.ts` | Mentorship |
| `start_onboarding_v1` | `onboarding.ts` | Onboarding |
| `advance_onboarding_v2` | `onboarding.ts` | Onboarding |
| `set_user_follow_v1` | `discover.ts` | Follow graph |

### Primary-Only RPC (`1`)

| RPC | Route file | Note |
| --- | --- | --- |
| `read_brain_detail_v2` | `brains.ts` | Legacy fallback; both projects have `read_brain_detail_v3` |

### Proposal-Only RPCs Absent from Both Projects (`5`)

| RPC | Route file | Proposal status |
| --- | --- | --- |
| `decide_post_moderation_v1` | `moderation.ts` | Source-gated off; tested in disposable PG17 CI |
| `get_own_binary_comment_vote` | `comments.ts` | Source-gated off; tested in disposable PG17 CI |
| `set_binary_comment_vote` | `comments.ts` | Source-gated off; tested in disposable PG17 CI |
| `feed_set_personalization` | `feed-privacy.ts` | Source-gated off; tested in PGlite |
| `brain_sync_save_experiment` | `brain-sync-experiment.ts` | Experimental path |

## Key Table Drift Affecting API Routes

- `personality_results`: used by `api-server/src/routes/personality.ts`; present on **staging** (`10` columns), absent on **primary** (primary retains legacy `personality_tests`, `5` columns).
- `feed_personalization_preferences`: used by `api-server/src/routes/feed-privacy.ts`; proposal-only (absent from both projects).
- `post_flag_state`: used by `api-server/src/routes/feed.ts` `fetchTsrgFeedPage()`; present on **staging**, absent on **primary**.
- TSRG snapshot/moderation/evidence tables (`tsrg_feed_snapshots`, `tsrg_feed_snapshot_items`, `tsrg_domain_evidence_events`, `post_moderation_state`, `user_blocks`, `tiered_post_votes`): present on **staging**, absent on **primary**.

## Owner-Action Release Sequence (Do Not Reorder)

1. Reconcile primary vs. staging migration ledgers (and resolve primary dev branch `main` `MIGRATIONS_FAILED`). Do not replay staging wholesale into primary.
2. Remove `supabase_admin` default ACL grants to `anon` and `authenticated` on both projects using a privileged owner role.
3. Harden primary Auth settings: enable `password_hibp_enabled`, set production `site_url` / `uri_allow_list`, and review `mailer_autoconfirm`.
4. Complete a primary-derived encrypted backup and isolated restore rehearsal (covering DB, Auth config/users, and Storage bytes).
5. Provision staging test accounts and run real two-account signed-JWT / PostgREST acceptance tests (including Storage uploads/isolation).
6. Apply reviewed forward-only migrations for the target feature wave during an owner-approved window.
7. Configure production secrets on Cloudflare Workers or Netlify (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `RATE_LIMIT_HASH_SECRET` / `REDIS_URL`, `CANONICAL_ORIGIN`, optional `TSRG_CURSOR_SECRET` / `STORY_CLEANUP_SECRET`), deploy preview, and verify `/api/healthz`, `/api/ready`, Auth, CORS, uploads, and rate limiting.
8. Enable GitHub branch protection required status checks on `main`.
9. Only after steps 1–8 pass for a feature, flip its source-owned release interlock and matching database flag.
