# Release-gate status — 2026-12-18 (P3 / H-2)

**Release status: NOT READY. No interlock was flipped. This document records
the verified gate inventory and the exact evidence each flip requires.**

Per AGENTS.md, release interlocks are source-owned and default-off; *"an
environment variable, client flag, database row, successful unit test or
synthetic fixture cannot independently authorize a live feature"*; and PRs stay
drafts *"while connected authorization, migration, backup/restore or product
acceptance gates remain unresolved."*

## Gate inventory (all CLOSED)

| Interlock | Source literal | Outstanding gates before its flip PR |
|---|---|---|
| `sharedPosts` | `api-server/src/lib/content-release-gates.ts` | schema (post visibility/audience) + two-account visibility & moderation suite + PG concurrency |
| `sharedComments` | same | schema (comment visibility) + two-account suite |
| `sharedCircles` | same | schema (Circle association) + membership revocation checks |
| `following` | same | schema (follow edges) + block interaction checks |
| `weightedVotes` | same | vote schema reconciliation (`docs/TSRG_VOTE_SCHEMA_RECONCILIATION_2026-12-08.md`) + PG concurrency + tier provenance rules (Mouth=0, Lunch=1/3, House=2/3, Life=1, original posts only) |
| `BINARY_COMMENT_VOTE_RELEASE_APPROVED` | `api-server/src/lib/binary-comment-vote-release.ts` | `npm run test:postgres:comment-votes` (PG 17) + two-account concurrency section |
| `postModerationOperations` | content-release-gates.ts | moderator decision workflow + two-account moderation section |
| `tsrgCandidateSnapshots` | same | snapshot pagination stability + `npm run test:postgres:tsrg-snapshots` + no voter identities in snapshots |
| `sharedHabits`, `sharedMessaging`, `sharedStories`, `brainSnapshotCas`, `brainCollaboration`, `mentorship`, `legacyTopicDiscovery`, `feedInterestTracking` | same | per-surface schema + authorization + two-account sections |
| Points/XP un-pause (product) | product decision (H-2) | reputation/vote-bonus containment lifted with the same evidence |

## Cross-cutting gates that must pass before ANY flip

1. **Forward-only schema migration**, separately reviewed and applied under
   owner authorization (connected Supabase migrations are prohibited to
   automation — `AGENTS.md`). Shared visibility/Blocks/Moderation/Stories
   schema does **not** exist in the primary project today
   (`docs/PRIMARY_DB_CONTENT_ACCESS_REMEDIATION_2026-12-13.md`).
2. **Backup/restore rehearsal** on a primary-derived isolated clone incl. Auth
   and Storage (`scripts/backup-supabase.sh`; PostgreSQL 17 —
   `docs/PRIMARY_SCHEMA_RECONCILIATION_2026-12-13.md`).
3. **Two-account signed-JWT/PostgREST acceptance** — run
   `scripts/acceptance-two-account.ts` against a provisioned environment
   (exit 0 = the only citable green; exit 2 “GATE NOT RUN” = no evidence).
   Check E-11 (`docs/EXPERT_INTERVIEW_AND_WEIGHTED_EXPERTISE_PLAN_2026-12-17.md`)
   remains **Gated** until a real run exists.
4. **PostgreSQL 17 concurrency gates**: `npm run test:postgres:comment-votes`,
   `npm run test:postgres:tsrg-snapshots` (env: `PG_TEST_URL`).
5. **CI green on the exact flip commit** (`.github/workflows/ci.yml`).

## Why nothing flipped on 2026-12-18 (verified, not assumed)

- The shared-features database schema is absent; flipping source interlocks
  would route live traffic into fail-closed 503/404s or, worse, undefined
  authorization behavior. The docs' own verdict stands: *"Release status
  remains NOT READY … Complete the forward-only migration design, actual
  primary/Auth/Storage backup and restore, PostgREST JWT two-account
  acceptance, moderator decision workflow, live snapshot integration and real
  deployment verification before enabling any shared or TSRG feature."*
- This sandbox cannot run the PG 17 / backup-restore gates (no PostgreSQL
  test URL, no Docker) and must not apply connected migrations.
- `scripts/acceptance-two-account.ts` was built and its fail-loud contract is
  unit-tested (exit 2 without credentials), but no provisioned two-account
  environment was available to produce a real run.

## Flip procedure (when gates resolve)

1. One interlock per PR, flipping the **source literal only** (never an env
   override) in `content-release-gates.ts` / `binary-comment-vote-release.ts`.
2. Attach to the PR: `scripts/acceptance-two-account.ts` full output (exit 0),
   the relevant `test:postgres:*` outputs, backup/restore rehearsal notes, and
   the CI run on the exact head.
3. Keep the PR in **draft** while any gate is unresolved (AGENTS.md §8).
4. After merge, watch L-1 warn-level fail-closed volume (`outcome: "fail_closed"`
   in server logs) and E2 latency (`GET /api/metrics/latency`) for one release
   before the next flip.
