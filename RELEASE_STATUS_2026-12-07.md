# Release verification — 7 December 2026

## Decision

**Repository CI is green. The application is not approved for production release yet.**

This file is the current release-status source of truth for the repository at the commit below. It supersedes older branch/PR status paragraphs in PRODUCTION_READINESS_CHECKLIST.md, TODAY_LAUNCH_TRIAGE.md, PHASE_1_FINAL_READINESS.md, and Firebase-auth migration instructions in older audit notes. Those files remain in history for traceability; do not follow an older Firebase identity workflow.

## Verified repository state

- Actual GitHub default branch: arena/7af7488e-brain-drain-redit (the repository default is not main).
- Verified commit: 938a1383b6c4ea581cb7c7a4417ca2892375655e.
- PR #18, “Supabase Auth-only release integration: TSRG, Stories and comments,” is merged into the actual default branch.
- Exact-head Actions run 47835486161 completed successfully:
  - ESLint, TypeScript, unit/integration tests, dependency audit and production build.
  - Browser E2E across Chromium, Firefox and WebKit.
  - Docker build and runtime smoke test.
- The staging deploy job was skipped. These results prove repository/isolated-CI checks only; they do not prove live Supabase connectivity, live authorization, real OAuth, Storage recovery, staging deployment or production readiness.

## Active architecture

- Supabase Auth is the sole active authentication provider.
- The browser uses Supabase sessions (email/password and Google OAuth with PKCE).
- The API verifies access tokens through Supabase Auth and uses the verified Supabase UUID as the canonical application owner ID.
- Firebase authentication, Firebase-to-Supabase identity mapping and Firebase shadow-account provisioning are not part of the active request path.
- Historical Firebase SQL, identity tables, migration files and audit records are retained for compatibility analysis. Do not delete or rewrite them until the relevant live schema, ownership dependencies, grants and recoverability are verified.
- The API service-role credential must remain server-only. Never place it in a VITE_* variable or browser bundle.

## Implemented foundations — not equivalent to rollout approval

- Versioned weighted reactions for posts and comments, with server-owned state, revisions, operation IDs and idempotent receipts. The current protocol uses Mouth 0, Lunch 1/3, House 2/3 and Life 1. Legacy reaction writes are unavailable through the mounted /posts/:id/react route; the v2 endpoints are separately gated.
- Shared Stories API/client foundations, bounded media validation, signed media URLs, upload registration, atomic publication and cleanup-outbox handling.
- Nested comments with edit, delete/restore, pinning and keyset pagination.
- Public post creation with an idempotent server-side receipt path.
- Feed query and chronological fallback paths, plus an isolated TSRG ranking implementation and tests.

These are source-code capabilities. Do not infer that a live database has the required migrations, grants, buckets, policies, flags, scheduler, secrets or Storage objects.

## Explicitly disabled or incomplete

- Live TSRG is hard-disabled in api-server/src/routes/feed.ts by the source-level TSRG_LIVE_RELEASE_APPROVED = false interlock. The client feed gate also returns chronological ordering. Enabling an environment or database flag does not remove the source interlock.
- Weighted votes, shared posts, shared comments, shared Stories and Following require independent server/environment and database gates. Keep them off until the exact feature passes its own staging acceptance checks.
- Brain attachments and post media uploads are rejected until their visibility and upload authorization paths are complete.
- Phone/Gmail contact discovery is paused; the former per-user-salt approach cannot match different users and the required server endpoints are not mounted.
- No trusted truth-adjudication service or production points ledger exists. Do not implement automatic point loss, stake pricing, refunds or truth-based rewards from vote totals.
- No factual-confidence result should be shown as a verdict. Expertise inputs, provenance, credible-minority handling, moderation and coordinated-voting review still need independent validation.

## Release blockers

### P0 — real identity and authorization evidence

Use two disposable accounts in an already approved isolated Supabase staging environment. Verify signup, email confirmation, Google OAuth/PKCE, login, refresh, logout, password recovery, cross-tab account switching and API authorization. Prove account A cannot read, mutate or delete account B's private records across every enabled route. Test recent-auth requirements for sensitive writes. Mocks and local PGlite tests are not substitutes for this test.

### P0 — live schema and migration reconciliation

Re-read the target project's migration ledger, tables, columns, constraints, RLS policies, grants, function owners/bodies, triggers and Storage configuration before any SQL operation. Historical staging reports are not current proof and production inspection has previously been unavailable. Migration 0065_queue_unpublished_story_media_deletes.sql is source-only; the last repository note said it had not been applied. Never replay or edit an applied migration. Prepare a forward-only, environment-specific plan after the actual schema is known.

### P0 — backup and restore

Database backup status, Storage object coverage and a successful isolated restore rehearsal are not verified. A database dump alone does not back up Storage objects, Auth configuration, Edge Functions, secrets or deployment settings. Do not run the repository backup script against a live target or restore over the current project as a test. Do not create a new project or incur a paid service without separate approval.

### P1 — deployment and operations

The CI workflow skipped staging deployment. Verify the actual frontend host, separate API host, API origin, custom domain, CORS allow-list, production secrets, shared Redis, health/readiness checks, monitoring, incident response and rollback in a controlled environment. No production deployment is recorded by this verification.

### P1 — feature acceptance

For each gated vertical, test the actual deployed API and browser with two accounts, real Storage and current database grants. Validate upload failure/retry/cleanup, comment pagination, idempotent uncertain writes, vote recovery, visibility changes, rate limits, account deletion/export and privacy retention before enabling that vertical.

## Branch and merge disposition

- PR #18 is merged; its source branch is now one commit behind the default branch.
- work/supabase-auth-only-2026-12-07 is already integrated and is two commits behind the current default branch.
- Older Firebase social/weighted-voting/Stories/comment branches are deeply diverged and conflict with the selected Supabase Auth-only architecture. Do not merge them wholesale.
- main is not the default branch and has diverged substantially. Do not merge it wholesale into the actual default branch.
- Older security-hardening branches inspected are already behind the current default branch with no unique commits.
- The remaining old Android APK workflow PR targets main, not the actual default branch; review it separately rather than merging it into this release.

## Fastest safe completion order

1. Complete the two-account Supabase Auth staging test and record sanitized evidence.
2. Reconcile the current staging schema/ledger/grants and verify a restorable backup plus Storage recovery.
3. Resolve only the migration differences proven by that inspection; test each forward migration and rollback/recovery in the approved environment.
4. Validate deployment configuration and readiness checks without exposing secrets.
5. Test and enable one shared feature at a time. Keep TSRG and all vote-derived ranking disabled until privacy, moderation, trust provenance, pagination, fairness and abuse controls are independently accepted.

**No production migration, account deletion, destructive action, feature activation or production deployment was performed as part of this verification.**
