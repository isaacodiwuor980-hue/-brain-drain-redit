# Mutual Match — Enablement Runbook (2026-12-18)

Status: **shipped dark**. The feature is complete and verified on
`arena/6d15e837-brain-drain-redit` (Phases 1–3 plus explicit opt-in consent
`20261218150000`), with every gate closed.
This runbook is the ordered path to turning it on for real accounts. It
does **not** authorize anything: migrations and flag changes stay with the
owner's reviewed window (AGENTS.md §2; `docs/OWNER_ACCEPTANCE_RUNBOOK_2026-12-22.md`).

## 1. The four gates (all must be true simultaneously)

| # | Gate | Where | Current |
|---|------|-------|---------|
| 1 | Source gate `CONTENT_RELEASE_GATES.mutualMatch` | `api-server/src/lib/content-release-gates.ts` (+ test pin) | `false` |
| 2 | Server env `SUPABASE_MUTUAL_MATCH_ENABLED` | API host environment (`api-server/src/lib/config.ts`) | unset / `false` |
| 3 | DB flag `mutual_match_v1` | `server_feature_flags` row | `enabled = false` |
| 4 | Client env `VITE_ENABLE_MUTUAL_MATCH` | Frontend build environment (`lib/env.ts`) | unset / `false` (build-time) |

The API checks them in the order 1 → 2 → 3, then auth and mapped identity;
gate 1 first means any partial enablement still answers
`404 FEATURE_DISABLED` with `Cache-Control: no-store`. The client parks its
daily-matches query entirely (zero fetches) unless gate 4 is on and the
session is a signed-in non-guest owner. The HomeFeed module renders
**nothing** in every dark state — no teaser, no empty state.

Rate limiting: `/api/matches` is mounted on the **auth-tier** limiter
(default 20 req/min/IP, `RATE_LIMIT_MAX` / 3). The daily query is cached
5 min client-side, so normal use stays far below the budget; abuse gets
cheap 429s before any PostgREST work.

## 2. Preconditions (owner-owned, outside this repo)

- [ ] Backup/restore readiness per `BACKUP_AND_RESTORE_REVIEW.md` and the
      staging drill requirements in `PRODUCTION_READINESS_CHECKLIST.md`.
- [ ] Staging rehearsal of the migration sequence (section 3) with
      post-apply catalog/advisor rechecks.
- [ ] Real signed-JWT two-account acceptance (initiate on account A,
      confirm on account B, trust moved exactly once) — the standing
      PROGRESS item; disposable-DB tests are not a substitute.
- [ ] `LIVE_SCHEMA_SNAPSHOT.md` updated only when the migrations are
      actually applied to primary.

## 3. Migration apply sequence (ordered — dependencies are enforced)

Apply **in this order** on staging, then primary in the reviewed window.
All four are additive, source-only, and each is idempotent (re-apply safe).

1. `supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql`
   — `offers_tags` / `needs_tags` / `accessibility_tags` + GIN indexes.
2. `supabase/migrations/20261218130000_mutual_match_signals_v1.sql`
   — five signal columns, `mutual_match_v1` flag seed (default off),
   `bump_hourly_activity`, `mutual_match_candidates_v1`.
   Hard-fails if `public.user_blocks` is missing.
3. `supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql`
   — `mutual_handshakes` + `mutual_handshake_v1`.
   Hard-fails if `profiles.trust_score` or `user_blocks` is missing.
4. `supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql`
   — `profiles.mutual_match_opt_in` (default `false`),
   `set_mutual_match_opt_in_v1`, and server-enforced consent checks in
   `mutual_match_candidates_v1` and `mutual_handshake_v1` (replaces the
   prior default-allow behavior and fails closed unless both accounts have
   `mutual_match_opt_in = true` and `is_discoverable = true`).

Verification after apply (run as postgres/service role):

```sql
-- Columns present
SELECT column_name FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'profiles'
   AND column_name IN ('offers_tags','needs_tags','accessibility_tags',
                       'comm_vector','hourly_activity','h3_res8','h3_res6','trust_score',
                       'mutual_match_opt_in');
-- Handshake table: RLS on, zero policies, no browser grants
SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mutual_handshakes'::regclass; -- t
SELECT count(*) FROM pg_policies WHERE tablename = 'mutual_handshakes';            -- 0
SELECT has_table_privilege('authenticated', 'public.mutual_handshakes', 'SELECT');  -- f
-- RPCs service-role only
SELECT has_function_privilege('service_role', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE'); -- t
SELECT has_function_privilege('authenticated', 'public.mutual_handshake_v1(uuid, uuid)', 'EXECUTE'); -- f
SELECT has_function_privilege('service_role', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE'); -- t
SELECT has_function_privilege('authenticated', 'public.set_mutual_match_opt_in_v1(uuid, boolean)', 'EXECUTE'); -- f
-- Flag still closed
SELECT enabled FROM public.server_feature_flags WHERE name = 'mutual_match_v1';     -- f
```

The disposable equivalent of this whole sequence is
`lib/mutual-match-migration-sequence.test.ts` (steps 1→2→3→4, explicit
opt-in refusal + opt-in + live handshake, idempotent re-run).

## 4. Enablement sequence (staging first, then production)

Intermediate states are safe: with gate 1 (source) still `false`, nothing
below it is reachable.

1. **Database done** (section 3 on the target environment).
2. **API host env**: set `SUPABASE_MUTUAL_MATCH_ENABLED=true`, redeploy API.
   Verify (still dark): `POST /api/matches/handshake` → `404 FEATURE_DISABLED`.
3. **DB flag**: `UPDATE public.server_feature_flags SET enabled = true WHERE name = 'mutual_match_v1';`
   (still dark — source gate off). Verify: same 404.
4. **Source gate** (code, one PR): flip `CONTENT_RELEASE_GATES.mutualMatch`
   to `true` and its test pin in `content-release-gates.test.ts`, merge.
   Verify with a real session:
   - no token → `401`, with token + no profile → `409 PROFILE_REQUIRED`
   - with token + profile before opt-in → `403 MATCHING_CONSENT_REQUIRED`
   - after explicit opt-in (`mutualMatchOptIn: true` + `isDiscoverable: true`
     on both accounts) → `200 {status:"initiated"}` on
     `POST /api/matches/handshake`
5. **Frontend build**: set `VITE_ENABLE_MUTUAL_MATCH=true` in the web
   deploy environment, rebuild. Signed-in owners now see
   **Daily Top Mutual Matches Nearby** on the HomeFeed; guests and
   flag-off builds still render nothing.
6. **Two-account acceptance** (section 2) on staging against the real
   signed-JWT/PostgREST path, then repeat the spot checks on production.

## 5. Rollback (reverse order, instant, no schema changes)

1. Revert/remove `VITE_ENABLE_MUTUAL_MATCH` → module disappears on next build.
2. Revert the source-gate PR (or set it `false`) → API 404 for everyone.
3. `UPDATE … server_feature_flags … enabled = false WHERE name = 'mutual_match_v1';`
4. `SUPABASE_MUTUAL_MATCH_ENABLED=false` on the API host.
5. Migrations: **leave applied** (additive, read paths are gated anyway).
   Dropping them requires its own reviewed plan — never ad-hoc.

## 6. What was verified where

- Disposable PGlite: all four migrations individually, the exact
  1→2→3→4 sequence with pre-opt-in refusal, explicit opt-in, live
  handshake, and idempotent re-run (`lib/mutual-match-*.test.ts`).
- HTTP contracts: `matches.http.test.ts` (37 tests) incl. gate chain,
  explicit consent (`403 MATCHING_CONSENT_REQUIRED`), fail-closed RPC,
  handshake outcomes, fail-soft daily handshake state, no trust
  serialization.
- Local gates: lint/typecheck, full vitest suite, `npm audit` (0 vulns),
  production build, API RPC contract audit, and `tests/e2e/mutual-match.spec.ts`
  (ship-dark browser check).
  production build.
- CI (this branch's PR): the authoritative browser suite — including
  `tests/e2e/mutual-match.spec.ts`, which pins the dark defaults and the
  `404 FEATURE_DISABLED` fail-closed API answers against the production
  server. Local sandbox e2e stays blocked (browsers/CDN not allowlisted).
- **Not verified here** (section 2): primary/staging databases, real
  signed-JWT two-account flows, live rate-limit/Redis behavior, deploys.
