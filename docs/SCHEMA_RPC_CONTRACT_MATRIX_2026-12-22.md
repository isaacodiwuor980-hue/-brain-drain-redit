# API-to-SQL Schema & RPC Contract Matrix (2026-12-22)

**Verification script:** `npm run audit:rpc-contract` (`scripts/verify-api-rpc-contract.mjs`, pinned by `scripts/verify-api-rpc-contract.test.ts` and CI).

Every `supabase.rpc(...)` invocation in `api-server/src/routes/*.ts` is statically resolved against active migrations (`supabase/migrations/`), gated proposals (`supabase/proposals/`), and reconciled archive functions (`supabase/primary-history/` & `supabase/live-reviewed/`).

## Contract Rules

1. **Zero dangling RPC references:** No Express route may call an RPC that is absent from `supabase/`.
2. **Proposal-only RPCs stay triple-gated:** Any RPC defined only in `supabase/proposals/` (`0029`, `0030`, `0031`, `0036`–`0048`, `brain_sync_experiment`, `circle_*`) must sit behind `CONTENT_RELEASE_GATES` (`false`) / `CIRCLE_RELEASE_GATES` (`false`) + `config.features.*` (`false`) + `server_feature_flags` (`false`) until migrated and validated on both environments.
3. **Legacy fallback tracking:** `read_brain_detail_v2` (`api-server/src/routes/brains.ts`) remains active only while `CONTENT_RELEASE_GATES.brainSnapshotCas` is `false`; once `brainSnapshotCas` opens, reads promote to `read_brain_detail_v3` (`20261213130000`).

## Newly Added Route Contracts on Current Branch

| Route & Method | RPC Function(s) | SQL Source | Release Interlock |
|---|---|---|---|
| `GET /api/me/blocks`, `POST /api/me/blocks`, `DELETE /api/me/blocks/:userId` (`blocks.ts`) | `list_user_blocks_v1`, `set_user_block_v1` | `supabase/proposals/0047_user_blocks_api_v1.sql` | `CONTENT_RELEASE_GATES.userBlocks` (`false`) + `SUPABASE_USER_BLOCKS_ENABLED` (`false`) + `user_blocks_v1` |
| `GET /api/me/export`, `DELETE /api/me` (`account-lifecycle.ts`) | `export_own_account_v1`, `erase_own_account_v1` | `supabase/proposals/0048_account_export_and_erasure_v1.sql` | `CONTENT_RELEASE_GATES.accountLifecycle` (`false`) + `SUPABASE_ACCOUNT_LIFECYCLE_ENABLED` (`false`) + `account_lifecycle_v1` |
| `PUT /api/posts/:id/field-audience` (`post-field-audience.ts`) | `set_post_field_audience_v1` | `supabase/proposals/0041_per_field_post_audience_v1.sql` | `CONTENT_RELEASE_GATES.sharedPosts` (`false`) + `SUPABASE_SHARED_POSTS_ENABLED` (`false`) + `shared_posts_v1` |
| `PUT /api/communities/:id/notifications/preferences` (`circle-notifications.ts`) | `set_circle_notification_preference_v1` | `supabase/proposals/0043_circle_notification_outbox_v1.sql` | `sharedCircles` (`false`) + `circleNotifications` (`false`) + `circle_notifications_v1` |
| `POST /api/communities/:id/live-rooms/:roomId/join`, `PUT .../recording-consent`, `POST .../recording/start` (`live-rooms.ts`) | `join_circle_live_room_v1`, `set_live_room_recording_consent_v1`, `start_circle_live_room_recording_v1` | `supabase/proposals/0045_live_room_presence_consent_v1.sql` | `sharedCircles` (`false`) + `liveRooms` (`false`) + `live_rooms_v1` |
| `PATCH /api/me/profile`, `GET /api/matches/daily`, `POST /api/matches/activity`, `POST /api/matches/handshake` (`me.ts`, `matches.ts`) | `set_mutual_match_opt_in_v1`, `mutual_match_candidates_v1`, `bump_hourly_activity`, `mutual_handshake_v1` | `supabase/migrations/20261218130000_*.sql`, `20261218140000_*.sql`, `20261218150000_*.sql` | `CONTENT_RELEASE_GATES.mutualMatch` (`false`) + `SUPABASE_MUTUAL_MATCH_ENABLED` (`false`) + `mutual_match_v1` |
